export type GoalLocation = 'local' | 'synced';

export function initialGoalLocation({ selected, syncLoading, syncAvailable, syncedCount, hasLocalPlan }: {
  selected?: string;
  syncLoading: boolean;
  syncAvailable: boolean;
  syncedCount: number;
  hasLocalPlan: boolean;
}): GoalLocation | null {
  if (selected === 'synced' || selected === 'local') return selected;
  if (syncLoading) return null;
  if (!syncAvailable || (hasLocalPlan && syncedCount === 0)) return 'local';
  return 'synced';
}

/** Rounding must never make an unfinished goal look fully funded. */
export function savingsProgressLabel(progress: number) {
  if (progress <= 0) return '0%';
  if (progress < 0.01) return '<1%';
  return progress >= 1 ? '100%' : `${Math.min(99, Math.round(progress * 100))}%`;
}
