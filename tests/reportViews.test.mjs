import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EMPTY_REPORT_FILTERS,
  breakdownByCategory,
  createFamilyReportView,
  familyReportVerificationIsCurrent,
  filterReportTransactions,
  readFamilyReportView,
  readSavedReportView,
  reportActivityTrend,
  reportCurrencySelection,
  reportTrendPointRange,
  reportCurrencyCode,
  reportPeriodBounds,
  summarizePeriod,
  summarizeReportActivity,
  summarizeUncategorizedInflows,
  validateReportDateSelection,
} from '../packages/core/src/domain/reports.ts';

const account = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const former = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const category = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
const tag = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc4';
const merchant = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc5';
const otherMerchant = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc6';
const groupTypes = new Map([[category, 'expense']]);

test('creating a Family copy narrows a selected account set and leaves personal filters intact', () => {
  const personal = { period: { preset: 'thisMonth' }, grouping: 'group', currency: 'USD',
    filters: { accountIds: [account, former], categoryIds: [category], tagIds: [tag], merchantIds: [] } };
  const allowed = new Set([account, merchant]);
  const copy = createFamilyReportView(personal, [account], allowed);
  assert.deepEqual(copy?.filters, { accountIds: [account], categoryIds: [category], tagIds: [tag], merchantIds: [] });
  assert.deepEqual(personal.filters.accountIds, [account, former]);
  assert.equal(createFamilyReportView(personal, [], allowed), null);
  assert.equal(createFamilyReportView(personal, [former], allowed), null);
  assert.equal(createFamilyReportView(personal, [merchant], allowed), null);
  assert.equal(createFamilyReportView({ ...personal, grouping: 'merchant' }, [account], allowed), null);
  assert.equal(createFamilyReportView({ ...personal, filters: { ...personal.filters, merchantIds: [merchant] } }, [account], allowed), null);
  assert.equal(readFamilyReportView({ ...personal, filters: EMPTY_REPORT_FILTERS }), null);
  const unfiltered = { ...personal, filters: { ...personal.filters, accountIds: [] } };
  assert.deepEqual(createFamilyReportView(unfiltered, [merchant], allowed)?.filters.accountIds, [merchant]);
  assert.equal(createFamilyReportView(unfiltered, [], allowed), null);
  assert.equal(createFamilyReportView(unfiltered, [former], allowed), null);
});

test('Family verification can remain visible during polling but expires and must match the visit', () => {
  assert.equal(familyReportVerificationIsCurrent(50_000, 40_000, 80_000), true);
  assert.equal(familyReportVerificationIsCurrent(50_000, 40_000, 95_000), false);
  assert.equal(familyReportVerificationIsCurrent(50_000, 60_000, 60_100), false);
  assert.equal(familyReportVerificationIsCurrent(50_000, 40_000, 49_999), false);
  assert.equal(familyReportVerificationIsCurrent(0, 0, 5), false);
});

const entry = (id, changes) => ({
  id, account_id: account, category_id: category,
  category: { id: category, name: 'Travel' },
  currency: 'USD', amount_cents: -100, date: '2026-08-03',
  tags: [], is_hidden: false, is_pending: false, deleted_at: null,
  parent_id: null, transfer_pair_id: null, has_splits: false,
  ...changes,
});

test('shared report filters preserve the parent needed for a matching posted split allocation', () => {
  const entries = [
    entry('payment', { has_splits: true, tags: [{ id: tag }], amount_cents: -900 }),
    entry('flight', { parent_id: 'payment', merchant_id: merchant, amount_cents: -600 }),
    entry('meal', { parent_id: 'payment', merchant_id: otherMerchant, amount_cents: -300 }),
    entry('refund', { merchant_id: merchant, tags: [{ id: tag }], amount_cents: 50 }),
    entry('stale', { account_id: former, merchant_id: merchant, tags: [{ id: tag }] }),
    entry('pending', { merchant_id: merchant, tags: [{ id: tag }], is_pending: true }),
    entry('transfer', { merchant_id: merchant, tags: [{ id: tag }], transfer_pair_id: 'paired' }),
  ];
  const filtered = filterReportTransactions(entries, groupTypes, {
    accountIds: [account, former],
    categoryIds: [category],
    merchantIds: [merchant],
    tagIds: [tag],
  }, 'USD', new Set([account]));

  assert.deepEqual(filtered.map(({ id }) => id), ['payment', 'flight', 'refund']);
  const report = summarizePeriod(filtered, groupTypes);
  const drilldown = breakdownByCategory(filtered, groupTypes);
  const trend = reportActivityTrend(filtered, groupTypes, { start: '2026-08-02', end: '2026-08-04' });
  const detailed = summarizeReportActivity(filtered, groupTypes);
  assert.deepEqual(detailed.summary, report);
  assert.deepEqual(detailed.activity.income, []);
  assert.deepEqual(detailed.activity.spending.map(({ id }) => id), ['flight', 'refund']);
  assert.equal(report.spendingCents, 550);
  assert.equal(drilldown.totalCents, 550);
  assert.deepEqual(drilldown.rows[0].transactions.map(({ id }) => id), ['flight', 'refund']);
  assert.deepEqual(trend.points.map(({ spendingCents }) => spendingCents), [0, 550, 0]);
  assert.deepEqual(trend.activity.get('2026-08-03').spending.map(({ id }) => id), ['flight', 'refund']);
  assert.deepEqual(trend.activity.get('2026-08-03').income, []);
  assert.equal(trend.activity.has('2026-08-04'), false);
});

test('an inaccessible saved account stays selected without broadening the report', () => {
  const filters = { ...EMPTY_REPORT_FILTERS, accountIds: [former] };
  const stored = readSavedReportView({ period: { preset: 'thisMonth' }, grouping: 'account', currency: 'eur', filters });
  assert.deepEqual(stored.filters.accountIds, [former]);
  assert.equal(stored.currency, 'EUR');
  const entries = [entry('former', { account_id: former, currency: 'EUR' }), entry('visible', { currency: 'EUR' })];
  assert.deepEqual(filterReportTransactions(entries, groupTypes, stored.filters, stored.currency, new Set([account])), []);
});

test('currency and category filters leave Uncategorized, refunds and other currencies precise', () => {
  const entries = [
    entry('unknown-usd', { category: null, category_id: null }),
    entry('seed-unknown', { category: { id: category, system_key: 'uncategorized' } }),
    entry('known-usd', {}),
    entry('unknown-eur', { category: null, category_id: null, currency: 'EUR' }),
  ];
  const filters = { ...EMPTY_REPORT_FILTERS, categoryIds: ['uncategorized'] };
  assert.deepEqual(
    filterReportTransactions(entries, groupTypes, filters, 'USD', new Set([account])).map((row) => row.id),
    ['unknown-usd', 'seed-unknown'],
  );
  assert.equal(reportCurrencyCode(' CAD '), 'CAD');
  assert.equal(reportCurrencyCode('USD/EUR'), null);
});

test('uncategorized income evidence uses the exact scoped inflows without changing the rate', () => {
  const tagged = { household_id: 'home', merchant_id: merchant, tags: [{ id: tag }] };
  const uncategorized = { ...tagged, category: null, category_id: null, amount_cents: 1 };
  const unknown = { ...uncategorized, category: { id: category, system_key: 'uncategorized' }, category_id: category };
  const rows = [
    entry('one-cent', uncategorized),
    entry('spending', { ...tagged, amount_cents: -1100 }),
    entry('expense-credit', { ...tagged, amount_cents: 100 }),
    entry('pending', { ...unknown, is_pending: true }),
    entry('hidden', { ...unknown, is_hidden: true }),
    entry('transfer', { ...unknown, transfer_pair_id: 'linked' }),
    entry('other-currency', { ...unknown, currency: 'CAD' }),
    entry('other-account', { ...unknown, account_id: former }),
    entry('other-household', { ...unknown, household_id: 'elsewhere' }),
    entry('other-merchant', { ...unknown, merchant_id: otherMerchant }),
    entry('other-tag', { ...unknown, tags: [] }),
  ];
  const filters = { ...EMPTY_REPORT_FILTERS, accountIds: [account], merchantIds: [merchant], tagIds: [tag] };
  const matches = filterReportTransactions(rows, groupTypes, filters, 'USD', new Set([account, former]), 'home');
  const { summary, activity } = summarizeReportActivity(matches, groupTypes);
  assert.deepEqual(summary, { incomeCents: 1, spendingCents: 1000, netCents: -999, savingsRate: -999, countedTransactions: 3 });
  assert.deepEqual(summarizeUncategorizedInflows(activity.income), { amountCents: 1, entries: [rows[0]] });
  const expensesOnly = filterReportTransactions(rows, groupTypes, { ...filters, categoryIds: [category] }, 'USD', new Set([account]), 'home');
  assert.deepEqual(summarizeUncategorizedInflows(summarizeReportActivity(expensesOnly, groupTypes).activity.income),
    { amountCents: 0, entries: [] });
});

test('custom ranges compare equal days, and partial calendar presets match or clamp the period end', () => {
  const custom = { preset: 'custom', start: '2028-02-28', end: '2028-03-01' };
  assert.deepEqual(reportPeriodBounds(custom, '2028-03-31'), {
    current: { start: '2028-02-28', end: '2028-03-01' },
    previous: { start: '2028-02-25', end: '2028-02-27' },
  });
  assert.deepEqual(reportPeriodBounds({ preset: 'thisMonth' }, '2028-03-31').previous, {
    start: '2028-02-01', end: '2028-02-29',
  });
  assert.match(validateReportDateSelection(custom, '2028-02-29'), /on or before today/);
  assert.match(validateReportDateSelection({ ...custom, start: '2028-02-31' }, '2028-03-31'), /YYYY-MM-DD/);
});

test('damaged saved settings never fall back to a wider report', () => {
  const saved = { period: { preset: 'thisMonth' }, grouping: 'category', currency: 'USD' };
  assert.equal(readSavedReportView({ ...saved, filters: { accountIds: [account] } }), null);
  assert.equal(readSavedReportView({ ...saved, filters: { ...EMPTY_REPORT_FILTERS, accountIds: ['bogus'] } }), null);
  assert.equal(readSavedReportView({ ...saved, period: { preset: 'custom', start: '2026-02-30', end: '2026-02-28' }, filters: EMPTY_REPORT_FILTERS }), null);
});

test('a private business view round-trips its mode and requires a tag, without becoming a Family copy', () => {
  const base = {
    period: { preset: 'ytd' }, grouping: 'category', currency: 'cad',
    filters: { ...EMPTY_REPORT_FILTERS, accountIds: [account], tagIds: [tag, tag] },
  };
  const privateView = { ...base, analysis: 'business' };
  const saved = readSavedReportView(privateView);
  assert.deepEqual(saved, { ...privateView, currency: 'CAD', filters: { ...privateView.filters, tagIds: [tag] } });
  assert.equal(readFamilyReportView(privateView), null);
  assert.equal(createFamilyReportView(privateView, [account], new Set([account])), null);
  assert.equal(readSavedReportView({ ...privateView, filters: EMPTY_REPORT_FILTERS }), null);
  assert.equal(readSavedReportView({ ...privateView, grouping: 'merchant' }), null);
  assert.equal(readSavedReportView({ ...privateView, analysis: 'unexpected' }), null);
  assert.equal(readSavedReportView(base).analysis, undefined);
});


test('long views chart the selected partial months and retain quiet ones', () => {
  const entries = [
    entry('too-early', { date: '2026-05-01', amount_cents: -9_000 }),
    entry('first', { date: '2026-05-18', amount_cents: -1_000 }),
    entry('late', { date: '2026-07-04', amount_cents: -500 }),
    entry('too-late', { date: '2026-07-15', amount_cents: -6_000 }),
  ];
  const trend = reportActivityTrend(entries, groupTypes, { start: '2026-05-15', end: '2026-07-10' });
  assert.equal(trend.granularity, 'monthly');
  assert.deepEqual(trend.points.map(({ date, spendingCents }) => [date, spendingCents]), [
    ['2026-05-01', 1_000], ['2026-06-01', 0], ['2026-07-01', 500],
  ]);
  const range = { start: '2026-05-15', end: '2026-07-10' };
  assert.deepEqual(reportTrendPointRange('2026-05-01', 'monthly', range), { start: '2026-05-15', end: '2026-05-31' });
  assert.deepEqual(reportTrendPointRange('2026-07-01', 'monthly', range), { start: '2026-07-01', end: '2026-07-10' });
  assert.deepEqual(reportTrendPointRange('2026-07-04', 'daily', range), { start: '2026-07-04', end: '2026-07-04' });
  assert.deepEqual(trend.activity.get('2026-05-01').spending.map(({ id }) => id), ['first']);
  assert.deepEqual(trend.activity.get('2026-07-01').spending.map(({ id }) => id), ['late']);
});

test('the previous period offers its currencies without switching the current report default', () => {
  const current = { preferred: 'USD', requested: null, accounts: ['EUR'], current: ['EUR', 'CAD'], comparison: [] };
  assert.deepEqual(reportCurrencySelection(current), { currency: 'EUR', choices: ['CAD', 'EUR'] });
  assert.deepEqual(reportCurrencySelection({ ...current, comparison: ['USD', 'JPY'] }),
    { currency: 'EUR', choices: ['CAD', 'EUR', 'JPY', 'USD'] });
  assert.deepEqual(reportCurrencySelection({ ...current, requested: 'EUR', accounts: [], current: [], comparison: ['USD'] }),
    { currency: 'EUR', choices: ['EUR', 'USD'] });
  assert.equal(reportCurrencySelection({ ...current, accounts: [], current: [], comparison: ['JPY'] }).currency, 'USD');
});
