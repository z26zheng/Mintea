import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  approvePlaidActivityReview, fetchPlaidActivityReviews, formatFullDate, profileQuery, restorePlaidActivityAllocations,
  reportingTimestampFormatter, syncIssueNotice, syncPlaidItem, type PlaidActivityReview,
} from '@mintea/core';
import { useAuth } from '../../lib/auth';
import { withQueryDeadline, withRequestDeadline } from '../../lib/requestDeadline';
import { useRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';
import { Button, Card, ErrorNotice, Money } from '../ui';
import { bankReviewStatus, type BankReviewAction } from './bankReviewState';
import { SettingsHeading } from './SettingsLinks';
import { settingsBankReviewKey } from './settingsMutations';

const body = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const title = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const REVIEW_BATCH = 50;
const offlineReview = new Error('Connect to the internet to continue this bank review.');

type FocusRequest = { id: string; priorState: PlaidActivityReview['state'] };

function CorrectionAmount({ label, amount, currency, date }: {
  label: string; amount: number; currency: string; date: string;
}) {
  return (
    <View className="min-w-[112px] max-w-full flex-1 gap-1">
      <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">{label} · {currency}</Text>
      <Money cents={amount} currency={currency} size="lg" />
      <Text className="text-xs leading-4 text-ink-600 dark:text-ink-300">{formatFullDate(date)}</Text>
    </View>
  );
}

function ReviewCard({ review, detected, request, changed, fallback, refreshing }: {
  review: PlaidActivityReview;
  detected: string | null;
  request: FocusRequest | null;
  changed: (request: FocusRequest | null, showHistory?: boolean) => void;
  fallback: () => unknown;
  refreshing: boolean;
}) {
  const { client, sessionScope } = useAuth();
  const cache = useQueryClient();
  const openModal = useRouteModal();
  const transactionButton = useRef<View>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const liveReview = useRef<(Pick<PlaidActivityReview, 'id' | 'revision'> & { session: object }) | null>(null);
  const submittedScope = useRef<object | null>(null);
  useLayoutEffect(() => {
    liveReview.current = { session: sessionScope, id: review.id, revision: review.revision };
    return () => { liveReview.current = null; };
  }, [sessionScope, review.id, review.revision]);
  const { colors, isDark } = useTheme();
  const status = bankReviewStatus(review);
  const stateLabel = useRef<Text>(null);
  const returned = review.kind === 'transfer_removal' && review.state === 'applied' && Boolean(review.applied_transaction_id);
  const needsAttention = review.state === 'pending' || returned;
  useEffect(() => {
    if (request?.id !== review.id || request.priorState === review.state || !stateLabel.current) return;
    changed(null);
    // Never pull focus out of a control the reader moved to during a refresh.
    if (Platform.OS === 'web') {
      if (document.activeElement === document.body) stateLabel.current.focus();
    } else {
      AccessibilityInfo.sendAccessibilityEvent(stateLabel.current, 'focus');
    }
  }, [changed, request, review.id, review.state]);
  const isSplit = review.kind === 'split_currency';
  const isRemoval = review.kind === 'transfer_removal';
  const mutation = useMutation({
    mutationKey: settingsBankReviewKey,
    networkMode: 'always',
    retry: false,
    mutationFn: async (action: BankReviewAction) => {
      if (!submittedScope.current || liveReview.current !== submittedScope.current) throw new Error('The bank review changed.');
      setNotice(null);
      if (!onlineManager.isOnline()) throw offlineReview;
      if (action === 'sync') {
        if (!review.item_id) throw new Error('This bank connection is unavailable. Review your connections and try again.');
        const result = await syncPlaidItem(client, review.item_id, { transactionsOnly: true });
        if (result.activityReviewsRequired) return 'The bank update changed or another correction needs review.';
        return syncIssueNotice(result)?.message ?? null;
      }
      await withRequestDeadline((signal) => action === 'restore' ? restorePlaidActivityAllocations(client, review, signal)
        : approvePlaidActivityReview(client, review, action === 'approve', signal),
      'Could not confirm the bank review change. Check the current review before trying again.');
      return null;
    },
    onSuccess: (message, action) => {
      if (liveReview.current !== submittedScope.current) return;
      setNotice(message);
      if (!message) changed({ id: review.id, priorState: review.state }, action === 'sync');
    },
    onSettled: (_, error) => {
      submittedScope.current = null;
      // Keep exit available during readback. The card waits for fresh review data.
      if (error !== offlineReview) void cache.invalidateQueries();
    },
  });
  const busy = mutation.isPending || refreshing;
  function run(action: BankReviewAction) {
    const scope = liveReview.current;
    if (!scope || scope.session !== sessionScope || scope.id !== review.id || scope.revision !== review.revision ||
        busy || submittedScope.current) return;
    submittedScope.current = scope;
    mutation.mutate(action);
  }

  return (
    <Card className="gap-4 p-4 sm:p-5">
      <View className="flex-row flex-wrap items-start justify-between gap-2">
        <View className="min-w-[120px] max-w-full flex-1 gap-0.5">
          <Text accessibilityRole="header" aria-level={4} className="text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{review.description}</Text>
          <Text className={body}>{review.account_name}</Text>
        </View>
        <View className={`max-w-full flex-row items-center gap-1.5 rounded-full px-2.5 py-1 ${needsAttention
          ? 'bg-amber-50 dark:bg-amber-950' : 'bg-mint-50 dark:bg-mint-950'}`}>
          <Ionicons aria-hidden accessible={false} name={returned ? 'refresh-outline' : needsAttention ? 'time-outline' : 'checkmark-circle'}
            size={15} color={needsAttention ? isDark ? '#FCD34D' : '#92400E' : colors.accent} />
          <Text ref={stateLabel} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite"
            className={`min-w-0 shrink text-xs font-semibold ${needsAttention
              ? 'text-amber-900 dark:text-amber-200' : 'text-mint-800 dark:text-mint-200'}`}>{status.label}</Text>
        </View>
      </View>
      <View className="flex-row flex-wrap gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950/70 sm:p-4">
        <CorrectionAmount label={isRemoval ? 'Before removal' : 'Saved'} amount={review.old_amount} currency={review.old_currency} date={review.old_date} />
        {isRemoval ? <Text className={body}>Bank reported a removal</Text>
          : <CorrectionAmount label="Bank" amount={review.bank_amount} currency={review.bank_currency} date={review.bank_date} />}
      </View>
      {isSplit ? (
        <View className="gap-1.5">
          <Text className={title}>Original split · {review.old_currency}</Text>
          {review.allocations.map((part, index) => (
            <View key={index} className="flex-row flex-wrap items-baseline justify-between gap-x-3">
              <Text className={`min-w-[100px] flex-1 ${body}`}>{part.description}</Text>
              <Money cents={part.amount_cents} currency={part.currency} size="sm" />
            </View>
          ))}
        </View>
      ) : null}
      <View className="gap-1">
        <Text className={body}>{status.message}</Text>
        {detected ? <Text className="text-xs leading-4 text-ink-600 dark:text-ink-400">Review opened {detected}</Text> : null}
      </View>
      {mutation.error ? <ErrorNotice message={mutation.error.message} /> : null}
      {notice ? <Text accessibilityLiveRegion="polite" className={body}>{notice}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {review.state === 'pending' ? (
          <Button label={isRemoval ? 'Approve bank removal' : 'Approve bank correction'}
            loading={mutation.isPending} disabled={busy} onPress={() => run('approve')} />
        ) : review.state === 'approved' ? (
          <>
            <Button label="Refresh this bank" disabled={busy} onPress={() => run('sync')} />
            <Button label="Withdraw approval" variant="secondary" disabled={busy} onPress={() => run('revoke')} />
          </>
        ) : (
          <>
            {review.applied_transaction_id ? <Button ref={transactionButton} label="Open current transaction" variant="secondary" disabled={mutation.isPending}
              onPress={() => openModal({ pathname: '/transaction/[id]', params: { id: review.applied_transaction_id! } },
                transactionButton.current, fallback)} /> : null}
            {review.can_restore ? <Button label="Restore saved allocations" loading={mutation.isPending} disabled={busy}
              onPress={() => run('restore')} /> : null}
          </>
        )}
      </View>
    </Card>
  );
}

export function PlaidActivityReviews({ fallback }: { fallback: () => unknown }) {
  const { client, session } = useAuth();
  const profile = useQuery({ ...profileQuery(client), enabled: Boolean(session) });
  const householdId = profile.data?.id === session?.user.id ? profile.data?.household_id : undefined;
  const reviews = useQuery({
    queryKey: ['plaid-activity-reviews', session?.user.id, householdId],
    queryFn: ({ signal }) => withQueryDeadline(signal, (current) => fetchPlaidActivityReviews(client, current), 'Could not load bank activity reviews.'),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    enabled: Boolean(householdId),
    retry: false,
  });
  const [showHistory, setShowHistory] = useState(false);
  const [activeLimit, setActiveLimit] = useState(REVIEW_BATCH);
  const [historyLimit, setHistoryLimit] = useState(REVIEW_BATCH);
  const [request, setRequest] = useState<FocusRequest | null>(null);
  const historyButton = useRef<View>(null);
  const active = reviews.data?.filter(({ state }) => state === 'pending' || state === 'approved') ?? [];
  const history = reviews.data?.filter(({ state }) => state === 'applied' || state === 'restored') ?? [];
  const requestedHistoryIndex = request ? history.findIndex(({ id }) => id === request.id) : -1;
  useEffect(() => {
    if (requestedHistoryIndex >= historyLimit) setHistoryLimit(requestedHistoryIndex + 1);
  }, [historyLimit, requestedHistoryIndex]);
  const fallbackFromReview = () => historyButton.current ?? fallback();
  function changed(next: FocusRequest | null, reveal = false) {
    setRequest(next);
    if (reveal) setShowHistory(true);
  }
  if (!householdId || reviews.isPaused || !reviews.isFetchedAfterMount) return null;
  if (reviews.isError) return <ErrorNotice message="Could not load bank activity reviews." onRetry={() => { void reviews.refetch(); }} />;
  if (!active.length && !history.length) return null;

  const format = reportingTimestampFormatter(profile.data?.timezone ?? '');
  const card = (review: (typeof active)[number]) => (
    <ReviewCard key={review.id} review={review} detected={format(new Date(review.created_at))}
      request={request} changed={changed} fallback={fallbackFromReview} refreshing={reviews.isFetching} />
  );
  return (
    <View className="gap-3">
      <SettingsHeading>Bank activity reviews</SettingsHeading>
      {active.slice(0, activeLimit).map(card)}
      {active.length > activeLimit ? <Button label="Show more bank reviews" variant="secondary"
        onPress={() => setActiveLimit((limit) => limit + REVIEW_BATCH)} /> : null}
      {history.length ? <Button ref={historyButton} label={showHistory ? 'Hide past corrections' : 'Show past corrections'}
        variant="secondary" expanded={showHistory} onPress={() => setShowHistory((show) => !show)} /> : null}
      {showHistory ? history.slice(0, historyLimit).map(card) : null}
      {showHistory && history.length > historyLimit ? <Button label="Show more past corrections" variant="secondary"
        onPress={() => setHistoryLimit((limit) => limit + REVIEW_BATCH)} /> : null}
    </View>
  );
}
