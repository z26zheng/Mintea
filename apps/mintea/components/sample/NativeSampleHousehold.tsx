import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type Ref } from 'react';
import {
  AccessibilityInfo, Animated, BackHandler, Easing, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, useWindowDimensions, View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRoute, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  budgetProgress, budgetTotal, estimateSavingsGoal, formatBudgetAmount, formatFullDate, formatMoney, formatShortDate, parseBudgetAmount,
  type RangePreset,
} from '@mintea/core';

import {
  changeSampleCategory, createSampleEdits, sampleAccounts, sampleBills, sampleBillSummary, sampleCashFlow, sampleContributions, sampleDate, sampleGoal, samplePace,
  sampleLimits, sampleRows, sampleSpending, sampleStoryEdits, sampleSummary, toggleSampleBill,
} from '../../lib/sample';
import { sampleCategoryNotice, sampleLimitProjection, sampleSpentAgainstLimit, sampleUnplannedNotice } from '../../lib/sampleBudget';
import { previewPanel, type PreviewPage } from '../../lib/samplePreviewNavigation';
import { decimalFormAmount } from '../../lib/formKeyboard';
import { useTheme } from '../../lib/theme';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { defaultSamplePeriod, SampleBalanceCard, useSamplePeriod } from './SampleBalanceCard';
import { SampleBillCalendar } from './SampleBillCalendar';
import { MinteaMark } from '../BrandMark';
import { AuthTextButton } from '../auth/AuthFrame';
import { TrendPanel } from '../overview/TrendPanel';
import { Button, Card, Field, Money } from '../ui';

const pages = {
  overview: 'Sample household', budget: 'June budget', bills: 'Upcoming bills', goal: 'Savings goal',
  accounts: 'Account balances', activity: 'June activity', review: 'Review a transaction', report: 'June cash flow',
} satisfies Record<PreviewPage, string>;
type Icon = ComponentProps<typeof Ionicons>['name'];
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const title = 'text-base font-semibold text-ink-950 dark:text-ink-50';
const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const categoryIcons: Record<string, Icon> = {
  Rent: 'home-outline', Groceries: 'basket-outline', Dining: 'restaurant-outline', Transit: 'bus-outline',
  Shopping: 'bag-handle-outline', Subscriptions: 'play-circle-outline', Utilities: 'flash-outline',
};
const barColors = {
  mint: 'bg-mint-600 dark:bg-mint-400',
  amber: 'bg-orange-600 dark:bg-orange-300',
  pale: 'bg-mint-300',
};

function Progress({ ratio, tone, dark, motion = false }: {
  ratio: number; tone?: keyof typeof barColors; dark?: boolean; motion?: boolean;
}) {
  const color = tone ?? (ratio > 1 ? 'amber' : 'mint');
  const percentage = Math.min(100, Math.max(0, ratio * 100));
  const [progress] = useState(() => new Animated.Value(percentage));
  const [width] = useState(() => progress.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'] }));
  const previous = useRef(percentage);
  useEffect(() => {
    const changed = previous.current !== percentage;
    previous.current = percentage;
    if (!motion) {
      progress.setValue(percentage);
      return;
    }
    if (!changed) return;
    const animation = Animated.timing(progress, {
      toValue: percentage, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: false,
      isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [motion, percentage, progress]);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      className={`h-1.5 overflow-hidden rounded-full ${dark ? 'bg-white/20' : 'bg-ink-100 dark:bg-ink-800'}`}>
      <Animated.View style={{ width: motion ? width : `${percentage}%`, height: '100%' }}>
        <View className={`h-full rounded-full ${barColors[color]}`} />
      </Animated.View>
    </View>
  );
}

function GoalProjection({ date, months, motion }: {
  date: string | null; months: number | null; motion: boolean;
}) {
  const [offset] = useState(() => new Animated.Value(0));
  const lastDate = useRef(date);
  const dateLabel = date ? formatFullDate(date) : 'No completion date';
  const paceLabel = samplePace(months, estimateSavingsGoal(sampleGoal, sampleDate).months,
    formatMoney(sampleGoal.monthlyCents, { hideCents: true }));
  const projection = `Projected completion. ${dateLabel}. ${paceLabel}`.trim();
  const lastProjection = useRef(projection);
  useEffect(() => {
    if (lastProjection.current === projection) return;
    lastProjection.current = projection;
    if (Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibilityWithOptions(projection, { queue: true });
    }
  }, [projection]);
  useEffect(() => {
    const changed = lastDate.current !== date;
    lastDate.current = date;
    if (!motion || !changed) {
      offset.setValue(0);
      return;
    }
    offset.setValue(3);
    const animation = Animated.timing(offset, {
      toValue: 0, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true,
      isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [date, motion, offset]);
  return (
    <View className="gap-1 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
      <Text className={detail}>Projected completion</Text>
      <Animated.View style={{ transform: [{ translateY: motion ? offset : 0 }] }}>
        <Text accessibilityLiveRegion="polite" accessibilityLabel={Platform.OS === 'android' ? projection : undefined}
          className="text-lg font-semibold tabular-nums text-mint-800 dark:text-mint-200">
          {dateLabel}
        </Text>
      </Animated.View>
      <Text className={detail}>{paceLabel ? `${paceLabel} ` : ''}Assumes monthly deposits starting next month, with no interest or withdrawals.</Text>
    </View>
  );
}

function Figure({ label, cents, compact }: { label: string; cents: number; compact: boolean }) {
  const size = compact ? 'text-[25px] leading-8' : 'text-[33px] leading-[39px]';
  return (
    <View className="gap-1">
      <Text className="text-sm font-semibold leading-5 text-mint-200">{label}</Text>
      <Text className={`font-semibold tracking-[-1px] tabular-nums text-white ${size}`}>{formatMoney(cents)}</Text>
    </View>
  );
}

function Task({ label, description, icon, onPress, expanded, value, stackValue, ref }: {
  label: string; description?: string; value?: string; stackValue?: boolean; icon: Icon; onPress: () => void; expanded?: boolean;
  ref?: Ref<View>;
}) {
  const { colors } = useTheme();
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={[label, description, value].filter(Boolean).join(', ')}
      accessibilityState={expanded === undefined ? undefined : { expanded }} onPress={onPress}
      className={`min-h-12 ios:min-h-[44px] android:min-h-[48px] flex-row items-center gap-2.5 rounded-xl px-2 py-2.5 active:bg-ink-100 dark:active:bg-ink-800 ${ring}`}>
      <View className="h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-mint-50 dark:bg-mint-950">
        <Ionicons name={icon} color={colors.accent} size={17} accessible={false} aria-hidden />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className={title}>{label}</Text>
        {description ? <Text className={detail}>{description}</Text> : null}
        {value && stackValue ? <Text className={`${title} tabular-nums`}>{value}</Text> : null}
      </View>
      {value && !stackValue ? <Text className={`${title} shrink text-right tabular-nums`}>{value}</Text> : null}
      <Ionicons name={expanded === undefined ? 'chevron-forward' : expanded ? 'chevron-up' : 'chevron-down'}
        color={colors.textMuted} size={15} accessible={false} aria-hidden />
    </Pressable>
  );
}

type ActivityReturn = { id: string; offset: number };

export function NativeSampleHousehold({ configured, signedIn, authPending = false }: {
  configured: boolean; signedIn: boolean; authPending?: boolean;
}) {
  const router = useRouter();
  const { params: routeParams } = useRoute();
  const { section, entry, limit, monthly, basket, paid: linkedPaid, from } = useLocalSearchParams<
    Partial<Record<'section' | 'entry' | 'limit' | 'monthly' | 'basket' | 'paid' | 'from', string | string[]>>
  >();
  const { page: linkedPage, entry: linkedEntry, limit: linkedLimit } = previewPanel({ section, entry, limit });
  const hasLinkParams = [section, entry, limit, basket, monthly, linkedPaid].some((value) => value !== undefined);
  const { width, fontScale } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const { colors } = useTheme();
  const readableWidth = (width - left - right) / Math.max(1, fontScale);
  const motion = useMotionAllowed();
  const split = readableWidth >= 660;
  const tight = readableWidth < 345;
  const [startedAtAuth] = useState(() => configured && (from === 'sign-in' || from === 'sign-up') ? from : null);
  const [page, setPage] = useState(linkedPage);
  const [edits, setEdits] = useState(() => sampleStoryEdits({ section, basket, monthly, paid: linkedPaid }));
  const { assignments, limits, paid, monthlyCents } = edits;
  const [preset, setPreset] = useState<RangePreset>(defaultSamplePeriod);
  const [editing, edit] = useState(linkedLimit);
  const [draftOverride, setDraft] = useState<string>();
  const [notice, setNotice] = useState('');
  const [transactionId, select] = useState(linkedEntry);
  const [reviewFrom, setReviewFrom] = useState<PreviewPage>('overview');
  const [activityFrom, setActivityFrom] = useState<'overview' | 'report'>('overview');
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const scrollHeight = useRef(0);
  const activityOffset = useRef(0);
  const activityReturn = useRef<ActivityReturn | null>(null);
  const activityRow = useRef<View>(null);
  const heading = useRef<Text>(null);
  const accountsHeading = useRef<Text>(null);
  const accountsOffset = useRef(0);
  const [headingUpdate, setHeadingUpdate] = useState<{ announcement: string; activity?: ActivityReturn | null } | null>(null);
  const handledHeading = useRef(headingUpdate);
  const lastRouteParams = useRef(routeParams);
  const clearingLink = useRef(false);
  useLayoutEffect(() => {
    // A warm link can update the focused preview route without remounting it.
    if (lastRouteParams.current === routeParams) return;
    lastRouteParams.current = routeParams;
    const wasClearing = clearingLink.current;
    clearingLink.current = false;
    if (wasClearing && !hasLinkParams) return;

    const seed = sampleStoryEdits({ section, basket, monthly, paid: linkedPaid });
    const useMonthly = (linkedPage === 'goal' || linkedPage === 'budget' || linkedPage === 'bills') && monthly === String(seed.monthlyCents);
    setEdits((current) => ({
      assignments: { ...current.assignments, ...seed.assignments },
      limits: current.limits,
      paid: seed.paid.length ? seed.paid : current.paid,
      monthlyCents: useMonthly ? seed.monthlyCents : current.monthlyCents,
    }));
    if (editing !== linkedLimit) Keyboard.dismiss();
    setPage(linkedPage);
    select(linkedEntry);
    setReviewFrom('overview');
    setActivityFrom('overview');
    activityReturn.current = null;
    activityOffset.current = 0;
    edit(linkedLimit);
    setDraft(undefined);
    setNotice('');
    setHeadingUpdate({ announcement: '' });
  }, [basket, editing, hasLinkParams, linkedEntry, linkedLimit, linkedPage, linkedPaid, monthly, routeParams, section]);
  useEffect(() => {
    const moved = headingUpdate && handledHeading.current !== headingUpdate;
    function reveal(target: View | Text | null, y = 0) {
      handledHeading.current = headingUpdate;
      if (moved) scroll.current?.scrollTo({ y, animated: false });
      if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      if (Platform.OS === 'ios' && moved && headingUpdate.announcement) {
        AccessibilityInfo.announceForAccessibilityWithOptions(headingUpdate.announcement, { queue: true });
      }
    }
    const returning = moved ? headingUpdate.activity : null;
    const target = activityRow.current;
    const content = scrollContent.current;
    if (!returning || !target || !content) return reveal(heading.current);

    // The updated category notice and larger text can shift the row. Restore
    // the viewport where possible, and reveal the same transaction if it moved.
    let active = true;
    const frame = requestAnimationFrame(() => {
      target.measureLayout(content, (_x, top, _width, height) => {
        if (!active || activityRow.current !== target) return;
        const offset = Math.max(0, Math.min(top, Math.max(returning.offset, top + height - scrollHeight.current)));
        activityOffset.current = offset;
        reveal(target, offset);
      }, () => { if (active && activityRow.current === target) reveal(heading.current); });
    });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [headingUpdate]);

  const rows = sampleRows(assignments);
  const purchase = rows.find(({ category }) => category === 'Uncategorized');
  const report = sampleCashFlow(rows);
  const plans = sampleSpending(rows, limits);
  const budget = budgetTotal(plans);
  const overLimitCount = plans.filter(plan => plan.spentCents > plan.plannedCents).length;
  const categoryWarning = overLimitCount === 0 ? '' : overLimitCount === 1
    ? '1 category over its limit' : `${overLimitCount} categories over their limits`;
  const unplannedPurchase = purchase ? (
    <Button label="Review unplanned purchase" variant="secondary" className="self-start"
      onPress={() => inspect(purchase.id)} />
  ) : null;
  const selectedPlan = page === 'budget' ? plans.find((plan) => plan.category === editing) : undefined;
  const goal = estimateSavingsGoal({ ...sampleGoal, monthlyCents }, sampleDate);
  const { dueCents: activeBillTotal, paidCents, paidCount } = sampleBillSummary(paid);
  const billResult = page === 'bills' && notice
    ? `${notice} ${activeBillTotal ? `${formatMoney(activeBillTotal)} still expected.` : 'All sample bills are marked paid.'}`
    : '';
  useEffect(() => {
    if (Platform.OS === 'ios' && billResult) {
      AccessibilityInfo.announceForAccessibilityWithOptions(billResult, { queue: true });
    }
  }, [billResult]);
  const reportScale = Math.max(report.incomeCents, Math.abs(report.spendingCents), 1);
  const selected = rows.find(({ id }) => id === transactionId) ?? rows[0]!;
  const draft = draftOverride ?? (selectedPlan ? formatBudgetAmount(selectedPlan.plannedCents) : '');
  const entered = parseBudgetAmount(decimalFormAmount(draft) ?? '');
  const validLimit = entered !== null && entered <= 1_000_000;
  const changed = Object.keys(assignments).length > 0 || Object.keys(limits).length > 0 || paid.length > 0 || monthlyCents !== sampleGoal.monthlyCents;
  const chart = useSamplePeriod(preset);

  const go = useCallback((next: PreviewPage, message = '') => {
    const activity = page === 'review' && next === 'activity' ? activityReturn.current : null;
    if (next === 'activity') activityOffset.current = activity?.offset ?? 0;
    if (next !== page || message || editing) {
      setHeadingUpdate({ announcement: message, activity });
    }
    Keyboard.dismiss();
    edit(null);
    setDraft(undefined);
    setPage(next);
    setNotice(message);
  }, [page, editing]);
  const previous = selectedPlan ? 'budget'
    : page === 'review' ? reviewFrom : page === 'activity' ? activityFrom : 'overview';
  const goBack = useCallback(() => go(previous), [go, previous]);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android' || page === 'overview') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      goBack();
      return true;
    });
    return () => listener.remove();
  }, [goBack, page]));

  function editLimit(category: string) {
    setNotice('');
    setDraft(undefined);
    scroll.current?.scrollTo({ y: 0, animated: false });
    edit(category);
  }

  function saveLimit() {
    if (!selectedPlan || !validLimit || entered === null) return;
    const { category, spentCents } = selectedPlan;
    setEdits((current) => ({ ...current, limits: { ...current.limits, [category]: entered } }));
    go('budget', `${category} limit updated to ${formatMoney(entered)}. ${sampleLimitProjection(spentCents, entered)}.`);
  }

  function inspect(id: string) {
    activityReturn.current = page === 'activity' ? { id, offset: activityOffset.current } : null;
    setReviewFrom(page);
    select(id);
    go('review');
  }

  function categorize(category: string) {
    const updated = changeSampleCategory(assignments, selected, category);
    if (updated === assignments) return;
    setEdits((current) => ({ ...current, assignments: changeSampleCategory(current.assignments, selected, category) }));
    go(reviewFrom, sampleCategoryNotice(selected.name, category, sampleSpending(sampleRows(updated), limits), category === selected.originalCategory));
  }

  function openActivity() {
    setActivityFrom(page === 'report' ? 'report' : 'overview');
    go('activity');
  }

  function showAccountBalances() {
    scroll.current?.scrollTo({ y: accountsOffset.current, animated: false });
    requestAnimationFrame(() => {
      if (accountsHeading.current) AccessibilityInfo.sendAccessibilityEvent(accountsHeading.current, 'focus');
    });
  }

  function leaveSample() {
    // Pop only this preview if an authenticated screen or auth form is beneath it.
    if (router.canGoBack()) router.back();
    else if (!signedIn && startedAtAuth) router.replace({ pathname: '/(auth)/sign-in', params: { mode: startedAtAuth } });
    else router.replace('/');
  }

  function close() {
    if (page !== 'overview') goBack();
    else leaveSample();
  }

  function exitToAccount(mode: 'sign-up' | 'sign-in') {
    if (!configured) return;
    if (signedIn || startedAtAuth === mode) leaveSample();
    else router.dismissTo({ pathname: '/(auth)/sign-in', params: { mode } });
  }

  function reset() {
    setEdits(createSampleEdits());
    if (hasLinkParams) {
      clearingLink.current = true;
      router.setParams({ section: undefined, entry: undefined, limit: undefined, basket: undefined, monthly: undefined, paid: undefined });
    }
    setPreset(defaultSamplePeriod);
    select('1');
    go('overview', 'Sample restored.');
  }

  const backLabel = page !== 'overview' ? `Back to ${pages[previous]}` : startedAtAuth === 'sign-up' ? 'Back to signup screen'
    : startedAtAuth === 'sign-in' ? 'Back to sign in' : 'Exit sample';
  const showAccountActions = configured && !authPending && !selectedPlan;
  const showMainAction = showAccountActions && (signedIn || page !== 'overview' || startedAtAuth !== 'sign-up');
  const showSignIn = showAccountActions && !signedIn && (page !== 'overview' || startedAtAuth !== 'sign-in');
  const feedback = (
    <Text accessibilityLiveRegion="polite" className={notice
      ? 'rounded-xl bg-mint-50 p-3 text-sm font-medium leading-5 text-mint-900 dark:bg-mint-950 dark:text-mint-100'
      : 'absolute h-0 w-0 overflow-hidden'}>
      {billResult || notice}
    </Text>
  );
  const browse = (
    <Card className="gap-1 rounded-[22px] p-2">
      <Task label="Explore balances" description="See the accounts and their recorded history." icon="wallet-outline" onPress={() => go('accounts')} />
      <Task label="See cash flow" description={`${formatMoney(report.spendingCents)} spent in June`} icon="swap-vertical-outline" onPress={() => go('report')} />
      <Task label="Read the activity" icon="list-outline" onPress={openActivity} />
    </Card>
  );

  return (
    <SafeAreaView edges={['top', 'bottom', 'left', 'right']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <KeyboardAvoidingView className="flex-1" behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scroll} key={selectedPlan?.category ?? 'browse'} className="flex-1" contentContainerClassName="pb-6" contentInsetAdjustmentBehavior="never"
          onLayout={({ nativeEvent }) => { scrollHeight.current = nativeEvent.layout.height; }} scrollEventThrottle={16}
          onScroll={page === 'activity' ? ({ nativeEvent }) => { activityOffset.current = nativeEvent.contentOffset.y; } : undefined}
          keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}>
          <View ref={scrollContent} collapsable={false} className={`w-full self-center gap-3.5 px-4 pt-1 ${split && page === 'overview' ? 'max-w-[1080px] sm:px-7' : 'max-w-[690px]'}`}>
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Pressable onPress={close} accessibilityRole="button" accessibilityLabel={backLabel}
                className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] max-w-full flex-row items-center gap-2 rounded-xl px-1 ${ring}`}>
                <Ionicons name="arrow-back" color={colors.accent} size={19} accessible={false} aria-hidden />
                <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-300">{backLabel}</Text>
              </Pressable>
              {showMainAction || showSignIn ? (
                <View className="min-w-0 max-w-full flex-row flex-wrap items-center gap-x-1">
                  {showSignIn ? <AuthTextButton label="Sign in" onPress={() => exitToAccount('sign-in')} /> : null}
                  {showMainAction ? <AuthTextButton label={signedIn ? 'Open app' : 'Check signup status'}
                    onPress={() => exitToAccount('sign-up')} /> : null}
                </View>
              ) : <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden><MinteaMark size={32} /></View>}
            </View>
            <View className="gap-1">
              <Text ref={heading} accessibilityRole="header" aria-level={1} className={`font-display tracking-[-1.2px] text-ink-950 dark:text-ink-50 ${tight ? 'text-[27px] leading-8' : 'text-[36px] leading-[42px]'}`}>
                {selectedPlan ? 'Edit June limit' : pages[page]}
              </Text>
              <Text className={detail}>{page === 'overview' ? 'Fictional data. Changes reset when you leave the sample.' : 'Sample household · Fictional data'}</Text>
            </View>
            {page !== 'bills' ? feedback : null}

            {page === 'overview' ? (
              <>
                <View className={`gap-4 ${split ? 'flex-row items-start' : ''}`}>
                  <View className={`gap-4 ${split ? 'min-w-0 flex-1' : ''}`}>
                    <SampleBalanceCard data={chart} compact={tight} onPress={() => go('accounts')} />
                    {split ? browse : null}
                  </View>
                  <Card className={`gap-1 rounded-[22px] p-2 ${split ? 'min-w-0 flex-[1.12]' : ''}`}>
                    <Text accessibilityRole="header" aria-level={2} className={`${title} px-2 pt-2`}>Try a change</Text>
                    {purchase ? <Task label="Categorize a purchase" description={`${purchase.name} · ${formatMoney(Math.abs(purchase.amountCents))}`}
                      icon="pricetag-outline" onPress={() => inspect(purchase.id)} /> : null}
                    <Task label="Adjust a budget limit" description={[
                      `${formatMoney(Math.abs(budget.remainingCents))} ${budget.remainingCents < 0 ? 'over' : 'left in'} planned categories`,
                      categoryWarning,
                    ].filter(Boolean).join(' · ')}
                      icon="pie-chart-outline" onPress={() => go('budget')} />
                    <Task label={activeBillTotal ? 'Mark a bill paid' : 'Review sample bills'}
                      description={activeBillTotal ? `${formatMoney(activeBillTotal)} still expected` : 'All sample bills are marked paid.'}
                      icon="calendar-outline" onPress={() => go('bills')} />
                    <Task label="Try a savings contribution" description={sampleGoal.name} icon="flag-outline" onPress={() => go('goal')} />
                  </Card>
                </View>
                {!split ? browse : null}
                {changed ? <Button label="Reset sample" variant="ghost" className="self-start" onPress={reset} /> : null}
              </>
            ) : null}

            {page === 'accounts' ? <>
              <TrendPanel data={chart} summary={sampleSummary} currency="USD" currencies={['USD']} onCurrency={() => {}}
                preset={preset} onPreset={setPreset} error={false} retry={reset} openAccounts={showAccountBalances} />
              <View onLayout={({ nativeEvent }) => { accountsOffset.current = nativeEvent.layout.y; }}>
                <Card className="gap-4 p-4">
                  <Text ref={accountsHeading} accessibilityRole="header" aria-level={2} className={title}>Five sample accounts</Text>
                  {sampleAccounts.map(({ name, group, cents }) => <View key={name} className="flex-row flex-wrap items-center justify-between gap-2">
                    <View className="min-w-[120px] flex-1"><Text className={title}>{name}</Text><Text className={detail}>{group}</Text></View>
                    <Money cents={cents} />
                  </View>)}
                </Card>
              </View>
            </> : null}
            {page === 'activity' ? <Card className="gap-1 p-2">
              {rows.map((row) => <Task key={row.id} label={row.name} ref={row.id === headingUpdate?.activity?.id ? activityRow : undefined}
                description={`${formatShortDate(row.date)} · ${row.category}`}
                value={formatMoney(row.amountCents, { signDisplay: 'exceptZero' })} stackValue={tight}
                icon={row.amountCents > 0 ? 'arrow-down-outline' : 'card-outline'} onPress={() => inspect(row.id)} />)}
            </Card> : null}
            {page === 'report' ? <>
              <View className="gap-1 rounded-[26px] bg-mint-800 p-4">
                <Figure compact={tight} label="Net cash flow" cents={report.netCents} />
                <Text className="text-sm leading-5 text-mint-100">Through {formatShortDate(sampleDate)}</Text>
              </View>
              <Card className="gap-4 rounded-[22px] p-4">
                <View className="gap-2">
                  <View className="flex-row flex-wrap items-baseline justify-between gap-x-3">
                    <Text className={title}>Income</Text><Money cents={report.incomeCents} />
                  </View>
                  <Progress ratio={report.incomeCents / reportScale} />
                </View>
                <View className="gap-2">
                  <View className="flex-row flex-wrap items-baseline justify-between gap-x-3">
                    <Text className={title}>Net spending</Text><Money cents={report.spendingCents} />
                  </View>
                  <Progress ratio={report.spendingCents / reportScale} tone="amber" />
                </View>
                <Button label="View the sample activity" variant="secondary" className="self-start" onPress={openActivity} />
              </Card>
              <Card className="gap-3 rounded-[22px] p-4">
                <Text accessibilityRole="header" aria-level={2} className={title}>Where it went</Text>
                {[...plans, { category: 'Uncategorized', spentCents: report.spendingCents - budget.spentCents }]
                  .filter(({ spentCents }) => spentCents !== 0).map(({ category, spentCents }) => (
                    <View key={category} className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <View className="max-w-full flex-row items-center gap-2">
                        <Ionicons name={categoryIcons[category] ?? 'pricetag-outline'} size={17} color={colors.accent} accessible={false} aria-hidden />
                        <Text className={`shrink ${detail}`}>{category}</Text>
                      </View>
                      {spentCents < 0 ? (
                        <Text className="max-w-full text-sm font-semibold tabular-nums text-mint-800 dark:text-mint-200">
                          {formatMoney(-spentCents)} net credit
                        </Text>
                      ) : <Money cents={spentCents} size="sm" />}
                    </View>
                  ))}
                {unplannedPurchase}
              </Card>
            </> : null}

            {page === 'review' ? <>
              <View className="gap-2 rounded-[26px] bg-mint-800 p-4">
                <Figure compact={tight} label={selected.name} cents={selected.amountCents} />
                <Text className="text-sm leading-5 text-mint-100">{formatFullDate(selected.date)} · {selected.account}</Text>
                <Text className="text-sm font-semibold text-mint-200">Current category · {selected.category}</Text>
              </View>
              {selected.category === 'Paycheck' ? <Text className={detail}>This paycheck counts toward June income.</Text> : (
                <View className="gap-2">
                  {selected.category !== selected.originalCategory ? (
                    <Button label={`Restore original category (${selected.originalCategory})`} variant="secondary" className="self-start"
                      onPress={() => categorize(selected.originalCategory)} />
                  ) : null}
                  <View className="gap-0.5">
                    <Text accessibilityRole="header" aria-level={2} className={title}>Choose a category</Text>
                    <Text className={detail}>Each row shows June spending if you choose it.</Text>
                  </View>
                  <Card className="overflow-hidden rounded-[22px]">
                    {plans.map(({ category, plannedCents, spentCents }, index) => {
                      const current = selected.category === category;
                      const nextSpent = current ? spentCents : spentCents - selected.amountCents;
                      const projection = sampleSpentAgainstLimit(nextSpent, plannedCents);
                      const over = nextSpent > plannedCents;
                      const status = over ? `${projection} · over limit` : projection;
                      return (
                        <Pressable key={category} accessibilityRole="button"
                          accessibilityLabel={`${category}, ${current ? 'current category' : 'after applying'}, ${status}`}
                          accessibilityState={{ selected: current, disabled: current }} disabled={current}
                          onPress={() => categorize(category)}
                          className={`min-h-[58px] flex-row items-center gap-3 px-3.5 py-2.5 ${ring} ${index ? 'border-t border-ink-100 dark:border-ink-800' : ''} ${current ? 'bg-mint-50 dark:bg-mint-950' : 'active:bg-mint-50 dark:active:bg-ink-800'}`}>
                          <View className="h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-mint-50 dark:bg-ink-800">
                            <Ionicons name={categoryIcons[category] ?? 'pricetag-outline'} color={colors.accent} size={17} accessible={false} aria-hidden />
                          </View>
                          <View className="min-w-0 flex-1 gap-0.5">
                            <Text className={title}>{category}</Text>
                            <Text className={over ? "text-sm leading-5 text-orange-800 dark:text-orange-300" : detail}>{status}</Text>
                          </View>
                          <Ionicons name={current ? 'checkmark-circle' : 'chevron-forward'} color={current ? colors.accent : colors.textMuted}
                            size={18} accessible={false} aria-hidden />
                        </Pressable>
                      );
                    })}
                  </Card>
                </View>
              )}
            </> : null}

            {selectedPlan ? (
              <>
                <Card className="gap-3 rounded-[22px] p-4">
                  <Field label={`${selectedPlan.category} limit (USD)`} value={draft} onChangeText={setDraft}
                    keyboardType="decimal-pad" autoFocus selectTextOnFocus returnKeyType="done"
                    submitBehavior="submit" onSubmitEditing={saveLimit}
                    error={validLimit ? undefined : 'Enter $0 to $10,000, with up to two decimal places.'} />
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Button label="Apply limit" disabled={!validLimit} onPress={saveLimit} />
                    <Button label="Cancel" variant="ghost" onPress={() => go('budget')} />
                  </View>
                </Card>
                <View className="gap-1 px-1">
                  <Text className={detail}>Current plan · {sampleSpentAgainstLimit(selectedPlan.spentCents, selectedPlan.plannedCents)}</Text>
                  <Text accessibilityLiveRegion="polite"
                    className={entered !== null && selectedPlan.spentCents > entered
                      ? 'text-base font-semibold text-orange-800 dark:text-orange-300' : title}>
                    {validLimit && entered !== null ? sampleLimitProjection(selectedPlan.spentCents, entered) : ''}
                  </Text>
                </View>
              </>
            ) : page === 'budget' ? <>
              <View className="gap-3 rounded-[26px] bg-mint-800 p-4">
                <Figure compact={tight} label={budget.remainingCents < 0 ? 'Over planned limits' : 'Room in planned categories'} cents={Math.abs(budget.remainingCents)} />
                {categoryWarning ? <Text className="text-sm font-semibold leading-5 text-orange-200">{categoryWarning}</Text> : null}
                <Progress ratio={budget.spentShare ?? 0} dark tone={budget.status === 'over' ? 'amber' : 'pale'} />
                <Text className="text-sm leading-5 text-mint-100">{sampleSpentAgainstLimit(budget.spentCents, budget.plannedCents)}</Text>
                {purchase ? <Text className="text-sm leading-5 text-mint-100">{sampleUnplannedNotice(purchase)}</Text> : null}
              </View>
              {unplannedPurchase}
              <Text accessibilityRole="header" aria-level={2} className={title}>Category limits</Text>
              <Card className="gap-2 rounded-[22px] px-3 pb-3">
                {plans.map(({ category, plannedCents, spentCents }, index) => <View key={category}
                  className={`gap-1 pt-1 ${index ? 'border-t border-ink-100 dark:border-ink-800' : ''}`}>
                  <Task label={category} icon={categoryIcons[category] ?? 'pricetag-outline'}
                    description={sampleSpentAgainstLimit(spentCents, plannedCents) + (spentCents > plannedCents
                      ? ` · ${formatMoney(spentCents - plannedCents)} over limit` : '')}
                    onPress={() => editLimit(category)} />
                  <View className="mx-2 mb-1.5">
                    <Progress ratio={budgetProgress(plannedCents, spentCents).spentShare ?? 0} />
                  </View>
                </View>)}
              </Card>
            </> : null}

            {page === 'bills' ? <>
              <View className="gap-3 rounded-[26px] bg-mint-800 p-4">
                <Figure compact={tight} label="Still expected in the next 30 days" cents={activeBillTotal} />
                <Progress ratio={paidCount / sampleBills.length} dark tone="pale" motion={motion} />
                <Text className="text-sm leading-5 text-mint-100">{paidCount} of {sampleBills.length} bills marked paid · {formatMoney(paidCents)}</Text>
              </View>
              <Text className={detail}>Mark a bill paid to update the sample calendar and total. No money moves.</Text>
              <SampleBillCalendar paid={paid} sideBySide={readableWidth >= 760}
                renderBills={(bills) => bills.map(({ bill, date, amountCents }, index) => {
                  const complete = paid.includes(bill.id);
                  return <View key={bill.id} className={`gap-2 pt-3 ${index ? 'border-t border-ink-100 dark:border-ink-800' : ''}`}>
                    <View className="flex-row flex-wrap items-center justify-between gap-2">
                      <View className="min-w-[120px] flex-1"><Text className={title}>{bill.name}</Text>
                        <Text className={detail}>{formatFullDate(date)}{complete ? ' · Paid' : ''}</Text></View>
                      <Money cents={amountCents} />
                    </View>
                    <Button label={complete ? `Undo ${bill.name} payment` : `Mark ${bill.name} paid`} variant="secondary"
                      className="self-start" onPress={() => {
                        setEdits((current) => ({ ...current, paid: toggleSampleBill(current.paid, bill.id) }));
                        setNotice(complete ? `${bill.name} restored to upcoming bills.` : `${bill.name} marked paid in the sample.`);
                      }} />
                  </View>;
                })} />
              {feedback}
            </> : null}

            {page === 'goal' ? <>
              <View className="gap-3 rounded-[26px] bg-mint-800 p-4">
                <Figure compact={tight} label={`${sampleGoal.name} · To go`} cents={goal.remainingCents} />
                <Progress ratio={goal.progress} dark tone="pale" />
                <Text className="text-sm leading-5 text-mint-100">{formatMoney(sampleGoal.savedCents)} saved toward {formatMoney(sampleGoal.targetCents)}</Text>
              </View>
              <Card className="gap-3 rounded-[22px] p-4">
                <Text accessibilityRole="header" aria-level={2} className={title}>Monthly contribution</Text>
                <View className={readableWidth < 310 ? 'gap-2' : 'flex-row gap-2'} accessibilityRole="radiogroup" accessibilityLabel="Monthly contribution">
                  {sampleContributions.map((cents) => <Pressable key={cents} accessibilityRole="radio"
                    accessibilityState={{ checked: monthlyCents === cents }} aria-checked={monthlyCents === cents}
                    onPress={() => setEdits((current) => ({ ...current, monthlyCents: cents }))}
                    className={`min-h-12 ios:min-h-[44px] android:min-h-[48px] min-w-0 justify-center rounded-xl border px-2 py-2 ${readableWidth < 310 ? '' : 'flex-1'} ${ring} ${monthlyCents === cents
                      ? 'border-mint-600 bg-mint-100 dark:border-mint-500 dark:bg-mint-900' : 'border-ink-200 bg-ink-50 dark:border-ink-700 dark:bg-ink-800'}`}>
                    <Text className={`${title} text-center tabular-nums`}>{formatMoney(cents, { hideCents: true })}</Text>
                  </Pressable>)}
                </View>
                <GoalProjection date={goal.completionDate} months={goal.months} motion={motion} />
              </Card>
            </> : null}
            {page !== 'overview' && !selectedPlan ? <Button variant="ghost" label={backLabel} onPress={goBack} /> : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
