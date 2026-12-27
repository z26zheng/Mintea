import { formatMoney } from '@mintea/core';

/** Spending is stored as a positive outflow. Show refunds as money coming back,
 * keeping the signed cent value for comparisons and cash-flow calculations. */
export function spendingDisplay(netCents: number, currency: string) {
  const valid = Number.isSafeInteger(netCents);
  const credit = valid && netCents < 0;
  const label = credit ? 'Net credit' : 'Net spending';
  const amount = valid
    ? formatMoney(Math.abs(netCents), { currency, signDisplay: credit ? 'always' : 'auto' })
    : 'Out of range';
  return { label, amount, credit, valid };
}

/** Small movements and comparisons across zero read more clearly in currency. */
export function reportChangeDisplay(deltaCents: number, ratio: number | null, currency: string): string | null {
  if (!Number.isSafeInteger(deltaCents)) return null;
  if (deltaCents === 0) return 'No change';
  const direction = deltaCents > 0 ? 'more' : 'less';
  const magnitude = ratio === null ? 0 : Math.abs(ratio);
  const change = magnitude < 0.01 || magnitude >= 100 || !Number.isFinite(magnitude)
    ? formatMoney(Math.abs(deltaCents), { currency })
    : `${Math.round(magnitude * 1000) / 10}%`;
  return `${change} ${direction}`;
}
