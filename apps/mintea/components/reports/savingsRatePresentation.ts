import type { PeriodSummary } from '@mintea/core';

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });

export function displayableSavingsRate(period: PeriodSummary): number | null {
  return Number.isSafeInteger(period.netCents) && Number.isSafeInteger(period.incomeCents) && period.incomeCents > 0 &&
    period.savingsRate !== null && Number.isFinite(period.savingsRate) ? period.savingsRate : null;
}

/** Show the full calculation when the outflow exceeds the period's entire positive net income. */
export function savingsRateNeedsContext(period: PeriodSummary) {
  return displayableSavingsRate(period) !== null && period.netCents < -period.incomeCents;
}

export function formatSavingsRate(rate: number) {
  return percentage.format(rate);
}
