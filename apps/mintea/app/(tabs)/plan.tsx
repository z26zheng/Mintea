import { ProfileShortcut } from '../../components/AppNavigation';
import { useAuth } from '../../lib/auth';
import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { HouseholdCalendar, type Calendar } from '../../lib/householdCalendar';
import { useReportingDate } from '../../lib/useReportingDate';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { AccessibilityInfo, AppState, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { onlineManager } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { applySavingsEstimateChange, isPlanningAmount, isPortfolioDebtForecast, isSavingsSyncUnavailable, readCashFlowScenarios, type CashDebtForecastPlan, type SavedCashFlowScenario, type SavingsEstimateChange, type SavingsGoal, type SyncedSavingsGoal } from '@mintea/core';

import { RequireAuth } from '../../components/RequireAuth';
import { BudgetDialog } from '../../components/budget/BudgetDialog';
import { CashFlowWorkspace } from '../../components/planning/CashFlowWorkspace';
import { DebtPayoff, type DebtMode } from '../../components/planning/DebtPayoff';
import { FamilySavingsGoals } from '../../components/planning/FamilySavingsGoals';
import type { RevealBudgetPurchase } from '../../components/planning/ForecastPurchaseCheck';
import { initialGoalLocation } from '../../components/planning/planNavigation';
import { SavingsFundingEditor } from '../../components/planning/SavingsFundingEditor';
import { SavingsGoals } from '../../components/planning/SavingsGoals';
import { usePlanProfile } from '../../components/planning/usePlanAccounts';
import { Button, Card, DecorativeIcon, ErrorNotice, IconBadge, IconButton, PageHeader, SegmentedControl, Skeleton } from '../../components/ui';
import { useBreakpoint } from '../../lib/breakpoints';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { retainedReview } from '../../lib/retainedReview';
import { useTheme } from '../../lib/theme';
import { MAX_LOCAL_GOALS, usePlanningWorkspace } from '../../lib/usePlanningWorkspace';

type Section = 'goals' | 'debt' | 'cashflow';
type DeviceSavingReview = {
  scope: string;
  sessionScope: object;
  isCurrentSession: () => boolean;
  goals: readonly SavingsGoal[];
  scenarios: readonly SavedCashFlowScenario[];
};
const listenOnline = (listener: () => void) => onlineManager.subscribe(listener);
const isOnline = () => onlineManager.isOnline();
const deviceReviewVisible = () => Platform.OS === 'web'
  ? typeof document !== 'undefined' && document.visibilityState === 'visible' : AppState.currentState === 'active';

const GOAL_LOCATIONS = [
  { value: 'synced' as const, label: 'Synced' },
  { value: 'local' as const, label: 'Local' },
  { value: 'family' as const, label: 'Family' },
];

const SECTIONS = [
  { value: 'goals' as const, label: 'Savings', icon: 'flag-outline' as const },
  { value: 'debt' as const, label: 'Debt payoff', icon: 'trending-down-outline' as const },
  { value: 'cashflow' as const, label: 'Cash flow', icon: 'pulse-outline' as const },
];

function syncErrorMessage(error: Error): string {
  if (isSavingsSyncUnavailable(error)) return 'Goal sync is unavailable. You can continue with local goals.';
  if ('code' in error && ['22023', '23505', '40001', '42501'].includes(String(error.code))) return error.message;
  return 'Could not verify synced goals. Check your connection and try again.';
}

function PlanNavigation({ section, select, cashFlowTab }: {
  section: Section; select: (section: Section) => void; cashFlowTab: RefObject<View | null>;
}) {
  const { colors, isDark } = useTheme();
  return (
    <View role="group" accessibilityLabel="Planning tools" className="flex-row gap-1 rounded-2xl border border-ink-200 bg-white p-1 dark:border-ink-800 dark:bg-ink-900">
      {SECTIONS.map(({ value, label, icon }) => {
        const active = value === section;
        return (
          <Pressable key={value} ref={value === 'cashflow' ? cashFlowTab : undefined}
            accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active }} aria-pressed={active}
            onPress={() => select(value)}
            className={`min-h-11 min-w-0 flex-1 flex-row items-center justify-center gap-1.5 rounded-xl px-1 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${active
              ? 'bg-mint-800 dark:bg-mint-200' : 'hover:bg-ink-50 dark:hover:bg-ink-800'}`}>
            <View className="hidden sm:flex"><DecorativeIcon name={icon} size={18} color={active ? isDark ? '#1A3C25' : '#FFFFFF' : colors.textMuted} /></View>
            <Text className={`shrink text-center text-sm font-semibold ${active ? 'text-white dark:text-mint-950' : 'text-ink-700 dark:text-ink-200'}`}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function PlanCalendar() {
  const focused = useIsFocused();
  const { isCompact } = useBreakpoint();
  const { userId, profile } = usePlanProfile(focused);
  return (
    <HouseholdCalendar reader={userId} profile={profile} fallbackHeader={isCompact ? (
      <PageHeader title="Plan" action={<ProfileShortcut placement="header" current="plan" />} />
    ) : null}>
      {(calendar) => <Plan calendar={calendar} />}
    </HouseholdCalendar>
  );
}

function Plan({ calendar }: { calendar: Calendar }) {
  const { sessionScope, isCurrentSession } = useAuth();
  const { ready: calendarReady, profile: { data: { timezone, id: reader, household_id: householdId } } } = calendar;
  const router = useRouter();
  const focused = useIsFocused();
  const online = useSyncExternalStore(listenOnline, isOnline, isOnline);
  const params = useLocalSearchParams<{ section?: string; goalLocation?: string; task?: string }>();
  const section: Section = params.section === 'debt' || params.section === 'cashflow' ? params.section : 'goals';
  const returnFromOverdueBill = section === 'cashflow' && params.task === 'overdue-bill-return';
  const cashFlowTab = useRef<View>(null);
  const [visited, setVisited] = useState<Section[]>([section]);
  const [debtMode, setDebtMode] = useState<DebtMode>('compare');
  const [debtForecast, setDebtForecast] = useState<CashDebtForecastPlan | null>(null);
  const reviewedPortfolio = debtForecast && isPortfolioDebtForecast(debtForecast) ? debtForecast : null;
  const [checkingGoals, setCheckingGoals] = useState(false);
  const [checkedScope, setCheckedScope] = useState<string | null>(null);
  const [fundingOpened, setFundingOpened] = useState<SyncedSavingsGoal | null>(null);
  const [deviceSavingReview, setDeviceSavingReview] = useState<DeviceSavingReview | null>(null);
  const activeDeviceReview = useRef<DeviceSavingReview>(null);
  const goalCheck = useRef(0);
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const savingsGuideHeading = useRef<Text>(null);
  const revealBudgetPurchase = useCallback<RevealBudgetPurchase>((title, current) => {
    if (!current()) return;
    if (Platform.OS === 'web') {
      const element = title as unknown as HTMLElement;
      if (!element.isConnected || element.closest('[inert], [aria-hidden="true"]')) return;
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: 'center', inline: 'nearest' });
      return;
    }
    const focusTitle = () => { if (current()) AccessibilityInfo.sendAccessibilityEvent(title, 'focus'); };
    if (!scrollContent.current) { focusTitle(); return; }
    title.measureLayout(scrollContent.current, (_x, y) => {
      if (!current()) return;
      scroll.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
      focusTitle();
    }, focusTitle);
  }, []);
  const workspace = usePlanningWorkspace({ reviewContributions: true });
  const today = useReportingDate(timezone);
  useFocusEffect(useCallback(() => {
    if (!calendarReady || !focused || !returnFromOverdueBill) return;
    const frame = requestAnimationFrame(() => {
      const target = cashFlowTab.current;
      if (target) {
        if (Platform.OS === 'web') focusReturnedControl({ opener: target, fallback: () => null }, document);
        else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      }
      router.setParams({ task: undefined });
    });
    return () => cancelAnimationFrame(frame);
  }, [calendarReady, focused, householdId, reader, returnFromOverdueBill, router, today]));
  const state = workspace.data;
  const reloadGoals = workspace.sync.reload;
  const reloadReceipts = workspace.sync.reloadReceipts;
  const goalsPending = online && !workspace.sync.paused && workspace.sync.loading;
  const savingsScope = workspace.sync.scope && `${workspace.sync.scope}:${today}`;
  const goalLocation = params.goalLocation === 'family' ? 'family' : initialGoalLocation({
    selected: params.goalLocation,
    syncLoading: goalsPending,
    syncAvailable: workspace.sync.available && !workspace.sync.loadError,
    syncedCount: workspace.sync.goals.length,
    hasLocalPlan: workspace.localGoals.length > 0,
  });
  const showDeviceSaving = section === 'cashflow' || (section === 'goals' && goalLocation === 'local');
  const canChangeDeviceSaving = showDeviceSaving && focused && calendarReady && workspace.canRemember && !workspace.savingBlocked;
  const deviceSavingScope = `${reader}:${householdId}:${section}`;
  const reviewingDeviceSaving = canChangeDeviceSaving && state?.remember && deviceSavingReview?.scope === deviceSavingScope
    && deviceSavingReview.sessionScope === sessionScope
    && deviceSavingReview.goals === workspace.localGoals && deviceSavingReview.scenarios === state.scenarios ? deviceSavingReview : null;
  useLayoutEffect(() => {
    if (!deviceSavingReview) return;
    function retire() {
      if (activeDeviceReview.current === deviceSavingReview) activeDeviceReview.current = null;
    }
    function discard() {
      retire();
      setDeviceSavingReview((current) => current === deviceSavingReview ? null : current);
    }
    // React may reconnect effects with their previous state after hiding this view.
    // Only opening the dialog can authorize the removal again.
    if (!reviewingDeviceSaving || activeDeviceReview.current !== deviceSavingReview || !deviceReviewVisible()) {
      discard();
      return;
    }
    if (Platform.OS === 'web') {
      const visibility = () => { if (!deviceReviewVisible()) discard(); };
      document.addEventListener('visibilitychange', visibility);
      return () => { document.removeEventListener('visibilitychange', visibility); retire(); };
    }
    const subscription = AppState.addEventListener('change', (next) => { if (next !== 'active') discard(); });
    return () => { subscription.remove(); retire(); };
  }, [deviceSavingReview, reviewingDeviceSaving]);

  function closeDeviceReview(expected: DeviceSavingReview, remove: boolean) {
    if (activeDeviceReview.current !== expected) return;
    if (remove && workspace.isSaving) return;
    const canRemove = remove && deviceReviewVisible() && expected.isCurrentSession();
    activeDeviceReview.current = null;
    setDeviceSavingReview((current) => current === expected ? null : current);
    if (canRemove) void workspace.update((previous) => {
      if (!expected.isCurrentSession()) throw new Error('Your sign-in changed. Review device saving again.');
      if (previous.goals !== expected.goals || previous.scenarios !== expected.scenarios) {
        throw new Error('Your plans changed. Review device saving again.');
      }
      return { ...previous, remember: false };
    }).catch(() => {});
  }

  const verifiedGoals = workspace.sync.available && !workspace.sync.loadError;
  const [syncedGoalsOpened, setSyncedGoalsOpened] = useState(verifiedGoals);
  if (verifiedGoals && !syncedGoalsOpened) setSyncedGoalsOpened(true);
  const showSyncedGoals = calendarReady && focused && online && !workspace.sync.paused &&
    !checkingGoals && !!savingsScope && checkedScope === savingsScope && verifiedGoals;
  const fundingGoal = workspace.sync.goals.find((goal) => goal.id === fundingOpened?.id);
  const fundingReview = retainedReview(fundingOpened, showSyncedGoals, fundingGoal);

  const refreshGoals = useCallback(async () => {
    if (!calendarReady || !online || !savingsScope) return;
    const check = ++goalCheck.current;
    setCheckingGoals(true);
    setCheckedScope(null);
    try {
      const result = await reloadGoals({ cancelRefetch: false });
      if (check === goalCheck.current && result.isSuccess && !result.isPaused) {
        void reloadReceipts({ cancelRefetch: false });
        setCheckedScope(savingsScope);
      }
    } finally {
      if (check === goalCheck.current) setCheckingGoals(false);
    }
  }, [calendarReady, online, reloadGoals, reloadReceipts, savingsScope]);

  useFocusEffect(useCallback(() => {
    if (!calendarReady || section !== 'goals' || goalLocation !== 'synced' || !online || !savingsScope) return;
    void refreshGoals();
    const hideGoals = () => {
      goalCheck.current += 1;
      setCheckedScope(null);
      setCheckingGoals(false);
    };
    const onAppState = (active: boolean) => {
      if (active) void refreshGoals();
      else hideGoals();
    };
    const listener = AppState.addEventListener('change', (state) => onAppState(state === 'active'));
    const onVisibility = () => onAppState(document.visibilityState === 'visible');
    if (Platform.OS === 'web') document.addEventListener('visibilitychange', onVisibility);
    return () => {
      listener.remove();
      if (Platform.OS === 'web') document.removeEventListener('visibilitychange', onVisibility);
      hideGoals();
    };
  }, [calendarReady, section, goalLocation, online, savingsScope, refreshGoals]));

  useEffect(() => {
    setVisited((previous) => previous.includes(section) ? previous : [...previous, section]);
    if (section !== 'goals' || params.goalLocation === 'local' || params.goalLocation === 'family') setFundingOpened(null);
  }, [section, params.goalLocation]);

  const transfersTask = section === 'goals' && goalLocation === 'synced' && params.task === 'automated-savings';
  const contributionsTask = section === 'goals' && goalLocation === 'synced' && params.task === 'recurring-contributions';
  const view = section === 'goals' ? `goals:${goalLocation ?? ''}${transfersTask ? ':transfers' : contributionsTask ? ':contributions' : ''}` : section;
  const scrolledView = useRef(view);
  useEffect(() => {
    if (scrolledView.current === view) return;
    scrolledView.current = view;
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [view]);
  useEffect(() => {
    if (!focused || (!transfersTask && !contributionsTask)) return;
    const frame = requestAnimationFrame(() => {
      const heading = savingsGuideHeading.current;
      if (!heading) return;
      if (Platform.OS === 'web') focusReturnedControl({ opener: heading, fallback: () => null }, document);
      else AccessibilityInfo.sendAccessibilityEvent(heading, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [contributionsTask, focused, transfersTask]);

  function saveGoal(goal: SavingsGoal) {
    return workspace.update((previous) => {
      const exists = previous.goals.some((item) => item.id === goal.id);
      if (!exists && previous.goals.length >= MAX_LOCAL_GOALS) throw new Error('This workspace already has five goals.');
      return {
        ...previous,
        goals: exists ? previous.goals.map((item) => item.id === goal.id ? goal : item) : [...previous.goals, goal],
      };
    });
  }

  function recordContribution(id: string, cents: number) {
    return workspace.update((previous) => {
      const goal = previous.goals.find((item) => item.id === id);
      if (!goal) throw new Error('This goal is unavailable.');
      const savedCents = goal.savedCents + cents;
      if (!isPlanningAmount(savedCents)) throw new Error('This amount exceeds the supported savings total.');
      return {
        ...previous,
        goals: previous.goals.map((item) => item.id === id ? { ...item, savedCents } : item),
      };
    });
  }

  function saveLocalEstimate(reviewed: SavingsGoal, change: SavingsEstimateChange) {
    return workspace.update((previous) => {
      const goal = previous.goals.find(({ id }) => id === reviewed.id);
      const updated = applySavingsEstimateChange(goal, reviewed, change);
      if (updated === goal) return previous;
      return { ...previous, goals: previous.goals.map((item) => item.id === updated.id ? updated : item) };
    });
  }

  function saveScenario(scenario: SavedCashFlowScenario, replacing: boolean) {
    return workspace.update((previous) => {
      if (replacing && !previous.scenarios.some(({ id }) => id === scenario.id)) {
        throw new Error('This scenario was removed. Create a new scenario to keep these assumptions.');
      }
      if (previous.scenarios.some(({ id, name }) => id !== scenario.id && name.toLowerCase() === scenario.name.toLowerCase())) {
        throw new Error('Choose a different scenario name.');
      }
      const scenarios = readCashFlowScenarios(replacing
        ? previous.scenarios.map((item) => item.id === scenario.id ? scenario : item)
        : [...previous.scenarios, scenario], null);
      if (!scenarios) throw new Error('Check the scenario assumptions and the number of saved scenarios.');
      return { ...previous, scenarios };
    });
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        keyboardDismissMode={formKeyboardDismissMode(Platform.OS)} contentContainerClassName="pb-16">
        <View ref={scrollContent} collapsable={false} className="w-full max-w-[1272px] self-center gap-4 px-4 pt-4 sm:gap-5 sm:px-7 sm:pt-7 lg:px-9">
          <View className="gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-5">
            <View className="max-w-full flex-row flex-wrap items-center justify-between gap-3">
              <Text accessibilityRole="header" aria-level={1} className="text-3xl font-display web:font-bold tracking-[-1.25px] text-ink-900 dark:text-ink-50 sm:text-[36px] sm:leading-[44px]">Plan</Text>
              <ProfileShortcut placement="header" current="plan" />
            </View>
            <View className="w-full sm:max-w-[500px] lg:flex-1">
              <PlanNavigation section={section} cashFlowTab={cashFlowTab}
                select={(next) => router.setParams({ section: next, task: undefined })} />
            </View>
          </View>

          {workspace.error && (section === 'goals' && goalLocation === 'local' || section === 'cashflow') ? (
            <ErrorNotice message="Could not load your local plan. Try again before saving changes to it." onRetry={() => { void workspace.retry(); }} />
          ) : null}
          {workspace.savingBlocked && showDeviceSaving ? <ErrorNotice message={workspace.savingBlocked} />
            : workspace.saveError && section !== 'debt' ? <ErrorNotice message={workspace.saveError.message} /> : null}

          {visited.includes('goals') || section === 'goals' ? (
            <View className={section === 'goals' ? 'gap-4' : 'hidden'} accessibilityElementsHidden={section !== 'goals'} importantForAccessibility={section === 'goals' ? 'auto' : 'no-hide-descendants'}>
              <View className="gap-2 border-y border-ink-200 py-2 dark:border-ink-800 sm:flex-row sm:items-center sm:gap-4">
                <View role="group" accessibilityLabel="Savings goal location" className="flex-row items-center gap-2 sm:w-[310px]">
                  <SegmentedControl options={GOAL_LOCATIONS} value={goalLocation ?? 'synced'}
                    onChange={(next) => router.setParams({ goalLocation: next, task: undefined })} className="min-w-0 flex-1" />
                  {goalLocation === 'synced' && verifiedGoals ? <IconButton name="refresh-outline" label="Refresh synced goals"
                    disabled={workspace.sync.saving || checkingGoals || !online} onPress={() => { void refreshGoals(); }} /> : null}
                </View>
                <Text className="min-w-0 text-sm leading-5 text-ink-700 dark:text-ink-200 sm:flex-1">
                  {goalLocation !== 'local' && goalLocation !== 'family' ? 'Private across your devices' : goalLocation === 'family' ? 'Shared with selected Family members'
                    : state?.remember ? 'Saved on this device' : 'Available for this session'}
                </Text>
              </View>
              {goalLocation === null ? <Skeleton className="h-36" rounded="2xl" /> : null}
              {online && goalLocation !== 'family' && workspace.sync.loadError ? (
                <Card className="gap-2 rounded-[22px] p-4">
                  <ErrorNotice message={syncErrorMessage(workspace.sync.loadError)} onRetry={() => { void (savingsScope ? refreshGoals() : workspace.retry()); }} />
                  {goalLocation === 'synced' ? <Button label="Open local goals" variant="secondary" onPress={() => router.setParams({ goalLocation: 'local' })} className="self-start" /> : null}
                </Card>
              ) : null}
              {goalLocation === 'synced' && workspace.sync.goalEditor?.notice ? (
                <Text accessibilityLiveRegion="polite" className="text-sm text-ink-700 dark:text-ink-200">
                  {workspace.sync.goalEditor.notice}
                </Text>
              ) : null}
              {section === 'goals' && goalLocation === 'family' ? <FamilySavingsGoals userId={reader} householdId={householdId} /> : null}
              <View className={goalLocation === 'local' ? '' : 'hidden'} accessibilityElementsHidden={goalLocation !== 'local'} importantForAccessibility={goalLocation === 'local' ? 'auto' : 'no-hide-descendants'}>
                {state && !workspace.error ? (
                  <SavingsGoals goals={workspace.localGoals} maxGoals={MAX_LOCAL_GOALS} today={today} saving={workspace.isSaving}
                    active={focused && section === 'goals' && goalLocation === 'local'}
                    onSave={saveGoal} onSaveEstimate={saveLocalEstimate} onContribution={recordContribution}
                    remembered={state.remember}
                    onRemove={(id) => workspace.update((previous) => ({ ...previous, goals: previous.goals.filter((goal) => goal.id !== id) }))} />
                ) : workspace.isPending && !online ? <ErrorNotice message="Connect to open your local savings workspace." />
                  : workspace.isPending ? <Skeleton className="h-36 rounded-2xl" /> : null}
              </View>
              <View className={goalLocation === 'synced' ? 'gap-3' : 'hidden'} accessibilityElementsHidden={goalLocation !== 'synced'} importantForAccessibility={goalLocation === 'synced' ? 'auto' : 'no-hide-descendants'}>
                {contributionsTask ? (
                  <Card className="gap-2 rounded-[22px] p-4">
                    <Text ref={savingsGuideHeading} nativeID="recurring-contributions" tabIndex={-1} accessibilityRole="header" aria-level={2}
                      className="text-base font-semibold text-ink-950 dark:text-ink-50">Plan recurring savings</Text>
                    <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                      Set up, change, or stop a bank transfer in your bank’s app or website.
                    </Text>
                    <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                      On a goal you track by hand, choose Set up recurring contributions or Manage plan. When a contribution is due, choose Review due contribution to record money you’ve set aside or skip that date.
                    </Text>
                    <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                      If your goal tracks a linked balance, use Transfer receipts to review eligible posted transfers. The balance already includes those deposits.
                    </Text>
                  </Card>
                ) : null}
                {transfersTask ? (
                  <Card className="items-start gap-2 rounded-[22px] p-4">
                    <Text ref={savingsGuideHeading} nativeID="automated-savings" tabIndex={-1} accessibilityRole="header" aria-level={2}
                      className="text-base font-semibold text-ink-950 dark:text-ink-50">Test savings transfers</Text>
                    <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
                      Review existing test schedules here. New Dwolla Sandbox transfers are paused. The simulator uses fictional funds in enrolled local test workspaces.
                    </Text>
                    <Button label="Plan recurring savings" variant="secondary" onPress={() => router.setParams({ task: 'recurring-contributions' })} />
                  </Card>
                ) : null}
                {!online || workspace.sync.paused ? (
                  <Card className="items-start gap-3 rounded-[22px] p-4">
                    <ErrorNotice message="Connect to verify synced goals and linked balances." />
                    <Button label="Open local goals" variant="secondary" onPress={() => router.setParams({ goalLocation: 'local' })} />
                  </Card>
                ) : !showSyncedGoals && !workspace.sync.loadError ? <Skeleton className="h-36 rounded-2xl" /> : null}
                <View className={showSyncedGoals ? '' : 'hidden'} accessibilityElementsHidden={!showSyncedGoals} importantForAccessibility={showSyncedGoals ? 'auto' : 'no-hide-descendants'}>
                  {syncedGoalsOpened ? (
                    <SavingsGoals goals={workspace.sync.goals} today={today} saving={workspace.sync.saving} synced goalEditor={workspace.sync.goalEditor}
                      contributionScope={workspace.sync.scope ?? undefined}
                      contributionReview={{
                        receipts: workspace.sync.receipts,
                        timeZone: timezone,
                        onRecent: workspace.sync.recentContributions,
                        onFind: workspace.sync.findContribution,
                        state: workspace.sync.receiptsError
                          ? isSavingsSyncUnavailable(workspace.sync.receiptsError) ? 'unavailable' : 'error'
                          : workspace.sync.receiptsReady ? 'ready' : 'checking',
                        onCheck: async (id) => {
                          const [result, goals] = await Promise.all([
                            reloadReceipts({ cancelRefetch: false, throwOnError: true }), reloadGoals({ cancelRefetch: false }),
                          ]);
                          const goal = goals.isSuccess && !goals.isPaused && goals.data.find((row) => row.id === id);
                          if (result.isPaused || !result.isSuccess || !goal) throw new Error('Could not check contribution status.');
                          return { goal, receipt: result.data.find(({ goal_id }) => goal_id === id) };
                        },
                        onAcknowledge: (id, contributionId) => workspace.sync.mutate({ kind: 'acknowledge-contribution', id, contributionId }),
                        onReverse: (id, revision, contributionId, cents, dueOn) =>
                          workspace.sync.mutate({ kind: 'reverse-contribution', id, revision, contributionId, cents, dueOn }),
                      }}
                      active={focused && section === 'goals' && goalLocation === 'synced'} visible={showSyncedGoals}
                      onManageFunding={({ id }) => {
                        const goal = workspace.sync.goals.find((entry) => entry.id === id);
                        if (goal) setFundingOpened(goal);
                      }}
                      onSave={(goal) => workspace.sync.mutate({ kind: 'save', goal })}
                      onSaveEstimate={(goal, change) => goal.revision === undefined
                        ? Promise.reject(new Error('Reload the goal before saving its estimate.'))
                        : workspace.sync.mutate({ kind: 'save', goal: { ...goal, ...change } })}
                      onContribution={(id, cents, requestId, revision) => revision === undefined
                        ? Promise.reject(new Error('Reload the goal before recording a contribution.'))
                        : workspace.sync.mutate({ kind: 'contribution', id, revision, cents, requestId })}
                      onRemove={(id, revision) => revision === undefined ? Promise.reject(new Error('Reload the goal before removing it.'))
                        : workspace.sync.mutate({ kind: 'remove', id, revision })} />
                  ) : null}
                </View>
              </View>
            </View>
          ) : null}
          {visited.includes('debt') || section === 'debt' ? (
            <View className={section === 'debt' ? '' : 'hidden'} accessibilityElementsHidden={section !== 'debt'} importantForAccessibility={section === 'debt' ? 'auto' : 'no-hide-descendants'}>
              <DebtPayoff today={today} active={calendarReady && section === 'debt'} mode={debtMode} onModeChange={setDebtMode} reviewedPortfolio={reviewedPortfolio}
                onPortfolioChange={() => setDebtForecast((plan) => plan && isPortfolioDebtForecast(plan) ? null : plan)} onForecast={(plan) => {
                setDebtForecast(plan);
                router.setParams({ section: 'cashflow' });
              }} />
            </View>
          ) : null}
          {visited.includes('cashflow') || section === 'cashflow' ? (
            <View className={section === 'cashflow' ? '' : 'hidden'} accessibilityElementsHidden={section !== 'cashflow'} importantForAccessibility={section === 'cashflow' ? 'auto' : 'no-hide-descendants'}>
              <Text className="mb-3 text-sm text-ink-700 dark:text-ink-200">{state?.remember ? 'Scenarios saved on this device' : 'Scenarios last until you close or reload'}</Text>
              <CashFlowWorkspace active={calendarReady && focused && section === 'cashflow'} today={today} scenarios={state?.scenarios ?? []}
                onRevealBudgetPurchase={revealBudgetPurchase} returnFromOverdueBill={returnFromOverdueBill}
                debtPlan={debtForecast} onClearDebtPlan={() => setDebtForecast(null)} onEditDebtPlan={() => {
                  if (debtForecast) setDebtMode(reviewedPortfolio ? 'compare' : 'single');
                  router.setParams({ section: 'debt' });
                }}
                remembered={state?.remember === true} canKeep={state !== undefined && !workspace.error}
                saving={workspace.isSaving} onSave={saveScenario}
                onRemove={(id) => workspace.update((previous) => ({ ...previous, scenarios: previous.scenarios.filter((scenario) => scenario.id !== id) }))} />
            </View>
          ) : null}

          {state && showDeviceSaving ? (
            <Card className="flex-row flex-wrap items-center gap-3 rounded-[22px] p-4 sm:p-5">
              <IconBadge name={state.remember ? 'lock-closed-outline' : 'time-outline'} size={40} tone="neutral" />
              <View className="min-w-[146px] flex-1 gap-0.5">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{state.remember ? 'Device storage is on' : 'Local plans stay in this session'}</Text>
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                  {state.remember ? 'Local goals and kept scenarios are stored securely on this device.'
                    : workspace.canRemember ? 'Choose Save on this device to keep local goals and scenarios after signing out.'
                      : 'Local goals and kept scenarios clear when you sign out, switch accounts, close this tab, or reload it.'}
                </Text>
              </View>
              {workspace.canRemember ? <Button label={state.remember ? 'Turn off device saving' : 'Save on this device'} variant="secondary"
                loading={workspace.isSaving} disabled={!canChangeDeviceSaving} onPress={() => {
                  if (!canChangeDeviceSaving || workspace.isSaving || !isCurrentSession()) return;
                  if (state.remember) {
                    if (!deviceReviewVisible()) return;
                    const review = { scope: deviceSavingScope, sessionScope, isCurrentSession,
                      goals: workspace.localGoals, scenarios: state.scenarios };
                    activeDeviceReview.current = review;
                    setDeviceSavingReview(review);
                  } else {
                    void workspace.update((previous) => {
                      if (!isCurrentSession()) throw new Error('Your sign-in changed. Review device saving again.');
                      return { ...previous, remember: true };
                    }).catch(() => {});
                  }
                }} /> : null}
            </Card>
          ) : null}
        </View>
      </ScrollView>
      {reviewingDeviceSaving ? (
        <BudgetDialog title="Turn off device saving?" close={() => closeDeviceReview(reviewingDeviceSaving, false)}>
          <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
            This removes the saved copies of your local goals and kept cash flow scenarios from this device.
            You can keep using them until this session ends. Turn saving back on before then to keep them for next time.
          </Text>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button label="Keep saving" variant="secondary" onPress={() => closeDeviceReview(reviewingDeviceSaving, false)} />
            <Button label="Remove device copies" variant="danger"
              accessibilityHint={Platform.OS === 'web' ? undefined : 'Local goals and kept cash flow scenarios will stop being saved on this device.'}
              disabled={workspace.isSaving} onPress={() => closeDeviceReview(reviewingDeviceSaving, true)} />
          </View>
        </BudgetDialog>
      ) : null}
      {fundingReview ? (
        <SavingsFundingEditor key={fundingReview.record.id} goal={fundingReview.record} scope={workspace.sync.scope}
          visible={fundingReview.visible && section === 'goals' && goalLocation === 'synced'}
          close={() => setFundingOpened(null)} refresh={reloadGoals} />
      ) : null}
    </SafeAreaView>
  );
}

export default function PlanRoute() {
  return <RequireAuth><PlanCalendar /></RequireAuth>;
}
