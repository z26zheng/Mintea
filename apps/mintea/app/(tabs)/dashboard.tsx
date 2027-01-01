import { transactionCategoryLabel } from '../../components/transactionPresentation';
import { reportingProfileRefresh, useReportingDate } from '../../lib/useReportingDate';
import { CombinedBalanceLink } from '../../components/overview/TrendControls';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref, type RefObject } from 'react';
import { AccessibilityInfo, AppState, Keyboard, Platform, Pressable, RefreshControl, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useIsFocused, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { onlineManager, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  accountsQuery, ACTIVITY_SETUP_HELP, BUDGET_CURRENCY, breakdownByCategory, budgetMonthCapQuery,
  budgetIrregularTargetsQuery, budgetPlansQuery, monthlyBudget,
  buildGroupTypeByCategoryId, canConfirmManualAccountBalance, categoriesQuery, estimateSavingsGoal, fetchEarliestFinancialActivityDate,
  fetchFinancialChartSeries, fetchReportPeriod, formatCompactDate, formatFullDate, formatMoney, formatMonthLabel, formatShortDate,
  formatMonthName, hydrateTransactions,
  isBudgetCategory, isManualAccountCurrency, manualActivityAccounts, profileQuery, queryKeys, reportCurrencyCode,
  resolveRange, savingsGoalForProjection, summarizeNetWorth, summarizeReportActivity, summarizeUncategorizedInflows,
  transactionsQuery, type AccountRow, type ProfileRow, type RangePreset,
} from '@mintea/core';

import { useAuth, useClient } from '../../lib/auth';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { accountChoiceLabel, activityAccountCatalog } from '../../lib/accountDisambiguation';
import { useAccountDisambiguation } from '../../lib/useAccountDisambiguation';
import { BREAKPOINTS, useBreakpoint } from '../../lib/breakpoints';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { useTheme } from '../../lib/theme';
import { useRouteModal } from '../../lib/routeModal';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { recentManualAccountRemovalsQuery } from '../../lib/recentManualAccountRemovals';
import { todayBalanceStatusQuery } from '../../lib/todayBalanceStatus';
import { reviewRemovedAccountsCommand } from '../../lib/workspaceCommands';
import {
  accountCurrencies, activeCurrency, overviewAccountsMatch, overviewPageMatches, overviewState, unavailableRead,
} from '../../lib/overview';
import { useRecurringBills } from '../../lib/recurringBills';
import { usePlanningWorkspace } from '../../lib/usePlanningWorkspace';
import { Button, Card, compactPageRow, compactPageTitle, ErrorNotice, IconButton, PageHeader, Screen, Skeleton } from '../../components/ui';
import { ProfileShortcut } from '../../components/AppNavigation';
import { WorkspaceSearchButton } from '../../components/navigation/WorkspaceSearch';
import { initialGoalLocation } from '../../components/planning/planNavigation';
import { focusNativeSetting } from '../../components/settings/nativeSettingsFocus';
import { overviewCardsForActivity, overviewRowLayout, overviewRows, fitOverviewCards, fitsDefaultOverviewGrid, isDefaultOverviewLayout, isShortOverviewLandscape, isShortOverviewPhone, revealOverviewChart, usesMonthlyActivity, visibleOverviewCards, type OverviewCard } from '../../lib/overviewLayout';
import { useOverviewLayout } from '../../components/overview/OverviewLayoutEditor';
import { useOverviewPrivacy } from '../../components/overview/OverviewPrivacyProvider';
import { PrivateOverview } from '../../components/overview/PrivateOverview';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { useIosDismissalRecovery } from '../../lib/useIosDismissalRecovery';
import { landscapeWeeklyReviewMinWidth, OverviewActions, phoneWeeklyReviewMinWidth, weeklyReviewLabel } from '../../components/overview/OverviewActions';
import { overviewBillScopeMatches, overviewEmptyActivity, overviewHistoryScope, overviewReviewAction } from '../../components/overview/overviewReadScope';
import { BalanceChanges } from '../../components/overview/BalanceChanges';
import { AccountBalances, TopSpending } from '../../components/overview/OverviewDetails';
import { DEFAULT_TREND_DISPLAY, TrendPanel } from '../../components/overview/TrendPanel';
import { BudgetSnapshot, CashSnapshot } from '../../components/overview/MonthlyCards';
import { Activity, ComingUp, FirstActivity } from '../../components/overview/Activity';
import { RefreshFeedback, useAccountRefresh } from '../../components/AccountRefresh';
import { PlaidConnectionFeedback } from '../../components/PlaidConnectOptions';
import { AccountSetupCard } from '../../components/overview/Welcome';
import { savingsRateNeedsReview, UncategorizedIncomeReview } from '../../components/UncategorizedIncomeReview';
import { SpendingEvidenceAccounts } from '../../components/SpendingTransactions';
import { AccountPicker } from '../../components/AccountPicker';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const overviewToolsLabel = 'Tools';
const overviewToolsDescriptionId = 'overview-tools-description';
const overviewCardGroup = Platform.OS === 'web' ? { dataSet: { overviewCardGroup: 'true' } } : {};
type BalanceChoice = { purpose: 'today' | 'update' | 'earlier'; id: string | null };
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

function BusyPanel() {
  return (
    <View className="gap-3 p-5">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-8 w-44 max-w-full" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-4/5" />
    </View>
  );
}

function OverviewToolButton({ label, onPress, disabled = false, ref }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  ref?: Ref<View>;
}) {
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      className={`min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] w-full flex-row items-center
        rounded-lg px-[12px] py-[6px] hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-700 ${focus} ${disabled ? 'opacity-50' : ''}`}>
      <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200 web:!leading-[1.25] web:[overflow-wrap:anywhere]">
        {label}
      </Text>
    </Pressable>
  );
}

export default function Dashboard() {
  const { client, queryViewer } = useAuth();
  const { isCompact, width, fontScale } = useBreakpoint();
  const { height } = useWindowDimensions();
  // The browser's preferred text size changes rem independently of the window.
  const [webScale, setWebScale] = useState(1);
  const textScale = Math.max(1, fontScale, webScale);
  const textScaleProbe = Platform.OS === 'web' ? (
    <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
      onLayout={({ nativeEvent }) => setWebScale(nativeEvent.layout.width / 16)} />
  ) : null;
  // Profile stays within reach while balances are loading. Let its row wrap at large text sizes.
  const shortcutWidth = width / textScale;
  const shortLandscape = isCompact && width >= 540 && shortcutWidth >= 290 && height / textScale < 255;
  const shortcuts = isCompact ? (
    <View className={`max-w-full flex-row flex-wrap items-center gap-2 ${!shortLandscape && shortcutWidth < 310 ? 'w-full' : ''}`}>
      <WorkspaceSearchButton placement="overview" short={shortLandscape || shortcutWidth < 375} />
      <ProfileShortcut placement="overview" current="dashboard" compact={shortLandscape} />
    </View>
  ) : null;
  const addAction = useRef<View>(null);
  const focused = useIsFocused();
  const accounts = useQuery({ ...accountsQuery(client), refetchOnWindowFocus: 'always', refetchOnReconnect: 'always' });
  const profile = useQuery({ ...profileQuery(client), ...reportingProfileRefresh(focused) });
  const refetchProfile = profile.refetch;
  // Tab changes do not trigger window focus. A cached background read
  // may predate a calendar edit. The first uncached read is shared.
  useFocusEffect(useCallback(() => {
    void refetchProfile();
  }, [refetchProfile]));
  const unavailable = unavailableRead(accounts) || unavailableRead(profile);
  const state = overviewState({ pending: accounts.isPending, unavailable, count: accounts.data?.length });
  const changed = profile.data && accounts.data && !overviewAccountsMatch(queryViewer, profile.data, accounts.data);
  const retry = () => {
    void accounts.refetch();
    void profile.refetch();
  };
  if (changed || state === 'failed' || (unavailableRead(profile) && !profile.data)) {
    return (
      <Screen scroll>
        {textScaleProbe}
        <PageHeader title="Overview" compact={isCompact} action={shortcuts} />
        <ErrorNotice message={changed ? 'Your account access changed. Refresh to check it again.'
          : accounts.isPaused || profile.isPaused ? 'Reconnect to load your overview.'
            : accounts.isError ? 'Your accounts couldn’t load.' : 'Your profile couldn’t load.'} onRetry={retry} />
      </Screen>
    );
  }
  if (state === 'loading' || !accounts.data || !profile.data) {
    return (
      <Screen scroll maxWidth="6xl">
        {textScaleProbe}
        <PageHeader title="Overview" compact={isCompact} action={shortcuts} />
        <View className="mx-4 gap-5">
          <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
            Loading overview…
          </Text>
          <Card><BusyPanel /><Skeleton className="m-5 h-48" /></Card>
          <Card><BusyPanel /></Card>
        </View>
      </Screen>
    );
  }
  return <Overview key={`${profile.data.id}.${profile.data.household_id}`}
    verified={!unavailable && accounts.isSuccess && !accounts.isFetching && !accounts.isPlaceholderData &&
      profile.isSuccess && !profile.isFetching && !profile.isPlaceholderData}
    accounts={accounts.data} profile={profile.data} unavailable={unavailable} retry={retry} addAction={addAction}
    shortcuts={shortcuts} textScale={textScale} textScaleProbe={textScaleProbe} shortLandscape={shortLandscape} />;
}

function Overview({ accounts, profile, unavailable, retry, addAction, verified, shortcuts, textScale, textScaleProbe, shortLandscape }: {
  accounts: AccountRow[]; profile: ProfileRow; unavailable: boolean; retry: () => void; verified: boolean;
  addAction: RefObject<View | null>;
  shortcuts: ReactNode;
  textScale: number;
  textScaleProbe: ReactNode;
  shortLandscape: boolean;
}) {
  const router = useRouter();
  const navigation = useNavigation();
  const { isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const focused = useIsFocused();
  const { task } = useLocalSearchParams<{ task?: string }>();
  const open = useRouteModal();
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const revealChart = useCallback((toggle: View, plot: View, current: () => boolean) => {
    const panel = scroll.current;
    const content = scrollContent.current;
    if (panel && content) revealOverviewChart(toggle, plot, panel, content,
      () => current() && navigation.isFocused() && panel === scroll.current && content === scrollContent.current);
  }, [navigation]);
  const privacyControl = useRef<View>(null);
  const importTrigger = useRef<View>(null);
  const todayBalanceTrigger = useRef<View>(null);
  const updateBalanceTrigger = useRef<View>(null);
  const historyTrigger = useRef<View>(null);
  const overviewHeading = useRef<Text>(null);
  const todayPickerReturnFocus = useMemo(() => ({
    get current() { return todayBalanceTrigger.current ?? overviewHeading.current; },
  }), []);
  const updatePickerReturnFocus = useMemo(() => ({
    get current() { return updateBalanceTrigger.current ?? overviewHeading.current; },
  }), []);
  const activityHeading = useRef<Text>(null);
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const [contentWidth, setContentWidth] = useState(0);
  const layoutWidth = contentWidth / textScale;
  const actionWidth = contentWidth || width - 32;
  const headerWidth = actionWidth / textScale;
  const optionsTrigger = useRef<View>(null);
  const editorReturnFocus = useMemo(() => ({
    get current() { return optionsTrigger.current ?? overviewHeading.current; },
  }), []);
  const prefs = useOverviewLayout(profile.id, editorReturnFocus);
  const privacy = useOverviewPrivacy(profile.id);
  const privacyFocus = useInlineFocus();
  const optionsFocus = useInlineFocus<'options'>();
  const phoneQueue = useRef<View>(null);
  const phoneWeekly = useRef<View>(null);
  const detachedAction = useRef<{ action: 'queue' | 'weekly'; opener: HTMLElement } | null>(null);
  const queueRef = useCallback((node: View | null) => {
    const opener = phoneQueue.current as unknown as HTMLElement | null;
    if (!node && opener && Platform.OS === 'web' && document.activeElement === opener) {
      detachedAction.current = { action: 'queue', opener };
    }
    phoneQueue.current = node;
  }, []);
  const weeklyRef = useCallback((node: View | null) => {
    const opener = phoneWeekly.current as unknown as HTMLElement | null;
    if (!node && opener && Platform.OS === 'web' && document.activeElement === opener) {
      detachedAction.current = { action: 'weekly', opener };
    }
    phoneWeekly.current = node;
  }, []);
  useLayoutEffect(() => {
    const detached = detachedAction.current;
    if (!detached) return;
    detachedAction.current = null;
    if (!focused || !navigation.isFocused()) return;
    // A cleared queue or an unavailable Activity card can remove a focused button.
    focusReturnedControl({ opener: detached.action === 'queue' ? phoneQueue.current ?? addAction.current : phoneWeekly.current,
      fallback: () => optionsTrigger.current ?? overviewHeading.current, replaceFocus: detached.opener }, document);
  });
  const [optionsOpen, setOptionsOpen] = useState(false);
  const setupFocus = useInlineFocus<'setup' | 'resume'>();
  const [skipSetup, setSkipSetup] = useState(false);
  const hasAccounts = accounts.length > 0;
  const details = privacy.ready && !privacy.hidden;
  useFocusEffect(useCallback(() => {
    if (task !== 'overview-privacy' || !privacy.ready) return;
    let live = true;
    const frame = requestAnimationFrame(() => {
      const control = privacyControl.current;
      if (!control) return;
      if (Platform.OS === 'web') {
        const active = document.activeElement;
        // The persistent sidebar can get its Search launcher back as the dialog closes.
        const launcher = active instanceof HTMLElement && active.id.startsWith('workspace-search-') ? active : null;
        focusReturnedControl({ opener: control, fallback: () => null, replaceFocus: launcher }, document);
        router.setParams({ task: undefined });
        return;
      }
      const viewport = scroll.current;
      const content = scrollContent.current;
      const announce = () => {
        AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
        router.setParams({ task: undefined });
      };
      if (viewport && content) focusNativeSetting(control, viewport, content, null,
        () => live && privacyControl.current === control && scroll.current === viewport && scrollContent.current === content, announce);
      else announce();
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [privacy.ready, router, task]));
  const client = useClient();
  const checkRemovals = focused && verified && details && !hasAccounts && !skipSetup;
  const removalList = useInfiniteQuery({
    ...recentManualAccountRemovalsQuery(client, profile.id, profile.household_id), enabled: checkRemovals,
  });
  const removalPages = checkRemovals && removalList.isSuccess && !removalList.isPaused && !removalList.isPlaceholderData
    ? removalList.data?.pages : undefined;
  const canRecover = removalPages?.some((page) => page.removals.length > 0) ?? false;
  const reveal = () => {
    privacyFocus.request('privacy');
    void privacy.setHidden(false);
  };
  const hasOwnedBanks = accounts.some((a) => a.plaid_item_id && a.owner_user_id === profile.id);
  const sync = useAccountRefresh(hasOwnedBanks, profile.household_id);
  const { refreshing, syncingBanks, reloading, reload, refresh } = sync;
  const refreshLabel = hasOwnedBanks
    ? syncingBanks ? 'Refreshing banks…' : 'Refresh banks'
    : reloading ? 'Refreshing overview…' : 'Refresh overview';
  const refreshAction = hasOwnedBanks ? refresh : reload;
  const refreshDisabled = hasOwnedBanks ? syncingBanks : reloading;
  const [chosen, choose] = useState<string | null>(null);
  const [{ choice: balanceChoice, purpose: pickerPurpose }, setBalancePicker] = useState<{
    choice: BalanceChoice | null; purpose: BalanceChoice['purpose'];
  }>({ choice: null, purpose: 'earlier' });
  const currentBalanceChoice = useRef<BalanceChoice | null>(null);
  const changeBalanceChoice = useCallback((choice: BalanceChoice | null) => {
    currentBalanceChoice.current = choice;
    // Keep the departing sheet's account list and focus target through dismissal.
    setBalancePicker((picker) => picker.choice === choice ? picker : { choice, purpose: choice?.purpose ?? picker.purpose });
  }, []);
  const [preset, setPreset] = useState<RangePreset>('6M');
  const [trendDisplay, setTrendDisplay] = useState(DEFAULT_TREND_DISPLAY);
  const currencies = accountCurrencies(accounts);
  const currency = activeCurrency(currencies, chosen, profile.currency);
  const visible = visibleOverviewCards(prefs.layout, currency === BUDGET_CURRENCY)
    .filter((card) => hasAccounts || card === 'budget');
  const chartVisible = details && visible.includes('trend');
  const budgetVisible = visible.includes('budget');
  const activityVisible = details && visible.includes('activity');
  const monthlyVisible = details ? visible.some(usesMonthlyActivity) : budgetVisible || visible.includes('cash');
  const currencyAccounts = accounts.filter((account) => reportCurrencyCode(account.currency) === currency);
  const includesBankBalances = currencyAccounts.some((account) => account.include_in_net_worth && (account.plaid_item_id || account.plaid_account_id));
  const summary = currencyAccounts.some((account) => account.include_in_net_worth) ? summarizeNetWorth(currencyAccounts) : null;
  const household = profile.household_id;
  const historyAccounts = verified && chartVisible ? currencyAccounts.filter((account) =>
    account.household_id === household && account.owner_user_id === profile.id && account.include_in_net_worth &&
    account.is_manual && !account.plaid_item_id && !account.plaid_account_id && !account.is_hidden &&
    !account.deleted_at && !account.merged_into_account_id && account.type !== 'real_estate' &&
    Number.isSafeInteger(account.current_balance_cents) && isManualAccountCurrency(account.currency) &&
    (trendDisplay.metric === 'cash' ? account.is_asset && account.type === 'depository'
      : trendDisplay.metric === 'assets' ? account.is_asset
        : trendDisplay.metric === 'liabilities' ? !account.is_asset : trendDisplay.metric === 'netWorth')) : [];
  const historyQualifiers = useAccountDisambiguation(historyAccounts.length ? accounts : undefined, profile.id, household);
  const today = useReportingDate(profile.timezone);
  const month = today.slice(0, 7) + '-01';
  const monthName = formatMonthName(today);
  const historyScope = useMemo(() => overviewHistoryScope(profile.id, household, accounts), [accounts, household, profile.id]);
  const earliest = useQuery({ queryKey: [...queryKeys.earliestFinancialActivity, currency, 'overview', historyScope],
    queryFn: () => fetchEarliestFinancialActivityDate(client, currency),
    enabled: chartVisible && !unavailable && preset === 'ALL', refetchOnReconnect: 'always', refetchOnWindowFocus: 'always' });
  const range = resolveRange(preset, { todayIso: today, ...(earliest.data && earliest.data <= today ? { earliest: earliest.data } : {}) });
  const chart = useQuery({ queryKey: [...queryKeys.financialChart(range, currency), 'overview', historyScope],
    queryFn: () => fetchFinancialChartSeries(client, range, currency),
    enabled: chartVisible && !unavailable && (preset !== 'ALL' || earliest.isSuccess),
    refetchOnReconnect: 'always', refetchOnWindowFocus: 'always' });
  // The series carries earlier observations through today, including when
  // their currency is unverified. Null coverage means no observation exists.
  const closingDay = chart.data?.at(-1);
  const verifiedClosingDay = chart.isSuccess && !chart.isPaused && !chart.isPlaceholderData &&
    closingDay?.date === today ? closingDay : undefined;
  const noBalanceHistory = verifiedClosingDay?.balanceCoverage === null;
  const coverage = verifiedClosingDay?.balanceCoverage?.netWorth;
  // Coverage counts verified readings, but does not identify the accounts.
  // Continue first-day setup for partial coverage and let each editor check its own balance.
  const partialFirstDay = Boolean(coverage && coverage.recordedAccounts > 0 &&
    coverage.recordedAccounts === coverage.coveredAccounts && coverage.coveredAccounts < coverage.eligibleAccounts &&
    !coverage.unverifiedAccounts && chart.data?.find(({ balanceCoverage }) => balanceCoverage)?.date === today);
  const balanceAccounts = trendDisplay.metric === 'netWorth'
    ? historyAccounts.filter((account) => canConfirmManualAccountBalance(account, profile.id)) : [];
  const todayAccounts = noBalanceHistory || (partialFirstDay && balanceAccounts.length > 1) ? balanceAccounts : [];
  // Cache age alone changes after 30 seconds. It must not dismiss a picker
  // someone is using. The balance editor always refetches the chosen account
  // before confirming, and changed access or a failed read retires the picker.
  const chartReady = !chart.isFetching &&
    (preset !== 'ALL' || (earliest.isSuccess && !earliest.isFetching && !earliest.isPaused && !earliest.isPlaceholderData));
  // Match the verified chart's scope to the current account list. Updating
  // one account only requires its own verified balance and denomination.
  const matchingScope = coverage && coverage.eligibleAccounts > 0 &&
    coverage.eligibleAccounts === currencyAccounts.filter(({ include_in_net_worth }) => include_in_net_worth).length;
  const updateAccounts = chartReady && matchingScope && !todayAccounts.length ? balanceAccounts : [];
  const choosingToday = pickerPurpose === 'today';
  const updatingBalance = pickerPurpose === 'update';
  const pickerAccounts = choosingToday ? todayAccounts : updatingBalance ? updateAccounts : historyAccounts;
  const pickerVisible = focused && balanceChoice?.id === null && pickerAccounts.length > 1;
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const checkTodayStatus = choosingToday && pickerVisible && online;
  const todayStatus = useQuery(todayBalanceStatusQuery(client, profile.id, household, today, checkTodayStatus ? pickerAccounts : []));
  const recordedToday = checkTodayStatus && todayStatus.isSuccess && todayStatus.isFetchedAfterMount &&
    !todayStatus.isFetching && !todayStatus.isPaused && !todayStatus.isPlaceholderData ? todayStatus.data : undefined;
  const orderedPickerAccounts = recordedToday ? [...pickerAccounts].sort((a, b) =>
    Number(recordedToday.has(a.id)) - Number(recordedToday.has(b.id))) : pickerAccounts;
  const pendingBalanceChoice = balanceChoice?.id ? balanceChoice : null;
  const canOpenPendingBalance = focused && pickerAccounts.some(({ id }) => id === pendingBalanceChoice?.id);
  useLayoutEffect(() => {
    if (!currentBalanceChoice.current) changeBalanceChoice(null);
    return () => { currentBalanceChoice.current = null; };
  }, [changeBalanceChoice, focused]);
  useLayoutEffect(() => {
    if (balanceChoice && currentBalanceChoice.current === balanceChoice &&
        (pendingBalanceChoice ? !canOpenPendingBalance : !pickerVisible)) changeBalanceChoice(null);
  }, [balanceChoice, canOpenPendingBalance, changeBalanceChoice, pendingBalanceChoice, pickerVisible]);
  useIosDismissalRecovery(pendingBalanceChoice, (choice) => {
    if (currentBalanceChoice.current === choice) changeBalanceChoice(null);
  });
  const monthlyAccounts = useMemo(() => new Set(accounts.filter((account) => account.household_id === household &&
    !account.deleted_at && !account.merged_into_account_id && (account.visibility === 'family' || account.owner_user_id === profile.id))
    .map(({ id }) => id)), [accounts, household, profile.id]);
  const monthlyAccountKey = useMemo(() => [...monthlyAccounts].sort().join(','), [monthlyAccounts]);
  const period = useQuery({
    queryKey: ['reports', 'overview', profile.id, household, monthlyAccountKey, currency, month, today],
    queryFn: ({ signal }) => fetchReportPeriod(client, { start: month, end: today }, false, { householdId: household, accountIds: monthlyAccounts, currency, signal }),
    enabled: monthlyVisible && !unavailable,
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: 'always',
  });
  const plans = useQuery({ ...budgetPlansQuery(client, month, household), enabled: budgetVisible && !!household });
  const monthCap = useQuery({ ...budgetMonthCapQuery(client, household, month), enabled: budgetVisible && !!household });
  const targets = useQuery({ ...budgetIrregularTargetsQuery(client, household), enabled: budgetVisible && !!household });
  const verifyBills = focused && online && (visible.includes('bills') || (details && !hasAccounts));
  const recurring = useRecurringBills(false, undefined, true, verifyBills);
  const workspace = usePlanningWorkspace();
  const goalLocation = initialGoalLocation({
    syncLoading: workspace.sync.loading,
    syncAvailable: workspace.sync.available && !workspace.sync.loadError,
    syncedCount: workspace.sync.goals.length,
    hasLocalPlan: workspace.localGoals.length > 0 || Boolean(workspace.data?.scenario),
  });
  const syncedGoal = goalLocation === 'synced' ? workspace.sync.goals[0] : undefined;
  const goal = unavailable ? undefined : goalLocation === 'local' ? workspace.localGoals[0] : syncedGoal;
  const goalPending = workspace.isPending || goalLocation === null;
  const goalError = unavailable || workspace.error || (!goal && workspace.sync.loadError);
  const projection = goal && !goalError ? savingsGoalForProjection(goal, syncedGoal?.funding) : null;
  const estimate = projection ? estimateSavingsGoal(projection, today) : null;
  const recent = useInfiniteQuery({ ...transactionsQuery(client, { includeRowReferences: true }), enabled: activityVisible });
  const review = useInfiniteQuery({ ...transactionsQuery(client, { needsReview: true, includeRowReferences: true }), enabled: details && hasAccounts });
  const categories = useQuery({ ...categoriesQuery(client), enabled: activityVisible });
  const reviewEntries = review.data?.pages[0]?.transactions;
  const reviewChanged = reviewEntries && !overviewPageMatches(household, monthlyAccounts, reviewEntries, true);
  const reviewFailed = reviewChanged || unavailableRead(review);
  const reviewAction = overviewReviewAction({ verified: !unavailable && !reviewFailed, count: reviewEntries?.length,
    hasMore: review.data?.pages[0]?.nextPage != null });
  const page = recent.data?.pages[0];
  const activityChanged = page && !overviewPageMatches(household, monthlyAccounts, page.transactions);
  // Keep the same account numbers across cards and chart groups. Connection
  // phone hints stay in account management, outside the balance breakdown.
  const labels = useMemo(() => details && !unavailable
    ? activityAccountCatalog(accounts, { viewerId: profile.id, householdId: household })?.labels : undefined,
  [accounts, details, household, profile.id, unavailable]);
  const activityLabels = verified && activityVisible ? labels : undefined;
  const rows = useMemo(() => {
    if (!activityVisible || !page || !categories.data || activityChanged) return [];
    return hydrateTransactions(page.transactions, {
      accounts, categories: categories.data, merchants: page.merchants,
    }).map((entry) => ({
      id: entry.id, name: entry.merchant?.name ?? entry.description, date: entry.date,
      category: entry.transfer_pair_id ? 'Transfer' : entry.has_splits ? 'Split'
        : transactionCategoryLabel(entry.category_id, entry.category?.name),
      account: activityLabels?.get(entry.account_id), accountId: entry.account_id,
      transferPairId: entry.transfer_pair_id, amountCents: entry.amount_cents,
      currency: entry.currency, pending: entry.is_pending,
    }));
  }, [accounts, activityLabels, activityChanged, activityVisible, categories.data, page]);

  const monthly = useMemo(() => {
    if (!period.data || period.data.truncated) return null;
    const { transactions, categories: all, groups } = period.data;
    const types = buildGroupTypeByCategoryId(all, groups);
    const eligible = new Set(all.filter((c) => c.household_id === household && isBudgetCategory(c, types.get(c.id) ?? '')).map((c) => c.id));
    const scoped = transactions.filter((row) => reportCurrencyCode(row.currency) === currency && row.household_id === household && monthlyAccounts.has(row.account_id));
    const activity = breakdownByCategory(scoped, types);
    const { summary: report, activity: reportActivity } = summarizeReportActivity(scoped, types);
    const budget = currency === BUDGET_CURRENCY ? monthlyBudget({
      month, eligible, capCents: monthCap.data?.cap_cents ?? null,
      plans: plans.data ?? [], targets: targets.data ?? [], activity: activity.rows,
    }) : null;
    const overLimitCount = budget ? [...budget.rows.values()].filter(({ progress }) => progress.status === 'over').length : 0;
    return { budget, overLimitCount, report, inflows: summarizeUncategorizedInflows(reportActivity.income), spending: activity.rows };
  }, [monthlyAccounts, household, currency, month, period.data, plans.data, monthCap.data, targets.data]);

  const reviewQueue = () => router.navigate({ pathname: '/(tabs)/transactions', params: { review: '1', fromOverview: '1' } });
  const activity = () => router.navigate({ pathname: '/(tabs)/transactions', params: { fromOverview: '1' } });
  const openAccountsIn = (selection: string) => router.navigate({
    pathname: '/(tabs)/accounts', params: { currency: selection, fromOverview: '1' },
  });
  const openAccounts = () => openAccountsIn(currency);
  const openCombined = () => openAccountsIn('combined');
  const reports = () => router.navigate({ pathname: '/(tabs)/reports', params: { currency, fromOverview: '1' } });
  const cashFlowReport = () => router.navigate({ pathname: '/(tabs)/reports', params: { currency, reportStart: range.start, reportEnd: range.end } });
  const budget = () => router.navigate({ pathname: '/(tabs)/budget', params: { fromOverview: '1' } });
  const openBills = () => router.navigate({ pathname: '/(tabs)/bills', params: { fromOverview: 'upcoming' } });
  const entryAccounts = manualActivityAccounts(accounts, household, profile.id);
  const setup = verified ? entryAccounts.setup : null;
  const add = () => {
    if (setup === 'hidden') {
      router.navigate({ pathname: '/(tabs)/accounts', params: { currency: 'combined', reviewHidden: '1' } });
      return;
    }
    open(setup ? { pathname: '/account/new', params: { recordActivity: '1' } } : '/transaction/new',
      addAction.current, () => addAction.current);
  };
  const openHistory = useCallback((id: string) => open({ pathname: '/account/history', params: { id, add: '1' } },
    historyTrigger.current, () => historyTrigger.current ?? addAction.current), [addAction, open]);
  const openBalance = useCallback((id: string, purpose: 'today' | 'update') => {
    const trigger = purpose === 'today' ? todayBalanceTrigger : updateBalanceTrigger;
    const returnFocus = purpose === 'today' ? todayPickerReturnFocus : updatePickerReturnFocus;
    open({ pathname: '/account/[id]', params: { id, focus: 'balance' } }, trigger.current, () => returnFocus.current);
  }, [open, todayPickerReturnFocus, updatePickerReturnFocus]);
  const finishBalanceChoice = useCallback(() => {
    if (!pendingBalanceChoice?.id || currentBalanceChoice.current !== pendingBalanceChoice) return;
    changeBalanceChoice(null);
    if (canOpenPendingBalance) {
      if (pendingBalanceChoice.purpose === 'earlier') openHistory(pendingBalanceChoice.id);
      else openBalance(pendingBalanceChoice.id, pendingBalanceChoice.purpose);
    }
  }, [canOpenPendingBalance, changeBalanceChoice, openBalance, openHistory, pendingBalanceChoice]);
  useEffect(() => {
    // Android does not emit Modal.onDismiss. The picker hides without an
    // exit animation there so the next route can open on the next frame.
    if (Platform.OS !== 'android' || !pendingBalanceChoice) return;
    const frame = requestAnimationFrame(finishBalanceChoice);
    return () => cancelAnimationFrame(frame);
  }, [finishBalanceChoice, pendingBalanceChoice]);
  const onlyHistoryAccount = historyAccounts.length === 1 ? historyAccounts[0] : undefined;
  const todayBalance = focused && todayAccounts.length ? {
    label: 'Update today’s balance',
    trigger: todayBalanceTrigger,
    open: () => {
      if (currentBalanceChoice.current) return;
      if (todayAccounts.length === 1) openBalance(todayAccounts[0]!.id, 'today');
      else changeBalanceChoice({ purpose: 'today', id: null });
    },
  } : undefined;
  const updateBalance = focused && updateAccounts.length ? {
    label: 'Update balance',
    trigger: updateBalanceTrigger,
    open: () => {
      if (currentBalanceChoice.current) return;
      if (updateAccounts.length === 1) openBalance(updateAccounts[0]!.id, 'update');
      else changeBalanceChoice({ purpose: 'update', id: null });
    },
  } : undefined;
  const earlierBalances = historyAccounts.length ? {
    label: onlyHistoryAccount ? `Add earlier balances to ${accountChoiceLabel(onlyHistoryAccount, historyQualifiers)}` : 'Add earlier balances',
    trigger: historyTrigger,
    showAlongsideToday: historyAccounts.length > 1,
    open: () => {
      if (currentBalanceChoice.current) return;
      if (onlyHistoryAccount) openHistory(onlyHistoryAccount.id);
      else changeBalanceChoice({ purpose: 'earlier', id: null });
    },
  } : undefined;
  const activityFailed = unavailable || activityChanged || unavailableRead(recent) || unavailableRead(categories);
  const billScope = recurring.verifiedScope;
  const billWorkspace = recurring.data;
  const billAccessChanged = (billScope && (billScope.userId !== profile.id || billScope.householdId !== household)) ||
    (verified && recurring.historyStatus === 'ready' && billWorkspace &&
      !overviewBillScopeMatches(accounts, billWorkspace.accounts, billWorkspace.upcoming));
  const billOffline = !online || recurring.offline;
  const billUnavailable = unavailable || billAccessChanged || billOffline || recurring.isError || recurring.historyStatus === 'unavailable';
  const billChecking = !verifyBills || !verified || !billScope || billWorkspace?.today !== today || refreshing || recurring.isRefreshing ||
    recurring.historyStatus !== 'ready' || recurring.hasSavedBillSchedules === undefined;
  const billRead = billUnavailable ? 'unavailable' : recurring.historyStatus === 'partial' ? 'partial' : billChecking ? 'checking' : 'ready';
  const verifiedBills = billRead === 'ready' ? billWorkspace : undefined;
  const bills = verifiedBills?.upcoming ?? [];
  const periodError = unavailable || unavailableRead(period) || Boolean(period.data?.truncated);
  const displayedCards = overviewCardsForActivity(visible, periodError);
  const phoneOverview = width < 600 && displayedCards.length > 1;
  const landscapeChart = width < BREAKPOINTS.lg && displayedCards.length > 1 && isShortOverviewLandscape(width, height, textScale);
  const shortPhoneOverview = phoneOverview && isShortOverviewPhone(width, height, textScale) &&
    displayedCards[0] === 'trend' && displayedCards[1] === 'activity';
  const earliestFailed = preset === 'ALL' && unavailableRead(earliest);
  const historyError = unavailableRead(chart) || earliestFailed;
  const gridReady = Platform.OS === 'web' && details && hasAccounts && prefs.ready && monthly &&
    fitsDefaultOverviewGrid(displayedCards, layoutWidth);
  const emptyActivityPage = !activityFailed && recent.isSuccess && !recent.isPlaceholderData &&
    categories.isSuccess && !categories.isPlaceholderData && page?.transactions.length === 0 && page.nextPage === null;
  const emptyMonth = !periodError && period.isSuccess && !period.isPlaceholderData && period.data?.transactions.length === 0;
  // A current balance without a chart needs only its own row. Keep the
  // default card order for narrower screens and any customized layout.
  const summaryGrid = Boolean(gridReady && trendDisplay.metric === 'netWorth' && summary && noBalanceHistory && !historyError);
  // When only balances have arrived, the short cash-flow card can sit
  // below Budget, beside the taller chart. Keep the same keyed controls.
  const balancesOnly = gridReady && trendDisplay.metric === 'netWorth' && summary && coverage &&
    !historyError && emptyActivityPage && emptyMonth && bills.length <= 1;
  const grid = summaryGrid ? 'summary' : balancesOnly ? 'no-activity'
    : gridReady && (rows.length > 2 || bills.length > 1) ? 'default' : null;
  const gridContent = useRef<View>(null);
  useLayoutEffect(() => {
    if (grid && gridContent.current) return fitOverviewCards(gridContent.current as unknown as HTMLElement);
  }, [grid]);
  const emptyActivity = overviewEmptyActivity({ page, accounts: entryAccounts.eligible, viewer: profile.id,
    verified: verified && !entryAccounts.scopeChanged && activityVisible && !activityFailed &&
      recent.isSuccess && !recent.isFetching && !recent.isPlaceholderData && categories.isSuccess });
  const importWhileSyncing = Boolean(emptyActivity?.canImportLinked && !emptyActivity.canImportManual && syncingBanks);
  const firstTransaction = !!emptyActivity?.firstManualCurrency && isManualAccountCurrency(emptyActivity.firstManualCurrency);
  const firstLinkedLedger = entryAccounts.eligible.length === 1 && Boolean(emptyActivity?.hasLinkedLedger);
  const [onlyLedger] = entryAccounts.eligible;
  const singleLedger = accounts.length === 1 && !entryAccounts.scopeChanged && onlyLedger &&
    (onlyLedger.plaid_item_id || (onlyLedger.is_manual && onlyLedger.owner_user_id === profile.id)) ? onlyLedger : null;
  const emptyMonthlyScope = details && prefs.ready && isDefaultOverviewLayout(prefs.layout) && online &&
    currency !== BUDGET_CURRENCY && singleLedger && emptyActivityPage && emptyMonth
    ? JSON.stringify([singleLedger.id, singleLedger.owner_user_id, singleLedger.visibility, singleLedger.type,
        singleLedger.plaid_item_id, currency, today]) : null;
  const lastEmptyMonthlyScope = useRef<string | null>(null);
  // Keep the compact layout through a refresh of the same empty scope.
  // Activity and balance controls still follow their own verification rules.
  const compactFirstOverview = emptyMonthlyScope !== null && (
    lastEmptyMonthlyScope.current === emptyMonthlyScope || Boolean(emptyActivity && !refreshing && !period.isFetching)
  );
  useLayoutEffect(() => {
    lastEmptyMonthlyScope.current = compactFirstOverview ? emptyMonthlyScope : null;
  }, [compactFirstOverview, emptyMonthlyScope]);
  const canImportActivity = emptyActivity?.canImportManual || emptyActivity?.canImportLinked;
  // While a read is in flight the import button can be temporarily unmounted.
  const importReturnReady = prefs.ready && privacy.ready && (!activityVisible || activityFailed ||
    (verified && recent.isSuccess && !recent.isFetching && !recent.isPlaceholderData &&
      categories.isSuccess && !categories.isFetching && !categories.isPlaceholderData));
  const nativeImportTarget = useCallback((key: string) => {
    if (key === 'import') return importTrigger.current ?? undefined;
    if (key === 'activity') return activityHeading.current ?? undefined;
  }, []);
  const { remember: rememberImport } = useEvidenceFocus(
    `${profile.id}:${household}`, Boolean(importReturnReady), overviewHeading, nativeImportTarget,
  );
  const importActivity = () => {
    if (focused && canImportActivity && !importWhileSyncing) {
      if (Platform.OS !== 'web') {
        rememberImport('import', 'activity',
          () => navigation.isFocused() && AppState.currentState === 'active' && isCurrentSession() &&
            (!access?.managed || access.monitor.lastVerifiedHousehold() === household));
      }
      open('/import', importTrigger.current, () => importTrigger.current ?? activityHeading.current ?? addAction.current ?? overviewHeading.current);
    }
  };
  const periodFallback = unavailable || period.isPaused ? (
    <Card><ErrorNotice message="Reconnect to check this month’s activity." onRetry={() => {
      retry();
      if (!unavailable) void period.refetch();
    }} /></Card>
  ) : period.data?.truncated ? (
    <Card className="gap-3 p-5">
      <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">Too many entries for a complete monthly summary.</Text>
      <Button label="Open Reports" variant="secondary" onPress={reports} />
    </Card>
  ) : period.isError ? (
    <Card><ErrorNotice message="This month’s activity couldn’t load." onRetry={() => { retry(); void period.refetch(); }} /></Card>
  ) : !monthly ? <Card><BusyPanel /></Card> : null;
  const budgetQueries = [monthCap, plans, targets];
  const budgetUnavailable = budgetQueries.some(unavailableRead);
  const monthlyBudgetAmounts = monthly?.budget;
  const showActions = details && hasAccounts;
  const inlineActions = !shortcuts && headerWidth >= 880;
  // Use the phone controls in shallow landscape too. A separate review row
  // takes space from the chart when the bottom navigation is visible.
  const landscapeToolbar = Boolean(shortcuts) && isShortOverviewLandscape(width, height, textScale);
  const phoneToolbar = Boolean(shortcuts && (landscapeToolbar || width / textScale < 600));
  // Keep the gutters and the icon-only privacy target independent of rem at large text sizes.
  const condensed = phoneToolbar && (shortLandscape || width / textScale < 245);
  const phoneActionWidth = Math.max(0, Math.min(actionWidth, width - 32 * (Platform.OS === 'web' && !condensed ? textScale : 1)));
  const phoneReadableWidth = phoneActionWidth / textScale;
  const billsShortcut = phoneToolbar && details && prefs.ready && visible.includes('bills');
  const controlTarget = 'min-h-[44px] min-w-[44px] max-h-[44px] max-w-[44px] !border-transparent !bg-transparent hover:!bg-white dark:hover:!bg-ink-800';
  // An account-free review can still show independently tracked bills.
  const billOnlyReview = details && !hasAccounts &&
    verifiedBills?.tracked.some(({ plan }) => plan?.state === 'tracked' && plan.household_id === household && plan.user_id === profile.id &&
      !plan.account_id && !plan.card_account_id && !plan.source_payment_id && reportCurrencyCode(plan.currency));
  const weeklyWidth = firstTransaction || setup ? 380 : phoneWeeklyReviewMinWidth;
  const activityAvailable = activityVisible && !activityFailed;
  const wideLandscapeToolbar = landscapeToolbar && Boolean(reviewAction) && phoneReadableWidth >= landscapeWeeklyReviewMinWidth;
  const weeklyInToolbar = phoneToolbar && showActions && (wideLandscapeToolbar ||
    (activityVisible && emptyActivityPage && !reviewAction && phoneReadableWidth >= weeklyWidth));
  // Keep Weekly review available after the last flagged transaction is reviewed.
  const weeklyAfterActivity = phoneToolbar && showActions && !weeklyInToolbar && activityAvailable && rows.length > 0;
  const weeklyInTools = phoneToolbar && (showActions ? !weeklyAfterActivity && !weeklyInToolbar
    : Boolean(billOnlyReview) && phoneReadableWidth < 210);
  const toolsDescription = weeklyInTools ? 'Includes Weekly review' : undefined;
  const compactWeeklyRow = weeklyInToolbar && phoneReadableWidth < 380;
  const returnPrivacyFocus = privacyFocus.target('privacy');
  const returnOptionsFocus = optionsFocus.target('options');
  const privacyButton = (
    <IconButton nativeID="overview-privacy-control" ref={(node) => { privacyControl.current = node; returnPrivacyFocus(node); }}
      label={details ? 'Hide overview details' : 'Show overview details'}
      className={phoneToolbar ? `web:!h-[44px] web:!w-[44px] ${details
        ? '!border-transparent !bg-transparent hover:!bg-ink-100 active:!bg-ink-200 dark:hover:!bg-ink-900 dark:active:!bg-ink-800'
        : '!border-transparent !bg-mint-100 active:!bg-mint-200 dark:!bg-mint-900 dark:active:!bg-mint-800'}` : controlTarget}
      name={details ? 'eye-off-outline' : 'eye-outline'} tone={details ? 'neutral' : 'accent'}
      disabled={!privacy.ready} onPress={() => {
        if (shortcuts && hasAccounts) privacyFocus.request('privacy');
        void privacy.setHidden(details);
      }} />
  );
  const settingsControls = phoneToolbar ? (
    <View role="group" accessibilityLabel="Overview controls" className="max-w-full shrink-0 flex-row flex-wrap items-center rounded-xl bg-ink-100/75 dark:bg-ink-900">
      {billsShortcut ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Bills" onPress={openBills}
          className={`min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] max-w-full flex-row items-center justify-center gap-1 rounded-xl px-1.5 py-1 hover:bg-white active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-800 ${focus}`}>
          {phoneReadableWidth >= 414 ? <Ionicons name="calendar-outline" size={16} color={colors.accent} accessible={false} aria-hidden /> : null}
          <Text className="min-w-0 shrink text-center text-sm font-semibold leading-[17px] text-ink-800 dark:text-ink-100 web:!leading-5">Bills</Text>
        </Pressable>
      ) : null}
      {privacyButton}
      <Pressable ref={(node) => { optionsTrigger.current = node; returnOptionsFocus(node); }}
        accessibilityRole="button" accessibilityLabel={overviewToolsLabel}
        accessibilityHint={toolsDescription}
        aria-describedby={Platform.OS === 'web' && toolsDescription ? overviewToolsDescriptionId : undefined}
        accessibilityState={{ expanded: optionsOpen }} aria-expanded={optionsOpen} aria-controls={optionsOpen ? 'overview-options' : undefined}
        onPress={() => setOptionsOpen(!optionsOpen)}
        className={`min-h-[44px] min-w-[48px] android:min-h-[48px] max-w-full flex-row items-center justify-center gap-1 rounded-xl px-1.5 py-1 ${focus} ${optionsOpen
          ? 'bg-mint-100 hover:bg-mint-200 active:bg-mint-200 dark:bg-mint-900 dark:hover:bg-mint-800 dark:active:bg-mint-800'
          : 'hover:bg-white active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-800'}`}>
        <Text className="min-w-0 shrink text-center text-sm font-semibold leading-[17px] web:!leading-5 text-ink-700 dark:text-ink-100 web:[overflow-wrap:anywhere]">{overviewToolsLabel}</Text>
        {phoneReadableWidth >= (billsShortcut ? 380 : 320) && !compactWeeklyRow ? <Ionicons name={optionsOpen ? 'chevron-up' : 'chevron-down'} size={14}
          color={colors.textMuted} accessible={false} aria-hidden /> : null}
      </Pressable>
      {Platform.OS === 'web' && toolsDescription ? (
        <Text nativeID={overviewToolsDescriptionId} aria-hidden className="sr-only">{toolsDescription}</Text>
      ) : null}
    </View>
  ) : (
    <View role="group" accessibilityLabel="Overview controls"
      className="max-w-full shrink-0 flex-row flex-wrap items-center gap-1 self-start rounded-xl bg-ink-100/75 dark:bg-ink-900">
      {privacyButton}
      <IconButton ref={prefs.trigger} label="Edit overview" className={controlTarget} name="options-outline" disabled={!prefs.ready} onPress={prefs.edit} />
      {hasOwnedBanks ? <Button label={refreshLabel} variant="ghost" className="px-3" onPress={refreshAction} disabled={refreshDisabled} />
        : <IconButton label={refreshLabel} className={controlTarget} name="refresh-outline" onPress={refreshAction} disabled={refreshDisabled} />}
    </View>
  );
  const directBillReview = billOnlyReview && !weeklyInTools;
  const dateWithControls = phoneToolbar && verified && privacy.ready && !privacy.error && !hasAccounts &&
    !shortLandscape && !directBillReview && phoneReadableWidth >= 230;
  const overviewDate = !shortLandscape ? (
    <Text className={`text-sm leading-5 text-ink-600 dark:text-ink-400 ${dateWithControls ? 'min-w-0 shrink' : shortcuts ? '' : 'mt-1'}`}>
      {condensed ? formatShortDate(today) : headerWidth < 380 ? formatCompactDate(today) : formatFullDate(today)}
    </Text>
  ) : null;
  const controls = (
    <View className={`max-w-full flex-row flex-wrap items-center ${dateWithControls ? 'justify-between gap-2'
      : shortcuts && directBillReview ? 'justify-between gap-[4px]' : phoneToolbar ? 'ml-auto shrink-0 justify-end'
      : shortcuts ? 'justify-end gap-[4px]' : 'gap-1 sm:gap-2'}`}>
      {dateWithControls ? overviewDate : null}
      {directBillReview ? (
        <Button label={weeklyReviewLabel} variant="secondary" className="min-h-11 px-3 py-2"
          onPress={(event) => open('/review', event.currentTarget, () => overviewHeading.current)} />
      ) : null}
      {settingsControls}
    </View>
  );
  const actions = (
    <OverviewActions width={phoneToolbar ? phoneActionWidth : actionWidth} fontScale={textScale} add={add} addRef={addAction} firstTransaction={firstTransaction} needsAccount={!!setup}
      reviewHiddenAccounts={setup === 'hidden'}
      controls={shortcuts ? controls : undefined} phoneToolbar={phoneToolbar} weeklyInToolbar={weeklyInToolbar} billsShortcut={billsShortcut}
      weeklyRef={weeklyRef} queueRef={queueRef}
      weekly={(event) => open({ pathname: '/review', params: { currency } }, event.currentTarget,
        () => (phoneToolbar ? optionsTrigger.current : null) ?? addAction.current)}
      review={reviewAction} queue={reviewQueue}
      issue={!unavailable && reviewFailed ? (reviewChanged ? 'Account access changed.' : 'Review count unavailable.') : null}
      retry={() => { if (reviewChanged) retry(); void review.refetch(); }} />
  );
  const actionRowClass = shortcuts ? (condensed || landscapeToolbar ? 'gap-[6px] pb-[8px]' : shortPhoneOverview ? 'gap-2 pb-2' : 'gap-2 pb-3 sm:pb-5')
    : `max-w-full flex-row flex-wrap items-center gap-x-3 gap-y-2 ${showActions && !inlineActions ? 'w-full justify-between' : 'justify-end'}`;
  const budgetSnapshot = monthlyBudgetAmounts?.room &&
    (monthlyBudgetAmounts.headline || (monthlyBudgetAmounts.cap.status === 'unplanned' && monthlyBudgetAmounts.total.status === 'unplanned')) ? (
      <BudgetSnapshot variant="overview" total={monthlyBudgetAmounts.total} summary={monthlyBudgetAmounts.headline}
        overLimitCount={monthly?.overLimitCount ?? 0}
        irregularCents={monthlyBudgetAmounts.irregularCents} month={monthName} onPress={budget}
        onStart={() => router.navigate({ pathname: '/(tabs)/budget', params: { fromOverview: 'starter' } })} />
    ) : null;
  const showAccountSetup = details && !hasAccounts;
  const showSetupBudget = showAccountSetup && prefs.ready && budgetVisible;
  // Keep the setup and Budget in the same reading order and mounted as the workspace reflows.
  const pairSetupAndBudget = showSetupBudget && !skipSetup && !shortcuts && verified && layoutWidth >= 880 &&
    !periodFallback && !budgetUnavailable && !!budgetSnapshot && period.isSuccess && !period.isPlaceholderData &&
    budgetQueries.every((query) => query.isSuccess && !query.isPlaceholderData);
  const cards: Record<OverviewCard, ReactNode> = {
    trend: (
      <TrendPanel allowPreview={phoneOverview || landscapeChart} data={unavailable ? undefined : chart.data} summary={summary} currency={currency} currencies={currencies}
        revealChart={width < BREAKPOINTS.md || landscapeChart ? revealChart : undefined}
        onCurrency={choose} preset={preset} onPreset={setPreset}
        error={historyError}
        balancesStale={unavailable} includesBankBalances={includesBankBalances}
        retry={() => earliestFailed ? earliest.refetch() : chart.refetch()}
        noBalanceHistory={noBalanceHistory} todayBalance={todayBalance} updateBalance={updateBalance}
        earlierBalances={earlierBalances}
        openAccounts={openAccounts} openCombined={openCombined} openCashFlow={preset !== 'ALL' || earliest.isSuccess ? cashFlowReport : undefined}
        balanceDetails={!unavailable && household ? (details) => (
          <BalanceChanges key={`${details.metric}-${currency}-${preset}-${details.first.date}-${details.last.date}`}
            scope={{ ...details, viewerId: profile.id, householdId: household }} accounts={accounts} labels={labels}
            chartVersion={chart.dataUpdatedAt} refresh={() => { retry(); void chart.refetch(); }} />
        ) : undefined}
        display={trendDisplay} onDisplay={setTrendDisplay} historyScope={historyScope} summaryLayout={summaryGrid}
        wideLayout={Boolean(gridReady)} />
    ),
    budget: periodFallback ?? (budgetUnavailable ? (
      <Card><ErrorNotice message={budgetQueries.some((query) => query.isPaused) ? 'Reconnect to check your budget.' : 'Your budget couldn’t load.'} onRetry={() => budgetQueries.forEach((query) => { void query.refetch(); })} /></Card>
    ) : budgetQueries.some((query) => query.isPending) ? <Card><BusyPanel /></Card> : budgetSnapshot ?? (
      <Card className="gap-3 p-5">
        <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">This month’s budget exceeds the supported range.</Text>
        <Button label="Review limits" variant="secondary" onPress={budget} />
      </Card>
    )),
    cash: periodFallback ?? (monthly && <CashSnapshot key={JSON.stringify([monthlyAccountKey, currency, month, today])}
      variant="overview" report={monthly.report} month={monthName} range={{ start: month, end: today }} currency={currency} onPress={reports}
      wideLayout={Boolean(gridReady)}
      savingsInReview={details && savingsRateNeedsReview(monthly.report, monthly.inflows)}
      incomeReview={details ? (
        <UncategorizedIncomeReview evidence={monthly.inflows} currency={currency} range={{ start: month, end: today }} period={monthly.report}
          className="border-t border-ink-100 px-4 pt-3 dark:border-ink-800 sm:px-6" />
      ) : null} />),
    activity: (
      <Activity rows={rows} today={today} textScale={textScale} compact={phoneOverview && displayedCards[0] !== 'activity'}
        compactSpacing={shortPhoneOverview} summaryLayout={summaryGrid}
        onAll={!activityFailed && rows.length > 0 ? activity : undefined}
        footer={weeklyAfterActivity ? (
          <View className="mx-5 border-t border-ink-100 pt-1 dark:border-ink-800 sm:mx-6">
            <Pressable ref={weeklyRef} accessibilityRole="button" accessibilityLabel={weeklyReviewLabel}
              accessibilityHint="Compare the last seven days with the previous seven"
              className={`min-h-[44px] android:min-h-[48px] min-w-0 flex-row items-center gap-2 rounded-xl px-1 py-2 hover:bg-mint-50 active:bg-mint-100 dark:hover:bg-mint-950 dark:active:bg-mint-900 ${focus}`}
              onPress={(event) => open({ pathname: '/review', params: { currency } }, event.currentTarget,
                () => phoneWeekly.current ?? optionsTrigger.current ?? activityHeading.current ?? overviewHeading.current)}>
              <Ionicons name="calendar-outline" size={17} color={colors.accent} accessible={false} aria-hidden />
              <Text className="min-w-0 flex-1 text-sm font-semibold text-mint-700 dark:text-mint-300 web:[overflow-wrap:anywhere]">
                {weeklyReviewLabel}
              </Text>
              <Ionicons name="arrow-forward" size={17} color={colors.accent} accessible={false} aria-hidden />
            </Pressable>
          </View>
        ) : undefined}
        heading={activityHeading} onRow={(id, opener) => open({ pathname: '/transaction/[id]', params: { id } },
          opener, () => activityHeading.current ?? addAction.current)}
        fallback={activityFailed ? (
          <ErrorNotice message={unavailable ? 'Refresh to verify recent activity.' : activityChanged ? 'Your accounts changed. Refresh to check recent activity.'
            : recent.isPaused || categories.isPaused ? 'Reconnect to load recent activity.' : 'Recent transactions couldn’t load.'}
            onRetry={() => { if (unavailable || activityChanged) retry(); else { void recent.refetch(); void categories.refetch(); } }} />
        ) : firstTransaction || firstLinkedLedger ? (
          <FirstActivity linked={firstLinkedLedger} importRef={importTrigger} importDisabled={importWhileSyncing}
            onImport={canImportActivity ? importActivity : undefined} />
        ) : emptyActivity ? (
          <View className="gap-3 px-5 pb-3 pt-1 sm:px-6">
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              {setup ? ACTIVITY_SETUP_HELP[setup]
                : emptyActivity.canImportLinked ? 'No transactions yet. Wait for any bank sync to finish before importing the same dates. Choose the existing account and review possible duplicates.'
                  : emptyActivity.hasLinkedLedger ? 'No transactions yet. Bank activity appears here after it syncs.' : 'Recorded transactions will appear here.'}
            </Text>
            {canImportActivity ? (
              <Button ref={importWhileSyncing ? undefined : importTrigger} variant="secondary" label="Import transactions" className="self-start"
                disabled={importWhileSyncing} onPress={importActivity} />
            ) : null}
          </View>
        ) : recent.isPending || categories.isPending || rows.length === 0 ? (
          <View className="gap-2 px-5 pb-3 pt-1 sm:px-6">
            <Text role="status" aria-live="polite" accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              Checking recent activity…
            </Text>
            <View aria-hidden className="min-h-11 justify-center">
              <Skeleton className="h-3 w-32 max-w-full" />
            </View>
          </View>
        ) : null} />
    ),
    bills: (
      <ComingUp entries={bills} today={today}
        hasTrackedBills={recurring.hasSavedBillSchedules}
        onPress={openBills}
        onDay={(billDay) => router.navigate({ pathname: '/(tabs)/bills', params: { fromOverview: 'calendar', billDay } })}
        onAdd={() => router.navigate({ pathname: '/(tabs)/bills', params: { fromOverview: 'add' } })}
        fallback={billRead === 'unavailable' ? (
          <ErrorNotice message={billOffline ? 'Reconnect to check upcoming bills.' : unavailable || billAccessChanged
            ? 'Refresh to verify the upcoming bill schedule.' : 'Bill estimates couldn’t load.'}
            onRetry={() => { if (unavailable || billAccessChanged) retry(); if (!unavailable) void recurring.refetch(); }} />
        ) : billRead === 'partial' ? (
          <Text className="p-5 text-sm text-ink-600 dark:text-ink-400">Some history is unavailable. Check Bills for partial estimates.</Text>
        ) : billRead === 'checking' ? (
          <View>
            <Text role="status" aria-live="polite" accessibilityLiveRegion="polite" className="px-5 pt-2 text-sm text-ink-600 dark:text-ink-300">
              Checking upcoming bills…
            </Text>
            <BusyPanel />
          </View>
        ) : null} />
    ),
    goal: (
      <Card className="overflow-hidden">
        <Pressable onPress={() => router.navigate({ pathname: '/(tabs)/plan', params: { section: 'goals', goalLocation: goalLocation ?? 'auto' } })}
          accessibilityRole="button" className={`gap-3 rounded-[22px] p-5 hover:bg-ink-50 dark:hover:bg-ink-800 sm:p-6 ${focus}`}>
          <View className="flex-row items-center gap-3">
            <Ionicons name="flag-outline" color={colors.accent} size={20} accessible={false} aria-hidden />
            <Text className="flex-1 text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50">
              {goal?.name ?? (goalError || goalPending ? 'Savings goals' : 'Set a savings goal')}
            </Text>
            <Ionicons name="arrow-forward" color={colors.textMuted} size={18} accessible={false} aria-hidden />
          </View>
          {estimate && projection ? (
            <>
              <View className="h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                <View className="h-full rounded-full bg-mint-600 dark:bg-mint-400" style={{ width: `${estimate.progress * 100}%` }} />
              </View>
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                {formatMoney(projection.savedCents)} of {formatMoney(projection.targetCents)}{currency !== 'USD' ? ' USD' : ''}
                {estimate.remainingCents === 0 ? ' · Goal reached' : estimate.completionDate ? ` · Estimated ${formatMonthLabel(estimate.completionDate)}` : ''}
              </Text>
              {syncedGoal?.funding ? (
                <Text className="text-xs text-ink-600 dark:text-ink-400">
                  {syncedGoal.funding.accountName ?? 'Linked account'}
                  {syncedGoal.funding.observedOn ? ` · As of ${formatFullDate(syncedGoal.funding.observedOn)}` : ''}
                </Text>
              ) : null}
            </>
          ) : !goalPending || goalError ? (
            <Text className="text-sm leading-5 text-ink-500 dark:text-ink-400">
              {goalError ? 'Open Plan to reload your goals.'
                : syncedGoal?.funding ? 'Progress paused. Check the linked account in Plan.'
                  : 'See how much to put aside each month for a target date.'}
            </Text>
          ) : null}
        </Pressable>
      </Card>
    ),
    spending: periodFallback ?? (monthly && <TopSpending key={currency} rows={monthly.spending} currency={currency} month={monthName}
      onReport={reports} overviewHeading={overviewHeading} />),
    balances: <AccountBalances accounts={accounts} labels={labels} currency={currency} openAccounts={openAccounts} stale={unavailable} />,
  };
  return <SpendingEvidenceAccounts accounts={verified ? accounts : undefined} viewerId={profile.id} householdId={household}>
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView ref={scroll} contentContainerClassName="pb-16"
        refreshControl={<RefreshControl refreshing={reloading} onRefresh={reload} tintColor={colors.accent} />}>
        <View ref={scrollContent} collapsable={false} className={`w-full max-w-[1272px] self-center ${condensed ? 'px-[16px]' : 'px-4 sm:px-7 lg:px-9'}`}>
          {textScaleProbe}
          <View className={shortcuts ? undefined : 'flex-row flex-wrap items-center justify-between gap-y-3 pt-4 sm:pt-7 gap-x-3 pb-3 sm:pb-5'}>
            <View className={shortLandscape ? 'flex-row flex-wrap items-center justify-between gap-[6px] py-[6px]'
              : condensed ? 'gap-[6px] py-[8px]' : shortcuts ? `${compactPageRow} pt-4 pb-2` : 'min-w-[112px] max-w-full flex-1'}>
              <View className={condensed ? 'min-w-0 max-w-full flex-row flex-wrap items-baseline justify-between gap-x-[8px]' : shortcuts ? 'min-w-0 max-w-full grow' : 'min-w-0'}>
                <Text ref={overviewHeading} tabIndex={Platform.OS === 'web' ? -1 : undefined}
                  accessibilityRole="header" aria-level={1} className={condensed ? 'min-w-0 max-w-full text-xl font-display web:font-bold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]'
                    : shortcuts ? compactPageTitle : 'font-display web:font-bold tracking-[-1.25px] web:[overflow-wrap:anywhere] text-ink-900 dark:text-ink-50 text-3xl sm:text-[36px] sm:leading-[44px]'}>Overview</Text>
                {dateWithControls ? null : overviewDate}
              </View>
              {shortcuts}
            </View>
            {/* Keep the focused controls mounted when text growth wraps this row. */}
            <View testID="overview-actions" className={actionRowClass} {...(phoneToolbar && optionsOpen ? inlineEscape(() => {
              optionsFocus.request('options');
              setOptionsOpen(false);
            }) : {})}>
              {showActions ? actions : null}
              {!shortcuts || !showActions ? controls : null}
              {phoneToolbar && optionsOpen ? (
                <View nativeID="overview-options" role="group" accessibilityLabel="Overview tools"
                  className="gap-[2px] rounded-xl border border-ink-200 bg-white p-[4px] dark:border-ink-800 dark:bg-ink-900">
                  {weeklyInTools ? <OverviewToolButton ref={weeklyRef} label={weeklyReviewLabel} onPress={() => {
                    setOptionsOpen(false);
                    open(billOnlyReview ? '/review' : { pathname: '/review', params: { currency } },
                      optionsTrigger.current, () => optionsTrigger.current ?? overviewHeading.current);
                  }} /> : null}
                  <OverviewToolButton ref={prefs.trigger} label="Edit overview" disabled={!prefs.ready} onPress={prefs.edit} />
                  <OverviewToolButton label={refreshLabel} disabled={refreshDisabled} onPress={refreshAction} />
                </View>
              ) : null}
            </View>
          </View>
          {privacy.error ? (
            <ErrorNotice message={privacy.error === 'read' ? 'Couldn’t read your preference. Details are hidden until you show them.'
              : 'Couldn’t save this view on your device. It may change when you reopen Mintea.'}
              onRetry={() => { void privacy.setHidden(privacy.hidden); }} />
          ) : null}
          {unavailable ? <ErrorNotice message={details && summary ? 'Showing the last loaded balances. Try again to reload accounts from Mintea.'
            : 'Couldn’t reload accounts from Mintea.'} onRetry={retry} /> : null}
          {details ? <><PlaidConnectionFeedback /><RefreshFeedback state={sync} /></>
            : syncingBanks || sync.notice?.kind === 'deferred' ? <RefreshFeedback state={sync} />
            : sync.notice?.kind === 'paused' ? <ErrorNotice message="Bank refresh is paused." />
            : sync.notice?.severity === 'warning' ? <ErrorNotice message="Bank activity may be out of date." onRetry={refresh} /> : null}
          {details && !chartVisible && (currencies.length > 1 || currency !== 'USD') ? (
            <View className="mb-4 flex-row flex-wrap items-center gap-2">
              <View className="flex-row flex-wrap items-center gap-2" accessibilityRole="radiogroup" accessibilityLabel="Overview currency"
                {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
                {currencies.map((option) => (
                  <Pressable key={option} accessibilityRole="radio" aria-checked={currency === option}
                    tabIndex={Platform.OS === 'web' ? currency === option ? 0 : -1 : undefined}
                    accessibilityState={{ checked: currency === option }} onPress={() => choose(option)}
                    className={`min-h-11 justify-center rounded-full px-4 ${currency === option
                      ? 'bg-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-300 dark:bg-mint-300 dark:focus-visible:ring-ink-950'
                      : `bg-ink-100 dark:bg-ink-800 ${focus}`}`}>
                    <Text className={`text-sm font-semibold ${currency === option ? 'text-white dark:text-ink-950' : 'text-ink-700 dark:text-ink-200'}`}>{option}</Text>
                  </Pressable>
                ))}
              </View>
              {currencies.length > 1 ? <CombinedBalanceLink onPress={openCombined} /> : null}
            </View>
          ) : null}
          <View ref={gridContent} className="gap-3 sm:gap-5" onLayout={(event) => setContentWidth(event.nativeEvent.layout.width)}
            {...(grid ? { dataSet: { overviewGrid: grid } } : {})}>
            {showAccountSetup ? (
              <View testID="overview-account-setup" className={`gap-3 sm:gap-5 ${pairSetupAndBudget ? 'flex-row items-start' : ''}`}>
                <View className={pairSetupAndBudget ? 'min-w-0 flex-[1.4]' : 'min-w-0'}>
                  {skipSetup ? (
                    <Button ref={setupFocus.target('resume')} label="Show account setup" variant="secondary" className="self-start"
                      onPress={() => { setupFocus.request('setup'); setSkipSetup(false); }} />
                  ) : (
                    <AccountSetupCard householdId={household} nextFocus={addAction} headingRef={setupFocus.target('setup')}
                      onSkip={() => { setupFocus.request('resume'); setSkipSetup(true); }}
                      firstAccount={!!removalPages && !canRecover} recoveryAction={canRecover ? (
                        <Button label={reviewRemovedAccountsCommand.label} variant="secondary" className="self-start"
                          onPress={() => router.navigate(reviewRemovedAccountsCommand.href)} />
                      ) : null}
                      secondaryAction={!budgetVisible || periodError || budgetUnavailable ? (
                        <Button label="Open Budget" variant="ghost" className="px-2.5" onPress={budget} />
                      ) : null} />
                  )}
                </View>
                {showSetupBudget ? (
                  <View className={pairSetupAndBudget ? 'min-w-0 flex-1' : 'min-w-0'}
                    {...(Platform.OS === 'web' ? { dataSet: { overviewCard: 'budget' } } : {})}>
                    {cards.budget}
                  </View>
                ) : null}
              </View>
            ) : null}
            {!prefs.ready || !privacy.ready ? (
              <Card>
                <Text role="status" accessibilityLiveRegion="polite" className="px-5 pt-5 text-sm text-ink-600 dark:text-ink-300">
                  Loading overview preferences…
                </Text>
                <BusyPanel />
              </Card>
            ) : !details ? (
              <PrivateOverview visible={visible} month={monthName} currency={currency} width={layoutWidth} reveal={reveal}
                budget={periodError || budgetQueries.some(unavailableRead) ? 'unavailable'
                  : period.isFetching || period.isPending || budgetQueries.some((query) => query.isFetching || query.isPending) ? 'checking'
                  : !monthlyBudgetAmounts?.room ? 'unavailable' : monthlyBudgetAmounts.headline ??
                    (monthlyBudgetAmounts.cap.status !== 'unplanned' || monthlyBudgetAmounts.total.status !== 'unplanned' ? 'unavailable'
                      : monthlyBudgetAmounts.irregularCents !== undefined ? 'irregular' : 'unplanned')}
                cash={periodError ? 'unavailable' : period.isFetching || period.isPending ? 'checking' : monthly?.report ?? 'unavailable'}
                bills={billRead === 'unavailable' || billRead === 'partial' ? 'unavailable'
                  : billRead === 'checking' ? 'checking'
                  : { tracked: bills.some(({ bill }) => !!bill.plan), estimated: bills.some(({ bill }) => !bill.plan) }} />
            ) : !visible.length ? (
              <Card className="gap-4 p-5">
                <Text className="text-base leading-6 text-ink-700 dark:text-ink-200">
                  {hasAccounts ? `Budgets are in USD. Choose other cards to see your ${currency} activity.`
                    : 'Show the Budget card to see your spending limits here.'}
                </Text>
                <Button label="Edit overview" onPress={prefs.edit} />
              </Card>
            ) : showAccountSetup ? null : overviewRows(displayedCards, true).map((group) => {
              // Keep Activity, Bills and Goals in the same keyed groups so
              // restoring the summaries leaves their controls mounted.
              const row = compactFirstOverview ? {
                ...group,
                first: group.first.filter((id) => id !== 'cash' && id !== 'spending'),
                second: group.second.filter((id) => id !== 'cash' && id !== 'spending'),
              } : group;
              if (!row.first.length && !row.second.length) return null;
              const { horizontal, pairSummaries } = overviewRowLayout(row, layoutWidth);
              // Fill a short companion stack without stretching a balance card beside a long ledger.
              const stretch = horizontal && row.second.length === 2 && (
                (row.first[0] === 'trend' && !unavailable && noBalanceHistory && rows.length <= 2 && row.second[0] === 'activity') ||
                (row.first[0] === 'cash' && bills.length <= 1)
              );
              const columns = stretch ? 'flex-row items-stretch' : 'flex-row items-start';
              const groupGap = shortPhoneOverview && row.first[0] === 'trend' ? 'gap-2' : 'gap-3 sm:gap-5';
              return (
                <View key={group.first[0]} {...overviewCardGroup} className={`${groupGap} ${horizontal ? columns : ''}`}>
                  {(['first', 'second'] as const).map((side) => {
                    const column = row[side];
                    if (!column.length) return null;
                    const pairs = pairSummaries && column.length === 2;
                    return (
                      <View key={side} {...overviewCardGroup} className={`min-w-0 gap-3 sm:gap-5 ${horizontal ? (row.weight === side ? 'flex-[1.65]' : 'flex-1') : pairs ? 'flex-row' : ''}`}>
                        {column.map((id) => (
                          <View key={id} {...(Platform.OS === 'web' ? { dataSet: { overviewCard: id } } : {})}
                            className={`min-w-0 ${pairs ? 'flex-1' : ''} ${stretch && side === 'first' ? 'grow' : ''}`}>
                            {cards[id]}
                          </View>
                        ))}
                      </View>
                    );
                  })}
                </View>
              );
            })}
          </View>
        </View>
      </ScrollView>
      <AccountPicker visible={pickerVisible} accounts={orderedPickerAccounts} recordedToday={recordedToday} qualifiers={historyQualifiers}
        subtitle={choosingToday ? 'Choose where to record today’s balance'
          : updatingBalance ? 'Choose where to update a balance' : 'Choose where to record earlier balances'}
        returnFocusRef={choosingToday ? todayPickerReturnFocus : updatingBalance ? updatePickerReturnFocus : historyTrigger}
        dismissWithoutAnimation={Platform.OS === 'android'} onDismiss={finishBalanceChoice}
        onClose={() => {
          if (balanceChoice?.id === null && currentBalanceChoice.current === balanceChoice) changeBalanceChoice(null);
        }}
        onSelect={(account) => {
          if (!balanceChoice || !pickerVisible || currentBalanceChoice.current !== balanceChoice ||
              !pickerAccounts.some(({ id }) => id === account.id)) return;
          if (Platform.OS !== 'web') Keyboard.dismiss();
          changeBalanceChoice({ purpose: balanceChoice.purpose, id: account.id });
        }} />
      {prefs.editor}
    </SafeAreaView>
  </SpendingEvidenceAccounts>;
}
