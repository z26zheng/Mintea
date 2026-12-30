import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { ProfileShortcut } from '../../components/AppNavigation';
import { SafeAreaView } from 'react-native-safe-area-context';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  BUDGET_CURRENCY,
  budgetDailyAllowance,
  budgetGroupTotals,
  budgetIrregularTargetsQuery,
  budgetMonthCapQuery,
  budgetMonthRange,
  budgetPlansQuery,
  budgetPostedTransactions,
  categoryTreeQuery,
  deleteBudgetPlan,
  fetchBudgetSpending,
  fetchBudgetSuggestions,
  flexibleBudgetActivity,
  flexiblePaceLimit,
  formatBudgetAmount,
  formatMoney,
  formatShortDate,
  isBudgetCategory,
  monthlyBudget,
  parseBudgetAmount,
  parseBudgetReminderTarget,
  profileQuery,
  queryKeys,
  saveBudgetPlan,
  shiftBudgetMonth,
  tryToIsoDateInTimeZone,
  updateCategory,
  weeklyBudgetPace,
  type BudgetBucket,
  type BudgetCategoryPlanRow,
  type BudgetMonthCapRow,
  type BudgetIrregularTargetRow,
  type CategoryRow,
  type MonthlyBudgetBucket,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { budgetMonthFromLink } from '../../lib/authFlow';
import { useBreakpoint } from '../../lib/breakpoints';
import { stageBudgetPurchase } from '../../lib/budgetPurchaseHandoff';
import { decimalFormAmount, formKeyboardDismissMode } from '../../lib/formKeyboard';
import { HouseholdCalendar, useRequireHouseholdCalendar, type Calendar } from '../../lib/householdCalendar';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useTheme } from '../../lib/theme';
import { reportingProfileRefresh, useReportingDate } from '../../lib/useReportingDate';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { RequireAuth } from '../../components/RequireAuth';
import { BudgetCategoryPicker } from '../../components/budget/BudgetCategoryPicker';
import { BudgetIrregularEditor } from '../../components/budget/BudgetIrregularEditor';
import { BudgetIrregularTargets } from '../../components/budget/BudgetIrregularTargets';
import { BudgetTargetTimeline } from '../../components/budget/BudgetTargetTimeline';
import { BudgetRepeatEditor, isRepeatCycle } from '../../components/budget/BudgetRepeatEditor';
import { BudgetCapEditor } from '../../components/budget/BudgetCapEditor';
import { BudgetCopyPreview } from '../../components/budget/BudgetCopyPreview';
import { BudgetHistoryReset } from '../../components/budget/BudgetHistoryReset';
import { BudgetDialog } from '../../components/budget/BudgetDialog';
import { BudgetLimitDialog, hasBudgetAmountDraft } from '../../components/budget/BudgetLimitDialog';
import { moveInlineRadio, movePickerRadioFocus } from '../../lib/choiceKeyboard';
import { BudgetPlanToolbar } from '../../components/budget/BudgetPlanToolbar';
import { BudgetMonthNavigation, budgetMonthLabel } from '../../components/budget/BudgetMonthNavigation';
import { BudgetSummary } from '../../components/budget/BudgetSummary';
import { BudgetTools } from '../../components/budget/BudgetTools';
import { showBudgetStarter } from '../../components/budget/budgetStarter';
import { BudgetSpendingRow } from '../../components/budget/BudgetSpendingRow';
import { BudgetWeeklyPace } from '../../components/budget/BudgetWeeklyPace';
import { DialogFocusReturn } from '../../components/DialogFocusReturn';
import { useBudgetReminderHandoff } from '../../components/budget/useBudgetReminderHandoff';
import { useBudgetDialogHandoff } from '../../components/budget/useBudgetDialogHandoff';
import { BudgetWeeklyTarget } from '../../components/budget/BudgetWeeklyTarget';
import { BudgetTagPlans } from '../../components/budget/BudgetTagPlans';
import { BudgetSavingsPreview, type BudgetSavingsRoom } from '../../components/budget/BudgetSavingsPreview';
import { Button, Card, compactPageRow, compactPageTitle, EmptyState, ErrorNotice, Field, Money, PageHeader, SegmentedControl, Skeleton } from '../../components/ui';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

type PlanEditor = {
  month: string;
  category: CategoryRow;
  plan?: BudgetCategoryPlanRow;
  draft: string;
  bucket: MonthlyBudgetBucket;
  initialBucket: MonthlyBudgetBucket;
  error?: string;
  revision?: 'stale' | 'loading' | 'reviewed';
  carryReview?: { checkingRequired: boolean; busy: boolean };
  carryNotice?: string;
};

// Category-plan writes report a failed revision check as a regular Error.
const LIMIT_CHANGED = 'This limit changed. Close the editor and open the latest plan.';

type CategoryFilter = 'all' | BudgetBucket;
const EDITOR_TYPES: { value: BudgetBucket; label: string }[] = [
  { value: 'fixed', label: 'Fixed' },
  { value: 'irregular', label: 'Irregular' },
  { value: 'flexible', label: 'Flexible' },
];
const CATEGORY_FILTERS: { value: CategoryFilter; label: string }[] = [
  { value: 'all', label: 'All' }, ...EDITOR_TYPES,
];

type IrregularEditor = { month: string; category: CategoryRow; target?: BudgetIrregularTargetRow; newScheduleMonth?: string };

function BudgetCalendar() {
  const { client, session } = useAuth();
  const focused = useIsFocused();
  const { isCompact } = useBreakpoint();
  const reader = session?.user.id;
  const profile = useQuery({ ...profileQuery(client), ...reportingProfileRefresh(focused),
    refetchOnMount: focused ? 'always' : true, enabled: Boolean(reader) });
  return (
    <HouseholdCalendar reader={reader} profile={profile} fallbackHeader={isCompact ? (
      <PageHeader title="Budget" compact action={<ProfileShortcut placement="header" current="budget" />} />
    ) : null}>
      {(calendar) => <Budget calendar={calendar} />}
    </HouseholdCalendar>
  );
}

function Budget({ calendar: { profile, ready: calendarReady } }: { calendar: Calendar }) {
  const requireCalendar = useRequireHouseholdCalendar();
  const { client, session, sessionScope, mfaStatus, credentialScope, isCurrentSession } = useAuth();
  const focused = useIsFocused();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const queryClient = useQueryClient();
  const router = useRouter();
  const params = useLocalSearchParams<{
    month?: string | string[]; fromOverview?: string; fromBudgetAlert?: string; targetId?: string; categoryId?: string; dueOn?: string;
  }>();
  const navigation = useNavigation<{ setParams(next: Partial<typeof params>): void }>();
  const { month: monthParam, fromOverview, fromBudgetAlert, targetId, categoryId, dueOn } = params;
  const hasReminderLink = fromBudgetAlert !== undefined;
  const openingStarter = fromOverview === 'starter' && !hasReminderLink;
  const openingOverview = openingStarter || (fromOverview === '1' && !hasReminderLink);
  const reminderLink = useMemo(() => fromBudgetAlert === '1'
    ? parseBudgetReminderTarget({ targetId, categoryId, dueOn }) : null, [fromBudgetAlert, targetId, categoryId, dueOn]);
  const { colors } = useTheme();
  const { isCompact, isLarge } = useBreakpoint();
  const householdId = profile.data.household_id;
  const today = useReportingDate(profile.data.timezone);
  const currentMonth = today.slice(0, 7) + '-01';
  const linkedMonth = budgetMonthFromLink(monthParam);
  const requestedMonth = openingOverview ? currentMonth : linkedMonth ?? currentMonth;
  const [retainedMonth, setRetainedMonth] = useState(requestedMonth);
  const [editor, setEditor] = useState<PlanEditor | null>(null);
  const [inactiveRemoval, setInactiveRemoval] = useState<{ plan: BudgetCategoryPlanRow; label: string } | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [picker, setPicker] = useState<BudgetBucket | null>(null);
  const [filter, setFilter] = useState<CategoryFilter>('all');
  const [panel, setPanel] = useState<'categories' | 'targets' | 'tags'>('categories');
  const [targetView, setTargetView] = useState<'month' | 'upcoming'>('month');
  const [selectedTarget, setSelectedTarget] = useState<{ id: string; month: string }>();
  const [reminderFocus, setReminderFocus] = useState(0);
  const [reminderError, setReminderError] = useState<string>();
  const childDrafts = useRef(new Set<string>());
  const [childDraftOpen, setChildDraftOpen] = useState(false);
  const hasChildDraft = useCallback(() => childDrafts.current.size > 0, []);
  const onDraftChange = useCallback((key: string, active: boolean) => {
    if (active) childDrafts.current.add(key);
    else childDrafts.current.delete(key);
    setChildDraftOpen(childDrafts.current.size > 0);
  }, []);
  const [menu, setMenu] = useState<'options' | 'filter' | null>(null);
  const [showOutside, setShowOutside] = useState(false);
  const [targetEditor, setTargetEditor] = useState<IrregularEditor | null>(null);
  const [notice, setNotice] = useState<{ month: string; message: string } | null>(null);
  const [copyMonth, setCopyMonth] = useState<string | null>(null);
  const [resetMonth, setResetMonth] = useState<string | null>(null);
  const [capEditor, setCapEditor] = useState<{ month: string; cap: BudgetMonthCapRow | null } | null>(null);
  const [weeklyEditor, setWeeklyEditor] = useState<{ month: string; start: string; end: string } | null>(null);
  const [savingsRequest, setSavingsRequest] = useState<{ month: string; scope: string; checkedAfter: number } | null>(null);
  const [purchaseMonth, setPurchaseMonth] = useState<string | null>(null);
  const weeklyTrigger = useRef<View>(null);
  const capTrigger = useRef<View>(null);
  const categoryLimitTrigger = useRef<View>(null);
  const savingsTrigger = useRef<View>(null);
  const outsideTrigger = useRef<View>(null);
  const retrySpendingTrigger = useRef<View>(null);
  const retrySpendingScope = useRef<object | null>(null);
  const [retrySpendingFocus, setRetrySpendingFocus] = useState<object | null>(null);
  const budgetHeading = useRef<Text>(null);
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const onTargetFocus = useCallback((node: View, stillSelected: () => boolean) => {
    const focusTarget = () => { if (stillSelected()) AccessibilityInfo.sendAccessibilityEvent(node, 'focus'); };
    if (!scrollContent.current) { focusTarget(); return; }
    node.measureLayout(scrollContent.current, (_x, y) => {
      if (!stillSelected()) return;
      scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
      requestAnimationFrame(focusTarget);
    }, focusTarget);
  }, []);
  const planOffset = useRef(0);
  const targetHeading = useRef<Text>(null);
  const toolsSectionId = useId();
  const toolsOffset = useRef(0);
  const toolsHeading = useRef<Text>(null);
  const carryRequest = useRef(false);
  const activeCarryReview = useRef<PlanEditor['carryReview']>(undefined);
  const carryFocusScope = useRef<object | null>(null);
  const { request: requestCarryFocus, target: carryFocusTarget, captureOrigin, cancel: cancelCarryFocus } =
    useInlineFocus<'review' | 'opener'>();
  const carryVisible = focused && calendarReady;
  // A save can settle after leaving and returning to the same retained editor.
  useLayoutEffect(() => {
    if (!carryVisible) return;
    carryFocusScope.current = {};
    return () => {
      carryFocusScope.current = null;
      cancelCarryFocus();
    };
  }, [carryVisible, cancelCarryFocus]);
  const limitInput = useRef<TextInput>(null);
  const limitInputId = useId();
  const latestLimit = useRef<Text>(null);
  const latestLimitId = useId();
  const { handoff, didDismiss, dismissing } = useBudgetDialogHandoff();

  // A browser history entry or household date change can arrive while a dialog
  // is open. Keep the displayed month and its month-keyed drafts together.
  const editing = Boolean(editor || inactiveRemoval || picker || targetEditor || capEditor || copyMonth || resetMonth ||
    weeklyEditor || savingsRequest || menu || dismissing || childDraftOpen);
  const month = editing ? retainedMonth : requestedMonth;
  const selectedTargetId = selectedTarget?.month === month ? selectedTarget.id : undefined;
  const resetMonthView = useCallback(() => {
    setNotice(null);
    setExpandedId(null);
    setFilter('all');
    setShowOutside(false);
    setTargetView('month');
    setReminderError(undefined);
  }, []);
  if (month !== retainedMonth) {
    setRetainedMonth(month);
    resetMonthView();
    if (selectedTarget?.month !== month) setSelectedTarget(undefined);
  }

  const purchaseExpanded = purchaseMonth === month && month === currentMonth;
  const viewerId = session?.user.id;
  const savingsScope = viewerId && profile.data?.id === viewerId && householdId ? `${viewerId}:${householdId}` : null;
  const canPreviewSavings = Boolean(savingsScope && month >= currentMonth);
  const openSavings = focused && canPreviewSavings && savingsRequest?.scope === savingsScope && savingsRequest.month === month
    ? savingsRequest : null;
  useEffect(() => {
    if (savingsRequest && !openSavings) setSavingsRequest(null);
  }, [openSavings, savingsRequest]);
  useEffect(() => {
    if (!online) setSavingsRequest((request) => request ? { ...request, checkedAfter: Date.now() } : null);
  }, [online]);
  // A posted expense, refund, or plan change can arrive during even a brief
  // interruption, while every cached input is still inside its stale time.
  const currentMonthRefresh = focused && month === currentMonth ? {
    refetchOnMount: 'always', refetchOnReconnect: 'always', refetchOnWindowFocus: 'always',
  } as const : undefined;
  const categoryOptions = categoryTreeQuery(client);
  const capOptions = budgetMonthCapQuery(client, householdId, month);
  const targetOptions = budgetIrregularTargetsQuery(client, householdId);
  const planOptions = budgetPlansQuery(client, month, householdId);
  const spendingKey = [...queryKeys.budgetSpending(month), today, householdId];
  const categories = useQuery({ ...categoryOptions, ...currentMonthRefresh, enabled: calendarReady });
  const monthCap = useQuery({ ...capOptions, ...currentMonthRefresh, enabled: calendarReady });
  const targets = useQuery({ ...targetOptions, ...currentMonthRefresh, enabled: calendarReady });
  const targetAccessReady = focused && online && mfaStatus === 'ready' && !!viewerId && calendarReady && profile.data.id === viewerId;
  const plans = useQuery({ ...planOptions, ...currentMonthRefresh, enabled: calendarReady });
  const spending = useQuery({
    queryKey: spendingKey,
    queryFn: () => fetchBudgetSpending(client, month, today, 'personal', householdId),
    ...currentMonthRefresh,
    enabled: calendarReady,
  });
  const editingMonth = editor?.month ?? month;
  const historyEnd = shiftBudgetMonth(editingMonth < currentMonth ? editingMonth : currentMonth, -1);
  const history = useQuery({
    queryKey: ['budget', 'history', historyEnd, householdId],
    enabled: calendarReady && (!!editor || (picker !== null && picker !== 'irregular')),
    queryFn: () => fetchBudgetSuggestions(client, historyEnd, householdId),
    staleTime: 5 * 60 * 1000,
  });

  const householdGroups = useMemo(() => (categories.data ?? []).filter((group) =>
    group.household_id === householdId), [categories.data, householdId]);
  const eligibleGroups = useMemo(() => householdGroups
    .map((group) => ({
      ...group,
      categories: group.categories.filter((category) => isBudgetCategory(category, group.type)),
    }))
    .filter((group) => group.categories.length > 0), [householdGroups]);
  const budgetCategories = useMemo(() => new Map(eligibleGroups.flatMap(
    (group) => group.categories.map((category) => [category.id, category] as const),
  )), [eligibleGroups]);
  const eligibleIds = useMemo(() => new Set(budgetCategories.keys()), [budgetCategories]);
  const categoryById = useMemo(() => new Map(householdGroups.flatMap(
    (group) => group.categories.map((category) => [category.id, category] as const),
  )), [householdGroups]);

  const monthlyPlan = useMemo(() => ({
    month, eligible: eligibleIds, capCents: monthCap.data?.cap_cents ?? null,
    plans: plans.data ?? [], targets: targets.data ?? [],
  }), [month, eligibleIds, monthCap.data, plans.data, targets.data]);
  const summary = useMemo(() => monthlyBudget({
    ...monthlyPlan, activity: spending.data?.rows ?? [],
  }), [monthlyPlan, spending.data]);
  const plannedRoomCents = useMemo(() => month === currentMonth
    ? monthlyBudget({ ...monthlyPlan, activity: [] })?.room?.remainingCents ?? null : null,
  [currentMonth, month, monthlyPlan]);
  const planByCategory = summary?.limits ?? new Map((plans.data ?? []).filter((plan) =>
    plan.month === month && eligibleIds.has(plan.category_id)).map((plan) => [plan.category_id, plan]));
  const activeTargets = summary?.active ?? new Map((targets.data ?? []).filter((target) =>
    target.start_month <= month && target.due_month >= month && eligibleIds.has(target.category_id)).map((target) => [target.category_id, target]));
  const groupedRows = eligibleGroups.map((group) => ({
    ...group,
    rows: group.categories.flatMap((category) => {
      const row = summary?.rows.get(category.id);
      return row ? [{ category, ...row }] : [];
    }),
  })).filter((group) => group.rows.length > 0);
  const allRows = groupedRows.flatMap((group) => group.rows);
  const shownGroups = groupedRows.map((group) => ({
    ...group, rows: group.rows.filter(({ bucket }) => filter === 'all' || filter === bucket),
  })).filter(({ rows }) => rows.length > 0);
  const plannedRows = allRows.filter((row) => row.plan);
  const outsidePlan = (spending.data?.rows ?? []).filter((row) => !eligibleIds.has(row.id));
  const outsideActivity = [
    outsidePlan.some(({ id }) => id === 'uncategorized') && 'uncategorized transactions',
    outsidePlan.some(({ id }) => id !== 'uncategorized') && 'activity in excluded categories',
  ].filter(Boolean).join(' and ');
  const legacyPlans = (plans.data ?? []).filter((plan) => !eligibleIds.has(plan.category_id));
  const historicalSuggestions = spending.isError ? undefined : history.data;
  const availableCategories = eligibleGroups.map(({ id, name, categories: choices }) => ({
    id, name,
    choices: choices.map((category) => ({ category, limit: planByCategory.get(category.id)?.planned_cents,
      suggestion: historicalSuggestions?.get(category.id) })),
  }));

  const refreshPlans = (targetMonth: string) => queryClient.invalidateQueries({ queryKey: queryKeys.budgetPlans(targetMonth) });
  function showLimitError(error: Error, targetMonth: string) {
    if (error.message === LIMIT_CHANGED) {
      setEditor((value) => value ? { ...value, error: undefined, revision: 'stale' } : null);
      void refreshPlans(targetMonth);
    } else setEditor((value) => value ? { ...value, error: error.message } : null);
  }

  const save = useMutation({
    mutationFn: (input: Parameters<typeof saveBudgetPlan>[1]) => {
      requireCalendar();
      return saveBudgetPlan(client, input);
    },
    onSuccess: async (_, input) => {
      await refreshPlans(input.month);
      setEditor(null);
      setNotice({ month: input.month, message: 'Limit saved.' });
    },
    onError: (error, input) => showLimitError(error, input.month),
  });
  const remove = useMutation({
    mutationFn: ({ id, updatedAt }: { id: string; month: string; updatedAt: string }) => {
      requireCalendar();
      return deleteBudgetPlan(client, id, updatedAt);
    },
    onSuccess: async (_, input) => {
      await refreshPlans(input.month);
      setEditor(null);
      setInactiveRemoval(null);
      setNotice({ month: input.month, message: 'Limit removed.' });
    },
    onError: (error, input) => {
      if (editor) {
        showLimitError(error, input.month);
        return;
      }
      setInactiveRemoval(null);
      if (error.message === LIMIT_CHANGED) {
        setNotice({ month: input.month, message: 'This limit changed. Review the latest limits before removing it.' });
        void refreshPlans(input.month);
      } else setNotice({ month: input.month, message: error.message });
    },
  });
  const carryReview = editor?.carryReview;
  activeCarryReview.current = carryVisible ? carryReview : undefined;
  const changing = save.isPending || remove.isPending || carryReview?.busy === true;
  const needsLatestLimit = editor?.revision === 'stale' || editor?.revision === 'loading';
  const limitBusy = changing || editor?.revision === 'loading';
  const editedAmount = editor ? parseBudgetAmount(decimalFormAmount(editor.draft) ?? '') : null;
  const limitDirty = editor !== null && (hasBudgetAmountDraft(editor.draft, editedAmount, editor.plan?.planned_cents) ||
    editor.bucket !== (editor.plan?.bucket_type ?? editor.initialBucket));

  const goToMonth = useCallback((next: string) => {
    const selected = budgetMonthFromLink(next);
    if (selected) navigation.setParams({ month: selected === currentMonth ? undefined : selected.slice(0, 7) });
  }, [currentMonth, navigation]);

  function editPlan(category: CategoryRow, plan?: BudgetCategoryPlanRow, preferred?: MonthlyBudgetBucket) {
    if (editor || capEditor) return;
    const active = activeTargets.get(category.id);
    setNotice(null);
    if (active && !plan && !preferred) {
      setTargetEditor({ month, category, target: active });
      return;
    }
    const bucket = plan?.bucket_type ?? preferred ?? 'flexible';
    setEditor((current) => current ?? { month, category, plan, draft: plan ? formatBudgetAmount(plan.planned_cents) : '',
      bucket, initialBucket: bucket });
  }

  function openTarget(target: BudgetIrregularTargetRow) {
    const category = categoryById.get(target.category_id);
    if (category) setTargetEditor({ month, category, target });
  }

  function focusBudgetSection(heading: Text | null, offset: number) {
    if (!heading) return;
    scroll.current?.scrollTo({ y: Math.max(0, offset - 12), animated: false });
    if (Platform.OS === 'web') {
      if (heading instanceof HTMLElement && heading.isConnected) heading.focus({ preventScroll: true });
    } else AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
  }

  function openUpcomingTargets() {
    setPanel('targets');
    setTargetView('upcoming');
    setSelectedTarget(undefined);
    requestAnimationFrame(() => focusBudgetSection(targetHeading.current, planOffset.current));
  }

  const openTargetMonth = useCallback((next: string, target: BudgetIrregularTargetRow) => {
    goToMonth(next);
    setPanel('targets');
    setTargetView('month');
    setSelectedTarget({ id: target.id, month: next });
  }, [goToMonth]);

  const budgetBusy = Boolean(changing || editing);
  const clearReminderParams = useCallback(() => navigation.setParams({
    fromBudgetAlert: undefined, targetId: undefined, categoryId: undefined, dueOn: undefined, fromOverview: undefined,
  }), [navigation]);
  const openReminderTarget = useCallback((target: BudgetIrregularTargetRow) => {
    openTargetMonth(target.due_month, target);
    setReminderFocus((value) => value + 1);
  }, [openTargetMonth]);
  useBudgetReminderHandoff({
    requested: hasReminderLink, link: reminderLink, focused, accessReady: targetAccessReady,
    profileError: profile.isError, blocked: budgetBusy, hasChildDraft, viewerId, householdId,
    readProfile: profile.refetch, readCategories: categories.refetch, readTargets: targets.refetch,
    open: openReminderTarget, clear: clearReminderParams, report: setReminderError,
  });

  function submitPlan() {
    if (!editor || limitBusy || needsLatestLimit || editor.carryReview || carryRequest.current) return;
    const plannedCents = editedAmount;
    if (plannedCents === null) {
      setEditor({ ...editor, error: 'Enter a dollar amount with up to two decimal places.' });
      limitInput.current?.focus();
      return;
    }
    if (plannedCents === editor.plan?.planned_cents && editor.bucket === (editor.plan.bucket_type ?? 'flexible')) {
      setEditor(null);
      return;
    }
    save.mutate({
      categoryId: editor.category.id, householdId: profile.data.household_id, month: editor.month,
      plannedCents, bucketType: editor.bucket, expectedPlan: editor.plan ?? null,
    });
  }

  function removeLimit() {
    if (!editor?.plan || limitBusy || needsLatestLimit || editor.carryReview || carryRequest.current) return;
    remove.mutate({ id: editor.plan.id, month: editor.month, updatedAt: editor.plan.updated_at });
  }

  function reviewCarryForward() {
    if (!editor || !carryFocusScope.current || limitBusy || carryRequest.current || !isCurrentSession()) return;
    const category = budgetCategories.get(editor.category.id);
    if (!category) return;
    requestCarryFocus('review');
    setEditor((current) => current === editor
      ? { ...current, category, carryReview: { checkingRequired: false, busy: false }, carryNotice: undefined } : current);
  }

  function closeCarryForward() {
    if (!carryReview || !carryFocusScope.current || activeCarryReview.current !== carryReview || carryRequest.current) return;
    activeCarryReview.current = undefined;
    requestCarryFocus('opener');
    setEditor((current) => current?.carryReview === carryReview ? { ...current, carryReview: undefined } : current);
  }

  async function confirmCarryForward() {
    const focusScope = carryFocusScope.current;
    if (!editor || !carryReview || !focusScope || activeCarryReview.current !== carryReview || limitBusy ||
        carryRequest.current || !online || !isCurrentSession()) return;
    const origin = captureOrigin();
    const { category } = editor;
    const request = { ...carryReview, busy: true };
    const options = categoryTreeQuery(client);
    const enabled = !category.rollover_enabled;
    carryRequest.current = true;
    activeCarryReview.current = request;
    setEditor((current) => current?.carryReview === carryReview ? { ...current, carryReview: request } : current);
    function focusCarryResult(target: 'review' | 'opener') {
      if (carryFocusScope.current === focusScope && activeCarryReview.current === request && isCurrentSession()) {
        requestCarryFocus(target, origin);
      }
    }
    try {
      requireCalendar();
      const result = await withRequestDeadline(async (signal) => {
        if (!request.checkingRequired) {
          return updateCategory(client, category.id, { rollover_enabled: enabled }, category.updated_at, signal);
        }
        const groups = await queryClient.fetchQuery({ ...options, staleTime: 0, retry: false, networkMode: 'always' });
        return groups.filter((group) => group.household_id === householdId).flatMap((group) =>
          group.categories.filter((item) => item.id === category.id && isBudgetCategory(item, group.type)),
        )[0];
      }, 'Could not confirm carry-forward.');
      if (!isCurrentSession()) throw new Error('The active session changed.');
      requireCalendar();
      if (!result || result.id !== category.id || result.household_id !== householdId ||
          (!request.checkingRequired && result.rollover_enabled !== enabled)) throw new Error('The category changed.');
      focusCarryResult('opener');
      setEditor((current) => current?.carryReview === request ? {
        ...current, category: result, carryReview: undefined,
        carryNotice: result.rollover_enabled ? 'Carry-forward is on.' : 'Carry-forward is off.',
      } : current);
      if (!request.checkingRequired) {
        queryClient.setQueryData(options.queryKey, (tree) => tree?.map((group) => ({
          ...group, categories: group.categories.map((item) => item.id === result.id ? result : item),
        })));
      }
    } catch {
      focusCarryResult('review');
      setEditor((current) => current?.carryReview === request ? {
        ...current, carryReview: { checkingRequired: true, busy: false },
      } : current);
    } finally {
      carryRequest.current = false;
      if (!request.checkingRequired && isCurrentSession()) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
      }
    }
  }

  async function loadLatestLimit() {
    if (editor?.revision !== 'stale' || limitBusy || !online) return;
    const request: PlanEditor = { ...editor, revision: 'loading', error: undefined };
    setEditor(request);
    try {
      requireCalendar();
      const rows = await queryClient.fetchQuery({
        ...budgetPlansQuery(client, request.month, householdId), staleTime: 0, retry: false, networkMode: 'always',
      });
      requireCalendar();
      const plan = rows.find((row) => row.category_id === request.category.id);
      const unchangedAmount = request.plan?.planned_cents === parseBudgetAmount(decimalFormAmount(request.draft) ?? '');
      const unchangedType = request.plan?.bucket_type === request.bucket;
      const draft = plan && unchangedAmount ? formatBudgetAmount(plan.planned_cents) : request.draft;
      const bucket = plan && unchangedType ? plan.bucket_type : request.bucket;
      setEditor((value) => value === request ? { ...value, plan, draft, bucket, revision: 'reviewed' } : value);
    } catch {
      setEditor((value) => value === request ? { ...value, revision: 'stale', error: 'Could not load the latest limit. Try again.' } : value);
    }
  }

  const loading = categories.isPending || plans.isPending || spending.isPending;
  const waitingForConnection = [profile, categories, plans, spending].some((query) => query.isPending && query.isPaused);
  const error = categories.error ?? plans.error ?? spending.error;
  const ready = !loading && !error;
  const overCount = plannedRows.filter((row) => row.progress.status === 'over').length;
  const suggestion = editor ? historicalSuggestions?.get(editor.category.id) : undefined;

  const partial = !spending.isError && Boolean(spending.data?.truncated);
  const cachedActivity = !online || spending.isPaused;
  const cachedCategories = !online || categories.isPaused;
  const categoryDataIncomplete = partial || cachedActivity || plans.isPaused || categories.isPaused;
  const emptyCategoryMessage = filter !== 'all'
    ? categoryDataIncomplete || (filter === 'irregular' && !targets.isSuccess)
      ? 'No loaded categories match this type.' : 'No categories match this type this month.'
    : categoryDataIncomplete ? 'No limits or posted activity are loaded for categories included in Budget.'
      : 'No limits or posted activity in categories included in Budget this month.';
  const loadingRoom = monthCap.isPending || targets.isPending;
  const flex = loadingRoom || monthCap.error || targets.error || partial || cachedActivity ||
    monthCap.isPaused || targets.isPaused || plans.isPaused || categories.isPaused || profile.isPaused ? null : summary?.room;
  const headline = flex ? summary?.headline ?? null : null;
  const dailyAllowance = month === currentMonth && headline && flex
    ? budgetDailyAllowance(month, today, flex.remainingCents, plannedRoomCents) : null;
  const incomplete = !loadingRoom && (!flex || (!headline && (plannedRows.length > 0 || !!monthCap.data)));
  const budgetReads = [profile, categories, plans, spending, monthCap, targets];
  const checkingPurchaseBudget = budgetReads.some((query) => query.isFetching || query.isPending);
  const budgetReadSettled = (query: typeof budgetReads[number]) =>
    query.isSuccess && !query.isPlaceholderData && !query.isPaused && !query.isFetching &&
    query.dataUpdatedAt > 0 && (query.isFetchedAfterMount || !query.isStale);
  // The room explanation and purchase preview require an observed, settled read.
  const verifiedBudgetActivity = targetAccessReady && spending.data?.truncated === false &&
    budgetReads.every(budgetReadSettled)
    ? spending.data.rows : null;
  const purchaseBudget = month === currentMonth && summary?.room && verifiedBudgetActivity
    ? { ...monthlyPlan, activity: verifiedBudgetActivity } : null;
  let activityBreakdown;
  if (headline && summary && verifiedBudgetActivity && month <= currentMonth) {
    let withoutLimits = 0n;
    for (const row of summary.rows.values()) {
      if (row.bucket === 'flexible' && !row.plan) withoutLimits += BigInt(row.progress.spentCents);
    }
    const withoutLimitsCents = Number(withoutLimits);
    activityBreakdown = {
      uncategorizedCents: verifiedBudgetActivity.find((row) => row.id === 'uncategorized')?.amountCents ?? 0,
      withoutLimitsCents: Number.isSafeInteger(withoutLimitsCents) ? withoutLimitsCents : null,
    };
  }
  function checkPurchaseCash(amountCents: number) {
    if (!purchaseBudget || !session || !credentialScope || !onlineManager.isOnline() ||
        tryToIsoDateInTimeZone(new Date(), profile.data.timezone) !== today) return;
    try { requireCalendar(); } catch { return; }
    if (stageBudgetPurchase(credentialScope, { userId: session.user.id, householdId, today, timezone: profile.data.timezone,
      currency: BUDGET_CURRENCY }, amountCents)) {
      router.navigate({ pathname: '/(tabs)/plan', params: { section: 'cashflow' } });
    }
  }
  const purchaseUnavailable = !online ? 'Reconnect to check this month’s budget.'
    : partial ? 'Posted activity is incomplete for this month.'
      : checkingPurchaseBudget ? 'Checking this month’s budget…' : 'This preview needs a current budget and posted activity.';
  const purchaseCategories = useMemo(() => eligibleGroups.flatMap(({ name: group, categories }) =>
    categories.map(({ id, name }) => ({ id, name, group })))
    .sort((a, b) => a.name.localeCompare(b.name) || a.group.localeCompare(b.group)), [eligibleGroups]);
  const starter = showBudgetStarter(budgetReads, {
    verified: Boolean(targetAccessReady && summary && summary.room),
    currentMonth: month === currentMonth,
    partialActivity: partial,
    hasLimits: Boolean(monthCap.data || plans.data?.length || summary?.active.size),
  });
  // A settled plan can still be displayed and edited when only spending fails.
  const planReads = [
    [profileQuery(client).queryKey, profile], [categoryOptions.queryKey, categories], [planOptions.queryKey, plans],
    [capOptions.queryKey, monthCap], [targetOptions.queryKey, targets],
  ] as const;
  function recoveryPlanIsCurrent() {
    return planReads.every(([key, read]) => {
      const current = queryClient.getQueryState(key);
      return current?.status === 'success' && current.fetchStatus === 'idle' && !current.isInvalidated &&
        current.data === read.data && current.dataUpdatedAt === read.dataUpdatedAt;
    });
  }
  const spendingErrorCode = (spending.error as (Error & { code?: string }) | null)?.code;
  const spendingAccessFailed = spendingErrorCode !== undefined &&
    ['42501', 'insufficient_aal', 'PGRST301', 'PGRST302', 'PGRST303', 'PT401', 'PT403'].includes(spendingErrorCode);
  const canPlanWithoutSpending = targetAccessReady && month === currentMonth &&
    spending.isError && spending.isFetchedAfterMount && !spending.isFetching && !spending.isPaused &&
    !spending.isPlaceholderData && !spendingAccessFailed && isCurrentSession() &&
    planReads.every(([, read]) => budgetReadSettled(read)) && recoveryPlanIsCurrent();
  const firstLimitWithoutSpending = canPlanWithoutSpending && monthCap.data === null && plans.data?.length === 0 && activeTargets.size === 0;
  const savedCap = canPlanWithoutSpending && monthCap.data?.household_id === householdId && monthCap.data.month === month
    ? monthCap.data : null;
  const savedLimits = canPlanWithoutSpending ? (plans.data ?? []).flatMap((plan) => {
    const category = budgetCategories.get(plan.category_id);
    return category && plan.household_id === householdId && plan.month === month && Number.isSafeInteger(plan.planned_cents)
      ? [{ plan, category }] : [];
  }).sort((a, b) => a.category.name.localeCompare(b.category.name)) : [];
  const recoveryScope = canPlanWithoutSpending && !budgetBusy ? `${savingsScope}:${month}:${today}` : null;
  const latestRecoveryScope = useRef(recoveryScope);
  latestRecoveryScope.current = recoveryScope;
  const canOpenPlanWithoutSpending = useCallback(() => {
    if (!recoveryScope || latestRecoveryScope.current !== recoveryScope || !readOnline() || !isCurrentSession() ||
        tryToIsoDateInTimeZone(new Date(), profile.data.timezone) !== today) return false;
    try { requireCalendar(); } catch { return false; }
    const activity = queryClient.getQueryState(spendingKey);
    return activity?.status === 'error' && activity.fetchStatus === 'idle' && activity.error === spending.error &&
      recoveryPlanIsCurrent();
  }, [isCurrentSession, profile.data.timezone, queryClient, recoveryPlanIsCurrent, recoveryScope, requireCalendar,
    spending.error, spendingKey, today]);
  // A retry can remove its focused button while React Query checks spending.
  useLayoutEffect(() => {
    retrySpendingScope.current = targetAccessReady ? {} : null;
    return () => { retrySpendingScope.current = null; };
  }, [month, savingsScope, sessionScope, targetAccessReady, today]);
  useLayoutEffect(() => {
    if (!retrySpendingFocus) return;
    if (retrySpendingFocus !== retrySpendingScope.current || spendingAccessFailed || !isCurrentSession()) {
      setRetrySpendingFocus(null);
      return;
    }
    if (spending.isFetching || (spending.isPending && !spending.isPaused)) return;
    setRetrySpendingFocus(null);
    focusReturnedControl({ opener: retrySpendingTrigger.current, fallback: () => budgetHeading.current }, document);
  }, [isCurrentSession, retrySpendingFocus, spending.isFetching, spending.isPaused, spending.isPending, spendingAccessFailed]);

  async function retrySpending() {
    if (!canOpenPlanWithoutSpending()) return;
    const scope = retrySpendingScope.current;
    const opener = retrySpendingTrigger.current;
    const restoreFocus = opener !== null && Platform.OS === 'web' && typeof document !== 'undefined' &&
      (opener as unknown) === document.activeElement;
    await spending.refetch({ cancelRefetch: false });
    if (scope && restoreFocus && scope === retrySpendingScope.current && isCurrentSession()) {
      setRetrySpendingFocus(scope);
    }
  }

  const checkingStarter = openingStarter && online && budgetReads.some((read) => !read.isPaused && (read.isPending || read.isFetching));
  useEffect(() => {
    if (!openingOverview || !focused || !calendarReady || budgetBusy || checkingStarter) return;
    setPanel('categories');
    setSelectedTarget(undefined);
    resetMonthView();
    navigation.setParams({ fromOverview: undefined, month: undefined });
    if (openingStarter && (starter || (firstLimitWithoutSpending && canOpenPlanWithoutSpending()))) setCapEditor({ month: currentMonth, cap: null });
  }, [openingOverview, openingStarter, focused, calendarReady, budgetBusy, checkingStarter, starter, firstLimitWithoutSpending, canOpenPlanWithoutSpending,
    currentMonth, navigation, resetMonthView]);
  const currencyScope = targetAccessReady && spending.isSuccess && !spending.isFetching && !spending.isPaused
    ? spending.data : undefined;
  const reportCurrencies = [...new Set([...(currencyScope?.accountCurrencies ?? []), ...(currencyScope?.otherCurrencies ?? [])])]
    .filter((code) => code !== BUDGET_CURRENCY).sort();
  const roomVerified = online && openSavings && budgetReads.every((query) => query.isSuccess && !query.isPaused &&
    !query.isFetching && query.dataUpdatedAt >= openSavings.checkedAfter);
  const savingsRoom: BudgetSavingsRoom = budgetReads.some((query) => query.isFetching && !query.isPaused)
    ? { status: 'checking' }
    : !roomVerified || partial || !flex ? { status: 'unavailable' }
      : flex.remainingCents === null ? { status: 'no-limit' } : { status: 'ready', cents: flex.remainingCents };
  const weeklyActivity = useMemo(() => summary && !partial && targets.isSuccess && spending.isSuccess
    ? flexibleBudgetActivity(spending.data.rows, summary.rows) : null, [partial, spending.data, spending.isSuccess, summary, targets.isSuccess]);
  const postedTransactions = useMemo(() => budgetPostedTransactions(spending.data?.rows ?? [], eligibleIds), [eligibleIds, spending.data]);
  const weeks = useMemo(() => weeklyActivity && flex
    ? weeklyBudgetPace(month, today, flexiblePaceLimit(flex), weeklyActivity) : null,
  [flex, month, today, weeklyActivity]);
  const canPlanWeekly = ready && !!flex && monthCap.isSuccess && weeks !== null;
  const addLimit = () => {
    if (editor || capEditor) return;
    setPanel('categories');
    if (filter === 'irregular') setFilter('all');
    setPicker(filter === 'fixed' ? 'fixed' : 'flexible');
  };
  const reportRange = budgetMonthRange(month);
  const openCurrencyReport = (currency: string) => router.navigate({ pathname: '/(tabs)/reports', params: {
    currency, reportStart: reportRange.start, reportEnd: today < reportRange.end ? today : reportRange.end,
  } });
  const capAction = () => {
    if (editor || capEditor || monthCap.isPending) return;
    if (monthCap.isError) { void monthCap.refetch(); return; }
    setCapEditor({ month, cap: monthCap.data ?? null });
  };

  function checkSavingsRoom() {
    if (!calendarReady || !savingsScope || !canPreviewSavings) return;
    setSavingsRequest({ month, scope: savingsScope, checkedAfter: Date.now() });
    void Promise.all(budgetReads.map((query) => query.refetch({ cancelRefetch: false })));
  }

  function closeWeeklyEditor() {
    setWeeklyEditor(null);
    requestAnimationFrame(() => {
      const trigger = weeklyTrigger.current;
      if (!trigger) return;
      if (Platform.OS === 'web') {
        if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.closest('[inert],[aria-hidden="true"]')) {
          trigger.focus({ preventScroll: true });
        }
      } else AccessibilityInfo.sendAccessibilityEvent(trigger, 'focus');
    });
  }

  const weeklyPace = (
    <BudgetWeeklyPace key={month} today={today} weeks={weeks} compact={!isLarge} canPlan={canPlanWeekly && !changing}
      monthlyRemainingCents={flex?.remainingCents ?? null}
      trigger={weeklyTrigger} openTarget={({ start, end }) => setWeeklyEditor({ month, start, end })} />
  );
  const categoryLimitDialog = editor !== null || (picker !== null && picker !== 'irregular');
  const planNotice = notice?.month === month ? (
    <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-medium text-mint-800 dark:text-mint-200">{notice.message}</Text>
  ) : null;
  const dialogFocusFallback = inactiveRemoval ? outsideTrigger : openSavings ? savingsTrigger : weeklyEditor ? weeklyTrigger
    : capEditor ? capTrigger : categoryLimitDialog ? categoryLimitTrigger : undefined;

  return (
    <SafeAreaView edges={Platform.OS === 'web' ? ['top'] : ['top', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView ref={scroll} className="flex-1" contentContainerClassName="pb-16" showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps={panel === 'targets' || purchaseExpanded ? 'handled' : 'never'}
        keyboardDismissMode={purchaseExpanded ? formKeyboardDismissMode(Platform.OS) : undefined}
        automaticallyAdjustKeyboardInsets={purchaseExpanded && Platform.OS === 'ios'}>
        <View ref={scrollContent} collapsable={false} className="w-full max-w-[1272px] self-center gap-3 px-4 pt-4 sm:gap-4 sm:px-7 sm:pt-7 lg:px-9">
          <View className={isCompact ? compactPageRow : 'flex-row flex-wrap items-center justify-between gap-3'}>
            <View className={isCompact ? 'min-w-0 max-w-full grow' : 'min-w-0'}>
              <Text ref={budgetHeading} tabIndex={-1} accessibilityRole="header" aria-level={1}
                className={isCompact ? compactPageTitle : 'text-[30px] font-display web:font-bold leading-9 tracking-[-1.2px] text-ink-900 dark:text-ink-50 sm:text-[36px] sm:leading-[44px]'}>Budget</Text>
              <Text className={muted}>Posted spending · USD</Text>
            </View>
            <ProfileShortcut placement="header" current="budget" />
            <BudgetMonthNavigation month={month} currentMonth={currentMonth} disabled={budgetBusy || profile.isPending}
              onPick={(next) => {
                if (budgetBusy) return;
                setSelectedTarget(undefined);
                resetMonthView();
                goToMonth(next);
              }} />
          </View>

          {reportCurrencies.length > 0 && month <= currentMonth ? (
            <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
              <Text className={muted}>Other currencies in Reports</Text>
              {reportCurrencies.map((currency) => <Pressable key={currency} accessibilityRole="button"
                accessibilityLabel={`Open ${currency} report`} onPress={() => openCurrencyReport(currency)}
                className={`min-h-11 justify-center rounded-lg px-2.5 hover:bg-ink-100 dark:hover:bg-ink-800 ${focus}`}>
                <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">{currency} report</Text>
              </Pressable>)}
            </View>
          ) : null}

          {reminderError ? <ErrorNotice message={reminderError} /> : null}
          {hasReminderLink && reminderLink ? (
            <Text accessibilityLiveRegion="polite" className={muted}>{budgetBusy
              ? 'Close the open Budget editor to view this reminder.'
              : online ? 'Checking access to the Budget target…' : 'Reconnect to open this Budget reminder.'}</Text>
          ) : null}

          {waitingForConnection ? <ErrorNotice message="Waiting for a connection to load this month’s budget." />
            : loading ? <Skeleton className="h-52" rounded="2xl" /> : null}
          {error && !canPlanWithoutSpending ? <ErrorNotice message={categories.error || plans.error
            ? 'Could not load category limits.' : 'Could not load posted spending for this month.'} onRetry={() => {
            void Promise.all(budgetReads.map((read) => read.refetch()));
          }} /> : null}
          {canPlanWithoutSpending ? (
            <>
              {planNotice}
              <Card className="gap-3 p-4 sm:p-5">
                <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold text-ink-900 dark:text-ink-50">
                  {firstLimitWithoutSpending ? 'Start with one limit' : 'This month’s limits'}
                </Text>
                <Text accessibilityLiveRegion="polite" aria-live="polite" className={muted}>
                  {firstLimitWithoutSpending ? 'Posted spending couldn’t load. You can still set a limit for this month.'
                    : 'Posted spending couldn’t load. Spending totals and remaining amounts are unavailable.'}
                </Text>
                {savedCap ? (
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <Text className="min-w-0 grow basis-36 font-medium text-ink-900 dark:text-ink-50">Monthly cap · {formatMoney(savedCap.cap_cents)}</Text>
                    <Button ref={capTrigger} label="Edit monthly cap" variant="secondary" disabled={budgetBusy}
                      onPress={() => { if (canOpenPlanWithoutSpending()) capAction(); }} />
                  </View>
                ) : null}
                {savedLimits.map(({ plan, category }) => (
                  <View key={plan.id} className="flex-row flex-wrap items-center justify-between gap-2">
                    <Text className="min-w-0 grow basis-36 font-medium text-ink-900 dark:text-ink-50">{category.name} · {formatMoney(plan.planned_cents)}</Text>
                    <Button label="Edit limit" accessibilityLabel={`Edit ${category.name} limit`} variant="secondary" disabled={budgetBusy}
                      onPress={() => { if (canOpenPlanWithoutSpending()) editPlan(category, plan); }} />
                  </View>
                ))}
                <View className="flex-row flex-wrap gap-2">
                  {monthCap.data === null ? <Button ref={capTrigger} label="Set monthly cap" disabled={budgetBusy}
                    onPress={() => { if (canOpenPlanWithoutSpending()) capAction(); }} /> : null}
                  {eligibleIds.size > savedLimits.length ? <Button ref={categoryLimitTrigger} label="Add a category limit" variant="secondary" disabled={budgetBusy}
                    onPress={() => { if (canOpenPlanWithoutSpending()) addLimit(); }} /> : null}
                  <Button ref={retrySpendingTrigger} label="Retry spending" variant="ghost" disabled={budgetBusy}
                    onPress={() => { void retrySpending(); }} />
                </View>
              </Card>
            </>
          ) : null}
          {ready && !summary ? (
            <Card className="items-start gap-3 p-4 sm:p-5">
              <ErrorNotice message="This month’s amounts exceed the supported budget range." />
              <Button ref={categoryLimitTrigger} label="Review category limits" variant="secondary"
                disabled={eligibleIds.size === 0 || changing} onPress={addLimit} />
              <Button label="Review monthly cap" variant="ghost" disabled={monthCap.isPending} onPress={capAction} />
              {month <= currentMonth ? <Button label="Open USD report" variant="ghost" onPress={() => openCurrencyReport(BUDGET_CURRENCY)} /> : null}
            </Card>
          ) : null}
          {categories.isSuccess && ready && summary ? <BudgetSummary key={`summary:${month}`} summary={headline} room={flex ?? null} cap={summary.cap} limits={summary.total}
            allowance={dailyAllowance} activityBreakdown={activityBreakdown}
            unplannedCents={summary.unplannedCents} overCount={overCount}
            incomplete={incomplete} partialActivity={partial} cachedActivity={cachedActivity} loadingRoom={loadingRoom} capLoading={monthCap.isPending}
            capError={monthCap.isError} onCap={capAction} capTrigger={capTrigger}
            canAdd={eligibleIds.size > 0 && !changing} onAdd={addLimit} categoryLimitTrigger={categoryLimitTrigger}
            transactions={postedTransactions} starter={starter}
            future={month > currentMonth} postedThrough={month === currentMonth && !cachedActivity ? formatShortDate(today) : undefined} /> : null}
          {!canPlanWithoutSpending && (isCompact ? ['plan', 'tools'] : ['tools', 'plan']).map((section) => section === 'tools' ? (
            <BudgetTools key={`purchase:${currentMonth}`} visible={month === currentMonth} expanded={purchaseExpanded}
              categories={purchaseCategories} budget={purchaseBudget} today={today} unavailable={purchaseUnavailable}
              onExpanded={(open) => setPurchaseMonth(open ? currentMonth : null)}
              onCheckCash={purchaseBudget && credentialScope ? checkPurchaseCash : undefined}
              onTargets={categories.isSuccess ? openUpcomingTargets : undefined}
              onSavings={categories.isSuccess && ready && canPreviewSavings ? checkSavingsRoom : undefined}
              savingsTrigger={savingsTrigger} section={isCompact ? { id: toolsSectionId, heading: toolsHeading,
                onLayout: ({ nativeEvent }) => { toolsOffset.current = nativeEvent.layout.y; } } : undefined} />
          ) : categories.isSuccess ? (
            <Fragment key="budget-plan">
              {planNotice}
              {partial ? <Text className={muted}>Posted activity is partial because this month reached the report limit.</Text> : null}
              {targets.isError && panel !== 'targets' ? <ErrorNotice message="Could not load irregular targets."
                onRetry={() => { void targets.refetch(); }} /> : null}

              <View onLayout={({ nativeEvent }) => { planOffset.current = nativeEvent.layout.y; }} className="gap-3 lg:flex-row lg:items-start lg:gap-4">
                <Card key="plan" className="min-w-0 overflow-hidden rounded-[22px] lg:flex-[1.8]">
                  <BudgetPlanToolbar panel={panel} changing={changing}
                    onPanel={(value) => { setPanel(value); setSelectedTarget(undefined); }}
                    filter={CATEGORY_FILTERS.find(({ value }) => filter === value)?.label ?? 'All'}
                    onFilter={groupedRows.length || filter !== 'all' ? () => setMenu('filter') : undefined}
                    tools={isCompact ? { sectionId: toolsSectionId,
                      onPress: () => focusBudgetSection(toolsHeading.current, toolsOffset.current) } : undefined}
                    onOptions={() => setMenu('options')} />

                  {panel === 'tags' && profile.data ? (
                    <BudgetTagPlans key={`${profile.data.id}:${householdId}:${month}`} client={client}
                      householdId={householdId} userId={profile.data.id} month={month} today={today} onDraftChange={onDraftChange} />
                  ) : panel === 'targets' ? (
                    <View className="gap-3 border-t border-ink-100 px-4 pb-4 pt-3 dark:border-ink-800 sm:px-6">
                      <View className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        <Text ref={targetHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
                          className="min-w-[140px] flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">
                          {targetView === 'upcoming' ? 'Upcoming targets' : `${budgetMonthLabel(month)} targets`}
                        </Text>
                        {eligibleIds.size > 0 ? <Button label="New target" variant="secondary" disabled={!targetAccessReady || targets.isPending || targets.isError}
                          onPress={() => setPicker('irregular')} /> : null}
                      </View>
                      <SegmentedControl options={[{ value: 'month', label: 'Selected month' }, { value: 'upcoming', label: 'Upcoming' }]}
                        value={targetView} onChange={(value) => { setTargetView(value); setSelectedTarget(undefined); }} />
                      {targets.isPaused && targets.isPending ? <Text className={muted}>Reconnect to load your targets.</Text>
                        : targets.isPending ? <Skeleton className="h-28" rounded="xl" /> : targets.isError ? (
                        <ErrorNotice message="Could not load irregular targets." onRetry={() => { void targets.refetch(); }} />
                      ) : targetView === 'upcoming' ? (
                        targetAccessReady && !targets.isPaused ? (
                          <BudgetTargetTimeline key={householdId} today={today} targets={targets.data ?? []} categoryById={categoryById}
                            eligibleIds={eligibleIds} onOpenMonth={openTargetMonth} />
                        ) : <Text className={muted}>Reconnect and verify access to view upcoming targets.</Text>
                      ) : (
                        <BudgetIrregularTargets key={`${viewerId}:${householdId}:${month}:${selectedTargetId ?? ''}:${reminderFocus}`} month={month} today={today} targets={targets.data ?? []}
                          client={client} householdId={householdId} userId={viewerId ?? ''}
                          accessReady={targetAccessReady} selectedTargetId={selectedTargetId}
                          categoryById={categoryById} eligibleIds={eligibleIds} onEdit={openTarget}
                          onDraftChange={onDraftChange} onTargetFocus={onTargetFocus} />
                      )}
                    </View>
                  ) : !ready || !summary ? (
                    <Text className={`border-t border-ink-100 p-4 dark:border-ink-800 sm:px-6 ${muted}`}>
                      {waitingForConnection ? 'Reconnect to check this month’s category limits and spending.'
                        : error || !loading ? 'Category amounts are unavailable for this month.' : 'Checking this month’s category limits and spending…'}
                    </Text>
                  ) : (
                    <>
                      {shownGroups.map((group) => {
                        const { spentCents: groupSpent, plannedCents: groupPlanned, hasPlans } = budgetGroupTotals(group.rows.map((row) => ({
                          plannedCents: row.plan ? row.progress.plannedCents : null,
                          spentCents: row.progress.spentCents,
                        })));
                        const hasActivity = group.rows.some(({ entry }) => Boolean(entry));
                        return (
                          <View key={group.id} className="border-t border-ink-100 dark:border-ink-800">
                            <View className="flex-row items-center justify-between gap-2 bg-ink-50 px-4 py-1.5 dark:bg-ink-800/60 sm:px-5 sm:py-2">
                              <Ionicons aria-hidden name="shapes-outline" size={15} color={colors.textMuted} accessible={false} />
                              <View className="min-w-0 flex-1">
                                <Text accessibilityRole="header" aria-level={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{group.name}</Text>
                                {hasPlans ? <Text className="text-xs text-ink-600 dark:text-ink-400">{groupPlanned === null ? 'Limits out of range' : `${formatMoney(groupPlanned)} in limits`}</Text> : null}
                              </View>
                              <View className="max-w-[46%] items-end">
                                {hasActivity ? (
                                  <>
                                    <Money cents={groupSpent === null ? null : Math.abs(groupSpent)} size="sm" />
                                    <Text className="text-xs text-ink-600 dark:text-ink-400">{partial ? 'Partial ' : cachedActivity ? 'Last loaded ' : ''}
                                      {groupSpent !== null && groupSpent < 0 ? 'net credit' : 'net posted'}</Text>
                                  </>
                                ) : <Text className="text-xs text-ink-600 dark:text-ink-400">
                                  {categoryDataIncomplete ? 'No loaded activity' : 'No posted activity'}
                                </Text>}
                              </View>
                            </View>
                            {group.rows.map(({ category, plan, progress, entry, target, irregular, bucket }) => (
                              <BudgetSpendingRow key={category.id} label={category.name}
                                entry={entry} progress={progress} carryForwardCents={plan?.carry_forward_cents}
                                planningHint={irregular && target ? irregular.due
                                  ? `Due this month · ${formatMoney(irregular.commitmentCents)}`
                                  : `Set aside ${formatMoney(irregular.setAsideCents)}`
                                  : plan ? bucket === 'fixed' ? 'Fixed' : 'Flexible' : undefined}
                                partial={partial} cachedActivity={cachedActivity} expanded={expandedId === category.id}
                                onExpand={() => setExpandedId(expandedId === category.id ? null : category.id)}
                                onEdit={() => editPlan(category, plan)}
                                editLabel={!plan && target ? `Edit ${category.name} irregular target` : undefined} />
                            ))}
                          </View>
                        );
                      })}
                      {!shownGroups.length ? (
                        <View className="border-t border-ink-100 dark:border-ink-800">
                          {eligibleIds.size === 0 ? (
                            <EmptyState icon="pie-chart-outline" title={cachedCategories ? 'No budget categories loaded' : 'No categories included in Budget'}
                              message="Include an expense category to set a limit or add an irregular target."
                              action={<Button label="Manage categories" variant="secondary" onPress={() => router.push('/categories')} />} />
                          ) : null}
                          {eligibleIds.size > 0 || filter !== 'all' || outsideActivity ? (
                            <View className="gap-2 p-4 sm:px-6">
                              {eligibleIds.size > 0 ? <Text className={muted}>{emptyCategoryMessage}</Text> : null}
                              {outsideActivity ? <Text className={muted}>Find {outsideActivity} under Outside category limits below.</Text> : null}
                              {filter !== 'all' ? <Button label="Show all types" variant="ghost" className="self-start" onPress={() => setFilter('all')} /> : null}
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                      {outsidePlan.length || legacyPlans.length ? (
                        <View className="border-t border-ink-100 dark:border-ink-800">
                          <Pressable ref={outsideTrigger} accessibilityRole="button" accessibilityState={{ expanded: showOutside }} aria-expanded={showOutside}
                            onPress={() => setShowOutside(!showOutside)}
                            className={`min-h-11 flex-row items-center justify-between gap-3 px-4 py-3 hover:bg-ink-50 dark:hover:bg-ink-800 sm:px-6 ${focus}`}>
                            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Outside category limits</Text>
                            <Ionicons aria-hidden accessible={false} name={showOutside ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
                          </Pressable>
                          {showOutside ? (
                            <>
                              {outsidePlan.map((entry) => (
                                <BudgetSpendingRow key={entry.id} label={entry.label} entry={entry} partial={partial} cachedActivity={cachedActivity}
                                  planningHint={entry.id === 'uncategorized' ? 'Counts toward the cap' : 'Excluded from budget totals'}
                                  expanded={expandedId === entry.id} onExpand={() => setExpandedId(expandedId === entry.id ? null : entry.id)} />
                              ))}
                              {legacyPlans.map((plan) => {
                                const label = categoryById.get(plan.category_id)?.name ?? 'Previous category';
                                return (
                                  <View key={plan.id} className="flex-row items-center gap-3 border-t border-ink-100 px-4 py-2 dark:border-ink-800 sm:px-6">
                                    <View className="min-w-0 flex-1">
                                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                                      <Text className={muted}>Inactive limit · {formatMoney(plan.planned_cents)}</Text>
                                    </View>
                                    <Button label="Remove limit" accessibilityLabel={`Remove inactive limit for ${label}`} variant="ghost" disabled={changing}
                                      onPress={() => setInactiveRemoval({ plan, label })} />
                                  </View>
                                );
                              })}
                            </>
                          ) : null}
                        </View>
                      ) : null}
                    </>
                  )}
                </Card>
                {weeklyPace}
              </View>
            </Fragment>
          ) : null)}
        </View>
      </ScrollView>

      {menu || picker || editor || inactiveRemoval || targetEditor || copyMonth || resetMonth || capEditor || weeklyEditor || openSavings ? (
        <DialogFocusReturn fallback={dialogFocusFallback}
          section={inactiveRemoval || capEditor || categoryLimitDialog ? budgetHeading : undefined} />
      ) : null}
      {openSavings && viewerId && profile.data && householdId ? (
        <BudgetSavingsPreview key={`${savingsScope}:${month}`} client={client} scope={{ userId: viewerId, householdId }}
          month={month} today={today} timezone={profile.data.timezone} online={online} room={savingsRoom} refreshBudget={checkSavingsRoom}
          onClose={() => setSavingsRequest(null)} onOpenPlan={() => {
            setSavingsRequest(null);
            router.push({ pathname: '/plan', params: { section: 'goals' } });
          }} />
      ) : null}
      {menu === 'filter' ? (
        <BudgetDialog title="Filter categories" headingLevel={2} close={() => setMenu(null)}>
          <View accessibilityRole="radiogroup" accessibilityLabel="Category type" className="gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: movePickerRadioFocus } : {})}>
            {CATEGORY_FILTERS.map(({ value, label }) => (
              <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: filter === value }} aria-checked={filter === value}
                onPress={() => { setFilter(value); setExpandedId(null); setMenu(null); }}
                className={`min-h-11 justify-center rounded-xl border px-4 ${focus} ${filter === value
                  ? 'border-mint-600 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                  : 'border-ink-200 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800'}`}>
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
              </Pressable>
            ))}
          </View>
        </BudgetDialog>
      ) : null}
      {menu === 'options' ? (
        <BudgetDialog title="Plan options" headingLevel={2} subtitle={budgetMonthLabel(month)} close={() => setMenu(null)}
          visible={dismissing !== 'options'} onDismiss={() => didDismiss('options')}>
          <Button label="Review last month’s limits" variant="secondary"
            disabled={eligibleIds.size === 0 || targets.isPending || targets.isError}
            onPress={() => handoff('options', () => { setMenu(null); setNotice(null); setCopyMonth(month); })} />
          <Button label="Reset limits from history" variant="secondary" disabled={!householdId || eligibleIds.size === 0}
            onPress={() => handoff('options', () => { setMenu(null); setNotice(null); setResetMonth(month); })} />
          <Button label="Manage categories" variant="secondary" onPress={() => handoff('options', () => { setMenu(null); router.push('/categories'); })} />
          <Button label="View reports by currency" variant="ghost" onPress={() => handoff('options', () => { setMenu(null); router.push('/reports'); })} />
        </BudgetDialog>
      ) : null}
      {editor ? (
        <BudgetLimitDialog title={`${editor.category.name} limit`} refocusOnTitleChange={false}
          headingLevel={2} subtitle={budgetMonthLabel(editor.month)}
          dirty={limitDirty} removal={editor.plan ? { title: `Remove ${editor.category.name} limit?`, amountCents: editor.plan.planned_cents,
            label: 'Remove limit', confirm: removeLimit } : undefined}
          focusTarget={editor.revision === 'reviewed' ? latestLimit : limitInput}
          focusTargetId={editor.revision === 'reviewed' ? latestLimitId : limitInputId} busy={changing} close={() => {
            if (carryRequest.current) return;
            activeCarryReview.current = undefined;
            cancelCarryFocus();
            setEditor(null);
          }}>
          {(requestRemoval) => <>
            {needsLatestLimit ? (
              <View className="items-start gap-2">
                <ErrorNotice message={online ? 'This shared limit changed. Load the latest limit before saving or removing it.'
                  : 'This shared limit changed. Reconnect to load the latest limit.'} />
                {editor.error ? <ErrorNotice message={editor.error} /> : null}
                <Button label="Load latest limit" variant="secondary" disabled={!online || limitBusy} loading={editor.revision === 'loading'}
                  onPress={() => { void loadLatestLimit(); }} />
              </View>
            ) : editor.revision === 'reviewed' ? (
              <Text ref={latestLimit} nativeID={latestLimitId} tabIndex={-1} className={muted}>{editor.plan
                ? `Current shared limit: ${formatMoney(editor.plan.planned_cents)} (${editor.plan.bucket_type === 'fixed' ? 'fixed' : 'flexible'}). Review your draft below before saving.`
                : 'This category no longer has a shared limit. Saving your draft will set a new limit.'}</Text>
            ) : null}
            <View className="gap-2">
              <Field
                label="Monthly limit (USD)"
                accessibilityLabel={`Monthly limit in USD for ${editor.category.name}`}
                ref={limitInput}
                nativeID={limitInputId}
                {...(Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const })}
                editable={!limitBusy}
                keyboardType="decimal-pad"
                value={editor.draft}
                onChangeText={(draft) => setEditor({ ...editor, draft, error: undefined })}
                onSubmitEditing={submitPlan}
                placeholder="0.00"
                error={needsLatestLimit ? undefined : editor.error}
              />
              {editor.plan?.carry_forward_cents ? (
                <Text className="mt-2 text-xs leading-5 text-ink-500 dark:text-ink-400">
                  This limit includes {formatMoney(editor.plan.carry_forward_cents, { signDisplay: 'exceptZero' })} carry. An edited limit becomes the base for future months.
                </Text>
              ) : null}
            </View>
            {suggestion != null ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Use recent family average of ${formatBudgetAmount(suggestion)} dollars`}
                disabled={limitBusy}
                onPress={() => setEditor({ ...editor, draft: formatBudgetAmount(suggestion), error: undefined })}
                className={`min-h-11 flex-row items-center justify-between gap-2 rounded-xl bg-mint-50 px-3 py-2.5 dark:bg-mint-950/40 ${focus}`}
              >
                <Text className="min-w-0 flex-1 text-sm font-medium text-mint-800 dark:text-mint-200">Use 3-month family average</Text>
                <Money cents={suggestion} currency={BUDGET_CURRENCY} size="sm" />
              </Pressable>
            ) : null}
            <View className="gap-2">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Limit type</Text>
              <View accessibilityRole="radiogroup" accessibilityLabel="Limit type" className="flex-row gap-2"
                {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
                {(['flexible', 'fixed'] as const).map((bucket) => (
                  <Pressable key={bucket} accessibilityRole="radio" accessibilityState={{ checked: editor.bucket === bucket, disabled: limitBusy }}
                    aria-checked={editor.bucket === bucket} disabled={limitBusy}
                    tabIndex={Platform.OS === 'web' ? (!limitBusy && editor.bucket === bucket ? 0 : -1) : undefined}
                    onPress={() => setEditor({ ...editor, bucket })}
                    className={`min-h-11 flex-1 items-center justify-center rounded-xl border px-3 ${focus} ${editor.bucket === bucket
                      ? 'border-mint-600 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                      : 'border-ink-200 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800'}`}>
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{bucket === 'fixed' ? 'Fixed' : 'Flexible'}</Text>
                  </Pressable>
                ))}
              </View>
              <Text className={muted}>{editor.bucket === 'fixed' ? 'Reserves the unspent part of this limit under your monthly cap.'
                : 'Adds this limit to your flexible spending pool.'}</Text>
            </View>
            <View className="items-start gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Carry-forward preference</Text>
              <Text className={muted}>Applies to {editor.category.name} across months. You still review carry-forward before applying it.</Text>
              {editor.carryNotice ? <Text className={muted} accessibilityLiveRegion="polite">{editor.carryNotice}</Text> : null}
              {carryReview ? (
                <>
                  <Text ref={carryFocusTarget('review')} accessible tabIndex={-1} accessibilityRole="header" aria-level={3}
                    accessibilityLiveRegion={carryReview.checkingRequired ? 'polite' : undefined}
                    className={carryReview.checkingRequired ? 'text-sm text-red-700 dark:text-red-300' : muted}>
                    {carryReview.checkingRequired ? 'Could not confirm the preference. Check the current setting before trying again.'
                      : `${editor.category.rollover_enabled ? 'Turn off' : 'Turn on'} carry-forward for ${editor.category.name}?`}
                  </Text>
                  {!carryReview.checkingRequired ? (
                    <Text className={muted}>Saving this preference keeps your monthly limit draft open.</Text>
                  ) : null}
                  {!online ? <Text className={muted}>Reconnect to check or save the preference.</Text> : null}
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Close preference review" variant="ghost" disabled={limitBusy}
                      onPress={closeCarryForward} />
                    <Button label={carryReview.checkingRequired ? 'Check carry-forward preference' : 'Save carry-forward preference'}
                      variant="secondary" disabled={limitBusy || !online} loading={carryReview.busy}
                      onPress={() => void confirmCarryForward()} />
                  </View>
                </>
              ) : (
                <>
                  {!editor.carryNotice ? <Text className={muted}>Carry-forward is {editor.category.rollover_enabled ? 'on' : 'off'}.</Text> : null}
                  <Button ref={carryFocusTarget('opener')} label="Review carry-forward" variant="secondary"
                    disabled={limitBusy || !budgetCategories.has(editor.category.id)}
                    onPress={reviewCarryForward} />
                </>
              )}
            </View>
            <View className="flex-row flex-wrap justify-end gap-2">
              {editor.plan ? <Button label="Remove limit" variant="ghost" disabled={limitBusy || needsLatestLimit || Boolean(carryReview)} loading={remove.isPending} onPress={requestRemoval} /> : null}
              <Button label="Save limit" disabled={limitBusy || needsLatestLimit || Boolean(carryReview)} loading={save.isPending} onPress={submitPlan} />
            </View>
          </>}
        </BudgetLimitDialog>
      ) : null}
      {inactiveRemoval ? (
        <BudgetLimitDialog title="Remove inactive limit" headingLevel={2} subtitle={budgetMonthLabel(inactiveRemoval.plan.month)}
          dirty={false} removalOnly busy={remove.isPending} close={() => setInactiveRemoval(null)}
          removal={{ title: `Remove ${inactiveRemoval.label} limit?`, amountCents: inactiveRemoval.plan.planned_cents, label: 'Remove limit',
            confirm: () => remove.mutate({ id: inactiveRemoval.plan.id, month: inactiveRemoval.plan.month, updatedAt: inactiveRemoval.plan.updated_at }) }} />
      ) : null}
      {picker ? (
        <BudgetCategoryPicker
          title={picker === 'irregular' ? 'Choose a category for your target' : 'Choose a category for your limit'}
          groups={availableCategories} showLimits={picker !== 'irregular'}
          visible={dismissing !== 'categories'} onDismiss={() => didDismiss('categories')}
          close={() => setPicker(null)}
          select={(category) => handoff('categories', () => {
            setPicker(null);
            if (picker === 'irregular') {
              setNotice(null);
              setTargetEditor({ month, category, newScheduleMonth: targetView === 'upcoming' ? currentMonth : month });
            } else editPlan(category, planByCategory.get(category.id), picker);
          })}
        />
      ) : null}
      {targetEditor && profile.data && targetEditor.target && isRepeatCycle(targetEditor.target) ? (
        <BudgetRepeatEditor
          client={client} householdId={profile.data.household_id} categoryName={targetEditor.category.name}
          target={targetEditor.target} targets={targets.data ?? []} currentMonth={currentMonth}
          eligible={eligibleIds.has(targetEditor.category.id)} close={() => setTargetEditor(null)}
          applied={(message) => setNotice({ month: targetEditor.month, message })}
        />
      ) : targetEditor && profile.data ? (
        <BudgetIrregularEditor
          client={client} householdId={profile.data.household_id} category={targetEditor.category}
          month={targetEditor.month} newScheduleMonth={targetEditor.newScheduleMonth} currentMonth={currentMonth}
          target={targetEditor.target} eligible={eligibleIds.has(targetEditor.category.id)}
          close={() => setTargetEditor(null)}
          applied={(message) => setNotice({ month: targetEditor.month, message })}
          visible={dismissing !== 'target'} onDismiss={() => didDismiss('target')}
          editMonthly={() => handoff('target', () => {
            const plan = planByCategory.get(targetEditor.category.id);
            setTargetEditor(null);
            editPlan(targetEditor.category, plan, plan?.bucket_type ?? 'flexible');
          })}
        />
      ) : null}
      {copyMonth && profile.data ? (
        <BudgetCopyPreview
          client={client}
          householdId={profile.data.household_id}
          month={copyMonth}
          today={today}
          categories={budgetCategories}
          excludedCategoryIds={new Set((targets.data ?? [])
            .filter((target) => target.start_month <= copyMonth && target.due_month >= copyMonth)
            .map((target) => target.category_id))}
          close={() => setCopyMonth(null)}
          applied={(message) => setNotice({ month: copyMonth, message })}
        />
      ) : null}
      {resetMonth && profile.data ? (
        <BudgetHistoryReset key={`${profile.data.id}:${householdId}:${resetMonth}`}
          client={client} viewerId={profile.data.id} householdId={householdId} month={resetMonth}
          close={() => setResetMonth(null)} applied={(message) => setNotice({ month: resetMonth, message })} />
      ) : null}

      {capEditor && profile.data ? (
        <BudgetCapEditor
          client={client}
          householdId={profile.data.household_id}
          month={capEditor.month}
          cap={capEditor.cap}
          close={() => setCapEditor(null)}
          applied={(message) => setNotice({ month: capEditor.month, message })}
        />
      ) : null}
      {weeklyEditor && profile.data ? (
        <BudgetWeeklyTarget key={`${profile.data.id}:${householdId}:${weeklyEditor.month}`} client={client} householdId={householdId}
          viewerId={profile.data.id} canApply={targetAccessReady} weekStart={weeklyEditor.start} weekEnd={weeklyEditor.end}
          month={weeklyEditor.month}
          close={closeWeeklyEditor} applied={(message) => setNotice({
            month, message: month === weeklyEditor.month ? message : `Monthly cap saved for ${budgetMonthLabel(weeklyEditor.month)}.`,
          })} />
      ) : null}
    </SafeAreaView>
  );
}

export default function BudgetRoute() {
  return <RequireAuth><BudgetCalendar /></RequireAuth>;
}
