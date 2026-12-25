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

Deno.test('mandatory setup saves a coverage rejection against the exact pending owner revision', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnvGet = Deno.env.get;
  const revision = '2026-12-25T11:59:59.987626Z';
  const ownerId = 'owner-in-fixture';
  const patches: { filters: Record<string, string>; body: unknown }[] = [];
  const admin = createClient('https://db.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch(input, init) {
      const url = new URL(String(input));
      assert.equal(url.pathname, '/rest/v1/plaid_items');
      if (init?.method === 'GET') return Promise.resolve(Response.json([{
        setup_pending: true, institution_name: null, updated_at: revision,
      }]));
      assert.equal(init?.method, 'PATCH');
      patches.push({ filters: Object.fromEntries(url.searchParams), body: JSON.parse(String(init?.body)) });
      return Promise.resolve(Response.json({ id: item.id }));
    } },
  });
  try {
    Deno.env.get = () => 'synthetic';
    for (const code of ['ITEM_NOT_SUPPORTED', 'INSTITUTION_DOWN']) {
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
  assert.deepEqual(patches, [{
    filters: { id: 'eq.' + item.id, household_id: 'eq.' + item.householdId, disconnect_requested_at: 'is.null',
      status: 'neq.revoked', updated_at: 'eq.' + revision, owner_user_id: 'eq.' + ownerId, setup_pending: 'eq.true', select: 'id' },
    body: { status: 'error', error_code: 'ITEM_NOT_SUPPORTED', error_message: null },
  }]);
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
        requests.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
        return Promise.resolve(url.pathname.endsWith('/begin_plaid_balance_observation')
          ? Response.json(startedAt) : new Response(null, { status: 204 }));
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
    // Releasing a claim advances updated_at and would reject a subsequent health write.
    assert.deepEqual(requests.map(({ url, method }) => [method, url.pathname]), [
      ['POST', '/rest/v1/rpc/begin_plaid_balance_observation'],
      ...(health ? [['PATCH', '/rest/v1/plaid_items']] : []),
      ...(releasing ? [['POST', '/rest/v1/rpc/release_plaid_balance_claim']] : []),
    ]);
    const scope = { p_item_id: item.id, p_household_id: item.householdId };
    assert.deepEqual(requests[0].body, { ...scope, p_realtime: realtime });
    if (health) {
      assert.deepEqual(requests[1].body, health === 'error'
        ? { [realtime ? 'realtime_balance_error_code' : 'cached_balance_error_code']: code }
        : { status: health, error_code: code, error_message: null });
      assert.deepEqual(Object.fromEntries(requests[1].url.searchParams), {
        id: 'eq.' + item.id, household_id: 'eq.' + item.householdId, disconnect_requested_at: 'is.null',
        updated_at: 'lte.' + startedAt, balance_observation_started_at: 'eq.' + startedAt,
        status: 'neq.revoked', select: 'id',
        ...(realtime ? { balance_refresh_claimed_at: 'eq.' + startedAt } : {}),
      });
    }
    if (releasing) assert.deepEqual(requests.at(-1)!.body, { ...scope, p_started_at: startedAt });
  });
}
