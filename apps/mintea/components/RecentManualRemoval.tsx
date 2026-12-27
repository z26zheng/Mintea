import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import { useIsFocused, useNavigation } from 'expo-router';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatFullDate, formatMoney, undoManualTransactionRemoval, type AccountRow, type MinteaClient } from '@mintea/core';

import { useAccountAccess } from '../lib/accountAccessBoundary';
import { accountChoiceLabel } from '../lib/accountDisambiguation';
import { updateEditedActivityRemoval } from '../lib/editedActivityOutcome';
import { fetchRecentManualRemoval } from '../lib/recentManualRemoval';
import type { ActivityScope } from '../lib/recordedActivityOutcome';
import { useAccountDisambiguation } from '../lib/useAccountDisambiguation';
import { DialogFocusReturn } from './DialogFocusReturn';
import { LedgerActionDialog } from './LedgerActionDialog';
import { Button } from './ui';

type Props = {
  client: MinteaClient; viewerId: string; householdId: string; online: boolean; heading: RefObject<Text | null>;
  accounts: readonly AccountRow[] | undefined;
  activityScope: ActivityScope | null;
};
type Monitor = NonNullable<ReturnType<typeof useAccountAccess>>['monitor'];
type RestoreRequest = { id: string; requestId: string; deadline: number; activityScope: ActivityScope | null };
type Outcome = { kind: 'restored' | 'unavailable' | 'expired' } | { kind: 'unconfirmed'; request: RestoreRequest };
const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]';
const outcomeText: Record<Outcome['kind'], string> = {
  restored: 'Transaction restored.',
  unavailable: 'This removal can no longer be undone. Check Activity for the latest state.',
  expired: 'Couldn’t confirm the restore before Undo expired. Check Activity for the transaction.',
  unconfirmed: 'Couldn’t confirm the restore. Check again to retry the same transaction.',
};

export function RecentManualRemoval(props: Props) {
  const focused = useIsFocused();
  const access = useAccountAccess();
  return focused && access?.status === 'ready'
    ? <RemovalReview key={props.viewerId + ':' + props.householdId} monitor={access.monitor} {...props} /> : null;
}

function RemovalReview({ client, viewerId, householdId, online, heading, accounts, activityScope, monitor }: Props & { monitor: Monitor }) {
  const navigation = useNavigation();
  const queries = useQueryClient();
  const key = useMemo(() => ['transactions', 'recent-manual-removal', viewerId, householdId] as const, [viewerId, householdId]);
  const read = useQuery({
    queryKey: key, queryFn: ({ signal }) => fetchRecentManualRemoval(client, householdId, signal),
    enabled: online, gcTime: 0, staleTime: 0,
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const [review, setReview] = useState<{ requestId: string | null } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [checking, setChecking] = useState(false);
  const dialogHeading = useRef<Text>(null);
  const saving = useRef(false);
  const attachment = useRef<object | null>(null);
  useLayoutEffect(() => {
    attachment.current = {};
    return () => { attachment.current = null; };
  }, []);
  const receipt = read.data;
  const current = online && read.isSuccess && !read.isPaused && receipt && receipt.deadline > performance.now() ? receipt : null;
  const selected = !read.isFetching && current && current.request_id === review?.requestId ? current : null;
  const visibleAccounts = useMemo(() => accounts?.filter(({ is_hidden }) => !is_hidden), [accounts]);
  const reviewedAccount = selected && visibleAccounts?.find((account) => account.id === selected.account_id
    && account.household_id === householdId && account.owner_user_id === viewerId && account.visibility === 'private'
    && !account.deleted_at && !account.merged_into_account_id
    && Array.from(account.name).slice(0, 120).join('') === selected.account_name);
  const accountQualifiers = useAccountDisambiguation(reviewedAccount ? visibleAccounts : undefined, viewerId, householdId);

  useEffect(() => {
    if (!receipt) return;
    const { request_id, deadline } = receipt;
    const timer = setTimeout(() => {
      queries.setQueryData<typeof receipt | null>(key, (value) => value?.request_id === request_id && value.deadline === deadline ? null : value);
    }, Math.ceil(Math.max(0, deadline - performance.now())));
    return () => clearTimeout(timer);
  }, [key, queries, receipt]);

  useEffect(() => {
    if (outcome?.kind !== 'unconfirmed') return;
    const timer = setTimeout(() => {
      setOutcome((active) => active === outcome ? { kind: 'expired' } : active);
    }, Math.ceil(Math.max(0, outcome.request.deadline - performance.now())));
    return () => clearTimeout(timer);
  }, [outcome]);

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
      setOutcome({ kind: 'restored' });
      if (request.activityScope) updateEditedActivityRemoval(queries, request.activityScope, request.id, { kind: 'restored', requestId: request.requestId });
      await refreshAfterRestore(request);
    },
    onError: async (error, request) => {
      const code = (error as Error & { code?: string }).code;
      if (code === '40001' || code === '42501') {
        setOutcome({ kind: 'unavailable' });
        await refreshAfterRestore(request);
      } else {
        // The preview disappears after a committed restore. Keep only the
        // original request and its deadline so a lost response can be checked.
        setOutcome(request.deadline > performance.now() ? { kind: 'unconfirmed', request } : { kind: 'expired' });
        await queries.invalidateQueries();
      }
    },
    onSettled: () => { saving.current = false; },
  });

  function beginReview(requestId: string | null) {
    if (saving.current) return;
    setOutcome(null);
    setReview({ requestId });
    void read.refetch({ cancelRefetch: false });
  }

  function confirm() {
    if (!selected || selected.deadline <= performance.now() || saving.current || !onlineManager.isOnline()) return;
    saving.current = true;
    setOutcome(null);
    restore.mutate({ id: selected.transaction_id, requestId: selected.request_id, deadline: selected.deadline, activityScope });
  }

  async function checkAgain() {
    if (outcome?.kind !== 'unconfirmed') {
      void queries.invalidateQueries();
      return;
    }
    const request = outcome.request;
    const scene = attachment.current;
    const access = monitor.getSnapshot();
    if (saving.current || !scene || !navigation.isFocused() || access.status !== 'ready' || !onlineManager.isOnline()) return;
    if (request.deadline <= performance.now()) {
      setOutcome({ kind: 'expired' });
      return;
    }
    saving.current = true;
    setChecking(true);
    let started = false;
    try {
      await monitor.verifyAfterReturn();
      if (attachment.current !== scene || !navigation.isFocused() || !onlineManager.isOnline()) return;
      const verified = monitor.getSnapshot();
      if (verified.status !== 'ready') return;
      if (verified.revision !== access.revision || verified.cache !== access.cache) {
        setOutcome({ kind: 'unavailable' });
        return;
      }
      if (request.deadline <= performance.now()) {
        setOutcome({ kind: 'expired' });
        return;
      }
      restore.mutate(request);
      started = true;
    } finally {
      if (!started) saving.current = false;
      setChecking(false);
    }
  }

  const done = () => { if (!saving.current) setReview(null); };
  const busy = checking || restore.isPending;
  const canRestore = selected && !outcome;
  const hasNewerRemoval = current && !read.isFetching && current.request_id !== review?.requestId;
  const status = checking ? 'Checking account access…'
    : outcome ? (outcome.kind === 'unconfirmed' && !online ? 'Reconnect to check the restore.' : outcomeText[outcome.kind])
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
                <Text className={detail}>
                  {reviewedAccount
                    ? accountChoiceLabel({ id: reviewedAccount.id, name: selected.account_name }, accountQualifiers)
                    : `${selected.account_name} · Account details unavailable`}
                  {selected.was_hidden ? ' · Restores as a hidden transaction' : ''}
                </Text>
              </View>
            ) : null}
            {status ? <Text role="status" accessibilityLiveRegion="polite" className={detail}>{status}</Text> : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              {!busy && outcome?.kind !== 'restored' && hasNewerRemoval ? (
                <Button label="Review latest removal" variant="secondary" onPress={() => beginReview(current.request_id)} />
              ) : null}
              {outcome?.kind === 'unconfirmed' ? (
                <Button label="Check again" loading={busy} disabled={!online || outcome.request.deadline <= performance.now()}
                  onPress={checkAgain} />
              ) : read.isError && online && !read.isFetching && !busy ? (
                <Button label="Check again" variant="secondary" onPress={checkAgain} />
              ) : null}
              {canRestore || (restore.isPending && !outcome) ? <Button label="Restore transaction" loading={restore.isPending}
                disabled={!canRestore} onPress={confirm} /> : null}
              <Button label="Done" variant="secondary" disabled={busy} onPress={done} />
            </View>
          </LedgerActionDialog>
        </>
      ) : null}
    </>
  );
}
