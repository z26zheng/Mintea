import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import {
  ASSISTED_BILL_EVENT_LABELS,
  AssistedBillOutcomeRejected,
  addBillDays,
  assistedBillEvidenceGuide,
  assistedBillHistory,
  assistedBillRequestDetail,
  assistedBillStatus,
  assistedQuoteCost,
  canRecordBillCancellation,
  formatExactMoney,
  formatFullDate,
  getDeviceTimeZone,
  isValidIsoDate,
  resolveAssistedBill,
  tryToIsoDateInTimeZone,
  type AssistedBillCase,
  type AssistedBillQuote,
  type AssistedBillResolution,
  type VisibleBill,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { copyBillRequest } from '../lib/copyBillRequest';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { useTheme } from '../lib/theme';
import { BillDateInput } from './BillDateInput';
import { BillPrivateRequest } from './BillPrivateRequest';
import { BillProviderDirectory } from './BillProviderDirectory';
import { BudgetDialog } from './budget/BudgetDialog';
import { Button, DecorativeIcon, ErrorNotice, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const panel = 'gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
const officialLink = /^https:\/\/([a-z0-9]+[a-z0-9-]*\.)+[a-z]{2,}(\/[A-Za-z0-9/_~.-]*)?$/;
const zonedTime = /^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

// Date.parse normalizes some impossible dates. Never turn one into a valid receipt.
function utcTimestamp(value: string) {
  if (!zonedTime.test(value) || !isValidIsoDate(value.slice(0, 10))) return null;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
}

function dayLabel(day?: string | null) {
  return day && isValidIsoDate(day) ? formatFullDate(day) : 'Date unavailable';
}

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

export function AssistedBillOffer({ quote, currency, baseline, today, accepted = false }: {
  quote: AssistedBillQuote; currency: string; baseline: number | null; today: string; accepted?: boolean;
}) {
  const cost = assistedQuoteCost(quote, baseline);
  const money = (amount: number) => formatExactMoney(amount, currency);
  const billsAfterIntro = quote.renewal === 'month_to_month' || quote.intro_months < quote.commitment_months;
  return (
    <View className="gap-3 rounded-2xl bg-mint-50 p-4 dark:bg-mint-950">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={strong}>{accepted ? 'Offer acceptance recorded' : 'Provider offer'} · {serviceLabels[quote.service]}</Text>
        <Text className="text-2xl font-semibold tabular-nums text-mint-900 dark:text-mint-100 web:[overflow-wrap:anywhere]">{currency} · {money(cost.totalCents)}</Text>
        <Text className={detail}>Projected total over {cost.months} months at the quoted terms.</Text>
      </View>
      <View className="gap-1.5">
        {quote.intro_cents === null ? null : <Text className={detail}>First {quote.intro_months} {quote.intro_months === 1 ? 'month' : 'months'} · {money(quote.intro_cents)} per month</Text>}
        {billsAfterIntro ? <Text className={detail}>{quote.intro_cents === null ? 'Monthly price' : 'After promotion'} · {money(quote.monthly_cents)} per month</Text> : null}
        <Text className={detail}>One-time charges · {money(quote.setup_cents)}</Text>
        <Text className={detail}>Maximum early exit fee · {money(quote.exit_cents)}</Text>
        <Text className={detail}>{quote.commitment_months ? `${quote.commitment_months}-month commitment` : 'Month to month'} · {quote.renewal === 'ends' ? 'Service ends at the end of the term' : 'Renews monthly at the ongoing price'}</Text>
        {!accepted ? <Text className={detail}>{isValidIsoDate(quote.expires_on)
          ? `${quote.expires_on < today ? 'Offer expired' : 'Offer available through'} ${formatFullDate(quote.expires_on)} UTC.`
          : 'Offer expiration unavailable. Refresh the request to verify the terms.'}</Text> : null}
        <Text className={detail}>Monthly prices and one-time charges include tax and required fees. The early exit fee applies only if you end the plan early.</Text>
      </View>
      {cost.differenceCents !== null && cost.baselineCents !== null ? (
        <Text className={strong}>
          Recorded schedule at intake over the same period · {money(cost.baselineCents)}. {cost.differenceCents === 0 ? 'Same projected cost.'
            : `Projected cost is ${money(Math.abs(cost.differenceCents))} ${cost.differenceCents > 0 ? 'lower' : 'higher'} than your recorded schedule.`}
        </Text>
      ) : null}
      {!accepted ? <Text className={detail}>Verify the written terms, start date, and final price directly with the provider before accepting.</Text> : null}
    </View>
  );
}

function ProviderHandoff({ item }: { item: AssistedBillCase }) {
  const [notice, setNotice] = useState('');
  const canLink = officialLink.test(item.provider.url);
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
  const utc = utcTimestamp(item.created_at);
  return {
    title: `${item.provider.name} · ${item.kind === 'cancel' ? 'Cancellation' : 'Negotiation'}`,
    name: name && name !== item.provider.name ? name : undefined,
    status: assistedBillStatus(item, now),
    date: dayLabel(utc?.slice(0, 10) ?? item.created_at),
    time: utc ? `${utc.slice(11, 19)} UTC` : undefined,
  };
}

type RequestSummary = ReturnType<typeof caseSummary> & { distinction?: string; scheduleReview?: string };
type ScheduleTitle = (billId: string, revision?: string) => string | undefined;

function requestScheduleTitle(item: AssistedBillCase, titleFor: ScheduleTitle) {
  if (!item.bill_id) return;
  if (!scheduleReviewBillId(item)) return titleFor(item.bill_id);
  return item.schedule_review_revision ? titleFor(item.bill_id, item.schedule_review_revision) : undefined;
}

function requestHistoryRows(items: AssistedBillCase[], titleFor: ScheduleTitle, now: Date,
  schedules?: AssistedBillSchedules) {
  const groups = new Map<string, RequestSummary[]>();
  const rows = items.map((entry) => {
    const summary: RequestSummary = caseSummary(entry, requestScheduleTitle(entry, titleFor), now);
    if (needsScheduleReview(entry, schedules)) summary.scheduleReview = entry.kind === 'cancel'
      ? 'Provider cancellation recorded. Review the Mintea schedule.'
      : 'Offer acceptance recorded. Review the Mintea schedule.';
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
      {summary.scheduleReview ? <Text className="text-sm font-medium text-mint-800 dark:text-mint-300">{summary.scheduleReview}</Text> : null}
    </View>
  );
}

type Confirmation = { caseId: string; revision: number; action: AssistedBillResolution };
type ConfirmationDraft = {
  scope: object;
  review: Confirmation;
  date: string;
  timeZone: string;
  acknowledged: boolean;
  rejection?: AssistedBillOutcomeRejected | undefined;
};
type OutcomeAttempt = Confirmation & { date: string | null; viewer: string; requestId: string; acknowledged: boolean };
type OutcomeCheck = { attempt: OutcomeAttempt; stillOpen: boolean };
type OutcomeOperation = { controller: AbortController };

// Retain an interrupted update across history dialogs in this sign-in only.
const outcomeChecks = new WeakMap<object, Map<string, OutcomeCheck>>();

function outcomesFor(sessionScope: object) {
  let checks = outcomeChecks.get(sessionScope);
  if (!checks) {
    checks = new Map();
    outcomeChecks.set(sessionScope, checks);
  }
  return checks;
}

const confirmsWithDate = (action: AssistedBillResolution) => action === 'confirmed_cancelled' || action === 'confirmed_offer';
const isTerminal = (item: AssistedBillCase) => item.status === 'closed' || item.status === 'withdrawn';
const billHistoryKey = (viewer: string | null) => ['assisted-bill-history', viewer] as const;
const followUpKey = (viewer: string | null) => [...billHistoryKey(viewer), 'follow-up'] as const;
const nextHistoryCursor = (page: AssistedBillCase[]) => page.length === 20 ? page.at(-1)?.id : undefined;
const requestsUnavailable = 'Could not refresh your private requests.';
const requestUnavailable = 'Could not refresh this private request.';
const olderRequestsUnavailable = 'Could not check older private bill requests.';
const recordedMessage = (action: AssistedBillResolution) => action === 'withdrawn' ? 'Permission withdrawn.'
  : action === 'closed_without_change' ? 'Request closed without recording a provider outcome.' : 'Request outcome recorded.';

function confirmationDays(item: AssistedBillCase, { review, timeZone }: ConfirmationDraft, now: number) {
  const today = tryToIsoDateInTimeZone(new Date(now), timeZone);
  if (!today) return null;
  if (review.action === 'confirmed_cancelled') return { today, min: '1900-01-01', max: addBillDays(today, 730) };
  const quote = item.result?.type === 'quote' ? item.result : null;
  const publications = item.history.filter(({ action }) => action === 'quote');
  const publication = publications.length === 1 && publications[0]?.revision === item.revision
    ? utcTimestamp(publications[0].occurred_at) : null;
  const created = utcTimestamp(item.created_at);
  if (!quote || !isValidIsoDate(quote.expires_on) || !publication || !created) return null;

  const publishedAt = new Date(publication);
  // The provider's quote includes the entire stated UTC expiration day.
  const expiresAt = new Date(`${quote.expires_on}T23:59:59.999Z`);
  if (publishedAt.getTime() < Date.parse(created) ||
      publishedAt.getTime() > Math.min(now, expiresAt.getTime())) return null;
  const min = tryToIsoDateInTimeZone(publishedAt, timeZone);
  const expiresOn = tryToIsoDateInTimeZone(expiresAt, timeZone);
  if (!min || !expiresOn) return null;
  const max = today < expiresOn ? today : expiresOn;
  return min <= max ? { today, min, max } : null;
}

function isConfirmationDay(date: string, days: ReturnType<typeof confirmationDays>) {
  return Boolean(days && isValidIsoDate(date) && date >= days.min && date <= days.max);
}

type AssistedBillSchedules = {
  scope: string;
  billRevisions: ReadonlyMap<string, string>;
  renewableBillIds: ReadonlySet<string>;
};

export function canReviewAssistedCancellation(bill: VisibleBill, scope: { userId: string; householdId: string }) {
  const plan = bill.plan;
  return plan?.user_id === scope.userId && plan.household_id === scope.householdId &&
    plan.cadence !== 'once' && canRecordBillCancellation(bill) &&
    [bill.nextTrackedDue, bill.scheduledStartBeyondWindow].some((day) => day && isValidIsoDate(day));
}

function scheduleReviewBillId(item: AssistedBillCase) {
  const date = item.resolution?.date;
  if (item.status !== 'closed' || !date || !isValidIsoDate(date)) return null;
  if (item.kind === 'cancel' && item.resolution?.action === 'confirmed_cancelled' && date >= '1900-01-01') return item.bill_id;
  return item.kind === 'negotiate' && item.resolution?.action === 'confirmed_offer' &&
    item.result?.type === 'quote' && item.result.verified_terms === true ? item.bill_id : null;
}

function needsScheduleReview(item: AssistedBillCase, schedules?: AssistedBillSchedules) {
  const id = scheduleReviewBillId(item);
  if (!id || !item.schedule_review_revision || !schedules) return false;
  return schedules.billRevisions.get(id) === item.schedule_review_revision &&
    (item.kind === 'negotiate' || schedules.renewableBillIds.has(id));
}

function scheduleQueryKey(schedules?: AssistedBillSchedules) {
  return schedules ? [schedules.scope, [...schedules.billRevisions].sort(([left], [right]) => left.localeCompare(right)),
    [...schedules.renewableBillIds].sort()] : [];
}

function needsFollowUp(item: AssistedBillCase, now: number, schedules?: AssistedBillSchedules) {
  if (item.status === 'ready') return true;
  const open = item.status === 'queued' || item.status === 'working';
  return (open && (item.service_paused === true || !item.authorized || Date.parse(item.expires_at) <= now)) ||
    needsScheduleReview(item, schedules);
}

export function useAssistedBillFollowUp(active: boolean, schedules?: AssistedBillSchedules) {
  const { client, session, queryViewer, mfaStatus, isCurrentSession } = useAuth();
  const canCheck = active && mfaStatus === 'ready' && Boolean(queryViewer && queryViewer === session?.user.id);
  const query = useQuery({
    // Stop observing the owner's query when Bills goes away or opens a dialog.
    queryKey: [...followUpKey(canCheck ? queryViewer : null), ...(canCheck ? scheduleQueryKey(schedules) : [])],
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
          if (page.some((item) => needsFollowUp(item, now, schedules))) return true;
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
  scheduleReviews, refreshSchedules, visible = true, backLabel, notice, browseBills }: {
  initialId?: string | undefined;
  initialFollowUp?: boolean | undefined;
  visible?: boolean;
  backLabel?: string | undefined;
  notice?: string | null;
  browseBills?: (() => void) | undefined;
  close: () => void;
  titleFor: ScheduleTitle;
  canReviewSchedule: (item: AssistedBillCase) => boolean;
  reviewSchedule: (item: AssistedBillCase) => void;
  scheduleReviews?: AssistedBillSchedules | undefined;
  refreshSchedules?: (() => void) | undefined;
}) {
  const { client, session, sessionScope, queryViewer, mfaStatus, isCurrentSession } = useAuth();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState(initialId);
  const [onlyFollowUp, setOnlyFollowUp] = useState(initialFollowUp);
  const [findOlderFollowUps, setFindOlderFollowUps] = useState(initialFollowUp);
  const [returnId, setReturnId] = useState<string | undefined>();
  const [confirmation, setConfirmationState] = useState<ConfirmationDraft | null>(null);
  const liveConfirmation = useRef<ConfirmationDraft | null>(null);
  const [updating, setUpdating] = useState(false);
  const [outcomeState, setOutcomeState] = useState<{ scope: object; check: OutcomeCheck } | null>(null);
  const pending = useRef<OutcomeOperation | null>(null);
  const requestRow = useRef<View>(null);
  const owner = mfaStatus === 'ready' && queryViewer === session?.user.id && isCurrentSession() ? queryViewer : null;
  const recoveries = outcomesFor(sessionScope);
  const active = useRef<object | null>(null);
  useLayoutEffect(() => {
    active.current = visible && owner ? sessionScope : null;
    setUpdating(false);
    return () => {
      active.current = null;
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [visible, owner, sessionScope]);
  const isCurrentView = () => active.current === sessionScope && isCurrentSession();
  const history = useInfiniteQuery({
    queryKey: billHistoryKey(owner),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => withQueryDeadline(signal,
      (requestSignal) => assistedBillHistory(client, pageParam ?? undefined, requestSignal), requestsUnavailable),
    getNextPageParam: nextHistoryCursor,
    enabled: visible && Boolean(owner),
    gcTime: 0,
    retry: false,
    refetchInterval: visible ? 30_000 : false,
    refetchOnWindowFocus: 'always',
  });
  const summaryTime = new Date();
  // Filter after loading the server pages so pagination and row identity stay stable.
  const verifiedHistory = visible && Boolean(owner) && history.isSuccess && history.isFetchedAfterMount &&
    !history.isError && !history.isPaused && !history.isPlaceholderData;
  const verifiedSchedules = verifiedHistory && !history.isFetching ? scheduleReviews : undefined;
  const rows = requestHistoryRows(owner && !history.isPlaceholderData ? history.data?.pages.flat() ?? [] : [], titleFor, summaryTime, verifiedSchedules);
  const followUps = verifiedHistory ? rows.filter(({ entry }) => needsFollowUp(entry, summaryTime.getTime(), verifiedSchedules)) : [];
  const olderCursor = findOlderFollowUps && onlyFollowUp && !selectedId && verifiedHistory && !followUps.length && history.hasNextPage
    ? nextHistoryCursor(history.data?.pages.at(-1) ?? []) : undefined;
  const olderHistory = useQuery({
    // Stop observing the lookup when the filtered list is no longer visible.
    queryKey: [...billHistoryKey(olderCursor ? owner : null), 'older-follow-up', olderCursor,
      ...(olderCursor ? scheduleQueryKey(verifiedSchedules) : [])],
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
          if (page.some((item) => needsFollowUp(item, now, verifiedSchedules))) break;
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
    queryFn: ({ signal }) => selectedId ? withQueryDeadline(signal,
      (requestSignal) => assistedBillRequestDetail(client, selectedId, requestSignal), requestUnavailable) : null,
    enabled: unlisted && Boolean(owner),
    gcTime: 0,
    retry: false,
    refetchInterval: unlisted ? 30_000 : false,
    refetchOnWindowFocus: 'always',
  });
  const checkedDetail = owner && !detailQuery.isPlaceholderData && detailQuery.data?.id === selectedId ? detailQuery.data : null;
  const item = checkedDetail && (!listed || checkedDetail.revision > listed.entry.revision) ? checkedDetail : listed?.entry;
  const selectedSummary = item && (item === listed?.entry
    ? listed.summary : caseSummary(item, requestScheduleTitle(item, titleFor), summaryTime));
  const detailError = unlisted && detailQuery.isError;
  const terminal = item ? isTerminal(item) : false;
  const currentConfirmation = item && !terminal && confirmation?.scope === sessionScope && confirmation.review.caseId === item.id &&
    (confirmation.review.action === 'withdrawn' || confirmation.review.revision === item.revision) ? confirmation : null;
  const action = currentConfirmation?.review.action;
  const localOutcome = outcomeState?.scope === sessionScope && outcomeState.check.attempt.caseId === selectedId ? outcomeState.check : null;
  const savedCheck = selectedId ? localOutcome ?? recoveries.get(selectedId) : null;
  const currentCheck = owner && savedCheck?.attempt.viewer === owner ? savedCheck : null;
  const verifiedTerminal = currentCheck && item && terminal && item.revision > currentCheck.attempt.revision;
  useEffect(() => {
    if (!selectedId || !currentCheck || !verifiedTerminal || recoveries.get(selectedId) !== currentCheck) return;
    // Keep the feedback in this view. Fresh visits can read the terminal history.
    setOutcomeState({ scope: sessionScope, check: currentCheck });
    recoveries.delete(selectedId);
  }, [currentCheck, verifiedTerminal, recoveries, selectedId, sessionScope]);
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
  const utcToday = new Date(now).toISOString().slice(0, 10);
  const permissionEnd = item?.authorized ? utcTimestamp(item.expires_at) : null;
  const permissionCurrent = Boolean(permissionEnd && Date.parse(permissionEnd) > now);
  const quote = item?.result?.type === 'quote' ? item.result : null;
  const offerCurrent = !quote || (isValidIsoDate(quote.expires_on) && quote.expires_on >= utcToday);
  const canShowHandoff = item?.status === 'ready' && item.result && item.result.type !== 'unavailable' && !item.service_paused &&
    offerCurrent && permissionCurrent && !updating && (!currentCheck || currentCheck.stillOpen) &&
    !(unlisted ? detailQuery.isError || detailQuery.isPaused : history.isError || history.isPaused);
  const dated = Boolean(action && confirmsWithDate(action));
  const days = item && currentConfirmation && dated ? confirmationDays(item, currentConfirmation, now) : null;
  const timeZoneChanged = Boolean(currentConfirmation && dated && getDeviceTimeZone() !== currentConfirmation.timeZone);
  const validDate = Boolean(currentConfirmation && isConfirmationDay(currentConfirmation.date, days));
  const dateAcknowledged = Boolean(currentConfirmation?.acknowledged && !timeZoneChanged);
  const staleReview = currentConfirmation?.rejection?.changed === true;
  const canAcknowledge = !updating && validDate && !timeZoneChanged && !staleReview;
  const requestChecked = visible && owner && !updating && (unlisted
    ? detailQuery.isSuccess && detailQuery.isFetchedAfterMount && !detailQuery.isFetching &&
      !detailQuery.isError && !detailQuery.isPaused && !detailQuery.isPlaceholderData
    : verifiedHistory && !history.isFetching);
  const scheduleCandidate = item && scheduleReviewBillId(item);
  const scheduleToReview = item && requestChecked && needsScheduleReview(item, scheduleReviews) && canReviewSchedule(item) ? item : null;
  const currentScheduleReview = useRef<{ item: AssistedBillCase; open: typeof reviewSchedule } | null>(null);
  currentScheduleReview.current = scheduleToReview ? { item: scheduleToReview, open: reviewSchedule } : null;
  const unknownSchedules = Boolean(visible && owner && refreshSchedules && !scheduleReviews &&
    ((requestChecked && scheduleCandidate && item?.schedule_review_revision) ||
      (verifiedHistory && !selectedId && onlyFollowUp &&
        rows.some(({ entry }) => entry.schedule_review_revision && scheduleReviewBillId(entry)))));
  const listTitle = onlyFollowUp ? 'Bill requests needing review' : 'Bill requests';
  const backToList = onlyFollowUp ? 'Back to requests needing review' : 'Back to all requests';

  function setConfirmation(draft: ConfirmationDraft | null) {
    liveConfirmation.current = draft;
    setConfirmationState(draft);
  }

  function openCase(id?: string) {
    if (pending.current) return;
    setReturnId(id ?? selectedId);
    setSelectedId(id);
    setConfirmation(null);
    if (id && id !== localOutcome?.attempt.caseId) setOutcomeState(null);
  }

  function ask(action: AssistedBillResolution) {
    if (!item || !isCurrentView() || pending.current || (currentCheck && !currentCheck.stillOpen)) return;
    setNow(Date.now());
    setConfirmation({
      scope: sessionScope,
      review: { caseId: item.id, revision: item.revision, action },
      date: '',
      timeZone: confirmsWithDate(action) ? getDeviceTimeZone() : 'UTC',
      acknowledged: false,
    });
  }

  function changeDate(date: string) {
    const draft = liveConfirmation.current;
    if (draft && draft.review === currentConfirmation?.review &&
        draft.timeZone === currentConfirmation.timeZone && !pending.current && !timeZoneChanged && !draft.rejection?.changed) {
      setConfirmation({ ...draft, date, acknowledged: false, rejection: undefined });
    }
  }

  function reviewInDeviceTimeZone() {
    if (!currentConfirmation || liveConfirmation.current !== currentConfirmation || pending.current || staleReview) return;
    setNow(Date.now());
    setConfirmation({ ...currentConfirmation, timeZone: getDeviceTimeZone(), acknowledged: false, rejection: undefined });
  }

  function acknowledgeDate() {
    if (!currentConfirmation || liveConfirmation.current !== currentConfirmation || pending.current || !canAcknowledge) return;
    setConfirmation({ ...currentConfirmation, acknowledged: !currentConfirmation.acknowledged });
  }

  function rememberOutcome(check: OutcomeCheck) {
    recoveries.set(check.attempt.caseId, check);
    if (isCurrentView()) setOutcomeState({ scope: sessionScope, check });
  }

  async function verifyOutcome(attempt: OutcomeAttempt, operation: OutcomeOperation) {
    const canVerify = () => pending.current === operation && isCurrentView() && recoveries.get(attempt.caseId)?.attempt === attempt;
    if (!canVerify()) return;
    // Read the exact case even when it is outside the loaded pages. A direct
    // lookup can fail promptly while a list refresh is waiting for connectivity.
    let latest: AssistedBillCase | null = null;
    try {
      const result = await withRequestDeadline((signal) => assistedBillRequestDetail(client, attempt.caseId, signal),
        'Could not refresh this private request.', 10_000, operation.controller);
      if (result?.id === attempt.caseId) latest = result;
    } catch { /* A failed read leaves this attempt unconfirmed. */ }
    if (!canVerify()) return;
    if (latest) {
      const verified = latest;
      const key = ['assisted-bill-detail', attempt.viewer, attempt.caseId] as const;
      const historyKey = billHistoryKey(attempt.viewer);
      await Promise.all([
        queryClient.cancelQueries({ queryKey: key, exact: true }),
        queryClient.cancelQueries({ queryKey: historyKey, exact: true }),
      ]);
      if (!canVerify()) return;
      queryClient.setQueryData<AssistedBillCase | null>(key, (previous) =>
        previous && previous.revision > verified.revision ? previous : verified);
      queryClient.setQueryData<InfiniteData<AssistedBillCase[]>>(historyKey, (previous) => previous && ({
        ...previous,
        pages: previous.pages.map((page) => page.map((item) =>
          item.id === verified.id && item.revision <= verified.revision ? verified : item)),
      }));
    }
    void history.refetch();
    void queryClient.invalidateQueries({ queryKey: followUpKey(attempt.viewer) });
    rememberOutcome({ attempt, stillOpen: !attempt.acknowledged && Boolean(latest && latest.revision >= attempt.revision && !isTerminal(latest)) });
  }

  async function checkStatus() {
    if (!currentCheck || !owner || verifiedTerminal || !isCurrentView() || pending.current) return;
    const operation = { controller: new AbortController() };
    pending.current = operation;
    setUpdating(true);
    try {
      await verifyOutcome(currentCheck.attempt, operation);
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setUpdating(false);
      }
    }
  }

  async function confirm() {
    if (!visible || !session || !owner || !item || !currentConfirmation || liveConfirmation.current !== currentConfirmation ||
        pending.current || staleReview || !isCurrentView()) return;
    const { review: { action }, date, timeZone } = currentConfirmation;
    const checkedAt = Date.now();
    if (confirmsWithDate(action) && (!currentConfirmation.acknowledged || timeZone !== getDeviceTimeZone() ||
        !isConfirmationDay(date, confirmationDays(item, currentConfirmation, checkedAt)))) {
      setNow(checkedAt);
      return;
    }
    const confirmationDate = confirmsWithDate(action) ? date : null;
    const previous = recoveries.get(item.id)?.attempt;
    const retry = previous?.viewer === owner && previous.revision === item.revision && previous.action === action && previous.date === confirmationDate;
    const attempt: OutcomeAttempt = { caseId: item.id, revision: item.revision, action, date: confirmationDate,
      viewer: owner, requestId: retry ? previous.requestId : randomUUID(), acknowledged: false };
    const operation = { controller: new AbortController() };
    pending.current = operation;
    setUpdating(true);
    rememberOutcome({ attempt, stillOpen: false });
    setConfirmation(null);
    try {
      try {
        await withRequestDeadline((signal) => resolveAssistedBill(client, item, attempt.requestId, action, confirmationDate, timeZone, signal),
          'Could not confirm this update.', undefined, operation.controller);
        attempt.acknowledged = true;
      } catch (error) {
        if (error instanceof AssistedBillOutcomeRejected) {
          if (recoveries.get(item.id)?.attempt === attempt) recoveries.delete(item.id);
          if (pending.current !== operation || !isCurrentView()) return;
          setOutcomeState(null);
          setConfirmation({ ...currentConfirmation, acknowledged: false, rejection: error });
          if (error.changed) void (unlisted ? detailQuery.refetch() : history.refetch());
          return;
        }
        // A timeout or unrecognized reply can still mean the write succeeded.
      }
      if (pending.current !== operation || !isCurrentView()) return;
      operation.controller = new AbortController();
      await verifyOutcome(attempt, operation);
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setUpdating(false);
      }
    }
  }

  return (
    <BudgetDialog title={action ? decisionTitles[action] : item
      ? item.kind === 'cancel' ? 'Cancellation request' : 'Negotiation request' : listTitle}
      close={close} busy={updating} visible={visible} focusKey={action ?? item?.id ?? (onlyFollowUp ? 'follow-up' : 'list')}
      focusTarget={!selectedId && returnId ? requestRow : undefined} avoidAndroidKeyboard>
      {(!selectedId && history.isPending) || (unlisted && detailQuery.isPending) ? <Loading label="Loading private bill requests…" /> : null}
      {(history.isError || history.isPaused) && !unlisted ? <ErrorNotice message={requestsUnavailable} onRetry={() => void history.refetch()} /> : null}
      {detailError ? <ErrorNotice message={requestUnavailable} onRetry={() => void detailQuery.refetch()} /> : null}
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
              accessibilityRole="button"
              accessibilityLabel={[summary.title, summary.name, summary.status, summary.date, summary.distinction,
                summary.scheduleReview].filter(Boolean).join(', ')}
              className={`min-h-14 flex-row items-center gap-3 ${panel} ${focus}`}
              onPress={() => openCase(entry.id)}>
              <CaseSummary summary={summary} />
              <DecorativeIcon name="chevron-forward" size={17} color={colors.textMuted} />
            </Pressable>
          ))}
          {findingOlder ? <Loading label="Checking older private bill requests…" /> : null}
          {olderLookupError ? <ErrorNotice message={olderRequestsUnavailable} onRetry={() => void olderHistory.refetch()} /> : null}
          {onlyFollowUp && verifiedHistory && !history.isFetching && !findingOlder && !visibleRows.length && !unknownSchedules ? (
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
      {item && currentConfirmation && action ? (
        <>
          {selectedSummary ? <CaseSummary summary={selectedSummary} /> : null}
          {currentConfirmation.rejection ? <ErrorNotice message={currentConfirmation.rejection.message} /> : null}
          {dated ? (
            <>
              <Text className={detail}>{`Use the date in the provider’s confirmation. The calendar uses ${currentConfirmation.timeZone.replaceAll('_', ' ')}.`}</Text>
              <BillDateInput label={action === 'confirmed_cancelled' ? 'Effective cancellation date' : 'Date accepted with provider'}
                value={currentConfirmation.date} today={days?.today} min={days?.min} max={days?.max}
                editable={!updating && Boolean(days) && !timeZoneChanged && !staleReview} onChange={changeDate}
                error={days && currentConfirmation.date && !validDate ? `Enter a date from ${formatFullDate(days.min)} through ${formatFullDate(days.max)}.` : undefined} />
              {!days ? <ErrorNotice message="Could not verify the date range for this outcome. Go back and refresh the request." /> : null}
              {timeZoneChanged && !staleReview ? (
                <View className="items-start gap-2">
                  <Text accessibilityLiveRegion="polite" className={detail}>Your device time zone changed. Review the date again before recording it.</Text>
                  <Button label="Review with current time zone" variant="secondary" disabled={updating} onPress={reviewInDeviceTimeZone} />
                </View>
              ) : null}
              <Pressable accessibilityRole="checkbox" aria-checked={dateAcknowledged}
                accessibilityState={{ checked: dateAcknowledged, disabled: !canAcknowledge }}
                disabled={!canAcknowledge} className={`min-h-11 flex-row items-center gap-2 ${panel} ${focus}`} onPress={acknowledgeDate}>
                <DecorativeIcon name={dateAcknowledged ? 'checkbox' : 'square-outline'} size={20} color={colors.accent} />
                <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-100">{action === 'confirmed_cancelled'
                  ? 'The billing provider confirmed cancellation and this effective date.'
                  : 'I accepted this exact offer directly with the provider and have their confirmation.'}</Text>
              </Pressable>
              <Text className={detail}>This records your outcome in the request history. Review your tracked schedule separately.</Text>
            </>
          ) : <Text className={detail}>{action === 'withdrawn'
            ? 'This stops concierge work for this request. Any steps already taken with the provider stay in place.'
            : 'This closes the request and ends concierge permission. Any provider actions are handled with the provider.'}</Text>}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Back to request" variant="secondary" disabled={updating} onPress={() => setConfirmation(null)} />
            <Button label={actionLabels[action]} variant={action === 'withdrawn' ? 'danger' : 'primary'}
              loading={updating} disabled={staleReview || (dated && (!validDate || !dateAcknowledged))} onPress={() => void confirm()} />
          </View>
        </>
      ) : null}
      {item && !currentConfirmation && !awaitingHistory ? (
        <>
          {selectedSummary ? <CaseSummary summary={selectedSummary} /> : null}
          {!terminal ? (
            <Text className={detail}>{permissionCurrent && permissionEnd
              ? `Concierge permission lasts until at most ${permissionEnd.slice(11, 16)} UTC on ${dayLabel(permissionEnd.slice(0, 10))}. You can withdraw it sooner.`
              : item.authorized && !permissionEnd ? 'Could not verify when permission ends. Refresh the request to check its status.'
              : 'Concierge permission has ended. You can record an outcome from your provider or close the request.'}</Text>
          ) : null}
          {!terminal && item.service_paused ? (
            <Text className={detail}>The concierge desk is paused. Use the provider directly or withdraw your request.</Text>
          ) : null}
          {item.resolution ? <Text className={strong}>{ASSISTED_BILL_EVENT_LABELS[item.resolution.action]}{item.resolution.date ? ` · ${dayLabel(item.resolution.date)}` : ''}</Text> : null}
          {quote ? <AssistedBillOffer quote={quote} currency={item.currency} baseline={item.baseline_monthly_cents} today={utcToday}
            accepted={item.resolution?.action === 'confirmed_offer'} /> : null}
          {item.result?.type === 'cancellation_steps' ? <Text className={detail}>{handoffs[item.result.next_step]}</Text> : null}
          {item.result?.type === 'unavailable' ? <Text className={detail}>{resultLabels[item.result.reason]}</Text> : null}
          {canShowHandoff ? <ProviderHandoff key={`${item.id}:${item.revision}`} item={item} /> : null}
          {!terminal && item.result ? <Text className={detail}>{assistedBillEvidenceGuide(item.kind)}</Text> : null}
          {!terminal && (item.service_paused || !permissionCurrent || !offerCurrent || item.result?.type === 'unavailable') ? (
            <View className="items-start gap-2">
              <BillProviderDirectory kind={item.kind} />
              <BillPrivateRequest kind={item.kind} />
            </View>
          ) : null}
          {!terminal && !updating && (!currentCheck || currentCheck.stillOpen) ? (
            <View className="flex-row flex-wrap gap-2">
              {item.kind === 'cancel' ? <Button label="I have cancellation confirmation" variant="secondary" onPress={() => ask('confirmed_cancelled')} /> : null}
              {quote ? <Button label="I accepted with the provider" variant="secondary" onPress={() => ask('confirmed_offer')} /> : null}
              <Button label="Close without a provider outcome" variant="ghost" onPress={() => ask('closed_without_change')} />
              <Button label="Withdraw permission" variant="ghost" onPress={() => ask('withdrawn')} />
            </View>
          ) : null}
          {scheduleToReview ? (
            <View className={`${panel} items-start`}>
              {scheduleToReview.kind === 'cancel' ? <Text className={detail}>The provider outcome is recorded. Review the effective date before changing your Mintea schedule.</Text> : null}
              <Button label={scheduleToReview.kind === 'cancel' ? 'Review Mintea subscription schedule' : 'Review accepted offer'}
                variant="secondary" onPress={() => {
                  const current = currentScheduleReview.current;
                  if (current?.item.id === item.id && current.item.revision === item.revision && isCurrentSession()) current.open(current.item);
                }} />
            </View>
          ) : requestChecked && scheduleCandidate && !unknownSchedules ? (
            <Text className={detail}>This provider outcome is in your history. Open Bills to review your current schedule separately.</Text>
          ) : null}
          <View className={panel}>
            <Text accessibilityRole="header" aria-level={3} className={strong}>Request history</Text>
            <Text className={detail}>Request events are dated in UTC. Provider confirmations keep the date you entered.</Text>
            {item.history.map((event, index) => (
              <Text key={`${event.revision}-${index}`} className={detail}>
                {dayLabel(utcTimestamp(event.occurred_at)?.slice(0, 10))} · {ASSISTED_BILL_EVENT_LABELS[event.action]}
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
      {unknownSchedules && refreshSchedules ? (
        <View className={`${panel} items-start`}>
          <Text className={detail}>Refresh Bills to check whether a Mintea schedule still needs review.</Text>
          <Button label="Check tracked schedules" variant="secondary" onPress={refreshSchedules} />
        </View>
      ) : null}
      {backLabel && !currentConfirmation ? <Button label={backLabel} variant="secondary" className="self-start" disabled={updating} onPress={close} /> : null}
    </BudgetDialog>
  );
}
