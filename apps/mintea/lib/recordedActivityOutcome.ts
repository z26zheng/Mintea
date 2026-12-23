import type { QueryClient } from '@tanstack/react-query';

type ActivityScope = { viewerId: string; householdId: string; revision: number; sessionScope: object };
type RecordedEntry = { id: string; accountId: string; isTransfer: boolean };
export type RecordedActivityOutcome = ActivityScope & { entry?: RecordedEntry };

// The route carries only the token. The originating list and composer share its in-memory cache entry.
export const recordedActivityKey = (token: string | null) => ['recorded-activity-outcome', token] as const;

export function sameActivityScope(outcome: RecordedActivityOutcome, scope: ActivityScope) {
  return outcome.viewerId === scope.viewerId && outcome.householdId === scope.householdId &&
    outcome.revision === scope.revision && outcome.sessionScope === scope.sessionScope;
}

export function deliverRecordedActivity(cache: QueryClient, token: string, scope: ActivityScope, entry: RecordedEntry) {
  const key = recordedActivityKey(token);
  const origin = cache.getQueryData<RecordedActivityOutcome>(key);
  if (!origin || origin.entry || !sameActivityScope(origin, scope)) return false;
  cache.setQueryData<RecordedActivityOutcome>(key, { ...origin, entry });
  return true;
}
