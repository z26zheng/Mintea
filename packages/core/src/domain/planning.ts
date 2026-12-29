import type { MonthlyTrendPoint } from './reports';

export const PLAN_CURRENCY = 'USD';
export const MAX_PLAN_CENTS = 10_000_000_000;
export const RECENT_SAVINGS_CONTRIBUTION_MS = 24 * 60 * 60 * 1000;
export const MAX_PAYOFF_MONTHS = 600;
export const MAX_DEBT_APR_BASIS_POINTS = 100_000;

export type SavingsGoal = {
  id: string;
  name: string;
  targetCents: number;
  savedCents: number;
  monthlyCents: number;
  targetDate: string | null;
};

export type SavingsEstimateChange = Pick<SavingsGoal, 'targetDate' | 'monthlyCents'>;

/** Apply only the reviewed estimate fields to the current device goal. */
export function applySavingsEstimateChange(current: SavingsGoal | undefined, reviewed: SavingsGoal, change: SavingsEstimateChange): SavingsGoal {
  if (!current || current.id !== reviewed.id) throw new Error('This goal is unavailable.');
  if (current.targetDate === change.targetDate && current.monthlyCents === change.monthlyCents) return current;
  if (current.targetDate !== reviewed.targetDate || current.monthlyCents !== reviewed.monthlyCents ||
      current.targetCents !== reviewed.targetCents || current.savedCents !== reviewed.savedCents) {
    throw new Error('The goal changed. Review the updated estimate before saving.');
  }
  return { ...current, targetDate: change.targetDate, monthlyCents: change.monthlyCents };
}

export function isPlanningAmount(cents: number): boolean {
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= MAX_PLAN_CENTS;
}

/** Calendar arithmetic stays on the household date, without device time-zone offsets. */
export function planningMonth(date: string, offset = 0): string {
  const first = new Date(date.slice(0, 7) + '-01T00:00:00Z');
  first.setUTCMonth(first.getUTCMonth() + offset);
  return first.toISOString().slice(0, 10);
}

export function planningMonthEnd(date: string): string {
  const last = new Date(date.slice(0, 7) + '-01T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return last.toISOString().slice(0, 10);
}

export function completedPlanningMonths(today: string): string[] {
  return [-3, -2, -1].map((offset) => planningMonth(today, offset).slice(0, 7));
}

type SavingsDeadlineStatus = 'complete' | 'past' | 'due-today' | 'before-first' | 'behind' | 'on-track';

/** Compare a deadline with the month-end schedule, starting next month. */
export function reviewSavingsDeadline(
  { targetCents, savedCents, monthlyCents }: Pick<SavingsGoal, 'targetCents' | 'savedCents' | 'monthlyCents'>,
  today: string,
  deadline: string,
) {
  if (!isCashFlowDate(today) || !isCashFlowDate(deadline) || !isPlanningAmount(targetCents) ||
      targetCents <= 0 || !isPlanningAmount(savedCents) || !isPlanningAmount(monthlyCents)) return null;
  const remainingCents = Math.max(0, targetCents - savedCents);
  const nextMonth = planningMonth(today, 1);
  const firstContributionDate = isCashFlowDate(nextMonth) ? planningMonthEnd(nextMonth) : null;
  const calendarMonths =
    (Number(deadline.slice(0, 4)) - Number(today.slice(0, 4))) * 12 +
    Number(deadline.slice(5, 7)) - Number(today.slice(5, 7));
  const contributionCount = Math.max(0, calendarMonths - Number(deadline < planningMonthEnd(deadline)));
  const lastContributionDate = contributionCount > 0 ? planningMonthEnd(planningMonth(today, contributionCount)) : null;
  const added = BigInt(monthlyCents) * BigInt(contributionCount);
  const fundedByDeadline = added >= BigInt(remainingCents) ? remainingCents : Number(added);
  const shortfallCents = deadline < today ? null : remainingCents - fundedByDeadline;
  const savedByDeadlineCents = shortfallCents === null ? null : targetCents - shortfallCents;
  const count = BigInt(contributionCount);
  const monthlyRequiredCents = remainingCents > 0 && contributionCount > 0
    ? Number((BigInt(remainingCents) + count - 1n) / count)
    : null;
  const status: SavingsDeadlineStatus = remainingCents === 0 ? 'complete'
    : deadline < today ? 'past'
      : deadline === today ? 'due-today'
        : contributionCount === 0 ? 'before-first'
          : shortfallCents === 0 ? 'on-track' : 'behind';
  return { status, remainingCents, contributionCount, firstContributionDate, lastContributionDate,
    savedByDeadlineCents, shortfallCents, monthlyRequiredCents };
}

export function estimateSavingsGoal(goal: SavingsGoal, today: string) {
  const remainingCents = Math.max(0, goal.targetCents - goal.savedCents);
  const progress = Math.min(1, goal.savedCents / goal.targetCents);
  const months = remainingCents === 0 ? 0 : goal.monthlyCents > 0 ? Math.ceil(remainingCents / goal.monthlyCents) : null;
  const completionMonth = months && months <= MAX_PAYOFF_MONTHS ? planningMonth(today, months) : null;
  const completionDate = months === 0 ? today
    : completionMonth && isCashFlowDate(completionMonth) ? planningMonthEnd(completionMonth) : null;
  const targetMonthlyCents = goal.targetDate ? reviewSavingsDeadline(goal, today, goal.targetDate)?.monthlyRequiredCents ?? null : null;

  return { remainingCents, progress, months, completionDate, targetMonthlyCents };
}

/** Sample the monthly savings estimate, including the current and final balances. */
export function savingsGoalTrajectory(goal: SavingsGoal, today: string) {
  const estimate = estimateSavingsGoal(goal, today);
  if (!estimate.completionDate || !estimate.months) return [];
  const months = estimate.months;
  const positions = new Set([0, Math.ceil(months / 3), Math.ceil(months * 2 / 3), months]);
  return [...positions].map((offset) => ({
    date: offset === 0 ? today : planningMonthEnd(planningMonth(today, offset)),
    valueCents: Math.min(goal.targetCents, goal.savedCents + goal.monthlyCents * offset),
  }));
}

export type DebtPayment = {
  month: number;
  paymentCents: number;
  interestCents: number;
  principalCents: number;
  balanceCents: number;
};

export type DebtEstimate = {
  status: 'paid' | 'under-interest' | 'beyond-horizon';
  interestCents: number;
  firstInterestCents: number;
  payments: DebtPayment[];
};

function roundedMonthlyInterest(balance: bigint, aprBasisPoints: number): bigint {
  return (balance * BigInt(aprBasisPoints) + 60_000n) / 120_000n;
}

/** Estimate fixed monthly payments at APR/12. Round accrued interest once per month. */
export function estimateDebtPayoff(
  balanceCents: number,
  aprBasisPoints: number,
  paymentCents: number,
): DebtEstimate | null {
  if (!isPlanningAmount(balanceCents) || !isPlanningAmount(paymentCents) ||
      !Number.isInteger(aprBasisPoints) || aprBasisPoints < 0 || aprBasisPoints > MAX_DEBT_APR_BASIS_POINTS) {
    return null;
  }

  const monthlyInterest = (balance: number) => Number(roundedMonthlyInterest(BigInt(balance), aprBasisPoints));
  const firstInterestCents = monthlyInterest(balanceCents);
  const payments: DebtPayment[] = [];
  let interestCents = 0;
  let balance = balanceCents;

  if (balance > 0 && paymentCents <= firstInterestCents) {
    return { status: 'under-interest', firstInterestCents, interestCents, payments };
  }

  for (let month = 1; balance > 0 && month <= MAX_PAYOFF_MONTHS; month += 1) {
    const interest = monthlyInterest(balance);
    const payment = Math.min(paymentCents, balance + interest);
    const principal = payment - interest;
    balance -= principal;
    interestCents += interest;
    payments.push({ month, paymentCents: payment, interestCents: interest, principalCents: principal, balanceCents: balance });
  }

  return { status: balance === 0 ? 'paid' : 'beyond-horizon', firstInterestCents, interestCents, payments };
}

export type CashFlowBaseline = {
  incomeCents: number;
  spendingCents: number;
};

export type CashFlowAssumptions = CashFlowBaseline & {
  incomeChangeCents: number;
  spendingChangeCents: number;
  oneTimeCostCents: number;
  oneTimeMonth: number;
  /** Fixed calendar month for new scenarios. Older scenarios use the relative month. */
  oneTimeDate?: string;
  months: number;
};

export type SavedCashFlowScenario = {
  id: string;
  name: string;
  assumptions: CashFlowAssumptions;
};

export const MAX_CASH_FLOW_SCENARIOS = 5;
export const MAX_CASH_FLOW_SCENARIO_NAME = 40;

function isCashFlowBaseline(baseline: CashFlowBaseline) {
  return isPlanningAmount(baseline.incomeCents) && isPlanningAmount(baseline.spendingCents);
}

/** Spread a one-time purchase over whole months. Assign odd cents to the
 * first months so the displayed remainder is the smallest of the period. */
export function reviewPurchasePlan(baseline: CashFlowBaseline, priceCents: number, months: number) {
  if (!isCashFlowBaseline(baseline) || !isPlanningAmount(priceCents) || priceCents === 0 ||
      !Number.isInteger(months) || months < 1 || months > 12) return null;
  const baselineCents = baseline.incomeCents - baseline.spendingCents;
  const firstMonthCents = Math.ceil(priceCents / months);
  return {
    baselineCents, firstMonthCents,
    lighterMonths: months * firstMonthCents - priceCents,
    leftCents: baselineCents - firstMonthCents,
    earliestMonths: baselineCents > 0 ? Math.ceil(priceCents / baselineCents) : null,
  };
}

function isCalendarMonth(value: unknown): value is string {
  return typeof value === 'string' && /^(?!0000)\d{4}-(0[1-9]|1[0-2])-01$/.test(value);
}

export function isCashFlowDate(value: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isCashFlowAssumptions(value: unknown): value is CashFlowAssumptions {
  if (!value || typeof value !== 'object') return false;
  const scenario = value as CashFlowAssumptions;
  const { incomeCents, spendingCents, incomeChangeCents, spendingChangeCents, oneTimeCostCents, oneTimeMonth, oneTimeDate, months } = scenario;
  return isCashFlowBaseline(scenario) && Number.isSafeInteger(incomeChangeCents) && Number.isSafeInteger(spendingChangeCents) &&
    [Math.abs(incomeChangeCents), Math.abs(spendingChangeCents), oneTimeCostCents,
      incomeCents + incomeChangeCents, spendingCents + spendingChangeCents].every(isPlanningAmount) &&
    Number.isInteger(months) && months >= 1 && months <= 12 &&
    (oneTimeDate === undefined || (isCalendarMonth(oneTimeDate) && Number.isInteger(oneTimeMonth) && oneTimeMonth >= 1 && oneTimeMonth <= 12)) &&
    (oneTimeCostCents === 0 || oneTimeDate !== undefined ||
      (Number.isInteger(oneTimeMonth) && oneTimeMonth >= 1 && oneTimeMonth <= months));
}

/** Upgrade the original unnamed scenario without changing its relative timing. */
export function readCashFlowScenarios(value: unknown, legacy: unknown): SavedCashFlowScenario[] | null {
  if (value === undefined) {
    if (legacy === null || legacy === undefined) return [];
    return isCashFlowAssumptions(legacy) ? [{ id: 'legacy-scenario', name: 'Saved scenario', assumptions: legacy }] : null;
  }
  if (!Array.isArray(value) || value.length > MAX_CASH_FLOW_SCENARIOS) return null;
  const ids = new Set<string>();
  for (const scenario of value) {
    if (typeof scenario?.id !== 'string' || !/^[\w-]{1,40}$/.test(scenario.id) || ids.has(scenario.id) ||
        typeof scenario.name !== 'string' || !scenario.name.trim() || scenario.name.length > MAX_CASH_FLOW_SCENARIO_NAME ||
        !isCashFlowAssumptions(scenario.assumptions)) return null;
    ids.add(scenario.id);
  }
  return value as SavedCashFlowScenario[];
}

type PlanningBaselineMonth = Pick<MonthlyTrendPoint, 'incomeCents' | 'spendingCents' | 'countedTransactions'>;

export function reviewPlanningBaseline(months: PlanningBaselineMonth[]) {
  if (months.length !== 3 || months.some(({ countedTransactions }) => countedTransactions <= 0)) {
    return { kind: 'missing-activity' } as const;
  }
  if (months.some(({ incomeCents, spendingCents }) => !Number.isSafeInteger(incomeCents) || !Number.isSafeInteger(spendingCents))) {
    return { kind: 'amount-range' } as const;
  }
  const average = (key: 'incomeCents' | 'spendingCents') => {
    const sum = months.reduce((total, month) => total + BigInt(month[key]), 0n);
    return Number((sum + (sum < 0n ? -1n : 1n)) / 3n);
  };
  const baseline = { incomeCents: average('incomeCents'), spendingCents: average('spendingCents') };
  if (baseline.spendingCents < 0) return { kind: 'net-credit' } as const;
  if (baseline.incomeCents < 0) return { kind: 'net-income-reversal' } as const;
  if (!isCashFlowBaseline(baseline)) return { kind: 'amount-range' } as const;
  return { kind: 'ready', baseline } as const;
}

export function inferPlanningBaseline(months: PlanningBaselineMonth[]): CashFlowBaseline | null {
  const result = reviewPlanningBaseline(months);
  return result.kind === 'ready' ? result.baseline : null;
}

export function cashFlowCostMonth(today: string, assumptions: CashFlowAssumptions) {
  return assumptions.oneTimeCostCents > 0 ? assumptions.oneTimeDate ?? planningMonth(today, assumptions.oneTimeMonth) : null;
}

/** Capture the date when a new cost is entered so a draft does not roll into a different month. */
export function anchorScenarioCostMonth(today: string, month: string | null, costCents: number | null) {
  return month ?? (costCents && costCents > 0 ? planningMonth(today, 1).slice(0, 7) : null);
}

export function projectCashFlow(today: string, assumptions: CashFlowAssumptions, horizon?: number) {
  if (!isCashFlowAssumptions(assumptions) || !isCashFlowDate(today)) return null;
  const months = horizon ?? assumptions.months;
  if (!Number.isInteger(months) || months < 1 || months > assumptions.months) return null;
  const { incomeCents, spendingCents, incomeChangeCents, spendingChangeCents, oneTimeCostCents } = assumptions;
  const scenarioIncome = incomeCents + incomeChangeCents;
  const scenarioSpending = spendingCents + spendingChangeCents;
  const costMonth = cashFlowCostMonth(today, assumptions);

  const baselineMonthlyCents = incomeCents - spendingCents;
  const scenarioMonthlyCents = scenarioIncome - scenarioSpending;
  const points = Array.from({ length: months }, (_, index) => {
    const date = planningMonth(today, index + 1);
    return { date, netCents: scenarioMonthlyCents - (date === costMonth ? oneTimeCostCents : 0) };
  });
  if (points.some(({ date }) => !isCalendarMonth(date))) return null;
  const baselineTotalCents = baselineMonthlyCents * months;
  const scenarioTotalCents = points.reduce((sum, point) => sum + point.netCents, 0);
  return {
    points,
    baselineMonthlyCents,
    scenarioMonthlyCents,
    baselineTotalCents,
    scenarioTotalCents,
    scenarioIncomeCents: scenarioIncome,
    scenarioSpendingCents: scenarioSpending,
    costMonth,
    changeCents: scenarioTotalCents - baselineTotalCents,
    deficitMonths: points.filter((point) => point.netCents < 0).length,
  };
}

export type CashFlowLine = CashFlowBaseline & { oneTimeCostCents: number; netCents: number };

export function compareCashFlowScenarios(
  today: string, baseline: CashFlowBaseline, primary: CashFlowAssumptions, alternative: CashFlowAssumptions | null,
) {
  if (!isCashFlowBaseline(baseline)) return null;
  const months = alternative ? Math.min(primary.months, alternative.months) : primary.months;
  const first = projectCashFlow(today, primary, months);
  const second = alternative ? projectCashFlow(today, alternative, months) : null;
  if (!first || (alternative && !second)) return null;

  const { incomeCents, spendingCents } = baseline;
  const reference: CashFlowLine = { incomeCents, spendingCents, oneTimeCostCents: 0, netCents: incomeCents - spendingCents };
  const line = (projection: NonNullable<ReturnType<typeof projectCashFlow>>, index: number): CashFlowLine => {
    const point = projection.points[index]!;
    return {
      incomeCents: projection.scenarioIncomeCents,
      spendingCents: projection.scenarioSpendingCents,
      oneTimeCostCents: point.date === projection.costMonth ? projection.scenarioMonthlyCents - point.netCents : 0,
      netCents: point.netCents,
    };
  };
  const points = first.points.map(({ date }, index) => ({
    date, baseline: reference, primary: line(first, index), alternative: second ? line(second, index) : null,
  }));
  const baselineTotalCents = reference.netCents * months;
  return {
    points, baselineTotalCents, primaryTotalCents: first.scenarioTotalCents, alternativeTotalCents: second?.scenarioTotalCents ?? null,
    primaryDifferenceCents: first.scenarioTotalCents - baselineTotalCents,
    alternativeDifferenceCents: second ? second.scenarioTotalCents - baselineTotalCents : null,
    differenceBetweenCents: second ? second.scenarioTotalCents - first.scenarioTotalCents : null,
    primaryDeficitMonths: first.deficitMonths, alternativeDeficitMonths: second?.deficitMonths ?? null,
  };
}

export type PortfolioDebt = {
  id: string;
  balanceCents: number;
  aprBasisPoints: number;
  minimumCents: number;
};

export type DebtPayoffStrategy = 'avalanche' | 'snowball';

export type PortfolioPayment = {
  month: number;
  paymentCents: number;
  interestCents: number;
  balanceCents: number;
  debts: Array<{
    id: string;
    paymentCents: number;
    interestCents: number;
    balanceCents: number;
  }>;
};

export type DebtStrategyEstimate = {
  status: 'paid' | 'under-minimum' | 'no-payment' | 'interest-only' | 'beyond-horizon' | 'out-of-range';
  minimumDueCents: number;
  interestCents: number;
  paidCents: number;
  payments: PortfolioPayment[];
  firstMonthWithoutPrincipal: string[];
};

const MAX_SAFE_CENTS = BigInt(Number.MAX_SAFE_INTEGER);
const sumIntegers = (amounts: bigint[]) => amounts.reduce((total, amount) => total + amount, 0n);

function validPortfolioDebts(debts: readonly PortfolioDebt[]) {
  return debts.length > 0 && new Set(debts.map(({ id }) => id)).size === debts.length &&
    debts.every((debt) => debt.id && isPlanningAmount(debt.balanceCents) &&
      isPlanningAmount(debt.minimumCents) && Number.isInteger(debt.aprBasisPoints) &&
      debt.aprBasisPoints >= 0 && debt.aprBasisPoints <= MAX_DEBT_APR_BASIS_POINTS);
}

export type MinimumDebtPayoff =
  | { status: 'paid'; months: number; interestCents: number }
  | { status: 'under-interest' | 'beyond-horizon' | 'out-of-range' };

/** Each debt gets its own minimum until paid. There is no payment rollover in this baseline. */
export function estimateMinimumDebtPayoff(debts: readonly PortfolioDebt[]): MinimumDebtPayoff | null {
  if (!validPortfolioDebts(debts)) return null;
  let months = 0;
  let interest = 0n;
  let beyondHorizon = false;
  for (const debt of debts) {
    const estimate = estimateDebtPayoff(debt.balanceCents, debt.aprBasisPoints, debt.minimumCents);
    if (!estimate) return null;
    if (estimate.status === 'under-interest') return { status: 'under-interest' };
    beyondHorizon ||= estimate.status === 'beyond-horizon';
    months = Math.max(months, estimate.payments.length);
    interest += BigInt(estimate.interestCents);
  }
  if (beyondHorizon) return { status: 'beyond-horizon' };
  return interest > MAX_SAFE_CENTS ? { status: 'out-of-range' }
    : { status: 'paid', months, interestCents: Number(interest) };
}

function estimateDebtStrategy(
  debts: PortfolioDebt[],
  monthlyPaymentCents: number,
  strategy: DebtPayoffStrategy,
): DebtStrategyEstimate {
  const outstanding = debts.map((debt) => ({ debt, balance: BigInt(debt.balanceCents) }));
  const budget = BigInt(monthlyPaymentCents);
  const result: DebtStrategyEstimate = {
    status: 'paid',
    minimumDueCents: 0,
    interestCents: 0,
    paidCents: 0,
    payments: [],
    firstMonthWithoutPrincipal: [],
  };
  let lifetimeInterest = 0n;

  for (let month = 1; month <= MAX_PAYOFF_MONTHS; month += 1) {
    const current = outstanding.filter((entry) => entry.balance > 0n).map((entry) => {
      const interest = roundedMonthlyInterest(entry.balance, entry.debt.aprBasisPoints);
      const due = entry.balance + interest;
      const minimum = BigInt(entry.debt.minimumCents);
      const payment = minimum < due ? minimum : due;
      return { entry, interest, payment, remaining: due - payment };
    });
    if (!current.length) return result;

    const minimumDue = sumIntegers(current.map((line) => line.payment));
    if (minimumDue > MAX_SAFE_CENTS) return { ...result, status: 'out-of-range' };
    if (month === 1) result.minimumDueCents = Number(minimumDue);
    if (minimumDue > budget) return { ...result, status: 'under-minimum' };
    if (budget === 0n) return { ...result, status: 'no-payment' };

    let extra = budget - minimumDue;
    // Minimums are paid first. Compare the balances after them for snowball
    // priority, and redirect money immediately if a position reaches zero.
    const ordered = current.filter((line) => line.remaining > 0n).sort((a, b) => {
      if (strategy === 'avalanche') {
        const rate = b.entry.debt.aprBasisPoints - a.entry.debt.aprBasisPoints;
        if (rate) return rate;
      }
      if (a.remaining === b.remaining) return 0;
      return a.remaining < b.remaining ? -1 : 1;
    });
    for (const line of ordered) {
      const extraPayment = extra < line.remaining ? extra : line.remaining;
      line.payment += extraPayment;
      line.remaining -= extraPayment;
      extra -= extraPayment;
      if (extra === 0n) break;
    }

    const balance = sumIntegers(current.map((line) => line.remaining));
    const interest = sumIntegers(current.map((line) => line.interest));
    lifetimeInterest += interest;
    if (balance > MAX_SAFE_CENTS || lifetimeInterest > MAX_SAFE_CENTS) return { ...result, status: 'out-of-range' };

    const payment = Number(budget - extra);
    result.interestCents = Number(lifetimeInterest);
    result.paidCents += payment;
    result.payments.push({
      month,
      paymentCents: payment,
      interestCents: Number(interest),
      balanceCents: Number(balance),
      debts: current.map((line) => ({
        id: line.entry.debt.id,
        paymentCents: Number(line.payment),
        interestCents: Number(line.interest),
        balanceCents: Number(line.remaining),
      })),
    });

    if (month === 1) {
      result.firstMonthWithoutPrincipal = current
        .filter((line) => line.payment <= line.interest)
        .map((line) => line.entry.debt.id);
    }
    if (balance === 0n) return result;
    if (current.every((line) => line.remaining === line.entry.balance)) {
      return { ...result, status: 'interest-only' };
    }
    for (const line of current) line.entry.balance = line.remaining;
  }

  return { ...result, status: 'beyond-horizon' };
}

/** Compare two payoff orders under the same fixed monthly budget. */
export function compareDebtPayoffs(debts: PortfolioDebt[], monthlyPaymentCents: number) {
  if (!isPlanningAmount(monthlyPaymentCents) || !validPortfolioDebts(debts)) return null;
  const balance = sumIntegers(debts.map((debt) => BigInt(debt.balanceCents)));
  if (balance > MAX_SAFE_CENTS) return null;

  return {
    initialBalanceCents: Number(balance),
    monthlyPaymentCents,
    avalanche: estimateDebtStrategy(debts, monthlyPaymentCents, 'avalanche'),
    snowball: estimateDebtStrategy(debts, monthlyPaymentCents, 'snowball'),
  };
}
