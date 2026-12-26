import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { infiniteQueryOptions, onlineManager, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchSavingsTransferCandidates, fetchSavingsTransferReceipts, fetchSyncedSavingsGoals, formatFullDate, formatMoney, profileQuery,
  recordSavingsTransferReceipt, removeSavingsTransferReceipt, savingsTransferEvidenceKey, SAVINGS_TRANSFER_PAGE_SIZE,
  syncedSavingsGoalsKey, type SavingsTransferCandidateRow, type SavingsTransferReceiptRow,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { withQueryDeadline, withRequestDeadline } from '../../lib/requestDeadline';
import { useRouteModal } from '../../lib/routeModal';
import { Button, DecorativeIcon, ErrorNotice, Money, Skeleton } from '../ui';
import { useTheme } from '../../lib/theme';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { usePlanAccounts } from './usePlanAccounts';

const listenOnline = (listener: () => void) => onlineManager.subscribe(listener);
const isOnline = () => onlineManager.isOnline();


const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const HEADING = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const WRITE_UNCONFIRMED = 'Couldn’t confirm the change. Check transfer receipts before trying again.';
const CHECK_FAILED = 'Couldn’t check the latest transfer receipts. Try checking again.';
const STATUS: Record<SavingsTransferReceiptRow['status'], string> = {
  verified: 'Verified transfer',
  unlinked: 'Savings account link changed or was removed',
  'account-unavailable': 'One of the accounts is unavailable',
  'transfer-changed': 'Transfer changed or is no longer verifiable',
};

type Cursor = { date: string; id: string };
type Review =
  | { kind: 'record'; candidate: SavingsTransferCandidateRow; revision: number }
  | { kind: 'remove'; receipt: SavingsTransferReceiptRow; revision: number };

function sameCandidate(current: SavingsTransferCandidateRow, reviewed: SavingsTransferCandidateRow) {
  return current.incoming_id === reviewed.incoming_id && current.outgoing_id === reviewed.outgoing_id &&
    current.incoming_updated_at === reviewed.incoming_updated_at && current.outgoing_updated_at === reviewed.outgoing_updated_at &&
    current.posted_on === reviewed.posted_on && current.amount_cents === reviewed.amount_cents;
}

type ReceiptProps = {
  id: string; name: string; revision: number; canFindTransfers: boolean; linkedAccountId?: string;
};

export function SavingsTransferEvidence({ active, visible = true, ...props }: ReceiptProps & {
  active: boolean; visible?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const { colors } = useTheme();
  return (
    <View className={open ? 'w-full min-w-0' : 'max-w-full'}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
        aria-controls={open && active && visible ? bodyId : undefined} accessibilityLabel={`Transfer receipts for ${props.name}`} onPress={() => setOpen(!open)}
        className="min-h-11 flex-row items-center justify-between gap-2 rounded-lg focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">Transfer receipts</Text>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
      </Pressable>
      {open && active ? <View nativeID={bodyId} className="pb-3">
        <TransferReceipts {...props} visible={visible} />
      </View> : null}
    </View>
  );
}

function TransferReceipts({ id, name, revision, canFindTransfers, linkedAccountId, visible }: ReceiptProps & { visible: boolean }) {
  const { client, session, mfaStatus, sessionScope, isCurrentSession } = useAuth();
  const online = useSyncExternalStore(listenOnline, isOnline, isOnline);
  const operation = useRef<AbortController | null>(null);
  const reviewFocus = useInlineFocus<'status'>();
  const activityButton = useRef<View>(null);
  const openModal = useRouteModal();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const calendar = useHouseholdCalendar();
  const requireCalendar = useRequireHouseholdCalendar();
  const calendarReady = calendar?.ready ?? true;
  const standaloneProfile = useQuery({ ...profileQuery(client), enabled: !calendar });
  const profile = calendar?.profile ?? standaloneProfile;
  const userId = session?.user.id;
  const householdId = mfaStatus === 'ready' && userId && (calendar || (profile.isSuccess && !profile.isPaused)) && profile.data?.id === userId ? profile.data.household_id : undefined;
  const scope = { householdId: householdId ?? '', id, revision };
  const evidenceKey = savingsTransferEvidenceKey(userId, householdId, id);
  const goalsKey = syncedSavingsGoalsKey(userId, householdId);
  const ready = calendarReady && visible && online && !!householdId;
  const [searching, setSearching] = useState(false);
  const [review, setReview] = useState<Review>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'idle' | 'writing' | 'checking' | 'unconfirmed'>('idle');
  const blocked = phase !== 'idle';
  const busy = phase === 'writing' || phase === 'checking';

  useLayoutEffect(() => {
    setSearching(false);
    setReview(undefined);
    setNotice('');
    setError('');
    setPhase('idle');
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [householdId, id, sessionScope]);
  useLayoutEffect(() => () => operation.current?.abort(), [calendarReady, visible]);

  const receiptOptions = (current: typeof scope) => infiniteQueryOptions({
    queryKey: [...evidenceKey, 'receipts', current.revision],
    queryFn: ({ pageParam, signal }) => withQueryDeadline(signal,
      (currentSignal) => fetchSavingsTransferReceipts(client, current, pageParam, currentSignal), CHECK_FAILED),
    initialPageParam: null as Cursor | null,
    getNextPageParam: (page) => page.length === SAVINGS_TRANSFER_PAGE_SIZE
      ? { date: page.at(-1)!.posted_on, id: page.at(-1)!.id } : undefined,
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const candidateOptions = (current: typeof scope) => infiniteQueryOptions({
    queryKey: [...evidenceKey, 'candidates', current.revision],
    queryFn: ({ pageParam, signal }) => withQueryDeadline(signal,
      (currentSignal) => fetchSavingsTransferCandidates(client, current, pageParam, currentSignal), CHECK_FAILED),
    initialPageParam: null as Cursor | null,
    getNextPageParam: (page) => page.length === SAVINGS_TRANSFER_PAGE_SIZE
      ? { date: page.at(-1)!.posted_on, id: page.at(-1)!.incoming_id } : undefined,
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const receipts = useInfiniteQuery({ ...receiptOptions(scope), enabled: ready });
  const candidates = useInfiniteQuery({ ...candidateOptions(scope), enabled: ready && canFindTransfers && searching });
  const checkingReceipts = receipts.isFetching && !receipts.isFetchingNextPage;
  const checkingCandidates = candidates.isFetching && !candidates.isFetchingNextPage;
  const receiptRows = online && receipts.isSuccess && !receipts.isPaused && !checkingReceipts ? receipts.data.pages.flat() : [];
  const candidateRows = online && candidates.isSuccess && !candidates.isPaused && !checkingCandidates && canFindTransfers ? candidates.data.pages.flat() : [];
  // A healthy balance does not need the parent's recovery lookup. Verify
  // ownership separately when an empty search offers a path to Activity.
  const checkActivity = ready && searching && canFindTransfers && !!linkedAccountId &&
    candidates.isSuccess && !candidates.isPaused && !checkingCandidates && !candidateRows.length;
  const access = usePlanAccounts(checkActivity);
  const activityAccountId = checkActivity && access.userId === userId && access.householdId === householdId &&
    access.accounts?.some((row) => row.id === linkedAccountId && row.owner_user_id === userId && !row.is_hidden)
    ? linkedAccountId : undefined;
  const reviewedCandidate = review?.kind === 'record'
    ? candidateRows.find((candidate) => sameCandidate(candidate, review.candidate)) : undefined;
  const reviewedReceipt = review?.kind === 'remove'
    ? receiptRows.find((receipt) => receipt.id === review.receipt.id) : undefined;
  const reviewing = review?.kind === 'record' ? reviewedCandidate : reviewedReceipt;
  const source = review?.kind === 'record' ? candidates : receipts;
  const canConfirm = ready && !blocked && review && review.revision === revision && !!reviewing && !source.isFetching && !source.isPaused;

  function requireWorkspace() {
    requireCalendar();
    if (!ready || !isOnline() || !isCurrentSession() || !navigation.isFocused()) throw new Error(CHECK_FAILED);
  }

  function select(action: Review) {
    if (blocked || operation.current) return;
    setNotice('');
    setReview(action);
  }

  async function confirm() {
    if (!canConfirm || !review || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPhase('writing');
    reviewFocus.request('status');
    try {
      await withRequestDeadline(async (signal) => {
        requireWorkspace();
        if (review.kind === 'record') await recordSavingsTransferReceipt(client, scope, review.candidate, signal);
        else await removeSavingsTransferReceipt(client, scope, review.receipt.id, signal);
      }, WRITE_UNCONFIRMED, 15_000, controller);
      if (operation.current !== controller || !isCurrentSession()) return;
      setReview(undefined);
      setPhase('idle');
      setNotice(review.kind === 'record' ? 'Transfer receipt saved.' : 'Transfer receipt removed.');
      void queryClient.invalidateQueries({ queryKey: goalsKey });
      void queryClient.invalidateQueries({ queryKey: evidenceKey });
    } catch {
      if (operation.current !== controller || !isCurrentSession()) return;
      setReview(undefined);
      setError(WRITE_UNCONFIRMED);
      setPhase('unconfirmed');
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }

  function closeReview() {
    if (!operation.current) setReview(undefined);
  }

  async function recheck() {
    if (!ready || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setReview(undefined);
    setError('');
    setNotice('');
    setPhase('checking');
    try {
      await withRequestDeadline(async (signal) => {
        requireWorkspace();
        const goals = await queryClient.fetchQuery({
          queryKey: goalsKey, retry: false, staleTime: 0,
          queryFn: ({ signal: querySignal }) => withQueryDeadline(querySignal,
            (currentSignal) => fetchSyncedSavingsGoals(client, scope.householdId, currentSignal), CHECK_FAILED),
        });
        requireWorkspace();
        const goal = goals.find((item) => item.id === id);
        if (signal.aborted || !goal) throw new Error(CHECK_FAILED);
        const latest = { ...scope, revision: goal.revision };
        await Promise.all([
          queryClient.fetchInfiniteQuery({ ...receiptOptions(latest), staleTime: 0 }),
          searching && goal.funding?.accountId
            ? queryClient.fetchInfiniteQuery({ ...candidateOptions(latest), staleTime: 0 }) : undefined,
        ]);
        requireWorkspace();
      }, CHECK_FAILED, 20_000, controller);
      if (operation.current !== controller || !isCurrentSession()) return;
      // The receipt list does not identify the original transaction. A fresh
      // list is safe to review, but matching the date and amount proves nothing.
      reviewFocus.request('status');
      setNotice('Transfer receipts refreshed. Review the current list before making another change.');
      setPhase('idle');
    } catch {
      if (operation.current !== controller || !isCurrentSession()) return;
      reviewFocus.request('status');
      setError(CHECK_FAILED);
      setPhase('unconfirmed');
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }

  if (!visible || !calendarReady) return null;
  if (!online || profile.isPaused) return <ErrorNotice message="Connect to verify transfer receipts." />;
  if (profile.isPending) return <Skeleton className="h-10 rounded-xl" />;
  if (!householdId) return <ErrorNotice message="Couldn’t verify your savings workspace." onRetry={() => { void profile.refetch(); }} />;

  return (
    <View className="gap-2">
      <Text className={DETAIL}>Receipts document posted transfers between accounts you own. Linked goal progress comes from the account balance.</Text>
      {notice ? <Text ref={reviewFocus.target('status')} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" className={DETAIL}>
        {notice}
      </Text> : null}
      {error || phase === 'checking' ? (
        <View className="items-start gap-1">
          <Text ref={reviewFocus.target('status')} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" className={DETAIL}>
            {error || 'Checking transfer receipts…'}
          </Text>
          <Button label="Check transfer receipts" variant="secondary" loading={phase === 'checking'} disabled={busy}
            onPress={() => { void recheck(); }} />
        </View>
      ) : null}
      {canFindTransfers ? (
        <Button label={searching ? 'Hide posted transfers' : 'Find posted transfers'} variant="secondary" className="self-start"
          disabled={blocked} onPress={() => { setSearching(!searching); setReview(undefined); }} />
      ) : null}
      {searching && canFindTransfers ? (
        <View className="gap-1">
          {candidates.isError || candidates.isPaused ? (
            <ErrorNotice message="Couldn’t verify eligible transfers." onRetry={blocked ? undefined : () => { void recheck(); }} />
          ) : candidates.isPending || checkingCandidates ? <Skeleton className="h-11 rounded-xl" /> : !candidateRows.length ? (
            <View className="items-start gap-1">
              <Text className={DETAIL}>No eligible posted transfers. In Activity, match the posted deposit to its withdrawal from another account you own. Pending and already saved transfers do not appear here.</Text>
              {activityAccountId ? <Button ref={activityButton} label="Open savings account activity" variant="ghost" disabled={blocked}
                onPress={(event) => {
                  if (ready && isOnline() && navigation.isFocused() && isCurrentSession() && !operation.current) {
                    openModal({ pathname: '/account/activity/[id]', params: { id: activityAccountId } }, event.currentTarget, () => activityButton.current);
                  }
                }} /> : null}
            </View>
          ) : candidateRows.map((candidate) => (
            <Pressable key={candidate.incoming_id} accessibilityRole="button" disabled={blocked || candidates.isFetching}
              accessibilityLabel={`Review ${formatMoney(candidate.amount_cents)} transfer from ${candidate.source_name} on ${formatFullDate(candidate.posted_on)}`}
              onPress={() => select({ kind: 'record', candidate, revision })}
              className="min-h-12 flex-row flex-wrap items-center justify-between gap-2 rounded-lg border-t border-ink-100 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800">
              <Text className={`min-w-[135px] flex-1 ${DETAIL}`}>{formatFullDate(candidate.posted_on)} · {candidate.source_name}</Text>
              <Money cents={candidate.amount_cents} size="sm" />
              <Text className="text-sm font-medium text-mint-800 dark:text-mint-200">Review transfer</Text>
            </Pressable>
          ))}
          {candidates.hasNextPage && candidates.isSuccess && !candidates.isPaused ? (
            <Button label="Older transfers" variant="ghost" className="self-start" disabled={blocked || candidates.isFetching}
              onPress={() => { void candidates.fetchNextPage(); }} />
          ) : null}
        </View>
      ) : null}
      <Text accessibilityRole="header" aria-level={4} className={HEADING}>Saved receipts</Text>
      {receipts.isError || receipts.isPaused ? (
        <ErrorNotice message="Couldn’t verify the saved transfer receipts." onRetry={blocked ? undefined : () => { void recheck(); }} />
      ) : receipts.isPending || checkingReceipts ? <Skeleton className="h-10 rounded-xl" /> : !receiptRows.length ? <Text className={DETAIL}>No transfer receipts saved yet.</Text> : receiptRows.map((receipt) => (
        <Pressable key={receipt.id} accessibilityRole="button" disabled={blocked || receipts.isFetching}
          accessibilityLabel={`Review removal of ${formatMoney(receipt.amount_cents)} receipt from ${formatFullDate(receipt.posted_on)}. ${STATUS[receipt.status]}`}
          onPress={() => select({ kind: 'remove', receipt, revision })}
          className="min-h-12 flex-row flex-wrap items-center justify-between gap-2 rounded-lg border-t border-ink-100 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800">
          <View className="min-w-[135px] flex-1">
            <Text className={HEADING}>{formatFullDate(receipt.posted_on)}</Text>
            <Text className={DETAIL}>{STATUS[receipt.status]}</Text>
          </View>
          <Money cents={receipt.amount_cents} size="sm" />
          <Text className="text-sm font-medium text-mint-800 dark:text-mint-200">Review removal</Text>
        </Pressable>
      ))}
      {receipts.hasNextPage && receipts.isSuccess && !receipts.isPaused ? (
        <Button label="Older receipts" variant="ghost" className="self-start" disabled={blocked || receipts.isFetching}
          onPress={() => { void receipts.fetchNextPage(); }} />
      ) : null}
      {review ? (
        <>
          <DialogFocusReturn />
          <BudgetDialog headingLevel={2} title={review.kind === 'record' ? 'Save transfer receipt' : 'Remove transfer receipt'}
            subtitle={name} busy={phase === 'writing'} close={closeReview}>
            {reviewing && review.revision === revision ? (
              <Text className={DETAIL}>{formatMoney(reviewing.amount_cents)} · {formatFullDate(reviewing.posted_on)}
                {review.kind === 'record' && reviewedCandidate ? ` · From ${reviewedCandidate.source_name}` : ''}
              </Text>
            ) : <Text className={DETAIL}>{source.isFetching ? 'Checking the transfer…' : 'The review changed. Select it again to continue.'}</Text>}
            <View className="flex-row flex-wrap gap-2">
              <Button label={review.kind === 'record' ? 'Save receipt' : 'Remove receipt'}
                variant={review.kind === 'record' ? 'primary' : 'danger'} disabled={!canConfirm}
                loading={phase === 'writing'} onPress={() => { void confirm(); }} />
              <Button label="Cancel" variant="ghost" disabled={phase === 'writing'} onPress={closeReview} />
            </View>
          </BudgetDialog>
        </>
      ) : null}
    </View>
  );
}
