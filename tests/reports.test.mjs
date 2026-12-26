import assert from 'node:assert/strict';
import test from 'node:test';

import {
  breakdownByCategory,
  breakdownByAccount,
  breakdownByGroup,
  breakdownByMerchant,
  buildGroupTypeByCategoryId,
  comparePeriods,
  isBudgetSpendingTransaction,
  monthlyTrend,
  reportableTransactions,
  summarizePeriod,
  summarizeReportActivity,
  summarizeUncategorizedInflows,
} from '../packages/core/src/domain/reports.ts';

const GROUPS = [
  { id: 'g-expense', name: 'Food & Dining', type: 'expense' },
  { id: 'g-income', name: 'Income', type: 'income' },
  { id: 'g-transfer', name: 'Transfers', type: 'transfer' },
];

const CATEGORIES = [
  { id: 'c-groceries', name: 'Groceries', group_id: 'g-expense' },
  { id: 'c-restaurants', name: 'Restaurants', group_id: 'g-expense' },
  { id: 'c-salary', name: 'Salary', group_id: 'g-income' },
  { id: 'c-transfer', name: 'Account transfer', group_id: 'g-transfer' },
];

const TYPES = buildGroupTypeByCategoryId(CATEGORIES, GROUPS);

let seq = 0;
const tx = (overrides = {}) => ({
  id: `t${(seq += 1)}`,
  amount_cents: -1000,
  is_hidden: false,
  is_pending: false,
  deleted_at: null,
  has_splits: false,
  parent_id: null,
  transfer_pair_id: null,
  category: CATEGORIES[0],
  ...overrides,
});

test('income and spending are separated by category type', () => {
  const summary = summarizePeriod(
    [
      tx({ amount_cents: 500_000, category: CATEGORIES[2] }),
      tx({ amount_cents: -120_00 }),
      tx({ amount_cents: -80_00 }),
    ],
    TYPES,
  );

  assert.equal(summary.incomeCents, 500_000);
  assert.equal(summary.spendingCents, 20_000);
  assert.equal(summary.netCents, 480_000);
  assert.equal(summary.countedTransactions, 3);
});

test('report totals and breakdowns retain cents after large debits and credits cancel', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const rows = [tx({ amount_cents: -max }), tx({ amount_cents: -2 }), tx({ amount_cents: max })];
  assert.equal(summarizePeriod(rows, TYPES).spendingCents, 2);
  assert.equal(summarizePeriod(rows, TYPES).netCents, -2);
  assert.equal(breakdownByCategory(rows, TYPES).rows[0].amountCents, 2);
  assert.equal(monthlyTrend(rows.map((row) => ({ ...row, date: '2026-04-12' })), TYPES)[0].netCents, -2);
});

test('report figures remain independent, and comparisons never display rounded cents', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const summary = summarizePeriod([tx({ amount_cents: max, category: CATEGORIES[2] }), tx({ amount_cents: 2, category: CATEGORIES[2] }), tx({ amount_cents: -3 })], TYPES);
  assert.equal(Number.isNaN(summary.incomeCents), true);
  assert.equal(summary.netCents, max - 1);
  assert.equal(summary.spendingCents, 3);
  assert.equal(summary.savingsRate, null);
  assert.deepEqual(comparePeriods(max, -max), { deltaCents: Number.NaN, deltaRatio: null });

  const rows = [tx({ amount_cents: -max }), tx({ amount_cents: -2 }), tx({ amount_cents: max, category: CATEGORIES[1] })];
  const breakdown = breakdownByCategory(rows, TYPES);
  assert.equal(breakdown.totalCents, 2);
  assert.equal(Number.isNaN(breakdown.rows[0].amountCents), true);
  assert.equal(breakdown.rows[0].transactions.length, 2);
  assert.equal(breakdown.rows[1].amountCents, -max);
});

test('split eligibility requires the same date, current household, account and currency as its parent', () => {
  const scope = { date: '2026-09-01', currency: 'USD', household_id: 'readable', account_id: 'cash' };
  const parent = tx({ ...scope, id: 'parent-scope', has_splits: true, amount_cents: -300 });
  const child = tx({ ...scope, id: 'child-scope', parent_id: parent.id, amount_cents: -100 });
  assert.deepEqual(reportableTransactions([parent, child, { ...child, id: 'other-home', household_id: 'other' },
    { ...child, id: 'other-account', account_id: 'other' }, { ...child, id: 'other-currency', currency: 'CAD' },
    { ...child, id: 'other-date', date: '2026-09-02' }], TYPES).map(({ id }) => id), [child.id]);
});

test('transfers between your own accounts are not income or spending', () => {
  // The classic inflation bug: moving $5,000 to savings looks like $5,000 of
  // income on one side and $5,000 of spending on the other.
  const summary = summarizePeriod(
    [
      tx({ amount_cents: 500_000, category: CATEGORIES[3] }),
      tx({ amount_cents: -500_000, category: CATEGORIES[3] }),
      tx({ amount_cents: -2_500 }),
    ],
    TYPES,
  );

  assert.equal(summary.incomeCents, 0);
  assert.equal(summary.spendingCents, 2_500);
  assert.equal(summary.countedTransactions, 1);
});

test('a Plaid-matched transfer pair is excluded even without a transfer category', () => {
  const summary = summarizePeriod(
    [
      tx({ amount_cents: 100_000, category: CATEGORIES[0], transfer_pair_id: 'x' }),
      tx({ amount_cents: -3_000 }),
    ],
    TYPES,
  );

  assert.equal(summary.incomeCents, 0);
  assert.equal(summary.spendingCents, 3_000);
});

test('budget spending excludes both transfer signals', () => {
  const ordinary = {
    category_id: CATEGORIES[0].id,
    parent_id: null,
    has_splits: false,
    transfer_pair_id: null,
  };

  assert.equal(
    isBudgetSpendingTransaction(
      { ...ordinary, transfer_pair_id: 'matched-transfer' },
      TYPES,
    ),
    false,
  );
  assert.equal(
    isBudgetSpendingTransaction(
      { ...ordinary, category_id: CATEGORIES[3].id },
      TYPES,
    ),
    false,
  );
  assert.equal(isBudgetSpendingTransaction(ordinary, TYPES), true);
});

test('hidden transactions are left out', () => {
  const summary = summarizePeriod(
    [tx({ amount_cents: -9_999, is_hidden: true }), tx({ amount_cents: -1_000 })],
    TYPES,
  );

  assert.equal(summary.spendingCents, 1_000);
});

test('a split parent is dropped when its children are present', () => {
  // Counting both would double the amount.
  const parent = tx({ id: 'parent', amount_cents: -10_000 });
  const summary = summarizePeriod(
    [
      parent,
      tx({ amount_cents: -6_000, parent_id: 'parent' }),
      tx({ amount_cents: -4_000, parent_id: 'parent' }),
    ],
    TYPES,
  );

  assert.equal(summary.spendingCents, 10_000);
  assert.equal(summary.countedTransactions, 2);
});

test('a split parent is never counted even if its children are unavailable', () => {
  const summary = summarizePeriod(
    [tx({ id: 'parent', amount_cents: -10_000, has_splits: true })],
    TYPES,
  );
  assert.equal(summary.spendingCents, 0);
  assert.equal(summary.countedTransactions, 0);
});

test('children of hidden, pending, removed, matched, or categorized transfers are excluded', () => {
  const eligible = tx({ id: 'posted', has_splits: true });
  const excludedParents = [
    tx({ id: 'hidden', has_splits: true, is_hidden: true }),
    tx({ id: 'pending', has_splits: true, is_pending: true }),
    tx({ id: 'removed', has_splits: true, deleted_at: '2026-08-01' }),
    tx({ id: 'paired', has_splits: true, transfer_pair_id: 'pair' }),
    tx({ id: 'categorized', has_splits: true, category: CATEGORIES[3] }),
  ];
  const kept = reportableTransactions([
    eligible,
    ...excludedParents,
    ...excludedParents.map((parent) => tx({ parent_id: parent.id })),
    tx({ id: 'split', parent_id: eligible.id }),
    tx({ parent_id: eligible.id, is_pending: true }),
    tx({ parent_id: 'not-loaded' }),
    tx({ is_pending: true }),
    tx({ deleted_at: '2026-08-01' }),
  ], TYPES);
  assert.deepEqual(kept.map(({ id }) => id), ['split']);
});

test('expense credits reduce spending and income reversals reduce income', () => {
  const transactions = [
    tx({ date: '2026-08-01', amount_cents: -10_000 }),
    tx({ date: '2026-08-02', amount_cents: 2_500 }),
    tx({ date: '2026-08-03', category: CATEGORIES[2], amount_cents: 20_000 }),
    tx({ date: '2026-08-04', category: CATEGORIES[2], amount_cents: -5_000 }),
  ];
  const summary = summarizePeriod(transactions, TYPES);
  assert.equal(summary.incomeCents, 15_000);
  assert.equal(summary.spendingCents, 7_500);
  assert.equal(summary.netCents, 7_500);
  assert.equal(summary.savingsRate, 0.5);
  assert.deepEqual(monthlyTrend(transactions, TYPES), [{ month: '2026-08', ...summary }]);
});

test('uncategorized activity uses sign, including the seeded Uncategorized category', () => {
  const uncategorized = {
    id: 'seeded',
    name: 'Uncategorized',
    group_id: 'g-expense',
    system_key: 'uncategorized',
  };
  const types = new Map(TYPES).set(uncategorized.id, 'expense');
  const transactions = [
    tx({ category: null, amount_cents: -2_000 }),
    tx({ category: uncategorized, amount_cents: -1_000 }),
    tx({ category: uncategorized, amount_cents: 40_000 }),
  ];
  const { summary, activity } = summarizeReportActivity(transactions, types);
  const spending = breakdownByCategory(transactions, types);
  assert.equal(summary.incomeCents, 40_000);
  assert.equal(summary.spendingCents, 3_000);
  assert.deepEqual(summarizeUncategorizedInflows(activity.income), { amountCents: 40_000, entries: [transactions[2]] });
  assert.equal(spending.rows[0].id, 'uncategorized');
  assert.equal(spending.rows[0].transactionCount, 2);
  assert.equal(spending.totalCents, summary.spendingCents);
});

test('savings rate is null when income is fully reversed', () => {
  const summary = summarizePeriod(
    [tx({ amount_cents: 1_000, category: CATEGORIES[2] }), tx({ amount_cents: -1_000, category: CATEGORIES[2] })],
    TYPES,
  );
  assert.equal(summary.incomeCents, 0);
  assert.equal(summary.savingsRate, null);
});

test('savings rate is null when nothing came in, not zero', () => {
  // "0% saved" and "no income at all" are different situations.
  const summary = summarizePeriod([tx({ amount_cents: -5_000 })], TYPES);
  assert.equal(summary.savingsRate, null);
});

test('savings rate is the share of income kept', () => {
  const summary = summarizePeriod(
    [
      tx({ amount_cents: 100_000, category: CATEGORIES[2] }),
      tx({ amount_cents: -25_000 }),
    ],
    TYPES,
  );

  assert.equal(summary.savingsRate, 0.75);
});

test('a deficit produces a negative savings rate rather than clamping', () => {
  const summary = summarizePeriod(
    [
      tx({ amount_cents: 10_000, category: CATEGORIES[2] }),
      tx({ amount_cents: -15_000 }),
    ],
    TYPES,
  );

  assert.equal(summary.netCents, -5_000);
  assert.equal(summary.savingsRate, -0.5);
});

test('an empty period is all zeroes, not an error', () => {
  const summary = summarizePeriod([], TYPES);
  assert.deepEqual(summary, {
    incomeCents: 0,
    spendingCents: 0,
    netCents: 0,
    savingsRate: null,
    countedTransactions: 0,
  });
});

test('reportable rows exclude transfers, hidden rows and covered parents', () => {
  const kept = reportableTransactions(
    [
      tx({ id: 'keep', amount_cents: -100 }),
      tx({ is_hidden: true }),
      tx({ category: CATEGORIES[3] }),
      tx({ id: 'parent' }),
      tx({ parent_id: 'parent' }),
    ],
    TYPES,
  );

  assert.deepEqual(
    kept.map((t) => t.id).sort(),
    ['keep', kept.find((t) => t.parent_id === 'parent').id].sort(),
  );
});

test('category breakdown sorts by size and shares sum to one', () => {
  const breakdown = breakdownByCategory(
    [
      tx({ amount_cents: -7_500, category: CATEGORIES[0] }),
      tx({ amount_cents: -2_500, category: CATEGORIES[1] }),
    ],
    TYPES,
  );

  assert.equal(breakdown.totalCents, 10_000);
  assert.deepEqual(breakdown.rows.map((r) => r.label), ['Groceries', 'Restaurants']);
  assert.equal(breakdown.rows[0].share, 0.75);
  assert.equal(
    breakdown.rows.reduce((sum, r) => sum + r.share, 0),
    1,
  );
});

test('breakdown buckets uncategorized spending rather than dropping it', () => {
  const breakdown = breakdownByCategory(
    [tx({ amount_cents: -4_000, category: null })],
    TYPES,
  );

  assert.equal(breakdown.rows.length, 1);
  assert.equal(breakdown.rows[0].label, 'Uncategorized');
});

test('credit and fully refunded rows remain available to reconcile the breakdown', () => {
  const transactions = [
    tx({ amount_cents: -1_000, category: CATEGORIES[0] }),
    tx({ amount_cents: 2_000, category: CATEGORIES[0] }),
    tx({ amount_cents: -5_000, category: CATEGORIES[1] }),
    tx({ amount_cents: 5_000, category: CATEGORIES[1] }),
    tx({ amount_cents: -7_000, category: null }),
    tx({ amount_cents: -5_000, category: CATEGORIES[2] }),
  ];
  const report = breakdownByCategory(transactions, TYPES);
  assert.equal(report.totalCents, 6_000);
  assert.equal(report.totalCents, summarizePeriod(transactions, TYPES).spendingCents);
  assert.deepEqual(report.rows.map((row) => [row.amountCents, row.share]), [
    [7_000, 1], [0, 0], [-1_000, 0],
  ]);
  for (const row of report.rows) {
    assert.equal(row.amountCents, row.transactions.reduce((sum, entry) => sum - entry.amount_cents, 0));
  }
});

test('group breakdown rolls categories up to their group', () => {
  const breakdown = breakdownByGroup(
    [
      tx({ amount_cents: -7_500, category: CATEGORIES[0] }),
      tx({ amount_cents: -2_500, category: CATEGORIES[1] }),
    ],
    CATEGORIES,
    GROUPS,
  );

  assert.equal(breakdown.rows.length, 1);
  assert.equal(breakdown.rows[0].label, 'Food & Dining');
  assert.equal(breakdown.rows[0].amountCents, 10_000);
  assert.equal(breakdown.rows[0].transactionCount, 2);
});

test('merchant and account breakdowns share the reportable transaction rules', () => {
  const merchant = { id: 'm-coffee', name: 'Coffee Shop' };
  const account = { id: 'a-checking', name: 'Checking' };
  const breakdown = breakdownByMerchant(
    [
      tx({ amount_cents: -7_500, merchant, account }),
      tx({ amount_cents: -2_500, merchant: null, account }),
      tx({ amount_cents: -50_000, merchant, account, transfer_pair_id: 'move' }),
      tx({ amount_cents: -40_000, merchant, account, category: CATEGORIES[3] }),
      tx({ amount_cents: -25_000, merchant, account, is_hidden: true }),
    ],
    TYPES,
  );
  const accounts = breakdownByAccount(
    [
      tx({ amount_cents: -7_500, merchant, account }),
      tx({ amount_cents: -2_500, merchant: null, account }),
      tx({ amount_cents: -40_000, merchant, account, category: CATEGORIES[3] }),
    ],
    TYPES,
  );

  assert.deepEqual(breakdown.rows.map(({ transactions, ...row }) => row), [
    {
      id: 'm-coffee',
      label: 'Coffee Shop',
      amountCents: 7_500,
      transactionCount: 1,
      share: 0.75,
    },
    {
      id: 'uncategorized',
      label: 'Uncategorized',
      amountCents: 2_500,
      transactionCount: 1,
      share: 0.25,
    },
  ]);
  assert.equal(accounts.rows[0].label, 'Checking');
  assert.equal(accounts.rows[0].amountCents, 10_000);
  assert.equal(accounts.rows[0].share, 1);
});

test('monthly trends include quiet months and calculate savings per month', () => {
  const trend = monthlyTrend(
    [
      tx({ date: '2026-01-04', amount_cents: 10_000, category: CATEGORIES[2] }),
      tx({ date: '2026-01-05', amount_cents: -4_000 }),
      tx({ date: '2026-03-05', amount_cents: -2_500 }),
      tx({ date: '2026-03-06', amount_cents: 1_000, category: CATEGORIES[2] }),
      tx({ date: '2026-03-07', amount_cents: -50_000, transfer_pair_id: 'move' }),
    ],
    TYPES,
    ['2026-01', '2026-02', '2026-03'],
  );

  assert.deepEqual(trend, [
    {
      month: '2026-01',
      incomeCents: 10_000,
      spendingCents: 4_000,
      netCents: 6_000,
      savingsRate: 0.6,
      countedTransactions: 2,
    },
    {
      month: '2026-02',
      incomeCents: 0,
      spendingCents: 0,
      netCents: 0,
      savingsRate: null,
      countedTransactions: 0,
    },
    {
      month: '2026-03',
      incomeCents: 1_000,
      spendingCents: 2_500,
      netCents: -1_500,
      savingsRate: -1.5,
      countedTransactions: 2,
    },
  ]);
});

test('period comparison reports both the amount and the proportion', () => {
  assert.deepEqual(comparePeriods(150_00, 100_00), {
    deltaCents: 50_00,
    deltaRatio: 0.5,
  });
});

test('comparison against an empty previous period has no percentage', () => {
  // There is no meaningful percentage increase from nothing.
  assert.deepEqual(comparePeriods(100_00, 0), {
    deltaCents: 100_00,
    deltaRatio: null,
  });
});

test('comparison handles a fall as well as a rise', () => {
  const change = comparePeriods(50_00, 200_00);
  assert.equal(change.deltaCents, -150_00);
  assert.equal(change.deltaRatio, -0.75);
});
