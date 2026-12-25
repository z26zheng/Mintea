import assert from 'node:assert/strict';
import test from 'node:test';

import {
  budgetFlexibleRoom, budgetFlexProgress, budgetMonthRange, describeIrregularBudget, irregularBudgetMonth, irregularBudgetTimeline, planIrregularBudgetRefill, reviewIrregularBudgetFunding,
  shiftBudgetMonth,
} from '../packages/core/src/domain/budget.ts';

const target = {
  startMonth: '2026-11-01',
  dueMonth: '2027-02-01',
  targetCents: 1001,
  openingCents: 100,
};

test('allocates fractional cents to early months exactly across year boundaries', () => {
  assert.deepEqual(describeIrregularBudget(target), { months: 4, baseCents: 225, extraCentMonths: 1 });
  const months = Array.from({ length: 4 }, (_, index) => irregularBudgetMonth(
    target, shiftBudgetMonth(target.startMonth, index),
  ));
  assert.deepEqual(months.map(({ setAsideCents }) => setAsideCents), [226, 225, 225, 225]);
  assert.deepEqual(months.map(({ plannedToDateCents }) => plannedToDateCents), [326, 551, 776, 1001]);
  assert.deepEqual(months.map(({ commitmentCents }) => commitmentCents), [226, 225, 225, 1001]);
  assert.equal(months.at(-1).remainingToScheduleCents, 0);
  assert.equal(irregularBudgetMonth(target, '2026-10-01'), null);
  assert.equal(irregularBudgetMonth(target, '2027-03-01'), null);
});

test('fully funded and one-month targets keep reserves separate from the bill amount', () => {
  assert.deepEqual(irregularBudgetMonth({ ...target, openingCents: 1001 }, target.startMonth), {
    setAsideCents: 0, plannedToDateCents: 1001, remainingToScheduleCents: 0, due: false, commitmentCents: 0,
  });
  assert.deepEqual(irregularBudgetMonth({ ...target, startMonth: target.dueMonth }, target.dueMonth), {
    setAsideCents: 901, plannedToDateCents: 1001, remainingToScheduleCents: 0, due: true, commitmentCents: 1001,
  });
  assert.throws(() => describeIrregularBudget({ ...target, openingCents: 1002 }), /schedule/);
  assert.throws(() => describeIrregularBudget({ ...target, dueMonth: '2026-10' }), /schedule/);
  assert.throws(() => describeIrregularBudget({ ...target, dueMonth: '2031-11' }), /schedule/);
  assert.throws(() => describeIrregularBudget({ ...target, startMonth: '2026-11-04' }), /first day/);
  assert.throws(() => describeIrregularBudget({ ...target, targetCents: 0.25 }), /schedule/);
});

test('flexible limits pool unplanned and uncategorized actuals while cap actuals stay unchanged', () => {
  const rows = [
    { bucket: 'fixed', plannedCents: 40000, spentCents: 10000 },
    { bucket: 'irregular', plannedCents: 8000, irregularCommitmentCents: 15000, spentCents: 4000 },
    { bucket: 'flexible', plannedCents: 40000, spentCents: 8000 },
    { bucket: 'flexible', plannedCents: null, spentCents: 6000 },
  ];
  assert.deepEqual(budgetFlexibleRoom(100000, rows, 2000), {
    flexiblePlannedCents: 40000,
    flexibleSpentCents: 16000,
    fixedReserveCents: 30000,
    irregularReserveCents: 11000,
    fixedReserveCreditCents: 0,
    irregularReserveCreditCents: 0,
    planRemainingCents: 24000,
    capRemainingCents: 29000,
    remainingCents: 24000,
  });
  const entries = rows.map((row, index) => ({ id: String(index), amountCents: row.spentCents }));
  const cap = budgetFlexProgress(100000, [...entries, { id: 'uncategorized', amountCents: 2000 }], new Set(entries.map(({ id }) => id)));
  assert.equal(cap.remainingCents, 70000);
  assert.equal(budgetFlexibleRoom(90000, rows, 2000).remainingCents, 19000);
  assert.equal(budgetFlexibleRoom(null, rows, 2000).remainingCents, 24000);
});

test('a due bill, existing monthly limit and posted amount reserve money once', () => {
  const due = irregularBudgetMonth(target, target.dueMonth);
  const room = budgetFlexibleRoom(2000, [
    { bucket: 'irregular', plannedCents: 1100, irregularCommitmentCents: due.commitmentCents, spentCents: 350 },
  ]);
  assert.equal(room.irregularReserveCents, 750);
  assert.equal(room.remainingCents, 900);
  const alreadyPaid = budgetFlexibleRoom(2000, [
    { bucket: 'irregular', plannedCents: 600, irregularCommitmentCents: due.commitmentCents, spentCents: 1100 },
  ]);
  assert.equal(alreadyPaid.irregularReserveCents, 0);
  assert.equal(alreadyPaid.remainingCents, 900);
});

test('credits, zero limits, overspending and unconfigured plans stay distinct', () => {
  const rows = [
    { bucket: 'fixed', plannedCents: 1000, spentCents: -200 },
    { bucket: 'irregular', plannedCents: null, irregularCommitmentCents: 0, spentCents: -50 },
    { bucket: 'flexible', plannedCents: 0, spentCents: -100 },
    { bucket: 'flexible', plannedCents: null, spentCents: 400 },
  ];
  const result = budgetFlexibleRoom(1000, rows, 50);
  assert.equal(result.fixedReserveCents, 1200);
  assert.equal(result.fixedReserveCreditCents, 200);
  assert.equal(result.irregularReserveCreditCents, 0);
  assert.equal(result.irregularReserveCents, 0);
  assert.equal(result.flexibleSpentCents, 350);
  assert.equal(result.remainingCents, -350);
  assert.equal(budgetFlexibleRoom(null, [{ bucket: 'flexible', plannedCents: null, spentCents: 0 }]).remainingCents, null);
  assert.equal(budgetFlexibleRoom(0, []).remainingCents, 0);
});

test('fixed and irregular credits remain in the right category without changing flexible room twice', () => {
  for (const bucket of ['fixed', 'irregular']) {
    const target = bucket === 'fixed' ? { plannedCents: 10_000 }
      : { plannedCents: 8_000, irregularCommitmentCents: 10_000 };
    for (const [spentCents, reserve, credit, room] of [
      [-2_000, 12_000, 2_000, 40_000],
      [0, 10_000, 0, 40_000],
      [5_000, 5_000, 0, 40_000],
      [10_000, 0, 0, 40_000],
      [12_000, 0, 0, 38_000],
    ]) {
      const result = budgetFlexibleRoom(50_000, [{ bucket, ...target, spentCents }]);
      assert.equal(result[bucket + 'ReserveCents'], reserve);
      assert.equal(result[bucket + 'ReserveCreditCents'], credit);
      assert.equal(result.capRemainingCents, room);
      assert.equal(result.remainingCents, room);
    }
  }
  const mixed = budgetFlexibleRoom(50_000, [
    { bucket: 'fixed', plannedCents: 10_000, spentCents: -2_000 },
    { bucket: 'fixed', plannedCents: 5_000, spentCents: 4_000 },
    { bucket: 'irregular', plannedCents: null, irregularCommitmentCents: 7_000, spentCents: -1_500 },
    { bucket: 'fixed', plannedCents: 0, spentCents: -300 },
    { bucket: 'flexible', plannedCents: 35_000, spentCents: -800 },
  ]);
  assert.equal(mixed.fixedReserveCents - mixed.fixedReserveCreditCents, 11_000);
  assert.equal(mixed.irregularReserveCents - mixed.irregularReserveCreditCents, 7_000);
  assert.equal(mixed.fixedReserveCreditCents, 2_000);
  assert.equal(mixed.irregularReserveCreditCents, 1_500);
  assert.equal(mixed.remainingCents, 29_100);
});

test('large cents remain exact and unsupported totals fail closed', () => {
  const large = Number.MAX_SAFE_INTEGER;
  const schedule = describeIrregularBudget({ ...target, targetCents: large, openingCents: 0 });
  assert.equal(schedule.baseCents * schedule.months + schedule.extraCentMonths, large);
  assert.equal(irregularBudgetMonth({ ...target, targetCents: large, openingCents: 0 }, target.dueMonth).plannedToDateCents, large);
  assert.equal(budgetFlexibleRoom(large, [
    { bucket: 'flexible', plannedCents: large, spentCents: 0 },
    { bucket: 'flexible', plannedCents: large, spentCents: 0 },
  ]), null);
});


test('a final supported calendar month keeps its own end-of-month date', () => {
  assert.deepEqual(budgetMonthRange('9999-12'), { start: '9999-12-01', end: '9999-12-31' });
});

test('funding review treats the declared balance as the total and does not add last month or this month twice', () => {
  const today = '2026-12-15';
  const dueDate = '2027-02-08';
  const behind = reviewIrregularBudgetFunding(target, { today, setAsideCents: 500, dueDate });
  assert.deepEqual(behind, {
    deadline: dueDate, remainingCents: 501,
    plan: { startMonth: '2026-12-01', months: 3, baseCents: 167, extraCentMonths: 0, shortfallCents: 51 },
  });
  const fundedThroughThisMonth = reviewIrregularBudgetFunding(target, { today, setAsideCents: 551 });
  assert.equal(fundedThroughThisMonth.deadline, '2027-02-28');
  assert.equal(fundedThroughThisMonth.remainingCents, 450);
  assert.equal(fundedThroughThisMonth.plan.shortfallCents, 0);
  assert.equal(irregularBudgetMonth(target, target.dueMonth).commitmentCents, target.targetCents);
});

test('funding review handles a future start, a due day, an elapsed date, and overfunding', () => {
  const future = reviewIrregularBudgetFunding(target, { today: '2026-10-31', setAsideCents: 0 });
  assert.deepEqual(future.plan, { startMonth: target.startMonth, months: 4, baseCents: 250, extraCentMonths: 1, shortfallCents: 100 });
  const dueDate = '2027-02-03';
  assert.deepEqual(reviewIrregularBudgetFunding(target, { today: dueDate, setAsideCents: 900, dueDate }), {
    deadline: dueDate, remainingCents: 101, plan: { startMonth: target.dueMonth, months: 1, baseCents: 101, extraCentMonths: 0, shortfallCents: 101 },
  });
  assert.deepEqual(reviewIrregularBudgetFunding(target, { today: '2027-02-04', setAsideCents: 900, dueDate }), {
    deadline: dueDate, remainingCents: 101, plan: null,
  });
  const covered = reviewIrregularBudgetFunding(target, { today: '2027-01-01', setAsideCents: 1100 });
  assert.equal(covered.remainingCents, 0);
  assert.equal(covered.plan.shortfallCents, 0);
  assert.equal(covered.plan.baseCents, 0);
});

test('funding reviews keep large and fractional installments exact and reject invalid date or amount input', () => {
  const large = Number.MAX_SAFE_INTEGER;
  const review = reviewIrregularBudgetFunding({ ...target, targetCents: large }, { today: '2027-01-15', setAsideCents: 2 });
  assert.equal(review.plan.baseCents * review.plan.months + review.plan.extraCentMonths, large - 2);
  const input = { today: '2027-02-03', setAsideCents: 0 };
  for (const invalid of [
    { dueDate: '2027-02-29' }, { dueDate: '2027-01-31' }, { today: '2027-02-30' }, { setAsideCents: -1 }, { setAsideCents: 0.01 },
  ]) assert.equal(reviewIrregularBudgetFunding(target, { ...input, ...invalid }), null);
});

test('a stored day drives funding deadlines while absolute checks leave every monthly reservation intact', () => {
  const saved = { ...target, dueDate: '2027-02-08' };
  const today = '2027-02-09';
  const entries = [683, 500];
  const latest = reviewIrregularBudgetFunding(saved, { today, setAsideCents: entries.at(-1) });
  assert.deepEqual(latest, { deadline: '2027-02-08', remainingCents: 501, plan: null });
  assert.equal(reviewIrregularBudgetFunding(target, { today, setAsideCents: 500 }).deadline, '2027-02-28');
  for (const month of ['2026-11', '2026-12', '2027-01', '2027-02']) {
    assert.deepEqual(irregularBudgetMonth(saved, month), irregularBudgetMonth(target, month));
  }
});

test('the upcoming timeline uses recorded cycles and separates prep reserves from full expenses', () => {
  const timeline = irregularBudgetTimeline([
    { target: 'first-cycle', schedule: { ...target, dueDate: '2027-02-08' } },
    { target: 'second-cycle', schedule: { ...target, startMonth: '2027-05-01', dueMonth: '2027-05-01', openingCents: 0 } },
    { target: 'january-bill', schedule: { startMonth: '2027-01-01', dueMonth: '2027-01-01', targetCents: 800, openingCents: 0 } },
    { target: 'already-funded', schedule: { startMonth: '2026-12-01', dueMonth: '2027-03-01', targetCents: 300, openingCents: 300 } },
    { target: 'elapsed', schedule: { ...target, dueMonth: '2026-12-01', dueDate: '2026-12-14' } },
  ], '2026-12-15');
  assert.deepEqual(timeline.map(({ month, expenseCents, reserveCents }) => [month, expenseCents, reserveCents]), [
    ['2026-12-01', null, 225], ['2027-01-01', 800, 225], ['2027-02-01', 1001, 0], ['2027-03-01', 300, 0], ['2027-05-01', 1001, 0],
  ]);
  assert.deepEqual(timeline[1].entries.map(({ target, dueOn, setAsideCents, exactDay }) => [target, dueOn, setAsideCents, exactDay]), [
    ['january-bill', '2027-01-31', 800, false], ['first-cycle', '2027-02-08', 225, true],
  ]);
  assert.deepEqual(timeline[2].entries[0], { target: 'first-cycle', dueOn: '2027-02-08', exactDay: true, setAsideCents: 225, expenseCents: 1001 });
  assert.equal(timeline[3].entries[0].setAsideCents, 0);
});

test('today is included, month-only dates use the calendar end, and totals never round unsafe cents', () => {
  const schedule = { ...target, startMonth: '2028-02-01', dueMonth: '2028-02-01', targetCents: Number.MAX_SAFE_INTEGER, openingCents: 0 };
  const february = irregularBudgetTimeline([{ target: 'a', schedule }, { target: 'b', schedule }], '2028-02-29');
  assert.equal(february[0].entries[0].dueOn, '2028-02-29');
  assert.equal(february[0].hasExpenses, true);
  assert.equal(february[0].expenseCents, null);
  assert.equal(february[0].reserveCents, 0);
  assert.deepEqual(irregularBudgetTimeline([{ target: 'a', schedule }], '2028-03-01'), []);
  assert.throws(() => irregularBudgetTimeline([{ target: 'a', schedule: { ...schedule, dueDate: '2028-02-30' } }], '2028-02-15'), /due date/);
  assert.throws(() => irregularBudgetTimeline([], '2027-02-29'), /reporting date/);
});

test('refill applies separate cash once and distributes exact cents through the current cycle', () => {
  const schedule = Object.freeze({ ...target, dueDate: '2027-02-08' });
  const input = { today: '2026-12-15', heldCents: 350, availableNowCents: 200, monthlyLimitCents: null };
  const plan = planIrregularBudgetRefill(schedule, input);
  assert.deepEqual(plan, {
    deadline: '2027-02-08', gapCents: 651, todayCents: 200, unusedNowCents: 0, shortfallCents: 0,
    installments: [{ date: '2027-01-31', cents: 226 }, { date: '2027-02-08', cents: 225 }],
  });
  const afterWithdrawal = planIrregularBudgetRefill(schedule, { ...input, heldCents: 250, monthlyLimitCents: 200 });
  assert.equal(afterWithdrawal.gapCents, 751);
  assert.equal(afterWithdrawal.todayCents, 200);
  assert.deepEqual(afterWithdrawal.installments.map(({ cents }) => cents), [200, 200]);
  assert.equal(afterWithdrawal.shortfallCents, 151);
  assert.deepEqual(irregularBudgetMonth(schedule, '2027-01-01'), irregularBudgetMonth(target, '2027-01-01'));
});

test('a refill today uses at most the target gap, with zero later contributions once the due month starts', () => {
  const schedule = { ...target, dueDate: '2027-02-08' };
  const input = { today: '2027-02-08', heldCents: 900, availableNowCents: 70, monthlyLimitCents: null };
  assert.deepEqual(planIrregularBudgetRefill(schedule, input), {
    deadline: '2027-02-08', gapCents: 101, todayCents: 70, unusedNowCents: 0, shortfallCents: 31, installments: [],
  });
  assert.deepEqual(planIrregularBudgetRefill(schedule, { ...input, today: '2027-02-01', availableNowCents: 700 }), {
    deadline: '2027-02-08', gapCents: 101, todayCents: 101, unusedNowCents: 599, shortfallCents: 0, installments: [],
  });
  assert.deepEqual(planIrregularBudgetRefill(schedule, { ...input, heldCents: 1500 }), {
    deadline: '2027-02-08', gapCents: 0, todayCents: 0, unusedNowCents: 70, shortfallCents: 0, installments: [],
  });
  assert.equal(planIrregularBudgetRefill(schedule, { ...input, today: '2027-02-09' }), null);
});

test('refill honors future start months, zero and large limits, month-end defaults, and invalid dates', () => {
  const future = { ...target, startMonth: '2027-01-01', targetCents: Number.MAX_SAFE_INTEGER, openingCents: 0 };
  const input = { today: '2026-11-05', heldCents: 0, availableNowCents: 1, monthlyLimitCents: Number.MAX_SAFE_INTEGER };
  const plan = planIrregularBudgetRefill(future, input);
  assert.deepEqual(plan.installments, [{ date: '2027-01-31', cents: 4503599627370495 }, { date: '2027-02-28', cents: 4503599627370495 }]);
  assert.equal(plan.shortfallCents, 0);
  assert.deepEqual(planIrregularBudgetRefill(future, { ...input, monthlyLimitCents: 0 }).installments, []);
  assert.equal(planIrregularBudgetRefill(future, { ...input, monthlyLimitCents: 0 }).shortfallCents, Number.MAX_SAFE_INTEGER - 1);
  const final = { ...target, startMonth: '9999-12-01', dueMonth: '9999-12-01' };
  assert.deepEqual(planIrregularBudgetRefill(final, { ...input, today: '9999-12-31' }).installments, []);
  assert.equal(planIrregularBudgetRefill(future, { ...input, today: '2026-11-31' }), null);
  assert.equal(planIrregularBudgetRefill({ ...future, dueDate: '2027-02-29' }, input), null);
  assert.equal(planIrregularBudgetRefill({ ...future, startMonth: '2027-03-01' }, input), null);
  assert.equal(planIrregularBudgetRefill(future, { ...input, monthlyLimitCents: Number.MAX_SAFE_INTEGER + 1 }), null);
});
