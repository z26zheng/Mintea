import assert from 'node:assert/strict';
import test from 'node:test';

import { monthlyTrend } from '../packages/core/src/domain/reports.ts';

import {
  anchorScenarioCostMonth,
  compareCashFlowScenarios,
  compareDebtPayoffs,
  completedPlanningMonths,
  estimateDebtPayoff,
  estimateMinimumDebtPayoff,
  estimateSavingsGoal,
  inferPlanningBaseline,
  planningMonth,
  planningMonthEnd,
  projectCashFlow,
  readCashFlowScenarios,
  reviewPurchasePlan,
} from '../packages/core/src/domain/planning.ts';

test('a purchase plan distributes every cent without overstating what is left', () => {
  for (const months of [1, 3, 6, 12]) {
    for (const price of [1, 2, 100_001, 10_000_000_000]) {
      const estimate = reviewPurchasePlan({ incomeCents: 420_000, spendingCents: 365_000 }, price, months);
      assert.equal(estimate.baselineCents, 55_000);
      assert.equal(estimate.firstMonthCents, Math.ceil(price / months));
      assert.equal(estimate.leftCents, 55_000 - estimate.firstMonthCents);
      assert.equal(estimate.firstMonthCents * months - estimate.lighterMonths, price);
      assert.equal(estimate.earliestMonths, Math.ceil(price / 55_000));
    }
  }
});

test('a balanced or overdrawn month offers no purchase timeline, and exact matches keep zero', () => {
  assert.deepEqual(reviewPurchasePlan({ incomeCents: 100, spendingCents: 100 }, 13, 3),
    { baselineCents: 0, firstMonthCents: 5, lighterMonths: 2, leftCents: -5, earliestMonths: null });
  assert.deepEqual(reviewPurchasePlan({ incomeCents: 0, spendingCents: 300 }, 12, 12),
    { baselineCents: -300, firstMonthCents: 1, lighterMonths: 0, leftCents: -301, earliestMonths: null });
  assert.deepEqual(reviewPurchasePlan({ incomeCents: 50_000, spendingCents: 49_900 }, 600, 6),
    { baselineCents: 100, firstMonthCents: 100, lighterMonths: 0, leftCents: 0, earliestMonths: 6 });
});

test('purchase estimates require supported plan amounts and whole months in the next year', () => {
  const baseline = { incomeCents: 800_000, spendingCents: 700_000 };
  for (const bad of [NaN, Infinity, -1, 1.5, 10_000_000_001]) {
    assert.equal(reviewPurchasePlan({ ...baseline, incomeCents: bad }, 1, 3), null);
    assert.equal(reviewPurchasePlan({ ...baseline, spendingCents: bad }, 1, 3), null);
    assert.equal(reviewPurchasePlan(baseline, bad, 3), null);
  }
  assert.equal(reviewPurchasePlan(baseline, 0, 3), null);
  for (const months of [NaN, -1, 0, 1.2, 13]) assert.equal(reviewPurchasePlan(baseline, 100, months), null);
});

const goal = {
  id: 'goal-1',
  name: 'Emergency fund',
  targetCents: 100_001,
  savedCents: 10_000,
  monthlyCents: 30_000,
  targetDate: '2028-02-28',
};

const scenario = {
  incomeCents: 350_000,
  spendingCents: 250_000,
  incomeChangeCents: -50_000,
  spendingChangeCents: 25_000,
  oneTimeCostCents: 40_000,
  oneTimeMonth: 2,
  months: 3,
};

test('planning months preserve calendar boundaries and exclude the in-progress month', () => {
  assert.deepEqual(completedPlanningMonths('2028-02-29'), ['2027-11', '2027-12', '2028-01']);
  assert.equal(planningMonth('2027-12-31', 2), '2028-02-01');
  assert.equal(planningMonthEnd('2028-02-01'), '2028-02-29');
  assert.equal(planningMonthEnd('2029-02-01'), '2029-02-28');
});

test('goal completion rounds up and uses month end after the current month', () => {
  const result = estimateSavingsGoal(goal, '2027-12-29');
  assert.equal(result.remainingCents, 90_001);
  assert.equal(result.months, 4);
  assert.equal(result.completionDate, '2028-04-30');
  // February ends on the 29th this year. The February contribution comes too late.
  assert.equal(result.targetMonthlyCents, 90_001);
});

test('target contribution rounds up to a cent and includes the target month end', () => {
  const result = estimateSavingsGoal({ ...goal, targetDate: '2028-02-29' }, '2027-12-29');
  assert.equal(result.targetMonthlyCents, 45_001);
});

test('a reached goal has a capped progress meter and no additional amount due', () => {
  const result = estimateSavingsGoal({ ...goal, savedCents: 110_000 }, '2027-12-29');
  assert.equal(result.remainingCents, 0);
  assert.equal(result.progress, 1);
  assert.equal(result.months, 0);
  assert.equal(result.completionDate, '2027-12-29');
  assert.equal(result.targetMonthlyCents, null);
});

test('inactive contributions and expired deadlines preserve uncertainty', () => {
  const result = estimateSavingsGoal({ ...goal, targetDate: '2027-12-01', monthlyCents: 0 }, '2027-12-29');
  assert.equal(result.months, null);
  assert.equal(result.completionDate, null);
  assert.equal(result.targetMonthlyCents, null);
});

test('a zero APR debt amortizes without interest and caps its final payment', () => {
  const estimate = estimateDebtPayoff(10_001, 0, 4_000);
  assert.equal(estimate.status, 'paid');
  assert.equal(estimate.interestCents, 0);
  assert.deepEqual(estimate.payments.map((row) => row.paymentCents), [4_000, 4_000, 2_001]);
  assert.equal(estimate.payments.at(-1).balanceCents, 0);
});

test('extra payments shorten the schedule and reduce interest', () => {
  const baseline = estimateDebtPayoff(100_000, 1200, 10_000);
  const extra = estimateDebtPayoff(100_000, 1200, 15_000);
  assert.equal(baseline.status, 'paid');
  assert.equal(extra.status, 'paid');
  assert.deepEqual(baseline.payments[0], {
    month: 1,
    paymentCents: 10_000,
    interestCents: 1_000,
    principalCents: 9_000,
    balanceCents: 91_000,
  });
  assert.equal(extra.payments.length < baseline.payments.length, true);
  assert.equal(extra.interestCents < baseline.interestCents, true);
  assert.equal(extra.payments.reduce((sum, row) => sum + row.principalCents, 0), 100_000);
});

test('debt estimate handles insufficient payments, long timelines and invalid numbers', () => {
  const stalled = estimateDebtPayoff(100_000, 1200, 1000);
  assert.equal(stalled.status, 'under-interest');
  assert.equal(stalled.firstInterestCents, 1000);
  assert.equal(stalled.payments.length, 0);
  assert.equal(estimateDebtPayoff(10_000, 0, 1).status, 'beyond-horizon');
  assert.equal(estimateDebtPayoff(0, 0, 0).status, 'paid');
  assert.equal(estimateDebtPayoff(10_000, -100, 100), null);
  assert.equal(estimateDebtPayoff(10_000.5, 500, 100), null);
});

test('baseline requires three observed months and preserves integer cents', () => {
  const months = [
    { incomeCents: 350_001, spendingCents: 225_000, countedTransactions: 2 },
    { incomeCents: 350_001, spendingCents: 200_000, countedTransactions: 3 },
    { incomeCents: 350_000, spendingCents: 177_000, countedTransactions: 2 },
  ];
  assert.deepEqual(inferPlanningBaseline(months), { incomeCents: 350_001, spendingCents: 200_667 });
  assert.equal(inferPlanningBaseline(months.slice(0, 2)), null);
  assert.equal(inferPlanningBaseline([months[0], months[1], { ...months[2], countedTransactions: 0 }]), null);
});

test('scenario starts next month, applies signed shifts and charges a one-time cost once', () => {
  const result = projectCashFlow('2026-12-21', scenario);
  assert.deepEqual(result.points, [
    { date: '2027-01-01', netCents: 25_000 },
    { date: '2027-02-01', netCents: -15_000 },
    { date: '2027-03-01', netCents: 25_000 },
  ]);
  assert.equal(result.baselineTotalCents, 300_000);
  assert.equal(result.scenarioTotalCents, 35_000);
  assert.equal(result.changeCents, -265_000);
  assert.equal(result.deficitMonths, 1);
});

test('an impossible scenario does not return an apparently valid forecast', () => {
  assert.equal(projectCashFlow('2026-12-21', { ...scenario, oneTimeMonth: 4 }), null);
  assert.equal(projectCashFlow('2026-12-21', { ...scenario, incomeChangeCents: -400_000 }), null);
  assert.equal(projectCashFlow('2026-12-21', { ...scenario, months: NaN }), null);
  assert.equal(projectCashFlow('2026-12-21', { ...scenario, spendingCents: 0.1 }), null);
});

test('saved scenarios compare absolute assumptions on the same months and itemize one-time costs', () => {
  const primary = { ...scenario, oneTimeDate: '2027-02-01' };
  const alternative = { ...scenario, incomeCents: 400_000, spendingCents: 210_000, months: 6, oneTimeDate: '2027-05-01' };
  const baseline = { incomeCents: 320_000, spendingCents: 230_000 };
  const result = compareCashFlowScenarios('2026-12-21', baseline, primary, alternative);
  assert.deepEqual(result.points.map(({ date }) => date), ['2027-01-01', '2027-02-01', '2027-03-01']);
  assert.deepEqual(result.points[1], {
    date: '2027-02-01',
    baseline: { incomeCents: 320_000, spendingCents: 230_000, oneTimeCostCents: 0, netCents: 90_000 },
    primary: { incomeCents: 300_000, spendingCents: 275_000, oneTimeCostCents: 40_000, netCents: -15_000 },
    alternative: { incomeCents: 350_000, spendingCents: 235_000, oneTimeCostCents: 0, netCents: 115_000 },
  });
  assert.equal(result.baselineTotalCents, 270_000);
  assert.equal(result.primaryDifferenceCents, -235_000);
  assert.equal(result.alternativeDifferenceCents, 75_000);
  assert.equal(result.differenceBetweenCents, 310_000);
  assert.equal(result.primaryDeficitMonths, 1);
  assert.equal(result.alternativeDeficitMonths, 0);
  assert.equal(compareCashFlowScenarios('2026-12-21', baseline, primary, null).alternativeTotalCents, null);
});

test('the saved calendar month does not roll forward as the household date advances', () => {
  const saved = { ...scenario, oneTimeDate: '2027-02-01' };
  assert.deepEqual(projectCashFlow('2027-01-18', saved).points.map(({ netCents }) => netCents), [-15_000, 25_000, 25_000]);
  assert.deepEqual(projectCashFlow('2027-02-01', saved).points.map(({ netCents }) => netCents), [25_000, 25_000, 25_000]);
  assert.equal(projectCashFlow('2026-12-21', { ...saved, oneTimeDate: '2027-13-01' }), null);
  assert.equal(projectCashFlow('2027-02-29', saved), null);
  assert.equal(projectCashFlow('2026-12-21', { ...saved, incomeChangeCents: '10' }), null);
});

test('a new draft pins a cost date when the cost is entered and preserves chosen months', () => {
  assert.equal(anchorScenarioCostMonth('2026-12-31', null, 0), null);
  const month = anchorScenarioCostMonth('2026-12-31', null, 5_000);
  assert.equal(month, '2027-01');
  assert.equal(anchorScenarioCostMonth('2027-01-01', month, 6_000), '2027-01');
  assert.equal(anchorScenarioCostMonth('2027-01-01', '2027-03', 6_000), '2027-03');
});

test('the stored catalog migrates the legacy scenario losslessly and rejects invalid or duplicate records', () => {
  const legacy = readCashFlowScenarios(undefined, scenario);
  assert.deepEqual(legacy, [{ id: 'legacy-scenario', name: 'Saved scenario', assumptions: scenario }]);
  const current = [...legacy, { id: 'home', name: 'Take time off', assumptions: { ...scenario, oneTimeDate: '2027-02-01' } }];
  assert.deepEqual(readCashFlowScenarios(JSON.parse(JSON.stringify(current)), scenario), current);
  assert.deepEqual(readCashFlowScenarios([], scenario), []);
  assert.deepEqual(readCashFlowScenarios(undefined, undefined), []);
  assert.equal(readCashFlowScenarios([...current, current[0]], scenario), null);
  assert.equal(readCashFlowScenarios([{ ...current[0], assumptions: { ...scenario, incomeCents: '300000' } }], scenario), null);
});


test('the scenario baseline uses reconciled posted activity from complete months', () => {
  const categories = new Map([['pay', 'income'], ['out', 'expense']]);
  const months = completedPlanningMonths('2026-12-23');
  const transactions = months.flatMap((month) => [
    { date: month + '-01', amount_cents: 200_000, category: { id: 'pay' } },
    { date: month + '-02', amount_cents: -50_000, category: { id: 'out' } },
    { date: month + '-03', amount_cents: 5_000, category: { id: 'out' } },
    { date: month + '-04', amount_cents: 50_000, transfer_pair_id: 'internal' },
    { date: month + '-05', amount_cents: -50_000, is_pending: true },
  ]).map((transaction, index) => ({ id: String(index), parent_id: null, ...transaction }));
  const trend = monthlyTrend(transactions, categories, months);
  assert.deepEqual(inferPlanningBaseline(trend), { incomeCents: 200_000, spendingCents: 45_000 });
});

test('the three-month baseline rounds after exact cancellation', () => {
  const sum = [Number.MAX_SAFE_INTEGER, 2, -Number.MAX_SAFE_INTEGER].map((incomeCents) => ({
    incomeCents, spendingCents: 100, countedTransactions: 1,
  }));
  assert.deepEqual(inferPlanningBaseline(sum), { incomeCents: 1, spendingCents: 100 });
});


const portfolio = [
  { id: 'card', balanceCents: 100_000, aprBasisPoints: 1_200, minimumCents: 3_000 },
  { id: 'loan', balanceCents: 40_000, aprBasisPoints: 600, minimumCents: 2_000 },
];

test('minimum-only payoff stops each payment at payoff while the fixed budget rolls it over', () => {
  const debts = [
    { id: 'small', balanceCents: 10_000, aprBasisPoints: 0, minimumCents: 10_000 },
    { id: 'larger', balanceCents: 50_000, aprBasisPoints: 1_200, minimumCents: 10_000 },
  ];
  const minimums = estimateMinimumDebtPayoff(debts);
  assert.deepEqual(minimums, { status: 'paid', months: 6, interestCents: 1555 });
  for (const [budget, payments, interest] of [
    [20_000, [20_000, 20_000, 20_000, 1125], 1125],
    [25_000, [25_000, 25_000, 10_964], 964],
  ]) {
    const comparison = compareDebtPayoffs(debts, budget);
    for (const strategy of [comparison.avalanche, comparison.snowball]) {
      assert.deepEqual(strategy.payments.map(({ paymentCents }) => paymentCents), payments);
      assert.equal(strategy.interestCents, interest);
      assert.equal(strategy.payments[1].debts.length, 1);
      assert.equal(strategy.paidCents, 60_000 + interest);
      assert.equal(strategy.payments.at(-1).balanceCents, 0);
    }
  }
  assert.deepEqual(estimateMinimumDebtPayoff(debts), minimums);
});

test('minimum-only payoff distinguishes an uncovered balance from a long but declining balance', () => {
  const slow = { id: 'slow', balanceCents: 601, aprBasisPoints: 0, minimumCents: 1 };
  const stalled = { id: 'stalled', balanceCents: 10_000, aprBasisPoints: 1_200, minimumCents: 100 };
  assert.deepEqual(estimateMinimumDebtPayoff([slow]), { status: 'beyond-horizon' });
  assert.deepEqual(estimateMinimumDebtPayoff([slow, stalled]), { status: 'under-interest' });
  assert.deepEqual(estimateMinimumDebtPayoff([{ ...slow, balanceCents: 600 }]),
    { status: 'paid', months: 600, interestCents: 0 });
  assert.equal(estimateMinimumDebtPayoff([slow, slow]), null);
  assert.equal(estimateMinimumDebtPayoff([{ ...slow, minimumCents: 0.5 }]), null);
});

test('both debt strategies cover minimums before assigning the same extra payment', () => {
  const result = compareDebtPayoffs(portfolio, 10_000);
  assert.equal(result.initialBalanceCents, 140_000);
  assert.equal(result.monthlyPaymentCents, 10_000);
  assert.equal(result.avalanche.minimumDueCents, 5_000);
  assert.equal(result.snowball.minimumDueCents, 5_000);
  assert.deepEqual(result.avalanche.payments[0].debts.map((debt) => debt.paymentCents), [8_000, 2_000]);
  assert.deepEqual(result.snowball.payments[0].debts.map((debt) => debt.paymentCents), [3_000, 7_000]);
  assert.ok(result.avalanche.interestCents < result.snowball.interestCents);

  for (const estimate of [result.avalanche, result.snowball]) {
    assert.equal(estimate.status, 'paid');
    let remaining = result.initialBalanceCents;
    let interest = 0;
    let payments = 0;
    for (const row of estimate.payments) {
      assert.equal(row.paymentCents, Math.min(remaining + row.interestCents, result.monthlyPaymentCents));
      assert.equal(row.balanceCents, remaining + row.interestCents - row.paymentCents);
      assert.equal(row.paymentCents, row.debts.reduce((total, line) => total + line.paymentCents, 0));
      assert.equal(row.interestCents, row.debts.reduce((total, line) => total + line.interestCents, 0));
      assert.equal(row.balanceCents, row.debts.reduce((total, line) => total + line.balanceCents, 0));
      remaining = row.balanceCents;
      interest += row.interestCents;
      payments += row.paymentCents;
    }
    assert.equal(remaining, 0);
    assert.equal(estimate.interestCents, interest);
    assert.equal(estimate.paidCents, payments);
    assert.equal(estimate.paidCents, result.initialBalanceCents + estimate.interestCents);
  }
});

test('both strategies redirect extra and unused minimums immediately and cap the last payment', () => {
  const debts = [
    { id: 'small', balanceCents: 201, aprBasisPoints: 0, minimumCents: 500 },
    { id: 'middle', balanceCents: 601, aprBasisPoints: 0, minimumCents: 100 },
    { id: 'large', balanceCents: 1_000, aprBasisPoints: 0, minimumCents: 150 },
  ];
  const result = compareDebtPayoffs(debts, 1_000);
  for (const estimate of [result.avalanche, result.snowball]) {
    assert.equal(estimate.status, 'paid');
    assert.equal(estimate.minimumDueCents, 451);
    assert.equal(estimate.interestCents, 0);
    assert.deepEqual(estimate.payments.map((row) => row.paymentCents), [1_000, 802]);
    assert.deepEqual(estimate.payments[0].debts.map((line) => line.paymentCents), [201, 601, 198]);
    assert.deepEqual(estimate.payments[1].debts.map((line) => line.id), ['large']);
  }
});

test('avalanche breaks APR ties by remaining balance, and both use a stable order for equal balances', () => {
  const debts = [
    { id: 'c', balanceCents: 5_000, aprBasisPoints: 0, minimumCents: 50 },
    { id: 'b', balanceCents: 5_000, aprBasisPoints: 0, minimumCents: 100 },
    { id: 'a', balanceCents: 5_000, aprBasisPoints: 0, minimumCents: 100 },
  ];
  const result = compareDebtPayoffs(debts, 400);
  for (const estimate of [result.avalanche, result.snowball]) {
    assert.deepEqual(estimate.payments[0].debts.map((line) => line.paymentCents), [50, 250, 100]);
  }
});

test('comparison distinguishes minimum shortfalls, interest-only payments and a zero budget', () => {
  const debts = portfolio.map((debt, index) => ({ ...debt, minimumCents: index ? 200 : 1_000 }));
  const shortfall = compareDebtPayoffs(debts, 1_199);
  const stalled = compareDebtPayoffs(debts, 1_200);
  const zero = compareDebtPayoffs(debts.map((debt) => ({ ...debt, minimumCents: 0 })), 0);
  for (const strategy of ['avalanche', 'snowball']) {
    assert.equal(shortfall[strategy].status, 'under-minimum');
    assert.equal(shortfall[strategy].minimumDueCents, 1_200);
    assert.deepEqual(shortfall[strategy].payments, []);
    assert.equal(stalled[strategy].status, 'interest-only');
    assert.equal(stalled[strategy].payments[0].balanceCents, 140_000);
    assert.deepEqual(stalled[strategy].firstMonthWithoutPrincipal, ['card', 'loan']);
    assert.equal(zero[strategy].status, 'no-payment');
  }
});

test('a temporarily growing debt can still be paid after a different balance is cleared', () => {
  const debts = [
    { id: 'card', balanceCents: 10_000, aprBasisPoints: 1_200, minimumCents: 50 },
    { id: 'loan', balanceCents: 200, aprBasisPoints: 0, minimumCents: 0 },
  ];
  const result = compareDebtPayoffs(debts, 500);
  assert.deepEqual(result.snowball.firstMonthWithoutPrincipal, []);
  assert.equal(result.snowball.status, 'paid');

  const growing = compareDebtPayoffs([{ ...debts[0], balanceCents: 22_000 }, { ...debts[1], balanceCents: 500 }], 500);
  assert.deepEqual(growing.snowball.firstMonthWithoutPrincipal, ['card']);
  assert.equal(growing.snowball.payments[0].debts[0].balanceCents, 22_170);
  assert.equal(growing.snowball.status, 'paid');
});

test('comparison rejects unsupported inputs and handles non-payoff and rounding limits', () => {
  assert.equal(compareDebtPayoffs([], 1_000), null);
  assert.equal(compareDebtPayoffs([portfolio[0], portfolio[0]], 1_000), null);
  assert.equal(compareDebtPayoffs([{ ...portfolio[0], aprBasisPoints: -1 }], 1_000), null);
  assert.equal(compareDebtPayoffs(portfolio, 500.5), null);
  const slow = compareDebtPayoffs([{ id: 'zero', balanceCents: 1_000, aprBasisPoints: 0, minimumCents: 1 }], 1);
  assert.equal(slow.avalanche.status, 'beyond-horizon');
  assert.equal(slow.avalanche.payments.length, 600);
  assert.equal(slow.avalanche.payments.at(-1).balanceCents, 400);

  const growing = compareDebtPayoffs([{ id: 'high', balanceCents: 10_000_000_000, aprBasisPoints: 100_000, minimumCents: 100 }], 100);
  assert.equal(growing.avalanche.status, 'out-of-range');
  assert.ok(growing.avalanche.payments.every((row) => Number.isSafeInteger(row.balanceCents)));

  const exactHalfCent = compareDebtPayoffs([{ id: 'round', balanceCents: 50, aprBasisPoints: 1_200, minimumCents: 50 }], 100);
  assert.equal(exactHalfCent.avalanche.payments[0].interestCents, 1);
  assert.equal(exactHalfCent.avalanche.payments[0].paymentCents, 51);
});
