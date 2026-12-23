import type { AccountRow } from '@mintea/core';
import type { QueryClient } from '@tanstack/react-query';

export type ActivityScope = { viewerId: string; householdId: string; revision: number; sessionScope: object };
type RecordedEntry = { id: string; accountId: string; destinationAccountId?: string };
export type RecordedActivityOutcome = ActivityScope & { entry?: RecordedEntry; completedAt?: number };

export function recordedActivityBalanceNote(account: Pick<AccountRow, 'is_manual' | 'visibility'>, transfer: boolean) {
  if (transfer) return 'No money moved in Mintea. The account balances stay as they were.';
  if (!account.is_manual) return 'Your bank updates the balance. Check for a duplicate when this account syncs.';
  return account.visibility === 'family' ? 'This entry leaves the shared balance unchanged.'
    : 'This entry leaves your balance unchanged.';
}

// The route carries only the token. The originating list and composer share its in-memory cache entry.
export const recordedActivityKey = (token: string | null) => ['recorded-activity-outcome', token] as const;

export function sameActivityScope(outcome: ActivityScope, scope: ActivityScope) {
  return outcome.viewerId === scope.viewerId && outcome.householdId === scope.householdId &&
    outcome.revision === scope.revision && outcome.sessionScope === scope.sessionScope;
}

export function deliverRecordedActivity(
  cache: QueryClient, token: string, scope: ActivityScope, entry: RecordedEntry, completedAt = Date.now(),
) {
  const key = recordedActivityKey(token);
  const origin = cache.getQueryData<RecordedActivityOutcome>(key);
  if (!origin || origin.entry || !sameActivityScope(origin, scope)) return false;
  cache.setQueryData<RecordedActivityOutcome>(key, { ...origin, entry, completedAt });
  return true;
}
