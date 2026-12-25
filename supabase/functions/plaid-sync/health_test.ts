import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { PlaidApiError } from '../_shared/plaid.ts';
import { recordItemError, refreshRealtimeBalancesIfDue, syncCachedBalances, syncFailureInfo } from '../_shared/sync.ts';

type Admin = Parameters<typeof recordItemError>[0];
const item = { id: 'fixture-item', householdId: 'fixture-household' };
const startedAt = '2026-12-25T12:00:00Z';

Deno.test('permanent Plaid coverage loss is recorded with the current Item fences', async () => {
  for (const [code, cursor] of [['ITEM_NOT_SUPPORTED', 'cursor'], ['INSTITUTION_NO_LONGER_SUPPORTED', null]] as const) {
    const calls: unknown[][] = [];
    const query: Record<string, unknown> = { then: (resolve: (reply: { error: null }) => unknown) => resolve({ error: null }) };
    for (const method of ['from', 'update', 'eq', 'is', 'lte']) {
      query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
    }
    const failure = new PlaidApiError(400, { error_code: code, error_message: 'private provider text' });
    await recordItemError(query as unknown as Admin, item, failure, { startedAt, cursor });
    assert.deepEqual(calls, [
      ['from', 'plaid_items'], ['update', { status: 'error', error_code: code, error_message: null }],
      ['eq', 'id', item.id], ['eq', 'household_id', item.householdId], ['is', 'disconnect_requested_at', null],
      ['lte', 'updated_at', startedAt], [cursor ? 'eq' : 'is', 'transactions_cursor', cursor],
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
      assert.deepEqual(requests[1].body, { status: health, error_code: code, error_message: null });
      assert.deepEqual(Object.fromEntries(requests[1].url.searchParams), {
        id: 'eq.' + item.id, household_id: 'eq.' + item.householdId, disconnect_requested_at: 'is.null',
        updated_at: 'lte.' + startedAt, balance_observation_started_at: 'eq.' + startedAt,
      });
    }
    if (releasing) assert.deepEqual(requests.at(-1)!.body, { ...scope, p_started_at: startedAt });
  });
}
