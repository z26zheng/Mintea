import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { listAccountMergeHistory, type AccountMergeHistoryEntry, type MinteaClient } from '@mintea/core';

import { Button, Card, ErrorNotice, Loading } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const mergeDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function keptAccountDetail(entry: AccountMergeHistoryEntry) {
  if (entry.kept_account_status === 'unavailable' || !entry.kept_account_name) return 'The kept account is currently unavailable.';
  const suffix = {
    active: '',
    hidden: ' It is currently hidden.',
    archived: ' It has since been archived.',
    unavailable: '',
  }[entry.kept_account_status];
  return `${entry.kept_account_name} was kept.${suffix}`;
}

function MergeHistoryRecord({ entry, openAccount }: { entry: AccountMergeHistoryEntry; openAccount: (id: string) => void }) {
  const keptAccountId = entry.kept_account_status === 'active' || entry.kept_account_status === 'hidden'
    ? entry.kept_account_id : null;
  const { retained_archived_entries: entries, retained_balance_dates: dates } = entry;
  return (
    <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
          {entry.source_name}
        </Text>
        <Text className={detail}>Merged {mergeDateFormat.format(new Date(entry.merged_at))} · {entry.currency}</Text>
      </View>
      <Text className={detail + ' web:[overflow-wrap:anywhere]'}>{keptAccountDetail(entry)}</Text>
      <Text className={detail}>
        The archived account still holds {entries.toLocaleString()} {entries === 1 ? 'ledger entry' : 'ledger entries'} and{' '}
        {dates.toLocaleString()} {dates === 1 ? 'balance date' : 'balance dates'}.
      </Text>
      {keptAccountId ? <Button label="Open kept account" variant="secondary" className="self-start"
        onPress={() => openAccount(keptAccountId)} /> : null}
    </View>
  );
}

export function AccountMergeHistory({ client, viewer, householdId, openAccount }: {
  client: MinteaClient;
  viewer: string;
  householdId: string;
  openAccount: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const history = useInfiniteQuery({
    queryKey: ['account-merge-history', viewer, householdId],
    initialPageParam: null as Pick<AccountMergeHistoryEntry, 'merged_at' | 'source_id'> | null,
    queryFn: ({ pageParam, signal }) => listAccountMergeHistory(client, householdId, pageParam, signal),
    getNextPageParam: (page) => page.next,
    enabled: expanded,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const recheck = history.refetch;
  useFocusEffect(useCallback(() => {
    if (expanded) void recheck({ cancelRefetch: false });
  }, [expanded, recheck]));
  const entries = history.data?.pages.flatMap((page) => page.entries) ?? [];
  return (
    <Card className="mb-4 gap-3 p-4 sm:p-5">
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={() => setExpanded((previous) => !previous)}
        className="min-h-11 justify-center rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">{expanded ? 'Hide merge history' : 'Show merge history'}</Text>
      </Pressable>
      {expanded ? (
        history.isPaused ? <ErrorNotice message="Reconnect to verify your merge history." />
          : history.isFetching && !history.isFetchingNextPage ? <Loading label="Checking merge history…" />
            : history.isError ? (
              <ErrorNotice message="Couldn’t verify your merge history." onRetry={() => history.refetch()} />
            ) : entries.length ? (
              <View className="gap-3">
                <Text className={detail}>
                  Reversing a merge requires a record of which entries moved and the earlier balances, settings, and links.
                  This history shows the merge date and the accounts’ current details. Use a statement or an archive saved before the merge
                  to compare with the kept account’s activity and balance history.
                </Text>
                {entries.map((entry) => <MergeHistoryRecord key={entry.source_id} entry={entry} openAccount={openAccount} />)}
                {history.hasNextPage ? <Button label="Show older merges" variant="ghost" className="self-start"
                    loading={history.isFetchingNextPage} onPress={() => { void history.fetchNextPage(); }} /> : null}
              </View>
            ) : <Text className={detail}>No archived merges are recorded for you in this household.</Text>
      ) : null}
    </Card>
  );
}
