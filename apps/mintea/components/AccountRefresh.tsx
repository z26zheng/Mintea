import { useRouter } from 'expo-router';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { Pressable, Text, View } from 'react-native';
import { syncIssueNotice, syncPlaidItem, type PlaidSyncNotice } from '@mintea/core';
import { useClient } from '../lib/auth';

const refreshKey = ['refresh-finances'] as const;

/** Manual-only households can simply refresh Mintea, without calling a bank. */
export function useAccountRefresh(hasConnections: boolean) {
  const client = useClient();
  const queries = useQueryClient();
  const count = useIsMutating({ mutationKey: refreshKey });
  const mutation = useMutation({
    mutationKey: refreshKey,
    mutationFn: async (): Promise<PlaidSyncNotice | null> => {
      if (!hasConnections) return null;
      const result = await syncPlaidItem(client);
      const issue = syncIssueNotice(result);
      if (issue || !result.balanceRefreshesSkipped) return issue;
      return {
        kind: 'balances',
        severity: 'info',
        message: result.balanceRefreshes
          ? 'Transactions updated. Recently refreshed balances will update after the cooldown.'
          : 'Transactions updated. Balances were refreshed recently, so the bank wasn’t asked again.',
        action: null,
      };
    },
    // Other connections may have succeeded even after a partial failure.
    onSettled: () => queries.invalidateQueries(),
  });
  const refresh = () => {
    if (!queries.isMutating({ mutationKey: refreshKey })) mutation.mutate();
  };
  const notice: PlaidSyncNotice | null = mutation.isError
    ? { kind: 'connections', severity: 'warning', message: 'Couldn’t refresh bank activity. Saved balances may be out of date.', action: 'refresh' }
    : mutation.data ?? null;
  return { refreshing: count > 0, refresh, notice, dismiss: mutation.reset };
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
