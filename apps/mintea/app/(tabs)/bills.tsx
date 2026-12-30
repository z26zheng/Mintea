import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, RefreshControl, ScrollView, Text, View, useWindowDimensions, type TextInput, type ViewProps } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { getRandomValues, randomUUID } from 'expo-crypto';
import { useIsFocused, useLocalSearchParams, useNavigation, useRouter, type Href } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  BILL_IGNORED_PAYMENT_LIMIT,
  OVERDUE_ESTIMATE_DAYS,
  addBillDays,
  addBillMonths,
  annualSubscriptionReviewKey,
  billCalendarFile,
  canCompareBill,
  canRecordBillCancellation,
  canReviewBillPaymentMatch,
  formatExactMoney,
  formatFullDate,
  isCardStatementPlan,
  isValidIsoDate,
  matchesMovedBillDate,
  subscriptionReviewAgenda,
  subscriptionAmountEvidence,
  upcomingBillReminderEvents,
  upcomingBillWindow,
  type BillWindowDays,
  type AssistedBillCase,
  type AssistedBillQuote,
  type AssistedBillTarget,
  type BillEvent,
  type BillPlanInput,
  type BillPlanRow,
  type FinalBillReview,
  type MovedBillDate,
  type VisibleBill,
  type SubscriptionReviewPatch,
} from '@mintea/core';

import { ProfileShortcut } from '../../components/AppNavigation';
import { useAuth } from '../../lib/auth';
import { useBreakpoint } from '../../lib/breakpoints';
import { createBillCreationStore, newBillCreationId, type BillCreationKind } from '../../lib/billCreationStore';
import { takeBillAlert } from '../../lib/billAlertHandoff';
import { sameBillEstimate } from '../../lib/billEstimateReview';
import { closeBillDialog, openBillDialog, type BillDialogNavigation, type BillDialogStack } from '../../lib/billDialogStack';
import { focusReturnedControl, routePressOpener } from '../../lib/modalRouteFocus';
import { billInputFromEstimate, useRecurringBills, type BillSavingsTarget } from '../../lib/recurringBills';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useRouteModal } from '../../lib/routeModal';
import { canSaveFiles, saveTextFile } from '../../lib/saveFile';
import { sessionStorage } from '../../lib/sessionStorage';
import { useTheme } from '../../lib/theme';
import {
  BillEvents,
  BillScheduleRows,
  BillSummary,
  canOpenBillSavings,
  type BillActions,
  type BillCancellationFocus,
  type EstimatePaymentFocus,
} from '../../components/RecurringBills';
import { BillDateInput } from '../../components/BillDateInput';
import { BillPaymentDialog } from '../../components/BillPaymentDialog';
import { BillDialog, BillEditor, type BillCreationCheck } from '../../components/BillEditor';
import { FamilyBillSchedules } from '../../components/FamilyBillSchedules';
import { BillCalendar } from '../../components/BillCalendar';
import { BillCancellationDialog } from '../../components/BillCancellationDialog';
import { AssistedBillIntake } from '../../components/AssistedBillIntake';
import { AssistedBillHistory, canReviewAssistedCancellation, useAssistedBillFollowUp } from '../../components/AssistedBillHistory';
import { AcceptedBillOfferReview } from '../../components/AcceptedBillOfferReview';
import { BillPrivateRequest } from '../../components/BillPrivateRequest';
import { DialogFocusReturn } from '../../components/DialogFocusReturn';
import { BillSavingsDialog, type BillSavingsDraft } from '../../components/BillSavingsDialog';
import { billOverviewIntent, billScheduleDraftStatus, fallsBeforeCancellation, overviewCalendarDay, selectedBillCalendarDay } from '../../components/billCalendarView';
import { MissedBillReview, billReviewKey } from '../../components/MissedBillReview';
import {
  hasSubscriptionCharge, SubscriptionReview, type AmbiguousRenewalTarget, type PostedPaymentFocus,
  type PostedPaymentTarget, type SubscriptionChargeFocus, type SubscriptionChargeTarget,
} from '../../components/SubscriptionReview';
import { SubscriptionRateReviewDialog } from '../../components/SubscriptionRateReviewDialog';
import { subscriptionReviewQueue } from '../../components/subscriptionSavingsComparison';
import { Button, Card, DecorativeIcon, ErrorNotice, Field, IconButton, Loading, primaryInsetFocus, primarySurface, primaryText } from '../../components/ui';
import { segmentLabel, segmentSurface } from '../../lib/segmentStyles';

const SURFACE = 'overflow-hidden rounded-[22px]';
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const billCreationStore = createBillCreationStore(sessionStorage);
const billStorageWaitMs = 2_000;

const MODES = [
  { value: 'upcoming', label: 'Upcoming', icon: 'list-outline' },
  { value: 'calendar', label: 'Calendar', icon: 'calendar-outline' },
  { value: 'subscriptions', label: 'Subscriptions', icon: 'repeat-outline' },
  { value: 'manage', label: 'Manage', icon: 'create-outline' },
] as const;
const GROUPS = [
  { value: 'tracked', label: 'Tracked' },
  { value: 'suggestions', label: 'Estimates' },
  { value: 'hidden', label: 'Hidden' },
] as const;
type BillGroup = (typeof GROUPS)[number]['value'];
type BillMode = (typeof MODES)[number]['value'];
type SubscriptionTarget = { id: string; scope: string; charge?: { date: string; nominalDate: string };
  ambiguousRenewal?: AmbiguousRenewalTarget };
type SubscriptionVisit = SubscriptionTarget | { scope: string; sessionScope: object; visit: number; entry: 'subscriptions' | 'cancel' };
type PaymentTarget = { scope: string; billId: string; nominalDate: string };
type PaymentFeedback = { message: string; target: PaymentTarget } &
  ({ status: 'paid' | 'skipped' } | { movedDate: string | null } | { match: string | null });
type PaymentAttempt = {
  target: PaymentTarget;
  name: string;
  date: string;
  status: CalendarStatusFocus['status'];
  fromUpcoming: boolean;
};
type CalendarPayment = {
  review: number;
  scope: string;
  target: (Omit<PaymentTarget, 'scope'> & { date?: string }) | null;
  origin: 'upcoming' | 'cashflow' | 'alerts';
  alertRequest?: string;
  previousMode: BillMode;
  previousMonth: string | null;
  previousDay: string | null;
};
type CalendarStatusFocus = {
  billId: string;
  nominalDate: string;
  status: 'expected' | 'paid' | 'skipped';
  cancel: () => void;
};
type BillAlertArrival = { request: string; origin: HTMLElement | null; cancelled: boolean; cancel: () => void };
type ManualBillAttempt = { scope: string; id: string; kind: BillCreationKind; check: BillCreationCheck;
  input?: BillPlanInput; finalCharge?: FinalBillReview; deviceOnly?: boolean; error?: string; trackingUpdatedAt?: number };
type FinalCharge = Pick<FinalBillReview, 'billId' | 'cancellationDate'> & { revision?: string };
type FinalChargeLookup = { key: string; session: AbortController; status: 'checking' | 'failed' | 'missing' | 'unavailable' };
type CancellationRecovery = { date: string } & (
  | { status: 'unconfirmed' | 'unavailable' | 'check-failed' }
  | { status: 'checking'; session: AbortController }
  | { status: 'missing'; revision: string }
);
type CancellationDialog = { kind: 'cancel-subscription'; bill: VisibleBill; fromRequest?: true; confirmedDate?: string; recordedDate?: string;
  checkedAgainst?: string; recovery?: CancellationRecovery | undefined; review?: number; focus?: BillCancellationFocus | undefined;
  finalChargeDuplicate?: boolean };
type AcceptedOffer = AssistedBillCase & { bill_id: string; result: AssistedBillQuote;
  resolution: { action: 'confirmed_offer'; date: string } };
type AcceptedOfferDialog = { kind: 'accepted-offer'; item: AcceptedOffer; planRevision: string };
type Dialog =
  | { kind: 'payment-match'; event: BillEvent }
  | { kind: 'schedule'; title: string; input: BillPlanInput; id?: string; editedAt?: string; manual?: true; estimate?: VisibleBill; draftVersion?: number;
    savedFinalCharge?: true; finalChargeOnOrAfter?: string | undefined; finalCharge?: FinalBillReview | undefined }
  | { kind: 'move'; event: BillEvent; fromReview?: boolean }
  | { kind: 'restore-moved-date'; move: MovedBillDate }
  | { kind: 'remove'; plan: BillPlanRow }
  | CancellationDialog
  | { kind: 'cancel-estimate'; bill: VisibleBill; focus: BillCancellationFocus }
  | { kind: 'assisted-intake'; bill: VisibleBill; target: AssistedBillTarget }
  | { kind: 'assisted-history'; initialId?: string | undefined; initialFollowUp?: boolean }
  | AcceptedOfferDialog
  | { kind: 'subscription-rate-review'; billId: string; sessionScope: object }
  | ({ kind: 'compare-prices'; openedOn: string; acceptedOffer?: AcceptedOffer } & BillSavingsTarget);

function isAcceptedOffer(item: AssistedBillCase): item is AcceptedOffer {
  return item.status === 'closed' && item.kind === 'negotiate' && Boolean(item.bill_id) && item.result?.type === 'quote' &&
    item.result.verified_terms === true && item.resolution?.action === 'confirmed_offer' &&
    typeof item.resolution.date === 'string' && isValidIsoDate(item.resolution.date);
}

function canPreviewAcceptedOffer(quote: AssistedBillQuote) {
  return quote.renewal === 'month_to_month' && quote.service === 'same';
}

function paymentStatusMessage(attempt: PaymentAttempt): string | PaymentFeedback {
  const { status, target, fromUpcoming } = attempt;
  const message = status === 'paid' ? 'Marked paid.' : status === 'skipped' ? 'Skipped this due date.' : 'Restored the due date.';
  return status !== 'expected' && fromUpcoming ? { message, status, target } : message;
}

function scheduleDialog(plan: BillPlanRow): Extract<Dialog, { kind: 'schedule' }> {
  return {
    kind: 'schedule', id: plan.id, editedAt: plan.updated_at,
    title: plan.final_charge_on_or_after ? 'Edit saved final charge'
      : plan.classification === 'subscription' ? 'Edit subscription' : 'Edit bill',
    finalChargeOnOrAfter: plan.final_charge_on_or_after ?? undefined,
    input: {
      name: plan.name, amount_cents: plan.amount_cents, currency: plan.currency,
      cadence: plan.cadence, account_id: plan.account_id, anchor_date: plan.anchor_date, month_anchor_day: plan.month_anchor_day,
      state: plan.state, classification: plan.classification,
      source_payment_id: plan.source_payment_id, evidence_ids: plan.evidence_ids,
    },
  };
}

function estimateDialog(estimate: VisibleBill, classification: 'bill' | 'subscription', draftVersion = 0): Dialog {
  return {
    kind: 'schedule', estimate, draftVersion,
    title: classification === 'subscription' ? 'Track as subscription' : 'Track bill',
    input: { ...billInputFromEstimate(estimate), classification },
  };
}

function EmptyMessage({ children }: Pick<ViewProps, 'children'>) {
  return <Text className="border-t border-ink-100 px-4 py-5 text-sm leading-5 text-ink-600 dark:border-ink-800 dark:text-ink-400">{children}</Text>;
}

type SubscriptionPaymentReturn = ({ kind: 'estimate' } & EstimatePaymentFocus |
  { kind: 'posted'; view: string } & PostedPaymentFocus | { kind: 'charge'; view: string } & SubscriptionChargeFocus) & {
  scope: string; sessionScope: object; phase: 'opening' | 'away' | 'returning';
};

export default function Bills() {
  const { isCurrentSession, sessionScope } = useAuth();
  const router = useRouter();
  const navigation = useNavigation();
  const openRouteModal = useRouteModal();
  const focused = useIsFocused();
  const { fromOverview, billDay, billPlanId, billNominalDate, billAlert, forecastDay, forecastBillId, fromStatement, section } = useLocalSearchParams<{
    fromOverview?: string | string[]; billDay?: string | string[]; forecastDay?: string | string[]; fromStatement?: string;
    billPlanId?: string | string[]; billNominalDate?: string | string[]; billAlert?: string | string[]; forecastBillId?: string | string[];
    section?: string | string[];
  }>();
  const subscriptionsSection = section === 'subscriptions';
  const overviewShortcut = fromOverview ?? (subscriptionsSection ? 'subscriptions' : undefined);
  const consumedOverview = useRef<string | null>(null);
  const { colors } = useTheme();
  const { width } = useBreakpoint();
  const { fontScale: deviceScale } = useWindowDimensions();
  const [webTextScale, setWebTextScale] = useState(1);
  const fontScale = Math.max(1, deviceScale, webTextScale);
  const [contentWidth, setContentWidth] = useState(0);
  const layoutWidth = contentWidth || width;
  // Keep Refresh by the title until all four toolbar actions can fit together.
  const stackHeader = layoutWidth < 640 * fontScale;
  const fitCompactControls = width < 640 && fontScale <= 1.25 && layoutWidth - 32 >= 280 * fontScale;
  const compactActions = stackHeader && fitCompactControls;
  const sideBySide = contentWidth >= 1040 && fontScale <= 1.25;
  const stackBillGroups = layoutWidth - 64 < 220 * fontScale;
  const compactBillGroups = !stackBillGroups && layoutWidth - 64 < 340 * fontScale;
  const wrapModes = !fitCompactControls && layoutWidth - 32 < 310 * fontScale;
  const [days, setDays] = useState<BillWindowDays>(30);
  const [mode, setMode] = useState<BillMode>('upcoming');
  const [opened, setOpened] = useState<BillDialogStack<Dialog> | null>(null);
  const [manualAttempt, setManualAttempt] = useState<ManualBillAttempt | null>(null);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualSaveError, setManualSaveError] = useState('');
  const [paymentRecovery, setPaymentRecovery] = useState<{ attempt: PaymentAttempt; checking: boolean; failed?: boolean } | null>(null);
  const paymentScope = useRef<{ scope: string; attempt: PaymentAttempt | null }>({ scope: '', attempt: null });
  const billStorageRead = useRef(0);
  const billReader = useRef('');
  const cancellationSession = useRef<AbortController | null>(null);
  const finalChargeRequest = useRef<FinalChargeLookup | null>(null);
  const [finalChargeLookup, setFinalChargeLookup] = useState<FinalChargeLookup | null>(null);
  const currentFinalChargeKey = useRef<string | null>(null);
  const dialogId = useRef(0);
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const addTrigger = useRef<View>(null);
  const requestsTrigger = useRef<View>(null);
  const billsHeading = useRef<Text>(null);
  const cancellationGuideTrigger = useRef<View>(null);
  const negotiationGuideTrigger = useRef<View>(null);
  const nativeGuideReturn = useRef<{ scope: string; kind: 'cancel' | 'negotiate'; departed: boolean } | null>(null);
  const nativeCancellationReturn = useRef<{ scope: string; target: BillCancellationFocus; estimate: boolean } | null>(null);
  const savedNotice = useRef<Text>(null);
  const checkPaymentButton = useRef<View>(null);
  const agendaHeading = useRef<Text>(null);
  const subscriptionsHeading = useRef<Text>(null);
  const estimateListTrigger = useRef<View>(null);
  const subscriptionPaymentReturn = useRef<SubscriptionPaymentReturn | null>(null);
  const [estimateExpansion, setEstimateExpansion] = useState<{ id: string; scope: string; sessionScope: object } | null>(null);
  const lastSubscriptionEntry = useRef<SubscriptionVisit | null>(null);
  const cancelEntryFocus = useRef<(() => void) | null>(null);
  const upcomingHeading = useRef<Text>(null);
  const overdueEstimatesHeading = useRef<Text>(null);
  const changing = useRef(false);
  const comparison = opened?.layers.map(({ dialog }) => dialog).find((entry) => entry.kind === 'compare-prices');
  const recurring = useRecurringBills(mode === 'upcoming' && focused, focused ? comparison : undefined, true, focused,
    mode === 'subscriptions' ? 'history' : 'rates');
  const refetchTracking = recurring.refetchTracking;
  const [group, setGroup] = useState<BillGroup>('tracked');
  const [manageSearch, setManageSearch] = useState<{ scope: string; value: string } | null>(null);
  const manageSearchInput = useRef<TextInput>(null);
  const [monthChoice, setMonthChoice] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [agendaEntry, setAgendaEntry] = useState<{ scope: string; day: string } | null>(null);
  const lastAgendaEntry = useRef<typeof agendaEntry>(null);
  const [calendarPayment, setCalendarPayment] = useState<CalendarPayment | null>(null);
  const calendarReview = useRef(0);
  const calendarStatusFocus = useRef<CalendarStatusFocus | null>(null);
  const calendarStatusRow = useRef<View>(null);
  const alertArrival = useRef<BillAlertArrival | null>(null);
  const alertRow = useRef<View>(null);
  const [savedCalendarStatus, setSavedCalendarStatus] = useState<CalendarStatusFocus | null>(null);
  const [requestedSubscription, setRequestedSubscription] = useState<SubscriptionVisit>();
  const [returnSubscription, setReturnSubscription] = useState<SubscriptionTarget | null>(null);
  const [annualReviews, setAnnualReviews] = useState<{ scope: string; keys: ReadonlySet<string> } | null>(null);
  const [priceReviews, setPriceReviews] = useState<{ scope: string; keys: ReadonlySet<string> } | null>(null);
  const [duplicateReviews, setDuplicateReviews] = useState<{ scope: string; keys: ReadonlySet<string> } | null>(null);
  const [savingsDrafts, setSavingsDrafts] = useState<{
    scope: string;
    values: ReadonlyMap<string, { revision: string; draft: BillSavingsDraft }>;
  }>(
    () => ({ scope: '', values: new Map() }),
  );
  const [moveDate, setMoveDate] = useState('');
  const [feedback, setFeedback] = useState<string | PaymentFeedback | null>(null);
  const [dismissed, setDismissed] = useState<{ scope: string; ids: ReadonlySet<string> } | null>(null);
  const [showOtherPastDue, setShowOtherPastDue] = useState(false);
  const [showAllOverdueEstimates, setShowAllOverdueEstimates] = useState(false);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [calendarStatus, setCalendarStatus] = useState<string | null>(null);
  const [calendarPhase, setCalendarPhase] = useState<'checking' | 'saving' | null>(null);
  const [showExport, setShowExport] = useState(false);
  const calendarExport = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!focused) return;
    return () => {
      calendarExport.current?.abort();
      calendarExport.current = null;
      setCalendarPhase(null);
    };
  }, [focused]);
  useEffect(() => {
    if (focused) void refetchTracking?.({ cancelRefetch: false });
  }, [focused, refetchTracking]);

  const data = recurring.data;
  const reviewScope = recurring.reviewScope;
  billReader.current = reviewScope;
  if (paymentScope.current.scope !== reviewScope) paymentScope.current = { scope: reviewScope, attempt: null };
  const pendingPayment = paymentRecovery?.attempt === paymentScope.current.attempt ? paymentRecovery : null;
  const scopedAttempt = manualAttempt?.scope === reviewScope ? manualAttempt : null;
  const paymentFeedback = typeof feedback !== 'string' && feedback?.target.scope === reviewScope ? feedback : null;
  const feedbackMessage = typeof feedback === 'string' ? feedback : paymentFeedback?.message;
  const updatedPayment = paymentFeedback && focused && !recurring.isError ? data?.events.find((event) =>
    event.bill.plan?.id === paymentFeedback.target.billId && event.nominalDate === paymentFeedback.target.nominalDate &&
    ('movedDate' in paymentFeedback ? (event.override?.moved_date ?? null) === paymentFeedback.movedDate
      : 'match' in paymentFeedback ? (event.reviewedPaymentMatch?.payment_id ?? null) === paymentFeedback.match
        : event.status === paymentFeedback.status)) : undefined;
  const managePayment = mode === 'manage' && paymentFeedback && 'match' in paymentFeedback ? paymentFeedback.target : undefined;
  const reviewablePayment = mode === 'upcoming' || managePayment ? updatedPayment : undefined;
  const reviewingMove = paymentFeedback && 'movedDate' in paymentFeedback;
  const paymentLink = mode === 'calendar' && calendarPayment?.scope === reviewScope ? calendarPayment : null;
  const selectedPayment = paymentLink?.target;
  const alertLink = paymentLink?.origin === 'alerts' ? paymentLink : null;
  const alertRequest = fromOverview === undefined ? alertLink?.alertRequest
    : fromOverview === 'calendar' && typeof billAlert === 'string' ? billAlert : undefined;
  const staleCalendarReview = Boolean(calendarPayment && calendarPayment.scope !== reviewScope);
  const manageSearchValue = manageSearch?.scope === reviewScope ? manageSearch.value : '';
  const manageSearchTerm = manageSearchValue.trim().normalize('NFKC').toLowerCase();
  const matchesBillName = (bills: VisibleBill[]) => manageSearchTerm
    ? bills.filter(({ name }) => name.normalize('NFKC').toLowerCase().includes(manageSearchTerm))
    : bills;
  const manageResults = mode === 'manage' && data ? {
    tracked: matchesBillName(data.tracked),
    suggestions: matchesBillName(data.suggestions),
    hidden: matchesBillName(data.hidden),
  } : null;
  const managedBills = manageResults?.[group] ?? [];
  const managedBillIds = new Set(managedBills.map(({ id }) => id));
  const managedMoves = group === 'tracked' ? data?.movedDates.filter(({ plan }) => managedBillIds.has(plan.id)) ?? [] : [];
  const dialogLayers = opened?.scope === reviewScope ? opened.layers : [];
  const activeDialog = dialogLayers.at(-1);
  const dialog = activeDialog?.dialog ?? null;
  useEffect(() => {
    if (dialog?.kind === 'subscription-rate-review' && dialog.sessionScope !== sessionScope) {
      setOpened((previous) => closeBillDialog(previous, reviewScope, activeDialog?.id));
    }
  }, [activeDialog?.id, dialog, reviewScope, sessionScope]);
  const rates = recurring.subscriptionRates;
  const rateReviews = recurring.currentSubscriptionRates ?? [];
  const ratesByBill = new Map(rateReviews.map((rate) => [rate.bill_id, rate]));
  useLayoutEffect(() => {
    if (!focused || dialog?.kind !== 'cancel-subscription') return;
    const session = new AbortController();
    cancellationSession.current = session;
    return () => {
      session.abort();
      cancellationSession.current = null;
    };
  }, [activeDialog?.id, dialog?.kind, focused, reviewScope]);
  const rootDialog = dialogLayers[0]?.dialog;
  const cancellationFocus = rootDialog?.kind === 'cancel-subscription' || rootDialog?.kind === 'cancel-estimate' ? rootDialog.focus : undefined;
  const dialogFallback = useMemo(() => ({
    get current() {
      return cancellationFocus?.action.current ?? cancellationFocus?.row.current
        ?? (rootDialog?.kind === 'cancel-estimate' ? estimateListTrigger.current ?? subscriptionsHeading.current : null)
        ?? (rootDialog?.kind === 'subscription-rate-review' ? subscriptionsHeading.current : null)
        ?? (rootDialog?.kind === 'assisted-history' ? requestsTrigger.current : addTrigger.current);
    },
  }), [cancellationFocus, rootDialog?.kind]);
  const savingsTarget = comparison?.scope === reviewScope ? comparison : undefined;
  const subscriptionVisit = requestedSubscription && requestedSubscription.scope === reviewScope &&
    (!('visit' in requestedSubscription) || requestedSubscription.sessionScope === sessionScope) ? requestedSubscription : undefined;
  const selectedSubscription = subscriptionVisit && 'id' in subscriptionVisit ? subscriptionVisit : undefined;
  const subscriptionEntry = subscriptionVisit && 'visit' in subscriptionVisit ? subscriptionVisit : undefined;
  const subscriptionReviewKey = `${reviewScope}:${selectedSubscription?.id ?? ''}:${subscriptionEntry?.visit ?? ''}`;
  const historyChecked = recurring.historyStatus === 'ready' || recurring.historyStatus === 'partial';
  const completeHistory = recurring.historyStatus === 'ready';
  const review = completeHistory ? recurring.reviewData : undefined;
  const overdueEstimates = completeHistory ? data?.overdueEstimates ?? [] : [];
  const subscriptionEstimates = useMemo(() => mode === 'subscriptions' && focused && completeHistory &&
    recurring.subscriptionSavingsReady && !recurring.isError && data ? [...data.suggestions, ...data.overdueEstimates] : undefined,
  [completeHistory, data, focused, mode, recurring.isError, recurring.subscriptionSavingsReady]);
  const estimateGuideCandidates = useRef<VisibleBill[] | undefined>(undefined);
  estimateGuideCandidates.current = dialog ? undefined : subscriptionEstimates;
  const expandedEstimateId = estimateExpansion?.scope === reviewScope && estimateExpansion.sessionScope === sessionScope &&
    subscriptionEstimates?.some(({ id }) => id === estimateExpansion.id) ? estimateExpansion.id : null;
  const pendingSubscriptionPayment = subscriptionPaymentReturn.current;
  const paymentReturn = pendingSubscriptionPayment?.scope === reviewScope && pendingSubscriptionPayment.sessionScope === sessionScope &&
    mode === 'subscriptions' && !dialog && overviewShortcut === undefined && isCurrentSession() ? pendingSubscriptionPayment : undefined;
  const estimatePaymentFocus = paymentReturn?.kind === 'estimate' ? paymentReturn : undefined;
  const postedPaymentFocus = paymentReturn?.kind === 'posted' && paymentReturn.view === subscriptionReviewKey ? paymentReturn : undefined;
  const subscriptionChargeFocus = paymentReturn?.kind === 'charge' && paymentReturn.view === subscriptionReviewKey ? paymentReturn : undefined;
  const checkingSubscriptionPayment = recurring.historyStatus === 'checking' || recurring.isRefreshing || recurring.isSaving || rates.isFetching;
  const reviewedAnnual = annualReviews?.scope === reviewScope ? annualReviews.keys : undefined;
  const reviewedPrices = priceReviews?.scope === reviewScope ? priceReviews.keys : undefined;
  const subscriptionAgenda = useMemo(() => data
    ? subscriptionReviewAgenda(data.bills, data.events, data.today, completeHistory, reviewedAnnual, reviewedPrices,
      recurring.subscriptionRateEvidence) : null,
  [data, completeHistory, reviewedAnnual, reviewedPrices, recurring.subscriptionRateEvidence]);
  const subscriptionRows = useMemo(() => new Map(subscriptionAgenda?.rows.map((row) => [row.bill.id, row])),
    [subscriptionAgenda]);
  const currentSubscriptionCharges = useRef<{ view: string; sessionScope: object; rows: typeof subscriptionRows;
    accounts: NonNullable<typeof data>['accounts'] } | undefined>(undefined);
  currentSubscriptionCharges.current = focused && mode === 'subscriptions' && completeHistory && !dialog &&
    overviewShortcut === undefined && !recurring.isError && data
    ? { view: subscriptionReviewKey, sessionScope, rows: subscriptionRows, accounts: data.accounts } : undefined;
  const verified = focused && completeHistory && recurring.subscriptionSavingsReady ? recurring.verifiedScope : undefined;
  const ambiguousRenewals = useMemo(() => verified && data?.reviewedPaymentMatches
    ? data.events.filter(({ bill, hasAmbiguousDetectedPayments, reviewedPaymentMatch, status }) =>
      hasAmbiguousDetectedPayments && status === 'expected' && !reviewedPaymentMatch &&
      bill.plan?.user_id === verified.userId && bill.plan.household_id === verified.householdId)
      .sort((a, b) => b.date.localeCompare(a.date) || a.bill.name.localeCompare(b.bill.name) || a.nominalDate.localeCompare(b.nominalDate))
    : [], [data, verified]);
  const currentAmbiguousRenewals = useRef(ambiguousRenewals);
  currentAmbiguousRenewals.current = ambiguousRenewals;
  const reviewedDuplicates = duplicateReviews?.scope === reviewScope ? duplicateReviews.keys : undefined;
  const queue = useMemo(() => subscriptionReviewQueue(subscriptionAgenda, verified, reviewedDuplicates),
    [subscriptionAgenda, verified, reviewedDuplicates]);
  const reviewDetail = `${queue.count.toLocaleString()} ${queue.count === 1 ? 'schedule needs' : 'schedules need'} attention` +
    (queue.duplicates.length ? ' · Possible duplicates' : '');
  const visibleAccounts = new Set(data?.accounts.map(({ id }) => id));
  const confirmedCharge = scopedAttempt?.kind === 'final-charge' && scopedAttempt.check.status === 'found'
    ? scopedAttempt.check.plan : null;
  const refreshedCharge = confirmedCharge ? ownedTrackedBill(confirmedCharge.id)?.plan : null;
  const shouldRecheck = Boolean(confirmedCharge && (
    recurring.isError || !recurring.hasScope ||
    (confirmedCharge.account_id && (!historyChecked || !visibleAccounts.has(confirmedCharge.account_id))) ||
    (scopedAttempt?.trackingUpdatedAt !== recurring.trackingUpdatedAt && (!refreshedCharge ||
      refreshedCharge.state !== 'tracked' || refreshedCharge.account_id !== confirmedCharge.account_id ||
      refreshedCharge.updated_at !== confirmedCharge.updated_at))
  ));
  const pendingManual = useMemo<ManualBillAttempt | null>(() => shouldRecheck && scopedAttempt
    ? { ...scopedAttempt, check: { status: 'unconfirmed', error: 'final-charge' } } : scopedAttempt,
  [scopedAttempt, shouldRecheck]);
  useLayoutEffect(() => {
    if (shouldRecheck) setManualAttempt((previous) => previous === scopedAttempt ? pendingManual : previous);
  }, [shouldRecheck, scopedAttempt, pendingManual]);
  const currentManual = useRef<{ attempt: ManualBillAttempt; dialog: number; ready: boolean;
    visibleAccounts: ReadonlySet<string>; trackingUpdatedAt: number } | null>(null);
  currentManual.current = focused && activeDialog && dialog?.kind === 'schedule' && dialog.manual && pendingManual
    ? { attempt: pendingManual, dialog: activeDialog.id, ready: !recurring.isError && recurring.hasScope && !recurring.isSaving,
      visibleAccounts, trackingUpdatedAt: recurring.trackingUpdatedAt } : null;
  const dialogAccount = dialog?.kind === 'schedule' ? dialog.manual ? null : dialog.input.account_id
    : dialog?.kind === 'remove' ? dialog.plan.account_id
      : dialog?.kind === 'move' || dialog?.kind === 'payment-match' ? dialog.event.bill.accountId
        : dialog?.kind === 'restore-moved-date' ? dialog.move.plan.account_id
          : dialog?.kind === 'cancel-subscription' || dialog?.kind === 'cancel-estimate' || dialog?.kind === 'assisted-intake'
            ? dialog.bill.accountId : undefined;
  const dialogAccountUnavailable = Boolean(dialogAccount && data && historyChecked && !visibleAccounts.has(dialogAccount));
  const canShowDialog = Boolean(focused && data && !recurring.isError && opened?.scope === reviewScope &&
    (!dialogAccount || (historyChecked && !dialogAccountUnavailable)));
  const staleMovedDate = dialog?.kind === 'restore-moved-date' && historyChecked &&
    !data?.movedDates.some((move) => matchesMovedBillDate(dialog.move, move));
  const canShowRequests = focused && recurring.hasScope && dialog?.kind === 'assisted-history';
  const assistedTarget = dialog?.kind === 'assisted-intake' ? dialog.target : undefined;
  const assistedCurrent = Boolean(assistedTarget && data?.tracked.some(({ plan }) =>
    plan?.id === assistedTarget.billId && plan.updated_at === assistedTarget.revision));
  const savingsDraftId = savingsTarget?.acceptedOffer
    ? `offer:${savingsTarget.acceptedOffer.id}:${savingsTarget.acceptedOffer.revision}` : savingsTarget?.billId;
  const draftKey = savingsTarget ? `${savingsDraftId}:${savingsTarget.revision}` : '';
  const savedDraft = savingsDraftId && savingsDrafts.scope === reviewScope ? savingsDrafts.values.get(savingsDraftId) : undefined;
  const latestSavingsBill = savingsTarget?.scope === reviewScope ? data?.tracked.find(({ id }) => id === savingsTarget.billId) : undefined;
  const savingsBill = useMemo(() => {
    if (!data || !savingsTarget || !latestSavingsBill || !canCompareBill(latestSavingsBill.plan) || !canOpenBillSavings(latestSavingsBill) ||
        latestSavingsBill.plan.updated_at !== savingsTarget.revision || recurring.savingsCheck.data !== true ||
        (savingsTarget.acceptedOffer && latestSavingsBill.plan.currency !== savingsTarget.acceptedOffer.currency)) return undefined;
    const { id, plan, nextTrackedDue, payments } = latestSavingsBill;
    const events = data.events.filter(({ bill }) => bill.id === id);
    const reviewed = subscriptionRows.get(id);
    const comparableRate = !savingsTarget.acceptedOffer && reviewed?.bill.plan?.updated_at === plan.updated_at &&
      recurring.currentSubscriptionRates?.some((rate) => rate.bill_id === id && rate.comparable);
    return {
      plan, nextTrackedDue, latestPayment: payments[0],
      reviewedRatePayment: comparableRate ? reviewed?.reviewedRatePayment : undefined,
      marks: data.occurrenceMarks.filter(({ bill_id }) => bill_id === id),
      calendarReady: !plan.account_id || completeHistory,
      paymentDates: {
        posted: new Set(events.filter(({ status }) => status === 'posted').map(({ nominalDate }) => nominalDate)),
        uncertain: new Set(events.filter(({ status, hasPossibleMatch }) => status === 'expected' && hasPossibleMatch).map(({ nominalDate }) => nominalDate)),
      },
    };
  }, [completeHistory, data, latestSavingsBill, recurring.currentSubscriptionRates, recurring.savingsCheck.data, savingsTarget, subscriptionRows]);
  const savingsIssue = recurring.savingsCheck.isError || recurring.savingsCheck.isPaused || recurring.isError || recurring.historyError ? 'retry'
    : recurring.savingsCheck.isFetching || recurring.savingsCheck.isPending || !historyChecked ? 'checking'
      : !savingsBill ? 'changed' : undefined;

  useEffect(() => {
    setSavingsDrafts((previous) => previous.scope === reviewScope ? previous : { scope: reviewScope, values: new Map() });
    setOpened((previous) => previous && previous.scope !== reviewScope ? null : previous);
    setManualAttempt((previous) => previous?.scope === reviewScope ? previous : null);
    setAnnualReviews((previous) => previous?.scope === reviewScope ? previous : null);
    setPriceReviews((previous) => previous?.scope === reviewScope ? previous : null);
    setDuplicateReviews((previous) => previous?.scope === reviewScope ? previous : null);
    setFeedback((previous) => typeof previous === 'string' || previous?.target.scope === reviewScope ? previous : null);
  }, [reviewScope]);
  useEffect(() => {
    setEstimateExpansion((previous) => previous?.scope === reviewScope && previous.sessionScope === sessionScope ? previous : null);
  }, [reviewScope, sessionScope]);
  useEffect(() => {
    if (!staleCalendarReview) return;
    setCalendarPayment(null);
    setMonthChoice(null);
    setSelectedDay(null);
  }, [staleCalendarReview]);
  useEffect(() => {
    if (!dialogAccountUnavailable || recurring.isSaving || opened?.scope !== reviewScope) return;
    setOpened((previous) => closeBillDialog(previous, reviewScope, activeDialog?.id));
    setFeedback('The linked account is no longer available in Bills.');
  }, [activeDialog?.id, dialogAccountUnavailable, opened?.scope, recurring.isSaving, reviewScope]);
  useEffect(() => {
    if (!focused || Platform.OS === 'web') return;
    if (cancellationFocus) {
      nativeCancellationReturn.current = { scope: reviewScope, target: cancellationFocus, estimate: rootDialog?.kind === 'cancel-estimate' };
      return;
    }
    const pending = nativeCancellationReturn.current;
    if (!pending || dialog) return;
    nativeCancellationReturn.current = null;
    if (pending.scope !== reviewScope) return;
    const frame = requestAnimationFrame(() => {
      const control = pending.target.action.current ?? pending.target.row.current ??
        (pending.estimate ? estimateListTrigger.current : null) ?? subscriptionsHeading.current ?? addTrigger.current;
      if (control) AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, dialog, cancellationFocus, reviewScope, rootDialog?.kind]);
  useEffect(() => {
    const pending = nativeGuideReturn.current;
    if (!pending) return;
    if (pending.scope !== reviewScope) { nativeGuideReturn.current = null; return; }
    if (!focused) { pending.departed = true; return; }
    if (!pending.departed) return;
    nativeGuideReturn.current = null;
    if (overviewShortcut === 'cancel' || overviewShortcut === 'compare-prices' || overviewShortcut === 'subscriptions') return;
    const frame = requestAnimationFrame(() => {
      const trigger = pending.kind === 'cancel' ? cancellationGuideTrigger : negotiationGuideTrigger;
      const target = trigger.current ?? billsHeading.current;
      if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, overviewShortcut, reviewScope]);
  useLayoutEffect(() => navigation.addListener('blur', () => {
    const pending = subscriptionPaymentReturn.current;
    if (!pending) return;
    if (pending.phase === 'returning') subscriptionPaymentReturn.current = null;
    else pending.phase = 'away';
  }), [navigation]);
  useLayoutEffect(() => {
    const pending = subscriptionPaymentReturn.current;
    if (!pending) return;
    const cancel = () => {
      if (subscriptionPaymentReturn.current === pending) subscriptionPaymentReturn.current = null;
    };
    if (pending.scope !== reviewScope || pending.sessionScope !== sessionScope || mode !== 'subscriptions' || dialog ||
        overviewShortcut !== undefined || (pending.kind !== 'estimate' && pending.view !== subscriptionReviewKey) || !isCurrentSession()) { cancel(); return; }
    if (!focused || !navigation.isFocused()) {
      if (pending.phase === 'returning') cancel();
      else pending.phase = 'away';
      return;
    }
    if (pending.phase === 'opening') return;
    pending.phase = 'returning';

    const doc = Platform.OS === 'web' ? document : null;
    const interrupts = ['keydown', 'pointerdown', 'wheel', 'visibilitychange'] as const;
    function focusMoved(event: FocusEvent) {
      if (pending?.kind === 'estimate' || (event.target !== doc && event.target !== doc?.body && event.target !== doc?.documentElement)) cancel();
    }
    for (const event of interrupts) doc?.addEventListener(event, cancel, true);
    doc?.addEventListener('focusin', focusMoved, true);
    let disposed = false;
    const fallback = () => pending.row.current ?? (pending.kind === 'posted' ? pending.section.current
      : pending.kind === 'estimate' ? estimateListTrigger.current : null) ?? subscriptionsHeading.current ?? billsHeading.current;
    const target = () => pending.action.current ?? fallback();
    const current = () => !disposed && subscriptionPaymentReturn.current === pending && navigation.isFocused() && isCurrentSession();
    let frame: number | undefined;
    let attempts = 0;
    const maxAttempts = pending.kind === 'estimate' ? 12 : 45;
    const restore = () => {
      if (!current()) return;
      const control = target();
      if (doc) {
        const result = pending.kind === 'estimate'
          ? focusReturnedControl({ opener: control, fallback: () => null }, doc)
          : focusReturnedControl({ opener: pending.action.current, fallback }, doc);
        if (result === 'wait' && ++attempts < maxAttempts) frame = requestAnimationFrame(restore);
        else cancel();
        return;
      }
      if (!control) { cancel(); return; }
      const arrive = (y?: number) => {
        if (!current() || target() !== control) return;
        cancel();
        if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
        AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
      };
      if (scrollContent.current) control.measureLayout(scrollContent.current, (_x, y) => arrive(y), () => arrive());
      else arrive();
    };
    const canRestore = pending.kind === 'estimate' ? subscriptionEstimates || (recurring.historyStatus !== 'checking' && !recurring.isRefreshing)
      : !checkingSubscriptionPayment;
    if (canRestore) {
      frame = requestAnimationFrame(restore);
    }
    return () => {
      disposed = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const event of interrupts) doc?.removeEventListener(event, cancel, true);
      doc?.removeEventListener('focusin', focusMoved, true);
    };
  }, [dialog, focused, overviewShortcut, isCurrentSession, mode, navigation, recurring.historyStatus, recurring.isRefreshing,
    reviewScope, sessionScope, subscriptionEstimates, subscriptionReviewKey, checkingSubscriptionPayment, recurring.subscriptionHistory]);
  useEffect(() => {
    if (!alertRequest && !(mode === 'calendar' && agendaEntry?.scope === reviewScope)) {
      scroll.current?.scrollTo({ y: 0, animated: false });
    }
    if (mode !== 'calendar') {
      setCalendarPayment(null);
      setAgendaEntry(null);
    }
  }, [mode]);
  const currentMonth = data ? `${data.today.slice(0, 7)}-01` : '';
  const earliestMonth = data ? addBillMonths(currentMonth, -12) : '';
  const latestMonth = data ? addBillMonths(currentMonth, 12) : '';
  const outsideMonth = monthChoice && data ? data.events.some(({ date }) => date.slice(0, 7) === monthChoice.slice(0, 7)) : false;
  const month = !staleCalendarReview && monthChoice && (outsideMonth || monthChoice >= earliestMonth && monthChoice <= latestMonth) ? monthChoice : currentMonth;
  const activeDay = selectedBillCalendarDay(staleCalendarReview ? null : selectedDay, data?.today, month);
  // A shortcut is a single arrival. Returning from options, refreshing the
  // list or coming back to this tab must preserve the reader's position.
  const visibleAgendaEntry = mode === 'calendar' && !alertRequest && agendaEntry?.scope === reviewScope &&
    agendaEntry.day === activeDay ? agendaEntry : null;
  const visibleSubscriptionEntry = mode === 'subscriptions' && overviewShortcut === undefined && !fromStatement && data
    ? subscriptionEntry : undefined;
  useLayoutEffect(() => {
    if (visibleAgendaEntry) {
      if (lastAgendaEntry.current === visibleAgendaEntry) return;
      lastAgendaEntry.current = visibleAgendaEntry;
    } else {
      if (!visibleSubscriptionEntry || lastSubscriptionEntry.current === visibleSubscriptionEntry) return;
      lastSubscriptionEntry.current = visibleSubscriptionEntry;
      if (postedPaymentFocus || subscriptionChargeFocus) return;
    }
    if (!focused || dialog || recurring.isError) return;
    const headingRef = visibleAgendaEntry ? agendaHeading : subscriptionsHeading;
    const doc = Platform.OS === 'web' ? document : null;
    const origin = doc?.activeElement;
    const interrupts = ['keydown', 'pointerdown', 'wheel', 'visibilitychange'] as const;
    let interrupted = false;
    function cancel() {
      interrupted = true;
      for (const event of interrupts) doc?.removeEventListener(event, cancel, true);
      if (cancelEntryFocus.current === cancel) cancelEntryFocus.current = null;
    }
    cancelEntryFocus.current = cancel;
    for (const event of interrupts) doc?.addEventListener(event, cancel, true);
    const frame = requestAnimationFrame(() => {
      const heading = headingRef.current;
      if (interrupted || !heading || !isCurrentSession()) { cancel(); return; }
      if (doc) {
        cancel();
        const node = heading as unknown as HTMLElement;
        focusReturnedControl({ opener: node, fallback: () => null, replaceFocus: origin as HTMLElement | null, scrollBlock: 'start' }, doc);
        return;
      }
      function arrive(y?: number) {
        if (!interrupted && heading && heading === headingRef.current && isCurrentSession()) {
          if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
          AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
        }
        cancel();
      }
      if (scrollContent.current) heading.measureLayout(scrollContent.current, (_x, y) => arrive(y), () => arrive());
      else arrive();
    });
    return () => { cancelAnimationFrame(frame); cancel(); };
  }, [visibleAgendaEntry, visibleSubscriptionEntry, focused, dialog, recurring.isError, mode, postedPaymentFocus, subscriptionChargeFocus, sessionScope]);
  useEffect(() => {
    if (!focused || (mode !== 'upcoming' && !managePayment) || !paymentFeedback) return;
    const frame = requestAnimationFrame(() => {
      if (!savedNotice.current) return;
      if (Platform.OS === 'web') savedNotice.current.focus();
      else {
        scroll.current?.scrollTo({ y: 0, animated: false });
        AccessibilityInfo.sendAccessibilityEvent(savedNotice.current, 'focus');
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, mode, paymentFeedback, managePayment]);
  useEffect(() => {
    if (mode !== 'calendar' || !updatedPayment || !paymentFeedback || (!reviewingMove && !('match' in paymentFeedback))) return;
    // A matched charge can appear on its posting day instead of the saved due date.
    setMonthChoice(`${updatedPayment.date.slice(0, 7)}-01`);
    setSelectedDay(updatedPayment.date);
    setFeedback((current) => current === paymentFeedback ? paymentFeedback.message : current);
  }, [mode, updatedPayment, reviewingMove, paymentFeedback]);
  const pendingPaymentAttempt = pendingPayment?.attempt;
  useEffect(() => {
    if (!focused || dialog || !pendingPaymentAttempt) return;
    const frame = requestAnimationFrame(() => {
      const button = checkPaymentButton.current;
      if (!button || paymentScope.current.attempt !== pendingPaymentAttempt) return;
      if (Platform.OS === 'web') button.focus();
      else {
        scroll.current?.scrollTo({ y: 0, animated: false });
        AccessibilityInfo.sendAccessibilityEvent(button, 'focus');
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [dialog, focused, pendingPaymentAttempt]);
  useEffect(() => {
    if (!savingsTarget || !savingsDraftId || savingsIssue !== 'changed') return;
    setSavingsDrafts((previous) => {
      if (previous.scope !== savingsTarget.scope || !previous.values.has(savingsDraftId)) return previous;
      const values = new Map(previous.values);
      values.delete(savingsDraftId);
      return { ...previous, values };
    });
  }, [savingsIssue, savingsTarget, savingsDraftId]);
  const dismissedIds = dismissed && dismissed.scope === reviewScope ? dismissed.ids : new Set<string>();
  const reviewEvents = new Set(review?.bills.map(billReviewKey));
  const otherPastDue = (data?.overdue ?? []).filter((event) => !reviewEvents.has(billReviewKey(event)) &&
    (!event.bill.accountId || visibleAccounts.has(event.bill.accountId)));
  const due = data ? upcomingBillWindow(data.upcoming, data.today, days) : null;
  const summaryHistoryStatus = completeHistory && recurring.hasSavedBillSchedules === undefined ? 'checking' : recurring.historyStatus;
  const needsBillSetup = Boolean(summaryHistoryStatus === 'ready' && recurring.hasSavedBillSchedules === false && data &&
    !data.tracked.length && !data.hidden.length && !data.suggestions.length && !data.upcoming.length && !overdueEstimates.length);
  const monthEnd = data ? addBillDays(addBillMonths(month, 1), -1) : '';
  const calendarEvents = data?.events.filter(({ date }) => date >= month && date <= monthEnd)
    .map((event) => event.hasAmbiguousDetectedPayments && !ambiguousRenewals.includes(event)
      ? { ...event, hasAmbiguousDetectedPayments: undefined, hasPossibleMatch: undefined, possiblePayments: undefined }
      : event) ?? [];
  const selectedEvents = activeDay ? calendarEvents.filter(({ date }) => date === activeDay) : calendarEvents;
  const calendarRenewal = mode === 'calendar' && returnSubscription?.scope === reviewScope
    ? returnSubscription.ambiguousRenewal : undefined;
  const ambiguousCalendarEvent = calendarRenewal && ambiguousRenewals.find(({ bill, date, nominalDate }) =>
    bill.id === calendarRenewal.billId && date === calendarRenewal.date && date === activeDay && nominalDate === calendarRenewal.nominalDate);
  const showCalendar = mode === 'calendar' || (sideBySide && mode === 'upcoming');
  const alertTarget = alertLink?.target;
  const alertEvent = data && alertTarget?.date && activeDay === alertTarget.date
    ? upcomingBillReminderEvents(selectedEvents, data.today, alertTarget.date).find(({ bill, nominalDate }) =>
      bill.plan.id === alertTarget.billId && nominalDate === alertTarget.nominalDate &&
      (completeHistory || !bill.accountId || Boolean(bill.plan.card_account_id))) : undefined;
  const canFocusAlert = Boolean(alertEvent && !recurring.isRefreshing && recurring.historyStatus !== 'checking');
  const savedCalendarEvent = savedCalendarStatus && selectedEvents.find((event) =>
    event.bill.plan?.id === savedCalendarStatus.billId && event.nominalDate === savedCalendarStatus.nominalDate);
  const pendingAlert = alertArrival.current;
  const calendarFocusTarget = savedCalendarEvent && calendarStatusFocus.current === savedCalendarStatus
    ? { event: savedCalendarEvent, ref: calendarStatusRow }
    : alertEvent && pendingAlert && !pendingAlert.cancelled && pendingAlert.request === alertLink?.alertRequest
      ? { event: alertEvent, ref: alertRow } : undefined;
  // A scope change (including a covering route) retires an in-flight focus handoff.
  useLayoutEffect(() => () => calendarStatusFocus.current?.cancel(),
    [activeDay, dialog, focused, mode, month, recurring.isError, reviewScope, selectedPayment]);
  useLayoutEffect(() => {
    const target = savedCalendarStatus;
    if (!target || calendarStatusFocus.current !== target) return;
    if (!savedCalendarEvent) { target.cancel(); return; }
    // Undo can reveal a posted match instead of an expected occurrence.
    if (savedCalendarEvent.status !== target.status && !(target.status === 'expected' && savedCalendarEvent.status === 'posted')) return;
    const frame = requestAnimationFrame(() => {
      if (calendarStatusFocus.current !== target) return;
      const row = calendarStatusRow.current;
      target.cancel();
      if (!row) return;
      if (Platform.OS === 'web') focusReturnedControl({ opener: row, fallback: () => null }, document);
      else AccessibilityInfo.sendAccessibilityEvent(row, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [savedCalendarEvent, savedCalendarStatus]);

  // Start listening while the alert's schedule is still being verified.
  useLayoutEffect(() => {
    if (!alertRequest || !focused || dialog || recurring.isError || alertArrival.current?.request === alertRequest) return;
    const doc = Platform.OS === 'web' ? document : null;
    const origin = doc?.activeElement as HTMLElement | null | undefined;
    const interruptions = ['pointerdown', 'keydown', 'wheel', 'scroll', 'visibilitychange'] as const;
    function cancel() {
      if (arrival.cancelled) return;
      arrival.cancelled = true;
      doc?.removeEventListener('focusin', focusMoved, true);
      for (const type of interruptions) doc?.removeEventListener(type, cancel, true);
    }
    function focusMoved(event: FocusEvent) {
      if (event.target !== origin && event.target !== doc?.body && event.target !== doc?.documentElement) cancel();
    }
    const arrival = { request: alertRequest, origin: origin ?? null, cancelled: false, cancel };
    alertArrival.current = arrival;
    doc?.addEventListener('focusin', focusMoved, true);
    for (const type of interruptions) doc?.addEventListener(type, cancel, true);
    return cancel;
  }, [alertRequest, dialog, focused, recurring.isError, reviewScope]);

  useLayoutEffect(() => {
    const arrival = alertArrival.current;
    if (!alertLink || !arrival || arrival.cancelled || arrival.request !== alertRequest || arrival.request !== alertLink.alertRequest) return;
    if (!canFocusAlert) { arrival.cancel(); return; }
    let current = true;
    const frame = requestAnimationFrame(() => {
      if (!current) return;
      const row = alertRow.current;
      if (arrival.cancelled || !row) { arrival.cancel(); return; }
      if (Platform.OS === 'web') {
        arrival.cancel();
        focusReturnedControl({ opener: row, fallback: () => null, replaceFocus: arrival.origin,
          scrollBlock: sideBySide ? 'nearest' : 'start' }, document);
        return;
      }
      const content = scrollContent.current;
      const arrive = (y?: number) => {
        if (!current || arrival.cancelled || row !== alertRow.current || content !== scrollContent.current) return;
        arrival.cancel();
        if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
        AccessibilityInfo.sendAccessibilityEvent(row, 'focus');
      };
      if (content) row.measureLayout(content, (_x, y) => arrive(y), () => arrive());
      else arrive();
    });
    return () => { current = false; cancelAnimationFrame(frame); };
  }, [alertLink, alertRequest, canFocusAlert, sideBySide]);

  const ready = focused && !dialog && !recurring.isError && !recurring.isSaving;
  const requestsReady = focused && !dialog && recurring.hasScope && !recurring.isSaving && calendarPhase !== 'saving';
  const requestSchedules = verified && data && !recurring.isError && !recurring.isRefreshing && !recurring.isSaving && isCurrentSession()
    ? data.tracked.filter(({ plan, accountId, accountName }) =>
      plan && !isCardStatementPlan(plan) && plan.user_id === verified.userId && plan.household_id === verified.householdId &&
      (!accountId || (accountName && visibleAccounts.has(accountId))))
    : undefined;
  const scheduleReviews = requestSchedules && verified ? {
    scope: reviewScope,
    billRevisions: new Map(requestSchedules.flatMap(({ plan }) => plan ? [[plan.id, plan.updated_at] as const] : [])),
    renewableBillIds: new Set(requestSchedules.filter((bill) => canReviewAssistedCancellation(bill, verified)).map(({ id }) => id)),
  } : undefined;
  const billFollowUp = useAssistedBillFollowUp(requestsReady, scheduleReviews);
  const priorDialog = dialogLayers.at(-2)?.dialog;
  const offerDialog = dialog?.kind === 'accepted-offer' ? dialog : priorDialog?.kind === 'accepted-offer' ? priorDialog : undefined;
  const offerBill = offerDialog && scheduleForRequest(offerDialog.item);
  const currentOffer = useRef<{ dialogId: number; review: AcceptedOfferDialog; bill: VisibleBill } | null>(null);
  currentOffer.current = activeDialog && focused && offerDialog && offerBill?.plan && offerBill.plan.updated_at === offerDialog.planRevision &&
    offerBill.plan.currency === offerDialog.item.currency ? { dialogId: activeDialog.id, review: offerDialog, bill: offerBill } : null;
  const defaultCurrency = data?.defaultCurrency;
  const today = data?.today;
  const resetSave = recurring.resetSave;
  useEffect(() => {
    if (overviewShortcut === undefined) {
      consumedOverview.current = null;
      return;
    }
    const viewShortcut = overviewShortcut === 'cancel' || overviewShortcut === 'compare-prices' || overviewShortcut === 'subscriptions';
    const intent = billOverviewIntent(overviewShortcut, overviewShortcut === 'requests' ? requestsReady
      : viewShortcut ? focused && !dialog && !changing.current && !recurring.isSaving && calendarPhase !== 'saving' : ready);
    const alertVisit = intent === 'calendar' && billAlert !== undefined;
    const visit = alertVisit ? `alert:${billAlert}`
      : intent === 'calendar' && typeof billDay === 'string' ? `calendar:${billDay}` : intent;
    if (!intent || visit === consumedOverview.current || (!viewShortcut && intent !== 'requests' && (!today || !defaultCurrency))) return;
    if (intent === 'subscriptions' && (fromStatement || !data || recurring.isError || !isCurrentSession())) return;
    const addFromShortcut = intent === 'add' || intent === 'add-subscription';
    if (addFromShortcut && (!recurring.hasScope || changing.current || calendarPhase === 'saving')) return;
    if (intent === 'past-due' && !completeHistory) return;
    if ((intent === 'upcoming' || intent === 'estimate-review' || intent === 'past-due' || intent === 'forecast-bill' ||
      (intent === 'calendar' && (alertVisit || billDay !== undefined || forecastDay !== undefined))) &&
      (!data || recurring.isRefreshing || recurring.historyStatus === 'checking')) return;
    consumedOverview.current = visit;
    cancelEntryFocus.current?.();
    const cleared = { fromOverview: undefined, billDay: undefined, forecastDay: undefined, forecastBillId: undefined,
      billPlanId: undefined, billNominalDate: undefined, billAlert: undefined,
      ...(subscriptionsSection ? { section: undefined } : {}) };
    if (!alertVisit) router.setParams(cleared);
    if (intent === 'requests') {
      if (calendarPhase === 'checking') cancelCalendar();
      resetSave();
      setFeedback(null);
      setOpened(openBillDialog(null, reviewScope, { id: ++dialogId.current, dialog: { kind: 'assisted-history' } }, 'new'));
    } else if (intent === 'cancel' || intent === 'compare-prices' || intent === 'subscriptions') {
      if (calendarPhase === 'checking') cancelCalendar();
      setReturnSubscription(null);
      setCalendarPayment(null);
      if (intent === 'compare-prices') {
        setRequestedSubscription(undefined);
        setGroup('tracked');
        setManageSearch(null);
        setMode('manage');
      } else {
        setRequestedSubscription((previous) => ({
          scope: reviewScope, sessionScope, entry: intent,
          visit: previous?.scope === reviewScope && 'visit' in previous ? previous.visit + 1 : 1,
        }));
        setMode('subscriptions');
      }
      setFeedback(null);
      scroll.current?.scrollTo({ y: 0, animated: false });
    } else if ((intent === 'calendar' || intent === 'past-due' || intent === 'forecast-bill') && today) {
      const alertTarget = alertVisit ? takeBillAlert(billAlert, recurring.verifiedScope) : null;
      const exact = alertVisit ? alertTarget ?? undefined
        : billPlanId !== undefined || billNominalDate !== undefined ? { planId: billPlanId, nominalDate: billNominalDate } : undefined;
      const requestedDay = alertVisit ? alertTarget?.date : forecastDay ?? billDay;
      const eligible = intent === 'past-due' ? exact ? data?.overdue : []
        : alertTarget ? upcomingBillReminderEvents(data?.events ?? [], today, alertTarget.date)
          .filter(({ bill }) => completeHistory || !bill.accountId || Boolean(bill.plan.card_account_id))
          : exact && !completeHistory ? []
            : forecastDay === undefined ? data?.upcoming : data?.events.filter(({ date, status }) => date >= today && status === 'expected');
      // The forecast's proposed payment is still reviewable only while this
      // exact occurrence is visible, unpaid, and due on the reviewed day.
      const forecastEvent = intent === 'forecast-bill' && completeHistory && typeof forecastDay === 'string' &&
        typeof forecastBillId === 'string' && typeof billNominalDate === 'string'
        ? data?.events.find(({ bill, date, nominalDate, status }) => bill.id === forecastBillId &&
          date === forecastDay && nominalDate === billNominalDate && date >= today && status === 'expected')
        : undefined;
      const { selected, missing } = intent === 'forecast-bill'
        ? { selected: forecastEvent?.date ?? null, missing: !forecastEvent }
        : overviewCalendarDay(requestedDay, eligible ?? [], exact);
      setMonthChoice(selected ? selected.slice(0, 7) + '-01' : null);
      setSelectedDay(selected);
      if (alertVisit) {
        setFeedback(selected ? null : 'Could not open this bill reminder. Check the current schedule or refresh Alerts.');
      } else {
        setFeedback(missing && (completeHistory || intent === 'forecast-bill')
          ? exact || intent === 'forecast-bill' ? 'Could not verify that bill and due date. Review the current calendar.'
            : 'This date is no longer in your upcoming bills. Review the current calendar.' : null);
      }
      setReturnSubscription(null);
      const target = alertTarget && selected ? { billId: alertTarget.planId, nominalDate: alertTarget.nominalDate, date: selected }
        : forecastEvent ? { billId: forecastEvent.bill.id, nominalDate: forecastEvent.nominalDate }
          : intent === 'past-due' && selected && typeof billPlanId === 'string' && typeof billNominalDate === 'string'
            ? { billId: billPlanId, nominalDate: billNominalDate } : null;
      if (intent === 'forecast-bill' || target || alertVisit) {
        // A second review can arrive while Bills is still showing the first.
        const origin = alertVisit ? 'alerts' : 'cashflow';
        const previous = paymentLink?.origin === origin ? paymentLink
          : { previousMode: mode, previousMonth: monthChoice, previousDay: selectedDay };
        setCalendarPayment({ review: ++calendarReview.current, scope: reviewScope,
          target, origin, alertRequest: alertVisit && typeof billAlert === 'string' ? billAlert : undefined,
          previousMode: previous.previousMode, previousMonth: previous.previousMonth, previousDay: previous.previousDay });
      } else setCalendarPayment(null);
      setMode('calendar');
      setAgendaEntry(selected && !alertVisit ? { scope: reviewScope, day: selected } : null);
      if (alertVisit) router.setParams(cleared);
      else if (!selected) scroll.current?.scrollTo({ y: 0, animated: false });
    } else if (intent === 'upcoming' || intent === 'estimate-review') {
      // A prior visit can leave the seven-day list or a different calendar month open.
      setMode('upcoming');
      setDays(30);
      setMonthChoice(null);
      setSelectedDay(null);
      setFeedback(intent === 'estimate-review' && completeHistory && !data?.overdueEstimates?.length
        ? 'No overdue estimates to review.' : null);
      setReturnSubscription(null);
      scroll.current?.scrollTo({ y: 0, animated: false });
      requestAnimationFrame(() => {
        const estimateHeading = intent === 'estimate-review' ? overdueEstimatesHeading.current : null;
        const title = estimateHeading ?? (intent === 'estimate-review' ? savedNotice.current : null) ?? upcomingHeading.current;
        if (!title) return;
        if (Platform.OS === 'web') {
          const node = title as unknown as HTMLElement;
          if (node.isConnected && !node.closest('[inert], [aria-hidden="true"]')) {
            node.focus({ preventScroll: true });
            node.scrollIntoView({ block: 'center', inline: 'nearest' });
          }
        }
        else if (estimateHeading && scrollContent.current) title.measureLayout(scrollContent.current, (_x, y) => {
          scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
          AccessibilityInfo.sendAccessibilityEvent(title, 'focus');
        });
        else AccessibilityInfo.sendAccessibilityEvent(title, 'focus');
      });
    } else if (addFromShortcut && today && defaultCurrency) {
      const subscription = intent === 'add-subscription';
      setMode(subscription ? 'subscriptions' : 'upcoming');
      openManualBill(today, defaultCurrency, subscription ? 'subscription' : 'bill');
    }
  }, [billAlert, billDay, billNominalDate, billPlanId, calendarPhase, completeHistory, data, defaultCurrency, dialog, focused, forecastBillId, forecastDay, fromStatement, isCurrentSession, mode, monthChoice, overviewShortcut, paymentLink, ready,
    recurring.hasScope, recurring.historyStatus, recurring.isError, recurring.isRefreshing, recurring.isSaving, recurring.verifiedScope, pendingManual, requestsReady, resetSave, reviewScope, router, selectedDay, sessionScope, subscriptionsSection, today]);
  useEffect(() => {
    if (!fromStatement || !ready || !data || recurring.isRefreshing || recurring.historyStatus === 'checking') return;
    const statement = data.events.find(({ bill }) => bill.id === fromStatement && isCardStatementPlan(bill.plan));
    router.setParams({ fromStatement: undefined, ...(subscriptionsSection ? { section: undefined } : {}),
      ...(fromOverview === 'subscriptions' ? { fromOverview: undefined } : {}) });
    setReturnSubscription(null);
    setCalendarPayment(null);
    setMode('calendar');
    if (statement) {
      setMonthChoice(statement.date.slice(0, 7) + '-01');
      setSelectedDay(statement.date);
      setFeedback(null);
    } else {
      setMonthChoice(null);
      setSelectedDay(null);
      setFeedback(completeHistory ? 'This statement is unavailable on the calendar.' : null);
    }
  }, [completeHistory, data, fromOverview, fromStatement, ready, recurring.historyStatus, recurring.isRefreshing, router, subscriptionsSection]);

  function openDialog(input: Dialog, navigation: BillDialogNavigation = 'new') {
    if (!recurring.hasScope || (recurring.isError && input.kind !== 'assisted-history') || changing.current || calendarPhase === 'saving') return;
    if (calendarPhase === 'checking') cancelCalendar();
    recurring.resetSave();
    const entry = { id: ++dialogId.current, dialog: input };
    setOpened((previous) => openBillDialog(previous, reviewScope, entry, navigation));
    setFeedback(null);
  }

  function openManualEditor(input: BillPlanInput, title: string, finalCharge?: FinalBillReview) {
    if (changing.current || recurring.isSaving || recurring.isError || !recurring.hasScope || !isCurrentSession()) return;
    setManualSaveError('');
    openDialog({ kind: 'schedule', title, input, manual: true, finalCharge }, finalCharge ? 'push' : 'new');
    if (!pendingManual) {
      const read = ++billStorageRead.current;
      void withRequestDeadline((signal) => billCreationStore.latest(reviewScope, signal), 'Could not read the last bill save.', billStorageWaitMs)
        .then((attempt) => {
          if (attempt && read === billStorageRead.current && billReader.current === reviewScope) {
            setManualAttempt({ scope: reviewScope, ...attempt, check: { status: 'unconfirmed' } });
          }
        }).catch(() => {});
    }
  }

  function openManualBill(today: string, currency: string, classification: 'bill' | 'subscription') {
    const input: BillPlanInput = pendingManual?.input ?? {
      name: '', account_id: null, amount_cents: 0, currency, cadence: 'monthly', anchor_date: today,
      state: 'tracked', classification, source_payment_id: null, evidence_ids: [],
    };
    const previousCharge = pendingManual?.finalCharge;
    openManualEditor(input, previousCharge ? 'Review final charge' : input.classification === 'subscription' ? 'Add subscription' : 'Add bill',
      previousCharge);
  }

  function openConcierge(bill: VisibleBill, requestKind: AssistedBillTarget['kind']) {
    if (!bill.plan) return;
    openDialog({ kind: 'assisted-intake', bill, target: { kind: requestKind, billId: bill.plan.id, revision: bill.plan.updated_at } }, 'push');
  }

  function scheduleForRequest(item: AssistedBillCase) {
    const bill = requestSchedules?.find(({ plan }) => plan?.id === item.bill_id);
    if (!bill?.plan || !item.schedule_review_revision || bill.plan.updated_at !== item.schedule_review_revision) return;
    if (item.kind === 'cancel' && item.status === 'closed' && item.resolution?.action === 'confirmed_cancelled' &&
        scheduleReviews?.renewableBillIds.has(bill.id)) return bill;
    if (isAcceptedOffer(item) && !bill.plan.cancellation_effective_date) return bill;
  }

  function continueAcceptedOffer(id: number, action: 'edit' | 'compare') {
    const current = currentOffer.current;
    if (!current || current.dialogId !== id || !current.bill.plan || !isCurrentSession() || changing.current) return;
    const { bill, review: { item, planRevision } } = current;
    if (action === 'edit') {
      editBill(bill, 'push');
    } else if (data && canPreviewAcceptedOffer(item.result) && canOpenBillSavings(bill)) {
      openDialog({ kind: 'compare-prices', scope: reviewScope, billId: bill.id, revision: planRevision, openedOn: data.today,
        acceptedOffer: item }, 'push');
    }
  }

  function ownedTrackedBill(billId: string) {
    const scope = recurring.verifiedScope;
    return scope ? data?.tracked.find((entry) => entry.id === billId && entry.plan?.user_id === scope.userId
      && entry.plan.household_id === scope.householdId) : undefined;
  }

  function privateRatePlan(billId: string) {
    const bill = ownedTrackedBill(billId);
    const plan = bill?.plan;
    if (!plan || plan.classification !== 'subscription' || plan.state !== 'tracked' || plan.cadence === 'once' ||
        plan.card_account_id || plan.cancellation_effective_date) return undefined;
    const account = data?.accounts.find(({ id }) => id === plan.account_id);
    if (account?.owner_user_id === plan.user_id && account.household_id === plan.household_id && account.visibility === 'private' &&
        !account.is_hidden && !account.deleted_at && !account.merged_into_account_id && account.type !== 'real_estate' &&
        account.currency.trim().toUpperCase() === plan.currency) return plan;
  }

  function openSubscriptionRate(billId: string, navigation: BillDialogNavigation = 'new') {
    if (!focused || !recurring.verifiedScope || !isCurrentSession()) return;
    if (ratesByBill.has(billId) || privateRatePlan(billId)) openDialog({ kind: 'subscription-rate-review', billId, sessionScope }, navigation);
  }

  function currentCancellation(bill: VisibleBill) {
    const current = ownedTrackedBill(bill.id);
    return current && canRecordBillCancellation(current) ? current : undefined;
  }

  function currentSubscriptionEstimate(bill: VisibleBill, candidates: VisibleBill[] | undefined) {
    const current = candidates?.find(({ id }) => id === bill.id);
    return current && sameBillEstimate(bill, current) ? current : undefined;
  }

  function currentFinalCharge({ billId, cancellationDate, revision }: FinalCharge) {
    const current = ownedTrackedBill(billId);
    const plan = current?.plan;
    if (!current || !plan || plan.state !== 'tracked' || plan.classification !== 'subscription' || isCardStatementPlan(plan) ||
        plan.cancellation_effective_date !== cancellationDate || (revision !== undefined && plan.updated_at !== revision) ||
        (current.accountId && (!historyChecked || !visibleAccounts.has(current.accountId)))) return;
    return plan;
  }

  async function reviewFinalCharge(parentId: number, key: string, reviewed: FinalBillReview, subscription: BillPlanRow, existingOnly: boolean) {
    const session = cancellationSession.current;
    if (!session || session.signal.aborted || currentFinalChargeKey.current !== key || !isCurrentSession() ||
        billReader.current !== reviewScope || changing.current || recurring.isSaving || finalChargeRequest.current?.session === session) return;
    const request = { key, session, status: 'checking' } as const;
    finalChargeRequest.current = request;
    setFinalChargeLookup(request);
    const stillCurrent = () => finalChargeRequest.current === request && cancellationSession.current === session &&
      !session.signal.aborted && currentFinalChargeKey.current === key && billReader.current === reviewScope && isCurrentSession();
    try {
      const saved = await recurring.checkFinalCharge(reviewed, session.signal);
      if (!stillCurrent()) return;
      if (saved) {
        void recurring.refetchTracking?.({ cancelRefetch: false });
        openDialog({ ...scheduleDialog(saved), savedFinalCharge: true }, 'push');
      } else if (existingOnly) {
        updateCancellationDialog(parentId, (current) => ({ ...current, finalChargeDuplicate: false }));
        setFinalChargeLookup({ ...request, status: 'missing' });
      } else {
        openManualEditor({
          name: subscription.name, account_id: null, amount_cents: 0, currency: subscription.currency, cadence: 'once', anchor_date: '',
          state: 'tracked', classification: 'bill', source_payment_id: null, evidence_ids: [],
        }, 'Review final charge', reviewed);
      }
    } catch (error) {
      if (stillCurrent()) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
        setFinalChargeLookup({ ...request, status: code === '40001' || code === '42501' ? 'unavailable' : 'failed' });
      }
    } finally {
      if (finalChargeRequest.current === request) {
        finalChargeRequest.current = null;
        setFinalChargeLookup((previous) => previous === request ? null : previous);
      }
    }
  }

  async function recordCancellation(bill: VisibleBill, date: string, parentId: number) {
    const session = cancellationSession.current;
    if (!session || !bill.plan || changing.current || dialog?.kind !== 'cancel-subscription' || dialog.bill !== bill || dialog.recovery || dialog.recordedDate ||
        !canShowDialog || activeDialog?.id !== parentId || staleCancellation || unverifiedRequestSchedule || recurring.isSaving || !isCurrentSession() ||
        billReader.current !== reviewScope || !isValidIsoDate(date) || date < '1900-01-01') return;
    changing.current = true;
    setFeedback(null);
    updateCancellationDialog(parentId, (current) => ({ ...current, recovery: { status: 'unconfirmed', date } }));
    try {
      await recurring.change({ change: 'subscription', id: bill.plan.id, revision: bill.plan.updated_at, patch: {
        cancellation_effective_date: date, cancellation_payee_key: bill.payeeKey?.slice(0, 2048) || null,
      } });
      if (cancellationSession.current !== session || billReader.current !== reviewScope || !isCurrentSession()) return;
      updateCancellationDialog(parentId, (current) => ({ ...current, recovery: undefined, recordedDate: date }));
      setFeedback('Cancellation recorded in Mintea.');
    } catch {
      // The write may have committed. The dialog offers a read of the current schedule.
    } finally {
      changing.current = false;
    }
  }

  function updateCancellationDialog(parentId: number, apply: (current: CancellationDialog) => CancellationDialog) {
    setOpened((previous) => {
      const active = previous?.layers.at(-1);
      if (previous?.scope !== reviewScope || active?.id !== parentId || active.dialog.kind !== 'cancel-subscription') return previous;
      return openBillDialog(previous, reviewScope, { id: parentId, dialog: apply(active.dialog) }, 'replace');
    });
  }

  async function checkCancellation(target: CancellationDialog, parentId: number) {
    const session = cancellationSession.current;
    const { bill, recovery } = target;
    if (!session || !recovery || !bill.plan || changing.current || recurring.isSaving || !isCurrentSession() ||
        activeDialog?.id !== parentId || billReader.current !== reviewScope ||
        (recovery.status === 'checking' && recovery.session === session)) return;
    const { date } = recovery;
    changing.current = true;
    updateCancellationDialog(parentId, (current) => ({ ...current, recovery: { status: 'checking', date, session } }));
    const stillCurrent = () => cancellationSession.current === session && billReader.current === reviewScope && isCurrentSession();
    try {
      const plan = await recurring.checkCancellationStatus({ billId: bill.id, accountId: bill.plan.account_id }, session.signal);
      if (!stillCurrent()) return;
      recurring.resetSave();
      void recurring.refetchTracking?.({ cancelRefetch: false });
      if (plan?.cancellation_effective_date) {
        const recordedDate = plan.cancellation_effective_date;
        updateCancellationDialog(parentId, (current) => ({ ...current, recordedDate, checkedAgainst: date, recovery: undefined }));
      } else {
        const verified: CancellationRecovery = plan && (!target.fromRequest || bill.plan.updated_at === plan.updated_at)
          ? { status: 'missing', revision: plan.updated_at, date } : { status: 'unavailable', date };
        updateCancellationDialog(parentId, (current) => ({ ...current, recovery: verified }));
      }
    } catch {
      if (stillCurrent()) updateCancellationDialog(parentId, (current) => ({ ...current, recovery: { status: 'check-failed', date } }));
    } finally {
      changing.current = false;
    }
  }

  function reviewCancellationAgain(parentId: number) {
    if (!canShowDialog || activeDialog?.id !== parentId || dialog?.kind !== 'cancel-subscription' ||
        !isCurrentSession() || !cancellationSession.current || changing.current || recurring.isSaving ||
        dialog.recovery?.status !== 'missing' || !latestCancellation ||
        latestCancellation.plan?.updated_at !== dialog.recovery.revision ||
        (dialog.fromRequest && latestCancellation.plan?.updated_at !== dialog.bill.plan?.updated_at)) return;
    const { date } = dialog.recovery;
    updateCancellationDialog(parentId, (current) => ({ ...current, bill: latestCancellation, recovery: undefined,
      confirmedDate: date, review: (current.review ?? 0) + 1 }));
  }

  function openCancellationOptions(bill: VisibleBill, focus?: BillCancellationFocus) {
    if (recurring.isSaving || !focused || !isCurrentSession()) return;
    const recordedDate = bill.plan?.cancellation_effective_date;
    const current = recordedDate ? ownedTrackedBill(bill.id) : currentCancellation(bill);
    if (!current || current.plan?.updated_at !== bill.plan?.updated_at || current.payeeKey !== bill.payeeKey ||
      (current.accountId && (!historyChecked || !visibleAccounts.has(current.accountId))) ||
      (recordedDate && !currentFinalCharge({ billId: bill.id, cancellationDate: recordedDate }))) {
      setFeedback('Could not verify this subscription. Refresh Bills to see the current schedule.');
      return;
    }
    openDialog({ kind: 'cancel-subscription', bill: current, focus, ...(recordedDate ? { recordedDate } : {}) });
  }

  function openEstimateCancellation(bill: VisibleBill, focus: BillCancellationFocus) {
    if (recurring.isSaving || billReader.current !== reviewScope || !isCurrentSession()) return;
    const current = currentSubscriptionEstimate(bill, estimateGuideCandidates.current);
    if (current) openDialog({ kind: 'cancel-estimate', bill: current, focus });
  }

  function openEstimatePayment(bill: VisibleBill, paymentId: string) {
    if (recurring.isSaving || billReader.current !== reviewScope || !isCurrentSession()) return;
    const current = currentSubscriptionEstimate(bill, estimateGuideCandidates.current);
    if (!current?.payments.some(({ id }) => id === paymentId)) return;
    setEstimateExpansion({ id: current.id, scope: reviewScope, sessionScope });
    subscriptionPaymentReturn.current = { kind: 'estimate', scope: reviewScope, sessionScope, billId: current.id, paymentId, phase: 'opening',
      action: { current: null }, row: { current: null } };
    router.push({ pathname: '/transaction/[id]', params: { id: paymentId } });
  }

  function openPostedPayment(target: PostedPaymentTarget) {
    if (!focused || !navigation.isFocused() || mode !== 'subscriptions' || dialog || recurring.isSaving || !isCurrentSession()) return;
    const month = recurring.subscriptionHistory?.months.find(({ month }) => month === target.month);
    if (!month?.currencies.some(({ subscriptions }) => subscriptions.some(({ id, payments }) =>
      id === target.billId && payments.some(({ id }) => id === target.paymentId)))) return;
    cancelEntryFocus.current?.();
    subscriptionPaymentReturn.current = { kind: 'posted', ...target, scope: reviewScope, sessionScope, view: subscriptionReviewKey,
      phase: 'opening', action: { current: null }, row: { current: null }, section: { current: null } };
    router.push({ pathname: '/transaction/[id]', params: { id: target.paymentId } });
  }

  function openSubscriptionCharge(target: SubscriptionChargeTarget) {
    if (!navigation.isFocused() || recurring.isSaving || billReader.current !== reviewScope || !isCurrentSession()) return false;
    const charges = currentSubscriptionCharges.current;
    if (charges?.view !== subscriptionReviewKey || charges.sessionScope !== sessionScope ||
        !charges.accounts.some(({ id }) => id === target.accountId)) return false;
    const row = charges.rows.get(target.billId);
    if (!row || row.bill.plan?.account_id !== target.accountId || !hasSubscriptionCharge(row, target)) return false;
    cancelEntryFocus.current?.();
    subscriptionPaymentReturn.current = { kind: 'charge', ...target, scope: reviewScope, sessionScope, view: subscriptionReviewKey,
      phase: 'opening', action: { current: null }, row: { current: null } };
    router.push({ pathname: '/transaction/[id]', params: { id: target.paymentId } });
    return true;
  }

  function closeDialog() {
    if (changing.current || recurring.isSaving) return;
    if (dialog?.kind === 'cancel-subscription') cancellationSession.current?.abort();
    if (dialog?.kind === 'schedule' && dialog.manual && pendingManual && (pendingManual.check.status === 'found' ||
        (pendingManual.kind === 'final-charge' && (pendingManual.check.status === 'missing' || pendingManual.check.status === 'deleted')))) {
      setManualAttempt(null);
      void billCreationStore.forget(reviewScope, pendingManual.id).catch(() => {});
    }
    recurring.resetSave();
    setOpened((previous) => closeBillDialog(previous, reviewScope, activeDialog?.id));
  }

  async function change(input: Parameters<typeof recurring.change>[0], message: string | PaymentFeedback | null, close = false) {
    if (changing.current || recurring.isSaving || recurring.isError || !recurring.hasScope) return false;
    changing.current = true;
    setFeedback(null);
    try {
      await recurring.change(input);
      if (billReader.current !== reviewScope) return false;
      if (close) setOpened((previous) => closeBillDialog(previous, reviewScope, activeDialog?.id));
      setFeedback(message);
      if (close && input.change === 'save' && input.estimate) {
        scroll.current?.scrollTo({ y: 0, animated: false });
        requestAnimationFrame(() => {
          if (!savedNotice.current) return;
          if (Platform.OS === 'web') savedNotice.current.focus();
          else AccessibilityInfo.sendAccessibilityEvent(savedNotice.current, 'focus');
        });
      }
      return true;
    } catch {
      return false;
    } finally {
      changing.current = false;
    }
  }

  async function saveManualBill(input: BillPlanInput, message: string, finalCharge?: FinalBillReview) {
    const kind = finalCharge ? 'final-charge' : 'manual';
    if (changing.current || recurring.isSaving || recurring.isError || !recurring.hasScope || !isCurrentSession() ||
        (pendingManual && (pendingManual.check.status !== 'missing' || pendingManual.kind !== kind))) return;
    const id = pendingManual?.id ?? newBillCreationId(randomUUID, getRandomValues);
    if (!id) {
      setManualSaveError('Could not start this bill save. Your draft is still here. Try again.');
      return;
    }
    billStorageRead.current++;
    changing.current = true;
    setManualSaving(true);
    setManualSaveError('');
    let deviceOnly = false;
    try {
      const reserved = await withRequestDeadline(async (signal) => {
        try {
          return await billCreationStore.reserve(reviewScope, id, kind, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          return billCreationStore.latest(reviewScope, signal);
        }
      }, 'Could not remember the bill save.', billStorageWaitMs).catch(() => null);
      if (billReader.current !== reviewScope || !isCurrentSession()) return;
      if (reserved && (reserved.id !== id || reserved.kind !== kind)) {
        setManualAttempt({ scope: reviewScope, ...reserved, check: { status: 'unconfirmed' } });
        return;
      }
      deviceOnly = !reserved;
      await recurring.change({ change: 'save', input, creationId: id, ...(finalCharge ? { finalCharge } : {}) });
      void billCreationStore.forget(reviewScope, id).catch(() => {});
      if (billReader.current === reviewScope) {
        setManualAttempt(null);
        setOpened((previous) => {
          const closed = closeBillDialog(previous, reviewScope, activeDialog?.id);
          return closed !== previous && dialog?.kind === 'schedule' && dialog.finalCharge
            ? closeBillDialog(closed, reviewScope, dialogLayers.at(-2)?.id) : closed;
        });
        setFeedback(message);
      }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      if (finalCharge && (code === '23505' || code === 'final-charge-conflict')) {
        // The rejected statement left the draft unsaved.
        void billCreationStore.forget(reviewScope, id).catch(() => {});
        if (billReader.current === reviewScope && isCurrentSession()) {
          setManualAttempt((previous) => previous?.scope === reviewScope && previous.id === id ? null : previous);
          if (code === '23505') {
            setManualSaveError('A matching bill already exists. Check Manage or update this draft.');
            return;
          }
          const parent = dialogLayers.at(-2);
          const prior = parent?.dialog.kind === 'cancel-subscription' ? { id: parent.id, dialog: parent.dialog } : null;
          const subscription = ownedTrackedBill(finalCharge.billId);
          const cancellation: CancellationDialog | null = prior?.dialog
            ?? (subscription ? { kind: 'cancel-subscription', bill: subscription, recordedDate: finalCharge.cancellationDate } : null);
          const next = cancellation ? { id: prior?.id ?? ++dialogId.current,
            dialog: { ...cancellation, finalChargeDuplicate: true } } : null;
          setOpened((previous) => {
            const closed = closeBillDialog(previous, reviewScope, activeDialog?.id);
            if (closed === previous || !next) return closed;
            return openBillDialog(closed, reviewScope, next, prior ? 'replace' : 'push');
          });
          if (!next) setFeedback('Check Manage for a matching bill, or refresh the recorded cancellation.');
        }
        return;
      }
      if (billReader.current === reviewScope) {
        setManualAttempt({ scope: reviewScope, id, kind, input, deviceOnly, check: { status: 'unconfirmed' },
          ...(finalCharge ? { finalCharge } : {}),
          ...(error instanceof Error ? { error: error.message } : {}) });
      }
    } finally {
      changing.current = false;
      setManualSaving(false);
    }
  }

  async function checkManualBill(attempt: ManualBillAttempt, opening?: BillPlanRow) {
    if (changing.current || recurring.isSaving || !recurring.hasScope || attempt.scope !== billReader.current ||
        !isCurrentSession() || currentManual.current?.attempt !== attempt || currentManual.current.dialog !== activeDialog?.id) return;
    if (opening ? attempt.kind !== 'final-charge' || attempt.check.status !== 'found' || attempt.check.plan !== opening
      : attempt.check.status !== 'unconfirmed') return;
    changing.current = true;
    const checking: ManualBillAttempt = { ...attempt, check: { status: 'checking' } };
    setManualAttempt(checking);
    const retry: BillCreationCheck = { status: 'unconfirmed', error: attempt.kind === 'final-charge' ? 'final-charge' : true };
    let check: BillCreationCheck;
    try {
      const plan = await recurring.checkManualBill(attempt.id, attempt.kind);
      check = plan === 'deleted' ? { status: 'deleted' } : plan ? { status: 'found', plan } : opening ? retry : { status: 'missing' };
    } catch {
      check = retry;
    } finally {
      changing.current = false;
    }
    const current = currentManual.current;
    if (billReader.current !== attempt.scope || !isCurrentSession() || !current || current.dialog !== activeDialog?.id ||
        (current.attempt !== attempt && current.attempt !== checking)) {
      setManualAttempt((previous) => previous === checking ? { ...checking, check: retry } : previous);
      return;
    }
    if (opening && check.status === 'found' && check.plan.id === opening.id &&
        check.plan.updated_at === opening.updated_at && check.plan.account_id === opening.account_id && current.ready &&
        (!opening.account_id || current.visibleAccounts.has(opening.account_id))) {
      reviewCreatedBill(check.plan);
      return;
    }
    if ((check.status === 'missing' || check.status === 'deleted') && attempt.kind === 'final-charge' && !attempt.finalCharge) {
      setManualAttempt((previous) => previous === checking ? null : previous);
      void billCreationStore.forget(attempt.scope, attempt.id).catch(() => {});
      setManualSaveError(check.status === 'deleted'
        ? 'The saved final charge was deleted. Open the original subscription to review its cancellation before adding another.'
        : 'No final charge was found. Open the original subscription to review its cancellation before trying again.');
      return;
    }
    setManualAttempt((previous) => previous === checking
      ? { ...checking, check, trackingUpdatedAt: current.trackingUpdatedAt } : previous);
  }

  function reviewCreatedBill(plan: BillPlanRow) {
    if (changing.current || recurring.isSaving || recurring.isError || !recurring.hasScope) return;
    void recurring.refetchTracking?.();
    openDialog(scheduleDialog(plan), 'replace');
    setManualAttempt(null);
    void billCreationStore.forget(reviewScope, plan.id).catch(() => {});
  }

  function move(event: BillEvent, fromReview = false) {
    if (paymentScope.current.attempt) return;
    setMoveDate(event.override?.moved_date ?? event.date);
    openDialog({ kind: 'move', event, fromReview });
  }

  function match(event: BillEvent, rejected: boolean, fromReview = false) {
    if (paymentScope.current.attempt) return;
    const ignored = event.override?.ignored_payment_ids ?? [];
    if (rejected && (!event.paymentId || ignored.length >= BILL_IGNORED_PAYMENT_LIMIT)) return;
    void change({
      change: 'occurrence', event, status: 'expected', fromReview,
      movedDate: event.override?.moved_date ?? null,
      ignoredPaymentIds: rejected && event.paymentId
        ? [...new Set([...ignored, event.paymentId])]
        : [],
    }, rejected ? 'Payment unmatched. The due date is open again.' : 'Posted payments checked again.');
  }

  async function setStatus(event: BillEvent, status: CalendarStatusFocus['status'], fromReview = false) {
    if (!event.bill.plan || !focused || changing.current || recurring.isSaving ||
        recurring.isError || !recurring.hasScope || paymentScope.current.attempt) return false;
    const attempt: PaymentAttempt = {
      target: { scope: reviewScope, billId: event.bill.plan.id, nominalDate: event.nominalDate },
      name: event.bill.name, date: event.date, status, fromUpcoming: mode === 'upcoming',
    };
    paymentScope.current.attempt = attempt;
    const saved = await change({
      change: 'occurrence', event, status, fromReview,
      movedDate: event.override?.moved_date ?? null,
    }, null);
    if (paymentScope.current.attempt !== attempt) return false;
    if (saved) {
      paymentScope.current.attempt = null;
      setFeedback(paymentStatusMessage(attempt));
    } else {
      setPaymentRecovery({ attempt, checking: false });
    }
    return saved;
  }

  async function checkPayment(attempt: PaymentAttempt) {
    if (!focused || !recurring.hasScope || changing.current || recurring.isSaving ||
        paymentScope.current.attempt !== attempt) return;
    changing.current = true;
    setPaymentRecovery({ attempt, checking: true });
    try {
      const current = await recurring.checkPaymentStatus(attempt.target);
      if (paymentScope.current.attempt !== attempt) return;
      paymentScope.current.attempt = null;
      setPaymentRecovery(null);
      recurring.resetSave();
      setFeedback(current === attempt.status ? paymentStatusMessage(attempt)
        : current === 'paid' ? 'The payment is marked paid.'
          : current === 'skipped' ? 'This due date is skipped.'
            : current === 'expected' ? 'This due date has no paid or skipped mark.' : 'This due date is no longer available.');
    } catch {
      if (paymentScope.current.attempt === attempt) setPaymentRecovery({ attempt, checking: false, failed: true });
    } finally {
      changing.current = false;
    }
  }

  function changeCalendarPaymentStatus(event: BillEvent, status: CalendarStatusFocus['status'], opener: unknown) {
    if (!event.bill.plan || !focused || mode !== 'calendar' || dialog || changing.current || recurring.isSaving ||
        paymentScope.current.attempt) return;
    alertArrival.current?.cancel();
    calendarStatusFocus.current?.cancel();
    const doc = Platform.OS === 'web' ? document : null;
    const action = doc ? routePressOpener(opener, doc) : null;
    const interruptEvents = ['keydown', 'pointerdown', 'visibilitychange', 'wheel'] as const;
    function cancel() {
      if (calendarStatusFocus.current === target) calendarStatusFocus.current = null;
      doc?.removeEventListener('focusin', focusMoved, true);
      for (const type of interruptEvents) doc?.removeEventListener(type, cancel, true);
    }
    function focusMoved(event: FocusEvent) {
      if (event.target !== action && event.target !== doc?.body && event.target !== doc?.documentElement) cancel();
    }
    const target = { billId: event.bill.plan.id, nominalDate: event.nominalDate, status, cancel };
    calendarStatusFocus.current = target;
    doc?.addEventListener('focusin', focusMoved, true);
    for (const type of interruptEvents) doc?.addEventListener(type, cancel, true);
    void setStatus(event, status).then((changed) => {
      if (calendarStatusFocus.current !== target) return;
      if (changed) setSavedCalendarStatus(target);
      else cancel();
    });
  }

  function showUpdatedPayment() {
    if (!paymentFeedback || !reviewablePayment || !focused || !isCurrentSession() || paymentFeedback.target.scope !== billReader.current) return;
    setCalendarPayment({ review: ++calendarReview.current, scope: reviewScope, target: paymentFeedback.target, origin: 'upcoming', previousMode: mode,
      previousMonth: monthChoice, previousDay: selectedDay });
    setReturnSubscription(null);
    setMonthChoice(`${reviewablePayment.date.slice(0, 7)}-01`);
    setSelectedDay(reviewablePayment.date);
    setFeedback(null);
    setMode('calendar');
    requestAnimationFrame(() => {
      if (!agendaHeading.current) return;
      if (Platform.OS === 'web') agendaHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(agendaHeading.current, 'focus');
    });
  }

  function restoreCalendarPayment(link: CalendarPayment) {
    setMonthChoice(link.previousMonth);
    setSelectedDay(link.previousDay);
    setCalendarPayment(null);
  }

  function returnFromPayment() {
    if (!paymentLink || calendarPhase === 'saving') return;
    if (calendarPhase === 'checking') cancelCalendar();
    restoreCalendarPayment(paymentLink);
    setMode(paymentLink.previousMode);
    if (paymentLink.origin === 'cashflow') {
      router.navigate({ pathname: '/(tabs)/plan', params: { section: 'cashflow', task: 'overdue-bill-return' } });
      return;
    }
    if (paymentLink.origin === 'alerts') {
      setFeedback(null);
      router.navigate('/(tabs)/notifications');
      return;
    }
    requestAnimationFrame(() => {
      if (paymentLink.previousMode === 'manage') {
        manageSearchInput.current?.focus();
        return;
      }
      if (!upcomingHeading.current) return;
      if (Platform.OS === 'web') upcomingHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(upcomingHeading.current, 'focus');
    });
  }

  function editBill(bill: VisibleBill, navigation: BillDialogNavigation = 'new') {
    if (isCardStatementPlan(bill.plan)) {
      router.push({ pathname: '/account/statement', params: { id: bill.plan.card_account_id, plan: bill.plan.id } });
      return;
    }
    if (!bill.plan) {
      openDialog(estimateDialog(bill, 'bill'), navigation);
      return;
    }
    openDialog(scheduleDialog(bill.plan), navigation);
  }

  const matchDates = useMemo(() => {
    if (!data?.reviewedPaymentMatches) return;
    const accounts = new Map(data.accounts.map((account) => [account.id, account]));
    const dates = new Map<string, BillEvent[]>();
    const add = (event: BillEvent) => {
      const { bill } = event;
      if (!canReviewBillPaymentMatch(event, accounts.get(bill.accountId))) return;
      const group = dates.get(bill.id) ?? [];
      group.push(event);
      dates.set(bill.id, group);
    };
    const lastDue = addBillDays(data.today, 7);
    for (const event of data.events) {
      if (event.reviewedPaymentMatch || (completeHistory && (event.override?.moved_date ?? event.nominalDate) <= lastDue)) add(event);
    }

    // Saved matches can outlive the rolling calendar. Offer the verified
    // receipt for removal without adding an occurrence to the calendar or totals.
    if (data.reviewedPaymentMatches.length) {
      const calendarDates = new Set(data.events.map(({ bill, nominalDate }) => `${bill.plan?.id}/${nominalDate}`));
      const bills = new Map(data.tracked.map((bill) => [bill.plan?.id, bill]));
      const marks = new Map(data.occurrenceMarks.map((mark) => [`${mark.bill_id}/${mark.nominal_date}`, mark]));
      for (const match of data.reviewedPaymentMatches) {
        const { bill_id, nominal_date: nominalDate } = match;
        const key = `${bill_id}/${nominalDate}`;
        if (calendarDates.has(key)) continue;
        const bill = bills.get(bill_id);
        const plan = bill?.plan;
        const override = marks.get(key);
        if (!bill || !plan || plan.updated_at !== match.plan_revision || (override?.updated_at ?? null) !== match.occurrence_revision) continue;
        add({ bill, nominalDate, override, date: match.payment_date, status: 'posted',
          amountCents: match.amount_cents, paymentId: match.payment_id, reviewedPaymentMatch: match });
      }
    }
    for (const group of dates.values()) {
      group.sort((a, b) => (b.override?.moved_date ?? b.nominalDate).localeCompare(a.override?.moved_date ?? a.nominalDate));
    }
    return dates;
  }, [completeHistory, data]);

  function currentMatchDate(event: BillEvent) {
    return matchDates?.get(event.bill.id)?.find((item) => item.nominalDate === event.nominalDate);
  }

  const actions: BillActions = {
    isSaving: recurring.isSaving,
    paymentStatusPending: Boolean(paymentScope.current.attempt),
    paymentReview: matchDates && recurring.verifiedScope ? {
      dates: matchDates,
      open: (event) => {
        if (!focused || dialog || changing.current || recurring.isSaving || paymentScope.current.attempt || !isCurrentSession()) return;
        const current = currentMatchDate(event);
        if (!current || current.bill.plan?.updated_at !== event.bill.plan?.updated_at ||
            current.override?.updated_at !== event.override?.updated_at || current.paymentId !== event.paymentId) {
          setFeedback('This payment changed. Check the latest due date.');
          return;
        }
        openDialog({ kind: 'payment-match', event: current });
      },
    } : undefined,
    onComparePrices: (bill) => {
      if (data && bill.plan && canOpenBillSavings(bill)) {
        openDialog({ kind: 'compare-prices', scope: reviewScope, billId: bill.id, revision: bill.plan.updated_at, openedOn: data.today });
      }
    },
    onEdit: editBill,
    onRecordCancellation: openCancellationOptions,
    onHide: (bill) => void change(
      bill.plan ? { change: 'state', plan: bill.plan, state: 'hidden' }
        : { change: 'save', input: billInputFromEstimate(bill, 'dismissed'), estimate: bill },
      'Bill hidden. Restore it from Manage.',
    ),
    onRestore: ({ plan }) => {
      if (!plan) return;
      void change(plan.state === 'dismissed'
        ? { change: 'delete', plan }
        : { change: 'state', plan, state: 'tracked' }, 'Bill restored.');
    },
    onRemove: ({ plan }) => {
      if (plan) openDialog({ kind: 'remove', plan });
    },
    onUseAmount: (bill, amount) => {
      if (!bill.plan || bill.plan.classification === 'subscription') return;
      void change({ change: 'amount', plan: bill.plan, amountCents: amount }, 'Future due dates use the latest amount.');
    },
    priceReviewFor: (bill) => {
      const row = subscriptionRows.get(bill.id);
      return row && !row.priceReviewed && row.bill.plan?.updated_at === bill.plan?.updated_at ? row.priceChange : undefined;
    },
    onShowSubscription: (bill) => {
      setRequestedSubscription({ id: bill.id, scope: reviewScope });
      setMode('subscriptions');
    },
    onMove: move,
    onMatch: match,
    onStatus: setStatus,
    onOpenTransaction: (id) => router.push(`/transaction/${id}` as Href),
  };

  function inspectAmbiguousRenewal(event: BillEvent) {
    if (!ready || changing.current || paymentScope.current.attempt || billReader.current !== reviewScope || !isCurrentSession()) return;
    const current = currentAmbiguousRenewals.current.find(({ bill, date, nominalDate, override }) =>
      bill.id === event.bill.id && bill.plan?.updated_at === event.bill.plan?.updated_at && date === event.date &&
      nominalDate === event.nominalDate && override?.updated_at === event.override?.updated_at);
    if (current) showRenewalDate(current.bill, current.date, current.nominalDate, 'posted-spending');
  }

  function showRenewalDate(bill: VisibleBill, date: string, nominalDate?: string, source?: 'posted-spending') {
    if (!data?.events.some((event) => event.bill.id === bill.id && event.date === date && event.status === 'expected' &&
        (!nominalDate || event.nominalDate === nominalDate))) return;
    setReturnSubscription(source === 'posted-spending' && nominalDate
      ? { id: bill.id, scope: reviewScope, ambiguousRenewal: { billId: bill.id, date, nominalDate } }
      : { id: bill.id, scope: reviewScope, charge: nominalDate ? { date, nominalDate } : undefined });
    setCalendarPayment(null);
    setMonthChoice(date.slice(0, 7) + '-01');
    setSelectedDay(date);
    setMode('calendar');
    requestAnimationFrame(() => {
      if (!agendaHeading.current) return;
      if (Platform.OS === 'web') agendaHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(agendaHeading.current, 'focus');
    });
  }

  function updateSubscription(bill: VisibleBill, patch: SubscriptionReviewPatch, message: string) {
    if (!bill.plan) return;
    return change({
      change: 'subscription', id: bill.plan.id, revision: bill.plan.updated_at, patch,
      evidence: patch.amount_cents === undefined ? undefined : subscriptionAmountEvidence(bill, patch.amount_cents),
    }, message);
  }

  async function saveCalendar() {
    if (calendarExport.current || !focused || changing.current || recurring.isSaving) return;
    const controller = new AbortController();
    calendarExport.current = controller;
    setCalendarPhase('checking');
    setCalendarError(null);
    setCalendarStatus(null);
    let saving = false;
    try {
      const calendar = await recurring.prepareCalendar(controller.signal);
      if (calendarExport.current !== controller) return;
      const omitted = calendar.excluded
        ? ` ${calendar.excluded} ${calendar.excluded === 1 ? 'schedule was' : 'schedules were'} excluded because the linked account is hidden or unavailable.`
        : '';
      if (!calendar.events.length) {
        setCalendarStatus('There are no eligible unpaid reminders in the next 12 months.' + omitted);
        return;
      }
      const contents = billCalendarFile(calendar.events, new Date());
      saving = true;
      setCalendarPhase('saving');
      const handedOff = await saveTextFile(`mintea-bill-reminders-${calendar.today}.ics`, contents, 'text/calendar',
        () => calendarExport.current === controller && !controller.signal.aborted && isCurrentSession());
      if (handedOff && calendarExport.current === controller) {
        setCalendarStatus('Calendar file prepared. Import it into your calendar to add the reminders.' + omitted);
      }
    } catch (error) {
      if (calendarExport.current === controller) {
        setCalendarError(saving ? 'Could not save the calendar file. Try again.'
          : error instanceof Error ? error.message : 'Could not verify the calendar reminders. Try again.');
      }
    } finally {
      if (calendarExport.current === controller) {
        calendarExport.current = null;
        setCalendarPhase(null);
      }
    }
  }

  function cancelCalendar() {
    calendarExport.current?.abort();
    calendarExport.current = null;
    setCalendarPhase(null);
    setCalendarStatus('Calendar preparation canceled.');
  }

  function addBill() {
    if (data) openManualBill(mode === 'calendar' && activeDay ? activeDay : data.today,
      data.defaultCurrency, mode === 'subscriptions' ? 'subscription' : 'bill');
  }

  function billGuideAction(kind: 'cancel' | 'negotiate') {
    const cancellation = kind === 'cancel';
    const trigger = cancellation ? cancellationGuideTrigger : negotiationGuideTrigger;
    const href = { pathname: '/help', params: { topic: cancellation ? 'subscriptions' : 'negotiate-bills' } } as const;
    return <Button ref={trigger} label={cancellation ? 'Open cancellation guide' : 'Open negotiation guide'} variant="secondary"
      className="self-start" disabled={Boolean(dialog) || recurring.isSaving || manualSaving || calendarPhase === 'saving'}
      onPress={(event) => {
        if (!focused || dialog || changing.current || recurring.isSaving || calendarPhase === 'saving') return;
        if (Platform.OS !== 'web') nativeGuideReturn.current = { scope: reviewScope, kind, departed: false };
        openRouteModal(href, event.currentTarget, () => trigger.current ?? billsHeading.current);
      }} />;
  }

  async function saveMove(event: BillEvent, date: string, fromReview: boolean | undefined, restoring = false) {
    const finalChargeCutoff = event.bill.plan?.final_charge_on_or_after;
    if (finalChargeCutoff && date < finalChargeCutoff) return;
    const nextMonth = `${date.slice(0, 7)}-01`;
    const isInCalendar = Boolean(today && date >= addBillMonths(today, -12) && date <= addBillMonths(today, 12));
    const movedDate = date === event.nominalDate ? null : date;
    const message = `${restoring ? 'Original due date restored to' : 'Due date moved to'} ${formatFullDate(date)}.${isInCalendar ? '' : ' This date is outside Calendar’s current range. Review moved due dates under Manage.'}`;
    const billId = event.bill.plan?.id;
    const notice = isInCalendar && billId && (mode === 'calendar' || (mode === 'upcoming' && movedDate))
      ? { message, movedDate, target: { scope: reviewScope, billId, nominalDate: event.nominalDate } } : message;
    const changed = await change({ change: 'occurrence', event, status: event.override?.status ?? 'expected', fromReview, movedDate }, notice, true);
    if (changed && mode === 'calendar' && isInCalendar) {
      setMonthChoice(nextMonth);
      setSelectedDay(date);
    }
  }

  const addLabel = mode === 'subscriptions' ? 'Add subscription' : 'Add bill';
  const cancellationCutoff = dialog?.kind === 'move' ? dialog.event.bill.plan?.cancellation_effective_date : null;
  const finalChargeMoveCutoff = dialog?.kind === 'move' ? dialog.event.bill.plan?.final_charge_on_or_after : null;
  const earliestMove = finalChargeMoveCutoff ?? '1900-01-01';
  const validMove = isValidIsoDate(moveDate) && moveDate >= earliestMove && fallsBeforeCancellation(moveDate, cancellationCutoff);
  const moveError = moveDate && (!isValidIsoDate(moveDate) || moveDate < '1900-01-01') ? 'Enter a valid due date as YYYY-MM-DD.'
    : finalChargeMoveCutoff && moveDate && moveDate < finalChargeMoveCutoff
      ? `Choose a date on or after ${formatFullDate(finalChargeMoveCutoff)}, when the subscription ended.`
    : cancellationCutoff && !fallsBeforeCancellation(moveDate, cancellationCutoff)
      ? `Choose a date before ${formatFullDate(cancellationCutoff)}, when the subscription ends.` : undefined;
  const latestSchedule = dialog?.kind === 'schedule' && dialog.id ? data?.bills.find(({ id }) => id === dialog.id)?.plan : null;
  const source = dialog?.kind === 'schedule' ? dialog.estimate : undefined;
  const latestEstimate = source && completeHistory && data
    ? [...data.suggestions, ...overdueEstimates].find(({ id }) => id === source.id) : undefined;
  const staleSchedule = Boolean(dialog?.kind === 'schedule' && canShowDialog && !recurring.isSaving &&
    (source ? !sameBillEstimate(source, latestEstimate)
      : dialog.id && billScheduleDraftStatus(dialog.editedAt, latestSchedule?.updated_at) !== 'current'));
  const latestCancellation = dialog?.kind === 'cancel-subscription' ? currentCancellation(dialog.bill) : undefined;
  const unverifiedRequestSchedule = dialog?.kind === 'cancel-subscription' && dialog.fromRequest &&
    !dialog.recordedDate && !dialog.recovery && !recurring.isSaving &&
    (!scheduleReviews?.renewableBillIds.has(dialog.bill.id) ||
      latestCancellation?.plan?.updated_at !== dialog.bill.plan?.updated_at || latestCancellation?.payeeKey !== dialog.bill.payeeKey);
  const staleCancellation = dialog?.kind === 'cancel-subscription' && !dialog.recordedDate && canShowDialog && !recurring.isSaving &&
    (!latestCancellation || latestCancellation.plan?.updated_at !== dialog.bill.plan?.updated_at || latestCancellation.payeeKey !== dialog.bill.payeeKey);
  const estimateCancellation = dialog?.kind === 'cancel-estimate' ? currentSubscriptionEstimate(dialog.bill, subscriptionEstimates) : undefined;
  const finalChargeSubscription = dialog?.kind === 'cancel-subscription' && dialog.recordedDate && canShowDialog && !pendingManual
    ? currentFinalCharge({ billId: dialog.bill.id, cancellationDate: dialog.recordedDate }) : undefined;
  const finalChargeReview = finalChargeSubscription && dialog?.kind === 'cancel-subscription' && dialog.recordedDate
    ? { billId: dialog.bill.id, cancellationDate: dialog.recordedDate, revision: finalChargeSubscription.updated_at } : null;
  const finalChargeKey = finalChargeReview ? JSON.stringify([reviewScope, activeDialog?.id, finalChargeReview]) : null;
  currentFinalChargeKey.current = finalChargeKey;
  const currentFinalChargeLookup = finalChargeLookup?.key === finalChargeKey && finalChargeLookup.session === cancellationSession.current
    ? finalChargeLookup.status : undefined;
  const refreshBills = () => {
    void recurring.refetch();
    billFollowUp.refresh();
  };
  const refresh = (
    <Pressable accessibilityRole="button" accessibilityLabel="Refresh bills" disabled={recurring.isRefreshing}
      onPress={refreshBills}
      className={`h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-ink-200 bg-white hover:bg-ink-100 disabled:opacity-50 dark:border-ink-800 dark:bg-ink-900 dark:hover:bg-ink-800 ${FOCUS}`}>
      <DecorativeIcon name="refresh" size={18} color={colors.accent} />
    </Pressable>
  );
  const dueSummary = mode === 'upcoming' && data && !recurring.isError && due ? (
    <BillSummary headingRef={upcomingHeading} totals={due.totals} start={data.today} end={due.end} count={due.upcoming.length}
      trackedCount={due.trackedCount} needsSetup={needsBillSetup} days={days} historyStatus={summaryHistoryStatus} onDays={setDays}
      onRetry={() => void recurring.refetch()}>
      {needsBillSetup && !showCalendar ? <Button label="Open calendar" variant="secondary" onPress={() => setMode('calendar')} /> : null}
    </BillSummary>
  ) : null;

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      {Platform.OS === 'web' ? <View testID="bills-text-scale" pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
        onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} /> : null}
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps={mode === 'subscriptions' ? 'handled' : undefined}
        onTouchStart={Platform.OS === 'web' ? undefined : () => {
          subscriptionPaymentReturn.current = null;
          calendarStatusFocus.current?.cancel();
          cancelEntryFocus.current?.();
          alertArrival.current?.cancel();
        }}
        onScrollBeginDrag={Platform.OS === 'web' ? undefined : () => {
          subscriptionPaymentReturn.current = null;
          cancelEntryFocus.current?.();
          alertArrival.current?.cancel();
        }}
        className="flex-1 bg-ink-50 dark:bg-ink-950"
        contentContainerClassName="pb-16"
        refreshControl={
          <RefreshControl refreshing={recurring.isRefreshing} onRefresh={refreshBills} tintColor={colors.accent} />
        }
      >
        <View ref={scrollContent} testID="bills-workspace" collapsable={false} className="w-full max-w-[1272px] self-center gap-3 px-4 pt-5 sm:gap-5 sm:px-7 sm:pt-9 lg:px-9"
          onLayout={({ nativeEvent }) => setContentWidth(nativeEvent.layout.width)}>
          <View className={stackHeader ? 'gap-2' : 'flex-row flex-wrap items-center justify-between gap-3'}>
            <View className={stackHeader ? 'flex-row flex-wrap items-center justify-between gap-3' : 'min-w-0 max-w-full shrink flex-row flex-wrap items-center gap-3'}>
              <Text ref={billsHeading} tabIndex={-1} accessibilityRole="header" aria-level={1} className={`min-w-0 max-w-full shrink text-3xl font-display web:font-bold tracking-[-1.25px] text-ink-900 dark:text-ink-50 sm:text-[36px] sm:leading-[44px] ${stackHeader ? 'grow' : ''}`}>
                {width < 1024 ? 'Bills' : 'Bills & subscriptions'}
              </Text>
              {stackHeader ? refresh : null}
              <ProfileShortcut placement="header" current="bills" />
            </View>
            <View className={`max-w-full flex-row flex-wrap gap-2 ${compactActions ? 'items-stretch' : 'items-center'}`}>
              {recurring.hasScope ? <Button ref={requestsTrigger} label={billFollowUp.hasFollowUp ? 'Review bill requests' : 'Bill requests'}
                compact={compactActions} className={compactActions ? billFollowUp.hasFollowUp ? 'flex-[1.35]' : 'flex-1' : undefined}
                variant="secondary" disabled={!requestsReady} onPress={() => {
                  if (requestsReady && isCurrentSession()) openDialog({ kind: 'assisted-history', initialFollowUp: billFollowUp.hasFollowUp });
                }} /> : null}
              <FamilyBillSchedules compact={compactActions} focused={focused} disabled={Boolean(dialog) || recurring.isSaving || calendarPhase === 'saving'} />
              <Pressable ref={addTrigger} accessibilityRole="button" accessibilityLabel={addLabel} onPress={addBill}
                disabled={!data || recurring.isError || recurring.isSaving || calendarPhase === 'saving'}
                className={`min-h-12 min-w-11 max-w-full shrink flex-row items-center justify-center gap-1.5 rounded-full py-2.5 ${primarySurface} disabled:opacity-50 web:motion-safe:transition-colors web:motion-safe:duration-150 ${compactActions ? 'flex-1 px-2' : stackHeader ? 'grow px-3' : 'px-3.5'} ${primaryInsetFocus}`}>
                {!stackHeader ? <DecorativeIcon name="add" size={19} color={colors.onPrimary} /> : null}
                <Text className={`min-w-0 shrink text-center text-sm font-display web:font-bold ${primaryText} web:[overflow-wrap:anywhere]`}>{addLabel}</Text>
              </Pressable>
              {!stackHeader ? refresh : null}
            </View>
          </View>

          {!data || recurring.isError ? <View className="flex-row flex-wrap gap-2">
            {billGuideAction('cancel')}{billGuideAction('negotiate')}
          </View> : null}
          {recurring.isPending ? <Loading label="Loading bills…" /> : null}
          {recurring.isError ? (
            <ErrorNotice message={recurring.offline ? 'Connect to refresh your bill schedules.' : 'Could not load your bill schedules.'} onRetry={() => void recurring.refetch()} />
          ) : null}
          {!dialog && !pendingPayment && recurring.saveError ? <ErrorNotice message={recurring.saveError.message} /> : null}
          {!dialog && pendingPayment ? (
            <View className="items-start gap-2">
              <ErrorNotice message={`${pendingPayment.failed ? 'Still waiting for a verified payment status for' : 'Could not confirm the payment update for'} ${pendingPayment.attempt.name} due ${formatFullDate(pendingPayment.attempt.date)}.`} />
              <Button ref={checkPaymentButton} label="Check payment status" variant="secondary" loading={pendingPayment.checking}
                disabled={!recurring.hasScope || recurring.isSaving} onPress={() => void checkPayment(pendingPayment.attempt)} />
            </View>
          ) : null}
          {feedbackMessage ? (
            <View className="flex-row flex-wrap items-center gap-2 rounded-xl border border-mint-200 bg-mint-50 px-3 py-2 dark:border-mint-800 dark:bg-mint-950">
              <Text ref={savedNotice} tabIndex={-1} accessibilityLiveRegion="polite" aria-live="polite" className="min-w-0 shrink py-1 text-sm text-mint-900 dark:text-mint-100">
                {feedbackMessage}
              </Text>
              {reviewablePayment ? <Button label={reviewingMove ? 'Review moved date' : 'Review payment'} variant="secondary" onPress={showUpdatedPayment}
                accessibilityLabel={reviewingMove ? `Review moved due date for ${reviewablePayment.bill.name}`
                  : `Review ${reviewablePayment.bill.name} payment for ${formatFullDate(reviewablePayment.date)}`} /> : null}
            </View>
          ) : null}

          {data && !recurring.isError ? (
            <View className="gap-4 sm:gap-5">
              <View className="flex-row flex-wrap rounded-[16px] bg-ink-200/65 p-1 dark:bg-ink-900 sm:self-start">
                {MODES.map(({ value, label, icon }) => (
                  <Pressable
                    key={value}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{ selected: mode === value }}
                    aria-pressed={mode === value}
                    onPress={() => {
                      if (value === 'upcoming' && paymentLink?.origin === 'upcoming') {
                        returnFromPayment();
                        return;
                      }
                      if (value !== 'calendar' && paymentLink && paymentLink.origin !== 'upcoming') restoreCalendarPayment(paymentLink);
                      if (value !== 'calendar' && calendarPhase === 'checking') cancelCalendar();
                      if (value === 'subscriptions' && mode !== value) setRequestedSubscription(undefined);
                      if (value !== 'calendar' || mode !== 'calendar') setReturnSubscription(null);
                      setMode(value);
                    }}
                    className={`min-h-11 min-w-11 max-w-full grow flex-row items-center justify-center gap-1.5 rounded-xl px-1 sm:grow-0 sm:px-4 ${wrapModes ? 'w-1/2' : ''} ${segmentSurface(mode === value)}`}
                  >
                    {width >= 640 ? <DecorativeIcon name={icon} size={15} color={mode === value ? colors.background : colors.textMuted} /> : null}
                    <Text className={`min-w-0 shrink text-center text-xs font-semibold web:[overflow-wrap:anywhere] sm:text-sm ${segmentLabel(mode === value)}`}>
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {mode !== 'upcoming' && !completeHistory ? (
                recurring.historyStatus === 'unavailable' ? (
                  <ErrorNotice message="Could not check linked accounts and payment history." onRetry={() => void recurring.refetch()} />
                ) : (
                  <Text accessibilityLiveRegion="polite" aria-live="polite"
                    className="rounded-xl border border-ink-200 bg-white px-4 py-3 text-sm leading-5 text-ink-700 dark:border-ink-800 dark:bg-ink-900 dark:text-ink-300">
                    {recurring.historyStatus === 'partial' ? 'Payment history is incomplete. Some payments and estimates may be missing.'
                      : 'Checking linked accounts and posted payments…'}
                  </Text>
                )
              ) : null}

              {!needsBillSetup ? dueSummary : null}

              {mode === 'subscriptions' && subscriptionAgenda ? (
                <>
                {rates.isError ? <ErrorNotice message="Could not check saved subscription rates." onRetry={() => { void rates.refetch(); }} /> : null}
                {rateReviews.filter((rate) => !subscriptionAgenda.rows.some(({ bill }) => bill.id === rate.bill_id)).map((rate) => (
                  <Card key={rate.id} className="items-start p-3">
                    <Button label={`Review saved rate · ${formatExactMoney(rate.confirmed_cents, rate.currency)} · ${formatFullDate(rate.first_charge_on)}`}
                      variant="ghost" onPress={() => openSubscriptionRate(rate.bill_id)} />
                  </Card>
                ))}
                <SubscriptionReview key={subscriptionReviewKey}
                  agenda={subscriptionAgenda} today={data.today} busy={recurring.isSaving}
                  spendingHistory={recurring.subscriptionHistory}
                  postedPaymentFocus={postedPaymentFocus} onOpenPostedPayment={openPostedPayment}
                  subscriptionChargeFocus={subscriptionChargeFocus} onOpenSubscriptionCharge={openSubscriptionCharge}
                  paymentReview={actions.paymentReview}
                  ambiguousRenewalReview={ambiguousRenewals.length ? { events: ambiguousRenewals, open: inspectAmbiguousRenewal } : undefined}
                  initialAmbiguousRenewal={selectedSubscription?.ambiguousRenewal}
                  entry={subscriptionEntry?.entry}
                  headingRef={subscriptionsHeading}
                  cancellationGuide={billGuideAction('cancel')}
                  accounts={data.accounts}
                  queue={queue} onRestoreDuplicates={() => setDuplicateReviews(null)}
                  onDismissDuplicate={(key) => {
                    if (!queue.duplicates.some((group) => group.key === key)) return;
                    setDuplicateReviews((previous) => ({ scope: reviewScope,
                      keys: new Set([...(previous?.scope === reviewScope ? previous.keys : []), key]) }));
                  }}
                  savingsScope={recurring.verifiedScope} savingsReady={recurring.subscriptionSavingsReady} savingsFocused={focused}
                  completeHistory={completeHistory} initialExpanded={selectedSubscription?.ambiguousRenewal ? undefined : selectedSubscription?.id}
                  initialCharge={selectedSubscription?.charge}
                  onShowRenewalDate={showRenewalDate}
                  canRestoreAnnual={Boolean(reviewedAnnual?.size)}
                  onRestorePrices={() => { setPriceReviews(null); setFeedback(null); }}
                  onKeepPrice={(key) => {
                    setPriceReviews((previous) => ({ scope: reviewScope,
                      keys: new Set([...(previous?.scope === reviewScope ? previous.keys : []), key]) }));
                    setFeedback('Scheduled amount kept for this session.');
                  }}
                  onRestoreAnnual={() => { setAnnualReviews(null); setFeedback(null); }}
                  onReviewAnnual={(bill, event) => {
                    const key = annualSubscriptionReviewKey(bill, event);
                    setAnnualReviews((previous) => ({ scope: reviewScope,
                      keys: new Set([...(previous?.scope === reviewScope ? previous.keys : []), key]) }));
                    setFeedback('Annual renewal reviewed for this session.');
                  }}
                  estimates={subscriptionEstimates ? {
                    bills: subscriptionEstimates, actions: { ...actions, onOpenEstimatePayment: openEstimatePayment },
                    listTrigger: estimateListTrigger, paymentFocus: estimatePaymentFocus,
                    expansion: { id: expandedEstimateId, set: (id) => {
                      subscriptionPaymentReturn.current = null;
                      setEstimateExpansion(id ? { id, scope: reviewScope, sessionScope } : null);
                    } },
                    onCancelEstimate: openEstimateCancellation,
                    onTrackSubscription: (bill) => openDialog(estimateDialog(bill, 'subscription')),
                  } : undefined}
                  onExplore={() => { setGroup('tracked'); setMode('manage'); }}
                  rateReviews={ratesByBill} canTrackRate={(bill) => !!recurring.currentSubscriptionRates && !!privateRatePlan(bill.id)}
                  onReviewRate={openSubscriptionRate}
                  onEdit={actions.onEdit}
                  onComparePrices={actions.onComparePrices}
                  onOpenPayment={(id) => { if (focused && isCurrentSession()) actions.onOpenTransaction(id); }}
                  onUseAmount={(bill, amount) => updateSubscription(bill, { amount_cents: amount }, 'Scheduled amount updated.')}
                  onSetReview={(bill, enabled) => updateSubscription(bill,
                    { review_renewal: enabled, reviewed_renewal_date: null },
                    enabled ? 'Renewal review flag enabled.' : 'Renewal review flag turned off.')}
                  onMarkReviewed={(bill) => updateSubscription(bill,
                    { reviewed_renewal_date: bill.nextTrackedDue }, 'Renewal marked reviewed.')}
                  onRecordCancellation={openCancellationOptions}
                  onUndoCancellation={(bill) => updateSubscription(bill,
                    { cancellation_effective_date: null, cancellation_payee_key: null }, 'Cancellation record cleared. Mintea resumed the schedule.')} />
                </>
              ) : (
                <View className={sideBySide && mode === 'upcoming' ? 'flex-row items-start gap-5' : 'gap-4'}>
                  {mode === 'upcoming' || mode === 'manage' ? (
                    <View className={sideBySide && mode === 'upcoming' ? 'min-w-0 flex-[1.15] gap-4' : 'w-full gap-4'}>
                      {mode === 'upcoming' ? (
                        <>
                          {needsBillSetup ? dueSummary : null}
                          {overdueEstimates.length ? (
                            <Card className={SURFACE}>
                              <View className="gap-1 px-4 py-3">
                                <Text ref={overdueEstimatesHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
                                  className="text-base font-semibold text-ink-900 dark:text-ink-50">Overdue estimates</Text>
                                <Text className="text-sm text-ink-600 dark:text-ink-300">
                                  No posted payment was confirmed for these estimates from the last {OVERDUE_ESTIMATE_DAYS} days. Track a bill if it’s still due, or hide the estimate.
                                </Text>
                              </View>
                              <BillScheduleRows bills={showAllOverdueEstimates ? overdueEstimates : overdueEstimates.slice(0, 3)} {...actions} />
                              {overdueEstimates.length > 3 ? (
                                <Button className="mx-4 mb-3 self-start" variant="ghost"
                                  label={showAllOverdueEstimates ? 'Show fewer estimates' : `Show all ${overdueEstimates.length} estimates`}
                                  onPress={() => setShowAllOverdueEstimates(!showAllOverdueEstimates)} />
                              ) : null}
                            </Card>
                          ) : null}
                          {queue.count ? (
                            <Card className="overflow-hidden">
                              <Pressable accessibilityRole="button" accessibilityLabel={`Review subscriptions, ${reviewDetail}`} onPress={() => {
                                setRequestedSubscription(undefined);
                                setMode('subscriptions');
                              }} className={`min-h-14 flex-row items-center gap-3 px-4 py-3 sm:px-5 ${FOCUS}`}>
                                {queue.duplicates.length ? <DecorativeIcon name="copy-outline" size={20} color={colors.accent} /> : null}
                                <View className="min-w-0 flex-1">
                                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Review subscriptions</Text>
                                  <Text className="text-sm text-ink-600 dark:text-ink-300">{reviewDetail}</Text>
                                </View>
                                <DecorativeIcon name="chevron-forward" size={17} color={colors.textMuted} />
                              </Pressable>
                            </Card>
                          ) : null}
                          {completeHistory && recurring.reviewError ? (
                            <ErrorNotice message="Could not check past-due payments and deposits." onRetry={() => void recurring.refetch()} />
                          ) : null}
                          {review ? <MissedBillReview {...review} today={data.today} dismissed={dismissedIds}
                            onDismiss={(id) => setDismissed({ scope: reviewScope, ids: new Set([...dismissedIds, id]) })}
                            onRestore={() => setDismissed(null)}
                            actions={{
                              ...actions,
                              onMove: (event) => move(event, true),
                              onMatch: (event, rejected) => match(event, rejected, true),
                              onStatus: (event, status) => setStatus(event, status, true),
                            }} /> : null}
                          {otherPastDue.length > 0 ? (
                            <Card className={SURFACE}>
                              <Pressable accessibilityRole="button" accessibilityLabel={completeHistory ? 'Past-due schedules' : 'Earlier schedules'}
                                accessibilityState={{ expanded: showOtherPastDue }} aria-expanded={showOtherPastDue}
                                onPress={() => setShowOtherPastDue(!showOtherPastDue)}
                                className={`min-h-11 flex-row items-center justify-between gap-2 px-4 py-3 ${FOCUS}`}>
                                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                                  {completeHistory ? 'Past-due schedules' : 'Earlier schedules'}
                                </Text>
                                <Ionicons aria-hidden name={showOtherPastDue ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} accessible={false} />
                              </Pressable>
                              {showOtherPastDue ? <BillEvents events={otherPastDue} today={data.today} completeHistory={completeHistory} {...actions} /> : null}
                            </Card>
                          ) : null}
                          {due?.upcoming.length ? (
                            <Card className={SURFACE}>
                              <BillEvents events={due.upcoming} today={data.today} completeHistory={completeHistory} agenda {...actions} />
                            </Card>
                          ) : summaryHistoryStatus === 'ready' && !needsBillSetup ? (
                            <Card className="items-start gap-2 p-4 sm:p-5">
                              <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
                                {days < 30 && data.upcoming.length ? 'Look a little further ahead' : 'Plan your next payment'}
                              </Text>
                              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                                {days < 30 && data.upcoming.length ? 'There are payments later in the next 30 days.'
                                  : showCalendar ? 'Payments with a due date in this period appear here.'
                                    : 'Set up a schedule or browse dates on the calendar.'}
                              </Text>
                              <View className="flex-row flex-wrap gap-2">
                                {days < 30 && data.upcoming.length ? <Button label="See the next 30 days" variant="secondary" onPress={() => setDays(30)} />
                                  : <Button label="Add a bill" onPress={addBill} disabled={recurring.isSaving} />}
                                {!showCalendar ? <Button label="Open calendar" variant="ghost" onPress={() => setMode('calendar')} /> : null}
                              </View>
                            </Card>
                          ) : null}
                        </>
                      ) : null}

                      {manageResults ? (
                        <Card className={SURFACE}>
                          <View className="gap-3 px-4 pb-2 pt-3">
                            <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
                              Manage bills
                            </Text>
                            {billGuideAction('negotiate')}
                            <Field ref={manageSearchInput} label="Search bills" role="searchbox" value={manageSearchValue}
                              autoCapitalize="none" autoCorrect={false} maxLength={120} returnKeyType="search"
                              onChangeText={(value) => setManageSearch({ scope: reviewScope, value })}
                              accessory={manageSearchValue ? (
                                <IconButton name="close" label="Clear bill search" onPress={() => {
                                  setManageSearch(null);
                                  manageSearchInput.current?.focus();
                                }} />
                              ) : undefined} />
                            <View accessibilityRole="toolbar" accessibilityLabel="Bill lists"
                              className={stackBillGroups ? 'gap-1' : 'flex-row gap-1 sm:self-start'}>
                              {GROUPS.map(({ value, label }) => (
                                <Pressable
                                  key={value}
                                  accessibilityRole="button"
                                  accessibilityLabel={completeHistory ? `${label} (${manageResults[value].length})` : label}
                                  accessibilityState={{ selected: group === value }}
                                  aria-pressed={group === value}
                                  onPress={() => setGroup(value)}
                                  className={`min-h-11 min-w-0 justify-center rounded-xl py-1.5 ${stackBillGroups ? 'px-3' : 'flex-1 items-center px-1 sm:flex-none sm:px-3'} ${FOCUS} ${group === value
                                    ? 'bg-mint-100 dark:bg-mint-950'
                                    : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
                                >
                                  <Text className={`max-w-full text-sm font-semibold ${stackBillGroups ? '' : 'text-center'} ${group === value
                                    ? 'text-mint-900 dark:text-mint-300' : 'text-ink-700 dark:text-ink-200'}`}>
                                    {completeHistory && !compactBillGroups ? `${label} (${manageResults[value].length})` : label}
                                  </Text>
                                  {completeHistory && compactBillGroups ? (
                                    <Text className="text-center text-xs font-medium tabular-nums text-ink-600 dark:text-ink-300">
                                      {String(manageResults[value].length)}
                                    </Text>
                                  ) : null}
                                </Pressable>
                              ))}
                            </View>
                          </View>
                          {managedMoves.length ? (
                            <View className="mx-4 gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
                              <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                                Moved due dates outside Calendar
                              </Text>
                              {managedMoves.map((move) => (
                                <View key={`${move.plan.id}:${move.occurrence.nominal_date}`} className="flex-row flex-wrap items-center justify-between gap-2">
                                  <View className="min-w-0 gap-1">
                                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{move.plan.name}</Text>
                                    <Text className="text-sm text-ink-600 dark:text-ink-300">
                                      Originally due {formatFullDate(move.occurrence.nominal_date)} · Moved to {formatFullDate(move.occurrence.moved_date)}
                                    </Text>
                                  </View>
                                  <Button label="Review move" accessibilityLabel={`Review moved due date for ${move.plan.name}, originally ${formatFullDate(move.occurrence.nominal_date)}`}
                                    variant="secondary" disabled={recurring.isSaving || recurring.isRefreshing}
                                    onPress={() => openDialog({ kind: 'restore-moved-date', move })} />
                                </View>
                              ))}
                            </View>
                          ) : null}
                          {managedBills.length ? <BillScheduleRows bills={managedBills} completeHistory={completeHistory}
                            initialPayment={managePayment} {...actions} />
                            : manageSearchTerm ? (
                              <View className="pb-2">
                                <EmptyMessage>No matching bills in this list.</EmptyMessage>
                                {GROUPS.map(({ value, label }) => manageResults[value].length ? (
                                  <Button key={value} label={`Show matches in ${label}`} variant="ghost"
                                    className="mx-2 self-start" onPress={() => setGroup(value)} />
                                ) : null)}
                              </View>
                            ) : (
                            <>
                              {completeHistory ? <EmptyMessage>{group === 'tracked' ? 'Add a bill or track an estimate to manage its schedule.'
                                : group === 'suggestions' ? 'Estimates appear when posted payments form a regular pattern.'
                                  : 'Hidden bills and estimates will appear here.'}</EmptyMessage> : null}
                              {group === 'tracked' && data.suggestions.length ? (
                                <Button label="Review estimates" variant="secondary" className="mb-4 ml-4 self-start" onPress={() => setGroup('suggestions')} />
                              ) : null}
                            </>
                          )}
                        </Card>
                      ) : null}
                    </View>
                  ) : null}

                  {showCalendar ? (
                    <View className={sideBySide && mode === 'upcoming' ? 'min-w-0 flex-1' : 'w-full'}>
                      <Card className={SURFACE}>
                        <View className={sideBySide && mode === 'calendar' ? 'flex-row items-start' : undefined}>
                          <View className={sideBySide && mode === 'calendar' ? 'w-[44%] min-w-0' : 'w-full'}>
                            <BillCalendar today={data.today} month={month}
                              earliestMonth={earliestMonth} latestMonth={latestMonth}
                              selected={activeDay}
                              events={calendarEvents.map(({ date, status, bill }) => ({ date, status, tracked: Boolean(bill.plan) }))}
                              completeHistory={completeHistory}
                              onMonth={(next) => { setMonthChoice(next); setSelectedDay(null); }}
                              onSelect={(day) => setSelectedDay(day === activeDay ? null : day)}
                              onToday={() => { setMonthChoice(null); setSelectedDay('today'); }} />
                            {mode === 'upcoming' ? (
                              <View className="items-start border-t border-ink-100 px-3 pb-2 dark:border-ink-800">
                                <Button label="Open calendar" variant="ghost" onPress={() => setMode('calendar')} />
                              </View>
                            ) : null}
                          </View>
                          {mode === 'calendar' || activeDay ? (
                            <View className={sideBySide && mode === 'calendar'
                              ? 'min-w-0 flex-1 self-stretch border-l border-ink-100 dark:border-ink-800'
                              : 'w-full border-t border-ink-100 dark:border-ink-800'}>
                              <View className="min-h-14 flex-row flex-wrap items-center justify-between gap-2 px-4 py-2 sm:px-5">
                                <Text ref={agendaHeading} tabIndex={-1} accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-semibold text-ink-900 dark:text-ink-100">
                                  {activeDay ? formatFullDate(activeDay) : completeHistory ? 'Payments this month' : 'Entries this month'}
                                </Text>
                                {activeDay ? (
                                  <Button label="Show full month" variant="ghost" onPress={() => {
                                    setSelectedDay(null);
                                    requestAnimationFrame(() => {
                                      if (!agendaHeading.current) return;
                                      if (Platform.OS === 'web') agendaHeading.current.focus();
                                      else AccessibilityInfo.sendAccessibilityEvent(agendaHeading.current, 'focus');
                                    });
                                  }} />
                                ) : null}
                              </View>
                              {mode === 'calendar' && returnSubscription?.scope === reviewScope && data.tracked.some(({ id, plan }) =>
                                id === returnSubscription.id && plan?.classification === 'subscription')
                                ? <Button className="mb-2 ml-4 self-start" label={calendarRenewal ? 'Return to posted spending'
                                  : returnSubscription.charge ? 'Return to monthly charges' : 'Return to subscription'} variant="ghost" onPress={() => {
                                  if (calendarPhase === 'checking') cancelCalendar();
                                  setRequestedSubscription(returnSubscription);
                                  setReturnSubscription(null);
                                  setMode('subscriptions');
                                }} disabled={calendarPhase === 'saving'} /> : null}
                              {paymentLink ? <Button className="mb-2 ml-4 self-start"
                                label={paymentLink.origin === 'cashflow' ? 'Back to Cash flow' : paymentLink.origin === 'alerts' ? 'Back to Alerts'
                                  : paymentLink.previousMode === 'manage' ? 'Return to Manage' : 'Return to Upcoming'} variant="ghost"
                                onPress={returnFromPayment}
                                disabled={calendarPhase === 'saving'} /> : null}
                              {selectedEvents.length ? <BillEvents key={paymentLink?.review ?? (ambiguousCalendarEvent
                                ? `${ambiguousCalendarEvent.bill.id}/${ambiguousCalendarEvent.nominalDate}` : undefined)}
                                initialExpanded={alertLink ? alertEvent : selectedPayment ? selectedEvents.find((event) =>
                                  event.bill.id === selectedPayment.billId && event.nominalDate === selectedPayment.nominalDate) : ambiguousCalendarEvent}
                                events={selectedEvents} today={data.today} completeHistory={completeHistory}
                                hideDateHeading={Boolean(activeDay)} {...actions}
                                focusTarget={calendarFocusTarget}
                                onCalendarStatus={mode === 'calendar' ? changeCalendarPaymentStatus : undefined} /> : completeHistory || (mode === 'calendar' && activeDay) ? (
                                <View className="items-start gap-2 px-4 pb-4 sm:px-5">
                                  {completeHistory ? <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                                    {activeDay ? 'No payments shown on this date.' : 'No payments shown this month.'}
                                  </Text> : null}
                                  {mode === 'calendar' && activeDay ? <Button label="Add bill for this date" variant="secondary" onPress={addBill} disabled={recurring.isSaving} /> : null}
                                </View>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                        {mode === 'calendar' && canSaveFiles ? (
                          <View className="gap-3 border-t border-ink-100 px-4 py-3 dark:border-ink-800 sm:px-5">
                            <Pressable accessibilityRole="button" accessibilityState={{ expanded: showExport }} aria-expanded={showExport}
                              onPress={() => setShowExport(!showExport)} disabled={calendarPhase !== null}
                              className={`min-h-11 flex-row items-center justify-between gap-2 rounded-lg ${FOCUS}`}>
                              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Calendar reminders</Text>
                              <DecorativeIcon name={showExport ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
                            </Pressable>
                            {showExport ? (
                              <>
                                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                                  This unencrypted .ics file contains bill names, due dates, and a reminder one day before each date.
                                  It covers the next 12 months of tracked bills that have no posted match and aren’t marked paid,
                                  including bills without an account. Bills linked to hidden or unavailable accounts are excluded.
                                  Calendar services and people you share the file with can read it.
                                </Text>
                                {calendarPhase ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
                                  {calendarPhase === 'checking' ? 'Checking current schedules, account access, and posted payments…' : 'Opening the calendar file…'}
                                </Text> : null}
                                {calendarError ? <ErrorNotice message={calendarError} /> : null}
                                {calendarStatus ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-700 dark:text-ink-200">{calendarStatus}</Text> : null}
                                <View className="flex-row flex-wrap gap-2">
                                  <Button label={calendarError ? 'Retry calendar export' : Platform.OS === 'web' ? 'Save calendar file' : 'Save or share calendar'}
                                    loading={calendarPhase !== null} disabled={recurring.isSaving} onPress={() => void saveCalendar()} variant="secondary" />
                                  {calendarPhase === 'checking' ? <Button label="Cancel calendar preparation" variant="ghost" onPress={cancelCalendar} /> : null}
                                </View>
                              </>
                            ) : null}
                          </View>
                        ) : null}
                      </Card>
                    </View>
                  ) : null}
                </View>
              )}
            </View>
          ) : null}
        </View>

        {focused && dialog ? <DialogFocusReturn fallback={dialogFallback} /> : null}
        {dialogLayers.map(({ id, dialog }, index) => {
          const active = id === activeDialog?.id;
          const visible = active && canShowDialog;
          const manual = dialog.kind === 'schedule' && dialog.manual ? pendingManual : null;
          const savedFinalChargeWaiting = active && dialog.kind === 'schedule' && dialog.savedFinalCharge &&
            (!latestSchedule || (recurring.isRefreshing && latestSchedule.updated_at !== dialog.editedAt));
          const createdPlan = manual?.check.status === 'found' ? manual.check.plan : undefined;
          const finalCharge = dialog.kind === 'schedule' ? dialog.finalCharge
            : dialog.kind === 'cancel-subscription' && dialog.recordedDate ? { billId: dialog.bill.id, cancellationDate: dialog.recordedDate }
              : undefined;
          const finalChargeOnOrAfter = dialog.kind === 'schedule' ? dialog.finalChargeOnOrAfter ?? finalCharge?.cancellationDate : undefined;
          const finalChargeUnavailable = Boolean(active && finalCharge && !currentFinalCharge(finalCharge));
          const parent = index > 0 ? dialogLayers[index - 1]?.dialog.kind : undefined;
          const offerEditor = parent === 'accepted-offer' && dialog.kind === 'schedule';
          const offerEditorUnavailable = offerEditor && !recurring.isSaving && currentOffer.current?.dialogId !== id;
          const backLabel = parent === 'compare-prices' ? 'Back to price comparison'
            : parent === 'cancel-subscription' ? 'Back to cancellation options'
              : parent === 'assisted-intake' ? 'Back to concierge options' : undefined;
          return (
            <Fragment key={id}>
              {dialog.kind === 'payment-match' && recurring.verifiedScope && data ? (
                <BillPaymentDialog event={dialog.event} latest={currentMatchDate(dialog.event)} scope={recurring.verifiedScope}
                  today={data.today} visible={active && focused && !dialogAccountUnavailable}
                  partialHistory={recurring.historyStatus === 'partial'}
                  refreshing={recurring.isRefreshing || recurring.historyStatus === 'checking'}
                  unavailable={recurring.isError || recurring.historyStatus === 'unavailable'}
                  onRetry={() => void recurring.refetch()} onClose={closeDialog}
                  onInspect={(paymentId) => {
                    if (!isCurrentSession() || !focused || billReader.current !== reviewScope || changing.current || recurring.isSaving) return;
                    closeDialog();
                    openRouteModal({ pathname: '/transaction/[id]', params: { id: paymentId } }, null, () => billsHeading.current);
                  }}
                  onDone={(message, match) => {
                    if (billReader.current !== reviewScope || !isCurrentSession()) return;
                    setOpened((previous) => closeBillDialog(previous, reviewScope, id));
                    setFeedback({ message, match, target: {
                      scope: reviewScope, billId: dialog.event.bill.plan!.id, nominalDate: dialog.event.nominalDate,
                    } });
                  }} />
              ) : null}
              {dialog.kind === 'assisted-history' ? (
                <AssistedBillHistory key={dialog.initialId ?? reviewScope} initialId={dialog.initialId} initialFollowUp={dialog.initialFollowUp}
                  close={closeDialog} visible={active && canShowRequests}
                  backLabel={backLabel} notice={active ? feedbackMessage : null}
                  browseBills={active && index === 0 && canShowDialog ? () => {
                    if (changing.current || recurring.isSaving) return;
                    closeDialog();
                    setGroup('tracked');
                    setManageSearch(null);
                    setMode('manage');
                    setFeedback('Open a tracked bill to check available options.');
                    scroll.current?.scrollTo({ y: 0, animated: false });
                  } : undefined}
                  titleFor={(id, revision) => requestSchedules?.find(({ plan }) =>
                    plan?.id === id && (revision === undefined || plan.updated_at === revision))?.name}
                  scheduleReviews={scheduleReviews} refreshSchedules={refreshBills}
                  canReviewSchedule={(item) => Boolean(scheduleForRequest(item))}
                  reviewSchedule={(item) => {
                    const bill = scheduleForRequest(item);
                    if (!bill) return;
                    if (item.resolution?.action === 'confirmed_cancelled' && item.resolution.date) {
                      openDialog({ kind: 'cancel-subscription', bill, fromRequest: true, confirmedDate: item.resolution.date }, 'push');
                    } else if (active && canShowRequests && isAcceptedOffer(item) && bill.plan) {
                      openDialog({ kind: 'accepted-offer', item, planRevision: bill.plan.updated_at }, 'push');
                    }
                  }} />
              ) : null}
              {dialog.kind === 'assisted-intake' ? (
                <>
                  <AssistedBillIntake key={`${dialog.target.billId}:${dialog.target.revision}:${dialog.target.kind}`}
                    target={dialog.target} name={dialog.bill.name} currency={dialog.bill.currency}
                    current={assistedCurrent} close={closeDialog} visible={visible} backLabel={backLabel}
                    history={(initialId) => openDialog({ kind: 'assisted-history', initialId }, initialId ? 'replace' : 'push')} />
                  {active && focused && !visible && recurring.isError ? (
                    <BillDialog title="Concierge options" onClose={closeDialog}>
                      <ErrorNotice message="Could not verify the current bill schedule." onRetry={() => void recurring.refetch()} />
                      {backLabel ? <Button label={backLabel} variant="secondary" onPress={closeDialog} /> : null}
                    </BillDialog>
                  ) : null}
                </>
              ) : null}
              {dialog.kind === 'accepted-offer' ? (
                <AcceptedBillOfferReview quote={dialog.item.result} currency={dialog.item.currency} provider={dialog.item.provider.name}
                  acceptedOn={dialog.item.resolution.date} today={today ?? dialog.item.resolution.date}
                  visible={active && focused && recurring.hasScope && isCurrentSession()}
                  plan={offerBill?.plan && offerBill.plan.updated_at === dialog.planRevision ? offerBill.plan : undefined}
                  nextDue={offerBill?.nextTrackedDue} checking={recurring.isRefreshing || recurring.historyStatus === 'checking'}
                  changed={Boolean(requestSchedules && offerBill?.plan?.updated_at !== dialog.planRevision)}
                  canCompare={canPreviewAcceptedOffer(dialog.item.result) && Boolean(offerBill && canOpenBillSavings(offerBill))}
                  onClose={closeDialog} onRefresh={refreshBills} onEdit={() => continueAcceptedOffer(id, 'edit')}
                  onCompare={() => continueAcceptedOffer(id, 'compare')} />
              ) : null}
              {offerEditorUnavailable && active && focused && recurring.hasScope && isCurrentSession() ? (
                <BillDialog title="Review the current schedule" onClose={closeDialog}>
                  <ErrorNotice message="Could not verify the schedule you reviewed. Go back to the accepted offer to check the current terms." />
                  <Button label="Back to accepted offer" variant="secondary" onPress={closeDialog} />
                </BillDialog>
              ) : null}
              {savedFinalChargeWaiting ? (
                <BillDialog title="Edit saved final charge" onClose={closeDialog}
                  visible={focused && recurring.hasScope && isCurrentSession() && !dialogAccountUnavailable}>
                  {recurring.isRefreshing ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
                    Checking the saved final charge in Bills…
                  </Text> : <ErrorNotice message="The saved final charge hasn’t loaded in Bills. Refresh to open the current schedule." onRetry={refreshBills} />}
                  <Button label="Back to cancellation" variant="secondary" onPress={closeDialog} />
                </BillDialog>
              ) : dialog.kind === 'schedule' ? (
                <BillEditor key={`${dialog.id ?? dialog.input.source_payment_id ?? 'manual'}:${dialog.editedAt ?? dialog.draftVersion ?? ''}`} title={dialog.title}
                  initial={dialog.input} accounts={data?.accounts ?? []} today={today ?? dialog.input.anchor_date}
                  saving={recurring.isSaving || Boolean(dialog.manual && manualSaving)}
                  visible={!offerEditorUnavailable && (visible || Boolean(manual && active && focused && recurring.hasScope))} stale={staleSchedule}
                  finalChargeOnOrAfter={finalChargeOnOrAfter}
                  backLabel={parent === 'cancel-subscription' ? 'Back to cancellation' : offerEditor ? 'Back to accepted offer' : undefined}
                  reviewingAcceptedOffer={offerEditor}
                  creating={!dialog.id} reviewingEstimate={Boolean(source)} saveBlocked={finalChargeUnavailable || offerEditorUnavailable || Boolean(manual && recurring.isError)}
                  error={finalChargeUnavailable ? 'Could not verify the recorded cancellation. Refresh Bills before saving this charge.'
                    : dialog.manual ? manualSaveError || manual?.error || null : recurring.saveError?.message ?? null} onClose={closeDialog}
                  creationCheck={manual?.check} onCheckCreation={manual ? () => void checkManualBill(manual) : undefined}
                  creationRecoveryTemporary={manual?.deviceOnly}
                  onReviewCreated={createdPlan && !recurring.isError && (!createdPlan.account_id || (historyChecked && visibleAccounts.has(createdPlan.account_id)))
                    ? () => manual?.kind === 'final-charge' ? void checkManualBill(manual, createdPlan) : reviewCreatedBill(createdPlan)
                    : undefined}
                  onReload={offerEditor ? undefined : latestSchedule ? () => openDialog({ ...dialog, ...scheduleDialog(latestSchedule) }, 'replace')
                    : latestEstimate ? () => openDialog(estimateDialog(latestEstimate, dialog.input.classification ?? 'bill', (dialog.draftVersion ?? 0) + 1), 'replace') : undefined}
                  onSave={(input) => {
                    if (offerEditor && (!visible || !isCurrentSession() || currentOffer.current?.dialogId !== id)) return;
                    if (finalChargeOnOrAfter && (!visible || finalChargeUnavailable || input.cadence !== 'once' || input.classification !== 'bill' ||
                        !isValidIsoDate(input.anchor_date) || input.anchor_date < finalChargeOnOrAfter)) return;
                    const message = finalChargeOnOrAfter ? 'Final charge saved as a one-time bill.'
                      : input.classification === 'subscription' ? 'Subscription saved.'
                        : mode === 'subscriptions' ? 'Saved as a bill. Find the schedule in Manage.' : 'Bill schedule saved.';
                    if (dialog.manual) void saveManualBill(input, message, dialog.finalCharge);
                    else void change({ change: 'save', id: dialog.id, editedAt: dialog.editedAt, input, estimate: source }, message, true);
                  }} />
              ) : null}
              {dialog.kind === 'restore-moved-date' ? (
                <BillDialog title="Restore original due date?" onClose={closeDialog} visible={visible} busy={recurring.isSaving}>
                  <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{dialog.move.plan.name}</Text>
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                    Currently moved to {formatFullDate(dialog.move.occurrence.moved_date)}. Restore the due date to {formatFullDate(dialog.move.occurrence.nominal_date)}.
                  </Text>
                  {!historyChecked ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
                    Checking the current schedule…
                  </Text> : staleMovedDate ? <ErrorNotice message="This moved due date changed or is no longer available. Close this review and check Manage again." />
                    : recurring.saveError ? <ErrorNotice message={recurring.saveError.message} /> : null}
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Keep moved date" variant="secondary" disabled={recurring.isSaving} onPress={closeDialog} />
                    <Button label="Restore original date" loading={recurring.isSaving} disabled={!historyChecked || staleMovedDate || recurring.isRefreshing}
                      onPress={() => void change({ change: 'restore-moved-date', reviewed: dialog.move },
                        `Original due date restored to ${formatFullDate(dialog.move.occurrence.nominal_date)}.`, true)} />
                  </View>
                </BillDialog>
              ) : null}
              {dialog.kind === 'move' ? (
                <BillDialog title="Move due date" onClose={closeDialog} visible={visible} busy={recurring.isSaving} avoidAndroidKeyboard>
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                    This moves the payment originally due {formatFullDate(dialog.event.nominalDate)}. Later dates keep their original schedule.
                  </Text>
                  <BillDateInput label="New due date" value={moveDate} onChange={setMoveDate}
                    today={today} min={earliestMove} max={cancellationCutoff ? addBillDays(cancellationCutoff, -1) : undefined}
                    editable={!recurring.isSaving} error={moveError} />
                  {recurring.saveError ? <Text className="text-sm text-red-700 dark:text-red-300">{recurring.saveError.message}</Text> : null}
                  <Button label="Save due date" loading={recurring.isSaving} disabled={!validMove}
                    onPress={() => void saveMove(dialog.event, moveDate, dialog.fromReview)} />
                  {dialog.event.override?.moved_date && dialog.event.nominalDate >= earliestMove &&
                    fallsBeforeCancellation(dialog.event.nominalDate, cancellationCutoff) ? (
                    <Button label="Restore original date" variant="secondary" disabled={recurring.isSaving}
                      onPress={() => void saveMove(dialog.event, dialog.event.nominalDate, dialog.fromReview, true)} />
                  ) : null}
                </BillDialog>
              ) : null}
              {dialog.kind === 'cancel-estimate' && active && focused && recurring.hasScope && isCurrentSession() && !dialogAccountUnavailable ? (
                estimateCancellation && visible ? (
                  <BillCancellationDialog bill={estimateCancellation} today={today ?? estimateCancellation.nextDate} busy={false}
                    visible onClose={closeDialog} request={<BillPrivateRequest kind="cancel" fullWidth />} />
                ) : (
                  <BillDialog title="Find cancellation steps" onClose={closeDialog}>
                    {recurring.isRefreshing || recurring.historyStatus === 'checking' ? (
                      <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Checking the repeating payment…</Text>
                    ) : <ErrorNotice message="Could not verify this repeating payment. Close and review the current estimates in Subscriptions." />}
                    <Button label="Done" variant="secondary" onPress={closeDialog} />
                  </BillDialog>
                )
              ) : null}
              {dialog.kind === 'cancel-subscription' && unverifiedRequestSchedule ? (
                <BillDialog title="Check subscription schedule" onClose={closeDialog} visible={active && focused}>
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                    The current schedule could not be verified for this request. Go back to the request to check again.
                  </Text>
                  <Button label="Back to bill request" variant="secondary" onPress={closeDialog} />
                </BillDialog>
              ) : dialog.kind === 'cancel-subscription' ? (
                <BillCancellationDialog key={`${dialog.bill.id}:${dialog.review ?? 0}`}
                  bill={(dialog.recordedDate && ownedTrackedBill(dialog.bill.id)) || dialog.bill} today={today ?? dialog.bill.nextDate}
                  busy={recurring.isSaving} visible={active && focused && isCurrentSession() && (canShowDialog ||
                    Boolean(recurring.hasScope && !dialogAccountUnavailable && (dialog.recovery || dialog.recordedDate)))}
                  showSummary={visible && !dialog.recovery && !finalChargeUnavailable} stale={!dialog.recovery && staleCancellation} confirmedDate={dialog.confirmedDate}
                  recordedDate={dialog.recordedDate} checkedAgainst={dialog.checkedAgainst}
                  recovery={dialog.recovery?.status === 'checking' && dialog.recovery.session !== cancellationSession.current
                    ? 'unconfirmed' : dialog.recovery?.status}
                  onCheckStatus={dialog.recovery ? () => void checkCancellation(dialog, id) : undefined}
                  onReviewAgain={dialog.recovery?.status === 'missing' && canShowDialog &&
                    latestCancellation?.plan?.updated_at === dialog.recovery.revision &&
                    (!dialog.fromRequest || latestCancellation.plan.updated_at === dialog.bill.plan?.updated_at)
                    ? () => reviewCancellationAgain(id) : undefined}
                  request={visible ? <BillPrivateRequest kind="cancel" fullWidth /> : undefined}
                  onGetHelp={() => openConcierge(dialog.bill, 'cancel')}
                  error={finalCharge && pendingManual ? 'Check the previous bill save from Add bill before starting a final charge.'
                      : recurring.saveError?.message}
                  onClose={closeDialog}
                  onReload={latestCancellation && !dialog.fromRequest ? () => openDialog({ ...dialog, bill: latestCancellation }, 'replace') : undefined}
                  onRecord={(date) => {
                    if (visible && !dialog.recordedDate) void recordCancellation(dialog.bill, date, id);
                  }}
                  finalChargeStatus={active ? currentFinalChargeLookup ?? (finalChargeUnavailable && !recurring.isRefreshing ? 'unavailable' : undefined) : undefined}
                  finalChargeDuplicate={dialog.finalChargeDuplicate}
                  onRefreshBills={active ? () => {
                    if (!isCurrentSession() || billReader.current !== reviewScope) return;
                    closeDialog();
                    refreshBills();
                  } : undefined}
                  onReviewFinalCharge={visible && currentFinalChargeLookup !== 'unavailable' && finalChargeSubscription && finalChargeReview && finalChargeKey
                    ? () => reviewFinalCharge(id, finalChargeKey, finalChargeReview, finalChargeSubscription, Boolean(dialog.finalChargeDuplicate))
                    : undefined} />
              ) : null}
              {dialog.kind === 'compare-prices' && savingsTarget && savingsDraftId ? (
                <BillSavingsDialog key={draftKey} bill={savingsBill} today={data?.today ?? savingsTarget.openedOn} visible={active && focused} issue={savingsIssue}
                  draft={savedDraft?.revision === savingsTarget.revision ? savedDraft.draft : undefined}
                  acceptedQuote={savingsTarget.acceptedOffer?.result}
                  onDraft={(next) => setSavingsDrafts((previous) => ({
                    scope: reviewScope, values: new Map([...(previous.scope === reviewScope ? previous.values : []),
                      [savingsDraftId, { revision: savingsTarget.revision, draft: next }]]),
                  }))}
                  onRetry={() => {
                    if (recurring.hasScope) void recurring.savingsCheck.refetch();
                    void recurring.refetch();
                  }}
                  {...(savingsBill && latestSavingsBill && !savingsTarget.acceptedOffer ? { onConcierge: () => openConcierge(latestSavingsBill, 'negotiate') } : {})}
                  {...(!savingsTarget.acceptedOffer && privateRatePlan(savingsTarget.billId)
                    ? { onTrackRate: () => openSubscriptionRate(savingsTarget.billId, 'push') } : {})}
                  onClose={closeDialog} />
              ) : null}
              {dialog.kind === 'subscription-rate-review' && dialog.sessionScope === sessionScope && recurring.verifiedScope && today ? (
                <SubscriptionRateReviewDialog billId={dialog.billId} plan={privateRatePlan(dialog.billId)}
                  householdId={recurring.verifiedScope.householdId} userId={recurring.verifiedScope.userId}
                  today={today} nextDue={ownedTrackedBill(dialog.billId)?.nextTrackedDue} visible={active && focused}
                  close={closeDialog} />
              ) : null}
              {dialog.kind === 'remove' ? (
                <BillDialog title="Stop tracking this bill?" onClose={closeDialog} visible={visible} busy={recurring.isSaving}>
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                    This removes the schedule and its paid and skipped marks for {dialog.plan.name}. Linked transactions remain in your activity.
                  </Text>
                  {recurring.saveError ? <Text className="text-sm text-red-700 dark:text-red-300">{recurring.saveError.message}</Text> : null}
                  <Button label="Stop tracking" onPress={() => void change({ change: 'delete', plan: dialog.plan }, 'Bill removed from tracking.', true)}
                    variant="danger" loading={recurring.isSaving} />
                </BillDialog>
              ) : null}
            </Fragment>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}
