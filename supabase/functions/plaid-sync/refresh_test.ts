import assert from 'node:assert/strict';
import { plaidAccountRefreshFeedback, plaidConnectionRefreshFeedback } from '../../../packages/core/src/domain/plaidSync.ts';

type Route = (request: Request) => Promise<Response>;
let route: Route | undefined;
let makeRoute: (allowLiveBankSetup: boolean) => Route;
const originalServe = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
try {
  Object.defineProperty(Deno, 'serve', { value: (handler: Route) => { route = handler; } });
  ({ plaidSyncHandler: makeRoute } = await import('./index.ts'));
} finally {
  Object.defineProperty(Deno, 'serve', originalServe);
}

const owner = '11111111-1111-4111-8111-111111111111';
const household = '22222222-2222-4222-8222-222222222222';
const database = 'https://db.example.test';
const itemId = 'fixture-item';
type Claim = { outcome: string; retry_after_seconds: number | null };
const granted: Claim = { outcome: 'granted', retry_after_seconds: null };

async function refreshFixture(body: unknown, {
  openSyntheticSetup = false,
  environment = 'production', itemCount = 1, recentLiveBalance = false, setupPending = false,
  claims = [] as Claim[], transactionError = undefined as string | undefined, failCachedBalance = false,
  expectedStatus = 200, automationBudget = null as number | null,
  automationBudgets = [] as number[], firstPageHasMore = false, transactionCommitError = false,
  deferredReviewOutcome = 'deferred' as 'deferred' | 'superseded',
  stallProviderAt = undefined as string | undefined,
  cachedReceipt = { applied: true, accounts_updated: 1, accounts_expected: 1, cached_unsupported: false } as {
    applied: boolean; accounts_updated: number; accounts_expected: number | null; cached_unsupported: boolean | null;
  },
} = {}) {
  assert.ok(route);
  const originalFetch = globalThis.fetch;
  const originalEnv = Deno.env.get;
  const providerPaths: string[] = [];
  const providerItem = { item_id: 'provider-item', error: null, consent_expiration_time: null };
  const reviewId = crypto.randomUUID();
  let reviewed = false;
  let budgetChecks = 0;
  const balanceCalls: Array<[string, boolean | undefined]> = [];
  const claimsRequested: Array<{ p_item_id: string; p_owner_id: string; p_household_id: string; p_lease_id: string;
    p_reconnect: boolean }> = [];
  const finishes: Array<{ p_item_id: string; p_lease_id: string; p_succeeded: boolean }> = [];
  const now = new Date();
  const observedAt = now.toISOString();
  const items = Array.from({ length: itemCount }, (_, index) => ({
    id: index === 0 ? itemId : `${itemId}-${index}`, plaid_item_id: 'provider-item',
    status: 'good', updated_at: observedAt, transactions_cursor: 'previous-cursor',
    last_balance_refreshed_at: recentLiveBalance ? observedAt : null,
    plaid_environment: environment, setup_pending: setupPending, plaid_item_secrets: { access_token: 'synthetic' },
  }));
  const jwtClaims = { sub: owner, aal: 'aal1', session_id: 'synthetic-session', exp: Math.floor(now.getTime() / 1000) + 60 };
  const token = ['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify(jwtClaims)).replace(/=+$/, ''), 'c2ln'].join('.');

  try {
    Deno.env.get = (name) => name === 'SUPABASE_URL' ? database : 'synthetic';
    globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (url.origin !== database) {
        assert.equal(url.host, `${environment}.plaid.com`);
        providerPaths.push(path);
        if (path === stallProviderAt) return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
        });
        if (path === '/item/get') {
          return Promise.resolve(Response.json({ item: providerItem }));
        }
        if (path === '/transactions/sync') {
          if (transactionError) return Promise.resolve(Response.json({ error_code: transactionError }, { status: 400 }));
          return Promise.resolve(Response.json({
            added: [], modified: [], removed: [], next_cursor: 'next-cursor', has_more: firstPageHasMore,
          }));
        }
        assert.ok(path === '/accounts/get' || path === '/accounts/balance/get');
        if (path === '/accounts/get' && failCachedBalance) {
          return Promise.resolve(Response.json({ error_code: 'INSTITUTION_DOWN' }, { status: 500 }));
        }
        const accounts = path === '/accounts/get' && !cachedReceipt.accounts_updated ? [] : [{ account_id: 'checking',
          balances: { current: 1.23, available: null, limit: null, iso_currency_code: 'USD' } }];
        return Promise.resolve(Response.json({ accounts, item: providerItem }));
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
        case 'begin_plaid_permission_review': {
          const args = JSON.parse(String(init?.body));
          assert.equal(args.p_owner_id, owner);
          assert.equal(args.p_expected_updated_at, observedAt);
          assert.equal(args.p_lease_id, claimsRequested.at(-1)?.p_lease_id);
          return Promise.resolve(Response.json({ review_id: reviewId, access_token: 'synthetic', consent_expires_at: null }));
        }
        case 'finish_plaid_permission_review': {
          const args = JSON.parse(String(init?.body));
          assert.equal(args.p_review_id, reviewId);
          if (args.p_outcome === 'deferred') return Promise.resolve(Response.json(deferredReviewOutcome));
          assert.deepEqual(args.p_account_ids, ['checking']);
          reviewed = true;
          return Promise.resolve(Response.json('active'));
        }
        case 'read_plaid_permission_dispatch': {
          const args = JSON.parse(String(init?.body));
          assert.equal(args.p_item_id, claimsRequested.at(-1)?.p_item_id);
          assert.equal(args.p_household_id, household);
          return Promise.resolve(Response.json({
            budget_ms: automationBudgets[budgetChecks++] ?? automationBudget,
            revision: args.p_kind === 'review' || reviewed ? reviewId : null, account_ids: reviewed ? ['checking'] : null,
          }));
        }
        case 'claim_manual_plaid_refresh': {
          claimsRequested.push(JSON.parse(String(init?.body)));
          return Promise.resolve(Response.json(claims[claimsRequested.length - 1] ?? granted));
        }
        case 'finish_manual_plaid_refresh':
          finishes.push(JSON.parse(String(init?.body)));
          return Promise.resolve(Response.json(true));
        case 'apply_scoped_plaid_transaction_sync':
          if (transactionCommitError) return Promise.resolve(Response.json({ code: 'MPC01', message: 'Paused' }, { status: 400 }));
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
    const send = openSyntheticSetup ? makeRoute(true) : route;
    const response = await send(new Request(`${database}/functions/v1/plaid-sync`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    }));
    const result = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(result));
    return { result, providerPaths, balanceCalls, claimsRequested, finishes, status: response.status };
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
      const { result, providerPaths, balanceCalls } = await refreshFixture({ itemId, afterReconnect: true, ...options },
        { environment, openSyntheticSetup: environment === 'production' });
      assert.deepEqual(providerPaths, ['/item/get', '/accounts/get', '/transactions/sync']);
      assert.deepEqual(balanceCalls, []);
      assert.equal(result.reconnectVerified, true);
      assert.equal(result.transactionsSynced, 1);
      assert.equal(result.balanceRefreshes, 0);
      assert.deepEqual(result.balanceObservations, [{ itemId, outcome: 'unchanged' }]);
    }
  }
});

Deno.test('paused paid coverage permits Item verification but waits for account evidence before completing repair', async () => {
  const paused = await refreshFixture({ itemId }, { automationBudget: 0 });
  assert.deepEqual(paused.providerPaths, []);
  assert.deepEqual(paused.balanceCalls, []);
  assert.equal(paused.result.pausedConnections, 1);
  assert.equal(paused.result.transactionsFailed, 0);
  assert.equal(paused.result.reconnectCoverageUnavailable, undefined);
  assert.equal(paused.finishes[0].p_succeeded, false);

  const repaired = await refreshFixture({ itemId, afterReconnect: true }, { automationBudget: 0, openSyntheticSetup: true });
  assert.deepEqual(repaired.providerPaths, ['/item/get']);
  assert.equal(repaired.result.reconnectVerified, false);
  assert.equal(repaired.result.pausedConnections, 1);
  assert.equal(repaired.result.reconnectCoverageUnavailable, true);
  const notice = plaidConnectionRefreshFeedback(repaired.result, { afterReconnect: true }).notice;
  assert.equal(notice?.kind, 'coverage');
  assert.equal(notice?.action, null);
  assert.match(notice?.message ?? '', /saved activity.*importing a statement/);
  assert.equal(plaidConnectionRefreshFeedback(repaired.result, { afterReconnect: false }).notice?.kind, 'paused');

  const stale = await refreshFixture({ itemId, afterReconnect: true }, {
    automationBudget: 0, deferredReviewOutcome: 'superseded', expectedStatus: 502, openSyntheticSetup: true,
  });
  assert.equal(stale.result.reconnectCoverageUnavailable, undefined);
  assert.deepEqual(stale.providerPaths, ['/item/get']);

  const sandbox = await refreshFixture({ itemId, afterReconnect: true }, { environment: 'sandbox', automationBudget: 0 });
  assert.equal(sandbox.result.reconnectCoverageUnavailable, undefined);

  const active = await refreshFixture({ itemId, transactionsOnly: true }, { automationBudget: 15_000 });
  assert.deepEqual(active.providerPaths, ['/transactions/sync']);
  assert.equal(active.result.pausedConnections, undefined);
});

Deno.test('coverage loss stops the next transaction page and the later cached request', async () => {
  const duringPages = await refreshFixture({ itemId }, { automationBudgets: [15_000, 0], firstPageHasMore: true });
  assert.deepEqual(duringPages.providerPaths, ['/transactions/sync']);
  assert.equal(duringPages.result.transactionsSynced, 0);
  assert.equal(duringPages.result.pausedConnections, 1);
  assert.equal(duringPages.finishes[0].p_succeeded, false);

  const afterCommit = await refreshFixture({ itemId }, { automationBudgets: [15_000, 0] });
  assert.deepEqual(afterCommit.providerPaths, ['/transactions/sync']);
  assert.equal(afterCommit.result.transactionsSynced, 1);
  assert.equal(afterCommit.result.accountsUpdated, 0);
  assert.equal(afterCommit.result.pausedConnections, 1);

  const beforeCommit = await refreshFixture({ itemId }, { automationBudget: 15_000, transactionCommitError: true });
  assert.deepEqual(beforeCommit.providerPaths, ['/transactions/sync']);
  assert.equal(beforeCommit.result.transactionsSynced, 0);
  assert.equal(beforeCommit.result.pausedConnections, 1);
});

Deno.test('a paid cutoff during a provider request pauses manual refresh and keeps completed progress', async () => {
  const pausedDuringTransactions = await refreshFixture({ itemId }, {
    automationBudget: 100, stallProviderAt: '/transactions/sync',
  });
  assert.deepEqual(pausedDuringTransactions.providerPaths, ['/transactions/sync']);
  assert.equal(pausedDuringTransactions.result.pausedConnections, 1);
  assert.equal(pausedDuringTransactions.result.transactionsFailed, 0);
  assert.equal(pausedDuringTransactions.finishes[0].p_succeeded, false);

  const pausedDuringBalances = await refreshFixture({ itemId }, {
    automationBudget: 100, stallProviderAt: '/accounts/get',
  });
  assert.deepEqual(pausedDuringBalances.providerPaths, ['/transactions/sync', '/accounts/get']);
  assert.equal(pausedDuringBalances.result.pausedConnections, 1);
  assert.equal(pausedDuringBalances.result.transactionsSynced, 1);
  assert.equal(pausedDuringBalances.result.balanceRefreshesFailed, 0);
  assert.equal(pausedDuringBalances.result.accountsUpdated, 0);
});

Deno.test('a paid cutoff during optional setup metadata stops setup without a retryable failure', async () => {
  const { result, providerPaths, finishes } = await refreshFixture({ itemId }, {
    setupPending: true, automationBudget: 100, stallProviderAt: '/item/get', openSyntheticSetup: true,
  });
  assert.deepEqual(providerPaths, ['/accounts/get', '/item/get']);
  assert.equal(result.pausedConnections, 1);
  assert.equal(result.transactionsFailed, 0);
  assert.equal(result.accountsImported, 0);
  assert.equal(finishes[0].p_succeeded, false);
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

Deno.test('bulk refresh defers a busy Item and still processes an independently eligible Item', async () => {
  const { result, providerPaths, claimsRequested, finishes } = await refreshFixture({}, {
    itemCount: 2, claims: [{ outcome: 'in_progress', retry_after_seconds: 120 }, granted],
  });
  assert.deepEqual(result.refreshDeferrals, [{ itemId, reason: 'in_progress', retryAfterSeconds: 120 }]);
  assert.deepEqual(result.balanceObservations, [
    { itemId, outcome: 'unchanged' }, { itemId: `${itemId}-1`, outcome: 'complete' },
  ]);
  assert.deepEqual(providerPaths, ['/transactions/sync', '/accounts/get']);
  assert.equal(result.connectionsAttempted, 1);
  assert.equal(result.transactionsSynced, 1);
  assert.equal(claimsRequested.length, 2);
  assert.ok(claimsRequested.every(claim => claim.p_owner_id === owner && claim.p_household_id === household && !claim.p_reconnect));
  assert.deepEqual(finishes, [{ p_item_id: `${itemId}-1`, p_lease_id: claimsRequested[1].p_lease_id, p_succeeded: true }]);
});

Deno.test('single-bank and reconnect requests report deferral without any provider calls', async () => {
  for (const [body, reason] of [
    [{ itemId }, 'recent'], [{ itemId, transactionsOnly: true }, 'retry_later'],
    [{ itemId, afterReconnect: true }, 'in_progress'],
  ] as const) {
    const result = await refreshFixture(body, {
      claims: [{ outcome: reason, retry_after_seconds: 10 }], openSyntheticSetup: 'afterReconnect' in body,
    });
    assert.deepEqual(result.providerPaths, []);
    assert.deepEqual(result.finishes, []);
    assert.equal(result.status, 200);
    assert.equal(result.result.connectionsAttempted, 0);
    assert.equal(result.result.transactionsSynced, 0);
    assert.equal(result.result.cachedBalanceFallback, false);
    assert.ok(result.result.errors.length);
    assert.equal(result.claimsRequested[0].p_reconnect, 'afterReconnect' in body);
    assert.deepEqual(result.result.refreshDeferrals, [{ itemId, reason, retryAfterSeconds: 10 }]);
  }
});

Deno.test('pending transaction history and a failed cached balance keep their original outcome and finish as retryable', async () => {
  for (const options of [{ transactionError: 'PRODUCT_NOT_READY' }, { failCachedBalance: true }]) {
    const { result, claimsRequested, finishes, providerPaths } = await refreshFixture({}, options);
    assert.deepEqual(finishes, [{ p_item_id: itemId, p_lease_id: claimsRequested[0].p_lease_id, p_succeeded: false }]);
    assert.equal(result.pendingHistory ?? 0, options.transactionError ? 1 : 0);
    assert.equal(result.balanceRefreshesFailed, options.failCachedBalance ? 1 : 0);
    assert.ok(!providerPaths.includes('/accounts/balance/get'));
  }
});

Deno.test('an unconfirmed lease is never used to dispatch or unintentionally held', async () => {
  const { result, claimsRequested, finishes, providerPaths } = await refreshFixture({}, {
    itemCount: 2, claims: [{ outcome: 'granted', retry_after_seconds: 20 }, granted],
  });
  assert.equal(result.transactionsFailed, 1);
  assert.equal(result.transactionsSynced, 1);
  assert.deepEqual(providerPaths, ['/transactions/sync', '/accounts/get']);
  assert.deepEqual(finishes, [
    { p_item_id: itemId, p_lease_id: claimsRequested[0].p_lease_id, p_succeeded: false },
    { p_item_id: `${itemId}-1`, p_lease_id: claimsRequested[1].p_lease_id, p_succeeded: true },
  ]);
});

Deno.test('a genuine all-bank transaction failure still returns structured 502 and permits retry', async () => {
  const { result, claimsRequested, finishes, status } = await refreshFixture({}, {
    transactionError: 'INSTITUTION_DOWN', expectedStatus: 502,
  });
  assert.equal(status, 502);
  assert.equal(result.transactionsFailed, 1);
  assert.equal(result.connectionsAttempted, 1);
  assert.equal(result.refreshDeferrals, undefined);
  assert.deepEqual(finishes, [{ p_item_id: itemId, p_lease_id: claimsRequested[0].p_lease_id, p_succeeded: false }]);
});
