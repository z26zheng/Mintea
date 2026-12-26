import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

import { balancePlotPaths } from '../apps/mintea/lib/plot.ts';

const db = new URL('../packages/core/src/db/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL?.startsWith(db.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')
    ? `${specifier}.ts` : specifier, context);
} });
const { accountBalanceHistoryQuery, saveManualBalanceHistory } = await import(new URL('balanceHistory.ts', db).href);
hooks.deregister();

const account = { id: 'brokerage', household_id: 'home', updated_at: 'account-revision' };
const observed = [
  { date: '2026-12-20', balance_cents: '9007199254740991', balance_currency: 'USD', investment_currency: 'CAD' },
  { date: '2026-12-19', balance_cents: '2000', balance_currency: 'CAD', investment_currency: 'USD' },
  { date: '2026-12-18', balance_cents: '3000', balance_currency: null, investment_currency: null },
  { date: '2026-12-17', balance_cents: '-17', balance_currency: null, investment_currency: 'USD' },
];

function readInvestmentBalances({ rows = observed, confirmedCount = rows.length, withdrawn = false } = {}) {
  const client = createClient('http://localhost', 'test', { auth: { persistSession: false, autoRefreshToken: false }, global: {
    async fetch(url) {
      const request = new URL(url);
      if (request.pathname === '/rest/v1/accounts') {
        assert.deepEqual(Object.fromEntries(request.searchParams), {
          select: 'id,account_balances!account_balances_account_id_fkey(count)', id: 'eq.brokerage', household_id: 'eq.home',
          updated_at: 'eq.account-revision', deleted_at: 'is.null', merged_into_account_id: 'is.null',
          is_hidden: 'eq.false', is_asset: 'eq.true', type: 'eq.investment', currency: 'eq.USD',
        });
        return Response.json(withdrawn ? [] : [{ id: account.id, account_balances: [{ count: confirmedCount }] }]);
      }
      assert.equal(request.pathname, '/rest/v1/account_balances');
      assert.equal(request.searchParams.get('select'), 'date,balance_cents::text,balance_currency,investment_currency');
      assert.equal(request.searchParams.get('account_id'), 'eq.brokerage');
      assert.equal(request.searchParams.get('household_id'), 'eq.home');
      const cursor = request.searchParams.get('date')?.slice(3);
      return Response.json(rows.filter(({ date }) => !cursor || date < cursor).slice(0, 2));
    },
  } });
  const query = accountBalanceHistoryQuery(client, 'reader', account, 'USD');
  assert.deepEqual(query.queryKey, ['account-balance-history', 'reader', 'home', 'brokerage', 'account-revision', 'investment', 'USD']);
  return query.queryFn({ signal: new AbortController().signal });
}

test('investment history keeps all source dates and uses provider denominations ahead of legacy stamps', async () => {
  assert.deepEqual(await readInvestmentBalances(), [
    { date: '2026-12-20', balanceCents: Number.MAX_SAFE_INTEGER, exactBalanceCents: '9007199254740991', currency: 'USD' },
    { date: '2026-12-19', balanceCents: 2000, exactBalanceCents: '2000', currency: 'CAD' },
    { date: '2026-12-18', balanceCents: 3000, exactBalanceCents: '3000', currency: null },
    { date: '2026-12-17', balanceCents: -17, exactBalanceCents: '-17', currency: 'USD' },
  ]);
  await assert.rejects(readInvestmentBalances({ confirmedCount: 2 }), /history changed/);
  await assert.rejects(readInvestmentBalances({ withdrawn: true }), /history changed/);
  await assert.rejects(readInvestmentBalances({ rows: [{ ...observed[0], balance_cents: '9007199254740993' }] }), /exact chart range/);
});

test('dated brokerage history leaves legacy investment annotations unverified', async () => {
  const client = createClient('http://localhost', 'test', { auth: { persistSession: false, autoRefreshToken: false }, global: {
    async fetch(url) {
      const request = new URL(url);
      if (request.pathname === '/rest/v1/accounts') {
        return Response.json([{ id: account.id, account_balances: [{ count: observed.length }] }]);
      }
      assert.equal(request.pathname, '/rest/v1/account_balances');
      assert.equal(request.searchParams.get('select'), 'date,balance_cents::text,balance_currency');
      return Response.json(request.searchParams.has('date') ? [] : observed);
    },
  } });
  const linkedBrokerage = { ...account, type: 'investment', is_manual: false };
  const query = accountBalanceHistoryQuery(client, 'reader', linkedBrokerage);
  const snapshots = await query.queryFn({ signal: new AbortController().signal });
  assert.deepEqual(snapshots.map(({ currency }) => currency), ['USD', 'CAD', null, null]);
});

test('the recorded-only trend omits synthetic paths across date gaps', () => {
  const points = [
    { date: '2026-12-16', x: 0, y: 5, recorded: true, scope: 'brokerage' },
    { date: '2026-12-17', x: 1, y: 11, recorded: true, scope: 'brokerage' },
    { date: '2026-12-20', x: 4, y: 3, recorded: true, scope: 'brokerage' },
  ];
  assert.deepEqual(balancePlotPaths(points, false, true), { recorded: 'M0,5 H1 V11', carried: '' });
  assert.notEqual(balancePlotPaths(points).carried, '');
});

test('manual history reviews the stored denomination and explicitly sends a missing prior currency', async () => {
  const calls = [];
  const client = createClient('http://localhost', 'test', { auth: { persistSession: false, autoRefreshToken: false }, global: {
    async fetch(url, init) {
      const request = new URL(url);
      if (request.pathname === '/rest/v1/accounts') return Response.json([{ id: account.id, account_balances: [{ count: 1 }] }]);
      if (request.pathname === '/rest/v1/rpc/save_manual_balance_history') {
        calls.push(JSON.parse(init.body));
        return Response.json({ added: 0, corrected: 1 });
      }
      assert.equal(request.pathname, '/rest/v1/account_balances');
      assert.equal(request.searchParams.get('select'), 'date,balance_cents::text,balance_currency');
      return Response.json(request.searchParams.has('date') ? [] : [observed[3]]);
    },
  } });
  const manual = { ...account, currency: 'USD', type: 'investment', is_manual: true };
  const query = accountBalanceHistoryQuery(client, 'reader', manual);
  const [previous] = await query.queryFn({ signal: new AbortController().signal });
  assert.equal(previous.currency, null);
  const repair = { date: previous.date, currency: manual.currency, balanceCents: -17, expectedBalanceCents: -17, expectedCurrency: null };
  await saveManualBalanceHistory(client, manual, [repair]);
  assert.deepEqual(calls, [{ p_account_id: manual.id, p_currency: 'USD', p_entries: [
    { date: previous.date, balance_cents: -17, expected_balance_cents: -17, expected_currency: null },
  ] }]);
  await assert.rejects(saveManualBalanceHistory(client, manual, [{ ...repair, currency: 'CAD' }]), /currency/);
  assert.equal(calls.length, 1);
});
