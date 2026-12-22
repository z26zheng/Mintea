import { timingSafeEqual } from 'node:crypto';
import { corsHeaders, handler, HttpError, json, readJson } from '../_shared/http.ts';
import { workerRelease } from '../_shared/release.ts';
import { requireUser, serviceClient, type SupabaseClient } from '../_shared/supabase.ts';
import { identifier, type Mode, type Provider, spinwheelSandbox } from './spinwheel.ts';
import { type Access, type CreditAction, executeCreditRequest, parseAction, simulatedReport } from './run.ts';

function store(admin: SupabaseClient, owner: string, session: string | null): Access {
  const args = { p_owner: owner, p_session: session };
  async function call(name: string, body: Record<string, unknown>) {
    const { data, error } = await admin.rpc(name, body);
    if (error || data === null) {
      if (error?.code === '54000') throw new HttpError(429, 'The request limit was reached. Try again tomorrow.');
      throw new HttpError(409, 'This session may have changed. Refresh Credit before continuing.');
    }
    return data;
  }
  return {
    status: () => call('credit_report_status', args),
    claim: (mode, action, id, bureau, disclosure) =>
      call('claim_credit_report_action', {
        ...args,
        p_mode: mode,
        p_action: action,
        p_id: id,
        p_bureau: bureau,
        p_disclosure: disclosure,
      }),
    finish: (task, result) =>
      call('finish_credit_report_action', {
        ...args,
        p_id: task.id,
        p_claim: task.claim,
        p_ok: result !== null,
        p_provider_user: result?.connection?.providerUser ?? null,
        p_connection_id: result?.connection?.connectionId ?? null,
        p_challenge_until: result?.connection?.challengeUntil ?? null,
        p_connect_outcome: result?.connectOutcome ?? null,
        p_cleanup_outcome: result?.cleanupOutcome ?? null,
        p_report_available: !!result?.report,
      }),
  };
}
function load(owner: string, mode: Mode, action: CreditAction['action']): Provider | null {
  if (mode === 'simulator') {
    const url = new URL(Deno.env.get('SUPABASE_URL') ?? 'http://invalid');
    return workerRelease === 'local' && url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]', 'kong'].includes(url.hostname) &&
        (action === 'revoke' || Deno.env.get('MINTEA_CREDIT_SIMULATOR_ENABLED') === 'true')
      ? simulatedReport
      : null;
  }
  if (mode !== 'spinwheel-sandbox') return null;
  const apiKey = Deno.env.get('MINTEA_SPINWHEEL_SANDBOX_KEY');
  if (!apiKey || /\s/.test(apiKey)) return null;
  if (action === 'revoke') return spinwheelSandbox({ apiKey });
  const phone = Deno.env.get('MINTEA_SPINWHEEL_TEST_PHONE');
  if (
    Deno.env.get('MINTEA_SPINWHEEL_SANDBOX_ENABLED') !== 'true' ||
    Deno.env.get('MINTEA_SPINWHEEL_TESTER_ID') !== owner || !phone || !/^\+1[2-9]\d{9}$/.test(phone)
  ) return null;
  return spinwheelSandbox({ apiKey, phone });
}

function matches(value: string | null, expected: string | undefined) {
  if (!value || !expected) return false;
  const a = new TextEncoder().encode(value), b = new TextEncoder().encode(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
async function cleanup(req: Request) {
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (
    !matches(req.headers.get('Authorization'), key && 'Bearer ' + key) ||
    !matches(req.headers.get('x-mintea-credit-cleanup-secret'), Deno.env.get('MINTEA_CREDIT_CLEANUP_SECRET'))
  ) {
    throw new HttpError(401, 'Service authorization required.');
  }
  const admin = serviceClient();
  const retention = await admin.rpc('prune_credit_report_retention');
  const { data, error } = await admin.rpc('pending_credit_cleanup');
  if (error || !Array.isArray(data)) throw new HttpError(503, 'Could not load cleanup work.');
  let completed = 0;
  const start = Date.now();
  for (const row of data) {
    if (Date.now() - start > 25000) break;
    try {
      const response = await executeCreditRequest(store(admin, row.owner_id, null), {
        action: 'revoke',
        id: row.consent_id,
      }, (mode, action) => load(row.owner_id, mode, action));
      if (response.done) completed++;
    } catch {
      // Failed cases remain eligible. Never include user or case details in logs.
    }
  }
  const summary = await admin.rpc('credit_report_cleanup_summary');
  return json({
    completed,
    pendingInBatch: data.length - completed,
    recovery: summary.error ? null : summary.data,
    retention: retention.error ? null : retention.data,
  });
}
const route = handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
  if (req.headers.has('x-mintea-credit-cleanup-secret')) return await cleanup(req);
  const { userId, admin } = await requireUser(req);
  const { data, error } = await admin.auth.getClaims(req.headers.get('Authorization')!.slice(7));
  const claims = data?.claims;
  if (error || claims?.sub !== userId) throw new HttpError(401, 'Verify your sign-in.');
  const session = claims.aal === 'aal2' && identifier(claims.session_id) ? claims.session_id : null;
  const input = parseAction(await readJson(req), userId);
  const result = await executeCreditRequest(
    store(admin, userId, session),
    input,
    (mode, action) => load(userId, mode, action),
  );
  if (result.pdf) {
    return new Response(new Uint8Array(result.pdf), {
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="mintea-test-credit.pdf"',
      },
    });
  }
  return json(result);
});
Deno.serve(async (request) => {
  const response = await route(request);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  return response;
});
