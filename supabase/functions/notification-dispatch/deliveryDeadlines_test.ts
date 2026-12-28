import assert from 'node:assert/strict';
import type { Caller } from '../_shared/supabase.ts';
import { dispatchRecipient } from './delivery.ts';
import { dispatchScheduledOptionalNotices } from './scheduler.ts';

const id = (number: number) => `70ac0000-0310-4000-a000-${String(number).padStart(12, '0')}`;
const householdId = id(20);
const providerId = id(30);
const config = { deliveryMode: 'send', apiKey: 'fixture-key', from: 'dispatch@example.test', replyTo: 'help@example.test' } as const;
const env = (name: string) => ({
  MINTEA_APP_URL: 'https://mintea.example.com', SUPABASE_URL: 'https://database.example.com',
  MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'bc'.repeat(32), MINTEA_OPTIONAL_EMAIL_REVIEW_ID: id(31),
})[name];
const authUser = (user: string) => ({ data: { user: {
  id: user, email: `${user}@example.test`, email_confirmed_at: '2026-12-25T00:00:00Z',
} } });
const recipient = (user: string) => ({ user_id: user, household_id: householdId });
const delivery = (user: string) => ({
  id: user, notification_kind: 'family-membership', notification_version: 1, attempts: 0,
  idempotency_key: `notification/${user}/1`,
});
const turn = () => new Promise(resolve => setTimeout(resolve, 0));
const counts = (overrides = {}) => ({ attempted: 0, sent: 0, suppressed: 0, failed: 0, ...overrides });
type Args = Record<string, unknown>;

function fixture({
  rpcReply, lookup = authUser, failureReply = () => ({ count: 1 }), providerStatus = 200,
  providerReply, readEnv = env,
}: {
  rpcReply?: (name: string, args: Args) => unknown;
  lookup?: (user: string) => unknown;
  failureReply?: () => unknown;
  providerStatus?: number;
  providerReply?: (recipient: string) => Response;
  readEnv?: (name: string) => string | undefined;
} = {}) {
  const calls: { name: string; args: Args }[] = [];
  const sends: string[] = [];
  const failures: Args[] = [];
  const providerRequests: { method?: string; key: string | null }[] = [];
  const query = {
    select: () => query, eq: () => query, is: () => query, order: () => query,
    limit: async () => ({ data: [] }),
    single: async () => ({ data: { timezone: 'UTC' } }),
    in: async () => ({ data: [{ notification_kind: 'budget', in_app_enabled: false, email_enabled: false }] }),
  };
  const failure = {
    eq: (field: string): unknown => field === 'attempts' ? failureReply() : failure,
  };
  const admin = {
    from: (table: string) => table === 'notification_deliveries' ? {
      update(fields: Args, options: Args) {
        assert.deepEqual(options, { count: 'exact' });
        failures.push(fields);
        return failure;
      },
    } : query,
    async rpc(name: string, args: Args) {
      calls.push({ name, args });
      const override = rpcReply?.(name, args);
      if (override !== undefined) return await override;
      switch (name) {
        case 'read_optional_email_review': return { data: {
          review_id: id(31), sender: config.from, reply_to: config.replyTo, legal_name: 'Fictional Sender',
          postal_address: '1 Fixture Lane, Testville', app_origin: env('MINTEA_APP_URL'), project_origin: env('SUPABASE_URL'),
        } };
        case 'refresh_connection_notifications': return { data: { upserted: 0, resolved: 0 } };
        case 'refresh_weekly_review_notification': return { data: 0 };
        case 'notification_email_page': return { data: [delivery(String(args.p_recipient_user_id))] };
        case 'begin_notification_email_handoff': return { data: args.p_email === null ? 'failed' : 'ready' };
        case 'accept_notification_email_handoff': return { data: true };
        case 'pause_notification_email_provider': return { data: true };
        default: assert.fail(`Unexpected RPC ${name}`);
      }
    },
    auth: { admin: { getUserById: async (user: string) => await lookup(user) } },
  } as unknown as Caller['admin'];
  const options = {
    env: readEnv, requestTimeoutMs: 25,
    fetcher: async (_url: string | URL | Request, init?: RequestInit) => {
      providerRequests.push({ method: init?.method, key: new Headers(init?.headers).get('Idempotency-Key') });
      if (init?.method === 'GET') return Response.json({ id: providerId });
      const recipient = JSON.parse(String(init?.body)).to;
      sends.push(recipient);
      return providerReply?.(recipient) ?? Response.json({ id: providerId }, { status: providerStatus });
    },
  };
  return {
    calls, sends, failures, providerRequests,
    dispatch: () => dispatchRecipient({ admin, userId: id(1), householdId }, config, options),
    schedule: (cursor: string | null) => dispatchScheduledOptionalNotices(admin, config, cursor, options),
  };
}

Deno.test('optional scheduling returns the sixth recipient cursor despite slow Auth, evaluation and page reads', async () => {
  const lateUser = Promise.withResolvers<ReturnType<typeof authUser>>();
  const lateEvaluation = Promise.withResolvers<{ data: { upserted: number; resolved: number } }>();
  const latePage = Promise.withResolvers<{ data: ReturnType<typeof delivery>[] }>();
  const scopes = [1, 2, 3, 4, 5, 6].map(number => recipient(id(number)));
  const { schedule, sends, calls } = fixture({
    lookup: user => user === id(1) ? lateUser.promise : authUser(user),
    rpcReply: (name, args) => {
      if (name === 'notification_dispatch_recipients') {
        assert.equal(args.p_limit, 6);
        return { data: args.p_after_user_id === null ? scopes : scopes.filter(scope => scope.user_id > String(args.p_after_user_id)) };
      }
      if (name === 'refresh_connection_notifications' && args.p_user_id === id(2)) return lateEvaluation.promise;
      if (name === 'notification_email_page' && args.p_recipient_user_id === id(3)) return latePage.promise;
    },
  });

  assert.deepEqual(await schedule(null), counts({ attempted: 3, sent: 2, failed: 1, failedRecipients: 2, nextCursor: id(5) }));
  assert.deepEqual(sends.slice().sort(), [4, 5].map(number => `${id(number)}@example.test`));
  assert.deepEqual(await schedule(id(5)), counts({ attempted: 1, sent: 1, failedRecipients: 0, nextCursor: null }));
  lateUser.resolve(authUser(id(1)));
  lateEvaluation.resolve({ data: { upserted: 0, resolved: 0 } });
  latePage.resolve({ data: [delivery(id(3))] });
  await turn();

  const claims = calls.filter(call => call.name === 'begin_notification_email_handoff');
  assert.deepEqual(claims.map(call => call.args.p_recipient_user_id).sort(), [1, 4, 5, 6].map(id));
  const retry = claims.find(call => call.args.p_recipient_user_id === id(1))?.args;
  assert.equal(retry?.p_email, null);
  assert.equal(retry?.p_payload_digest, null);
  assert.equal(retry?.p_token_digest, null);
  assert.deepEqual(sends.slice().sort(), [4, 5, 6].map(number => `${id(number)}@example.test`));
});

Deno.test('a rejected optional Auth lookup records the address-free retry', async () => {
  const { calls, dispatch, sends } = fixture({ lookup: async () => { throw new Error('fixture Auth failure'); } });
  assert.deepEqual(await dispatch(), counts({ attempted: 1, failed: 1 }));
  const claim = calls.find(call => call.name === 'begin_notification_email_handoff')?.args;
  assert.equal(claim?.p_email, null);
  assert.equal(claim?.p_token_digest, null);
  assert.equal(claim?.p_payload_digest, null);
  assert.deepEqual(sends, []);
});

Deno.test('a late scheduler recipient list cannot start a dispatch after its timeout', async () => {
  const list = Promise.withResolvers<{ data: ReturnType<typeof recipient>[] }>();
  const { schedule, sends, calls } = fixture({ rpcReply: name => {
    if (name === 'notification_dispatch_recipients') return list.promise;
  } });

  await assert.rejects(schedule(null), /Could not load notification recipients/);
  list.resolve({ data: [recipient(id(1))] });
  await turn();
  assert.deepEqual(calls.map(call => call.name), ['notification_dispatch_recipients']);
  assert.deepEqual(sends, []);
});

Deno.test('an optional claim timeout cannot send when a late authorization arrives', async () => {
  const authorization = Promise.withResolvers<{ data: string }>();
  const { dispatch, sends, calls, failures } = fixture({ rpcReply: name => {
    if (name === 'notification_email_page') return { data: [delivery(id(1)), delivery(id(2))] };
    if (name === 'begin_notification_email_handoff') return authorization.promise;
  } });

  assert.deepEqual(await dispatch(), counts({ attempted: 1, uncertain: 1 }));
  authorization.resolve({ data: 'ready' });
  await turn();
  assert.equal(calls.filter(call => call.name === 'begin_notification_email_handoff').length, 1);
  assert.equal(calls.filter(call => call.name === 'accept_notification_email_handoff').length, 0);
  assert.deepEqual(sends, []);
  assert.deepEqual(failures, []);
});

Deno.test('optional scheduling counts an errored claim as uncertain and sends only for confirmed claims', async () => {
  const { schedule, sends, calls } = fixture({ rpcReply: (name, args) => {
    if (name === 'notification_dispatch_recipients') return { data: [recipient(id(1)), recipient(id(2))] };
    if (name === 'begin_notification_email_handoff' && args.p_recipient_user_id === id(1)) {
      return { data: 'ready', error: { message: 'fixture errored claim' } };
    }
  } });

  assert.deepEqual(await schedule(null), counts({ attempted: 2, sent: 1, uncertain: 1, failedRecipients: 0, nextCursor: null }));
  assert.deepEqual(sends, [`${id(2)}@example.test`]);
  assert.deepEqual(calls.filter(call => call.name === 'accept_notification_email_handoff')
    .map(call => call.args.p_recipient_user_id), [id(2)]);
});

Deno.test('a missing acknowledgement of acceptance stops optional dispatch without a provider failure write', async () => {
  const receipt = Promise.withResolvers<{ data: boolean }>();
  const { dispatch, sends, calls, failures } = fixture({ rpcReply: name => {
    if (name === 'notification_email_page') return { data: [delivery(id(1)), delivery(id(2))] };
    if (name === 'accept_notification_email_handoff') return receipt.promise;
  } });

  assert.deepEqual(await dispatch(), counts({ attempted: 1, uncertain: 1 }));
  receipt.resolve({ data: true });
  await turn();
  assert.equal(calls.filter(call => call.name === 'accept_notification_email_handoff').length, 1);
  assert.deepEqual(sends, [`${id(1)}@example.test`]);
  assert.deepEqual(failures, []);
});

Deno.test('a failed optional send is counted only when the failure write changes the original attempt', async () => {
  const write = Promise.withResolvers<{ count: number }>();
  const pending = fixture({ providerStatus: 503, failureReply: () => write.promise });
  const replaced = fixture({ providerStatus: 503, failureReply: () => ({ count: 0 }) });
  const recorded = fixture({ providerStatus: 503 });

  assert.deepEqual(await pending.dispatch(), counts({ attempted: 1, uncertain: 1 }));
  write.resolve({ count: 1 });
  await turn();
  assert.deepEqual(await replaced.dispatch(), counts({ attempted: 1, uncertain: 1 }));
  assert.deepEqual(await recorded.dispatch(), counts({ attempted: 1, failed: 1 }));
  for (const run of [pending, replaced, recorded]) {
    assert.deepEqual(run.sends, [`${id(1)}@example.test`]);
    assert.equal(run.failures.length, 1);
    assert.equal(run.failures[0].last_error, 'Email provider returned 503');
    assert.equal(run.calls.some(call => call.name === 'accept_notification_email_handoff'), false);
  }
});

Deno.test('a throttled optional claim stops this recipient after preserving earlier sends', async () => {
  const { dispatch, calls, sends, failures } = fixture({ rpcReply: (name, args) => {
    if (name === 'notification_email_page') return { data: [1, 2, 3].map(number => delivery(id(number))) };
    if (name === 'begin_notification_email_handoff' && args.p_delivery_id === id(2)) {
      return { error: { code: 'PT429', hint: '1', message: 'private database details' } };
    }
  } });

  assert.deepEqual(await dispatch(), counts({ attempted: 1, sent: 1, deferred: 1, retryAfterSeconds: 1 }));
  assert.deepEqual(sends, [`${id(1)}@example.test`]);
  assert.deepEqual(calls.filter(call => call.name === 'begin_notification_email_handoff')
    .map(call => call.args.p_delivery_id), [id(1), id(2)]);
  assert.equal(calls.some(call => call.name === 'pause_notification_email_provider'), false);
  assert.deepEqual(failures, []);

  const malformed = fixture({ rpcReply: name => {
    if (name === 'begin_notification_email_handoff') return { error: { code: 'PT429', hint: '1\n' } };
  } });
  assert.deepEqual(await malformed.dispatch(), counts({ deferred: 1, retryAfterSeconds: 60 }));
  assert.deepEqual(malformed.sends, []);
});

Deno.test('a scheduled mixed page keeps its incoming cursor and longest safe retry delay', async () => {
  const scopes = [1, 2, 3, 4, 5, 6].map(number => recipient(id(number)));
  const { schedule } = fixture({
    rpcReply: (name, args) => {
      if (name === 'notification_dispatch_recipients') {
        return { data: args.p_after_user_id === null ? scopes : scopes.slice(0, 4) };
      }
      if (name === 'begin_notification_email_handoff' && args.p_recipient_user_id === id(1)) {
        return { error: { code: 'PT429', hint: 'private invalid hint' } };
      }
      if (name === 'begin_notification_email_handoff' && args.p_recipient_user_id === id(3)) {
        return { error: { code: 'PT429', hint: '86401' } };
      }
    },
    providerReply: recipient => recipient === `${id(4)}@example.test`
      ? new Response(null, { status: 429 }) : Response.json({ id: providerId }),
  });

  assert.deepEqual(await schedule(null), counts({
    attempted: 3, sent: 2, failed: 1, failedRecipients: 0,
    deferred: 2, rateLimited: 1, retryAfterSeconds: 86_400, nextCursor: null,
  }));
  assert.deepEqual(await schedule(id(0)), counts({
    attempted: 2, sent: 1, failed: 1, failedRecipients: 0,
    deferred: 2, rateLimited: 1, retryAfterSeconds: 86_400, nextCursor: id(0),
  }));
});

Deno.test('an admitted optional provider 429 keeps its attempt and key, pauses delivery, and skips tracing', async () => {
  for (const [header, retryAfterSeconds, pauseRecorded, failureRecorded, quota] of [
    ['2', 60, true, true], ['150', 150, false, true], ['86401', 86_400, true, false],
    ['private invalid value', 60, false, false], [new Date(Date.now() + 172_800_000).toUTCString(), 86_400, true, true],
    ['2', 86_400, true, true, 'monthly_quota_exceeded'],
  ] as const) {
    const { dispatch, calls, failures, providerRequests } = fixture({
      readEnv: name => name === 'EMAIL_TRACE_PROVIDER' ? 'true' : env(name),
      rpcReply: name => {
        if (name === 'notification_email_page') return { data: [{ ...delivery(id(1)), attempts: 2 }, delivery(id(2))] };
        if (name === 'pause_notification_email_provider') return { data: pauseRecorded };
      },
      failureReply: () => ({ count: Number(failureRecorded) }),
      providerReply: () => new Response(quota ? JSON.stringify({ name: quota, message: 'private provider body' }) :
        'private provider body', { status: 429, headers: { 'Retry-After': header } }),
    });

    assert.deepEqual(await dispatch(), counts({
      attempted: 1, failed: Number(failureRecorded), rateLimited: 1, retryAfterSeconds,
      ...(!pauseRecorded || !failureRecorded ? { uncertain: 1 } : {}),
    }));
    assert.deepEqual(providerRequests, [{ method: 'POST', key: `notification/${id(1)}/1` }]);
    assert.deepEqual(calls.filter(call => call.name === 'begin_notification_email_handoff')
      .map(call => call.args.p_attempt), [3]);
    assert.deepEqual(calls.filter(call => call.name === 'pause_notification_email_provider'), [
      { name: 'pause_notification_email_provider', args: { p_seconds: retryAfterSeconds } },
    ]);
    assert.equal(calls.some(call => call.name === 'accept_notification_email_handoff'), false);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].last_error, 'Email provider returned 429');
  }
});
