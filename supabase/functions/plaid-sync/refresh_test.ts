import assert from 'node:assert/strict';
import { plaidAccountRefreshFeedback } from '../../../packages/core/src/domain/plaidSync.ts';

type Route = (request: Request) => Promise<Response>;
let route: Route | undefined;
const originalServe = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
try {
  Object.defineProperty(Deno, 'serve', { value: (handler: Route) => { route = handler; } });
  await import('./index.ts');
} finally {
  Object.defineProperty(Deno, 'serve', originalServe);
}

const owner = '11111111-1111-4111-8111-111111111111';
const household = '22222222-2222-4222-8222-222222222222';
const database = 'https://db.example.test';
const itemId = 'fixture-item';

async function refreshFixture(body: unknown, {
  environment = 'production', itemCount = 1, recentLiveBalance = false,
  cachedReceipt = { applied: true, accounts_updated: 1, accounts_expected: 1, cached_unsupported: false } as {
    applied: boolean; accounts_updated: number; accounts_expected: number | null; cached_unsupported: boolean | null;
  },
} = {}) {
  assert.ok(route);
  const originalFetch = globalThis.fetch;
  const originalEnv = Deno.env.get;
  const providerPaths: string[] = [];
  const balanceCalls: Array<[string, boolean | undefined]> = [];
  const now = new Date();
  const observedAt = now.toISOString();
  const items = Array.from({ length: itemCount }, (_, index) => ({
    id: index === 0 ? itemId : `${itemId}-${index}`, plaid_item_id: 'provider-item',
    status: 'good', updated_at: observedAt, transactions_cursor: 'previous-cursor',
    last_balance_refreshed_at: recentLiveBalance ? observedAt : null,
    plaid_environment: environment, plaid_item_secrets: { access_token: 'synthetic' },
  }));
  const claims = { sub: owner, aal: 'aal1', session_id: 'synthetic-session', exp: Math.floor(now.getTime() / 1000) + 60 };
  const token = ['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify(claims)).replace(/=+$/, ''), 'c2ln'].join('.');

  try {
    Deno.env.get = (name) => name === 'SUPABASE_URL' ? database : 'synthetic';
    globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (url.origin !== database) {
        assert.equal(url.host, `${environment}.plaid.com`);
        providerPaths.push(path);
        if (path === '/item/get') {
          return Promise.resolve(Response.json({ item: { item_id: 'provider-item', error: null } }));
        }
        if (path === '/transactions/sync') {
          return Promise.resolve(Response.json({
            added: [], modified: [], removed: [], next_cursor: 'next-cursor', has_more: false,
          }));
        }
        assert.ok(path === '/accounts/get' || path === '/accounts/balance/get');
        const accounts = path === '/accounts/get' && !cachedReceipt.accounts_updated ? [] : [{ account_id: 'checking',
          balances: { current: 1.23, available: null, limit: null, iso_currency_code: 'USD' } }];
        return Promise.resolve(Response.json({ accounts }));
      }

      if (path === '/auth/v1/user') return Promise.resolve(Response.json({ id: owner }));
      if (path === '/rest/v1/profiles') return Promise.resolve(Response.json([{ household_id: household }]));
      if (path === '/rest/v1/plaid_items') {
        if (init?.method === 'PATCH') return Promise.resolve(Response.json({ id: itemId }));
        const id = url.searchParams.get('id');
        return Promise.resolve(Response.json(id ? items.filter((item) => `eq.${item.id}` === id) : items));
      }
      const rpc = path.split('/').at(-1)!;
      switch (rpc) {
        case 'financial_mfa_authorized_for_session': return Promise.resolve(Response.json(true));
        case 'apply_reviewed_plaid_transaction_sync':
          return Promise.resolve(Response.json({ applied: true, added: 0, modified: 0, removed: 0, accounts_imported: 0 }));
        case 'claim_plaid_production_balance':
          // An enabled, funded policy would grant a live dispatch if consulted.
          balanceCalls.push([rpc, undefined]);
          return Promise.resolve(Response.json({
            started_at: observedAt, expires_at: new Date(now.getTime() + 60_000).toISOString(), cached_only: false,
          }));
        case 'begin_plaid_balance_observation':
          balanceCalls.push([rpc, JSON.parse(String(init?.body)).p_realtime]);
          return Promise.resolve(Response.json(observedAt));
        case 'apply_plaid_cached_balance_observation':
          balanceCalls.push([rpc, JSON.parse(String(init?.body)).p_realtime]);
          return Promise.resolve(Response.json(cachedReceipt));
        case 'apply_plaid_realtime_balance_observation':
          balanceCalls.push([rpc, JSON.parse(String(init?.body)).p_realtime]);
          return Promise.resolve(Response.json({ applied: true, accounts_updated: 1, accounts_expected: 1 }));
        default: assert.fail(`Unexpected fixture request ${path}`);
      }
    };
    const response = await route(new Request(`${database}/functions/v1/plaid-sync`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    }));
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return { result, providerPaths, balanceCalls };
  } finally {
    Deno.env.get = originalEnv;
    globalThis.fetch = originalFetch;
  }
}

Deno.test('bulk, individual, and unrecognized Production refresh requests use cached observations under a funded policy', async () => {
  for (const [body, itemCount, expected] of [[{}, 2, 2], [{ itemId }, 2, 1], [{ liveBalance: true, environment: 'sandbox' }, 1, 1]] as const) {
    const { result, providerPaths, balanceCalls } = await refreshFixture(body, { itemCount });
    assert.deepEqual(providerPaths, Array.from({ length: expected }, () => ['/transactions/sync', '/accounts/get']).flat());
    assert.deepEqual(balanceCalls, Array.from({ length: expected }, () => [
      ['begin_plaid_balance_observation', false], ['apply_plaid_cached_balance_observation', undefined],
    ]).flat());
    assert.equal(result.transactionsSynced, expected);
    assert.equal(result.accountsUpdated, expected);
    assert.equal(result.balanceRefreshes, 0);
    assert.equal(result.cachedBalanceFallback, true);
    assert.deepEqual(result.balanceObservations, Array.from({ length: expected }, (_, index) => ({
      itemId: index === 0 ? itemId : `${itemId}-${index}`, outcome: 'complete',
    })));
    assert.match(plaidAccountRefreshFeedback(result).notice?.message ?? '', /last available balances/);
  }
});

Deno.test('an ordinary Production refresh preserves a recent live balance and reports cached-only access', async () => {
  const { result, providerPaths, balanceCalls } = await refreshFixture({}, { recentLiveBalance: true });
  assert.deepEqual(providerPaths, ['/transactions/sync']);
  assert.deepEqual(balanceCalls, []);
  assert.equal(result.accountsUpdated, 0);
  assert.equal(result.balanceRefreshes, 0);
  assert.equal(result.cachedBalanceFallback, true);
  assert.deepEqual(result.balanceObservations, [{ itemId, outcome: 'unchanged' }]);
});

Deno.test('a cached observation reports partial, missing or retained unsupported coverage without a live request', async () => {
  for (const [accounts_updated, accounts_expected, cached_unsupported, outcome, partial, missing] of [
    [1, 2, false, 'incomplete', 1, 0],
    [0, 2, false, 'incomplete', 0, 1],
    [1, 1, true, 'unsupported', 0, 0],
    [0, null, null, 'unchanged', 0, 0],
  ] as const) {
    const { result, providerPaths } = await refreshFixture({}, {
      cachedReceipt: { applied: accounts_expected !== null, accounts_updated, accounts_expected, cached_unsupported },
    });
    assert.deepEqual(providerPaths, ['/transactions/sync', '/accounts/get']);
    assert.deepEqual(result.balanceObservations, [{ itemId, outcome }]);
    assert.equal(result.balanceRefreshesPartial, partial);
    assert.equal(result.balanceRefreshesWithoutData, missing);
    assert.equal(result.unsupportedBalanceConnections, cached_unsupported ? 1 : undefined);
  }
});

Deno.test('reconnect verifies consent and syncs without a live balance even with no transaction-only flag', async () => {
  for (const environment of ['production', 'sandbox']) {
    for (const options of [{}, { transactionsOnly: false }, { transactionsOnly: true }]) {
      const { result, providerPaths, balanceCalls } = await refreshFixture({ itemId, afterReconnect: true, ...options }, { environment });
      assert.deepEqual(providerPaths, ['/item/get', '/transactions/sync']);
      assert.deepEqual(balanceCalls, []);
      assert.equal(result.reconnectVerified, true);
      assert.equal(result.transactionsSynced, 1);
      assert.equal(result.balanceRefreshes, 0);
      assert.deepEqual(result.balanceObservations, [{ itemId, outcome: 'unchanged' }]);
    }
  }
});

Deno.test('ordinary Sandbox refresh still requests and applies a due live balance', async () => {
  const { result, providerPaths, balanceCalls } = await refreshFixture({}, { environment: 'sandbox' });
  assert.deepEqual(providerPaths, ['/transactions/sync', '/accounts/balance/get']);
  assert.deepEqual(balanceCalls, [['begin_plaid_balance_observation', true], ['apply_plaid_realtime_balance_observation', undefined]]);
  assert.equal(result.transactionsSynced, 1);
  assert.equal(result.balanceRefreshes, 1);
  assert.equal(result.cachedBalanceFallback, false);
  assert.deepEqual(result.balanceObservations, [{ itemId, outcome: 'complete' }]);
});
