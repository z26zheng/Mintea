import type { BalanceHistoryChange, BalanceSnapshot } from '@mintea/core';

/** A saved number can be replaced only by explicitly choosing its date.
 * A row already saved by a retry is complete. A third value needs a new review. */
export function reviewSnapshots(
  changes: readonly BalanceHistoryChange[],
  current: readonly BalanceSnapshot[],
  replacements: ReadonlySet<string>,
) {
  const recorded = new Map(current.map(({ date, balanceCents }) => [date, balanceCents]));
  const rows = changes.map((change) => {
    const { date, balanceCents, expectedBalanceCents } = change;
    const latest = recorded.get(date) ?? null;
    const state = latest === balanceCents ? 'recorded' : latest !== expectedBalanceCents ? 'stale'
      : latest === null ? 'new' : replacements.has(date) ? 'replace' : 'keep';
    return { change, state, latest } as const;
  });
  const different = rows.filter(({ state }) => state === 'replace' || state === 'keep');
  const selected = rows.filter(({ state }) => state === 'new' || state === 'replace');
  const stale = rows.some(({ state }) => state === 'stale');
  const added = selected.filter(({ state }) => state === 'new').length;
  return {
    rows, different, stale, added, selected,
    replaced: selected.length - added,
    recorded: rows.filter(({ state }) => state === 'recorded').length,
    changes: stale ? [] : selected.map(({ change }) => change),
  };
}

export function chooseSnapshotDate(selected: ReadonlySet<string>, date: string, replace: boolean) {
  const next = new Set(selected);
  if (replace) next.add(date);
  else next.delete(date);
  return next;
}
