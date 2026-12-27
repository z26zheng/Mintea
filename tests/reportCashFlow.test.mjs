import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EMPTY_REPORT_FILTERS,
  breakdownByCategory,
  buildGroupTypeByCategoryId,
  buildReportCashFlow,
  filterReportTransactions,
  reportActivityTrend,
  reportSpendingByDay,
  summarizePeriod,
  summarizeReportActivity,
} from '../packages/core/src/domain/reports.ts';

const groups = [
  { id: 'income', name: 'Income', type: 'income' },
  { id: 'expenses', name: 'Living expenses', type: 'expense' },
  { id: 'transfers', name: 'Transfers', type: 'transfer' },
];
const salary = { id: 'salary', name: 'Salary', group_id: 'income' };
const groceries = { id: 'groceries', name: 'Groceries', group_id: 'expenses' };
const transfer = { id: 'transfer', name: 'Account transfer', group_id: 'transfers' };
const categories = [salary, groceries, transfer];
const types = buildGroupTypeByCategoryId(categories, groups);

function entry(id, amount_cents, category = groceries, options = {}) {
  return {
    id,
    amount_cents,
    category,
    category_id: category?.id ?? null,
    account_id: 'checking',
    account: { id: 'checking', name: 'Checking' },
    merchant_id: null,
    merchant: null,
    currency: 'USD',
    date: '2026-08-01',
    tags: [],
    is_hidden: false,
    is_pending: false,
    deleted_at: null,
    has_splits: false,
    parent_id: null,
    transfer_pair_id: null,
    ...options,
  };
}

function laneAmounts(lanes) {
  return lanes.map(({ kind, amountCents }) => [kind, amountCents]);
}

function assertConserved(flow) {
  for (const lanes of [flow.inflows, flow.outflows]) {
    assert.equal(lanes.reduce((sum, lane) => sum + lane.amountCents, 0), flow.volumeCents);
  }
}

test('a bank reduction of a split purchase lowers spending without creating income', () => {
  const rows = [
    entry('purchase', -900, null, { has_splits: true }),
    entry('groceries', -700, groceries, { parent_id: 'purchase' }),
    entry('other-part', -300, null, { parent_id: 'purchase' }),
    entry('bank-adjustment', 100, null, { parent_id: 'purchase', plaid_split_adjustment: true }),
  ];
  const matches = filterReportTransactions(rows, types, EMPTY_REPORT_FILTERS, 'USD', new Set(['checking']));
  const expectedActivity = ['groceries', 'other-part', 'bank-adjustment'];
  const { summary, activity } = summarizeReportActivity(matches, types);
  assert.equal(summary.incomeCents, 0);
  assert.equal(summary.spendingCents, 900);
  assert.equal(summary.netCents, -900);
  assert.equal(summary.savingsRate, null);
  assert.deepEqual(activity.income, []);
  assert.deepEqual(activity.spending.map(({ id }) => id), expectedActivity);

  const breakdown = breakdownByCategory(matches, types);
  assert.equal(breakdown.totalCents, 900);
  assert.equal(breakdown.rows.find(({ id }) => id === 'uncategorized').amountCents, 200);

  const date = rows[0].date;
  const range = { start: date, end: date };
  assert.equal(reportActivityTrend(matches, types, range).points[0].spendingCents, 900);
  const day = reportSpendingByDay(matches, types, range).get(date);
  assert.deepEqual([day.chargesCents, day.creditsCents, day.netCents], [1000, 100, 900]);
  assert.deepEqual(day.transactions.map(({ id }) => id), expectedActivity);

  const flow = buildReportCashFlow(matches, categories, groups, 'category');
  assert.deepEqual(laneAmounts(flow.inflows), [['expense-credit', 100], ['deficit', 900]]);
  assert.deepEqual([flow.incomeCents, flow.spendingCents, flow.netCents], [0, 900, -900]);
  assertConserved(flow);
});

test('a bank reduction of split income is an income reversal and explicit allocation categories still apply', () => {
  const rows = [
    entry('deposit', 900, salary, { has_splits: true }),
    entry('salary', 700, salary, { parent_id: 'deposit' }),
    entry('other-part', 300, null, { parent_id: 'deposit' }),
    entry('bank-adjustment', -100, null, { parent_id: 'deposit', plaid_split_adjustment: true }),
  ];
  const { summary, activity } = summarizeReportActivity(rows, types);
  assert.deepEqual([summary.incomeCents, summary.spendingCents, summary.netCents], [900, 0, 900]);
  assert.deepEqual(activity.income.map(({ id }) => id), ['salary', 'other-part', 'bank-adjustment']);
  const flow = buildReportCashFlow(rows, categories, groups, 'category');
  assert.deepEqual(laneAmounts(flow.outflows), [['income-reversal', 100], ['surplus', 900]]);
  assertConserved(flow);

  const adjustment = rows.at(-1);
  const categorized = [...rows.slice(0, -1), { ...adjustment, category: groceries, category_id: groceries.id }];
  const categorizedSummary = summarizePeriod(categorized, types);
  assert.deepEqual([categorizedSummary.incomeCents, categorizedSummary.spendingCents, categorizedSummary.netCents],
    [1000, 100, 900]);
});

test('a full correction of an uncategorized split offsets the original direction', () => {
  for (const amount of [1000, -1000]) {
    const rows = [
      entry('original', 0, null, { has_splits: true }),
      entry('first-part', amount / 2, null, { parent_id: 'original' }),
      entry('second-part', amount / 2, null, { parent_id: 'original' }),
      entry('bank-adjustment', -amount, null, { parent_id: 'original', plaid_split_adjustment: true }),
    ];
    const { summary, activity } = summarizeReportActivity(rows, types);
    assert.deepEqual([summary.incomeCents, summary.spendingCents, summary.netCents], [0, 0, 0]);
    const adjusted = amount > 0 ? activity.income : activity.spending;
    assert.deepEqual(adjusted.map(({ id }) => id), ['first-part', 'second-part', 'bank-adjustment']);
  }
});

test('gross flow and adjustment lanes reconcile with net income, spending, and cash flow', () => {
  const rows = [
    entry('wages', 100_000, salary),
    entry('reversal', -5_000, salary),
    entry('purchase', -70_000),
    entry('refund', 10_000),
  ];
  const flow = buildReportCashFlow(rows, categories, groups, 'category');
  const { incomeCents, spendingCents, netCents } = summarizePeriod(rows, types);
  const detail = summarizeReportActivity(rows, types);
  assert.deepEqual(detail.activity.income.map(({ id }) => id), ['wages', 'reversal']);
  assert.deepEqual(detail.activity.spending.map(({ id }) => id), ['purchase', 'refund']);
  assert.deepEqual([incomeCents, spendingCents, netCents], [95_000, 60_000, 35_000]);
  assert.deepEqual([flow.incomeCents, flow.spendingCents, flow.netCents], [incomeCents, spendingCents, netCents]);
  assert.deepEqual([flow.grossInCents, flow.grossOutCents], [110_000, 75_000]);
  assert.deepEqual(laneAmounts(flow.inflows), [['income', 100_000], ['expense-credit', 10_000]]);
  assert.deepEqual(laneAmounts(flow.outflows), [['expense', 70_000], ['income-reversal', 5_000], ['surplus', 35_000]]);
  assert.deepEqual(flow.inflows[1].transactions.map(({ id }) => id), ['refund']);
  assert.deepEqual(flow.outflows[1].transactions.map(({ id }) => id), ['reversal']);
  assert.deepEqual(flow.outflows[2].transactions, []);
  assertConserved(flow);
});

test('keeps deficit, balanced activity and an empty report distinct', () => {
  const deficit = buildReportCashFlow([entry('purchase', -2_549, null)], categories, groups, 'category');
  assert.deepEqual(laneAmounts(deficit.inflows), [['deficit', 2_549]]);
  assert.deepEqual(deficit.inflows[0].transactions, []);
  assert.equal(deficit.outflows[0].label, 'Uncategorized');
  assert.equal(deficit.netCents, -2_549);
  assertConserved(deficit);

  const balanced = buildReportCashFlow([entry('deposit', 1, null), entry('payment', -1, null)], categories, groups, 'category');
  assert.deepEqual(laneAmounts(balanced.inflows), [['income', 1]]);
  assert.deepEqual(laneAmounts(balanced.outflows), [['expense', 1]]);
  assert.equal(balanced.netCents, 0);
  assertConserved(balanced);

  const empty = buildReportCashFlow([entry('zero', 0)], categories, groups, 'category');
  assert.deepEqual([empty.inflows, empty.outflows, empty.volumeCents], [[], [], 0]);
});

test('uses only posted activity and keeps only children of eligible split parents', () => {
  const eligible = entry('parent', -8_000, groceries, { has_splits: true });
  const ineligible = [
    entry('pending', -8_000, groceries, { is_pending: true }),
    entry('hidden', -8_000, groceries, { is_hidden: true }),
    entry('deleted', -8_000, groceries, { deleted_at: '2026-08-01' }),
    entry('paired', 8_000, salary, { transfer_pair_id: 'pair' }),
    entry('categorized', -8_000, transfer),
  ];
  const flow = buildReportCashFlow([
    eligible,
    ...ineligible,
    ...ineligible.map(({ id }) => entry(`child-${id}`, -8_000, groceries, { parent_id: id })),
    entry('visible-split', -1_100, groceries, { parent_id: eligible.id }),
    entry('hidden-split', -2_200, groceries, { parent_id: eligible.id, is_hidden: true }),
    entry('orphan', -3_300, groceries, { parent_id: 'missing' }),
    entry('standalone-transfer', 4_400, transfer),
    entry('standalone-pair', 5_500, salary, { transfer_pair_id: 'pair' }),
  ], categories, groups, 'category');
  assert.equal(flow.grossOutCents, 1_100);
  assert.equal(flow.grossInCents, 0);
  assert.deepEqual(flow.outflows[0].transactions.map(({ id }) => id), ['visible-split']);
  assertConserved(flow);
});

test('carries the selected account, category and currency through to exact lane transactions', () => {
  const rows = [
    entry('parent', -10_000, groceries, { has_splits: true }),
    entry('matching-split', -2_100, groceries, { parent_id: 'parent' }),
    entry('matching-credit', 700),
    entry('another-account', -2_000, groceries, { account_id: 'credit' }),
    entry('another-category', 3_000, salary),
    entry('another-currency', -4_000, groceries, { currency: 'CAD' }),
    entry('inaccessible', -5_000, groceries, { account_id: 'hidden-account' }),
  ];
  const matches = filterReportTransactions(rows, types, {
    ...EMPTY_REPORT_FILTERS, accountIds: ['checking', 'hidden-account'], categoryIds: [groceries.id],
  }, 'USD', new Set(['checking', 'credit']));
  const flow = buildReportCashFlow(matches, categories, groups, 'group');
  assert.equal(flow.outflows[0].label, 'Living expenses');
  assert.deepEqual(flow.outflows[0].transactions.map(({ id }) => id), ['matching-split']);
  assert.deepEqual(flow.inflows[0].transactions.map(({ id }) => id), ['matching-credit']);
  assert.equal(flow.netCents, -1_400);
  assertConserved(flow);
});

test('groups small lanes by size while preserving all contributing entries in date order', () => {
  const rows = [9, 8, 7, 6, 5, 4].map((amount, index) => entry(`merchant-${index}`, -amount, groceries, {
    merchant: { id: `m${index}`, name: `Merchant ${index}` },
    merchant_id: `m${index}`,
    date: `2026-08-0${index + 1}`,
  }));
  const flow = buildReportCashFlow(rows.reverse(), categories, groups, 'merchant');
  assert.deepEqual(flow.outflows.map(({ label }) => label), [
    'Merchant 0', 'Merchant 1', 'Merchant 2', 'Merchant 3', 'Other expenses',
  ]);
  const other = flow.outflows[4];
  assert.equal(other.amountCents, 9);
  assert.equal(other.groupedCount, 2);
  assert.deepEqual(other.transactions.map(({ id }) => id), ['merchant-5', 'merchant-4']);
  assertConserved(flow);
  assert.equal(buildReportCashFlow(rows, categories, groups, 'account').outflows[0].label, 'Checking');
});

test('preserves individual cents through the supported range and rejects unsupported totals', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const flow = buildReportCashFlow([entry('large', max, salary), entry('small', -1)], categories, groups, 'category');
  assert.deepEqual([flow.grossInCents, flow.grossOutCents, flow.netCents], [max, 1, max - 1]);
  assertConserved(flow);
  for (const rows of [
    [entry('large', max, salary), entry('excess', 1, salary)],
    [entry('unsafe', max + 1, salary)],
    [entry('fractional', -1.5)],
  ]) {
    assert.equal(buildReportCashFlow(rows, categories, groups, 'category'), null);
  }
});
