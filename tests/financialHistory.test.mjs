import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

import {
  financialHistoryPages,
  normalizeHistoryCurrency,
  readFinancialHistory,
} from '../packages/core/src/domain/financialCharts.ts';

const range = { start: '2021-02-28', end: '2026-02-28' };
const DAY = 86_400_000;

function dailyRows({ start, end }) {
  const first = Date.parse(start);
  const count = (Date.parse(end) - first) / DAY + 1;
  return Array.from({ length: count }, (_, index) => ({
    day: new Date(first + index * DAY).toISOString().slice(0, 10),
    value: index,
  }));
}

test('page windows divide inclusive UTC dates at the actual 1,000-row limit', () => {
  const pages = financialHistoryPages(range);
  assert.equal(pages.length, 2);
  assert.equal(dailyRows(pages[0]).length, 1000);
  assert.equal(Date.parse(pages[1].start) - Date.parse(pages[0].end), DAY);
  assert.equal(pages[0].start, range.start);
  assert.equal(pages[1].end, range.end);
});

test('complete read restores a sorted five-year series after a simulated gateway cap', async () => {
  const rows = await readFinancialHistory(range, async (page) => dailyRows(page).slice(0, 1000).reverse());
  assert.deepEqual(rows.map((row) => row.day), dailyRows(range).map((row) => row.day));
  assert.equal(rows.at(-1).day, range.end);
});

test('balance history allows days before the first snapshot, including a whole leading page', async () => {
  const firstDay = '2025-02-01';
  const rows = await readFinancialHistory(
    range,
    async (page) => dailyRows(page).filter(({ day }) => day >= firstDay),
    true,
  );
  assert.deepEqual(rows.map((row) => row.day), dailyRows({ start: firstDay, end: range.end }).map((row) => row.day));
  assert.deepEqual(await readFinancialHistory(range, async () => [], true), []);
});

test('a missing or duplicate day never appears as a complete chart', async () => {
  await assert.rejects(
    readFinancialHistory(range, async (page) => dailyRows(page).slice(0, -1)),
    /incomplete/,
  );
  await assert.rejects(
    readFinancialHistory(range, async (page) => {
      const rows = dailyRows(page);
      rows[1] = rows[0];
      return rows;
    }, true),
    /incomplete/,
  );
});

test('calendar limits handle leap days, backwards periods, and bogus dates', () => {
  const leap = { start: '2023-02-28', end: '2028-02-29' };
  assert.equal(financialHistoryPages(leap).at(-1).end, leap.end);
  assert.throws(() => financialHistoryPages({ ...leap, start: '2023-02-27' }), /five years/);
  assert.throws(() => financialHistoryPages({ ...leap, end: '2028-02-30' }), /valid history date/);
  assert.deepEqual(financialHistoryPages({ start: leap.end, end: leap.start }), []);
  assert.deepEqual(financialHistoryPages({ start: leap.end, end: leap.end }), [{ start: leap.end, end: leap.end }]);
});

test('history queries require one normalized currency', () => {
  assert.equal(normalizeHistoryCurrency(' eur '), 'EUR');
  assert.throws(() => normalizeHistoryCurrency('USD,CAD'), /three-letter currency/);
});

test('All history selects a single explicit account relationship and first eligible date', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const { firstBalanceDate } = await import('../packages/core/src/db/firstBalanceDate.ts');
  let request;
  const client = createClient('http://localhost', 'test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url) => {
      request = new URL(url);
      return Response.json([{ date: '2025-01-31' }]);
    } },
  });
  assert.equal(await firstBalanceDate(client, 'CAD'), '2025-01-31');
  assert.equal(request.pathname, '/rest/v1/account_balances');
  assert.deepEqual(Object.fromEntries(request.searchParams), {
    select: 'date,accounts!account_balances_account_id_fkey!inner()',
    'accounts.currency': 'ilike.CAD',
    'accounts.include_in_net_worth': 'eq.true',
    'accounts.deleted_at': 'is.null',
    order: 'date.asc',
    limit: '1',
  });
});

test('mixed-case currency observations remain in the All history range', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  const dbDir = new URL('../packages/core/src/db/', import.meta.url);
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(dbDir.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  } });
  const { fetchEarliestFinancialActivityDate } = await import(new URL('financialCharts.ts', dbDir).href);
  hooks.deregister();
  const rows = {
    account_balances: [{ currency: 'cAd', date: '2023-04-05' }, { currency: 'CAD', date: '2025-12-24' }],
    transactions: [{ currency: 'USD', date: '2022-01-01' }, { currency: 'Cad', date: '2023-02-03' }, { currency: 'CAD', date: '2025-01-01' }],
  };
  const requests = [];
  const client = createClient('http://localhost', 'test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url) => {
      const request = new URL(url);
      const table = request.pathname.split('/').at(-1);
      const filter = request.searchParams.get(table === 'account_balances' ? 'accounts.currency' : 'currency');
      const [operator, value] = filter.split('.');
      requests.push([table, operator, value]);
      const first = rows[table].find(({ currency }) => operator === 'ilike' ? currency.toUpperCase() === value : currency === value);
      return Response.json(first ? [{ date: first.date }] : []);
    } },
  });
  assert.equal(await fetchEarliestFinancialActivityDate(client, ' cad '), '2023-02-03');
  assert.deepEqual(requests.sort(), [['account_balances', 'ilike', 'CAD'], ['transactions', 'ilike', 'CAD']]);
});

async function historyQuery(fetch) {
  const { createClient } = await import('@supabase/supabase-js');
  const dbDir = new URL('../packages/core/src/db/', import.meta.url);
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(dbDir.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      return nextResolve(specifier + '.ts', context);
    }
    return nextResolve(specifier, context);
  } });
  try {
    const { accountBalanceHistoryQuery } = await import(new URL('balanceHistory.ts', dbDir).href);
    const client = createClient('http://localhost', 'test', {
      auth: { persistSession: false, autoRefreshToken: false }, global: { fetch },
    });
    return accountBalanceHistoryQuery(client, 'reader', { id: 'checking', household_id: 'home', updated_at: 'current' });
  } finally {
    hooks.deregister();
  }
}

test('account history follows the last date through short pages until an empty page', async () => {
  const requests = [];
  const rows = dailyRows({ start: '2022-11-17', end: '2025-12-03' }).reverse()
    .map(({ day: date, value }, index) => ({ date, balance_cents: index === 3 ? '-9007199254740993' : String(-value),
      balance_currency: index % 3 === 0 ? null : index % 3 === 1 ? 'CAD' : 'USD' }));
  const query = await historyQuery(async (url, init) => {
    const request = new URL(url);
    if (request.pathname === '/rest/v1/accounts') {
      assert.deepEqual(Object.fromEntries(request.searchParams), {
        select: 'id,account_balances!account_balances_account_id_fkey(count)', id: 'eq.checking',
        household_id: 'eq.home', updated_at: 'eq.current', deleted_at: 'is.null', merged_into_account_id: 'is.null',
      });
      return Response.json([{ id: 'checking', account_balances: [{ count: rows.length }] }]);
    }
    assert.equal(request.pathname, '/rest/v1/account_balances');
    const { date, ...rest } = Object.fromEntries(request.searchParams);
    assert.deepEqual(rest, { account_id: 'eq.checking', household_id: 'eq.home',
      select: 'date,balance_cents::text,balance_currency', order: 'date.desc', limit: '500' });
    assert.equal(init.signal.aborted, false);
    const offset = requests.length * 47;
    assert.equal(date, offset === 0 ? undefined : 'lt.' + rows[Math.min(offset, rows.length) - 1].date);
    requests.push(date);
    return Response.json(rows.slice(offset, offset + 47));
  });
  assert.deepEqual(query.queryKey, ['account-balance-history', 'reader', 'home', 'checking', 'current']);
  const result = await query.queryFn({ signal: new AbortController().signal });
  assert.equal(requests.length, Math.ceil(rows.length / 47) + 1);
  assert.deepEqual(result, rows.map(({ date, balance_cents, balance_currency }) => ({
    date, balanceCents: Number(balance_cents), exactBalanceCents: balance_cents, currency: balance_currency,
  })));
});

test('an aborted history read cannot issue another page or return stale rows if transport ignores abort', async () => {
  for (const during of [0, 1, 2, 3]) {
    let requests = 0;
    const controller = new AbortController();
    if (!during) controller.abort();
    const query = await historyQuery(async (_url, init) => {
      if (++requests === during) controller.abort();
      assert.equal(init.signal.aborted, requests === during);
      return Response.json(requests === 1 ? [{ date: '2026-12-20', balance_cents: '1', balance_currency: null }] : []);
    });
    await assert.rejects(query.queryFn({ signal: controller.signal }), { name: 'AbortError' });
    assert.equal(requests, during);
  }
});

test('a withdrawn account or a changed snapshot count cannot masquerade as the end of the timeline', async () => {
  for (const accounts of [[], [{ id: 'checking', account_balances: [{ count: 2 }] }]]) {
    let count = 0;
    const query = await historyQuery(async (url) => {
      if (new URL(url).pathname === '/rest/v1/accounts') return Response.json(accounts);
      return Response.json(++count === 1 ? [{ date: '2026-12-20', balance_cents: '99', balance_currency: 'USD' }] : []);
    });
    await assert.rejects(query.queryFn({ signal: new AbortController().signal }), /account or its history changed/);
    assert.equal(count, 2);
  }
});

test('a bad date, unordered page or missing cents never produces a partial account trend', async () => {
  for (const value of [
    { date: '2026-12-20', balance_cents: '2', balance_currency: null },
    { date: '2026-12-22', balance_cents: '0', balance_currency: null },
    { date: '2026-02-30', balance_cents: '3', balance_currency: 'USD' },
    { date: '2026-01-01', balance_cents: null, balance_currency: 'USD' },
    { date: '2026-01-01', balance_cents: '1.1', balance_currency: 'USD' },
    { date: '2026-01-01', balance_cents: '1', balance_currency: 'USD?' },
  ]) {
    let count = 0;
    const query = await historyQuery(async () => Response.json(
      ++count === 1 ? [{ date: '2026-12-20', balance_cents: '1', balance_currency: null }] : count === 2 ? [value] : [],
    ));
    await assert.rejects(query.queryFn({ signal: new AbortController().signal }), /Could not verify/);
    assert.equal(count, 2);
  }
});
