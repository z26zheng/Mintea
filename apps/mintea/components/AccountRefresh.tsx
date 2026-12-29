import { useEffect } from 'react';
import { useIsFocused, useRouter } from 'expo-router';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { plaidAccountRefreshFeedback, syncPlaidItem, type PlaidBalanceRefreshState, type PlaidSyncNotice } from '@mintea/core';
import { useAuth } from '../lib/auth';

const bankRefreshKey = ['refresh-finances', 'banks'] as const;
const reloadKey = ['refresh-finances', 'saved'] as const;
type RefreshFeedbackResult = PlaidBalanceRefreshState & { notice: PlaidSyncNotice | null };
type RefreshScope = { sessionScope: object; householdId: string | null | undefined };
type RefreshAttempt = RefreshScope & { previous?: PlaidBalanceRefreshState };

/** Reload saved Mintea data separately from a requested bank sync. */
export function useAccountRefresh(hasConnections: boolean, householdId: string | null | undefined) {
  const { client, sessionScope } = useAuth();
  const queries = useQueryClient();
  const scope = { sessionScope, householdId };
  const matchesScope = (attempt: RefreshScope | undefined) =>
    attempt?.sessionScope === sessionScope && attempt.householdId === householdId;
  const currentScope = ({ state }: { state: { variables: unknown } }) => matchesScope(state.variables as RefreshScope | undefined);
  const bankFilter = { mutationKey: bankRefreshKey, predicate: currentScope };
  const reloadFilter = { mutationKey: reloadKey, predicate: currentScope };
  const syncingBanks = useIsMutating(bankFilter) > 0;
  const reloading = useIsMutating(reloadFilter) > 0;
  const reloadMutation = useMutation({
    mutationKey: reloadKey,
    meta: { shareChanges: false },
    mutationFn: (_scope: RefreshScope) => queries.invalidateQueries(),
  });
  const mutation = useMutation({
    mutationKey: bankRefreshKey,
    mutationFn: async ({ previous }: RefreshAttempt): Promise<RefreshFeedbackResult> => {
      if (!hasConnections) return { notice: null, balancesUnresolved: false };
      try {
        return plaidAccountRefreshFeedback(await syncPlaidItem(client), previous);
      } catch {
        return {
          balancesUnresolved: previous?.balancesUnresolved ?? false,
          unsupportedBalancesUnresolved: previous?.unsupportedBalancesUnresolved,
          balanceIssues: previous?.balanceIssues,
          connectionsAttempted: previous?.connectionsAttempted,
          notice: { kind: 'connections', severity: 'warning', message: 'Couldn’t refresh bank activity. Saved balances may be out of date.', action: 'refresh' },
        };
      }
    },
    // Other connections may have succeeded even after a partial failure.
    onSettled: () => queries.invalidateQueries(),
  });
  const sameScope = matchesScope(mutation.variables);
  const reload = () => {
    if (!queries.isMutating(reloadFilter)) reloadMutation.mutate(scope);
  };
  const refresh = () => {
    if (!hasConnections || !householdId) {
      reload();
      return;
    }
    if (!queries.isMutating(bankFilter)) {
      mutation.mutate({ ...scope, previous: sameScope && householdId ? mutation.data : undefined });
    }
  };
  const notice = sameScope ? mutation.data?.notice ?? null : null;
  return { refreshing: syncingBanks || reloading, syncingBanks, reloading, reload, refresh, notice, dismiss: mutation.reset };
}

export function RefreshFeedback({ state }: { state: ReturnType<typeof useAccountRefresh> }) {
  const router = useRouter();
  const focused = useIsFocused();
  const { notice, syncingBanks } = state;
  const message = syncingBanks ? 'Refreshing banks. You can keep using Mintea.' : notice?.message;
  const warning = !syncingBanks && notice?.severity === 'warning';
  useEffect(() => {
    if (Platform.OS === 'ios' && focused && message) AccessibilityInfo.announceForAccessibility(message);
  }, [focused, message]);
  if (!focused || !message) return null;
  return (
    <View className={`mb-4 gap-1 rounded-2xl px-4 pb-2 pt-4 ${warning ? 'bg-amber-50 dark:bg-amber-950' : 'bg-ink-100 dark:bg-ink-800'}`}>
      <Text role={Platform.OS === 'web' && !warning ? 'status' : undefined}
        accessibilityRole={warning ? 'alert' : undefined} accessibilityLiveRegion="polite"
        className="text-sm leading-5 text-ink-800 dark:text-ink-100">{message}</Text>
      {!syncingBanks && notice ? <View className="flex-row flex-wrap items-center gap-x-5">
        {notice.action ? (
          <Pressable accessibilityRole="button" className="min-h-11 justify-center"
            onPress={notice.action === 'connections' ? () => router.navigate({ pathname: '/(tabs)/settings', params: { section: 'banks' } }) : state.refresh}>
            <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{notice.action === 'connections' ? 'Review connections' : 'Try again'}</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" onPress={state.dismiss} className="min-h-11 justify-center">
          <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">Dismiss</Text>
        </Pressable>
      </View> : null}
    </View>
  );
}
