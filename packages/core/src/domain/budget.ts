/**
 * Budget arithmetic shared by the web and native clients.
 *
 * Spending is net of credits and may be negative. Reports determines which
 * entries count, while the plan describes the limit for one month.
 */
import type { BudgetCategoryPlanRow, BudgetIrregularCadence, BudgetIrregularTargetRow, CategoryGroupRow, CategoryRow } from '../types/database';

export type BudgetProgress = {
  plannedCents: number;
  spentCents: number;
  remainingCents: number;
  /** Null when no limit was chosen; Infinity means spending against a $0 limit. */
  spentShare: number | null;
  status: 'unplanned' | 'under' | 'at' | 'over';
};

function budgetCents(value: bigint): number {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents)) throw new RangeError('These amounts exceed the supported budget range.');
  return cents;
}

function budgetInteger(value: number): bigint {
  if (!Number.isSafeInteger(value)) throw new RangeError('These amounts exceed the supported budget range.');
  return BigInt(value);
}

function sumBudgetCents(values: readonly number[]): number {
  return budgetCents(values.reduce((total, value) => total + budgetInteger(value), 0n));
}

export function budgetProgress(
  plannedCents: number | null | undefined,
  spentCents: number,
): BudgetProgress {
  const planned = plannedCents ?? 0;
  if (!Number.isSafeInteger(planned) || planned < 0) {
    throw new RangeError('Budgeted amount must be a non-negative whole number of cents.');
  }
  if (!Number.isSafeInteger(spentCents)) {
    throw new RangeError('Spent amount must be a whole number of cents.');
  }

  const remainingCents = budgetCents(BigInt(planned) - BigInt(spentCents));
  if (plannedCents == null) {
    return { plannedCents: 0, spentCents, remainingCents: -spentCents, spentShare: null, status: 'unplanned' };
  }
  return {
    plannedCents: planned,
    spentCents,
    remainingCents,
    spentShare: planned === 0 ? (spentCents > 0 ? Infinity : 0) : Math.max(0, spentCents / planned),
    status: spentCents > planned ? 'over' : spentCents === planned ? 'at' : 'under',
  };
}

/** Returns the first ISO day of a month and refuses ambiguous arbitrary dates. */
export function budgetMonth(value: string): string {
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(value)) {
    throw new Error('Budget month must be an ISO date.');
  }
  const [year, month, day] = value.split('-');
  if (day && day !== '01') throw new Error('Budget month must start on the first day.');
  const parsed = new Date(`${year}-${month}-01T00:00:00Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.getUTCMonth() + 1 !== Number(month)) {
    throw new Error('Budget month is not valid.');
  }
  return `${year}-${month}-01`;
}

export function budgetTotal(rows: Array<{ plannedCents: number | null; spentCents: number }>): BudgetProgress {
  const hasPlan = rows.some((row) => row.plannedCents != null);
  return budgetProgress(
    hasPlan ? sumBudgetCents(rows.map((row) => row.plannedCents ?? 0)) : null,
    sumBudgetCents(rows.map((row) => row.spentCents)),
  );
}

/** A category group may exceed safe cents even when credits in other groups
 * make the full month representable. Keep its two display amounts independent. */
export function budgetGroupTotals(rows: readonly { plannedCents: number | null; spentCents: number }[]) {
  function displaySum(values: readonly number[]) {
    try { return sumBudgetCents(values); }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return null;
    }
  }
  const hasPlans = rows.some(({ plannedCents }) => plannedCents !== null);
  return {
    hasPlans,
    plannedCents: hasPlans ? displaySum(rows.map(({ plannedCents }) => plannedCents ?? 0)) : null,
    spentCents: displaySum(rows.map(({ spentCents }) => spentCents)),
  };
}

export const BUDGET_CURRENCY = 'USD';

export function shiftBudgetMonth(month: string, offset: number): string {
  const date = new Date(budgetMonth(month) + 'T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 10);
}

export function budgetMonthRange(month: string): { start: string; end: string } {
  const start = budgetMonth(month);
  const end = new Date(start + 'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { start, end: end.toISOString().slice(0, 10) };
}

export function formatBudgetAmount(cents: number): string {
  return Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
}

/** Keep the typed cents exactly and make an empty draft distinct from zero. */
export function parseBudgetAmount(value: string): number | null {
  const match = /^\$?(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d{0,2}))?$/.exec(value.trim());
  if (!match || !(match[1] || match[2])) return null;
  const whole = Number((match[1] ?? '').replace(/,/g, ''));
  const cents = whole * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

export function isBudgetCategory(
  category: { system_key: string | null; exclude_from_budget: boolean },
  groupType: string,
): boolean {
  return groupType === 'expense' &&
    category.system_key !== 'uncategorized' &&
    !category.exclude_from_budget;
}

/** The reset preview describes only the reviewed month's own category limits. */
export function budgetResetRows({ month, plans, targets, categories, groups, suggestions, outOfRange, complete }: {
  month: string;
  plans: readonly BudgetCategoryPlanRow[];
  targets: readonly BudgetIrregularTargetRow[];
  categories: readonly CategoryRow[];
  groups: readonly CategoryGroupRow[];
  suggestions: ReadonlyMap<string, number>;
  outOfRange: ReadonlySet<string>;
  complete: boolean;
}) {
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const planById = new Map(plans.filter((plan) => plan.month === month).map((plan) => [plan.category_id, plan]));
  const irregular = new Set(targets.filter((target) => target.start_month <= month && target.due_month >= month).map((target) => target.category_id));
  return categories.flatMap((category) => {
    const plan = planById.get(category.id);
    const group = groupById.get(category.group_id);
    const eligible = !!group && isBudgetCategory(category, group.type);
    if (!eligible && !plan) return [];
    const suggestedCents = suggestions.get(category.id) ?? null;
    const currentCents = plan?.planned_cents ?? null;
    const skip = !eligible ? 'Excluded from this budget'
      : irregular.has(category.id) ? 'Has an active irregular target'
        : !complete ? 'Three complete months of history are unavailable'
          : outOfRange.has(category.id) || (plan && (!Number.isSafeInteger(plan.planned_cents) || !Number.isSafeInteger(plan.carry_forward_cents)))
            ? 'Amount is out of range'
            : suggestedCents === null || suggestedCents <= 0 ? 'No positive net family spending to use'
              : suggestedCents === currentCents ? 'Already matches the history' : null;
    return [{
      categoryId: category.id, categoryUpdatedAt: category.updated_at, name: category.name, group: group?.name ?? '',
      currentCents, suggestedCents, carriedCents: plan?.carry_forward_cents ?? 0, bucket: plan?.bucket_type ?? 'flexible',
      expectedPlan: plan ? { id: plan.id, updated_at: plan.updated_at } : null, skip,
    }];
  }).sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name) || a.categoryId.localeCompare(b.categoryId));
}

type BudgetCarryPlan = { plannedCents: number; carryForwardCents: number };

/** Apply the previous remainder to the base. An existing destination keeps its own base. */
export function budgetCarryPreview(
  plan: BudgetCarryPlan,
  previousSpentCents: number,
  includeCarry: boolean,
  destination: BudgetCarryPlan = plan,
) {
  const baseCents = budgetCents(budgetInteger(destination.plannedCents) - budgetInteger(destination.carryForwardCents));
  const previousRemainingCents = budgetProgress(plan.plannedCents, previousSpentCents).remainingCents;
  if (baseCents < 0 || destination.plannedCents < 0) {
    throw new RangeError('These amounts exceed the supported budget range.');
  }
  const limit = BigInt(baseCents) + (includeCarry ? BigInt(previousRemainingCents) : 0n);
  const suggestedCents = budgetCents(limit < 0n ? 0n : limit);
  return {
    baseCents,
    previousRemainingCents,
    suggestedCents,
    carryForwardCents: suggestedCents - baseCents,
  };
}

/** Posted spending within the budget, including categories with no limit. */
export function budgetFlexProgress(
  capCents: number | null,
  rows: ReadonlyArray<{ id: string; amountCents: number }>,
  includedCategoryIds: ReadonlySet<string>,
): BudgetProgress {
  const spentCents = rows.reduce(
    (sum, row) => isPostedBudgetCategory(row.id, includedCategoryIds)
      ? sum + budgetInteger(row.amountCents)
      : sum,
    0n,
  );
  return budgetProgress(capCents, budgetCents(spentCents));
}

function isPostedBudgetCategory(id: string, eligible: ReadonlySet<string>) {
  return id === 'uncategorized' || eligible.has(id);
}

/** The entries behind net posted activity, using the same scope as the cap. */
export function budgetPostedTransactions<Entry extends { id: string; date: string }>(
  rows: readonly { id: string; transactions: readonly Entry[] }[], eligible: ReadonlySet<string>,
): Entry[] {
  return rows.flatMap((row) => isPostedBudgetCategory(row.id, eligible) ? row.transactions : [])
    .sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id));
}

/**
 * Limits are visible to the whole household. Only shared activity may inform
 * automatic carry amounts and suggestions. An unresolved account fails closed.
 * The owner's personal progress and drilldown can still include private rows.
 */
export function sharedBudgetActivity<T extends { account?: { visibility: string } | null }>(
  rows: readonly T[],
): T[] {
  return rows.filter((row) => row.account?.visibility === 'family');
}

export type MonthlyBudgetBucket = 'fixed' | 'flexible';
export type BudgetBucket = MonthlyBudgetBucket | 'irregular';

export const MAX_IRREGULAR_MONTHS = 60;

export type IrregularBudgetSchedule = {
  startMonth: string;
  dueMonth: string;
  dueDate?: string | null;
  targetCents: number;
  openingCents: number;
};

function monthIndex(value: string) {
  const date = budgetMonth(value);
  const year = Number(date.slice(0, 4));
  if (year < 1900 || year > 9999) throw new Error('Use a year from 1900 to 9999.');
  return year * 12 + Number(date.slice(5, 7)) - 1;
}

export function describeIrregularBudget(target: IrregularBudgetSchedule) {
  const start = monthIndex(target.startMonth);
  const end = monthIndex(target.dueMonth);
  const months = end - start + 1;
  if (months <= 0 || months > MAX_IRREGULAR_MONTHS ||
      !Number.isSafeInteger(target.targetCents) || target.targetCents <= 0 ||
      !Number.isSafeInteger(target.openingCents) || target.openingCents < 0 ||
      target.openingCents > target.targetCents) {
    throw new Error('Enter a target amount and a schedule from 1 to 60 months.');
  }

  const stillToPlan = BigInt(target.targetCents - target.openingCents);
  const divisor = BigInt(months);
  return {
    months,
    baseCents: Number(stillToPlan / divisor),
    extraCentMonths: Number(stillToPlan % divisor),
  };
}

export const IRREGULAR_REPEAT_CADENCES = {
  quarterly: { label: 'Quarterly', months: 3 },
  'half-yearly': { label: 'Half-yearly', months: 6 },
  annual: { label: 'Annual', months: 12 },
} as const satisfies Record<BudgetIrregularCadence, { label: string; months: number }>;

export const IRREGULAR_REPEAT_COUNTS = [2, 3, 4, 5] as const;

export function planIrregularBudgetRepeat(
  first: IrregularBudgetSchedule, cadence: BudgetIrregularCadence, count: number,
): IrregularBudgetSchedule[] {
  const { months } = describeIrregularBudget(first);
  const step = IRREGULAR_REPEAT_CADENCES[cadence].months;
  if (!Number.isInteger(count) || count < 2 || count > 5) throw new Error('Choose two to five cycles.');
  if (months > step) throw new Error(`Use a funding window of at most ${step} months for this repeat.`);
  if (monthIndex(first.dueMonth) + step * (count - 1) > monthIndex('9999-12-01')) {
    throw new Error('Choose dates that keep every cycle within year 9999.');
  }
  return Array.from({ length: count }, (_, index) => ({
    startMonth: shiftBudgetMonth(first.startMonth, step * index),
    dueMonth: shiftBudgetMonth(first.dueMonth, step * index),
    targetCents: first.targetCents,
    openingCents: index === 0 ? first.openingCents : 0,
  }));
}

/** The schedule describes planned funding. It never accrues ledger balances. */
export function irregularBudgetMonth(target: IrregularBudgetSchedule, month: string) {
  const offset = monthIndex(month) - monthIndex(target.startMonth);
  const schedule = describeIrregularBudget(target);
  if (offset < 0 || offset >= schedule.months) return null;

  const setAsideCents = schedule.baseCents + (offset < schedule.extraCentMonths ? 1 : 0);
  const due = offset === schedule.months - 1;
  const plannedToDateCents = target.openingCents + schedule.baseCents * (offset + 1) +
    Math.min(schedule.extraCentMonths, offset + 1);
  return {
    setAsideCents,
    plannedToDateCents,
    remainingToScheduleCents: target.targetCents - plannedToDateCents,
    due,
    commitmentCents: due ? target.targetCents : setAsideCents,
  };
}

export type IrregularBudgetTimelineEntry<T> = {
  target: T;
  dueOn: string;
  exactDay: boolean;
  setAsideCents: number;
  expenseCents: number | null;
};

/** Project only recorded cycles. Due-month funding is part of the expense
 * commitment, so it never also enters the month's pre-due reserve subtotal. */
export function irregularBudgetTimeline<T>(targets: ReadonlyArray<{ target: T; schedule: IrregularBudgetSchedule }>, today: string) {
  const todayTime = utcDay(today);
  if (!Number.isFinite(todayTime) || isoDay(todayTime) !== today) throw new Error('Use a valid reporting date.');
  const currentMonth = budgetMonth(today.slice(0, 7));
  const byMonth = new Map<string, IrregularBudgetTimelineEntry<T>[]>();
  for (const { target, schedule } of targets) {
    const dueMonth = budgetMonth(schedule.dueMonth);
    if (dueMonth < currentMonth) continue;
    const { end } = budgetMonthRange(dueMonth);
    const dueOn = schedule.dueDate ?? end;
    const dueTime = utcDay(dueOn);
    if (!Number.isFinite(dueTime) || isoDay(dueTime) !== dueOn || dueOn < dueMonth || dueOn > end) {
      throw new Error('An irregular target has a due date outside its month.');
    }
    if (dueOn < today) continue;
    const { months } = describeIrregularBudget(schedule);
    for (let offset = Math.max(0, monthIndex(currentMonth) - monthIndex(schedule.startMonth)); offset < months; offset++) {
      const month = shiftBudgetMonth(schedule.startMonth, offset);
      const period = irregularBudgetMonth(schedule, month)!;
      if (!period.due && period.setAsideCents === 0) continue;
      const items = byMonth.get(month) ?? [];
      items.push({ target, dueOn, exactDay: schedule.dueDate != null, setAsideCents: period.setAsideCents,
        expenseCents: period.due ? schedule.targetCents : null });
      byMonth.set(month, items);
    }
  }
  return [...byMonth].sort(([first], [second]) => first.localeCompare(second)).map(([month, entries]) => {
    entries.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
    const totals = budgetGroupTotals(entries.map(({ expenseCents, setAsideCents }) => ({
      plannedCents: expenseCents, spentCents: expenseCents === null ? setAsideCents : 0,
    })));
    return { month, entries, hasExpenses: totals.hasPlans, expenseCents: totals.plannedCents, reserveCents: totals.spentCents };
  });
}

/** Reviews a declared balance without counting the opening amount or this month's plan again. */
export function reviewIrregularBudgetFunding(target: IrregularBudgetSchedule, input: {
  today: string;
  setAsideCents: number;
  dueDate?: string;
}) {
  describeIrregularBudget(target);
  const { start: dueMonth, end } = budgetMonthRange(target.dueMonth);
  const deadline = input.dueDate ?? target.dueDate ?? end;
  const todayTime = utcDay(input.today);
  if (!Number.isFinite(todayTime) || isoDay(todayTime) !== input.today ||
      !/^\d{4}-\d{2}-\d{2}$/.test(deadline) || deadline < dueMonth || deadline > end ||
      !Number.isSafeInteger(input.setAsideCents) || input.setAsideCents < 0) return null;

  const remainingCents = Math.max(0, target.targetCents - input.setAsideCents);
  if (deadline < input.today) return { deadline, remainingCents, plan: null };

  const currentMonth = budgetMonth(input.today.slice(0, 7));
  const original = irregularBudgetMonth(target, currentMonth);
  // Only count original installments after this month. The declared balance
  // may already include some or all of the installment for the current month.
  const scheduledAfterThisMonthCents = original?.remainingToScheduleCents ?? (target.targetCents - target.openingCents);
  const startMonth = currentMonth < target.startMonth ? budgetMonth(target.startMonth) : currentMonth;
  const adjusted = describeIrregularBudget({ ...target, startMonth, openingCents: target.targetCents - remainingCents });
  return { deadline, remainingCents, plan: {
    ...adjusted, startMonth, shortfallCents: Math.max(0, remainingCents - scheduledAfterThisMonthCents),
  } };
}

/** Compare personal cash with the target gap, using only dated opportunities
 * in the remaining cycle. The calculator describes personal funding and does
 * not add to the shared expense commitment. */
export function planIrregularBudgetRefill(target: IrregularBudgetSchedule, {
  today, heldCents, availableNowCents, monthlyLimitCents,
}: { today: string; heldCents: number; availableNowCents: number; monthlyLimitCents: number | null }) {
  if (!Number.isSafeInteger(availableNowCents) || availableNowCents < 0 ||
    (monthlyLimitCents !== null && (!Number.isSafeInteger(monthlyLimitCents) || monthlyLimitCents < 0))) return null;
  let funding: ReturnType<typeof reviewIrregularBudgetFunding>;
  try {
    funding = reviewIrregularBudgetFunding(target, { today, setAsideCents: heldCents });
  } catch {
    return null;
  }
  if (!funding?.plan) return null;

  const gapCents = funding.remainingCents;
  const todayCents = Math.min(gapCents, availableNowCents);
  const afterToday = BigInt(gapCents - todayCents);
  const dueMonth = budgetMonth(target.dueMonth);
  const firstLater = Math.max(monthIndex(funding.plan.startMonth), monthIndex(today.slice(0, 7)) + 1);
  const laterMonths = Math.max(0, monthIndex(dueMonth) - firstLater + 1);
  const laterCapacity = laterMonths === 0 ? 0n
    : monthlyLimitCents === null ? afterToday : BigInt(monthlyLimitCents) * BigInt(laterMonths);
  const laterTotal = laterCapacity < afterToday ? laterCapacity : afterToday;

  const installments: { date: string; cents: number }[] = [];
  if (laterTotal > 0n) {
    const count = BigInt(laterMonths);
    const base = Number(laterTotal / count);
    const extra = Number(laterTotal % count);
    for (let index = 0; index < laterMonths; index++) {
      const cents = base + Number(index < extra);
      if (!cents) break;
      const date = index === laterMonths - 1 ? funding.deadline
        : budgetMonthRange(shiftBudgetMonth(dueMonth, index + 1 - laterMonths)).end;
      installments.push({ date, cents });
    }
  }

  return {
    deadline: funding.deadline, gapCents, todayCents, installments,
    unusedNowCents: availableNowCents - todayCents,
    shortfallCents: Number(afterToday - laterTotal),
  };
}

export type FlexibleRoomRow = {
  bucket: BudgetBucket;
  plannedCents: number | null;
  spentCents: number;
  irregularCommitmentCents?: number;
};

/**
 * Pool flexible actuals, including eligible categories without limits and
 * uncategorized outflows. Fixed/irregular activity first reduces the reserve,
 * then affects cap headroom once. A due bill takes the place of its set-aside.
 * Net credits on a funded category stay available to that category. Keep
 * the credit portion visible without adding it twice to the reserve.
 */
export function budgetFlexibleRoom(
  capCents: number | null,
  rows: readonly FlexibleRoomRow[],
  uncategorizedCents = 0,
) {
  if ((capCents !== null && (!Number.isSafeInteger(capCents) || capCents < 0)) ||
      !Number.isSafeInteger(uncategorizedCents)) return null;
  let flexSpent = BigInt(uncategorizedCents);
  let flexPlanned = 0n;
  let capSpent = flexSpent;
  let fixedReserve = 0n;
  let irregularReserve = 0n;
  let fixedReserveCredit = 0n;
  let irregularReserveCredit = 0n;
  let hasFlexPlan = false;

  for (const row of rows) {
    const planned = row.plannedCents ?? 0;
    const irregular = row.irregularCommitmentCents ?? 0;
    if (!Number.isSafeInteger(planned) || planned < 0 || !Number.isSafeInteger(irregular) || irregular < 0 ||
        !Number.isSafeInteger(row.spentCents)) return null;
    const spent = BigInt(row.spentCents);
    capSpent += spent;
    if (row.bucket === 'flexible') {
      flexSpent += spent;
      flexPlanned += BigInt(planned);
      hasFlexPlan ||= row.plannedCents !== null;
    } else {
      const commitment = BigInt(Math.max(planned, irregular));
      const remaining = commitment > 0n && commitment > spent ? commitment - spent : 0n;
      const credit = remaining > commitment ? remaining - commitment : 0n;
      if (row.bucket === 'fixed') {
        fixedReserve += remaining;
        fixedReserveCredit += credit;
      } else {
        irregularReserve += remaining;
        irregularReserveCredit += credit;
      }
    }
  }

  const availableFromPlans = hasFlexPlan ? flexPlanned - flexSpent : null;
  const availableFromCap = capCents === null ? null : BigInt(capCents) - capSpent - fixedReserve - irregularReserve;
  const result = {
    flexiblePlannedCents: hasFlexPlan ? Number(flexPlanned) : null,
    flexibleSpentCents: Number(flexSpent),
    fixedReserveCents: Number(fixedReserve),
    irregularReserveCents: Number(irregularReserve),
    fixedReserveCreditCents: Number(fixedReserveCredit),
    irregularReserveCreditCents: Number(irregularReserveCredit),
    planRemainingCents: availableFromPlans === null ? null : Number(availableFromPlans),
    capRemainingCents: availableFromCap === null ? null : Number(availableFromCap),
    remainingCents: availableFromPlans === null ? (availableFromCap === null ? null : Number(availableFromCap))
      : Number(availableFromCap !== null && availableFromCap < availableFromPlans ? availableFromCap : availableFromPlans),
  };

  return Object.values(result).every((value) => value === null || Number.isSafeInteger(value)) ? result : null;
}

/** Describe the limit that actually constrains the headline and its graphic. */
export function budgetHeadline(
  room: ReturnType<typeof budgetFlexibleRoom>,
  cap: BudgetProgress,
  categories: BudgetProgress,
) {
  if (!room) return null;
  const capBinds = room.capRemainingCents !== null &&
    (room.planRemainingCents === null || room.capRemainingCents <= room.planRemainingCents);
  const basis = capBinds ? 'cap' : room.planRemainingCents !== null ? 'flexible' : 'category';
  if (basis === 'category' && categories.status === 'unplanned') return null;

  const limitCents = basis === 'cap' ? cap.plannedCents : basis === 'flexible' ? room.flexiblePlannedCents! : categories.plannedCents;
  const postedCents = basis === 'cap' ? cap.spentCents : basis === 'flexible' ? room.flexibleSpentCents : categories.spentCents;
  const fixedCents = basis === 'cap' ? room.fixedReserveCents : 0;
  const irregularCents = basis === 'cap' ? room.irregularReserveCents : 0;
  const remainingCents = basis === 'category' ? categories.remainingCents : room.remainingCents!;
  const creditsCents = Math.max(0, -postedCents);
  const chartLimitCents = limitCents + creditsCents;
  const chartTotalCents = Math.max(0, postedCents) + fixedCents + irregularCents + Math.max(0, remainingCents);
  if (![remainingCents, chartLimitCents, chartTotalCents].every(Number.isSafeInteger)) return null;
  return { basis, limitCents, postedCents, fixedCents, irregularCents, remainingCents, chartLimitCents, chartTotalCents } as const;
}

/** Overview and Budget must show the same available amount. Limits count only
 * eligible categories. The overall cap also sees unplanned and uncategorized
 * outflows, and any unpaid fixed and irregular commitments take priority. */
export function monthlyBudget<
  Plan extends { category_id: string; month: string; planned_cents: number; bucket_type: MonthlyBudgetBucket },
  Target extends { category_id: string; start_month: string; due_month: string; target_cents: number; opening_cents: number },
  Entry extends { id: string; amountCents: number },
>({ month, capCents, eligible, plans, targets, activity }: {
  month: string;
  capCents: number | null;
  eligible: ReadonlySet<string>;
  plans: readonly Plan[];
  targets: readonly Target[];
  activity: readonly Entry[];
}) {
  try {
    const limits = new Map(plans.filter((plan) => plan.month === month && eligible.has(plan.category_id))
      .map((plan) => [plan.category_id, plan]));
    const spending = new Map(activity.map((row) => [row.id, row]));
    const active = new Map(targets.filter((target) => eligible.has(target.category_id) &&
      target.start_month <= month && target.due_month >= month).map((target) => [target.category_id, target]));

    const rows = new Map([...eligible].flatMap((id) => {
      const plan = limits.get(id);
      const entry = spending.get(id);
      const target = active.get(id);
      if (!plan && !entry && !target) return [];
      const irregular = target ? irregularBudgetMonth({
        startMonth: target.start_month, dueMonth: target.due_month,
        targetCents: target.target_cents, openingCents: target.opening_cents,
      }, month) : null;
      const bucket: BudgetBucket = irregular ? 'irregular' : plan?.bucket_type ?? 'flexible';
      const progress = budgetProgress(plan?.planned_cents, entry?.amountCents ?? 0);
      return [[id, { plan, entry, target, irregular, bucket, progress }] as const];
    }));
    const all = [...rows.values()];
    const total = budgetTotal(all.flatMap(({ plan, progress }) => plan ? [progress] : []));
    const cap = budgetFlexProgress(capCents, activity, eligible);
    const room = budgetFlexibleRoom(capCents, all.map(({ bucket, plan, progress, irregular }) => ({
      bucket,
      plannedCents: plan?.planned_cents ?? null,
      spentCents: progress.spentCents,
      irregularCommitmentCents: irregular?.commitmentCents,
    })), spending.get('uncategorized')?.amountCents ?? 0);
    const headline = budgetHeadline(room, cap, total);
    const irregularCents = active.size ? budgetCents(all.reduce((sum, row) => sum + BigInt(row.irregular?.commitmentCents ?? 0), 0n)) : undefined;
    const unplannedCents = budgetCents(BigInt(cap.spentCents) - BigInt(total.spentCents));
    return { rows, limits, active, total, cap, room, headline, irregularCents, unplannedCents };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

/** Consume the same eligible, posted USD breakdown the monthly budget uses. */
export function flexibleBudgetActivity<Entry>(
  activity: readonly { id: string; transactions: readonly Entry[] }[],
  rows: ReadonlyMap<string, { bucket: BudgetBucket }>,
): Entry[] {
  return activity.flatMap((row) => row.id === 'uncategorized' || rows.get(row.id)?.bucket === 'flexible' ? row.transactions : []);
}

const DAY_MS = 86_400_000;
const utcDay = (value: string) => Date.parse(`${value}T00:00:00Z`);
const isoDay = (millis: number) => new Date(millis).toISOString().slice(0, 10);

/** Spread the binding flexible room across the household's remaining calendar
 * days. The comparison uses the same plan before any posted activity. */
export function budgetDailyAllowance(month: string, today: string, roomCents: number | null, plannedRoomCents: number | null) {
  const { start, end } = budgetMonthRange(month);
  const day = utcDay(today);
  if (roomCents === null || !Number.isSafeInteger(roomCents) || !Number.isFinite(day) ||
      isoDay(day) !== today || today < start || today > end) return null;
  const endDay = utcDay(end);
  const daysLeft = (endDay - day) / DAY_MS + 1;
  const monthDays = (endDay - utcDay(start)) / DAY_MS + 1;
  const dailyCents = Number(BigInt(Math.max(0, roomCents)) / BigInt(daysLeft));
  const plannedDailyCents = plannedRoomCents === null || !Number.isSafeInteger(plannedRoomCents)
    ? null : Number(BigInt(Math.max(0, plannedRoomCents)) / BigInt(monthDays));
  return { daysLeft, dailyCents, plannedDailyCents };
}

/** Compare a single hypothetical expense using the posted USD budget model. */
export function previewBudgetPurchase(
  input: Parameters<typeof monthlyBudget>[0], today: string, categoryId: string, amountCents: number,
) {
  const day = utcDay(today);
  if (!Number.isFinite(day) || isoDay(day) !== today || input.month !== `${today.slice(0, 7)}-01` || !input.eligible.has(categoryId) ||
      !Number.isSafeInteger(amountCents) || amountCents <= 0) return null;

  const before = monthlyBudget(input);
  if (!before?.room) return null;
  const row = before.rows.get(categoryId);
  const spentCents = row?.progress.spentCents ?? 0;
  const projectedCents = spentCents + amountCents;
  if (!Number.isSafeInteger(projectedCents)) return null;

  // Apply one extra expense to the net category amount without constructing
  // a ledger record or changing the eligible category and reserve rules.
  const after = monthlyBudget({
    ...input,
    activity: [...input.activity.filter(({ id }) => id !== categoryId), { id: categoryId, amountCents: projectedCents }],
  });
  const projected = after?.rows.get(categoryId);
  if (!after?.room || !projected) return null;

  function comparison(category: BudgetProgress, roomCents: number | null) {
    return {
      category,
      roomCents,
      daily: budgetDailyAllowance(input.month, today, roomCents, null),
    };
  }

  return {
    before: comparison(row?.progress ?? budgetProgress(null, 0), before.room.remainingCents),
    after: comparison(projected.progress, after.room.remainingCents),
  };
}

function roundedShare(cents: bigint, numerator: number, denominator: number): bigint {
  const divisor = BigInt(denominator);
  return (cents * BigInt(numerator) + divisor / 2n) / divisor;
}

export function flexiblePaceLimit(room: ReturnType<typeof budgetFlexibleRoom>): number | null {
  if (room?.remainingCents == null) return null;
  const available = BigInt(room.flexibleSpentCents) + BigInt(room.remainingCents);
  if (available <= 0n) return 0;
  return available <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(available) : null;
}

/** Monday–Sunday calendar weeks, clipped to this month. Differences between
 * cumulative allocations preserve every cent across partial weeks. */
export function weeklyBudgetPace<Entry extends { date: string; amount_cents: number }>(
  month: string, through: string, limitCents: number | null, activity: readonly Entry[],
) {
  const range = budgetMonthRange(month);
  const startOfMonth = utcDay(range.start);
  const endOfMonth = utcDay(range.end);
  const throughDay = utcDay(through);
  const today = Math.min(throughDay, endOfMonth);
  const monthDays = (endOfMonth - startOfMonth) / DAY_MS + 1;
  if (!Number.isFinite(today) || isoDay(throughDay) !== through ||
      (limitCents !== null && (!Number.isSafeInteger(limitCents) || limitCents < 0))) return null;
  const weeks = [];
  for (let from = startOfMonth; from <= endOfMonth; ) {
    const weekday = (new Date(from).getUTCDay() + 6) % 7;
    const to = Math.min(endOfMonth, from + (6 - weekday) * DAY_MS);
    const start = isoDay(from);
    const end = isoDay(to);
    const daysBefore = (from - startOfMonth) / DAY_MS;
    const days = (to - from) / DAY_MS + 1;
    const elapsed = Math.max(0, (Math.min(to, today) - from) / DAY_MS + 1);
    const cutoff = isoDay(Math.min(to, today));
    const transactions = elapsed > 0 ? activity.filter((entry) => entry.date >= start && entry.date <= cutoff)
      .sort((left, right) => right.date.localeCompare(left.date)) : [];

    try {
      const spent = transactions.reduce((sum, entry) => sum - budgetInteger(entry.amount_cents), 0n);
      const allowance = limitCents === null ? null : BigInt(limitCents);
      const before = allowance === null ? 0n : roundedShare(allowance, daysBefore, monthDays);
      const target = allowance === null ? null : roundedShare(allowance, daysBefore + days, monthDays) - before;
      const toDate = allowance === null ? null : roundedShare(allowance, daysBefore + elapsed, monthDays) - before;
      weeks.push({ start, end, days, elapsed, transactions, spentCents: budgetCents(spent),
        targetCents: target === null ? null : budgetCents(target),
        throughCents: toDate === null ? null : budgetCents(toDate),
        remainingCents: target === null ? null : budgetCents(target - spent) });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return null;
    }
    from = to + DAY_MS;
  }
  return weeks;
}

/** The proposed shared cap uses plans only. A viewer's posted activity never
 * increases or reduces the amount saved from this calculator. */
export function monthlyCapFromWeeklyTarget(
  month: string, weeklyCents: number,
  rows: ReadonlyArray<Pick<FlexibleRoomRow, 'bucket' | 'plannedCents' | 'irregularCommitmentCents'>>,
) {
  if (!Number.isSafeInteger(weeklyCents) || weeklyCents < 0) return null;
  const range = budgetMonthRange(month);
  const monthDays = (utcDay(range.end) - utcDay(range.start)) / DAY_MS + 1;
  try {
    let fixed = 0n;
    let irregular = 0n;
    for (const row of rows) {
      if (row.bucket === 'flexible') continue;
      const planned = budgetInteger(row.plannedCents ?? 0);
      const target = budgetInteger(row.irregularCommitmentCents ?? 0);
      if (planned < 0n || target < 0n) return null;
      if (row.bucket === 'fixed') fixed += planned;
      else irregular += planned > target ? planned : target;
    }
    const flexible = roundedShare(BigInt(weeklyCents), monthDays, 7);
    return { monthDays, flexibleCents: budgetCents(flexible), fixedCents: budgetCents(fixed),
      irregularCents: budgetCents(irregular), capCents: budgetCents(flexible + fixed + irregular) };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

type WeeklyReviewEntry = { date: string; amount_cents: number };
type WeeklyReviewCap = { cap_cents: number; updated_at: string };

export function weeklyReviewBasis({ month, today, cap, summary, activity }: {
  month: string;
  today: string;
  cap: WeeklyReviewCap | null;
  summary: Pick<NonNullable<ReturnType<typeof monthlyBudget>>, 'rows' | 'cap'>;
  activity: readonly { id: string; amountCents: number; transactions: readonly WeeklyReviewEntry[] }[];
}) {
  return {
    month, today, capCents: cap?.cap_cents ?? null, capRevision: cap?.updated_at ?? null,
    postedCents: summary.cap.spentCents,
    rows: [...summary.rows.values()].map(({ bucket, plan, progress, irregular }) => ({
      bucket, plannedCents: plan?.planned_cents ?? null, spentCents: progress.spentCents,
      irregularCommitmentCents: irregular?.commitmentCents,
    })),
    flexibleActivity: flexibleBudgetActivity(activity, summary.rows),
    uncategorizedCents: activity.find(({ id }) => id === 'uncategorized')?.amountCents ?? 0,
  };
}

export type WeeklyReviewBasis = ReturnType<typeof weeklyReviewBasis>;

/** The reviewed effect can use visible posted activity. The shared cap itself
 * still comes only from the entered weekly target and planned commitments. */
export function reviewWeeklyBudgetTarget(basis: WeeklyReviewBasis, weekStart: string, weeklyCents: number) {
  const { month, today, rows, uncategorizedCents } = basis;
  const proposal = monthlyCapFromWeeklyTarget(month, weeklyCents, rows);
  if (!proposal) return null;
  const room = budgetFlexibleRoom(proposal.capCents, rows, uncategorizedCents);
  const flexibleLimitCents = flexiblePaceLimit(room);
  if (!room || flexibleLimitCents === null) return null;
  const week = weeklyBudgetPace(month, today, flexibleLimitCents, basis.flexibleActivity)
    ?.find(({ start }) => start === weekStart);
  if (!week || week.targetCents === null || room.capRemainingCents === null) return null;
  const limiter = room.planRemainingCents === null || room.capRemainingCents < room.planRemainingCents ? 'cap'
    : room.capRemainingCents > room.planRemainingCents ? 'categories' : 'both';
  const range = budgetMonthRange(month);
  return {
    month, weeklyCents, proposal, limiter,
    capCents: basis.capCents, capRevision: basis.capRevision,
    postedThrough: today < range.start ? null : today < range.end ? today : range.end,
    postedCents: basis.postedCents, flexiblePostedCents: room.flexibleSpentCents,
    flexiblePlannedCents: room.flexiblePlannedCents,
    flexibleLimitCents, flexibleRemainingCents: room.remainingCents,
    fixedReserveCents: room.fixedReserveCents, irregularReserveCents: room.irregularReserveCents,
    week: { start: week.start, end: week.end, days: week.days, spentCents: week.spentCents, allowanceCents: week.targetCents },
  } as const;
}

export type WeeklyBudgetReview = NonNullable<ReturnType<typeof reviewWeeklyBudgetTarget>>;

/** Compare the scalar review values independently of transaction order or names. */
export function sameWeeklyBudgetReview(before: WeeklyBudgetReview, after: WeeklyBudgetReview): boolean {
  return JSON.stringify(before) === JSON.stringify(after);
}

export type BudgetReminderKind = 'budget-funding-due' | 'budget-expense-due';

export type BudgetReminderTarget = {
  targetId: string;
  categoryId: string;
  dueOn: string;
};

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function parseBudgetReminderTarget(input: { targetId?: unknown; categoryId?: unknown; dueOn?: unknown }): BudgetReminderTarget | null {
  const { targetId, categoryId, dueOn } = input;
  if (typeof targetId !== 'string' || !uuid.test(targetId) ||
      typeof categoryId !== 'string' || !uuid.test(categoryId) ||
      typeof dueOn !== 'string' || !/^(?:19\d\d|[2-9]\d{3})-\d\d-\d\d$/.test(dueOn)) return null;
  const time = Date.parse(dueOn);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== dueOn) return null;
  return { targetId: targetId.toLowerCase(), categoryId: categoryId.toLowerCase(), dueOn };
}

export function resolveBudgetReminderTarget(
  link: BudgetReminderTarget, householdId: string, targets: readonly BudgetIrregularTargetRow[], eligibleIds: ReadonlySet<string>,
): BudgetIrregularTargetRow | undefined {
  return targets.find((target) => target.id === link.targetId && target.household_id === householdId &&
    target.category_id === link.categoryId && eligibleIds.has(target.category_id) &&
    (target.due_date ?? budgetMonthRange(target.due_month).end) === link.dueOn);
}
