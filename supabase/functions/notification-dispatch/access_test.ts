import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { accessNoticeEmail, type AccessNoticeKind } from '../_shared/emailTemplates.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';
import { dispatchAccessNotices } from './access.ts';

const id = (number: number) => `70ac0000-0310-4000-a000-${String(number).padStart(12, '0')}`;
const row = (number: number, kind: AccessNoticeKind = 'role', attempts = 0) =>
  ({ id: id(number), recipient_id: id(number + 10), household_id: id(20), kind, attempts });
const config = { deliveryMode: 'send', apiKey: 'fixture-key', from: 'dispatch@example.test' } as const;
const verifiedUser = (userId: string) => ({
  id: userId, email: 'Recipient@Example.Test', email_confirmed_at: '2026-12-25T00:00:00Z',
});
const providerId = id(30);
const env = () => 'https://mintea-ai.app';
const accepted = (receipt = providerId) => Response.json({ id: receipt });

type Call = { name: string; args: Record<string, unknown> | undefined };
type ClaimReply = string | { error: unknown };

function worker(
  page: unknown,
  {
    claim = (_args: Record<string, unknown> | undefined) => 'ready',
    finish = (_args: Record<string, unknown> | undefined): boolean => true,
    pause = (_args: Record<string, unknown> | undefined): boolean => true,
    getUser = verifiedUser,
    fetcher = () => Promise.resolve(accepted()),
    requestTimeoutMs,
  }: {
    claim?: (args: Record<string, unknown> | undefined) => ClaimReply | Promise<ClaimReply>;
    finish?: (args: Record<string, unknown> | undefined) => boolean | Promise<boolean>;
    pause?: (args: Record<string, unknown> | undefined) => boolean | Promise<boolean>;
    getUser?: (userId: string) => unknown;
    fetcher?: typeof fetch;
    requestTimeoutMs?: number;
  } = {},
) {
  const calls: Call[] = [];
  const admin = {
    async rpc(name: string, args?: Record<string, unknown>) {
      calls.push({ name, args });
      if (name === 'access_notice_page') return { data: await page };
      if (name === 'begin_access_notice_handoff') {
        const reply = await claim(args);
        return typeof reply === 'string' ? { data: reply } : reply;
      }
      if (name === 'pause_notification_email_provider') return { data: await pause(args) };
      assert.equal(name, 'finish_access_notice_handoff');
      return { data: await finish(args) };
    },
    auth: { admin: { getUserById: async (userId: string) => ({ data: { user: await getUser(userId) } }) } },
  } as unknown as SupabaseClient;
  return { calls, run: () => dispatchAccessNotices(admin, config, { env, fetcher, requestTimeoutMs }) };
}

Deno.test('access notices prepare the exact immutable message and send only after authorization', async () => {
  const notice = { ...row(1, 'shared-reader', 2), id: id(1).toUpperCase() };
  const statuses = new Map([[id(2), 'skipped'], [id(3), 'held'], [id(4), 'failed']]);
  let providerRequests = 0;
  let digest: string | undefined;
  const { calls, run } = worker([notice, row(2), row(3), row(4)], {
    claim: (args) => {
      if (args?.p_id === notice.id) {
        digest = args.p_payload_digest as string;
        return 'ready';
      }
      return statuses.get(String(args?.p_id)) ?? '';
    },
    fetcher: (_url, init) => {
      providerRequests++;
      assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'access/' + notice.id);
      assert.equal(typeof init?.body, 'string');
      const body = String(init?.body);
      assert.equal(digest, createHash('sha256').update(body).digest('hex'));
      const { to, subject, html, text, headers, tags } = JSON.parse(body);
      assert.equal(to, 'recipient@example.test');
      assert.equal(subject, 'Mintea security notice');
      assert.equal(headers, undefined);
      assert.deepEqual(tags, [{ name: 'mintea_delivery', value: createHash('sha256').update(`mintea-mail:v1:${id(1)}:1`).digest('hex') }]);
      for (const content of [html, text]) {
        assert.match(content, /Mintea/);
        assert.match(content, /https:\/\/mintea-ai\.app\/family/);
        assert.match(content, /https:\/\/mintea-ai\.app\/help/);
        assert.doesNotMatch(content, /unsubscribe|preferences|recipient@example|70ac0000/i);
      }
      return Promise.resolve(accepted());
    },
  });

  assert.deepEqual(await run(), { attempted: 1, sent: 1, skipped: 1, held: 1, failed: 1, uncertain: 0 });
  assert.equal(providerRequests, 1);
  assert.deepEqual(calls[0], { name: 'access_notice_page', args: undefined });
  assert.deepEqual(calls[1], {
    name: 'begin_access_notice_handoff',
    args: {
      p_id: notice.id, p_recipient_id: notice.recipient_id, p_household_id: notice.household_id,
      p_kind: notice.kind, p_attempt: 3, p_email: 'recipient@example.test', p_payload_digest: digest,
    },
  });
  assert.deepEqual(calls[2], {
    name: 'finish_access_notice_handoff',
    args: { p_id: notice.id, p_recipient_id: notice.recipient_id, p_attempt: 3, p_provider_id: providerId },
  });
  const role = accessNoticeEmail(undefined, 'role');
  assert.equal(role.subject, accessNoticeEmail(undefined, 'shared-reader').subject);
  assert.match(role.text, /Your role in Family changed/);
  assert.doesNotMatch(role.html, /shared account|preferences|unsubscribe/i);
});

Deno.test('missing, mismatched, unconfirmed or inactive users authorize only an address-free retry', async () => {
  const { calls, run } = worker([row(1), row(2), row(3), row(4), row(5, 'role', 4)], {
    getUser: recipient => {
      const user = verifiedUser(recipient);
      switch (recipient) {
        case id(11): return null;
        case id(12): return { ...user, id: id(13) };
        case id(13): return { ...user, email_confirmed_at: undefined };
        case id(14): return { ...user, banned_until: '2999-01-01T00:00:00Z' };
        case id(15): return { ...user, deleted_at: '2026-12-26T00:00:00Z' };
      }
    },
    claim: () => 'failed',
    fetcher: () => assert.fail('Unavailable users cannot reach the provider'),
  });
  assert.deepEqual(await run(), { attempted: 0, sent: 0, skipped: 0, held: 0, failed: 5, uncertain: 0 });
  for (const call of calls.slice(1)) {
    assert.equal(call.name, 'begin_access_notice_handoff');
    assert.equal(call.args?.p_email, null);
    assert.equal(call.args?.p_payload_digest, null);
  }
  assert.equal(calls.at(-1)?.args?.p_attempt, 5);
});

Deno.test('provider failures are finalized once and a lost acceptance response does not trigger a retry', async () => {
  const { calls, run } = worker([row(1), row(2), row(3)], {
    fetcher: (_url, init) => {
      const key = new Headers(init?.headers).get('Idempotency-Key');
      if (key === 'access/' + id(2)) return Promise.resolve(accepted('not-a-uuid'));
      if (key === 'access/' + id(3)) return Promise.resolve(new Response('provider details', { status: 503 }));
      assert.equal(key, 'access/' + id(1));
      return Promise.resolve(accepted());
    },
    finish: args => {
      if (args?.p_id === id(1)) throw new Error('lost reply');
      return true;
    },
  });
  assert.deepEqual(await run(), { attempted: 3, sent: 0, skipped: 0, held: 0, failed: 2, uncertain: 1 });
  assert.deepEqual(calls.map(({ name }) => name), ['access_notice_page', ...Array(3).fill([
    'begin_access_notice_handoff', 'finish_access_notice_handoff',
  ]).flat()]);
  assert.deepEqual(calls.filter(({ name }) => name === 'finish_access_notice_handoff')
    .map(({ args }) => args?.p_provider_id), [providerId, null, null]);
});

Deno.test('a slow Auth lookup and failed or uncertain claims do not stall later Family recipients', async () => {
  const lateUser = Promise.withResolvers<ReturnType<typeof verifiedUser>>();
  const lateClaim = Promise.withResolvers<string>();
  const sends: (string | null)[] = [];
  const { calls, run } = worker([row(1), row(2), row(3), row(4), row(5)], {
    requestTimeoutMs: 20,
    getUser: recipient => recipient === id(11) ? lateUser.promise : verifiedUser(recipient),
    claim: args => {
      switch (args?.p_id) {
        case id(1): return 'failed';
        case id(2): return lateClaim.promise;
        case id(3): return { error: new Error('fixture RPC error') };
        case id(4): throw new Error('fixture lost the claim response');
        default: return 'ready';
      }
    },
    fetcher: (_url, init) => {
      sends.push(new Headers(init?.headers).get('Idempotency-Key'));
      return Promise.resolve(accepted());
    },
  });

  assert.deepEqual(await run(), { attempted: 1, sent: 1, skipped: 0, held: 0, failed: 1, uncertain: 3 });
  lateUser.resolve(verifiedUser(id(11)));
  lateClaim.resolve('ready');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sends, ['access/' + id(5)]);
  assert.deepEqual(calls.filter(({ name }) => name === 'begin_access_notice_handoff').map(({ args }) => args?.p_id),
    [id(1), id(2), id(3), id(4), id(5)]);
  assert.equal(calls[1].args?.p_email, null);
  assert.equal(calls[1].args?.p_payload_digest, null);
  assert.deepEqual(calls.filter(({ name }) => name === 'finish_access_notice_handoff').map(({ args }) => args?.p_id), [id(5)]);
});

Deno.test('an unrecognized claim and a stalled receipt write are uncertain without a second provider request', async () => {
  const lateReceipt = Promise.withResolvers<boolean>();
  const sends: (string | null)[] = [];
  const { calls, run } = worker([row(1), row(2), row(3)], {
    requestTimeoutMs: 20,
    claim: args => args?.p_id === id(1) ? 'unrecognized' : 'ready',
    finish: args => args?.p_id === id(2) ? lateReceipt.promise : true,
    fetcher: (_url, init) => {
      sends.push(new Headers(init?.headers).get('Idempotency-Key'));
      return Promise.resolve(accepted());
    },
  });

  assert.deepEqual(await run(), { attempted: 2, sent: 1, skipped: 0, held: 0, failed: 0, uncertain: 2 });
  lateReceipt.resolve(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sends, ['access/' + id(2), 'access/' + id(3)]);
  assert.deepEqual(calls.filter(({ name }) => name === 'finish_access_notice_handoff').map(({ args }) => args?.p_id), [id(2), id(3)]);
});

Deno.test('an invalid or duplicate access notice page fails before authorization', async () => {
  for (const page of [null, [row(1), row(1)], [row(1, 'role', 5)], Array.from({ length: 6 }, (_, index) => row(index))]) {
    const { calls, run } = worker(page);
    await assert.rejects(run(), /Could not load pending access notices/);
    assert.deepEqual(calls, [{ name: 'access_notice_page', args: undefined }]);
  }
});

Deno.test('a stalled access notice page never starts a late handoff', async () => {
  const waiting = Promise.withResolvers<unknown>();
  const { calls, run } = worker(waiting.promise, { requestTimeoutMs: 25 });
  await assert.rejects(run(), /Could not load pending access notices/);
  waiting.resolve([row(1)]);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, [{ name: 'access_notice_page', args: undefined }]);
});

Deno.test('a throttled Family claim defers the rest of the page and preserves earlier outcomes', async () => {
  const sends: (string | null)[] = [];
  const { calls, run } = worker([row(1), row(2), row(3)], {
    claim: args => args?.p_id === id(2)
      ? { error: { code: 'PT429', hint: '25', details: 'private database details' } } : 'ready',
    fetcher: (_url, init) => {
      sends.push(new Headers(init?.headers).get('Idempotency-Key'));
      return Promise.resolve(accepted());
    },
  });

  assert.deepEqual(await run(), {
    attempted: 1, sent: 1, skipped: 0, held: 0, failed: 0, uncertain: 0, deferred: 1, retryAfterSeconds: 25,
  });
  assert.deepEqual(sends, ['access/' + id(1)]);
  assert.deepEqual(calls.map(({ name, args }) => [name, args?.p_id]), [
    ['access_notice_page', undefined], ['begin_access_notice_handoff', id(1)],
    ['finish_access_notice_handoff', id(1)], ['begin_access_notice_handoff', id(2)],
  ]);
});

Deno.test('a Family provider daily quota pauses both channels and finalizes the original failed attempt once', async () => {
  const sends: (string | null)[] = [];
  const { calls, run } = worker([row(1), row(2, 'role', 2), row(3)], {
    pause: () => false,
    fetcher: (_url, init) => {
      const key = new Headers(init?.headers).get('Idempotency-Key');
      sends.push(key);
      return Promise.resolve(key === 'access/' + id(2)
        ? Response.json({ name: 'daily_quota_exceeded', message: 'private provider body' }, {
          status: 429, headers: { 'Retry-After': '30' },
        }) : accepted());
    },
  });

  const originalNow = Date.now;
  try {
    Date.now = () => Date.parse('2026-12-31T12:00:00.250Z');
    assert.deepEqual(await run(), {
      attempted: 2, sent: 1, skipped: 0, held: 0, failed: 1, uncertain: 1, rateLimited: 1, retryAfterSeconds: 43_200,
    });
  } finally {
    Date.now = originalNow;
  }
  assert.deepEqual(sends, ['access/' + id(1), 'access/' + id(2)]);
  assert.deepEqual(calls.filter(({ name }) => name === 'pause_notification_email_provider'), [
    { name: 'pause_notification_email_provider', args: { p_seconds: 43_200 } },
  ]);
  assert.deepEqual(calls.filter(({ name }) => name === 'finish_access_notice_handoff').map(({ args }) => args), [
    { p_id: id(1), p_recipient_id: id(11), p_attempt: 1, p_provider_id: providerId },
    { p_id: id(2), p_recipient_id: id(12), p_attempt: 3, p_provider_id: null },
  ]);
});
