type Outcome = { status: string; interestCents: number; payments: readonly unknown[] };
type Strategy = 'Avalanche' | 'Snowball';

export function totalEnteredMinimums(minimums: readonly (number | null)[]): number | null {
  if (minimums.length < 2 || minimums.some((amount) => amount === null)) return null;
  const total = minimums.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
  return Number.isSafeInteger(total) ? total : null;
}

/** Compare final costs and durations only when both strategies pay off the debt. */
export function compareCompletedPayoffs(avalanche: Outcome, snowball: Outcome) {
  if (avalanche.status !== 'paid' || snowball.status !== 'paid') return null;

  function measure(difference: number): { strategy: Strategy; difference: number } | null {
    if (difference === 0) return null;
    return { strategy: difference > 0 ? 'Avalanche' : 'Snowball', difference: Math.abs(difference) };
  }

  return {
    interest: measure(snowball.interestCents - avalanche.interestCents),
    time: measure(snowball.payments.length - avalanche.payments.length),
  };
}
