import type { AccountRow, ActivitySearchSettings, DateRange, SavedActivitySearch } from '@mintea/core';
import type { QueryClient } from '@tanstack/react-query';
import type { LedgerAmountRange } from '../components/transactionPresentation';
import type { createAccountAccessMonitor } from './accountAccess';

export type ActivityScope = { viewerId: string; householdId: string; revision: number; sessionScope: object };
type RecordedEntry = { id: string; accountId: string; destinationAccountId?: string };
export type RecordedActivityOutcome = ActivityScope & { entry?: RecordedEntry; completedAt?: number };

export type ActivityFilterState = Pick<ActivitySearchSettings, 'scope' | 'attributedToMe' | 'direction' | 'period'> & {
  accounts: string[];
  merchants: string[];
  categories: string[];
  tags: string[];
  customRange: DateRange | null;
  amount: LedgerAmountRange;
};

type SetupMonitor = Pick<ReturnType<typeof createAccountAccessMonitor<unknown>>, 'getSnapshot' | 'verifiedAccountAdded'>;
type ActivityAccountSetup = {
  token: string;
  scope: ActivityScope;
  routeKey: string;
  linkedKey: string;
  filters: ActivityFilterState;
  searchInput: string;
  savedSearch?: SavedActivitySearch & { settings: ActivitySearchSettings };
  accountId?: string;
  recorded?: { entry: RecordedEntry; completedAt: number };
};

// A verified account addition rotates the query cache and remounts Activity.
// Carry just this route's search across that change, with no data in the URL.
export const activityAccountSetups = new WeakMap<SetupMonitor, ActivityAccountSetup>();

export function confirmActivityAccountSetup(monitor: SetupMonitor, token: string, scope: ActivityScope, accountId: string) {
  const setup = activityAccountSetups.get(monitor);
  if (!setup || setup.token !== token || setup.accountId || !sameActivityScope(setup.scope, scope)) return false;
  setup.accountId = accountId;
  return true;
}

export function currentActivityAccountSetup(monitor: SetupMonitor, scope: ActivityScope) {
  const setup = activityAccountSetups.get(monitor);
  const { status, revision } = monitor.getSnapshot();
  if (!setup?.accountId || status !== 'ready' || revision !== scope.revision ||
      setup.scope.viewerId !== scope.viewerId || setup.scope.householdId !== scope.householdId ||
      setup.scope.sessionScope !== scope.sessionScope) return;
  if (setup.scope.revision === scope.revision || monitor.verifiedAccountAdded({
    revision: setup.scope.revision, accountId: setup.accountId, viewer: scope.viewerId, householdId: scope.householdId,
    sessionScope: scope.sessionScope,
  })) return setup;
}

export function recordDuringAccountSetup(
  monitor: SetupMonitor, token: string, scope: ActivityScope, entry: RecordedEntry, completedAt = Date.now(),
) {
  const setup = currentActivityAccountSetup(monitor, scope);
  if (setup?.token === token && setup.accountId === entry.accountId && !setup.recorded) {
    setup.recorded = { entry, completedAt };
  }
}

export function recordedActivityBalanceNote(account: Pick<AccountRow, 'is_manual' | 'visibility'>, transfer: boolean) {
  if (transfer) return 'No money moved in Mintea. Each account balance is updated separately.';
  if (!account.is_manual) return 'Your bank updates the balance. Check for a duplicate when this account syncs.';
  return account.visibility === 'family' ? 'Recording activity leaves the shared balance unchanged. Balances are updated separately.'
    : 'Recording activity leaves your balance unchanged. Balances are updated separately.';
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
