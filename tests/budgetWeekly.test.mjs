import assert from 'node:assert/strict';
import test from 'node:test';
import {
  budgetDailyAllowance, budgetFlexibleRoom, budgetGroupTotals, flexibleBudgetActivity, flexiblePaceLimit, monthlyBudget, monthlyCapFromWeeklyTarget,
  previewBudgetPurchase, reviewWeeklyBudgetTarget, sameWeeklyBudgetReview, weeklyBudgetPace,
} from '../packages/core/src/domain/budget.ts';
import { breakdownByCategory } from '../packages/core/src/domain/reports.ts';

test('daily allowance includes today through leap month end and rounds down to whole cents', () => {
  assert.deepEqual(budgetDailyAllowance('2024-02', '2024-02-28', 301, 2_899),
    { daysLeft: 2, dailyCents: 150, plannedDailyCents: 99 });
  assert.deepEqual(budgetDailyAllowance('2024-02', '2024-02-29', 301, 2_900),
    { daysLeft: 1, dailyCents: 301, plannedDailyCents: 100 });
  assert.deepEqual(budgetDailyAllowance('2024-02', '2024-02-01', 1, null),
    { daysLeft: 29, dailyCents: 0, plannedDailyCents: null });
  assert.deepEqual(budgetDailyAllowance('2024-02', '2024-02-29', -100, 2_900),
    { daysLeft: 1, dailyCents: 0, plannedDailyCents: 100 });
  for (const date of ['2024-01-31', '2024-02-30', '2024-03-01']) {
    assert.equal(budgetDailyAllowance('2024-02', date, 301, 2_900), null);
  }
  assert.equal(budgetDailyAllowance('2024-02', '2024-02-29', null, 2_900), null);
});

test('daily allowance compares the binding room with the same plan before posted activity', () => {
  const month = '2026-12-01';
  const plan = {
    month, eligible: new Set(['groceries', 'rent', 'insurance']),
    plans: [
      { category_id: 'groceries', month, bucket_type: 'flexible', planned_cents: 35_000, carry_forward_cents: 5_000 },
      { category_id: 'rent', month, bucket_type: 'fixed', planned_cents: 40_000 },
      { category_id: 'insurance', month, bucket_type: 'fixed', planned_cents: 7_000 },
    ],
    targets: [{ category_id: 'insurance', start_month: month, due_month: month, opening_cents: 0, target_cents: 15_000 }],
  };
  const activity = [
    { id: 'rent', amountCents: 20_000 },
    { id: 'insurance', amountCents: 5_000 },
    { id: 'groceries', amountCents: -1_500 },
    { id: 'uncategorized', amountCents: 3_000 },
    { id: 'excluded', amountCents: 45_000 },
  ];
  for (const [capCents, expectedBaseline, expectedRoom, dailyCents, plannedDailyCents] of [
    [80_000, 25_000, 23_500, 2_350, 806],
    [100_000, 35_000, 33_500, 3_350, 1_129],
    [null, 35_000, 33_500, 3_350, 1_129],
  ]) {
    const current = monthlyBudget({ ...plan, capCents, activity });
    const baseline = monthlyBudget({ ...plan, capCents, activity: [] });
    assert.equal(current.room.remainingCents, expectedRoom);
    assert.equal(baseline.room.remainingCents, expectedBaseline);
    assert.deepEqual(budgetDailyAllowance(month, '2026-12-22', current.room.remainingCents, baseline.room.remainingCents),
      { daysLeft: 10, dailyCents, plannedDailyCents });
  }
  const fixedOnly = monthlyBudget({ ...plan, plans: plan.plans.slice(1), capCents: null, activity });
  assert.equal(budgetDailyAllowance(month, '2026-12-22', fixedOnly.room.remainingCents, null), null);
});

test('a hypothetical expense uses the binding cap, credits, exclusions and daily cent rounding', () => {
  const month = '2026-12-01';
  const today = '2026-12-22';
  const eligible = new Set(['groceries', 'rent', 'insurance', 'unplanned']);
  const plans = [
    { category_id: 'groceries', month, bucket_type: 'flexible', planned_cents: 35_000, carry_forward_cents: 5_000 },
    { category_id: 'rent', month, bucket_type: 'fixed', planned_cents: 40_000 },
  ];
  const targets = [{ category_id: 'insurance', start_month: month, due_month: month, opening_cents: 0, target_cents: 15_000 }];
  const activity = [
    { id: 'rent', amountCents: 20_000 }, { id: 'insurance', amountCents: 5_000 }, { id: 'groceries', amountCents: -1_500 },
    { id: 'uncategorized', amountCents: 3_000 }, { id: 'excluded', amountCents: 45_000 },
  ].map(Object.freeze);
  const input = { month, eligible, plans, targets, activity: Object.freeze(activity), capCents: 80_000 };

  const grocery = previewBudgetPurchase(input, today, 'groceries', 7_501);
  assert.equal(grocery.before.category.spentCents, -1_500);
  assert.equal(grocery.after.category.spentCents, 6_001);
  assert.equal(grocery.after.category.remainingCents, 28_999);
  assert.equal(grocery.before.roomCents, 23_500);
  assert.equal(grocery.after.roomCents, 15_999);
  assert.deepEqual(grocery.after.daily, { daysLeft: 10, dailyCents: 1_599, plannedDailyCents: null });

  assert.equal(previewBudgetPurchase(input, today, 'rent', 5_000).after.roomCents, 23_500);
  assert.equal(previewBudgetPurchase(input, today, 'insurance', 10_000).after.roomCents, 23_500);
  assert.equal(previewBudgetPurchase(input, today, 'rent', 25_000).after.roomCents, 18_500);
  const overshoot = previewBudgetPurchase(input, today, 'unplanned', 24_000).after;
  assert.equal(overshoot.category.status, 'unplanned');
  assert.equal(overshoot.roomCents, -500);
  assert.equal(overshoot.daily.dailyCents, 0);
  assert.equal(previewBudgetPurchase(input, today, 'excluded', 1_000), null);
  assert.equal(previewBudgetPurchase(input, today, 'uncategorized', 1_000), null);
});

test('a verified category can have net spending without a limit or daily flexible room', () => {
  const month = '2026-12-01';
  const input = { month, capCents: null, eligible: new Set(['supplies']), plans: [], targets: [], activity: [] };
  const comparison = previewBudgetPurchase(input, '2026-12-31', 'supplies', 999);
  assert.equal(comparison.before.category.spentCents, 0);
  assert.equal(comparison.after.category.spentCents, 999);
  assert.equal(comparison.after.roomCents, null);
  assert.equal(comparison.after.daily, null);
  assert.equal(previewBudgetPurchase(input, '2027-01-01', 'supplies', 999), null);
  assert.equal(previewBudgetPurchase(input, '2026-12-32', 'supplies', 999), null);
  for (const amount of [0, -1, 1.25, Infinity]) {
    assert.equal(previewBudgetPurchase(input, '2026-12-31', 'supplies', amount), null);
  }
  const large = { ...input, activity: [{ id: 'supplies', amountCents: Number.MAX_SAFE_INTEGER }] };
  assert.equal(previewBudgetPurchase(large, '2026-12-31', 'supplies', 1), null);
});

test('purchase projections match a posted USD ledger including refunds and split allocations', () => {
  const month = '2026-12-01';
  const today = '2026-12-22';
  const categories = Object.fromEntries(['food', 'rent', 'annual', 'other', 'excluded', 'transfer']
    .map((id) => [id, { id, name: id }]));
  const types = new Map([['transfer', 'transfer']]);
  const eligible = new Set(['food', 'rent', 'annual', 'other']);
  let nextId = 0;
  const entry = (category, amount_cents, extras = {}) => ({
    id: String(++nextId), category: categories[category] ?? null, amount_cents, currency: 'USD', date: today,
    household_id: 'home', account_id: 'cash', ...extras,
  });
  const parent = entry('food', -12_000, { has_splits: true });
  const max = Number.MAX_SAFE_INTEGER;
  const ledger = [
    entry('food', -max), entry('food', max), entry('food', 9_500), parent,
    entry('food', -8_000, { parent_id: parent.id }), entry('other', -4_000, { parent_id: parent.id }),
    entry('rent', -20_000), entry('annual', -5_000), entry(null, -3_000), entry('excluded', -45_000),
    entry('transfer', -1_000), entry('food', -9_000, { is_pending: true }), entry('food', -8_000, { is_hidden: true }),
  ];
  const activity = breakdownByCategory(ledger, types).rows;
  assert.equal(activity.find(({ id }) => id === 'food').amountCents, -1_500);

  const input = {
    month, activity, eligible,
    plans: [
      { category_id: 'food', month, bucket_type: 'flexible', planned_cents: 35_000 },
      { category_id: 'rent', month, bucket_type: 'fixed', planned_cents: 40_000 },
    ],
    targets: [{ category_id: 'annual', start_month: month, due_month: month, opening_cents: 0, target_cents: 15_000 }],
  };
  for (const capCents of [null, 80_000, 100_000]) {
    for (const category of eligible) {
      const amount = 7_501;
      const before = monthlyBudget({ ...input, capCents });
      const after = monthlyBudget({ ...input, capCents,
        activity: breakdownByCategory([...ledger, entry(category, -amount)], types).rows });
      const preview = previewBudgetPurchase({ ...input, capCents }, today, category, amount);
      assert.deepEqual(preview.before.category, before.rows.get(category).progress);
      assert.deepEqual(preview.after.category, after.rows.get(category).progress);
      assert.equal(preview.before.roomCents, before.room.remainingCents);
      assert.equal(preview.after.roomCents, after.room.remainingCents);
      assert.equal(preview.after.daily?.dailyCents, Math.floor(Math.max(0, after.room.remainingCents) / 10));
    }
  }
});

test('weekly boundaries are Monday through Sunday, clipped at month boundaries including leap day', () => {
  const weeks = weeklyBudgetPace('2024-02', '2024-02-29', 101, []);
  assert.deepEqual(weeks.map(({ start, end, days }) => [start, end, days]), [
    ['2024-02-01', '2024-02-04', 4], ['2024-02-05', '2024-02-11', 7],
    ['2024-02-12', '2024-02-18', 7], ['2024-02-19', '2024-02-25', 7], ['2024-02-26', '2024-02-29', 4],
  ]);
  assert.equal(weeks.reduce((sum, week) => sum + week.targetCents, 0), 101);
  assert.equal(weeklyBudgetPace('2024-02', '2024-02-30', 101, []), null);
});

test('pace uses only posted flexible and uncategorized candidates through the reporting date, including credits', () => {
  const purchase = (id, date, amount_cents) => ({ id, date, amount_cents });
  const rows = new Map([['groceries', { bucket: 'flexible' }], ['rent', { bucket: 'fixed' }], ['annual', { bucket: 'irregular' }]]);
  const entries = flexibleBudgetActivity([
    { id: 'groceries', transactions: [purchase('dinner', '2026-12-21', -700), purchase('credit', '2026-12-22', 1_200), purchase('future', '2026-12-23', -56_000)] },
    { id: 'uncategorized', transactions: [purchase('unassigned', '2026-12-22', -300)] },
    { id: 'rent', transactions: [purchase('rent', '2026-12-22', -1_200_00)] },
    { id: 'annual', transactions: [purchase('annual', '2026-12-22', -1_000)] },
    { id: 'excluded', transactions: [purchase('excluded', '2026-12-22', -2_000)] },
  ], rows);
  const weeks = weeklyBudgetPace('2026-12', '2026-12-22', 31_000, entries);
  const week = weeks.find(({ start }) => start === '2026-12-21');
  assert.equal(week.elapsed, 2);
  assert.equal(week.targetCents, 7_000);
  assert.equal(week.throughCents, 2_000);
  assert.equal(week.spentCents, -200);
  assert.equal(week.remainingCents, 7_200);
  assert.deepEqual(week.transactions.map(({ id }) => id), ['credit', 'unassigned', 'dinner']);
});

test('monthly conversion prorates the seven-day amount and counts plan commitments once, regardless of private spending', () => {
  const plans = [
    { bucket: 'fixed', plannedCents: 10_000, spentCents: 80_000 },
    { bucket: 'irregular', plannedCents: 1_000, irregularCommitmentCents: 9_000, spentCents: 5_000 },
    { bucket: 'flexible', plannedCents: 21_000, spentCents: 0 },
  ];
  const result = monthlyCapFromWeeklyTarget('2026-12', 10_001, plans);
  assert.deepEqual(result, { monthDays: 31, flexibleCents: 44_290, fixedCents: 10_000, irregularCents: 9_000, capCents: 63_290 });
  assert.deepEqual(monthlyCapFromWeeklyTarget('2026-12', 10_001, plans.map((row) => ({ ...row, spentCents: -600 }))), result);
  assert.equal(monthlyCapFromWeeklyTarget('2026-12', Number.MAX_SAFE_INTEGER, plans), null);
  assert.equal(monthlyCapFromWeeklyTarget('2026-12', 0, [{ bucket: 'fixed', plannedCents: -1 }]), null);
});

test('flexible pace uses the binding plan after reserves and leaves a fixed-only budget unplanned', () => {
  const rows = [
    { bucket: 'fixed', plannedCents: 10_000, spentCents: 4_000 },
    { bucket: 'irregular', plannedCents: null, irregularCommitmentCents: 10_000, spentCents: 2_000 },
    { bucket: 'flexible', plannedCents: 14_000, spentCents: 6_000 },
  ];
  assert.equal(flexiblePaceLimit(budgetFlexibleRoom(40_000, rows, 1_000)), 14_000);
  assert.equal(flexiblePaceLimit(budgetFlexibleRoom(25_000, rows, 1_000)), 5_000);
  assert.equal(flexiblePaceLimit(budgetFlexibleRoom(10_000, rows, 1_000)), 0);
  assert.equal(flexiblePaceLimit(budgetFlexibleRoom(null, rows.slice(0, 2))), null);
});

test('the reviewed allowance follows the selected week and explains a binding flexible limit', () => {
  const basis = {
    month: '2026-12', today: '2026-12-23', capCents: 6_200, capRevision: 'v1', postedCents: 2_024,
    uncategorizedCents: 0, rows: [{ bucket: 'flexible', plannedCents: 4_025, spentCents: 2_024 }],
    flexibleActivity: [{ date: '2026-12-14', amount_cents: -2_024 }],
  };
  const current = reviewWeeklyBudgetTarget(basis, '2026-12-21', 1_400);
  assert.equal(current.proposal.capCents, 6_200);
  assert.equal(current.limiter, 'categories');
  assert.equal(current.flexiblePlannedCents, 4_025);
  assert.deepEqual(current.week, { start: '2026-12-21', end: '2026-12-27', days: 7, spentCents: 0, allowanceCents: 909 });
  const past = reviewWeeklyBudgetTarget(basis, '2026-12-14', 1_400);
  assert.deepEqual(past.week, { start: '2026-12-14', end: '2026-12-20', days: 7, spentCents: 2_024, allowanceCents: 909 });
  const future = reviewWeeklyBudgetTarget(basis, '2026-12-28', 1_400);
  assert.deepEqual(future.week, { start: '2026-12-28', end: '2026-12-31', days: 4, spentCents: 0, allowanceCents: 519 });
  assert.equal(reviewWeeklyBudgetTarget(basis, '2027-01-01', 1_400), null);
  assert.equal(sameWeeklyBudgetReview(current, reviewWeeklyBudgetTarget({ ...basis, capRevision: 'v2' }, '2026-12-21', 1_400)), false);
  assert.equal(sameWeeklyBudgetReview(current, reviewWeeklyBudgetTarget({ ...basis, postedCents: 2_025 }, '2026-12-21', 1_400)), false);
  assert.equal(sameWeeklyBudgetReview(current, past), false);
});

test('group summaries retain exact offsetting cents and flag only unrepresentable amounts', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const rows = [
    { plannedCents: 800, spentCents: max },
    { plannedCents: null, spentCents: 4 },
    { plannedCents: 200, spentCents: -max },
  ];
  assert.deepEqual(budgetGroupTotals(rows), { hasPlans: true, plannedCents: 1_000, spentCents: 4 });
  assert.deepEqual(budgetGroupTotals(rows.slice(0, 2)), { hasPlans: true, plannedCents: 800, spentCents: null });
  assert.deepEqual(budgetGroupTotals([{ plannedCents: max, spentCents: 5 }, { plannedCents: 1, spentCents: -3 }]),
    { hasPlans: true, plannedCents: null, spentCents: 2 });
  assert.deepEqual(budgetGroupTotals([{ plannedCents: null, spentCents: 5 }]),
    { hasPlans: false, plannedCents: null, spentCents: 5 });
});
