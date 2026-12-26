import assert from 'node:assert/strict';
import test from 'node:test';

import { budgetCopyBasis, sameBudgetCopyBasis, sharedBudgetCopySpending } from '../apps/mintea/components/budget/budgetCopyReview.ts';
import {
  budgetCarryPreview,
  sharedBudgetActivity,
  budgetFlexProgress,
  budgetFlexibleRoom,
  budgetHeadline,
  monthlyBudget,
  budgetMonth,
  budgetMonthRange,
  budgetPostedTransactions,
  budgetProgress,
  budgetResetRows,
  budgetTotal,
  formatBudgetAmount,
  isBudgetCategory,
  irregularBudgetMonth,
  planIrregularBudgetRepeat,
  parseBudgetAmount,
  shiftBudgetMonth,
} from '../packages/core/src/domain/budget.ts';

test('history reset preview keeps fixed limits, skips protected or missing categories, and distinguishes no limit from zero', () => {
  const month = '2026-12-01';
  const names = ['create', 'exclude', 'existing', 'missing', 'range', 'target', 'unchanged'];
  const categories = names.map((id) => ({ id, name: id, group_id: 'expenses', exclude_from_budget: id === 'exclude', updated_at: 'category-rev' }));
  const plans = names.filter((id) => id !== 'create').map((id) => ({
    id, month, category_id: id, planned_cents: id === 'missing' ? 0 : 123, bucket_type: 'fixed', carry_forward_cents: 4, updated_at: 'plan-rev',
  }));
  const history = {
    month, categories, plans, targets: [{ category_id: 'target', start_month: month, due_month: month }],
    groups: [{ id: 'expenses', type: 'expense', name: 'Expenses' }],
    suggestions: new Map(names.filter((id) => id !== 'missing' && id !== 'range').map((id) => [id, id === 'unchanged' ? 123 : 224])),
    outOfRange: new Set(['range']), complete: true,
  };
  const rows = budgetResetRows(history);
  const changes = rows.filter(({ skip }) => !skip);
  assert.deepEqual(changes.map(({ categoryId, currentCents, suggestedCents, bucket }) => [categoryId, currentCents, suggestedCents, bucket]), [
    ['create', null, 224, 'flexible'], ['existing', 123, 224, 'fixed'],
  ]);
  assert.deepEqual(changes[1].expectedPlan, { id: 'existing', updated_at: 'plan-rev' });
  assert.equal(changes[1].carriedCents, 4);
  assert.deepEqual(rows.filter(({ skip }) => skip).map(({ categoryId, skip }) => [categoryId, skip]), [
    ['exclude', 'Excluded from this budget'], ['missing', 'No positive net family spending to use'], ['range', 'Amount is out of range'],
    ['target', 'Has an active irregular target'], ['unchanged', 'Already matches the history'],
  ]);
  assert.equal(rows.find(({ categoryId }) => categoryId === 'missing').currentCents, 0);
  assert.ok(budgetResetRows({ ...history, complete: false }).every(({ skip }) => skip));
});

test('a budget exposes planned, spent, remaining, and a truthful status', () => {
  assert.deepEqual(budgetProgress(50_000, 42_500), {
    plannedCents: 50_000,
    spentCents: 42_500,
    remainingCents: 7_500,
    spentShare: 0.85,
    status: 'under',
  });
  assert.equal(budgetProgress(50_000, 50_001).status, 'over');
});

test('unplanned spending is not disguised as a zero-percent budget', () => {
  const progress = budgetProgress(null, 1_200);
  assert.equal(progress.status, 'unplanned');
  assert.equal(progress.spentShare, null);
  assert.equal(progress.remainingCents, -1_200);
});

test('spending against a zero-dollar limit is visibly over budget', () => {
  const progress = budgetProgress(0, 1_200);
  assert.equal(progress.status, 'over');
  assert.equal(progress.spentShare, Infinity);
});

test('budget months are canonical first-of-month dates', () => {
  assert.equal(budgetMonth('2026-08'), '2026-08-01');
  assert.equal(budgetMonth('2026-08-01'), '2026-08-01');
  assert.throws(() => budgetMonth('2026-08-02'), /first day/);
});

test('totals retain cents and aggregate planned amounts', () => {
  assert.deepEqual(budgetTotal([
    { plannedCents: 10_000, spentCents: 2_500 },
    { plannedCents: null, spentCents: 750 },
  ]), budgetProgress(10_000, 3_250));
});

test('a total with no category plans remains unplanned', () => {
  assert.deepEqual(budgetTotal([
    { plannedCents: null, spentCents: 2_500 },
    { plannedCents: null, spentCents: 750 },
  ]), budgetProgress(null, 3_250));
});

test('expense credits restore remaining cents without drawing a negative meter', () => {
  assert.deepEqual(budgetProgress(10_000, -1_500), {
    plannedCents: 10_000,
    spentCents: -1_500,
    remainingCents: 11_500,
    spentShare: 0,
    status: 'under',
  });
  assert.equal(budgetProgress(0, -1_500).spentShare, 0);
});

test('budget entry preserves cents and distinguishes a blank draft from zero', () => {
  assert.equal(formatBudgetAmount(12_345), '123.45');
  assert.equal(parseBudgetAmount(formatBudgetAmount(12_345)), 12_345);
  assert.equal(parseBudgetAmount('$1,234.09'), 123_409);
  assert.equal(parseBudgetAmount('.05'), 5);
  assert.equal(parseBudgetAmount('0'), 0);
  assert.equal(parseBudgetAmount('  '), null);
  for (const malformed of ['$', '-1.00', '1.001', '2e5', '1,23', '12 dollars', '999999999999999999']) {
    assert.equal(parseBudgetAmount(malformed), null, malformed);
  }
});

test('the monthly range handles complete December and leap February boundaries', () => {
  assert.equal(shiftBudgetMonth('2026-12-01', 1), '2027-01-01');
  assert.equal(shiftBudgetMonth('2026-01-01', -1), '2025-12-01');
  assert.deepEqual(budgetMonthRange('2024-02-01'), { start: '2024-02-01', end: '2024-02-29' });
});

test('only real included expense categories can contribute to expense budgets', () => {
  const ordinary = { system_key: null, exclude_from_budget: false };
  assert.equal(isBudgetCategory(ordinary, 'expense'), true);
  assert.equal(isBudgetCategory(ordinary, 'transfer'), false);
  assert.equal(isBudgetCategory(ordinary, 'income'), false);
  assert.equal(isBudgetCategory({ ...ordinary, exclude_from_budget: true }, 'expense'), false);
  assert.equal(isBudgetCategory({ ...ordinary, system_key: 'uncategorized' }, 'expense'), false);
});


test('carry-forward adds last month’s remaining cents to its base without compounding carry', () => {
  assert.deepEqual(
    budgetCarryPreview({ plannedCents: 15_042, carryForwardCents: 5_017 }, 5_002, true),
    {
      baseCents: 10_025,
      previousRemainingCents: 10_040,
      suggestedCents: 20_065,
      carryForwardCents: 10_040,
    },
  );
  assert.equal(
    budgetCarryPreview({ plannedCents: 15_042, carryForwardCents: 5_017 }, 5_002, false).suggestedCents,
    10_025,
  );
});

test('overages reduce next month’s limit to a zero-dollar floor and credits restore room', () => {
  assert.deepEqual(
    budgetCarryPreview({ plannedCents: 10_000, carryForwardCents: 0 }, 25_025, true),
    { baseCents: 10_000, previousRemainingCents: -15_025, suggestedCents: 0, carryForwardCents: -10_000 },
  );
  assert.deepEqual(
    budgetCarryPreview({ plannedCents: 8_000, carryForwardCents: -2_000 }, -400, true),
    { baseCents: 10_000, previousRemainingCents: 8_400, suggestedCents: 18_400, carryForwardCents: 8_400 },
  );
});

test('a reviewed copy requires another review after a late posting or a new source limit version', () => {
  const plan = { id: 'limit', category_id: 'groceries', updated_at: '2026-11-28T05:00:00Z' };
  const read = (amountCents, truncated = false) => sharedBudgetCopySpending({
    truncated,
    rows: [{ id: 'groceries', amountCents }],
  });
  const reviewed = budgetCopyBasis(plan, read(5_000));
  assert.equal(sameBudgetCopyBasis(reviewed, budgetCopyBasis(plan, read(5_000))), true);
  assert.equal(sameBudgetCopyBasis(reviewed, budgetCopyBasis(plan, read(7_000))), false);
  assert.equal(sameBudgetCopyBasis(reviewed, budgetCopyBasis(plan, read(5_000, true))), false);
  assert.equal(sameBudgetCopyBasis(reviewed, budgetCopyBasis({ ...plan, updated_at: '2026-12-01T03:00:00Z' }, read(5_000))), false);
  assert.equal(sameBudgetCopyBasis(reviewed, budgetCopyBasis({ ...plan, id: 'replacement' }, read(5_000))), false);
});

test('base-only copy can proceed with incomplete activity and distinguishes it from a reviewed zero', () => {
  const plan = { id: 'limit', category_id: 'groceries', updated_at: '2026-11-28T05:00:00Z' };
  const incomplete = budgetCopyBasis(plan, sharedBudgetCopySpending({ truncated: true, rows: [] }));
  const noHistory = budgetCopyBasis(plan, sharedBudgetCopySpending(null));
  const noSpending = budgetCopyBasis(plan, sharedBudgetCopySpending({ truncated: false, rows: [] }));
  assert.equal(incomplete.sharedSpentCents, null);
  assert.equal(noSpending.sharedSpentCents, 0);
  assert.equal(sameBudgetCopyBasis(incomplete, noHistory), true);
  assert.equal(sameBudgetCopyBasis(incomplete, noSpending), false);
});

test('a shared spending cap includes unplanned categories and Uncategorized and nets credits', () => {
  const rows = [
    { id: 'planned-groceries', amountCents: 3_000 },
    { id: 'unplanned-dining', amountCents: 2_000 },
    { id: 'credit-clothes', amountCents: -200 },
    { id: 'uncategorized', amountCents: 1_300 },
    { id: 'excluded-travel', amountCents: 20_000 },
  ];
  const included = new Set(['planned-groceries', 'unplanned-dining', 'credit-clothes']);
  assert.deepEqual(budgetFlexProgress(6_000, rows, included), budgetProgress(6_000, 6_100));
  assert.equal(budgetFlexProgress(null, rows, included).status, 'unplanned');
  assert.equal(budgetFlexProgress(0, rows, included).status, 'over');
});

test('shared carry and suggestions cannot reveal private spending or unresolved accounts', () => {
  const shared = { id: 'a', account: { visibility: 'family' }, amount_cents: -2000 };
  const privateRow = { id: 'b', account: { visibility: 'private' }, amount_cents: -7999 };
  const rows = [shared, privateRow, { id: 'missing', account: null }, { id: 'unknown' }];
  assert.deepEqual(sharedBudgetActivity(rows), [shared]);
  assert.equal(rows.length, 4);
});

test('the graphic uses the stricter of flexible limits and cap headroom', () => {
  const rows = [
    { bucket: 'fixed', plannedCents: 40_000, spentCents: 10_000 },
    { bucket: 'irregular', plannedCents: 8_000, irregularCommitmentCents: 15_000, spentCents: 4_000 },
    { bucket: 'flexible', plannedCents: 40_000, spentCents: 8_000 },
    { bucket: 'flexible', plannedCents: null, spentCents: 6_000 },
  ];
  const limits = budgetProgress(88_000, 22_000);
  assert.deepEqual(budgetHeadline(budgetFlexibleRoom(90_000, rows, 2_000), budgetProgress(90_000, 30_000), limits), {
    basis: 'cap', limitCents: 90_000, postedCents: 30_000, fixedCents: 30_000, irregularCents: 11_000,
    remainingCents: 19_000, chartLimitCents: 90_000, chartTotalCents: 90_000,
  });
  assert.deepEqual(budgetHeadline(budgetFlexibleRoom(100_000, rows, 2_000), budgetProgress(100_000, 30_000), limits), {
    basis: 'flexible', limitCents: 40_000, postedCents: 16_000, fixedCents: 0, irregularCents: 0,
    remainingCents: 24_000, chartLimitCents: 40_000, chartTotalCents: 40_000,
  });
});

test('credits extend the chart scale while overages keep a separate cap boundary', () => {
  const unplanned = budgetProgress(null, 0);
  const credit = budgetHeadline(budgetFlexibleRoom(500, [], -150), budgetProgress(500, -150), unplanned);
  assert.deepEqual(credit, {
    basis: 'cap', limitCents: 500, postedCents: -150, fixedCents: 0, irregularCents: 0,
    remainingCents: 650, chartLimitCents: 650, chartTotalCents: 650,
  });
  const fixed = [{ bucket: 'fixed', plannedCents: 800, spentCents: 400 }];
  assert.deepEqual(budgetHeadline(budgetFlexibleRoom(1000, fixed, 900), budgetProgress(1000, 1300), budgetProgress(800, 400)), {
    basis: 'cap', limitCents: 1000, postedCents: 1300, fixedCents: 400, irregularCents: 0,
    remainingCents: -700, chartLimitCents: 1000, chartTotalCents: 1700,
  });
});

test('the headline distinguishes fixed-only plans, explicit zero limits, and missing or incomplete data', () => {
  const unplanned = budgetProgress(null, 0);
  const hasFixed = [{ bucket: 'fixed', plannedCents: 1000, spentCents: 200 }];
  const fixedRoom = budgetFlexibleRoom(null, hasFixed);
  assert.equal(fixedRoom.remainingCents, null);
  assert.deepEqual(budgetHeadline(fixedRoom, unplanned, budgetProgress(1000, 200)), {
    basis: 'category', limitCents: 1000, postedCents: 200, fixedCents: 0, irregularCents: 0,
    remainingCents: 800, chartLimitCents: 1000, chartTotalCents: 1000,
  });
  assert.equal(budgetHeadline(budgetFlexibleRoom(0, [], 300), budgetProgress(0, 300), unplanned).remainingCents, -300);
  assert.equal(budgetHeadline(budgetFlexibleRoom(null, [], 300), budgetProgress(null, 300), unplanned), null);
  assert.equal(budgetHeadline(null, budgetProgress(1000, 400), budgetProgress(500, 300)), null);
});

test('posted evidence agrees with the cap and retains credit, split, and uncategorized rows', () => {
  const rows = [
    { id: 'groceries', amountCents: -525, transactions: [
      { id: 'refund', date: '2026-12-12', amount_cents: 800 }, { id: 'split-food', date: '2026-12-10', amount_cents: -275 },
    ] },
    { id: 'unplanned', amountCents: 325, transactions: [{ id: 'split-other', date: '2026-12-10', amount_cents: -325 }] },
    { id: 'uncategorized', amountCents: 100, transactions: [{ id: 'uncategorized-charge', date: '2026-12-09', amount_cents: -100 }] },
    { id: 'excluded', amountCents: 1500, transactions: [{ id: 'excluded-charge', date: '2026-12-20', amount_cents: -1500 }] },
  ];
  const eligible = new Set(['groceries', 'unplanned']);
  const evidence = budgetPostedTransactions(rows, eligible);
  assert.deepEqual(evidence.map(({ id }) => id), ['refund', 'split-food', 'split-other', 'uncategorized-charge']);
  assert.equal(evidence.reduce((sum, entry) => sum - entry.amount_cents, 0), budgetFlexProgress(3000, rows, eligible).spentCents);
});

test('Budget and Overview reconcile mixed limits, non-monthly reserves, refunds and out-of-plan activity', () => {
  const month = '2026-12-01';
  const plan = (category_id, bucket_type, planned_cents) => ({ category_id, month, bucket_type, planned_cents });
  const input = {
    month, eligible: new Set(['groceries', 'rent', 'insurance', 'fuel']), capCents: 100_000,
    plans: [plan('rent', 'fixed', 50_000), plan('groceries', 'flexible', 50_000),
      plan('excluded', 'fixed', 40_000), { ...plan('fuel', 'fixed', 1), month: '2026-11-01' }],
    targets: [{ category_id: 'insurance', start_month: month, due_month: '2027-01-01', target_cents: 20_000, opening_cents: 0 }],
    activity: [
      { id: 'groceries', amountCents: -200 }, { id: 'rent', amountCents: 25_000 },
      { id: 'fuel', amountCents: 350 }, { id: 'uncategorized', amountCents: 1_200 },
      { id: 'excluded', amountCents: 1_900 },
    ],
  };
  const current = monthlyBudget(input);
  assert.equal(current.limits.size, 2);
  assert.equal(current.rows.has('excluded'), false);
  assert.equal(current.rows.get('insurance').bucket, 'irregular');
  assert.equal(current.cap.spentCents, 26_350);
  assert.equal(current.headline.basis, 'cap');
  assert.equal(current.headline.fixedCents, 25_000);
  assert.equal(current.headline.irregularCents, 10_000);
  assert.equal(current.headline.remainingCents, 38_650);
  const uncapped = monthlyBudget({ ...input, capCents: null });
  assert.equal(uncapped.headline.basis, 'flexible');
  assert.equal(uncapped.headline.remainingCents, 48_650);
  assert.equal(monthlyBudget({ ...input, capCents: 0 }).headline.remainingCents, -61_350);
  const irregularOnly = monthlyBudget({ ...input, plans: [], capCents: null, month: '2027-01-01' });
  assert.equal(irregularOnly.headline, null);
  assert.equal(irregularOnly.irregularCents, 20_000);
  assert.equal(monthlyBudget({ ...input, month: '2027-02-01' }).irregularCents, undefined);
});


test('large credits offset debits exactly even when an intermediate sum exceeds safe cents', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const entries = [{ id: 'a', amountCents: max }, { id: 'b', amountCents: 2 }, { id: 'c', amountCents: -max }];
  assert.equal(budgetFlexProgress(100, entries, new Set(['a', 'b', 'c'])).spentCents, 2);
  assert.equal(budgetTotal(entries.map(({ amountCents }) => ({ plannedCents: null, spentCents: amountCents }))).spentCents, 2);
});

test('an unrepresentable credit or set of limits makes the monthly summary unavailable', () => {
  const month = '2026-12-01';
  const max = Number.MAX_SAFE_INTEGER;
  const plan = (category_id, planned_cents) => ({ month, category_id, planned_cents, bucket_type: 'flexible' });
  const base = { month, eligible: new Set(['a', 'b']), capCents: null, targets: [], activity: [], plans: [] };
  assert.equal(monthlyBudget({ ...base, plans: [plan('a', max), plan('b', 1)] }), null);
  assert.equal(monthlyBudget({ ...base, capCents: max, activity: [{ id: 'a', amountCents: -1 }] }), null);
  assert.equal(monthlyBudget(base).headline, null);
});

test('calendar repeats plan finite, non-overlapping cycles with exact monthly cents', () => {
  const first = { startMonth: '2026-11', dueMonth: '2027-01', targetCents: 1001, openingCents: 101 };
  const quarterly = planIrregularBudgetRepeat(first, 'quarterly', 3);
  assert.deepEqual(quarterly, [
    { ...first, startMonth: '2026-11-01', dueMonth: '2027-01-01' },
    { ...first, startMonth: '2027-02-01', dueMonth: '2027-04-01', openingCents: 0 },
    { ...first, startMonth: '2027-05-01', dueMonth: '2027-07-01', openingCents: 0 },
  ]);
  assert.equal(irregularBudgetMonth(quarterly[0], '2026-11').setAsideCents, 300);
  assert.equal(irregularBudgetMonth(quarterly[1], '2027-02').setAsideCents, 334);
  assert.equal(irregularBudgetMonth(quarterly[1], '2027-04').plannedToDateCents, 1001);
  assert.equal(planIrregularBudgetRepeat(first, 'half-yearly', 2)[1].dueMonth, '2027-07-01');
  assert.equal(planIrregularBudgetRepeat(first, 'annual', 5)[4].dueMonth, '2031-01-01');
  assert.throws(() => planIrregularBudgetRepeat({ ...first, dueMonth: '2027-02' }, 'quarterly', 2), /at most 3 months/);
  assert.throws(() => planIrregularBudgetRepeat(first, 'annual', 6), /two to five/);
  assert.throws(() => planIrregularBudgetRepeat({ ...first, startMonth: '9999-06', dueMonth: '9999-07' }, 'half-yearly', 2), /year 9999/);
});
