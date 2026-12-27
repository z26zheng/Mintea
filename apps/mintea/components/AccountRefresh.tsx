import { useRouter } from 'expo-router';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { Pressable, Text, View } from 'react-native';
import { plaidAccountRefreshFeedback, syncPlaidItem, type PlaidBalanceRefreshState, type PlaidSyncNotice } from '@mintea/core';
import { useAuth } from '../lib/auth';

const refreshKey = ['refresh-finances'] as const;
type RefreshFeedbackResult = PlaidBalanceRefreshState & { notice: PlaidSyncNotice | null };
type RefreshAttempt = { sessionScope: object; householdId: string | null | undefined; previous?: PlaidBalanceRefreshState };

/** Reload saved Mintea data separately from a requested bank sync. */
export function useAccountRefresh(hasConnections: boolean, householdId: string | null | undefined) {
  const { client, sessionScope } = useAuth();
  const queries = useQueryClient();
  const count = useIsMutating({ mutationKey: refreshKey });
  const reloadMutation = useMutation({
    mutationKey: refreshKey,
    meta: { shareChanges: false },
    mutationFn: () => queries.invalidateQueries(),
  });
  const mutation = useMutation({
    mutationKey: refreshKey,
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
  const sameScope = mutation.variables?.sessionScope === sessionScope && mutation.variables?.householdId === householdId;
  const reload = () => {
    if (!queries.isMutating({ mutationKey: refreshKey })) reloadMutation.mutate();
  };
  const refresh = () => {
    if (!hasConnections) {
      reload();
      return;
    }
    if (!queries.isMutating({ mutationKey: refreshKey })) {
      mutation.mutate({ sessionScope, householdId, previous: sameScope && householdId ? mutation.data : undefined });
    }
  };
  const notice = sameScope ? mutation.data?.notice ?? null : null;
  return { refreshing: count > 0, syncingBanks: sameScope && mutation.isPending, reload, refresh, notice, dismiss: mutation.reset };
}

export function RefreshFeedback({ state }: { state: ReturnType<typeof useAccountRefresh> }) {
  const router = useRouter();
  const { notice } = state;
  if (!notice) return null;
  const warning = notice.severity === 'warning';
  return (
    <View className={`mb-4 gap-1 rounded-2xl px-4 pb-2 pt-4 ${warning ? 'bg-amber-50 dark:bg-amber-950' : 'bg-ink-100 dark:bg-ink-800'}`}>
      <Text accessibilityRole={warning ? 'alert' : undefined} accessibilityLiveRegion="polite"
        className="text-sm leading-5 text-ink-800 dark:text-ink-100">{notice.message}</Text>
      <View className="flex-row flex-wrap items-center gap-5">
        {notice.action ? (
          <Pressable accessibilityRole="button" className="min-h-11 justify-center"
            onPress={notice.action === 'connections' ? () => router.navigate({ pathname: '/(tabs)/settings', params: { section: 'banks' } }) : state.refresh}>
            <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{notice.action === 'connections' ? 'Review connections' : 'Try again'}</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" onPress={state.dismiss} className="min-h-11 justify-center">
          <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">Dismiss</Text>
        </Pressable>
      </View>
    </View>
  );
}
