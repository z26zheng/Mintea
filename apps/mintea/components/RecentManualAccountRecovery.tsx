import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import { onlineManager, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  previewManualAccountRecovery, restoreReviewedManualAccount, type ManualAccountRecoveryReview, type MinteaClient,
} from '@mintea/core';

import { useAccountOutcome } from '../lib/accountAccessBoundary';
import { recentManualAccountRemovalsQuery } from '../lib/recentManualAccountRemovals';
import { useInlineFocus } from '../lib/useInlineFocus';
import { LedgerActionDialog } from './LedgerActionDialog';
import { usePickerReturnFocus } from './PickerModal';
import { Button, Card, ErrorNotice, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const localDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function RecentManualAccountRecovery({ client, readerId, householdId, returnFocusRef, onOpenFromSearch, renderEmptyAccounts }: {
  client: MinteaClient;
  readerId: string;
  householdId: string;
  returnFocusRef?: RefObject<Text | null>;
  onOpenFromSearch?: (() => void) | undefined;
  renderEmptyAccounts?: (recovery: ReactNode, firstAccount: boolean) => ReactNode;
}) {
  const cache = useQueryClient();
  const trigger = useRef<View>(null);
  const inFlight = useRef(false);
  const [opened, setOpened] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const { report, revision } = useAccountOutcome();
  const heading = useRef<Text>(null);
  const focus = useInlineFocus();
  const [offlineError, setOfflineError] = useState(false);
  const returnFocus = usePickerReturnFocus(opened, trigger, returnFocusRef);
  const listQuery = recentManualAccountRemovalsQuery(client, readerId, householdId);
  const list = useInfiniteQuery(listQuery);
  const refetchRemovals = list.refetch;
  const preview = useQuery({
    queryKey: ['manual-account-recovery', readerId, householdId, selected],
    queryFn: ({ signal }) => previewManualAccountRecovery(client, selected!, signal),
    enabled: opened && !!selected,
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const restore = useMutation({
    mutationFn: (review: ManualAccountRecoveryReview) => restoreReviewedManualAccount(client, review),
    networkMode: 'always',
    gcTime: 0,
    onSuccess: async (accountId) => {
      if (accountId) report({ kind: 'recovery', householdId, viewer: readerId, accountId, revision });
      focus.cancel();
      setOpened(false);
      await cache.invalidateQueries();
    },
    onError: async () => {
      await Promise.all([cache.invalidateQueries({ queryKey: listQuery.queryKey }),
        cache.invalidateQueries({ queryKey: ['accounts'] })]);
    },
    onSettled: () => { inFlight.current = false; },
  });

  function close() {
    if (inFlight.current) return;
    focus.cancel();
    setOpened(false);
    setSelected(null);
    setOfflineError(false);
    restore.reset();
  }

  function back() {
    if (inFlight.current) return;
    focus.request(selected && removals.some(({ id }) => id === selected) ? selected : 'title');
    setSelected(null);
    setOfflineError(false);
    restore.reset();
  }

  function submit(review: ManualAccountRecoveryReview) {
    if (inFlight.current || preview.isFetching || preview.isPaused || restore.isError) return;
    if (!onlineManager.isOnline()) {
      setOfflineError(true);
      return;
    }
    inFlight.current = true;
    setOfflineError(false);
    restore.mutate(review);
  }

  const openRecovery = useCallback(() => {
    report(null);
    setSelected(null);
    setOpened(true);
    void refetchRemovals();
  }, [refetchRemovals, report]);
  const handledSearch = useRef(false);
  useEffect(() => {
    if (!onOpenFromSearch) {
      handledSearch.current = false;
      return;
    }
    if (handledSearch.current) return;
    handledSearch.current = true;
    onOpenFromSearch();
    if (!opened) openRecovery();
  }, [onOpenFromSearch, openRecovery, opened]);

  const removals = list.data && !list.isPaused && !list.isPlaceholderData && (!list.isError || list.isFetchNextPageError)
    ? list.data.pages.flatMap((page) => page.removals) : [];
  const unavailable = list.isError || list.isPaused ? (
    <ErrorNotice message="Couldn’t check for recently removed accounts." onRetry={() => void list.refetch()} />
  ) : null;
  if (!renderEmptyAccounts && !opened && !removals.length) {
    return unavailable;
  }
  const review = preview.isSuccess && !preview.isPaused && !preview.isFetching ? preview.data : null;

  const dialog = (
    <LedgerActionDialog title={selected ? 'Review account recovery' : 'Recently removed accounts'}
        visible={opened} titleRef={(node) => {
          heading.current = node;
          focus.target<Text>('title')(node);
        }}
        onShow={() => {
          if (!opened || !heading.current) return;
          if (Platform.OS === 'web') heading.current.focus();
          else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
        }}
        onClose={close} onDismiss={returnFocus}>
        {selected ? (
          <>
            {restore.isError ? <ErrorNotice message={
              ['40001', '42501'].includes((restore.error as Error & { code?: string }).code ?? '')
                ? 'Recovery expired or the account changed. Check the latest details before trying again.'
                : 'Could not confirm recovery. Check your accounts before retrying.'
            } /> : null}
            {offlineError ? <ErrorNotice message="Reconnect before restoring this account." /> : null}
            {preview.isPaused ? <ErrorNotice message="Reconnect to check the recovery details." />
              : preview.isFetching ? <Loading label="Checking the removed account" />
                : preview.isError ? <ErrorNotice message="Could not check these records." />
                  : !review ? <ErrorNotice message="This removal is no longer available for recovery." /> : (
                    <Card className="gap-2 p-3">
                      <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                        {review.name} · {review.currency}
                      </Text>
                      <Text className={detail}>Available until {localDateTime.format(new Date(review.expires_at))}.</Text>
                      <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                        <Count label="Posted transactions" value={review.posted_count} />
                        <Count label="Pending transactions" value={review.pending_count} />
                        {review.split_count > 0 ? <Count label="Including splits" value={review.split_count} /> : null}
                        {review.hidden_count > 0 ? <Count label="Staying hidden" value={review.hidden_count} /> : null}
                        <Count label="Balance snapshots" value={review.balance_point_count} />
                      </View>
                      <Text className={detail}>
                        The account returns as private{review.account_was_hidden ? ' in Hidden accounts' : ''}.
                        {' '}{review.included_in_net_worth ? 'Its balance counts in your net worth.' : 'Its balance stays excluded from your net worth.'}
                        {' '}Eligible activity returns to your reports. Old transfer matches, Family assignments and notifications stay cleared.
                      </Text>
                    </Card>
                  )}
            <View className="flex-row flex-wrap gap-2">
              <Button label="Back to recently removed" variant="secondary" disabled={restore.isPending} onPress={back} />
              {restore.isError || preview.isError || (!review && !preview.isFetching && !preview.isPaused) ? (
                <Button label="Recheck recovery" variant="ghost" disabled={restore.isPending} onPress={() => {
                  restore.reset();
                  setOfflineError(false);
                  void preview.refetch();
                }} />
              ) : null}
              {review && !restore.isError ? <Button label="Restore privately" loading={restore.isPending}
                onPress={() => submit(review)} /> : null}
            </View>
          </>
        ) : (
          <>
            {list.isPaused ? <ErrorNotice message="Reconnect to check recent removals." />
              : list.isPending || list.isPlaceholderData || (list.isFetching && !list.isFetchingNextPage) ? <Loading label="Checking recent removals" />
                : list.isError && !list.isFetchNextPageError ? <ErrorNotice message="Could not load recent removals." onRetry={() => list.refetch()} />
                  : removals.length ? removals.map((removal) => (
                    <View key={removal.id} className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{removal.name} · {removal.currency}</Text>
                      <Text className={detail}>Removed {localDateTime.format(new Date(removal.removed_at))}.</Text>
                      <Button ref={focus.target(removal.id)} label={`Review recovery for ${removal.name}`}
                        variant="secondary" className="self-start"
                        onPress={() => {
                          focus.request('title');
                          setSelected(removal.id);
                        }} />
                    </View>
                  )) : <Text className={detail}>No accounts are available for recovery.</Text>}
            {list.isFetchNextPageError ? <ErrorNotice message="Could not load older removals." onRetry={() => list.fetchNextPage()} />
              : list.hasNextPage && !list.isPaused ? (
                <Button label="Show older removals" variant="ghost" loading={list.isFetchingNextPage}
                  onPress={() => { void list.fetchNextPage(); }} />
              ) : null}
          </>
        )}
    </LedgerActionDialog>
  );

  if (renderEmptyAccounts) {
    const firstAccount = list.isSuccess === true && !list.isError && !list.isPaused && !list.isPlaceholderData && !removals.length;
    return renderEmptyAccounts(<>
      {removals.length ? (
        <Card className="mb-4 gap-3 p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:p-5">
          <View className="min-w-0 gap-1 sm:flex-1 sm:basis-52">
            <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">
              Recover an account
            </Text>
            <Text className={detail}>Review a removed account and restore it privately.</Text>
          </View>
          <Button ref={trigger} label="Review removed accounts" className="self-start sm:self-center" onPress={openRecovery} />
        </Card>
      ) : unavailable ? <View className="mb-4">{unavailable}</View> : null}
      {dialog}
    </>, firstAccount);
  }

  return (
    <View className="mb-4 gap-2">
      {removals.length ? <Button ref={trigger} label="Recently removed" variant="secondary" className="self-start" onPress={openRecovery} /> : null}
      {dialog}
    </View>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <View className="flex-row flex-wrap items-baseline justify-between gap-x-2">
      <Text className={detail}>{label}</Text>
      <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{value.toLocaleString()}</Text>
    </View>
  );
}
