import assert from 'node:assert/strict';
import { runAccountDeletion } from './accountDeletion.ts';
import { PlaidApiError, PlaidDispatchWindowClosed, preparePlaidRequest, removePlaidAuthorization } from './plaid.ts';
import { plaidAutomationSignal, PlaidAutomationPaused } from './plaidAutomation.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';

const fakeEnv: Record<string, string> = { PLAID_CLIENT_ID: 'fixture-client',
  PLAID_SECRET_SANDBOX: 'fixture-sandbox-secret', PLAID_SECRET_PRODUCTION: 'fixture-live-secret' };
const noSend: typeof fetch = () => {
  throw new Error('Unexpected external request');
};

function prepare<T>(path: string, body: Record<string, unknown>, environment: PlaidEnvironment, request: typeof fetch, timeoutMs?: number) {
  const originalEnvGet = Deno.env.get;
  Deno.env.get = (name) => fakeEnv[name];
  try {
    return preparePlaidRequest<T>(path, body, environment, { request, timeoutMs });
  } finally {
    Deno.env.get = originalEnvGet;
  }
}

Deno.test('Plaid pins approved routes to their environment before preparing credentials', async () => {
  for (const path of ['https://other.example.test/item/get', '//other.example.test/item/get', '/item/get?extra=1',
    '/item/get#extra', '/item/remove/../get', '/item/get/', '/future/endpoint']) {
    // No environment permissions are granted to this test. Invalid routes fail
    // before the function tries to read credentials.
    assert.throws(() => preparePlaidRequest(path, {}, 'sandbox', { request: noSend }), /Invalid Plaid request configuration/);
  }

  for (const environment of ['sandbox', 'production'] as const) {
    const dispatch = prepare<{ fixture: boolean }>('/transactions/sync', { access_token: 'synthetic-token' }, environment,
      (input, init) => {
        assert.equal(input, `https://${environment}.plaid.com/transactions/sync`);
        assert.equal(init?.method, 'POST');
        assert.equal(init.redirect, 'error');
        assert.equal(init.cache, 'no-store');
        assert.equal(init.credentials, 'omit');
        assert.equal(init.referrerPolicy, 'no-referrer');
        assert.deepEqual(JSON.parse(String(init.body)), {
          client_id: 'fixture-client', access_token: 'synthetic-token',
          secret: environment === 'sandbox' ? 'fixture-sandbox-secret' : 'fixture-live-secret',
        });
        return Promise.resolve(Response.json({ fixture: true }));
      });
    assert.deepEqual(await dispatch(), { fixture: true });
  }
  assert.throws(() => prepare('/item/get', { access_token: 'a'.repeat(256 * 1024) }, 'sandbox', noSend), /size limit/);
});

Deno.test('redirected, partial, malformed and oversized Plaid replies are inconclusive', async () => {
  const moved = new Response(null, { status: 307, headers: { Location: 'https://other.example.test' } });
  const wrongOrigin = Response.json({ request_id: 'fixture' });
  Object.defineProperty(wrongOrigin, 'url', { value: 'https://other.example.test/item/remove' });
  const followedRedirect = Response.json({ request_id: 'fixture' });
  Object.defineProperty(followedRedirect, 'redirected', { value: true });
  for (const response of [moved, wrongOrigin, followedRedirect, Response.json({}, { status: 206 }),
    new Response('{', { status: 400 }), Response.json([]), new Response(Uint8Array.of(255)), new Response(null)]) {
    const dispatch = prepare('/item/remove', {}, 'sandbox', () => Promise.resolve(response));
    await assert.rejects(dispatch(), { name: 'PlaidTransportError', code: 'invalid_response' });
  }
  let cancelled = false;
  const tooLarge = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(4 * 1024 * 1024));
      controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1));
    },
    cancel() { cancelled = true; },
  });
  const declared = new Response('{}', { headers: { 'Content-Length': String(8 * 1024 * 1024 + 1) } });
  const errorBody = new Response(new Uint8Array(64 * 1024 + 1), { status: 400 });
  for (const response of [declared, new Response(tooLarge), errorBody]) {
    const dispatch = prepare('/item/remove', {}, 'sandbox', () => Promise.resolve(response));
    await assert.rejects(dispatch(), { name: 'PlaidTransportError', code: 'response_too_large' });
  }
  assert.equal(cancelled, true);
});

Deno.test('Plaid cancels before dispatch and applies the deadline to both headers and streamed JSON', async () => {
  const caller = new AbortController();
  caller.abort(new Error('private cancellation detail'));
  let dispatched = false;
  await assert.rejects(prepare('/item/get', {}, 'sandbox', () => {
    dispatched = true;
    return Promise.resolve(Response.json({}));
  })(caller.signal), { name: 'PlaidTransportError', code: 'cancelled' });
  assert.equal(dispatched, false);

  const stalledHeaders = prepare('/item/get', {}, 'sandbox', (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('private provider detail')), { once: true });
    }), 15);
  await assert.rejects(stalledHeaders(), { name: 'PlaidTransportError', code: 'timeout' });

  for (const cancelFromCaller of [false, true]) {
    const controller = new AbortController();
    let bodyCancelled = false;
    const body = new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode('{')); },
      cancel() { bodyCancelled = true; },
    });
    const dispatch = prepare('/item/get', {}, 'sandbox', () => Promise.resolve(new Response(body)), cancelFromCaller ? 1000 : 15);
    const pending = dispatch(controller.signal);
    if (cancelFromCaller) queueMicrotask(() => controller.abort());
    await assert.rejects(pending, { name: 'PlaidTransportError', code: cancelFromCaller ? 'cancelled' : 'timeout' });
    assert.equal(bodyCancelled, true);
  }
});

Deno.test('Plaid checks the live dispatch window immediately before fetch', async () => {
  for (const path of ['/link/token/create', '/item/public_token/exchange']) {
    const dispatch = prepare(path, {}, 'production', () => assert.fail('Expired admission reached the transport'));
    await assert.rejects(dispatch(undefined, performance.now() - 1), PlaidDispatchWindowClosed);
  }
});

async function fixtureAutomationSignal(budget: number) {
  const admin = { rpc: () => ({ abortSignal: () => Promise.resolve({ data: { budget_ms: budget, revision: null, account_ids: null } }) }) } as unknown as
    Parameters<typeof plaidAutomationSignal>[0];
  const signal = await plaidAutomationSignal(admin, 'fixture-household', { id: 'fixture-item', plaidEnvironment: 'production' });
  assert.ok(signal);
  return signal;
}

Deno.test('Plaid does not dispatch past the automation deadline before its timer fires', async () => {
  const original = Object.getOwnPropertyDescriptor(performance, 'now');
  let now = 1_000;
  try {
    Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
    for (const budget of [1_000, 395_000]) {
      const coverage = await fixtureAutomationSignal(budget);
      const dispatch = prepare('/transactions/sync', {}, 'production', () => assert.fail('Expired coverage reached Plaid'));
      now += budget + 1;
      assert.equal(coverage.aborted, false);
      await assert.rejects(dispatch(coverage), budget === 1_000
        ? PlaidAutomationPaused : { name: 'PlaidTransportError', code: 'cancelled' });
    }
  } finally {
    if (original) Object.defineProperty(performance, 'now', original);
    else Reflect.deleteProperty(performance, 'now');
  }
});

Deno.test('a provider timeout stays retryable when paid coverage expires before the rejection arrives', async () => {
  const coverage = await fixtureAutomationSignal(100);
  const dispatch = prepare('/transactions/sync', {}, 'production', (_request, init) => new Promise((_resolve, reject) => {
    coverage.addEventListener('abort', () => {
      assert.ok(init?.signal?.aborted);
      reject(new Error('Delayed transport rejection'));
    }, { once: true });
  }), 10);
  await assert.rejects(dispatch(coverage), { name: 'PlaidTransportError', code: 'timeout' });
  assert.ok(coverage.reason instanceof PlaidAutomationPaused);
});

Deno.test('Plaid exceptions retain only the fields required for recovery and retry', async () => {
  const provider = prepare('/item/public_token/exchange', {}, 'sandbox', () => Promise.resolve(Response.json({
    error_type: 'INVALID_REQUEST', error_code: 'INVALID_FIELD', request_id: 'fixture-id-to-discard',
    error_message: 'fixture-private-provider-message', display_message: 'fixture-sensitive-display', extra: 'fixture-secret',
  }, { status: 400 })));
  await assert.rejects(provider(), (error: unknown) => {
    assert.ok(error instanceof PlaidApiError);
    assert.equal(error.status, 400);
    assert.equal(error.type, 'INVALID_REQUEST');
    assert.equal(error.code, 'INVALID_FIELD');
    assert.equal(error.hasRequestId, true);
    assert.equal(error.hasGrantFields, false);
    assert.doesNotMatch(Deno.inspect(error), /fixture-id|fixture-private|fixture-sensitive|fixture-secret/);
    return true;
  });
  for (const value of [{ error_code: 'invalid response' }, { error_code: 'INVALID_FIELD', access_token: 'fixture-grant' },
    { error_code: 'INVALID_FIELD', item_id: null }]) {
    const dispatch = prepare('/item/public_token/exchange', {}, 'sandbox', () => Promise.resolve(Response.json(value, { status: 400 })));
    await assert.rejects(dispatch(), { name: 'PlaidTransportError', code: 'invalid_response' });
  }
  const unavailable = prepare('/item/get', {}, 'sandbox', () =>
    Promise.reject(new Error('Fixture request failed with fixture-secret in its body')));
  await assert.rejects(unavailable(), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'PlaidTransportError');
    assert.doesNotMatch(Deno.inspect(error), /fixture-secret/);
    return true;
  });
});

Deno.test('account deletion requires verified removal or an authoritative already-missing Item', async () => {
  for (const [reply, confirmsRemoval] of [
    [Response.json({ request_id: 'fixture-removal' }), true],
    [Response.json({ error_code: 'ITEM_NOT_FOUND' }, { status: 400 }), true],
    [Response.json({ error_code: 'ITEM_NOT_FOUND' }, { status: 404 }), true],
    [Response.json({ error_code: 'ITEM_NOT_FOUND' }, { status: 503 }), false],
    [Response.json({ error_code: 'ITEM_NOT_FOUND', item_id: 'synthetic-item' }, { status: 400 }), false],
    [Response.json({ error_code: 'INVALID_ACCESS_TOKEN' }, { status: 400 }), false],
    [Response.json({}), false],
    [new Response(null, { status: 307, headers: { Location: 'https://other.example.test' } }), false],
  ] as const) {
    const calls: string[] = [];
    const deletion = runAccountDeletion({
      prepare: () => Promise.resolve({ blockedReason: null, itemIds: ['synthetic-item'] }),
      disconnect: (itemId) => {
        calls.push(itemId);
        return removePlaidAuthorization('synthetic-credential', 'production', undefined,
          (path, body, environment, signal) => prepare<{ request_id?: string }>(path, body, environment, (input, init) => {
            assert.equal(input, 'https://production.plaid.com/item/remove');
            assert.equal(init?.redirect, 'error');
            return Promise.resolve(reply);
          })(signal));
      },
      finishDatabase: () => {
        calls.push('database');
        return Promise.resolve({ outcome: 'household-deleted', connectionsRemoved: 1 });
      },
      deleteIdentity: () => {
        calls.push('identity');
        return Promise.resolve();
      },
    });
    if (confirmsRemoval) {
      assert.deepEqual(await deletion, { deleted: true, outcome: 'household-deleted', connectionsRemoved: 1 });
      assert.deepEqual(calls, ['synthetic-item', 'database', 'identity']);
    } else {
      await assert.rejects(deletion);
      assert.deepEqual(calls, ['synthetic-item']);
    }
  }
});
