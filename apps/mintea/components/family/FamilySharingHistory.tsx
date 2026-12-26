import { useId, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  fetchMyFamilySharingHistory, reportingTimestampFormatter, type AccountRow, type FamilySharingHistoryCursor, type MinteaClient,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { Badge, Card, DecorativeIcon, ErrorNotice, Skeleton } from '../ui';
import { useFamilyReveal } from './useFamilyReveal';

type HistoryProps = {
  client: MinteaClient;
  accounts: AccountRow[];
  readerId: string;
  householdId: string;
  timeZone: string;
  checking: boolean;
};

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const status = (visibility: AccountRow['visibility']) => visibility === 'family' ? 'Family' : 'Private';

function SharingEntries({ client, accounts, readerId, householdId, timeZone, checking }: HistoryProps) {
  const owned = new Map(accounts.filter((account) =>
    account.owner_user_id === readerId && account.household_id === householdId &&
    account.deleted_at === null && !account.merged_into_account_id).map((account) => [account.id, account]));
  const accountIds = [...owned.keys()].sort();
  const trigger = useRef<View>(null);
  const pending = useRef(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const [notice, setNotice] = useState('');
  const { reveal, rowRef } = useFamilyReveal(!checking);
  const history = useInfiniteQuery({
    queryKey: ['family', 'own-sharing-history', readerId, householdId, accountIds],
    queryFn: ({ pageParam, signal }) => fetchMyFamilySharingHistory(client, householdId, pageParam, signal),
    initialPageParam: null as FamilySharingHistoryCursor | null,
    getNextPageParam: (last) => last.next ?? undefined,
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    enabled: !checking,
  });
  if (checking) return <View className="px-4 pb-3 sm:px-5"><Skeleton className="h-14" /></View>;
  if (history.isPaused && !loadingOlder) return <Text className={`p-4 ${detail}`}>Connect to verify your sharing history.</Text>;
  if (history.isError && !history.isFetchNextPageError) return <ErrorNotice message="Could not load your sharing history."
    onRetry={() => { void history.refetch(); }} />;
  if (!history.isFetchedAfterMount || !history.data) {
    return <View className="px-4 pb-3 sm:px-5"><Skeleton className="h-14" /></View>;
  }
  const pages = history.data.pages;
  const startedAt = pages[0]?.startedAt;
  const events = pages.flatMap((page) => page.events).filter(({ account_id }) => owned.has(account_id));
  const format = reportingTimestampFormatter(timeZone);
  const recordedSince = startedAt ? format(new Date(startedAt)) : null;

  async function loadOlder() {
    if (pending.current || history.isFetching || !history.hasNextPage) return;
    pending.current = true;
    setLoadingOlder(true);
    setOlderError(false);
    setNotice('');
    const opener = trigger.current;
    try {
      const result = await history.fetchNextPage({ cancelRefetch: false });
      if (result.isFetchNextPageError || !result.data) return;
      const count = reveal(events.map(({ id }) => id), result.data.pages.flatMap(({ events }) =>
        events.filter(({ account_id }) => owned.has(account_id)).map(({ id }) => id)), opener);
      setNotice(count ? `${count} older ${count === 1 ? 'change' : 'changes'} loaded.${result.hasNextPage ? '' : ' End of history.'}`
        : result.hasNextPage ? 'There were no changes for your current accounts on this page.' : 'End of history.');
    } catch {
      setOlderError(true);
    } finally {
      pending.current = false;
      setLoadingOlder(false);
    }
  }
  return (
    <View className="gap-3 border-t border-ink-200 px-4 pb-4 pt-3 dark:border-ink-800 sm:px-5">
      {startedAt ? <Text className={detail}>
        {recordedSince ? `Recording started ${recordedSince}.` : 'Recording start time unavailable.'} Membership changes can affect access separately.
      </Text> : null}
      {events.length === 0 ? <Text className={detail}>No sharing changes recorded for your current accounts.</Text> : null}
      {events.map((event) => {
        const account = owned.get(event.account_id);
        if (!account) return null;
        const date = format(new Date(event.recorded_at)) ?? 'Time unavailable';
        const audience = event.visibility === 'private' || event.other_members === 0 ? 'Only you at the time'
          : `You and ${event.other_members} other ${event.other_members === 1 ? 'member' : 'members'} at the time`;
        return (
          <View key={event.id} className="gap-1.5 rounded-xl border border-ink-200 px-3 py-2.5 dark:border-ink-800">
            <View className="flex-row flex-wrap items-start justify-between gap-2">
              <Text ref={(node) => rowRef(event.id, node)} tabIndex={-1}
                accessibilityLabel={`${account.name}, set to ${status(event.visibility)}, ${date}. ${audience}. Now ${status(account.visibility)}.`}
                className="min-w-[108px] flex-1 rounded text-sm font-semibold text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:text-ink-50 dark:focus-visible:ring-mint-300 web:[overflow-wrap:anywhere]">
                {account.name}
              </Text>
              <Badge label={`Now ${status(account.visibility)}`} tone={account.visibility === 'family' ? 'accent' : 'neutral'} />
            </View>
            <Text className={detail}>Set to {status(event.visibility)} · {date}</Text>
            <Text className={detail}>{audience}</Text>
          </View>
        );
      })}
      {history.isFetchNextPageError || olderError ? <ErrorNotice message="Could not load older changes." /> : null}
      {loadingOlder && history.isPaused ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Connect to load older changes.</Text> : null}
      <Text accessibilityLiveRegion="polite" aria-live="polite" className={notice ? detail : 'sr-only'}>{notice}</Text>
      {history.hasNextPage ? (
        <Pressable ref={trigger} accessibilityRole="button" aria-busy={loadingOlder} accessibilityState={{ busy: loadingOlder }}
          onPress={() => { void loadOlder(); }}
          className="min-h-11 justify-center self-start rounded-xl border border-ink-200 px-3 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-700 dark:border-ink-700 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300">
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
            {loadingOlder ? 'Loading older changes…' : history.isFetchNextPageError || olderError ? 'Retry older changes' : 'Load older changes'}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function FamilySharingHistory({ checking, ...props }: HistoryProps) {
  const [expanded, setExpanded] = useState(false);
  const { colors } = useTheme();
  const id = useId();

  return (
    <Card className="overflow-hidden">
      <Pressable accessibilityRole="button" accessibilityLabel="Sharing history" accessibilityState={{ expanded, disabled: checking }}
        aria-expanded={expanded} aria-controls={expanded ? id : undefined} disabled={checking}
        onPress={() => setExpanded((open) => !open)}
        className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-3 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-700 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300 sm:px-5">
        <Text className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">Sharing history</Text>
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.textMuted} size={16} />
      </Pressable>
      {expanded ? (
        <View nativeID={id}>
          <SharingEntries {...props} checking={checking} />
        </View>
      ) : null}
    </Card>
  );
}
