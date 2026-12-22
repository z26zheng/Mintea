import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatFullDate, formatMoney, undoManualTransactionRemoval, type MinteaClient } from '@mintea/core';

import { useAccountAccess } from '../lib/accountAccessBoundary';
import { fetchRecentManualRemoval } from '../lib/recentManualRemoval';
import { DialogFocusReturn } from './DialogFocusReturn';
import { LedgerActionDialog } from './LedgerActionDialog';
import { Button } from './ui';

type Props = { client: MinteaClient; viewerId: string; householdId: string; online: boolean; heading: RefObject<Text | null> };
type RestoreRequest = { id: string; requestId: string };
type Outcome = 'restored' | 'unavailable' | 'unconfirmed';
const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]';
const outcomeText: Record<Outcome, string> = {
  restored: 'Transaction restored.',
  unavailable: 'This removal can no longer be undone. Check Activity for the latest state.',
  unconfirmed: 'Couldn’t confirm the restore. Check Activity for the transaction or try again if Undo is still available.',
};

export function RecentManualRemoval(props: Props) {
  const focused = useIsFocused();
  const access = useAccountAccess();
  return focused && access?.status === 'ready'
    ? <RemovalReview key={props.viewerId + ':' + props.householdId} {...props} /> : null;
}

function RemovalReview({ client, viewerId, householdId, online, heading }: Props) {
  const queries = useQueryClient();
  const key = useMemo(() => ['transactions', 'recent-manual-removal', viewerId, householdId] as const, [viewerId, householdId]);
  const read = useQuery({
    queryKey: key, queryFn: ({ signal }) => fetchRecentManualRemoval(client, householdId, signal),
    enabled: online, gcTime: 0, staleTime: 0,
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const [review, setReview] = useState<{ requestId: string | null } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const dialogHeading = useRef<Text>(null);
  const saving = useRef(false);
  const receipt = read.data;
  const current = online && read.isSuccess && !read.isPaused && receipt && receipt.deadline > performance.now() ? receipt : null;
  const selected = !read.isFetching && current && current.request_id === review?.requestId ? current : null;

  useEffect(() => {
    if (!receipt) return;
    const { request_id, deadline } = receipt;
    const timer = setTimeout(() => {
      queries.setQueryData<typeof receipt | null>(key, (value) => value?.request_id === request_id && value.deadline === deadline ? null : value);
    }, Math.ceil(Math.max(0, deadline - performance.now())));
    return () => clearTimeout(timer);
  }, [key, queries, receipt]);

  async function refreshAfterRestore(request: RestoreRequest) {
    await queries.cancelQueries({ queryKey: key, exact: true });
    queries.setQueryData<typeof receipt>(key, (value) => value?.request_id === request.requestId ? null : value);
    await queries.invalidateQueries();
  }

  const restore = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: ({ id, requestId }: RestoreRequest) => undoManualTransactionRemoval(client, id, requestId),
    onSuccess: async (_, request) => {
      setOutcome('restored');
      await refreshAfterRestore(request);
    },
    onError: async (error, request) => {
      const code = (error as Error & { code?: string }).code;
      if (code === '40001' || code === '42501') {
        setOutcome('unavailable');
        await refreshAfterRestore(request);
      } else {
        setOutcome('unconfirmed');
        await queries.invalidateQueries();
      }
    },
    onSettled: () => { saving.current = false; },
  });

  function beginReview(requestId: string | null) {
    setOutcome(null);
    setReview({ requestId });
    void read.refetch({ cancelRefetch: false });
  }

  function confirm() {
    if (!selected || selected.deadline <= performance.now() || saving.current || !onlineManager.isOnline()) return;
    saving.current = true;
    setOutcome(null);
    restore.mutate({ id: selected.transaction_id, requestId: selected.request_id });
  }

  const done = () => { if (!saving.current) setReview(null); };
  const canRestore = selected && outcome !== 'restored' && outcome !== 'unavailable';
  const hasNewerRemoval = current && !read.isFetching && current.request_id !== review?.requestId;
  const status = outcome ? outcomeText[outcome]
    : restore.isPending || canRestore ? null
      : !online ? 'Reconnect to check this removal.'
        : read.isFetching ? 'Checking the latest removal…'
          : read.isError ? 'Couldn’t check recent removals.'
            : hasNewerRemoval ? 'Another removal is available to review.'
              : review?.requestId ? 'This removal can no longer be undone.' : 'There are no recent removals to undo.';

  return (
    <>
      {current || (online && read.isError) ? (
        <View className="mx-4 mb-2 self-start">
          <Button label={current ? 'Recently removed' : 'Check recent removals'} variant="secondary"
            disabled={Boolean(review) || read.isFetching} onPress={() => beginReview(current?.request_id ?? null)} />
        </View>
      ) : null}
      {review ? (
        <>
          <DialogFocusReturn fallback={heading} />
          <LedgerActionDialog title="Recently removed" titleRef={dialogHeading} onShow={() => {
            if (!dialogHeading.current) return;
            if (Platform.OS === 'web') dialogHeading.current.focus();
            else AccessibilityInfo.sendAccessibilityEvent(dialogHeading.current, 'focus');
          }} onClose={done}>
            {canRestore ? (
              <View className="gap-1">
                <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{selected.description}</Text>
                <Text className={detail}>{formatMoney(selected.amount_cents, { currency: selected.currency, signDisplay: 'exceptZero' })} · {formatFullDate(selected.date)}</Text>
                <Text className={detail}>{selected.account_name}{selected.was_hidden ? ' · Restores as a hidden transaction' : ''}</Text>
              </View>
            ) : null}
            {status ? <Text role="status" accessibilityLiveRegion="polite" className={detail}>{status}</Text> : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              {!restore.isPending && outcome !== 'restored' && hasNewerRemoval ? (
                <Button label="Review latest removal" variant="secondary" onPress={() => beginReview(current.request_id)} />
              ) : null}
              {(read.isError || outcome === 'unconfirmed') && online && !read.isFetching && !restore.isPending ? (
                <Button label="Check again" variant="secondary" onPress={() => { void queries.invalidateQueries(); }} />
              ) : null}
              {canRestore || restore.isPending ? <Button label="Restore transaction" loading={restore.isPending}
                disabled={!canRestore} onPress={confirm} /> : null}
              <Button label="Done" variant="secondary" disabled={restore.isPending} onPress={done} />
            </View>
          </LedgerActionDialog>
        </>
      ) : null}
    </>
  );
}
