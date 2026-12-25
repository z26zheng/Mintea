import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import {
  ASSISTED_BILL_EVENT_LABELS,
  addBillDays,
  assistedBillEvidenceGuide,
  assistedBillHistory,
  assistedBillRequestDetail,
  assistedBillStatus,
  assistedQuoteCost,
  formatExactMoney,
  formatFullDate,
  isValidIsoDate,
  resolveAssistedBill,
  type AssistedBillCase,
  type AssistedBillQuote,
  type AssistedBillResolution,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { copyBillRequest } from '../lib/copyBillRequest';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { useTheme } from '../lib/theme';
import { BillDateInput } from './BillDateInput';
import { BillPrivateRequest } from './BillPrivateRequest';
import { BudgetDialog } from './budget/BudgetDialog';
import { Button, DecorativeIcon, ErrorNotice, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const panel = 'gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
const officialLink = /^https:\/\/([a-z0-9]+[a-z0-9-]*\.)+[a-z]{2,}(\/[A-Za-z0-9/_~.-]*)?$/;
const zonedTime = /[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const resultLabels = {
  provider_declined: 'The provider declined the concierge request. You can still ask them directly.',
  owner_required: 'The provider needs to hear from the account holder. Use the provider’s official support channel to continue.',
  no_eligible_offer: 'The concierge did not find a lower-price offer with verifiable terms for this request.',
  terms_unverified: 'The concierge could not verify the complete terms. Ask for written details before making a decision.',
};
const handoffs = {
  cancel_online: 'Open the provider’s billing or subscription settings. Review the effective date and final charges before confirming cancellation.',
  contact_support: 'Contact the provider’s billing support as the account holder. Ask them to confirm the final charge and effective date in writing.',
  store_subscription: 'Open your subscriptions in the store account that bills you. Cancel there and save the store’s confirmation.',
};
const serviceLabels = { same: 'Same service', reduced: 'Reduced service', bundle: 'Bundled service' };
const actionLabels: Record<AssistedBillResolution, string> = {
  confirmed_offer: 'Record offer acceptance',
  confirmed_cancelled: 'Record confirmed cancellation',
  withdrawn: 'Confirm withdrawal',
  closed_without_change: 'Confirm close request',
};
const decisionTitles: Record<AssistedBillResolution, string> = {
  confirmed_offer: 'Review accepted offer',
  confirmed_cancelled: 'Review confirmed cancellation',
  withdrawn: 'Review permission withdrawal',
  closed_without_change: 'Review request closure',
};

export function AssistedBillOffer({ quote, currency, baseline, today }: {
  quote: AssistedBillQuote; currency: string; baseline: number | null; today: string;
}) {
  const cost = assistedQuoteCost(quote, baseline);
  const money = (amount: number) => formatExactMoney(amount, currency);
  const billsAfterIntro = quote.renewal === 'month_to_month' || quote.intro_months < quote.commitment_months;
  return (
    <View className="gap-3 rounded-2xl bg-mint-50 p-4 dark:bg-mint-950">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={strong}>Provider offer · {serviceLabels[quote.service]}</Text>
        <Text className="text-2xl font-semibold tabular-nums text-mint-900 dark:text-mint-100 web:[overflow-wrap:anywhere]">{currency} · {money(cost.totalCents)}</Text>
        <Text className={detail}>Total over {cost.months} months if you keep this plan for the full comparison period.</Text>
      </View>
      <View className="gap-1.5">
        {quote.intro_cents === null ? null : <Text className={detail}>First {quote.intro_months} {quote.intro_months === 1 ? 'month' : 'months'} · {money(quote.intro_cents)} per month</Text>}
        {billsAfterIntro ? <Text className={detail}>{quote.intro_cents === null ? 'Monthly price' : 'After promotion'} · {money(quote.monthly_cents)} per month</Text> : null}
        <Text className={detail}>One-time charges · {money(quote.setup_cents)}</Text>
        <Text className={detail}>Maximum early exit fee · {money(quote.exit_cents)}</Text>
        <Text className={detail}>{quote.commitment_months ? `${quote.commitment_months}-month commitment` : 'Month to month'} · {quote.renewal === 'ends' ? 'Service ends at the end of the term' : 'Renews monthly at the ongoing price'}</Text>
        <Text className={detail}>{quote.expires_on < today ? 'Offer expired' : 'Offer available through'} {formatFullDate(quote.expires_on)} UTC.</Text>
        <Text className={detail}>Monthly prices and one-time charges include tax and required fees. The early exit fee applies only if you end the plan early.</Text>
      </View>
      {cost.differenceCents !== null && cost.baselineCents !== null ? (
        <Text className={strong}>
          Recorded schedule at intake over the same period · {money(cost.baselineCents)}. {cost.differenceCents === 0 ? 'Same projected cost.'
            : `Offer is ${money(Math.abs(cost.differenceCents))} ${cost.differenceCents > 0 ? 'lower' : 'higher'} than your recorded schedule.`}
        </Text>
      ) : null}
      <Text className={detail}>Verify the written terms, start date, and final price directly with the provider before accepting.</Text>
    </View>
  );
}

function ProviderHandoff({ item, authorized }: { item: AssistedBillCase; authorized: boolean }) {
  const [notice, setNotice] = useState('');
  const canLink = authorized && officialLink.test(item.provider.url);
  const href = item.provider.url;
  return (
    <View className={panel}>
      <Text accessibilityRole="header" aria-level={3} className={strong}>Continue with {item.provider.name}</Text>
      <Text className={detail}>Use the provider’s official account or support channel. If they ask which Mintea request this is, share the reference below. Verify your account directly with the provider.</Text>
      <Text selectable className={`${strong} web:[overflow-wrap:anywhere]`}>{item.reference}</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Copy reference" variant="secondary" onPress={() => {
          void copyBillRequest(item.reference).then(() => setNotice('Reference copied.'), () => setNotice('Select the reference text to copy it.'));
        }} />
        {canLink ? (
          <Pressable accessibilityRole="link" className={`min-h-11 justify-center rounded-xl px-3 ${focus}`}
            {...(Platform.OS === 'web' ? { href, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } }
              : { onPress: () => { void Linking.openURL(href).catch(() => setNotice('Open the provider’s official app or website to continue.')); } })}>
            <Text className="font-semibold text-mint-800 dark:text-mint-300">Open official provider site</Text>
          </Pressable>
        ) : null}
      </View>
      {notice ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{notice}</Text> : null}
    </View>
  );
}

function caseSummary(item: AssistedBillCase, name: string | undefined, now: Date) {
  const savedDate = item.created_at.slice(0, 10);
  const parsed = isValidIsoDate(savedDate) && zonedTime.test(item.created_at) ? Date.parse(item.created_at) : NaN;
  const utc = Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
  const date = utc?.slice(0, 10) ?? savedDate;
  return {
    title: `${item.provider.name} · ${item.kind === 'cancel' ? 'Cancellation' : 'Negotiation'}`,
    name: name && name !== item.provider.name ? name : undefined,
    status: assistedBillStatus(item, now),
    date: isValidIsoDate(date) ? formatFullDate(date) : 'Date unavailable',
    time: utc ? `${utc.slice(11, 19)} UTC` : undefined,
  };
}

type RequestSummary = ReturnType<typeof caseSummary> & { distinction?: string };

function requestHistoryRows(items: AssistedBillCase[], titleFor: (billId: string) => string | undefined, now: Date) {
  const groups = new Map<string, RequestSummary[]>();
  const rows = items.map((entry) => {
    const summary: RequestSummary = caseSummary(entry, entry.bill_id ? titleFor(entry.bill_id) : undefined, now);
    const signature = JSON.stringify([summary.title, summary.name, summary.status, summary.date]);
    const group = groups.get(signature);
    if (group) group.push(summary);
    else groups.set(signature, [summary]);
    return { entry, summary };
  });
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const byTime = new Map<string | undefined, RequestSummary[]>();
    for (const summary of group) {
      const simultaneous = byTime.get(summary.time);
      if (simultaneous) simultaneous.push(summary);
      else byTime.set(summary.time, [summary]);
    }
    // The history is already in server order. Only rows that share the same
    // displayed time need a number, so no identifier has to be shown or read.
    for (const [time, simultaneous] of byTime) {
      simultaneous.forEach((summary, index) => {
        const number = simultaneous.length > 1 ? `Request ${index + 1} of ${simultaneous.length}` : undefined;
        summary.distinction = [time, number].filter(Boolean).join(' · ') || 'Time unavailable';
      });
    }
  }
  return rows;
}

function CaseSummary({ summary }: { summary: RequestSummary }) {
  return (
    <View className="min-w-0 flex-1 gap-1">
      <Text className={strong}>{summary.title}</Text>
      {summary.name ? <Text className={detail}>{summary.name}</Text> : null}
      <Text className={detail}>{[summary.status, summary.date, summary.distinction].filter(Boolean).join(' · ')}</Text>
    </View>
  );
}

type Confirmation = { caseId: string; revision: number; action: AssistedBillResolution };
type OutcomeAttempt = Confirmation & { date: string | null; viewer: string; acknowledged: boolean };
const confirmsWithDate = (action: AssistedBillResolution) => action === 'confirmed_cancelled' || action === 'confirmed_offer';
const isTerminal = (item: AssistedBillCase) => item.status === 'closed' || item.status === 'withdrawn';
const billHistoryKey = (viewer: string | null) => ['assisted-bill-history', viewer] as const;
const followUpKey = (viewer: string | null) => [...billHistoryKey(viewer), 'follow-up'] as const;
const nextHistoryCursor = (page: AssistedBillCase[]) => page.length === 20 ? page.at(-1)?.id : undefined;
const olderRequestsUnavailable = 'Could not check older private bill requests.';
const recordedMessage = (action: AssistedBillResolution) => action === 'withdrawn' ? 'Permission withdrawn.'
  : action === 'closed_without_change' ? 'Request closed without recording a provider outcome.' : 'Request outcome recorded.';

function needsFollowUp(item: AssistedBillCase, now: number) {
  if (item.status === 'ready') return true;
  const open = item.status === 'queued' || item.status === 'working';
  return open && (item.service_paused === true || !item.authorized || Date.parse(item.expires_at) <= now);
}

export function useAssistedBillFollowUp(active: boolean) {
  const { client, session, queryViewer, mfaStatus, isCurrentSession } = useAuth();
  const canCheck = active && mfaStatus === 'ready' && Boolean(queryViewer && queryViewer === session?.user.id);
  const query = useQuery({
    // Stop observing the owner's query when Bills goes away or opens a dialog.
    queryKey: followUpKey(canCheck ? queryViewer : null),
    enabled: canCheck,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    queryFn: async ({ signal }) => {
      const unavailable = 'Could not check your private bill requests.';
      if (!canCheck || !isCurrentSession()) throw new Error(unavailable);
      // Older open requests can be buried under closed history. Use one deadline
      // for the scan and keep only the boolean cue in the cache.
      return withQueryDeadline(signal, async (requestSignal) => {
        let cursor: string | undefined;
        const checked = new Set<string>();
        do {
          if (requestSignal.aborted || !isCurrentSession()) throw new Error(unavailable);
          const page = await assistedBillHistory(client, cursor, requestSignal);
          if (requestSignal.aborted || !isCurrentSession()) throw new Error(unavailable);
          const now = Date.now();
          if (page.some((item) => needsFollowUp(item, now))) return true;
          cursor = nextHistoryCursor(page);
          if (cursor && checked.has(cursor)) throw new Error(unavailable);
          if (cursor) checked.add(cursor);
        } while (cursor);
        return false;
      }, unavailable);
    },
  });
  return {
    hasFollowUp: canCheck && query.isSuccess && query.isFetchedAfterMount && !query.isPlaceholderData && query.fetchStatus === 'idle' &&
      query.data === true && isCurrentSession(),
    refresh: () => {
      if (canCheck && isCurrentSession()) void query.refetch({ cancelRefetch: false });
    },
  };
}

export function AssistedBillHistory({ initialId, initialFollowUp = false, close, titleFor, canReviewSchedule, reviewSchedule,
  visible = true, backLabel, notice, browseBills }: {
  initialId?: string | undefined;
  initialFollowUp?: boolean | undefined;
  visible?: boolean;
  backLabel?: string | undefined;
  notice?: string | null;
  browseBills?: (() => void) | undefined;
  close: () => void;
  titleFor: (billId: string) => string | undefined;
  canReviewSchedule: (item: AssistedBillCase) => boolean;
  reviewSchedule: (item: AssistedBillCase) => void;
}) {
  const { client, session, queryViewer, mfaStatus, isCurrentSession } = useAuth();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState(initialId);
  const [onlyFollowUp, setOnlyFollowUp] = useState(initialFollowUp);
  const [findOlderFollowUps, setFindOlderFollowUps] = useState(initialFollowUp);
  const [returnId, setReturnId] = useState<string | undefined>();
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [date, setDate] = useState('');
  const [ack, setAck] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [outcomeCheck, setOutcomeCheck] = useState<{ attempt: OutcomeAttempt; stillOpen: boolean } | null>(null);
  const pending = useRef(false);
  const requestRow = useRef<View>(null);
  const active = useRef(false);
  const intent = useRef<{ input: string; key: string } | null>(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const owner = mfaStatus === 'ready' && queryViewer === session?.user.id && isCurrentSession() ? queryViewer : null;
  const history = useInfiniteQuery({
    queryKey: billHistoryKey(owner),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => assistedBillHistory(client, pageParam ?? undefined, signal),
    getNextPageParam: nextHistoryCursor,
    enabled: visible && Boolean(owner),
    gcTime: 0,
    retry: false,
    refetchInterval: visible ? 30_000 : false,
    refetchOnWindowFocus: 'always',
  });
  const summaryTime = new Date();
  const rows = requestHistoryRows(owner ? history.data?.pages.flat() ?? [] : [], titleFor, summaryTime);
  // Filter after loading the server pages so pagination and row identity stay stable.
  const verifiedHistory = visible && Boolean(owner) && history.isSuccess && history.isFetchedAfterMount &&
    !history.isPaused && !history.isPlaceholderData;
  const followUps = verifiedHistory ? rows.filter(({ entry }) => needsFollowUp(entry, summaryTime.getTime())) : [];
  const olderCursor = findOlderFollowUps && onlyFollowUp && !selectedId && verifiedHistory && !followUps.length && history.hasNextPage
    ? nextHistoryCursor(history.data?.pages.at(-1) ?? []) : undefined;
  const olderHistory = useQuery({
    // Stop observing the lookup when the filtered list is no longer visible.
    queryKey: [...billHistoryKey(olderCursor ? owner : null), 'older-follow-up', olderCursor],
    enabled: Boolean(olderCursor),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (!olderCursor || !isCurrentSession()) throw new Error(olderRequestsUnavailable);
      return withQueryDeadline(signal, async (requestSignal) => {
        const pages: AssistedBillCase[][] = [];
        const pageParams: string[] = [];
        const seen = new Set(history.data?.pageParams);
        let cursor: string | undefined = olderCursor;
        if (seen.has(cursor)) throw new Error(olderRequestsUnavailable);
        do {
          if (requestSignal.aborted || !isCurrentSession()) throw new Error(olderRequestsUnavailable);
          seen.add(cursor);
          const page = await assistedBillHistory(client, cursor, requestSignal);
          if (requestSignal.aborted || !isCurrentSession()) throw new Error(olderRequestsUnavailable);
          pages.push(page);
          pageParams.push(cursor);
          cursor = nextHistoryCursor(page);
          if (cursor && seen.has(cursor)) throw new Error(olderRequestsUnavailable);
          const now = Date.now();
          if (page.some((item) => needsFollowUp(item, now))) break;
        } while (cursor);
        return { pages, pageParams };
      }, olderRequestsUnavailable);
    },
  });
  useEffect(() => {
    const older = olderHistory.data;
    const key = billHistoryKey(owner);
    if (!older || !olderHistory.isSuccess || olderHistory.isPlaceholderData || !olderCursor || history.isFetching ||
        !isCurrentSession() || queryClient.isFetching({ queryKey: key, exact: true })) return;
    // Keep the full pages so Show all and manual pagination use the same history.
    queryClient.setQueryData<InfiniteData<AssistedBillCase[]>>(key, (current) => {
      if (!current || nextHistoryCursor(current.pages.at(-1) ?? []) !== olderCursor) return current;
      return { pages: [...current.pages, ...older.pages], pageParams: [...current.pageParams, ...older.pageParams] };
    });
    setFindOlderFollowUps(false);
  }, [olderHistory.data, olderHistory.isSuccess, olderHistory.isPlaceholderData, olderCursor, history.isFetching, isCurrentSession, owner, queryClient]);
  const olderLookupError = Boolean(olderCursor && (olderHistory.isError || olderHistory.isPaused));
  const findingOlder = Boolean(olderCursor && !olderLookupError);
  const visibleRows = onlyFollowUp ? followUps : rows;
  const listed = rows.find(({ entry }) => entry.id === selectedId);
  const unlisted = visible && Boolean(selectedId && !listed);
  const detailQuery = useQuery({
    queryKey: ['assisted-bill-detail', owner, selectedId],
    queryFn: ({ signal }) => selectedId ? assistedBillRequestDetail(client, selectedId, signal) : null,
    enabled: unlisted && Boolean(owner),
    gcTime: 0,
    retry: false,
    refetchInterval: unlisted ? 30_000 : false,
    refetchOnWindowFocus: 'always',
  });
  const checkedDetail = owner && detailQuery.data?.id === selectedId ? detailQuery.data : null;
  const item = checkedDetail && (!listed || checkedDetail.revision > listed.entry.revision) ? checkedDetail : listed?.entry;
  const selectedSummary = item && (item === listed?.entry ? listed.summary : caseSummary(item, item.bill_id ? titleFor(item.bill_id) : undefined, summaryTime));
  const detailError = unlisted && detailQuery.isError;
  const terminal = item ? isTerminal(item) : false;
  const currentConfirmation = item && !terminal && confirmation?.caseId === item.id &&
    (confirmation.action === 'withdrawn' || confirmation.revision === item.revision) ? confirmation : null;
  const currentCheck = outcomeCheck?.attempt.caseId === selectedId && outcomeCheck?.attempt.viewer === queryViewer ? outcomeCheck : null;
  const verifiedTerminal = currentCheck && item && terminal && item.revision > currentCheck.attempt.revision;
  const matchesAttempt = verifiedTerminal && item.resolution?.action === currentCheck.attempt.action &&
    item.resolution.date === currentCheck.attempt.date;
  const awaitingHistory = Boolean(currentCheck?.attempt.acknowledged && !verifiedTerminal);
  const outcomeFeedback = currentCheck && (matchesAttempt || awaitingHistory) ? recordedMessage(currentCheck.attempt.action) : '';
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!visible || !item) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [visible, item?.id]);
  const today = new Date(now).toISOString().slice(0, 10);
  const permissionCurrent = Boolean(item?.authorized && Date.parse(item.expires_at) > now);
  const quote = item?.result?.type === 'quote' ? item.result : null;
  const published = item?.history.find(({ action }) => action === 'quote')?.occurred_at.slice(0, 10);
  const validDate = currentConfirmation?.action === 'confirmed_cancelled'
    ? isValidIsoDate(date) && date >= '1900-01-01' && date <= addBillDays(today, 730)
    : isValidIsoDate(date) && Boolean(published && quote && date >= published && date <= today && date <= quote.expires_on);
  const listTitle = onlyFollowUp ? 'Bill requests needing review' : 'Bill requests';
  const backToList = onlyFollowUp ? 'Back to requests needing review' : 'Back to all requests';

  function openCase(id?: string) {
    if (pending.current) return;
    setReturnId(id ?? selectedId);
    setSelectedId(id);
    setConfirmation(null);
    if (id && id !== outcomeCheck?.attempt.caseId) setOutcomeCheck(null);
  }

  function ask(action: AssistedBillResolution) {
    if (!item || pending.current || (currentCheck && !currentCheck.stillOpen)) return;
    setDate('');
    setAck(false);
    setConfirmation({ caseId: item.id, revision: item.revision, action });
  }

  async function verifyOutcome(attempt: OutcomeAttempt) {
    // Read the exact case even when it is outside the loaded pages. A direct
    // lookup can fail promptly while a list refresh is waiting for connectivity.
    let latest: AssistedBillCase | null = null;
    try {
      const result = await withRequestDeadline((signal) => assistedBillRequestDetail(client, attempt.caseId, signal),
        'Could not refresh this private request.', 10_000);
      if (result?.id === attempt.caseId) latest = result;
    } catch { /* A failed read leaves this attempt unconfirmed. */ }
    if (!active.current) return;
    if (latest) {
      const verified = latest;
      const key = ['assisted-bill-detail', attempt.viewer, attempt.caseId] as const;
      const historyKey = billHistoryKey(attempt.viewer);
      await Promise.all([
        queryClient.cancelQueries({ queryKey: key, exact: true }),
        queryClient.cancelQueries({ queryKey: historyKey, exact: true }),
      ]);
      if (!active.current) return;
      queryClient.setQueryData<AssistedBillCase | null>(key, (previous) =>
        previous && previous.revision > verified.revision ? previous : verified);
      queryClient.setQueryData<InfiniteData<AssistedBillCase[]>>(historyKey, (previous) => previous && ({
        ...previous,
        pages: previous.pages.map((page) => page.map((item) =>
          item.id === verified.id && item.revision <= verified.revision ? verified : item)),
      }));
    }
    void history.refetch();
    void queryClient.invalidateQueries({ queryKey: followUpKey(attempt.viewer), exact: true });
    setOutcomeCheck({ attempt, stillOpen: !attempt.acknowledged && Boolean(latest && latest.revision >= attempt.revision && !isTerminal(latest)) });
  }

  async function checkStatus() {
    if (!currentCheck || verifiedTerminal || !visible || !session || pending.current) return;
    pending.current = true;
    setUpdating(true);
    try {
      await verifyOutcome(currentCheck.attempt);
    } finally {
      pending.current = false;
      if (active.current) setUpdating(false);
    }
  }

  async function confirm() {
    if (!visible || !session || !queryViewer || !item || !currentConfirmation || pending.current) return;
    const { action } = currentConfirmation;
    if (confirmsWithDate(action) && (!validDate || !ack)) return;
    const confirmationDate = confirmsWithDate(action) ? date : null;
    const input = JSON.stringify([item.id, item.revision, action, confirmationDate]);
    if (intent.current?.input !== input) intent.current = { input, key: randomUUID() };
    pending.current = true;
    setOutcomeCheck(null);
    setUpdating(true);
    const key = intent.current.key;
    try {
      let acknowledged = false;
      try {
        await withRequestDeadline((signal) => resolveAssistedBill(client, item, key, action, confirmationDate, signal),
          'Could not confirm this update.');
        acknowledged = true;
      } catch { /* The write may have succeeded. Inspect its outcome before allowing another. */ }
      if (!active.current) return;
      const attempt = { viewer: queryViewer, caseId: item.id, revision: item.revision, action, date: confirmationDate, acknowledged };
      setConfirmation(null);
      setOutcomeCheck({ attempt, stillOpen: false });
      await verifyOutcome(attempt);
    } finally {
      pending.current = false;
      if (active.current) setUpdating(false);
    }
  }

  return (
    <BudgetDialog title={currentConfirmation ? decisionTitles[currentConfirmation.action] : item
      ? item.kind === 'cancel' ? 'Cancellation request' : 'Negotiation request' : listTitle}
      close={close} busy={updating} visible={visible} focusKey={currentConfirmation?.action ?? item?.id ?? (onlyFollowUp ? 'follow-up' : 'list')}
      focusTarget={!selectedId && returnId ? requestRow : undefined}>
      {(!selectedId && history.isPending) || (unlisted && detailQuery.isPending) ? <Loading label="Loading private bill requests…" /> : null}
      {(history.isError || history.isPaused) && !unlisted ? <ErrorNotice message="Could not refresh your private requests." onRetry={() => void history.refetch()} /> : null}
      {detailError ? <ErrorNotice message="Could not refresh this private request." onRetry={() => void detailQuery.refetch()} /> : null}
      {notice ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={strong}>{notice}</Text> : null}
      {outcomeFeedback ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={strong}>{outcomeFeedback}</Text> : null}
      {verifiedTerminal && !matchesAttempt ? <ErrorNotice message="This request has a different recorded outcome. Review its details below." /> : null}
      {currentCheck && !verifiedTerminal && !currentConfirmation ? (
        <View className={`${panel} items-start`}>
          <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
            {updating ? 'Checking the request status…' : awaitingHistory
              ? 'Your change is saved. Check the status to see the updated history.'
              : currentCheck.stillOpen
              ? 'The request is still open. Your update has not been confirmed.'
              : 'Could not confirm your update. Check the request status before starting another update.'}
          </Text>
          <Button label="Check status" variant="secondary" loading={updating} onPress={() => void checkStatus()} />
          {awaitingHistory && item ? <Button label={backToList} variant="ghost" disabled={updating} onPress={() => openCase()} /> : null}
        </View>
      ) : null}
      {!item && selectedId && !detailQuery.isPending ? (
        <View className="items-start gap-2">
          {detailQuery.isSuccess ? <Text className={detail}>This request is unavailable.</Text> : null}
          <Button label={onlyFollowUp ? backToList : 'View all requests'} variant="ghost" onPress={() => openCase()} />
        </View>
      ) : null}
      {!selectedId && !onlyFollowUp ? (
        <View className={panel}>
          <Text accessibilityRole="header" aria-level={3} className={strong}>Contact your provider yourself</Text>
          <Text className={detail}>Use these templates to write your own request to the provider.</Text>
          <BillPrivateRequest kind="cancel" fullWidth />
          <BillPrivateRequest kind="negotiate" fullWidth />
        </View>
      ) : null}
      {!selectedId ? (
        <>
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text accessibilityRole="header" aria-level={3} className={strong}>Concierge requests</Text>
            {onlyFollowUp || followUps.length > 0 ? <Button label={onlyFollowUp ? 'Show all requests' : 'Show requests needing review'}
              variant="ghost" onPress={() => { setReturnId(undefined); setFindOlderFollowUps(false); setOnlyFollowUp(!onlyFollowUp); }} /> : null}
          </View>
          {visibleRows.map(({ entry, summary }) => (
            <Pressable key={entry.id} ref={entry.id === returnId ? requestRow : undefined}
              accessibilityRole="button" accessibilityLabel={[summary.title, summary.name, summary.status, summary.date, summary.distinction].filter(Boolean).join(', ')}
              className={`min-h-14 flex-row items-center gap-3 ${panel} ${focus}`}
              onPress={() => openCase(entry.id)}>
              <CaseSummary summary={summary} />
              <DecorativeIcon name="chevron-forward" size={17} color={colors.textMuted} />
            </Pressable>
          ))}
          {findingOlder ? <Loading label="Checking older private bill requests…" /> : null}
          {olderLookupError ? <ErrorNotice message={olderRequestsUnavailable} onRetry={() => void olderHistory.refetch()} /> : null}
          {onlyFollowUp && verifiedHistory && !history.isFetching && !findingOlder && !visibleRows.length ? (
            <Text className={detail}>{history.hasNextPage ? 'Load older requests to keep checking for follow-ups.' : 'No requests currently need review.'}</Text>
          ) : null}
          {!onlyFollowUp && history.isSuccess && !history.isPaused && !rows.length ? (
            <View className="items-start gap-2">
              <Text className={detail}>You have no private bill requests yet. Check a tracked bill for cancellation or price options.</Text>
              {browseBills ? <Button label="Browse tracked bills" variant="secondary" onPress={browseBills} /> : null}
            </View>
          ) : null}
          {history.hasNextPage ? <Button label="Load older requests" variant="secondary" loading={history.isFetchingNextPage} onPress={() => {
            setFindOlderFollowUps(false);
            void history.fetchNextPage();
          }} /> : null}
        </>
      ) : null}
      {item && currentConfirmation ? (
        <>
          {selectedSummary ? <CaseSummary summary={selectedSummary} /> : null}
          {confirmsWithDate(currentConfirmation.action) ? (
            <>
              <BillDateInput label={currentConfirmation.action === 'confirmed_cancelled' ? 'Effective cancellation date' : 'Date accepted with provider'}
                value={date} today={today} min={currentConfirmation.action === 'confirmed_cancelled' ? '1900-01-01' : published ?? today}
                max={currentConfirmation.action === 'confirmed_cancelled' ? addBillDays(today, 730) : quote && quote.expires_on < today ? quote.expires_on : today}
                editable={!updating} onChange={(value) => { setDate(value); setAck(false); }}
                error={date && !validDate ? 'Enter the date shown in the provider’s confirmation.' : undefined} />
              <Pressable accessibilityRole="checkbox" aria-checked={ack} accessibilityState={{ checked: ack, disabled: updating }}
                disabled={updating} className={`min-h-11 flex-row items-center gap-2 ${panel} ${focus}`} onPress={() => setAck(!ack)}>
                <DecorativeIcon name={ack ? 'checkbox' : 'square-outline'} size={20} color={colors.accent} />
                <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-100">{currentConfirmation.action === 'confirmed_cancelled'
                  ? 'The billing provider confirmed cancellation and this effective date.'
                  : 'I accepted this exact offer directly with the provider and have their confirmation.'}</Text>
              </Pressable>
              <Text className={detail}>This records your outcome in the request history. Review your tracked schedule separately.</Text>
            </>
          ) : <Text className={detail}>{currentConfirmation.action === 'withdrawn'
            ? 'This stops concierge work for this request. Any steps already taken with the provider stay in place.'
            : 'This closes the request and ends concierge permission. Any provider actions are handled with the provider.'}</Text>}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Back to request" variant="secondary" disabled={updating} onPress={() => setConfirmation(null)} />
            <Button label={actionLabels[currentConfirmation.action]} variant={currentConfirmation.action === 'withdrawn' ? 'danger' : 'primary'}
              loading={updating} disabled={confirmsWithDate(currentConfirmation.action) && (!validDate || !ack)} onPress={() => void confirm()} />
          </View>
        </>
      ) : null}
      {item && !currentConfirmation && !awaitingHistory ? (
        <>
          {selectedSummary ? <CaseSummary summary={selectedSummary} /> : null}
          {!terminal ? (
            <Text className={detail}>{permissionCurrent
              ? `Concierge permission ends at ${new Date(item.expires_at).toISOString().slice(11, 16)} UTC on ${formatFullDate(item.expires_at.slice(0, 10))} unless you withdraw sooner.`
              : 'Concierge permission has ended. You can record an outcome from your provider or close the request.'}</Text>
          ) : null}
          {!terminal && item.service_paused && item.status !== 'ready' ? (
            <Text className={detail}>The concierge desk is paused. Use the provider directly or withdraw your request.</Text>
          ) : null}
          {item.resolution ? <Text className={strong}>{ASSISTED_BILL_EVENT_LABELS[item.resolution.action]}{item.resolution.date ? ` · ${formatFullDate(item.resolution.date)}` : ''}</Text> : null}
          {quote ? <AssistedBillOffer quote={quote} currency={item.currency} baseline={item.baseline_monthly_cents} today={today} /> : null}
          {item.result?.type === 'cancellation_steps' ? <Text className={detail}>{handoffs[item.result.next_step]}</Text> : null}
          {item.result?.type === 'unavailable' ? <Text className={detail}>{resultLabels[item.result.reason]}</Text> : null}
          {item.status === 'ready' && (!quote || quote.expires_on >= today) ? <ProviderHandoff key={item.id} item={item} authorized={permissionCurrent &&
            !updating && (!currentCheck || currentCheck.stillOpen) &&
            !(unlisted ? detailQuery.isError || detailQuery.isPaused : history.isError || history.isPaused)} /> : null}
          {!terminal && item.result ? <Text className={detail}>{assistedBillEvidenceGuide(item.kind)}</Text> : null}
          {!terminal && (item.service_paused || !permissionCurrent || item.result?.type === 'unavailable') ? (
            <BillPrivateRequest kind={item.kind} />
          ) : null}
          {!terminal && !updating && (!currentCheck || currentCheck.stillOpen) ? (
            <View className="flex-row flex-wrap gap-2">
              {item.kind === 'cancel' ? <Button label="I have cancellation confirmation" variant="secondary" onPress={() => ask('confirmed_cancelled')} /> : null}
              {quote ? <Button label="I accepted with the provider" variant="secondary" onPress={() => ask('confirmed_offer')} /> : null}
              <Button label="Close without a provider outcome" variant="ghost" onPress={() => ask('closed_without_change')} />
              <Button label="Withdraw permission" variant="ghost" onPress={() => ask('withdrawn')} />
            </View>
          ) : null}
          {terminal && canReviewSchedule(item) ? (
            <Button label={item.resolution?.action === 'confirmed_cancelled' ? 'Record on subscription schedule' : 'Review tracked schedule'}
              variant="secondary" className="self-start" onPress={() => reviewSchedule(item)} />
          ) : null}
          <View className={panel}>
            <Text accessibilityRole="header" aria-level={3} className={strong}>Request history</Text>
            {item.history.map((event) => (
              <Text key={event.revision} className={detail}>
                {formatFullDate(event.occurred_at.slice(0, 10))} · {ASSISTED_BILL_EVENT_LABELS[event.action]}
              </Text>
            ))}
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button label={backToList} variant="secondary" disabled={updating} onPress={() => openCase()} />
            {!currentCheck || verifiedTerminal ? <Button label="Refresh request" variant="ghost"
              disabled={unlisted ? detailQuery.isFetching : history.isFetching}
              onPress={() => { if (unlisted) void detailQuery.refetch(); else void history.refetch(); }} /> : null}
          </View>
        </>
      ) : null}
      {backLabel && !currentConfirmation ? <Button label={backLabel} variant="secondary" className="self-start" disabled={updating} onPress={close} /> : null}
    </BudgetDialog>
  );
}
