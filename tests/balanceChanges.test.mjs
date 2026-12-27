import assert from 'node:assert/strict';
import test from 'node:test';

import { balanceHistoryComparison, compareRecordedBalances, reconcileBalanceChanges, recordedBalanceChartSeries } from '../packages/core/src/domain/balanceChanges.ts';
import { balanceTrendComparison, buildFinancialChartSeries } from '../packages/core/src/domain/financialCharts.ts';
import { asUser, card, cash, home, linked, member, otherHome, outsider, owner, property, rows, scenario } from './support/household.mjs';

const account = (id, extra = {}) => ({
  id, name: id, visibility: 'family', owner_user_id: owner, household_id: home, currency: 'USD',
  include_in_net_worth: true, is_asset: true, is_hidden: false, type: 'depository',
  updated_at: 'current', deleted_at: null, merged_into_account_id: null, ...extra,
});
const point = (date, valueCents, eligibleAccounts, coveredAccounts, recordedAccounts, lastRecordedDate) => ({
  date, valueCents, coverage: { eligibleAccounts, coveredAccounts, recordedAccounts, lastRecordedDate },
});
const opening = '2026-02-01';
const closing = '2026-03-01';
const period = {
  viewerId: owner, householdId: home, metric: 'netWorth', currency: 'USD',
  first: point(opening, 750, 4, 2, 1, opening),
  last: point(closing, 2050, 4, 3, 1, closing),
};
const accounts = [
  account('cash', { is_hidden: true }), account('loan', { is_asset: false, type: 'loan' }),
  account('new'), account('missing'), account('excluded', { include_in_net_worth: false }),
  account('other', { currency: 'EUR' }), account('deleted', { deleted_at: 'yesterday' }),
  account('archived', { merged_into_account_id: 'cash' }),
  account('partner', { owner_user_id: member, visibility: 'private' }), account('former', { household_id: otherHome }),
];
const input = [
  { accountId: 'new', revision: 'current', startDate: null, startCents: null, endDate: '2026-02-16', endCents: 1000 },
  { accountId: 'loan', revision: 'current', startDate: opening, startCents: -250, endDate: '2026-02-27', endCents: -150 },
  { accountId: 'missing', revision: 'current', startDate: null, startCents: null, endDate: null, endCents: null },
  { accountId: 'cash', revision: 'current', startDate: '2026-01-19', startCents: 1000, endDate: closing, endCents: 1200 },
];

test('balance changes distinguish money added, debt paid down, missing history and newly represented balances', () => {
  const summary = reconcileBalanceChanges(input, accounts, period);
  assert.equal(summary.changeCents, 300);
  assert.deepEqual(summary.comparable.map(({ id, changeCents }) => [id, changeCents]), [['cash', 200], ['loan', 100]]);
  assert.equal(summary.comparable[0].hidden, true);
  assert.equal(summary.comparable[0].start.date, '2026-01-19');
  assert.equal(summary.newBalanceCents, 1000);
  assert.equal(summary.newBalances[0].changeCents, null);
  assert.equal(summary.missing[0].id, 'missing');
  const debt = reconcileBalanceChanges([{ ...input[1], endCents: 5 }], accounts, {
    ...period, metric: 'liabilities', first: point(opening, 250, 1, 1, 1, opening),
    last: point(closing, -5, 1, 1, 0, '2026-02-27'),
  });
  assert.equal(debt.changeCents, -255);
  assert.deepEqual(debt.comparable[0].end, { date: '2026-02-27', cents: -5 });
});

test('mismatched identities, missing or stale accounts, totals and impossible source dates never reach the screen', () => {
  const bad = /match this chart/;
  for (const data of [
    null, [], [...input, input[0]], input.slice(1), [input[1], ...input.slice(1)],
    ...[
      { accountId: 'partner' }, { accountId: 'other' }, { revision: 'old' }, { endCents: 1001 },
      { endDate: '2026-02-31' }, { endDate: '2026-04-01' }, { endDate: '2026-01-10' },
      { endDate: null }, { endCents: null }, { startCents: 1 }, { endDate: closing },
    ].map((patch) => [{ ...input[0], ...patch }, ...input.slice(1)]),
  ]) assert.throws(() => reconcileBalanceChanges(data, accounts, period), bad);
  for (const patch of [
    { currency: 'EUR' }, { householdId: otherHome }, { viewerId: member }, { metric: 'cash' },
    { first: { ...period.first, valueCents: 751 } }, { first: period.last },
    { last: { ...period.last, coverage: { ...period.last.coverage, coveredAccounts: 4 } } },
    { last: { ...period.last, coverage: { ...period.last.coverage, lastRecordedDate: '2026-02-16' } } },
  ]) assert.throws(() => reconcileBalanceChanges(input, accounts, { ...period, ...patch }), bad);
  assert.throws(() => reconcileBalanceChanges([{ ...input[0], endCents: 2 ** 53 }, ...input.slice(1)], accounts, period), RangeError);
});

test('large offsetting values reconcile without floating-point intermediate rounding', () => {
  const big = Number.MAX_SAFE_INTEGER;
  const source = [big, 2, -big].map((value, index) => ({
    accountId: String(index), revision: 'current', startDate: opening, startCents: 0, endDate: closing, endCents: value,
  }));
  const scope = { ...period, first: point(opening, 0, 3, 3, 3, opening), last: point(closing, 2, 3, 3, 3, closing) };
  assert.equal(reconcileBalanceChanges(source, source.map((row) => account(row.accountId)), scope).changeCents, 2);
  assert.throws(() => reconcileBalanceChanges([{ ...source[0], startCents: -1 }, ...source.slice(1)],
    source.map((row) => account(row.accountId)), scope), RangeError);
});

test('as-of SQL agrees with the production chart for each metric and viewer and rejects stale access', () => scenario(async (db) => {
  const start = '2020-03-01';
  const end = '2020-03-07';
  await db.query('update accounts set is_hidden = true where id = $1', [cash]);
  await db.query(`insert into account_balances(household_id, account_id, date, balance_cents, balance_currency) values
    ($1, $2, '2020-03-02', 770, 'CAD'), ($1, $3, '2020-03-07', 100, 'CAD'), ($1, $4, '2020-03-06', 2100, 'CAD'),
    ($1, $2, '2020-03-11', 1000100, 'CAD')`, [home, cash, card, linked]);
  await db.query(`insert into accounts(household_id,owner_user_id,name,type,is_asset,visibility,currency,current_balance_cents,include_in_net_worth)
    values ($1,$2,'USD cash','depository',true,'family','USD',10000,true),
           ($1,$2,'Excluded','depository',true,'family','CAD',10000,false)`, [home, owner]);
  const read = async (viewer, household = home, currency = 'CAD', metric = 'netWorth', from = start, to = end) =>
    (await rows(db, 'select public.read_balance_change_evidence($1,$2,$3,$4,$5,$6) as evidence',
      [viewer, household, currency, metric, from, to]))[0].evidence;
  for (const viewer of [owner, member]) await asUser(db, viewer, async () => {
    const current = (await rows(db, 'select to_jsonb(a) as account from accounts a where deleted_at is null')).map(({ account }) => account);
    const raw = await rows(db, 'select * from financial_chart_series_with_coverage($1,$2,$3)', [start, end, 'CAD']);
    const series = raw.map((row) => ({
      date: row.day.toISOString().slice(0, 10), assetsCents: row.assets_cents, liabilitiesCents: row.liabilities_cents,
      cashCents: row.cash_cents, netCents: row.net_cents, balanceCoverage: row.balance_coverage,
    }));
    for (const metric of ['netWorth', 'assets', 'cash', 'liabilities']) {
      const evidence = await read(viewer, home, 'cad', metric);
      assert.equal(evidence.some((row) => row.accountId === card), viewer === owner && ['liabilities', 'netWorth'].includes(metric));
      const points = buildFinancialChartSeries(series, metric, 'daily');
      if (!points.length) {
        assert.deepEqual(evidence, []);
        continue;
      }
      const result = reconcileBalanceChanges(evidence, current, { viewerId: viewer, householdId: home, currency: 'CAD',
        metric, first: points[0], last: points.at(-1) });
      assert.equal(result.changeCents, metric === 'liabilities' ? -26100 : metric === 'netWorth' && viewer === owner ? 26370 : 270);
      assert.equal(result.newBalanceCents, metric === 'liabilities' ? 0 : 2100);
      assert.equal(result.missing.some(({ id }) => id === property), metric === 'assets' || metric === 'netWorth');
    }
    await assert.rejects(read(viewer, otherHome), { code: '42501' });
    await assert.rejects(read(viewer === owner ? member : owner), { code: '42501' });
    await assert.rejects(read(viewer, home, 'CAD', 'cashFlow'), { code: '22023' });
    await assert.rejects(read(viewer, home, 'CAD', 'assets', '2015-02-20'), { code: '22023' });
  });
  await asUser(db, outsider, async () => { await assert.rejects(read(outsider), { code: '42501' }); });
  await db.exec('set role anon');
  await assert.rejects(read(owner), { code: '42501' });
  await db.exec('reset role');
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => { await assert.rejects(read(owner), { code: '42501' }); });
}));

test('an intervening unverified snapshot supersedes earlier values and never becomes a chart zero or a loss', () => scenario(async (db, upgrade) => {
  const [euro] = await rows(db, `insert into accounts(household_id, owner_user_id, name, type, currency)
    values ($1, $2, 'EUR linked', 'depository', 'EUR') returning id`, [home, owner]);
  await db.query(`insert into account_balances(household_id, account_id, date, balance_cents, balance_currency) values
    ($1, $2, '2020-03-01', 1200, 'CAD'), ($1, $2, '2020-03-03', 9000, null),
    ($1, $2, '2020-03-04', 8000, 'USD'), ($1, $2, '2020-03-05', 0, 'CAD'),
    ($1, $3, '2020-03-01', 10, null), ($1, $3, '2020-03-02', 0, 'EUR'),
    ($1, $3, '2020-03-04', 20, null)`, [home, linked, euro.id]);
  await db.query(`insert into transactions(household_id, account_id, date, amount_cents, description, currency)
    values ($1, $2, '2020-03-03', -81, 'Cash flow remains recorded', 'CAD')`, [home, cash]);
  assert.equal((await asUser(db, owner, () => rows(db, `select cash_cents
    from financial_chart_series_with_coverage('2020-03-03','2020-03-03','CAD')`)))[0].cash_cents, 9500);
  await upgrade();

  await asUser(db, owner, async () => {
    const raw = await rows(db, `select day::text, cash_cents, cash_flow_cents, balance_coverage
      from financial_chart_series_with_coverage('2020-03-01','2020-03-05','CAD')`);
    assert.deepEqual(raw.map(({ day, cash_cents, cash_flow_cents, balance_coverage: { cash } }) =>
      [day, cash_cents, cash_flow_cents, cash.coveredAccounts, cash.unverifiedAccounts, cash.lastRecordedDate]), [
      ['2020-03-01', 1700, 0, 2, 0, '2020-03-01'],
      ['2020-03-02', 1700, 0, 2, 0, '2020-03-01'],
      ['2020-03-03', 500, -81, 1, 1, '2020-02-29'],
      ['2020-03-04', 500, 0, 1, 1, '2020-02-29'],
      ['2020-03-05', 500, 0, 2, 0, '2020-03-05'],
    ]);
    const points = buildFinancialChartSeries(raw.map(({ day, cash_cents, balance_coverage }) => ({
      date: day, cashCents: cash_cents, balanceCoverage: balance_coverage,
    })), 'cash', 'daily');
    assert.equal(balanceTrendComparison(points).change, null);
    assert.equal(points[2].breakBefore, true);
    assert.equal(points[4].breakBefore, true);

    const [source] = await rows(db, 'select read_balance_change_evidence($1,$2,$3,$4,$5,$6) as evidence',
      [owner, home, 'CAD', 'cash', '2020-03-01', '2020-03-04']);
    const current = (await rows(db, 'select to_jsonb(a) as account from accounts a')).map(({ account }) => account);
    const details = reconcileBalanceChanges(source.evidence, current, { viewerId: owner, householdId: home,
      currency: 'CAD', metric: 'cash', first: points[0], last: points[3] });
    assert.deepEqual(details.comparable.map(({ id, changeCents }) => [id, changeCents]), [[cash, 0]]);
    assert.deepEqual(details.unverified.map(({ id, start, unverifiedEnd, changeCents }) => [id, start, unverifiedEnd, changeCents]),
      [[linked, { date: '2020-03-01', cents: 1200 }, { date: '2020-03-04', currency: 'USD' }, null]]);
    assert.deepEqual(details.newBalances, []);
    assert.deepEqual(details.missing, []);

    const euroHistory = await rows(db, `select day::text, net_cents, balance_coverage
      from financial_chart_series_with_coverage('2020-03-01','2020-03-04','EUR')`);
    assert.deepEqual(euroHistory.map(({ day, net_cents, balance_coverage: { netWorth } }) =>
      [day, net_cents, netWorth.coveredAccounts, netWorth.unverifiedAccounts]), [
      ['2020-03-01', null, 0, 1], ['2020-03-02', 0, 1, 0], ['2020-03-03', 0, 1, 0], ['2020-03-04', null, 0, 1],
    ]);
    const [euroSources] = await rows(db, 'select read_balance_change_evidence($1,$2,$3,$4,$5,$6) as evidence',
      [owner, home, 'EUR', 'netWorth', '2020-03-02', '2020-03-04']);
    const end = euroHistory.at(-1);
    const euroDetails = reconcileBalanceChanges(euroSources.evidence, current, { viewerId: owner, householdId: home,
      currency: 'EUR', metric: 'netWorth',
      first: { date: '2020-03-02', valueCents: 0, coverage: euroHistory[1].balance_coverage.netWorth },
      last: { date: end.day, valueCents: end.net_cents, coverage: end.balance_coverage.netWorth },
    });
    assert.deepEqual(euroDetails.unverified[0].unverifiedEnd, { date: '2020-03-04', currency: null });
    assert.deepEqual(euroDetails.comparable, []);
    assert.deepEqual(await rows(db, `select day::text, net_cents from net_worth_series('2020-03-01','2020-03-04','EUR')`),
      euroHistory.map(({ day, net_cents }) => ({ day, net_cents })));
    assert.deepEqual(await rows(db, `select cash_cents, cash_flow_cents from financial_chart_series('2020-03-03','2020-03-03','CAD')`),
      [{ cash_cents: null, cash_flow_cents: -81 }]);
  });
}, { deferFrom: '20261221044000_use_verified_currency_in_balance_history.sql' }));

test('account history preserves the unverified as-of source and charts only matching recorded values', () => {
  const before = { date: '2026-12-10', currency: 'USD', balanceCents: 1250 };
  const unknown = { date: '2026-12-12', currency: null, balanceCents: 6500 };
  const foreign = { date: '2026-12-14', currency: 'CAD', balanceCents: 7500 };
  const after = { date: '2026-12-16', currency: 'USD', balanceCents: 7700 };
  const days = [after, foreign, unknown, before];
  const compare = (date) => compareRecordedBalances(days, before.date, date, '2026-12-20', true, true);
  assert.deepEqual(compare('2026-12-13').readings[1].source, unknown);
  assert.equal(compare('2026-12-13').change.kind, 'unverifiedCurrency');
  assert.equal(compare(foreign.date).change.kind, 'differentCurrency');
  assert.deepEqual(compare(after.date).change, { kind: 'recorded', cents: 6450 });
  assert.deepEqual(recordedBalanceChartSeries(days, 'USD', true).map(({ date, valueCents, breakBefore }) => [date, valueCents, breakBefore]),
    [[before.date, 1250, undefined], [after.date, 7700, true]]);
  assert.deepEqual(recordedBalanceChartSeries(days, 'JPY', true), []);
});

test('investment currency stamps preserve established history and give verified observations precedence on later writes', () => scenario(async (db, upgrade) => {
  const [account] = await rows(db, `insert into accounts(household_id, owner_user_id, name, type, currency)
    values ($1, $2, 'Brokerage', 'investment', 'USD') returning id`, [home, owner]);
  const [legacy] = await rows(db, `insert into account_balances(household_id, account_id, date, balance_cents)
    select id, $2, (now() at time zone timezone)::date, 8000 from households where id = $1
    returning id, date::text, balance_currency, investment_currency`, [home, account.id]);
  assert.deepEqual([legacy.balance_currency, legacy.investment_currency], [null, 'USD']);
  await upgrade();
  const [retained] = await rows(db, 'select balance_currency, investment_currency from account_balances where id = $1', [legacy.id]);
  assert.deepEqual(retained, { balance_currency: null, investment_currency: 'USD' });

  const [observed] = await rows(db, `update account_balances set balance_currency = 'CAD' where id = $1
    returning balance_currency, investment_currency`, [legacy.id]);
  assert.deepEqual(observed, { balance_currency: 'CAD', investment_currency: 'CAD' });
  const [unverified] = await rows(db, `insert into account_balances(household_id, account_id, date, balance_cents, investment_currency)
    values ($1, $2, $3::date - 1, 9000, 'USD') returning balance_currency, investment_currency`, [home, account.id, legacy.date]);
  assert.deepEqual(unverified, { balance_currency: null, investment_currency: null });
}, { deferFrom: '20261221044600_use_verified_currency_in_balance_consumers.sql' }));

test('history links look up the latest available source at both dates, including a correction or a missing start', () => {
  const readings = [
    { date: '2026-02-22', balanceCents: 5600 }, { date: '2026-03-04', balanceCents: 7500 },
    { date: '2026-02-19', balanceCents: 4000 },
  ];
  assert.deepEqual(balanceHistoryComparison(readings, opening, closing), [
    { asOf: opening, source: null }, { asOf: closing, source: readings[0] },
  ]);
  const start = { date: '2026-01-29', balanceCents: 400 };
  const corrected = { ...readings[0], balanceCents: 0 };
  assert.deepEqual(balanceHistoryComparison([corrected, start], opening, closing), [
    { asOf: opening, source: start }, { asOf: closing, source: corrected },
  ]);
  for (const args of [[null, closing], [[opening], closing], ['2026-02-29', closing], [closing, opening], [opening, opening]]) {
    assert.equal(balanceHistoryComparison(readings, ...args), null);
  }
});

test('custom account comparisons respect the reporting day and distinguish a carried balance from a true zero change', () => {
  const first = { date: '2026-06-21', balanceCents: -1_739_164 };
  const last = { date: '2026-12-20', balanceCents: -1_535_600 };
  const today = '2026-12-21';
  const result = (entries, isAsset = false) => compareRecordedBalances(entries, first.date, today, today, isAsset);
  assert.deepEqual(result([last, first]).change, { kind: 'recorded', cents: -203_564 });
  assert.deepEqual(result([first, last], true).change, { kind: 'recorded', cents: 203_564 });
  assert.deepEqual(result([first, { ...last, balanceCents: first.balanceCents }]).change, { kind: 'recorded', cents: 0 });
  assert.deepEqual(result([first, { ...last, balanceCents: 300 }]).change, { kind: 'recorded', cents: -1_739_464 });
  assert.equal(result([last]).change.kind, 'missing');
  assert.equal(result([first]).change.kind, 'carried');
  assert.equal(result([first, { ...last, balanceCents: Number.MAX_SAFE_INTEGER }]).change.kind, 'outOfRange');
  assert.equal(result([{ ...first, balanceCents: -(2 ** 53) }, last]).change.kind, 'outOfRange');
  for (const [from, to, day] of [[first.date, '2026-12-22', today], ['2026-02-29', today, today], [today, today, today],
    [first.date, today, ''], [[first.date], today, today], [first.date, [today], today]]) {
    assert.equal(compareRecordedBalances([first, last], from, to, day, true), null);
  }
});
