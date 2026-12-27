import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { refreshRealtimeBalancesIfDue, syncCachedBalances } from './sync.ts';

const startedAt = '2026-12-25T06:00:00.000Z';
const now = new Date(startedAt);
const item = {
  id: 'bank-item',
  householdId: 'current-household',
  accessToken: 'synthetic-token',
  lastBalanceRefreshedAt: null,
  plaidEnvironment: 'sandbox',
} as const;

const providerAccount = (account_id: string, current: number | null, iso_currency_code = 'USD') => ({
  account_id,
  balances: { current, iso_currency_code, unofficial_currency_code: null, available: null, limit: null },
});
const providerAccounts = [
  providerAccount('fresh', 0),
  providerAccount('no-balance', null),
  providerAccount('wrong-currency', 5, 'EUR'),
  providerAccount('removed', 6),
  providerAccount('not-in-mintea', 10),
];

function fixture({ applied = true, expected = 2, updated = 1, realtime = true, claim = true, retry = false }:
  { applied?: boolean; expected?: number | null; updated?: number; realtime?: boolean; claim?: boolean; retry?: boolean } = {}) {
  const calls: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const admin = createClient('https://db.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.split('/').at(-1)!;
      calls.push(path);
      assert.equal(init?.method, 'POST');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.p_item_id, item.id);
      assert.equal(body.p_household_id, item.householdId);
      if (path === 'begin_plaid_balance_observation') {
        assert.equal(body.p_realtime, realtime);
        return Promise.resolve(Response.json(claim ? startedAt : null));
      }
      assert.equal(path, realtime ? 'apply_plaid_realtime_balance_observation' : 'apply_plaid_balance_observation');
      assert.equal(body.p_realtime, realtime ? undefined : false);
      assert.equal(body.p_started_at, startedAt);
      writes.push(body);
      if (retry && writes.length === 1) {
        return Promise.resolve(Response.json({ code: '40001', message: 'Synthetic serialization failure' }, { status: 409 }));
      }
      return Promise.resolve(Response.json({
        applied, accounts_updated: updated, ...(realtime ? { accounts_expected: expected } : {}),
      }));
    } },
  });
  return { admin, calls, writes };
}

async function providerResponse(endpoint: string, run: () => Promise<void>) {
  const originalFetch = globalThis.fetch;
  const originalEnvGet = Deno.env.get;
  let providerCalls = 0;
  globalThis.fetch = (input) => {
    assert.equal(String(input), `https://sandbox.plaid.com${endpoint}`);
    providerCalls++;
    return Promise.resolve(Response.json({ accounts: providerAccounts }));
  };
  Deno.env.get = () => 'synthetic';
  try {
    await run();
    return providerCalls;
  } finally {
    globalThis.fetch = originalFetch;
    Deno.env.get = originalEnvGet;
  }
}

Deno.test('real-time refresh uses the write receipt for partial, empty, and complete coverage', async () => {
  const calls = await providerResponse('/accounts/balance/get', async () => {
    const cases = [
      { expected: 4, updated: 1, applied: true, missing: false, partial: true },
      { expected: 1, updated: 1, applied: true, missing: false, partial: false },
      { expected: 1, updated: 0, applied: true, missing: true, partial: false },
      { expected: 0, updated: 0, applied: true, missing: false, partial: false },
      { expected: null, updated: 0, applied: false, missing: false, partial: false },
      { expected: null, updated: 0, applied: true, missing: false, partial: false },
    ];
    for (const { expected, updated, applied, missing, partial } of cases) {
      const { admin, calls, writes } = fixture({ expected, updated, applied });
      assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, item, now), {
        accountsUpdated: updated, refreshed: applied, skipped: false,
        missingObservation: missing, partialObservation: partial,
      });
      assert.deepEqual(calls, ['begin_plaid_balance_observation', 'apply_plaid_realtime_balance_observation']);
      assert.deepEqual(writes[0]?.p_accounts, providerAccounts.map(({ account_id, balances }) => ({
        plaid_account_id: account_id, currency: balances.iso_currency_code,
        current_cents: balances.current === null ? null : balances.current * 100,
        available_cents: null, limit_cents: null,
      })));
    }
  });
  assert.equal(calls, 6);
});

Deno.test('a denied or unneeded balance claim skips the billable provider read', async () => {
  const { admin, calls } = fixture({ claim: false });
  const providerCalls = await providerResponse('/accounts/balance/get', async () => {
    const skipped = { accountsUpdated: 0, refreshed: false, skipped: true };
    assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, { ...item, lastBalanceRefreshedAt: startedAt }, now), skipped);
    assert.deepEqual(calls, []);
    assert.deepEqual(await refreshRealtimeBalancesIfDue(admin, item, now), skipped);
    assert.deepEqual(calls, ['begin_plaid_balance_observation']);
  });
  assert.equal(providerCalls, 0);
});

Deno.test('a transient write failure replays the original paid observation without calling Plaid again', async () => {
  const { admin, calls, writes } = fixture({ retry: true });
  const providerCalls = await providerResponse('/accounts/balance/get', async () => {
    assert.equal((await refreshRealtimeBalancesIfDue(admin, item, now)).partialObservation, true);
  });
  assert.equal(providerCalls, 1);
  assert.deepEqual(calls, [
    'begin_plaid_balance_observation',
    'apply_plaid_realtime_balance_observation',
    'apply_plaid_realtime_balance_observation',
  ]);
  assert.deepEqual(writes[0], writes[1]);
});

Deno.test('cached webhook refresh keeps the original balance RPC and free provider endpoint', async () => {
  const { admin, calls } = fixture({ realtime: false });
  const providerCalls = await providerResponse('/accounts/get', async () => {
    assert.equal(await syncCachedBalances(admin, item, now), 1);
  });
  assert.equal(providerCalls, 1);
  assert.deepEqual(calls, ['begin_plaid_balance_observation', 'apply_plaid_balance_observation']);
});
