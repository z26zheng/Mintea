import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')) {
    return nextResolve(specifier + '.ts', context);
  }
  return nextResolve(specifier, context);
} });
const { cashForecastAccountsQuery } = await import(new URL('db/cashForecast.ts', core));
hooks.deregister();

test('forecast requires the latest matching denomination for cash and debt without discarding its date', async () => {
  const scope = { userId: 'owner', householdId: 'home', today: '2026-12-21', timezone: 'America/Toronto' };
  const account = (id, extra = {}) => ({
    id, name: id, household_id: 'home', owner_user_id: 'owner', visibility: 'private', currency: 'cAd',
    type: 'depository', is_asset: true, is_hidden: false, deleted_at: null, merged_into_account_id: null,
    plaid_item_id: 'item', current_balance_cents: 1000, available_balance_cents: null, ...extra,
  });
  const accounts = [
    account('matching', { available_balance_cents: 800 }), account('unknown'), account('foreign'),
    account('manual', { plaid_item_id: null }), account('debt-known', { type: 'credit', is_asset: false, current_balance_cents: -800 }),
    account('debt-unknown', { type: 'loan', is_asset: false, current_balance_cents: -900 }),
  ];
  const snapshot = (account_id, date, balance_cents, balance_currency) => ({ account_id, date, balance_cents, balance_currency });
  const observations = [
    snapshot('unknown', '2026-12-18', '1000', 'CAD'), snapshot('unknown', '2026-12-20', '1000', null),
    snapshot('foreign', '2026-12-19', '1000', 'USD'), snapshot('matching', '2026-12-20', '1000', 'CAD'),
    snapshot('manual', '2026-12-20', '1000', 'CAD'), snapshot('debt-known', '2026-12-19', '-800', 'CAD'),
    snapshot('debt-unknown', '2026-12-19', '-900', 'CAD'), snapshot('debt-unknown', '2026-12-20', '-900', null),
  ];
  observations.find(({ account_id }) => account_id === 'matching').created_at = '2026-12-21T02:00:00Z';
  observations.find(({ account_id }) => account_id === 'manual').created_at = '2026-12-21T18:00:00Z';
  const filters = [];
  const client = createClient('http://localhost', 'test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url) => {
      const request = new URL(url);
      if (request.pathname === '/rest/v1/accounts') {
        return Response.json(accounts, { headers: { 'Content-Range': '0-5/6' } });
      }
      if (request.pathname === '/rest/v1/rpc/get_visible_bank_connections') {
        return Response.json(request.searchParams.has('id') ? [] : [{ id: 'item', household_id: 'home',
          status: 'good', last_synced_at: '2026-12-20T16:00:00Z', last_balance_refreshed_at: '2026-12-21T20:00:00Z' }]);
      }
      assert.equal(request.pathname, '/rest/v1/account_balances');
      assert.equal(request.searchParams.get('select'), 'account_id,date,balance_cents::text,balance_currency,created_at');
      assert.equal(request.searchParams.get('household_id'), 'eq.home');
      const ids = request.searchParams.get('account_id').slice(4, -1).split(',');
      filters.push(ids);
      return Response.json(observations.filter((row) => ids.includes(row.account_id)));
    } },
  });

  const query = cashForecastAccountsQuery(client, scope, ['debt-known', 'debt-unknown']);
  const result = await query.queryFn();
  assert.deepEqual(filters, [['matching', 'unknown', 'foreign', 'manual'], ['debt-known', 'debt-unknown']]);
  assert.deepEqual(result.cashAccounts.map(({ id, currency, cents, date }) => [id, currency, cents, date]), [
    ['matching', 'CAD', 800, '2026-12-20'], ['unknown', 'CAD', null, '2026-12-20'],
    ['foreign', 'CAD', null, '2026-12-19'], ['manual', 'CAD', 1000, '2026-12-20'],
  ]);
  assert.deepEqual(result.verifiedDebtIds, ['debt-known']);
  assert.deepEqual(result.cashAccounts.map(({ id, snapshotRecording }) => [id, snapshotRecording]), [
    ['matching', { date: '2026-12-20', timestamp: Date.parse('2026-12-21T02:00:00Z') }],
    ['unknown', null], ['foreign', null],
    ['manual', { date: '2026-12-21', timestamp: Date.parse('2026-12-21T18:00:00Z') }],
  ]);
});
