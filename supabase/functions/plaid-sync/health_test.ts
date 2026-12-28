import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { PlaidApiError } from '../_shared/plaid.ts';
import { recordItemError, refreshRealtimeBalancesIfDue, syncCachedBalances, syncFailureInfo, syncTransactions } from '../_shared/sync.ts';
import { finishPlaidSetup } from '../_shared/plaidSetup.ts';
import { readPlaidItemErrorCode } from '../_shared/plaidConsent.ts';

type Admin = Parameters<typeof recordItemError>[0];
const item = { id: 'fixture-item', householdId: 'fixture-household' };
const startedAt = '2026-12-25T12:00:00Z';

Deno.test('permanent Plaid coverage loss is recorded with the current Item fences', async () => {
  for (const [code, cursor] of [['ITEM_NOT_SUPPORTED', 'cursor'], ['INSTITUTION_NO_LONGER_SUPPORTED', null]] as const) {
    const calls: unknown[][] = [];
    const query: Record<string, unknown> = {
      maybeSingle: () => ({ error: null, data: { id: item.id } }),
    };
    for (const method of ['from', 'update', 'eq', 'is', 'lte', 'neq', 'select']) {
      query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
    }
    const failure = new PlaidApiError(400, { error_code: code, error_message: 'private provider text' });
    assert.equal(await recordItemError(query as unknown as Admin, item, failure, { startedAt, cursor, revision: startedAt }), true);
    assert.deepEqual(calls, [
      ['from', 'plaid_items'], ['update', { status: 'error', error_code: code, error_message: null }],
      ['eq', 'id', item.id], ['eq', 'household_id', item.householdId], ['is', 'disconnect_requested_at', null],
      ['neq', 'status', 'revoked'], ['eq', 'updated_at', startedAt], [cursor ? 'eq' : 'is', 'transactions_cursor', cursor],
      ['select', 'id'],
    ]);
    assert.equal(syncFailureInfo(failure).reconnect, false);
  }
});

Deno.test('temporary and product-specific Plaid errors leave saved Item health available for later checks', async () => {
  const admin = { from: () => assert.fail('Transient errors must leave Item health alone') } as unknown as Admin;
  for (const error_code of ['INSTITUTION_NOT_AVAILABLE', 'INSTITUTION_DOWN', 'INSTITUTION_NOT_RESPONDING', 'PRODUCTS_NOT_SUPPORTED']) {
    await recordItemError(admin, item, new PlaidApiError(400, { error_code }), { startedAt });
  }
});

Deno.test('only evidence from the intended Item can establish a rejected reconnect', () => {
  const error = { error_code: 'ITEM_NOT_SUPPORTED', error_message: 'not displayed' };
  assert.equal(readPlaidItemErrorCode({ item_id: 'another', error }, item.id), null);
  assert.equal(readPlaidItemErrorCode({ item_id: item.id, error: 'unavailable' }, item.id), null);
  assert.equal(readPlaidItemErrorCode({ item_id: item.id, error: { error_code: 4 } }, item.id), null);
  assert.equal(readPlaidItemErrorCode({ item_id: item.id, error }, item.id), 'ITEM_NOT_SUPPORTED');
});

Deno.test('a revoked or superseded queued Item is skipped before any new transaction request', async () => {
  for (const blocked of [true, false]) {
    const admin = createClient('https://db.example.test', 'synthetic-key', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch(input, init) {
        const url = new URL(String(input));
        assert.equal(init?.method, 'GET');
        assert.equal(url.searchParams.get('status'), 'neq.revoked');
        assert.equal(url.searchParams.get('disconnect_requested_at'), 'is.null');
        assert.equal(url.searchParams.get('setup_pending'), 'eq.false');
        return Promise.resolve(Response.json(blocked ? [] : [{ updated_at: startedAt, transactions_cursor: 'different' }]));
      } },
    });
    const pending = syncTransactions(admin, { ...item, cursor: null, accessToken: 'synthetic', plaidEnvironment: 'sandbox' });
    if (blocked) await assert.rejects(pending, (error: unknown) => syncFailureInfo(error).code === 'MTS02');
    else assert.equal((await pending).superseded, true);
  }
});

Deno.test('mandatory setup preserves real provider health against the exact pending owner revision', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvGet = Deno.env.get;
  const revision = '2026-12-25T11:59:59.987626Z';
  const ownerId = 'owner-in-fixture';
  const patches: { filters: Record<string, string>; body: unknown }[] = [];
  let currentStatus = 'error';
  let currentCode = 'INITIAL_SETUP_PENDING';
  const admin = createClient('https://db.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch(input, init) {
      const url = new URL(String(input));
      if (url.pathname === '/rest/v1/rpc/read_plaid_permission_dispatch') {
        return Promise.resolve(Response.json({ budget_ms: null, revision: null, account_ids: null }));
      }
      assert.equal(url.pathname, '/rest/v1/plaid_items');
      if (init?.method === 'GET') return Promise.resolve(Response.json([{
        setup_pending: true, institution_name: null, status: currentStatus, error_code: currentCode, updated_at: revision,
      }]));
      assert.equal(init?.method, 'PATCH');
      patches.push({ filters: Object.fromEntries(url.searchParams), body: JSON.parse(String(init?.body)) });
      return Promise.resolve(Response.json({ id: item.id }));
    } },
  });
  try {
    Deno.env.get = () => 'synthetic';
    for (const [code, status, errorCode] of [
      ['ITEM_NOT_SUPPORTED', 'error', 'INITIAL_SETUP_PENDING'],
      ['ITEM_LOGIN_REQUIRED', 'error', 'INITIAL_SETUP_PENDING'],
      ['USER_PERMISSION_REVOKED', 'error', 'INITIAL_SETUP_PENDING'],
      ['INSTITUTION_DOWN', 'error', 'INITIAL_SETUP_PENDING'],
      ['ITEM_LOGIN_REQUIRED', 'pending_expiration', 'PENDING_EXPIRATION'],
    ]) {
      currentStatus = status;
      currentCode = errorCode;
      globalThis.fetch = (url) => {
        assert.equal(String(url), 'https://sandbox.plaid.com/accounts/get');
        return Promise.resolve(Response.json({ error_code: code, error_message: 'Never store this' }, { status: 400 }));
      };
      await assert.rejects(finishPlaidSetup(admin, {
        ...item, ownerId, accessToken: 'synthetic', plaidEnvironment: 'sandbox',
      }), (failure: unknown) => failure instanceof PlaidApiError && failure.code === code);
    }
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnvGet;
  }
  assert.deepEqual(patches, [
    { status: 'error', error_code: 'SETUP_ACCOUNTS_UNSUPPORTED', error_message: null },
    { status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED', error_message: null },
    { status: 'revoked', error_code: 'USER_PERMISSION_REVOKED', error_message: null },
  ].map((body) => ({
    filters: { id: 'eq.' + item.id, household_id: 'eq.' + item.householdId, disconnect_requested_at: 'is.null',
      status: 'neq.revoked', updated_at: 'eq.' + revision, owner_user_id: 'eq.' + ownerId, setup_pending: 'eq.true', select: 'id' },
    body,
  })));
});

Deno.test('setup sends the pre-request revision with microsecond precision and stops after a conflict', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvGet = Deno.env.get;
  const version = '2026-12-25T13:02:00.123456+00:00';
  const requests: string[] = [];
  const admin = createClient('https://db.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch(input, init) {
      const url = new URL(String(input));
      if (url.pathname === '/rest/v1/rpc/read_plaid_permission_dispatch') {
        return Promise.resolve(Response.json({ budget_ms: null, revision: null, account_ids: null }));
      }
      requests.push(url.pathname);
      if (init?.method === 'GET') {
        assert.equal(url.pathname, '/rest/v1/plaid_items');
        return Promise.resolve(Response.json([{
          setup_pending: true, institution_name: 'Fixture bank', updated_at: version, status: 'error',
          error_code: 'INITIAL_SETUP_PENDING',
        }]));
      }
      assert.equal(init?.method, 'POST');
      assert.equal(url.pathname, '/rest/v1/rpc/finish_plaid_setup');
      const args = JSON.parse(String(init?.body));
      assert.equal(args.p_expected_updated_at, version);
      assert.equal(args.p_accounts[0].current_balance_cents, 520);
      return Promise.resolve(Response.json({ code: 'MTS03', message: 'Bank setup changed during refresh' }, { status: 400 }));
    } },
  });
  try {
    Deno.env.get = () => 'synthetic';
    globalThis.fetch = (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/rest/v1/rpc/read_plaid_permission_dispatch') {
        return Promise.resolve(Response.json({ budget_ms: null, revision: null, account_ids: null }));
      }
      assert.equal(url.origin, 'https://sandbox.plaid.com');
      requests.push(url.pathname);
      return Promise.resolve(Response.json({ accounts: [{ account_id: 'cash', name: 'Cash', type: 'depository',
        balances: { current: 5.2, iso_currency_code: 'USD', available: null, limit: null } }] }));
    };
    await assert.rejects(finishPlaidSetup(admin, {
      ...item, ownerId: 'owner', accessToken: 'synthetic', plaidEnvironment: 'sandbox',
    }), { status: 409, message: /Bank setup changed/ });
    assert.deepEqual(requests, ['/rest/v1/plaid_items', '/accounts/get', '/rest/v1/rpc/finish_plaid_setup']);
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnvGet;
  }
});

Deno.test('account discovery cannot turn a cached balance denial into a transaction outage', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvGet = Deno.env.get;
  const cursor = 'opening-cursor';
  try {
    Deno.env.get = () => 'synthetic';
    for (const prior of ['none', 'paid', 'cached', 'superseded']) {
      const superseded = prior === 'superseded';
      const older = '2026-12-25T11:58:00.105243Z';
      const patches: unknown[] = [];
      const admin = createClient('https://db.example.test', 'synthetic-key', {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch(input, init) {
          const url = new URL(String(input));
          if (url.pathname === '/rest/v1/rpc/read_plaid_permission_dispatch') {
            return Promise.resolve(Response.json({ budget_ms: null, revision: null, account_ids: null }));
          }
          assert.ok(['/rest/v1/plaid_items', '/rest/v1/accounts', '/rest/v1/categories'].includes(url.pathname));
          if (init?.method === 'GET') return Promise.resolve(Response.json(url.pathname.endsWith('plaid_items')
            ? [{ updated_at: startedAt, transactions_cursor: cursor,
              balance_health_started_at: prior === 'none' ? null : older,
              balance_refresh_claimed_at: prior === 'paid' ? older : null }] : []));
          assert.equal(init?.method, 'PATCH');
          assert.equal(url.pathname, '/rest/v1/plaid_items');
          patches.push({ filters: Object.fromEntries(url.searchParams), body: JSON.parse(String(init?.body)) });
          return Promise.resolve(Response.json(superseded ? null : { id: item.id }));
        } },
      });
      const requests: string[] = [];
      globalThis.fetch = (input) => {
        const path = new URL(String(input)).pathname;
        requests.push(path);
        if (path === '/transactions/sync') return Promise.resolve(Response.json({
          added: [{ account_id: 'new-account', transaction_id: 'one' }], removed: [], modified: [],
          next_cursor: 'next', has_more: false,
        }));
        assert.equal(path, '/accounts/get');
        return Promise.resolve(Response.json({ error_code: 'ITEM_NOT_SUPPORTED' }, { status: 400 }));
      };
      await assert.rejects(syncTransactions(admin, { ...item, cursor, accessToken: 'fixture', plaidEnvironment: 'sandbox' }),
        (failure: unknown) => {
          assert.deepEqual(syncFailureInfo(failure), {
            stage: 'account-discovery', code: superseded ? undefined : 'ITEM_NOT_SUPPORTED', reconnect: false,
          });
          return true;
        });
      assert.deepEqual(requests, ['/transactions/sync', '/accounts/get']);
      assert.deepEqual(patches, [{
        filters: { id: 'eq.' + item.id, household_id: 'eq.' + item.householdId, disconnect_requested_at: 'is.null',
          status: 'neq.revoked', updated_at: 'eq.' + startedAt, transactions_cursor: 'eq.' + cursor, select: 'id',
          ...(prior === 'cached' || superseded ? { balance_health_started_at: 'eq.' + older } : {}) },
        body: { cached_balance_error_code: 'ITEM_NOT_SUPPORTED',
          ...(prior === 'cached' || superseded ? { balance_health_started_at: null } : {}) },
      }]);
    }
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnvGet;
  }
});

for (const [scenario, realtime, status, code, health] of [
  ['unsupported paid balance', true, 400, 'INSTITUTION_NO_LONGER_SUPPORTED', 'error'],
  ['unsupported cached balance', false, 400, 'ITEM_NOT_SUPPORTED', 'error'],
  ['sign-in required', true, 400, 'ITEM_LOGIN_REQUIRED', 'login_required'],
  ['revoked permission', true, 400, 'USER_PERMISSION_REVOKED', 'revoked'],
  ['temporary rejection', true, 400, 'INSTITUTION_NOT_AVAILABLE', null],
  ['provider outage', true, 503, 'INSTITUTION_DOWN', null],
] as const) {
  Deno.test(`balance sync preserves health and claim order on ${scenario}`, async () => {
    const requests: { url: URL; method?: string; body: Record<string, unknown> }[] = [];
    const admin = createClient('https://db.example.test', 'synthetic-key', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch(input, init) {
        const url = new URL(String(input));
        if (url.pathname === '/rest/v1/rpc/read_plaid_permission_dispatch') {
          return Promise.resolve(Response.json({ budget_ms: null, revision: null, account_ids: null }));
        }
        requests.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
        return Promise.resolve(url.pathname.endsWith('/begin_plaid_balance_observation')
          ? Response.json(startedAt) : init?.method === 'PATCH' ? Response.json({ id: item.id }) : new Response(null, { status: 204 }));
      } },
    });
    const originalFetch = globalThis.fetch;
    const originalEnvGet = Deno.env.get;
    const providerRequests: string[] = [];
    try {
      Deno.env.get = () => 'synthetic';
      globalThis.fetch = (input) => {
        providerRequests.push(String(input));
        return Promise.resolve(Response.json({ error_code: code, error_message: 'Private detail' }, { status }));
      };
      const refresh = realtime ? refreshRealtimeBalancesIfDue : syncCachedBalances;
      await assert.rejects(refresh(admin, {
        ...item, plaidEnvironment: 'sandbox', accessToken: 'synthetic', lastBalanceRefreshedAt: null,
      }), (error: unknown) => error instanceof PlaidApiError && error.code === code);
    } finally {
      globalThis.fetch = originalFetch;
      Deno.env.get = originalEnvGet;
    }

    const releasing = realtime && status === 400;
    assert.deepEqual(providerRequests, ['https://sandbox.plaid.com/accounts/' + (realtime ? 'balance/get' : 'get')]);
    // Consume the observation token before releasing its paid claim.
    assert.deepEqual(requests.map(({ url, method }) => [method, url.pathname]), [
      ['POST', '/rest/v1/rpc/begin_plaid_balance_observation'],
      ...(health ? [['PATCH', '/rest/v1/plaid_items']] : []),
      ...(releasing ? [['POST', '/rest/v1/rpc/release_plaid_balance_claim']] : []),
    ]);
    const scope = { p_item_id: item.id, p_household_id: item.householdId };
    assert.deepEqual(requests[0].body, { ...scope, p_realtime: realtime });
    if (health) {
      assert.deepEqual(requests[1].body, health === 'error'
        ? { [realtime ? 'realtime_balance_error_code' : 'cached_balance_error_code']: code, balance_health_started_at: null }
        : { status: health, error_code: code, error_message: null, balance_health_started_at: null });
      assert.deepEqual(Object.fromEntries(requests[1].url.searchParams), {
        id: 'eq.' + item.id, household_id: 'eq.' + item.householdId, disconnect_requested_at: 'is.null',
        balance_health_started_at: 'eq.' + startedAt, balance_observation_started_at: 'eq.' + startedAt, setup_pending: 'eq.false',
        status: 'neq.revoked', select: 'id',
        ...(realtime ? { balance_refresh_claimed_at: 'eq.' + startedAt } : {}),
      });
    }
    if (releasing) assert.deepEqual(requests.at(-1)!.body, { ...scope, p_started_at: startedAt });
  });
}
