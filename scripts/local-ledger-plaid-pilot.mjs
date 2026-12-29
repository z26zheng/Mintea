import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

export const plaidPilotFixtureSql = `
  create trigger qa_pause_plaid_pilot_reservation after insert on mintea_plaid_pilot.receipts
    for each row execute function public.qa_pause_capture_visibility_change();

  create function public.qa_set_plaid_pilot(p_enabled boolean, p_reader uuid, p_household uuid, p_limit integer)
  returns void language sql security definer set search_path = '' as $$
    update mintea_plaid_pilot.policy set enabled = p_enabled, reader_id = p_reader, household_id = p_household,
      lifetime_limit = p_limit, household_lifetime_limit = p_limit where singleton;
  $$;

  create function public.qa_plaid_pilot_usage() returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('spent', policy.spent, 'receipts', coalesce((
      select jsonb_agg(jsonb_build_object('household_id', receipt.household_id, 'action', receipt.action) order by receipt.id)
      from mintea_plaid_pilot.receipts receipt
    ), '[]'::jsonb)) from mintea_plaid_pilot.policy policy where singleton;
  $$;

  create function public.qa_expire_plaid_pilot_exchange(p_owner_id uuid, p_fingerprint text) returns void
  language sql security definer set search_path = '' as $$
    update public.plaid_exchange_requests set lease_expires_at = clock_timestamp()
      where owner_user_id = p_owner_id and token_fingerprint = p_fingerprint;
  $$;

  revoke all on function public.qa_set_plaid_pilot(boolean, uuid, uuid, integer), public.qa_plaid_pilot_usage(),
    public.qa_expire_plaid_pilot_exchange(uuid, text) from public, anon, authenticated, service_role;
  grant execute on function public.qa_set_plaid_pilot(boolean, uuid, uuid, integer), public.qa_plaid_pilot_usage(),
    public.qa_expire_plaid_pilot_exchange(uuid, text) to service_role;
`;

function loadEdge(path, modules = {}, deno) {
  const source = readFileSync(new URL(`../supabase/functions/${path}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', 'Deno', outputText)((name) => modules[name], exports, deno);
  return exports;
}

function localPlaidLink(service, reader, householdId, pilotEnabled) {
  let route;
  const providerCalls = [];
  const settings = pilotEnabled ? {
    MINTEA_PLAID_PRODUCTION_ENROLLMENT: 'pilot', MINTEA_PLAID_PRODUCTION_PILOT_USER_ID: reader.id,
  } : { MINTEA_PLAID_PRODUCTION_ENROLLMENT: 'off' };
  const deno = { serve(handler) { route = handler; }, env: { get: (name) => settings[name] } };
  const http = loadEdge('_shared/http.ts', { './release.ts': { workerRelease: 'fixture' } });
  const supabase = loadEdge('_shared/supabase.ts', {
    './http.ts': http, './plaidEnvironment.ts': loadEdge('_shared/plaidEnvironment.ts'),
  });
  const callbacks = loadEdge('_shared/plaidLinkCallback.ts', { './emailOrigin.ts': loadEdge('_shared/emailOrigin.ts') });
  loadEdge('plaid-link-token/index.ts', {
    '../_shared/http.ts': http,
    // This test exercises the staged pilot policy with a fictional provider.
    '../_shared/bankLaunchScope.ts': { liveBankSetupOpen: true },
    '../_shared/plaidEnrollment.ts': loadEdge('_shared/plaidEnrollment.ts', { './http.ts': http }, deno),
    '../_shared/plaidLinkCallback.ts': callbacks,
    '../_shared/plaid.ts': {
      requireEnv(name) {
        assert.equal(name, 'SUPABASE_URL');
        return 'http://127.0.0.1';
      },
      async plaid(endpoint, body, environment) {
        providerCalls.push({ endpoint, body, environment });
        return { link_token: 'fixture-repair-link', expiration: '2099-01-01T00:00:00Z' };
      },
    },
    '../_shared/supabase.ts': {
      ...supabase,
      requireCaller: async () => ({ admin: service, userId: reader.id, householdId }),
      requireCallerSession: async () => ({ p_session_id: reader.session, p_aal: 'aal1' }),
    },
  }, deno);
  return { providerCalls, send: (body) => route(new Request('http://127.0.0.1/functions/v1/plaid-link-token', {
    method: 'POST', body: JSON.stringify(body),
  })) };
}

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkPlaidPilotBudget({ service, client, readers, householdId, outsiderHome, signal,
  setGate, waitForLock, loseReply }) {
  const linkRpc = 'claim_plaid_pilot_link';
  const exchangeRpc = 'claim_plaid_pilot_exchange';
  const rpc = (name, args) => service.rpc(name, args).abortSignal(signal);
  const scope = (reader, home) => ({ p_owner_id: reader.id, p_household_id: home, p_session_id: reader.session, p_aal: 'aal1' });
  const approved = scope(readers.owner, householdId);
  const unrelated = scope(readers.outsider, outsiderHome);
  const exchangeArgs = (request, actor = approved) => ({ ...actor, p_environment: 'production',
    p_fingerprint: createHash('sha256').update(`fixture-${request}`).digest('hex') });
  const claimLink = (actor = approved) => rpc(linkRpc, actor).then(data);
  const begin = (args) => rpc('begin_plaid_exchange', args).single().then(data);
  const setPolicy = (enabled, limit, actor = approved) => rpc('qa_set_plaid_pilot', {
    p_enabled: enabled, p_limit: limit, p_reader: actor.p_owner_id, p_household: actor.p_household_id,
  }).then(data);
  function reserveExchange(args, lost) {
    const request = rpc(exchangeRpc, args).single();
    if (lost) request.fetch = lost.adapt(request.fetch);
    return request.then((result) => result);
  }
  const usage = () => rpc('qa_plaid_pilot_usage').then(data);
  const paused = { phase: 'paused', claim_id: null };
  const saved = exchangeArgs('saved');
  const uncertain = exchangeArgs('uncertain');
  const fresh = exchangeArgs('new');

  const homes = [householdId, outsiderHome];
  const setEnvironment = (environment) => service.from('households').update({ plaid_environment: environment })
    .in('id', homes).select('id').abortSignal(signal).then(data);
  assert.equal((await setEnvironment('production')).length, homes.length);
  try {
    assert.equal(await claimLink(), false);
    assert.deepEqual(data(await reserveExchange(fresh)), paused);
    assert.deepEqual(await begin(fresh), { phase: 'fresh', claim_id: null });
    assert.deepEqual(await usage(), { spent: 0, receipts: [] });

    await setPolicy(true, 2);
    await setGate(true);
    const firstLink = claimLink();
    try {
      await waitForLock('held', 'The first pilot Link did not hold its uncommitted receipt');
      assert.equal(await claimLink(), false);
    } finally {
      if (!signal.aborted) await setGate(false);
    }
    assert.equal(await firstLink, true);
    const finalUnitLink = localPlaidLink(service, readers.owner, householdId, true);
    const deniedLink = await finalUnitLink.send({});
    assert.equal(deniedLink.status, 503);
    assert.equal((await deniedLink.json()).code, 'PLAID_PRODUCTION_ENROLLMENT_PAUSED');
    assert.deepEqual(finalUnitLink.providerCalls, []);
    assert.deepEqual(await usage(), { spent: 1, receipts: [{ household_id: householdId, action: 'link' }] });

    const savedClaim = data(await reserveExchange(saved));
    assert.equal(savedClaim.phase, 'exchange');
    assert.ok(savedClaim.claim_id);
    const providerToken = 'fixture-previously-exchanged-grant';
    assert.equal(data(await rpc('stage_plaid_exchange', {
      p_owner_id: approved.p_owner_id, p_fingerprint: saved.p_fingerprint, p_attempt_id: savedClaim.claim_id,
      p_provider_item_id: 'fictional-pilot-item', p_access_token: providerToken,
    })), true);

    await setPolicy(true, 3);
    const lost = loseReply(exchangeRpc);
    await setGate(true);
    const finalExchange = reserveExchange(uncertain, lost);
    let competingLink;
    try {
      await waitForLock('held', 'The final pilot exchange did not hold its uncommitted receipt');
      // The same reader's NOWAIT scope check fails closed. An independent
      // reader can reach the pilot row and must wait in a different session.
      assert.equal(await claimLink(), false);
      competingLink = claimLink(unrelated);
      await waitForLock('rowBlocked', 'The second PostgREST session did not wait for the pilot policy');
    } finally {
      if (!signal.aborted) await setGate(false);
    }
    const lostExchange = await finalExchange;
    assert.match(lostExchange.error?.message ?? '', /Simulated lost reply/);
    assert.equal(lost.committed, true);
    assert.equal(await competingLink, false);
    assert.equal(await claimLink(), false);
    assert.deepEqual(data(await reserveExchange(uncertain)), { phase: 'busy', claim_id: null });
    data(await rpc('qa_expire_plaid_pilot_exchange', {
      p_owner_id: approved.p_owner_id, p_fingerprint: uncertain.p_fingerprint,
    }));
    assert.deepEqual(await begin(uncertain), { phase: 'review', claim_id: null });
    assert.deepEqual(data(await reserveExchange(uncertain)), { phase: 'review', claim_id: null });
    const exhausted = { spent: 3, receipts: ['link', 'exchange', 'exchange'].map((action) => ({ household_id: householdId, action })) };
    assert.deepEqual(await usage(), exhausted);

    // Rotating the allowlisted household does not reset the total allowance.
    await setPolicy(true, 3, unrelated);
    assert.equal(await claimLink(unrelated), false);
    assert.deepEqual(data(await reserveExchange(exchangeArgs('unrelated', unrelated))), paused);

    // Leave room in both allowances so only the paused policy blocks fresh work.
    await setPolicy(false, 5);
    const blockedLink = localPlaidLink(service, readers.owner, householdId, true);
    const blocked = await blockedLink.send({});
    assert.equal(blocked.status, 503);
    const notice = await blocked.json();
    assert.equal(notice.code, 'PLAID_PRODUCTION_ENROLLMENT_PAUSED');
    assert.deepEqual(Object.keys(notice).sort(), ['code', 'error']);
    assert.deepEqual(blockedLink.providerCalls, []);
    assert.deepEqual(data(await reserveExchange(fresh)), paused);
    assert.deepEqual(await begin(fresh), { phase: 'fresh', claim_id: null });
    assert.deepEqual(await begin(saved), { phase: 'resume', claim_id: savedClaim.claim_id });
    const attached = data(await rpc('attach_plaid_exchange', {
      ...saved, p_attempt_id: savedClaim.claim_id, p_phone: null,
    }).single());
    assert.equal(attached.phase, 'saved');
    assert.ok(attached.saved_item_id);

    const repair = localPlaidLink(service, readers.owner, householdId, false);
    const repaired = await repair.send({ itemId: attached.saved_item_id });
    assert.equal(repaired.status, 200);
    assert.equal((await repaired.json()).linkToken, 'fixture-repair-link');
    assert.equal(repair.providerCalls.length, 1);
    const [request] = repair.providerCalls;
    assert.equal(request.endpoint, '/link/token/create');
    assert.equal(request.environment, 'production');
    assert.equal(request.body.access_token, providerToken);
    assert.equal('products' in request.body, false);

    for (const [reader, home] of [[readers.member, householdId], [readers.outsider, outsiderHome]]) {
      const other = localPlaidLink(service, reader, home, false);
      const deniedRepair = await other.send({ itemId: attached.saved_item_id });
      assert.equal(deniedRepair.status, 404);
      assert.deepEqual(other.providerCalls, []);
    }
    const deniedClaim = await client(readers.owner).rpc(linkRpc, approved).abortSignal(signal);
    assert.equal(deniedClaim.error?.code, '42501');
    assert.deepEqual(await usage(), exhausted);
  } finally {
    if (!signal.aborted) await setEnvironment('sandbox');
  }
  console.log('Passed Plaid Link and fresh exchange contention, lifetime reservations, lost claim replay, paused enrollment, and owner-only reconnects.');
}
