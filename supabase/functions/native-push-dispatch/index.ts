import { timingSafeEqual } from 'node:crypto';
import { handoffNativePush, readNativePushReceipts } from '../_shared/expoPush.ts';
import { HttpError, json, readJson } from '../_shared/http.ts';
import { refreshNotificationConditions } from '../_shared/notificationEvaluation.ts';
import { withServicePreflight } from '../_shared/servicePreflight.ts';
import { serviceClient, type Caller } from '../_shared/supabase.ts';

const PAGE_SIZE = 4;
const MAX_SENDS_PER_RECIPIENT = 3;
const USER_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const encoder = new TextEncoder();
// Reopening delivery requires a reviewed worker release as well as provider access.
const nativePushDeliveryApproved = false;

function matchesSecret(provided: string | null, expected: string | undefined) {
  if (!provided || !expected) return false;
  const a = encoder.encode(provided);
  const b = encoder.encode(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function dispatchRecipient(caller: Caller, accessToken: string) {
  const scope = { p_user_id: caller.userId, p_household_id: caller.householdId };
  await refreshNotificationConditions(caller);
  const queued = await caller.admin.rpc('enqueue_native_push_deliveries', scope);
  if (queued.error) throw new Error('Could not enqueue native notifications');

  const counts = { ticketed: 0, retry: 0, unregistered: 0, suppressed: 0, unknown: 0 };
  for (let sent = 0; sent < MAX_SENDS_PER_RECIPIENT; sent += 1) {
    const { data, error } = await caller.admin.rpc('begin_native_push_handoff', scope);
    if (error) throw new Error('Could not check native push handoff');
    const claimed = (data as { id: string; token: string; attempt: number }[] | null)?.[0];
    if (!claimed) break;
    const { outcome, ticketId } = await handoffNativePush(accessToken, claimed.token, claimed.id);
    counts[outcome] += 1;
    if (outcome === 'unknown') continue; // The claim stays in handoff until it expires.
    const finished = await caller.admin.rpc('finish_native_push_handoff', {
      p_id: claimed.id, p_attempt: claimed.attempt, p_outcome: outcome, p_ticket_id: ticketId,
    });
    if (finished.error) throw new Error('Could not finish native push handoff');
  }
  return counts;
}

async function checkReceipts(admin: Caller['admin'], accessToken: string) {
  const { data, error } = await admin.rpc('native_push_receipts', { p_limit: 25 });
  if (error || !data) throw new Error('Could not load push receipts');
  const tickets = data as { id: string; ticket_id: string }[];
  const receipts = await readNativePushReceipts(accessToken, [...new Set(tickets.map((ticket) => ticket.ticket_id))]);
  const updates = await Promise.all(tickets.flatMap((ticket) => {
    const outcome = receipts.get(ticket.ticket_id);
    return outcome ? [admin.rpc('finish_native_push_receipt', {
      p_id: ticket.id, p_ticket_id: ticket.ticket_id, p_outcome: outcome,
    })] : [];
  }));
  if (updates.some((result) => result.error)) throw new Error('Could not finish push receipt');
  return { checked: updates.length };
}

Deno.serve(withServicePreflight(async (request) => {
  try {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST for native push dispatch');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!matchesSecret(request.headers.get('Authorization'), serviceKey && `Bearer ${serviceKey}`) ||
        !matchesSecret(request.headers.get('x-mintea-push-scheduler'), Deno.env.get('MINTEA_PUSH_SCHEDULER_SECRET'))) {
      throw new HttpError(401, 'Native push scheduler authorization required');
    }

    const body = await readJson<{ mode?: string; afterUserId?: string } | null>(request);
    const mode = body?.mode ?? 'dry-run';
    const cursor = body?.afterUserId;
    if (cursor !== undefined && (typeof cursor !== 'string' || !USER_ID.test(cursor))) {
      throw new HttpError(400, 'Invalid scheduler cursor');
    }
    if (mode !== 'dry-run' && mode !== 'send' && mode !== 'receipts') {
      throw new HttpError(400, 'Invalid scheduler mode');
    }
    if (!nativePushDeliveryApproved) {
      if (mode === 'dry-run') return json({ eligibleRecipients: 0, nextCursor: null, held: true });
      throw new HttpError(409, 'Native push is paused for this release');
    }

    const admin = serviceClient();
    const accessToken = Deno.env.get('MINTEA_EXPO_PUSH_ACCESS_TOKEN')?.trim();
    if (mode !== 'dry-run' && (Deno.env.get('MINTEA_NATIVE_PUSH_ENABLED') !== 'true' || !accessToken)) {
      throw new HttpError(409, 'Native push provider access is disabled');
    }

    if (mode === 'receipts') {
      const pruned = await admin.rpc('prune_native_push');
      if (pruned.error) throw new Error('Could not prune native push');
      return json(await checkReceipts(admin, accessToken!));
    }

    const { data, error } = await admin.rpc('native_push_recipients', {
      p_after: cursor ?? null, p_limit: PAGE_SIZE + 1,
    });
    if (error || !data) throw new Error('Could not load native push recipients');
    const scopes = (data as { user_id: string; household_id: string }[]).slice(0, PAGE_SIZE);
    const nextCursor = data.length > PAGE_SIZE ? scopes.at(-1)?.user_id : null;
    if (mode === 'dry-run') return json({ eligibleRecipients: scopes.length, nextCursor });

    const results = await Promise.allSettled(scopes.map(({ user_id, household_id }) =>
      dispatchRecipient({ admin, userId: user_id, householdId: household_id }, accessToken!)));
    const totals = { ticketed: 0, retry: 0, unregistered: 0, suppressed: 0, unknown: 0, failedRecipients: 0 };
    for (const result of results) {
      if (result.status === 'rejected') totals.failedRecipients += 1;
      else {
        for (const key of Object.keys(result.value) as (keyof typeof result.value)[]) {
          totals[key] += result.value[key];
        }
      }
    }
    return json({ ...totals, nextCursor });
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    // Database/provider responses may contain credentials. Only emit a generic error.
    return json({ error: 'Could not run native push dispatch' }, 500);
  }
}));
