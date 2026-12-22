import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';
import { onlineManager, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchSavingsTransferCandidates, fetchSavingsTransferReceipts, formatFullDate, formatMoney, profileQuery,
  recordSavingsTransferReceipt, removeSavingsTransferReceipt, savingsTransferEvidenceKey, SAVINGS_TRANSFER_PAGE_SIZE,
  syncedSavingsGoalsKey, type SavingsTransferCandidateRow, type SavingsTransferReceiptRow,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { Button, DecorativeIcon, ErrorNotice, Money, Skeleton } from '../ui';
import { useTheme } from '../../lib/theme';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DialogFocusReturn } from '../DialogFocusReturn';

const listenOnline = (listener: () => void) => onlineManager.subscribe(listener);
const isOnline = () => onlineManager.isOnline();


const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const HEADING = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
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

export function SavingsTransferEvidence({ id, name, revision, canFindTransfers, active, visible = true }: {
  id: string; name: string; revision: number; canFindTransfers: boolean; active: boolean; visible?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const { colors } = useTheme();
  return (
    <View className={open ? 'w-full min-w-0' : 'max-w-full'}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
        aria-controls={open && active ? bodyId : undefined} accessibilityLabel={`Transfer receipts for ${name}`} onPress={() => setOpen(!open)}
        className="min-h-11 flex-row items-center justify-between gap-2 rounded-lg focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">Transfer receipts</Text>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
      </Pressable>
      {open && active ? <View nativeID={bodyId} className="pb-3">
        <TransferReceipts id={id} name={name} revision={revision} canFindTransfers={canFindTransfers} visible={visible} />
      </View> : null}
    </View>
  );
}

function TransferReceipts({ id, name, revision, canFindTransfers, visible }: {
  id: string; name: string; revision: number; canFindTransfers: boolean; visible: boolean;
}) {
  const { client, session, mfaStatus } = useAuth();
  const online = useSyncExternalStore(listenOnline, isOnline, isOnline);
  const reviewInFlight = useRef(false);
  const reviewFocus = useInlineFocus<'saved'>();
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
  const [searching, setSearching] = useState(false);
  const [review, setReview] = useState<Review>();
  const [notice, setNotice] = useState('');
  const receipts = useInfiniteQuery({
    queryKey: [...evidenceKey, 'receipts', revision],
    queryFn: ({ pageParam, signal }) => fetchSavingsTransferReceipts(client, scope, pageParam, signal),
    initialPageParam: null as Cursor | null,
    getNextPageParam: (page) => page.length === SAVINGS_TRANSFER_PAGE_SIZE
      ? { date: page.at(-1)!.posted_on, id: page.at(-1)!.id } : undefined,
    enabled: calendarReady && visible && online && !!householdId, gcTime: 0, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const candidates = useInfiniteQuery({
    queryKey: [...evidenceKey, 'candidates', revision],
    queryFn: ({ pageParam, signal }) => fetchSavingsTransferCandidates(client, scope, pageParam, signal),
    initialPageParam: null as Cursor | null,
    getNextPageParam: (page) => page.length === SAVINGS_TRANSFER_PAGE_SIZE
      ? { date: page.at(-1)!.posted_on, id: page.at(-1)!.incoming_id } : undefined,
    enabled: calendarReady && visible && online && !!householdId && canFindTransfers && searching, gcTime: 0, refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const checkingReceipts = receipts.isFetching && !receipts.isFetchingNextPage;
  const checkingCandidates = candidates.isFetching && !candidates.isFetchingNextPage;
  const receiptRows = online && receipts.isSuccess && !receipts.isPaused && !checkingReceipts ? receipts.data.pages.flat() : [];
  const candidateRows = online && candidates.isSuccess && !candidates.isPaused && !checkingCandidates && canFindTransfers ? candidates.data.pages.flat() : [];
  const reviewedCandidate = review?.kind === 'record'
    ? candidateRows.find((candidate) => sameCandidate(candidate, review.candidate)) : undefined;
  const reviewedReceipt = review?.kind === 'remove'
    ? receiptRows.find((receipt) => receipt.id === review.receipt.id) : undefined;
  const changing = useMutation({
    meta: { shareChanges: false },
    networkMode: 'always',
    retry: false,
    mutationFn: async (action: Review) => {
      requireCalendar();
      if (!isOnline()) throw new Error('Connect to update transfer receipts.');
      if (!householdId || action.revision !== revision) throw new Error('This goal changed. Review the latest transfers.');
      if (action.kind === 'record') await recordSavingsTransferReceipt(client, scope, action.candidate);
      else await removeSavingsTransferReceipt(client, scope, action.receipt.id);
    },
    onSuccess: async (_result, action) => {
      setReview(undefined);
      setNotice(action.kind === 'record' ? 'Transfer receipt saved.' : 'Transfer receipt removed.');
      await queryClient.invalidateQueries({ queryKey: syncedSavingsGoalsKey(userId, householdId) });
      await queryClient.invalidateQueries({ queryKey: evidenceKey });
    },
  });
  const reviewing = review?.kind === 'record' ? reviewedCandidate : reviewedReceipt;
  const source = review?.kind === 'record' ? candidates : receipts;
  const canConfirm = calendarReady && visible && online && review && review.revision === revision && !!reviewing && !source.isFetching && !source.isPaused && !changing.isPending;

  function select(action: Review) {
    changing.reset();
    setNotice('');
    setReview(action);
  }

  async function confirm() {
    if (!canConfirm || !review || reviewInFlight.current) return;
    reviewInFlight.current = true;
    reviewFocus.request('saved');
    try {
      await changing.mutateAsync(review);
    } catch {
      reviewFocus.cancel();
    } finally {
      reviewInFlight.current = false;
    }
  }

  function closeReview() {
    if (reviewInFlight.current) return;
    setReview(undefined);
    changing.reset();
  }

  function recheck() {
    closeReview();
    void queryClient.invalidateQueries({ queryKey: syncedSavingsGoalsKey(userId, householdId) });
    void queryClient.invalidateQueries({ queryKey: evidenceKey });
  }

  if (!online || profile.isPaused) return <ErrorNotice message="Connect to verify transfer receipts." />;
  if (profile.isPending) return <Skeleton className="h-10 rounded-xl" />;
  if (!householdId) return <ErrorNotice message="Couldn’t verify your savings workspace." onRetry={() => { void profile.refetch(); }} />;

  return (
    <View className="gap-2">
      <Text className={DETAIL}>Receipts document posted transfers between accounts you own. Linked goal progress comes from the account balance.</Text>
      {notice ? <Text ref={reviewFocus.target('saved')} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" className={DETAIL}>
        {notice}
      </Text> : null}
      {canFindTransfers ? (
        <Button label={searching ? 'Hide posted transfers' : 'Find posted transfers'} variant="secondary" className="self-start"
          disabled={changing.isPending} onPress={() => { setSearching(!searching); setReview(undefined); changing.reset(); }} />
      ) : null}
      {searching && canFindTransfers ? (
        <View className="gap-1">
          {candidates.isError || candidates.isPaused ? (
            <ErrorNotice message="Couldn’t verify eligible transfers." onRetry={recheck} />
          ) : candidates.isPending || checkingCandidates ? <Skeleton className="h-11 rounded-xl" /> : !candidateRows.length ? (
            <Text className={DETAIL}>No eligible posted transfers to this savings account are available. Pending and already saved transfers do not appear here.</Text>
          ) : candidateRows.map((candidate) => (
            <Pressable key={candidate.incoming_id} accessibilityRole="button" disabled={changing.isPending || candidates.isFetching}
              accessibilityLabel={`Review ${formatMoney(candidate.amount_cents)} transfer from ${candidate.source_name} on ${formatFullDate(candidate.posted_on)}`}
              onPress={() => select({ kind: 'record', candidate, revision })}
              className="min-h-12 flex-row flex-wrap items-center justify-between gap-2 rounded-lg border-t border-ink-100 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800">
              <Text className={`min-w-[135px] flex-1 ${DETAIL}`}>{formatFullDate(candidate.posted_on)} · {candidate.source_name}</Text>
              <Money cents={candidate.amount_cents} size="sm" />
              <Text className="text-sm font-medium text-mint-800 dark:text-mint-200">Review transfer</Text>
            </Pressable>
          ))}
          {candidates.hasNextPage && candidates.isSuccess && !candidates.isPaused ? (
            <Button label="Older transfers" variant="ghost" className="self-start" disabled={candidates.isFetching}
              onPress={() => { void candidates.fetchNextPage(); }} />
          ) : null}
        </View>
      ) : null}
      <Text accessibilityRole="header" aria-level={4} className={HEADING}>Saved receipts</Text>
      {receipts.isError || receipts.isPaused ? (
        <ErrorNotice message="Couldn’t verify the saved transfer receipts." onRetry={recheck} />
      ) : receipts.isPending || checkingReceipts ? <Skeleton className="h-10 rounded-xl" /> : !receiptRows.length ? <Text className={DETAIL}>No transfer receipts saved yet.</Text> : receiptRows.map((receipt) => (
        <Pressable key={receipt.id} accessibilityRole="button" disabled={changing.isPending || receipts.isFetching}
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
        <Button label="Older receipts" variant="ghost" className="self-start" disabled={receipts.isFetching}
          onPress={() => { void receipts.fetchNextPage(); }} />
      ) : null}
      {review ? (
        <>
          <DialogFocusReturn />
          <BudgetDialog headingLevel={2} title={review.kind === 'record' ? 'Save transfer receipt' : 'Remove transfer receipt'}
            subtitle={name} busy={changing.isPending} close={closeReview}>
            {reviewing && review.revision === revision ? (
              <Text className={DETAIL}>{formatMoney(reviewing.amount_cents)} · {formatFullDate(reviewing.posted_on)}
                {review.kind === 'record' && reviewedCandidate ? ` · From ${reviewedCandidate.source_name}` : ''}
              </Text>
            ) : <Text className={DETAIL}>{source.isFetching ? 'Checking the transfer…' : 'The review changed. Select it again to continue.'}</Text>}
            {changing.error ? <ErrorNotice message={changing.error.message} onRetry={recheck} /> : null}
            <View className="flex-row flex-wrap gap-2">
              <Button label={review.kind === 'record' ? 'Save receipt' : 'Remove receipt'}
                variant={review.kind === 'record' ? 'primary' : 'danger'} disabled={!canConfirm}
                loading={changing.isPending} onPress={() => { void confirm(); }} />
              <Button label="Cancel" variant="ghost" disabled={changing.isPending} onPress={closeReview} />
            </View>
          </BudgetDialog>
        </>
      ) : null}
    </View>
  );
}
