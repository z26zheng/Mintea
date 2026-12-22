import { isValidIsoDate, isValidTimeZone, toIsoDateInTimeZone } from './dates';
import { isPlanningAmount, type SavingsGoal } from './planning';
import type { SavingsContributionRow } from '../types/database';

export function savingsBudgetMonthOffset(month: string, today: string): number | null {
  if (!isValidIsoDate(month) || !month.endsWith('-01') || !isValidIsoDate(today) || month < today.slice(0, 7) + '-01') return null;
  return (Number(month.slice(0, 4)) - Number(today.slice(0, 4))) * 12 +
    Number(month.slice(5, 7)) - Number(today.slice(5, 7));
}

/** The manual goal journal is separate from ledger transfers and starting balances. */
export function recordedSavingsForBudget(
  entries: readonly SavingsContributionRow[], goalId: string, month: string, today: string, timezone: string,
): number | null {
  if (savingsBudgetMonthOffset(month, today) !== 0 || !isValidTimeZone(timezone)) return null;
  const seen = new Set<string>();
  let total = 0n;
  for (const entry of entries) {
    const timestamp = new Date(entry.created_at);
    if (!entry.id || seen.has(entry.id) || entry.goal_id !== goalId || !Number.isSafeInteger(entry.amount_cents) ||
        entry.amount_cents <= 0 || !Number.isFinite(timestamp.valueOf())) return null;
    seen.add(entry.id);
    const day = toIsoDateInTimeZone(timestamp, timezone);
    if (day >= month && day <= today) total += BigInt(entry.amount_cents);
  }
  const cents = Number(total);
  return Number.isSafeInteger(cents) ? cents : null;
}

type SavingsBudgetGoal = Pick<SavingsGoal, 'targetCents' | 'savedCents' | 'monthlyCents'>;

/** The future projection starts next month. Existing progress is included once. */
export function savingsBudgetAllocation(
  goal: SavingsBudgetGoal, monthsAhead: number, contributedCents: number | null,
  recordedCents: number | null = null,
) {
  const { targetCents, savedCents, monthlyCents } = goal;
  if (!isPlanningAmount(targetCents) || targetCents <= 0 || !isPlanningAmount(savedCents) ||
      !isPlanningAmount(monthlyCents) || !Number.isSafeInteger(monthsAhead) || monthsAhead < 0) return null;
  if (monthsAhead > 0) {
    if (contributedCents !== null || recordedCents !== null) return null;
    const gap = BigInt(Math.max(0, targetCents - savedCents));
    const projected = BigInt(monthlyCents) * BigInt(monthsAhead - 1);
    const plannedCents = Math.min(monthlyCents, Number(gap > projected ? gap - projected : 0n));
    return { plannedCents, creditedCents: 0, remainingCents: plannedCents };
  }
  if (contributedCents === null || !isPlanningAmount(contributedCents) || contributedCents > savedCents) return null;
  // A withdrawal may reduce a journaled contribution, never turn part of an
  // opening balance into additional progress for this month.
  if (recordedCents !== null && (!Number.isSafeInteger(recordedCents) || contributedCents > recordedCents)) return null;
  const beforeContributions = savedCents - contributedCents;
  const plannedCents = Math.min(monthlyCents, Math.max(0, targetCents - beforeContributions));
  const creditedCents = Math.min(plannedCents, contributedCents);
  return { plannedCents, creditedCents, remainingCents: plannedCents - creditedCents };
}

type SavingsBudgetAllocation = NonNullable<ReturnType<typeof savingsBudgetAllocation>>;

export function savingsBudgetTotals(
  allocations: readonly SavingsBudgetAllocation[], budgetRoomCents: number | null, availableCashCents: number | null,
) {
  if (!allocations.length ||
      (budgetRoomCents !== null && !Number.isSafeInteger(budgetRoomCents)) ||
      (availableCashCents !== null && !Number.isSafeInteger(availableCashCents))) return null;
  let planned = 0n;
  let credited = 0n;
  let remaining = 0n;
  for (const allocation of allocations) {
    if (!isPlanningAmount(allocation.plannedCents) || !isPlanningAmount(allocation.creditedCents) ||
        !isPlanningAmount(allocation.remainingCents) || allocation.creditedCents + allocation.remainingCents !== allocation.plannedCents) return null;
    planned += BigInt(allocation.plannedCents);
    credited += BigInt(allocation.creditedCents);
    remaining += BigInt(allocation.remainingCents);
  }
  const result = {
    plannedCents: Number(planned), creditedCents: Number(credited), remainingCents: Number(remaining),
    roomAfterCents: budgetRoomCents === null ? null : Number(BigInt(budgetRoomCents) - remaining),
    cashAfterCents: availableCashCents === null ? null : Number(BigInt(availableCashCents) - remaining),
  };
  return Object.values(result).every((value) => value === null || Number.isSafeInteger(value)) ? result : null;
}
