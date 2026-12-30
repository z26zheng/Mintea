import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, BackHandler, Keyboard, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { Link, Redirect, useFocusEffect, useLocalSearchParams, useNavigation, useRoute, useRouter, type LinkProps } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  budgetProgress, budgetTotal, estimateSavingsGoal, formatBudgetAmount, formatFullDate, formatMoney, formatShortDate,
  parseBudgetAmount, resolveRange, type RangePreset,
} from '@mintea/core';
import { useAuth } from '../lib/auth';
import { decimalFormAmount } from '../lib/formKeyboard';
import { BREAKPOINTS, useBreakpoint } from '../lib/breakpoints';
import { focusReturnedControl, routePressOpener } from '../lib/modalRouteFocus';
import { isShortOverviewLandscape, revealOverviewChart } from '../lib/overviewLayout';
import { isSupabaseConfigured } from '../lib/supabase';
import { useTheme } from '../lib/theme';
import { inlineEscape } from '../lib/useInlineFocus';
import {
  changeSampleCategory, createSampleEdits, sampleAccounts, sampleBills, sampleBillSummary, sampleCashFlow, sampleContributions, sampleDate, sampleGoal, samplePace, sampleHistory,
  sampleLimits, sampleRows, sampleSpending, sampleStart, sampleStoryEdits, sampleSummary, toggleSampleBill,
  type SampleEdits,
} from '../lib/sample';
import { sampleCategoryNotice, sampleLimitProjection, sampleSpentAgainstLimit, sampleUnplannedNotice } from '../lib/sampleBudget';
import { previewPages, previewPanel, previewSession, previewStack, type PreviewPage } from '../lib/samplePreviewNavigation';
import { MinteaLockup, MinteaMark } from '../components/BrandMark';
import { ActivityGlyph } from '../components/ActivityGlyph';
import { Activity, ComingUp } from '../components/overview/Activity';
import { BudgetSnapshot, CashSnapshot } from '../components/overview/MonthlyCards';
import { TrendPanel } from '../components/overview/TrendPanel';
import { LisbonSkyline } from '../components/sample/LisbonSkyline.web';
import { SampleBillCalendar } from '../components/sample/SampleBillCalendar';
import { Button, Card, Field, IconButton, Money } from '../components/ui';
import '../sample-preview.css';

const noSubscription = () => () => {};
const noSnapshot = () => null;
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const touchSize = 'min-h-11 ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px]';
// React Native Web forwards dataSet as DOM data attributes.
const categoryGrid = { dataSet: { sampleCategoryGrid: 'true' } };
const sampleMotion = {
  control: { dataSet: { sampleMotion: 'control' } },
  meter: { dataSet: { sampleMotion: 'meter' } },
  result: { dataSet: { sampleMotion: 'result' } },
};

const sampleTasks = [
  { page: 'budget', icon: 'pie-chart-outline', label: 'Budget', action: 'Adjust budget' },
  { page: 'bills', icon: 'calendar-outline', label: 'Bills', action: 'Check bills' },
  { page: 'goal', icon: 'flag-outline', label: 'Goal', action: 'Plan a goal' },
] as const;

function SampleActions({ width, readableWidth, onOpen }: {
  width: number; readableWidth: number; onOpen: (page: PreviewPage, opener: unknown) => void;
}) {
  const { colors } = useTheme();
  const stacked = readableWidth < 300;
  const inline = readableWidth >= 780;
  const shortLabels = !stacked && readableWidth < 540;
  const chipLayout = stacked ? 'px-4' : inline ? 'justify-center px-4' : 'min-w-[min(100%,4.875rem)] flex-[1_1_4.875rem] justify-center px-2';
  return (
    <View role="group" accessibilityLabel="Try a change" className={`max-w-full gap-2 ${stacked ? 'flex-col' : 'flex-row flex-wrap'} ${inline ? '' : 'w-full'}`}>
      {sampleTasks.map(({ page, icon, label, action }) => (
        <Pressable key={page} accessibilityRole="button" accessibilityLabel={action} onPress={(event) => onOpen(page, event.currentTarget)}
          {...sampleMotion.control}
          className={`${touchSize} max-w-full flex-row items-center gap-1.5 rounded-full border border-mint-100 bg-mint-50 py-2 hover:bg-mint-100 dark:border-mint-900 dark:bg-mint-950 dark:hover:bg-mint-900 ${chipLayout} ${focus}`}>
          {stacked || width >= 360 ? <Ionicons name={icon} size={shortLabels ? 16 : 18} color={colors.accent} accessible={false} aria-hidden /> : null}
          <Text className="min-w-0 shrink text-sm font-semibold text-ink-800 dark:text-ink-100 web:[overflow-wrap:anywhere]">{shortLabels ? label : action}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Progress({ ratio }: { ratio: number }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
      className="h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
      <View {...sampleMotion.meter} className={`h-full rounded-full ${ratio > 1 ? 'bg-orange-500' : 'bg-mint-600 dark:bg-mint-400'}`}
        style={{ width: `${Math.min(100, Math.max(0, ratio * 100))}%` }} />
    </View>
  );
}

/** Auth is used only to choose the exit destination and honor recovery links. */
function SessionPreview() {
  const { session, isRecoveringPassword, isLoading, signInRestore } = useAuth();
  if (isRecoveringPassword) return <Redirect href="/(auth)/reset-password" />;
  return <Preview signedIn={Boolean(session)} authPending={isLoading || Boolean(signInRestore)} />;
}

export default function PreviewRoute() {
  return isSupabaseConfigured ? <SessionPreview /> : <Preview signedIn={false} />;
}

function Preview({ signedIn, authPending = false }: { signedIn: boolean; authPending?: boolean }) {
  const router = useRouter();
  const navigation = useNavigation();
  const route = useRoute();
  const { width, fontScale } = useBreakpoint();
  const { height } = useWindowDimensions();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ section?: string; entry?: string; limit?: string; monthly?: string; basket?: string; paid?: string }>();
  const isWeb = Platform.OS === 'web';
  const panel = previewPanel(params);
  const stack = isWeb ? previewStack(navigation.getState()?.routes ?? [], route.key) : null;
  const session = stack ? previewSession(stack.anchor, params) : null;
  const webState = useSyncExternalStore(session?.subscribe ?? noSubscription, session?.read ?? noSnapshot, session?.read ?? noSnapshot);
  const textScale = Math.max(1, fontScale);
  const readableWidth = Math.min(width, 1232) / textScale;
  const wide = readableWidth >= 980;
  const pairedCards = !wide && readableWidth > 720;
  const showReviewLabel = readableWidth > 620;
  const billsSideBySide = Math.min(width - 64, 756) / textScale >= 690;
  const goalSideBySide = Math.min(width - 64, 756) / textScale >= 530;
  const compactBills = readableWidth < 380;
  const [localPage, setPage] = useState(panel.page);
  const page = isWeb ? panel.page : localPage;
  const [localSample, setLocalSample] = useState(() => sampleStoryEdits(params));
  const { assignments, limits, paid, monthlyCents } = webState?.edits ?? localSample;
  const [localEditing, edit] = useState<string | null>(null);
  const editing = isWeb ? panel.limit : localEditing;
  const [version, resetChart] = useState(0);
  const revision = webState?.revision ?? version;
  const [limitDraft, setLimitDraft] = useState<{ category: string; value: string; revision: number }>();
  const draft = editing && limitDraft?.category === editing && limitDraft.revision === revision ? limitDraft.value
    : editing ? formatBudgetAmount(limits[editing] ?? sampleLimits.find(({ category }) => category === editing)?.limit ?? 0) : '';
  const [transactionId, select] = useState('1');
  const [reviewFrom, setReviewFrom] = useState<PreviewPage>('overview');
  const [localNotice, setNotice] = useState('');
  const notice = isWeb ? webState?.notice?.page === page ? webState.notice.text : '' : localNotice;
  const [range, setRange] = useState<{ preset: RangePreset; revision: number }>({ preset: '6M', revision: 0 });
  const preset = range.revision === revision ? range.preset : '6M';
  const setPreset = (preset: RangePreset) => setRange({ preset, revision });
  const scroll = useRef<ScrollView>(null);
  const scrollContent = useRef<View>(null);
  const revealChart = useCallback((toggle: View, plot: View, current: () => boolean) => {
    const parent = scroll.current;
    const content = scrollContent.current;
    if (parent && content) revealOverviewChart(toggle, plot, parent, content,
      () => current() && navigation.isFocused() && parent === scroll.current && content === scrollContent.current);
  }, [navigation]);
  const canRevealChart = width < BREAKPOINTS.md || (width < BREAKPOINTS.lg && isShortOverviewLandscape(width, height, textScale));
  const heading = useRef<Text>(null);
  const signInButton = useRef<View>(null);
  const createAccountButton = useRef<View>(null);
  const categoryAmounts = useId();
  const sampleNotice = useId();
  const opener = useRef<unknown>(null);
  const reviewButton = useRef<View>(null);
  const limitButtons = useRef(new Map<string, View>());
  const focusHeading = useRef(false);
  useEffect(() => {
    if (!focusHeading.current || !heading.current) return;
    focusHeading.current = false;
    AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
  }, [page, notice, editing]);
  useFocusEffect(useCallback(() => {
    if (!session) return;
    const frame = requestAnimationFrame(() => {
      if (!navigation.isFocused()) return;
      const action = session.takeAccountOpener(route.key);
      if (!action) return;
      const headingNode = heading.current;
      focusReturnedControl({
        opener: action === 'sign-in' ? signInButton.current : createAccountButton.current,
        fallback: () => headingNode,
        replaceFocus: headingNode instanceof HTMLElement ? headingNode : null,
      }, document);
    });
    return () => cancelAnimationFrame(frame);
  }, [navigation, route.key, session]));
  useFocusEffect(useCallback(() => {
    if (!isWeb || editing) return;
    const frame = requestAnimationFrame(() => {
      const budgetOpener = page === 'budget' ? session?.takeBudgetOpener(route.key) : undefined;
      const target = !budgetOpener ? opener.current
        : budgetOpener === 'unplanned' ? reviewButton.current : limitButtons.current.get(budgetOpener.category);
      focusReturnedControl({ opener: target, fallback: () => heading.current }, document);
      opener.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, isWeb, page, revision, route.key, session]));
  useFocusEffect(useCallback(() => {
    if (isWeb && (params.basket !== undefined || params.monthly !== undefined || params.paid !== undefined)) {
      router.setParams({ basket: undefined, monthly: undefined, paid: undefined });
    }
  }, [isWeb, router, params.basket, params.monthly, params.paid]));
  const history = useMemo(sampleHistory, []);
  const chart = useMemo(() => {
    const range = resolveRange(preset, { todayIso: sampleDate, earliest: sampleStart });
    return history.filter((point) => point.date >= range.start);
  }, [history, preset]);
  const rows = sampleRows(assignments);
  const row = rows.find((item) => item.id === (isWeb ? panel.entry : transactionId)) ?? rows[0]!;
  const needsReview = rows.find((item) => item.category === 'Uncategorized');
  const spending = sampleSpending(rows, limits);
  const report = sampleCashFlow(rows);
  const budget = budgetTotal(spending);
  const overLimitCount = spending.filter(item => item.spentCents > item.plannedCents).length;
  const goal = estimateSavingsGoal({ ...sampleGoal, monthlyCents }, sampleDate);
  const goalPace = samplePace(goal.months, estimateSavingsGoal(sampleGoal, sampleDate).months,
    formatMoney(sampleGoal.monthlyCents, { hideCents: true }));
  const { upcoming, dueCents, paidCents, paidCount } = sampleBillSummary(paid);
  const amount = parseBudgetAmount(decimalFormAmount(draft) ?? '');
  const invalidAmount = amount == null || amount > 1_000_000;
  const priorPanel = previewPanel(stack?.previous?.params ?? {});
  const previous = editing ? 'budget' : isWeb && stack?.previous ? priorPanel.page : page === 'review' ? reviewFrom : 'overview';
  const backLabel = previous === 'overview' ? 'Back to sample overview' : `Back to ${previewPages[previous]}`;
  const goLocal = useCallback((next: PreviewPage, message = '') => {
    focusHeading.current = next !== page || message !== notice || editing !== null;
    setPage(next);
    setNotice(message);
    edit(null);
    if (editing !== null) Keyboard.dismiss();
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, [editing, notice, page]);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android' || page === 'overview') return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      goLocal(previous);
      return true;
    });
    return () => back.remove();
  }, [goLocal, page, previous]));

  function updateSample(update: (current: SampleEdits) => SampleEdits) {
    if (session) session.update(update);
    else setLocalSample(update);
  }
  function go(next: PreviewPage, trigger: unknown, detail?: { entry?: string; limit?: string }) {
    if (!session) return goLocal(next);
    session.notify(null);
    if (editing && (detail?.limit || next === 'review')) {
      // An interrupted draft must disappear from history. Keep the original
      // budget entry and remember which control on it the guest just used.
      const budgetKey = stack?.previous?.key ?? route.key;
      session.rememberBudgetOpener(budgetKey, detail?.limit ? { category: detail.limit } : 'unplanned');
      setLimitDraft(undefined);
      if (next === 'review') setReviewFrom('budget');
      router.setParams({ section: next, entry: detail?.entry, limit: detail?.limit });
      return;
    }
    opener.current = routePressOpener(trigger, document);
    router.push({ pathname: '/preview', params: { section: next, ...detail } });
  }
  function returnTo(next: PreviewPage, message = '') {
    if (!session) return goLocal(next, message);
    const canPop = stack?.previous && priorPanel.page === next && !priorPanel.limit;
    if (editing) {
      setLimitDraft(undefined);
      if (!canPop) session.rememberBudgetOpener(route.key, { category: editing });
    }
    session.notify(message ? { page: next, text: message } : null);
    if (canPop) router.back();
    else router.setParams({ section: next === 'overview' ? undefined : next, entry: undefined, limit: undefined });
  }
  const reset = () => {
    if (session) {
      opener.current = null;
      session.reset();
      session.notify({ page: 'overview', text: 'Sample restored.' });
      router.setParams({ section: undefined, entry: undefined, limit: undefined, basket: undefined, monthly: undefined, paid: undefined });
      scroll.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    setLocalSample(createSampleEdits());
    if (params.section || params.basket || params.monthly || params.paid) {
      router.setParams({ section: undefined, basket: undefined, monthly: undefined, paid: undefined });
    }
    select('1');
    resetChart((key) => key + 1);
    goLocal('overview', 'Sample restored.');
  };
  const inspect = (id: string, trigger: unknown) => {
    if (session) return go('review', trigger, { entry: id });
    setReviewFrom(page);
    select(id);
    goLocal('review');
  };
  const editLimit = (category: string, amount: number, trigger: unknown) => {
    if (session) return go('budget', trigger, { limit: category });
    edit(editing === category ? null : category);
    setLimitDraft({ category, value: formatBudgetAmount(amount), revision });
  };
  const saveLimit = ({ category, spentCents }: (typeof spending)[number]) => {
    if (amount == null || invalidAmount) return;
    updateSample((current) => ({ ...current, limits: { ...current.limits, [category]: amount } }));
    returnTo('budget', `${category} limit updated to ${formatMoney(amount)}. ${sampleLimitProjection(spentCents, amount)}.`);
  };
  const exitDemo = () => {
    // Dismissal can replace just the top route when welcome is outside the
    // current stack. Older demo entries must also lose this visit's edits.
    session?.reset();
    router.dismissTo('/');
  };
  // The child handler lets Expo compose this with its normal in-app navigation.
  const discardOnExitLink = (event: Parameters<NonNullable<LinkProps['onPress']>>[0], action?: 'sign-in' | 'sign-up') => {
    if (event.defaultPrevented || !('button' in event) || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.currentTarget.target;
    if (!target || target === '_self') session?.reset(action ? { key: route.key, action } : undefined);
  };
  const accountDestination = signedIn ? '/(tabs)/dashboard' : { pathname: '/(auth)/sign-in', params: { mode: 'sign-up' } } as const;
  const showAccountActions = isSupabaseConfigured && !authPending;
  const showAccountSetup = showAccountActions && !signedIn;
  const accountSetupInHeading = showAccountSetup && isWeb && readableWidth < 480;
  const headerAccountLink = !accountSetupInHeading && (!isWeb || readableWidth >= 295);
  const categorize = (category: string) => {
    const updated = changeSampleCategory(assignments, row, category);
    if (updated === assignments) return;
    updateSample((current) => ({ ...current, assignments: changeSampleCategory(current.assignments, row, category) }));
    returnTo(previous, sampleCategoryNotice(row.name, category, sampleSpending(sampleRows(updated), limits), category === row.originalCategory));
  };
  const primaryExit = (
    <Pressable ref={showAccountSetup ? createAccountButton : undefined} accessibilityRole={isSupabaseConfigured ? 'link' : 'button'}
      onPress={isSupabaseConfigured ? (event) => discardOnExitLink(event, showAccountSetup ? 'sign-up' : undefined) : exitDemo}
      aria-describedby={showAccountSetup ? sampleNotice : undefined}
      className={`${touchSize} max-w-full justify-center rounded-full px-4 ${focus} ${!headerAccountLink && showAccountActions
        ? 'border border-mint-200 bg-mint-50 hover:bg-mint-100 dark:border-mint-800 dark:bg-mint-950 dark:hover:bg-mint-900'
        : 'bg-ink-900 hover:bg-ink-700 dark:bg-mint-300 dark:hover:bg-mint-200'}`}>
      <Text className={`text-sm font-semibold web:[overflow-wrap:anywhere] ${!headerAccountLink && showAccountActions
        ? 'text-mint-800 dark:text-mint-200' : 'text-white dark:text-ink-950'}`}>
        {!isSupabaseConfigured ? 'Exit demo' : signedIn ? 'Open app' : 'Check signup availability'}
      </Text>
    </Pressable>
  );
  const signInLink = showAccountSetup ? (
    <Link href="/(auth)/sign-in" asChild>
      <Pressable ref={signInButton} accessibilityRole="link" aria-describedby={sampleNotice} onPress={(event) => discardOnExitLink(event, 'sign-in')}
        className={`${touchSize} max-w-full justify-center rounded-xl px-2 ${focus}`}>
        <Text className="text-sm font-semibold text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">Sign in</Text>
      </Pressable>
    </Link>
  ) : null;
  const accountLink = showAccountActions ? (
    <Link href={accountDestination} push={!signedIn} replace={signedIn} asChild>{primaryExit}</Link>
  ) : null;
  const compactAccountActions = !headerAccountLink && accountLink ? (
    <View role="group" accessibilityLabel="Demo account options" className="max-w-full flex-row flex-wrap items-center gap-2 self-start">
      {accountLink}
      {signInLink}
    </View>
  ) : null;
  const accounts = (
    <Card className="gap-5 p-5 sm:p-6">
      <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Five sample accounts</Text>
      {sampleAccounts.map((account) => (
        <View key={account.name} className="flex-row flex-wrap items-center justify-between gap-2">
          <View className="min-w-[124px] flex-1 gap-1">
            <Text className="text-base font-medium text-ink-900 dark:text-ink-50">{account.name}</Text>
            <Text className="text-sm text-ink-500 dark:text-ink-400">{account.group}</Text>
          </View>
          <Money cents={account.cents} />
        </View>
      ))}
      <View className="flex-row flex-wrap items-center justify-between gap-2 border-t border-ink-200 pt-4 dark:border-ink-800">
        <Text className="text-lg font-semibold text-ink-900 dark:text-ink-50">Net worth</Text>
        <Money size="lg" cents={sampleSummary.netCents} />
      </View>
    </Card>
  );

  return (
    <SafeAreaView className="flex-1 bg-ink-50 dark:bg-ink-950" edges={['top', 'bottom', 'left', 'right']}>
      <View className="border-b border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
        <View className="w-full max-w-[1232px] flex-row flex-wrap items-center justify-between gap-2 self-center px-4 py-3 sm:px-8">
          {isSupabaseConfigured ? (
            <Link href="/" dismissTo asChild>
              <Pressable accessibilityRole="link" onPress={discardOnExitLink}
                className={`${touchSize} max-w-full flex-row items-center gap-2 rounded-xl px-2 ${focus}`}>
                <Ionicons name="arrow-back" size={18} color={colors.text} accessible={false} aria-hidden />
                <Text className="shrink text-sm font-semibold text-ink-900 dark:text-ink-50">Exit demo</Text>
              </Pressable>
            </Link>
          ) : readableWidth < 360 ? <MinteaMark size={32} /> : <MinteaLockup compact />}
          <View className="max-w-full flex-row flex-wrap items-center gap-2 sm:gap-4">
            <Pressable accessibilityRole="button" accessibilityLabel="Reset demo" onPress={reset} className={`${touchSize} flex-row items-center gap-1 rounded-xl px-2 ${focus}`}>
              <Ionicons name="refresh-outline" size={16} color={colors.textMuted} accessible={false} aria-hidden />
              <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">Reset</Text>
            </Pressable>
            {headerAccountLink ? signInLink : null}
            {!isSupabaseConfigured ? primaryExit : headerAccountLink ? accountLink : null}
          </View>
        </View>
      </View>
      <ScrollView ref={scroll} contentContainerClassName="pb-16" keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}>
        <View ref={scrollContent} collapsable={false} role={isWeb ? 'main' : undefined}
          className={`w-full gap-4 self-center px-4 pt-5 sm:gap-5 sm:px-8 sm:pt-8 ${page === 'overview' ? 'max-w-[1232px]' : 'max-w-[820px]'}`}>
          <View className="flex-row flex-wrap items-center justify-between gap-3">
            <View className="min-w-[144px] flex-1 gap-1">
              <Text className="text-sm font-medium text-mint-700 dark:text-mint-300">Interactive demo · {formatFullDate(sampleDate)}</Text>
              <Text ref={heading} accessibilityRole="header" aria-level={1} tabIndex={-1} className="max-w-full self-start rounded-md text-3xl font-display web:font-bold tracking-[-1.35px] text-ink-900 dark:text-ink-50 sm:text-[42px] sm:leading-tight">{previewPages[page]}</Text>
              <Text nativeID={showAccountSetup ? sampleNotice : undefined} className="text-sm leading-5 text-ink-500 dark:text-ink-400">
                {showAccountSetup
                  ? 'Fictional data. Leaving for signup or sign-in clears sample edits.'
                  : 'Fictional data. Edits stay here.'}
              </Text>
              {accountSetupInHeading ? compactAccountActions : null}
            </View>
            {page === 'overview'
              ? <SampleActions width={width} readableWidth={readableWidth} onOpen={go} />
              : <IconButton name="arrow-back" label={backLabel} onPress={() => returnTo(previous)} />}
          </View>
          <View accessibilityLiveRegion="polite" aria-live="polite" aria-atomic="true" className={notice ? 'rounded-2xl bg-mint-100 p-4 dark:bg-mint-950' : 'absolute h-0 w-0 overflow-hidden'}>
            {notice ? <Text className="text-sm font-medium leading-5 text-mint-900 dark:text-mint-100">{notice}</Text> : null}
          </View>
          {page === 'overview' ? (
            <>
              {needsReview ? (
                <Pressable onPress={(event) => inspect(needsReview.id, event.currentTarget)} accessibilityRole="button"
                  accessibilityLabel={`Choose a category for the ${formatMoney(Math.abs(needsReview.amountCents))} ${needsReview.name} purchase${showReviewLabel ? '. Review now' : ''}`}
                  className={`min-h-14 flex-row items-center gap-3 rounded-2xl bg-mint-100 px-4 py-3 hover:bg-mint-200 dark:bg-mint-950 sm:px-5 ${focus}`}>
                  <Ionicons name="file-tray-outline" color={colors.accent} size={20} accessible={false} aria-hidden />
                  <Text className="min-w-0 flex-1 text-sm font-medium leading-5 text-mint-900 dark:text-mint-100">
                    Choose a category for the {formatMoney(Math.abs(needsReview.amountCents))} {needsReview.name} purchase.
                  </Text>
                  {showReviewLabel ? <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">Review now</Text> : null}
                  <Ionicons name="arrow-forward" color={colors.accent} size={17} accessible={false} aria-hidden />
                </Pressable>
              ) : null}
              <View className={`gap-4 sm:gap-5 ${wide ? 'flex-row' : ''}`}>
                <View className={wide ? 'min-w-0 flex-[1.8]' : ''}>
                  <TrendPanel key={revision} data={chart} summary={sampleSummary} currency="USD" currencies={['USD']}
                    revealChart={canRevealChart ? revealChart : undefined}
                    onCurrency={() => {}} preset={preset} onPreset={setPreset} error={false} retry={reset} openAccounts={(event) => go('accounts', event.currentTarget)} />
                </View>
                {signedIn ? compactAccountActions : null}
                <View className={`gap-4 sm:gap-5 ${wide ? 'min-w-0 flex-1' : pairedCards ? 'flex-row' : ''}`}>
                  <View className={pairedCards ? 'min-w-0 flex-1' : 'grow'}>
                    <BudgetSnapshot total={budget} month="June" overLimitCount={overLimitCount} onPress={(event) => go('budget', event.currentTarget)} navigationHint="Opens the sample budget" />
                  </View>
                  <View className={pairedCards ? 'min-w-0 flex-1' : 'grow'}>
                    <CashSnapshot month="June" report={report} currency="USD" onPress={(event) => go('report', event.currentTarget)} navigationHint="Opens the sample cash flow report" />
                  </View>
                </View>
              </View>
              <View className={`gap-4 sm:gap-5 ${wide ? 'flex-row' : ''}`}>
                <View className={wide ? 'min-w-0 flex-[1.8]' : ''}>
                  <Activity rows={rows.slice(0, 6)} today={sampleDate} onAll={(event) => go('activity', event.currentTarget)} onRow={inspect} />
                </View>
                <View className={`gap-4 sm:gap-5 ${wide ? 'min-w-0 flex-1' : ''}`}>
                  <ComingUp entries={upcoming} today={sampleDate} onPress={(event) => go('bills', event.currentTarget)}
                    fallback={upcoming.length ? undefined : <Text className="px-5 py-2 text-sm text-ink-600 dark:text-ink-300">All sample bills are marked paid.</Text>} />
                  <Card className="overflow-hidden">
                  <Pressable accessibilityRole="button" onPress={(event) => go('goal', event.currentTarget)} className={`gap-3 rounded-2xl p-5 hover:bg-ink-50 dark:hover:bg-ink-800 sm:p-6 ${focus}`}>
                      <View className="flex-row items-center gap-3">
                        <Ionicons name="flag-outline" color={colors.accent} size={20} aria-hidden accessible={false} />
                        <Text className="flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">{sampleGoal.name}</Text>
                        <Ionicons name="arrow-forward" color={colors.textMuted} size={18} aria-hidden accessible={false} />
                      </View>
                      <Progress ratio={goal.progress} />
                      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">
                        {formatMoney(sampleGoal.savedCents)} of {formatMoney(sampleGoal.targetCents)} · {goal.months ? `${goal.months} months to go` : 'No target date'}
                      </Text>
                    </Pressable>
                  </Card>
                </View>
              </View>
            </>
          ) : null}
          {page === 'accounts' ? accounts : null}
          {page === 'activity' ? (
            <Card className="gap-1 overflow-hidden py-2">
              {rows.map((item) => (
                <Pressable key={item.id} accessibilityRole="button" onPress={(event) => inspect(item.id, event.currentTarget)}
                  accessibilityLabel={`${item.name}, ${formatFullDate(item.date)}, ${item.category}, ${formatMoney(item.amountCents, { signDisplay: 'exceptZero' })}`}
                  className={`min-h-16 flex-row items-center gap-3 px-4 py-3 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
                  <ActivityGlyph name={item.name} category={item.category} />
                  <View className="min-w-0 flex-1 gap-1">
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{item.name}</Text>
                    <Text className="text-xs leading-4 text-ink-500 dark:text-ink-400">Jun {Number(item.date.slice(-2))} · {item.category}</Text>
                  </View>
                  <Money cents={item.amountCents} size="sm" colorize="income-only" />
                </Pressable>
              ))}
            </Card>
          ) : null}
          {page === 'review' ? (
            <Card className="gap-5 p-5 sm:p-7">
              <View className="items-center gap-2 py-2">
                <ActivityGlyph name={row.name} category={row.category} />
                <Text className="text-lg font-semibold text-ink-900 dark:text-ink-50">{row.name}</Text>
                <Money cents={row.amountCents} size="xl" />
                <Text className="text-center text-sm text-ink-500 dark:text-ink-400">{formatFullDate(row.date)} · {row.account}</Text>
                <Text className="text-center text-sm font-medium text-ink-700 dark:text-ink-300">Current category · {row.category}</Text>
              </View>
              {row.category !== row.originalCategory ? (
                <Button label={`Restore original category (${row.originalCategory})`} variant="secondary" className="self-start"
                  onPress={() => categorize(row.originalCategory)} />
              ) : null}
              {row.category === 'Paycheck' ? (
                <Text className="text-base leading-6 text-ink-700 dark:text-ink-300">This paycheck counts toward June income.</Text>
              ) : (
                <View className="gap-2.5">
                  <View className="gap-0.5">
                    <Text accessibilityRole="header" aria-level={2} nativeID={`${categoryAmounts}-choices`}
                      className="text-base font-semibold text-ink-900 dark:text-ink-50">Choose a category</Text>
                    <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">See June spending after applying each category.</Text>
                  </View>
                  <View role="group" aria-labelledby={`${categoryAmounts}-choices`} {...categoryGrid} className="gap-2">
                    {spending.map(({ category, plannedCents, spentCents }) => {
                      const current = row.category === category;
                      const projected = current ? spentCents : spentCents - row.amountCents;
                      const over = projected > plannedCents;
                      const amountId = `${categoryAmounts}-${category}`;
                      const limitId = `${amountId}-over`;
                      return (
                        <Pressable accessibilityRole="button" key={category} onPress={() => categorize(category)}
                          accessibilityLabel={category} aria-describedby={over ? `${amountId} ${limitId}` : amountId}
                          accessibilityState={{ selected: current }} aria-pressed={current} disabled={current}
                          {...sampleMotion.control}
                          className={`min-h-12 min-w-0 gap-0.5 rounded-xl border px-3 py-2.5 ${focus} ${current ? 'border-mint-400 bg-mint-50 dark:border-mint-600 dark:bg-mint-950' : 'border-ink-200 bg-ink-50 hover:border-mint-400 hover:bg-mint-50 dark:border-ink-700 dark:bg-ink-800 dark:hover:border-mint-600 dark:hover:bg-ink-700'}`}>
                          <View className="min-w-0 flex-row items-start gap-1.5">
                            <Text className="min-w-0 flex-1 text-sm font-semibold leading-5 text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{category}</Text>
                            <Ionicons name={current ? 'checkmark-circle' : 'chevron-forward'} size={16}
                              color={current ? colors.accent : colors.textMuted} aria-hidden accessible={false} />
                          </View>
                          <Text nativeID={amountId} className="text-sm leading-5 tabular-nums text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                            {sampleSpentAgainstLimit(projected, plannedCents)}
                          </Text>
                          {over ? <Text nativeID={limitId} className="text-xs font-semibold leading-4 text-orange-800 dark:text-orange-300">Over limit</Text> : null}
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}
              <Button variant="secondary" label="View all activity" onPress={(event) => go('activity', event.currentTarget)} />
            </Card>
          ) : null}
          {page === 'report' ? (
            <>
              <CashSnapshot month="June" report={report} currency="USD" />
              <Card className="gap-3 p-5">
                <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Where it went</Text>
                {[...spending, { category: 'Uncategorized', spentCents: report.spendingCents - budget.spentCents }].filter((item) => item.spentCents).map((item) => (
                  <View className="flex-row flex-wrap items-center justify-between gap-2" key={item.category}>
                    <Text className="max-w-full text-sm text-ink-600 dark:text-ink-300">{item.category}</Text>
                    {item.spentCents < 0 ? (
                      <Text className="max-w-full text-sm font-semibold tabular-nums text-mint-800 dark:text-mint-200">
                        {formatMoney(-item.spentCents)} net credit
                      </Text>
                    ) : <Money size="sm" cents={item.spentCents} />}
                  </View>
                ))}
                {needsReview ? <Button variant="secondary" label="Review unplanned purchase"
                  onPress={(event) => inspect(needsReview.id, event.currentTarget)} /> : null}
                <Button label="View all activity" variant="secondary" onPress={(event) => go('activity', event.currentTarget)} />
              </Card>
            </>
          ) : null}
          {page === 'budget' ? (
            <>
              <BudgetSnapshot total={budget} month="June" overLimitCount={overLimitCount} />
              {needsReview ? (
                <View className="gap-2">
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{sampleUnplannedNotice(needsReview)}</Text>
                  <Button ref={reviewButton} variant="secondary" label="Review unplanned purchase"
                    onPress={(event) => inspect(needsReview.id, event.currentTarget)} />
                </View>
              ) : null}
              <Card className="gap-5 p-5 sm:p-7">
                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Select a category to try a different limit.</Text>
                {spending.map((item) => {
                  const progress = budgetProgress(item.plannedCents, item.spentCents);
                  const over = progress.status === 'over';
                  const amountId = `${categoryAmounts}-budget-${item.category}`;
                  const overId = `${amountId}-over`;
                  return (
                    <View key={item.category} className="gap-2">
                      <Pressable ref={(node) => {
                        if (node) limitButtons.current.set(item.category, node);
                        else limitButtons.current.delete(item.category);
                      }} onPress={(event) => editing === item.category ? returnTo('budget') : editLimit(item.category, item.plannedCents, event.currentTarget)}
                        accessibilityRole="button" accessibilityLabel={`Edit ${item.category} limit`}
                        aria-describedby={over ? `${amountId} ${overId}` : amountId}
                        aria-expanded={editing === item.category}
                        accessibilityState={{ expanded: editing === item.category }}
                        className={`${touchSize} flex-row items-center gap-3 rounded-lg ${focus}`}>
                        <View className="min-w-0 flex-1 gap-2">
                          <View className="flex-row flex-wrap items-center justify-between gap-1">
                            <View className="max-w-full flex-row flex-wrap items-center gap-x-2 gap-y-1">
                              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{item.category}</Text>
                              {over ? (
                                <Text nativeID={overId} className="text-sm font-semibold tabular-nums text-orange-800 dark:text-orange-300">
                                  {`${formatMoney(-progress.remainingCents)} over limit`}
                                </Text>
                              ) : null}
                            </View>
                            <Text nativeID={amountId} className="text-sm tabular-nums text-ink-600 dark:text-ink-300">
                              {sampleSpentAgainstLimit(item.spentCents, item.plannedCents)}
                            </Text>
                          </View>
                          <Progress ratio={progress.spentShare ?? 0} />
                        </View>
                        <Ionicons name="pencil-outline" color={colors.textMuted} size={17} aria-hidden accessible={false} />
                      </Pressable>
                      {editing === item.category ? (
                        <View {...inlineEscape(() => returnTo('budget'))} className="gap-3 rounded-xl bg-ink-50 p-4 dark:bg-ink-950">
                          <Field label={`${editing} limit (USD)`} value={draft} keyboardType="decimal-pad"
                            onChangeText={(value) => setLimitDraft({ category: item.category, value, revision })}
                            autoFocus selectTextOnFocus returnKeyType="done" submitBehavior="submit" onSubmitEditing={() => saveLimit(item)}
                            {...(invalidAmount ? { error: 'Enter $0 to $10,000, with up to two decimal places.' } : {})} />
                          <View accessibilityLiveRegion="polite" aria-live="polite" aria-atomic="true">
                            {!invalidAmount && amount !== null ? (
                              <Text className="text-sm font-semibold text-ink-800 dark:text-ink-200">
                                {sampleLimitProjection(item.spentCents, amount)}
                              </Text>
                            ) : null}
                          </View>
                          <Button disabled={invalidAmount} label="Apply limit" onPress={() => saveLimit(item)} />
                          <Button variant="ghost" label="Cancel" onPress={() => returnTo('budget')} />
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </Card>
            </>
          ) : null}
          {page === 'bills' ? (
            <>
              <View className="gap-2.5">
                <View className="gap-4 rounded-[24px] bg-mint-800 p-5 sm:flex-row sm:items-end sm:gap-9 sm:p-6">
                  <View accessibilityLiveRegion="polite" aria-live="polite" aria-atomic="true" className="gap-1 sm:flex-1">
                    <Text className="text-sm font-medium leading-5 text-mint-100">Still expected in the next 30 days</Text>
                    <View key={dueCents} {...sampleMotion.result}>
                      <Text className="text-4xl font-semibold tracking-[-1px] tabular-nums text-white">{formatMoney(dueCents)}</Text>
                    </View>
                  </View>
                  <View className="gap-2.5 sm:flex-1 sm:pb-1">
                    <View className="flex-row flex-wrap justify-between gap-x-2 gap-y-1">
                      <Text className="text-sm font-semibold text-white">{paidCount} of {sampleBills.length} bills marked paid</Text>
                      <Text className="text-sm tabular-nums text-mint-100">{formatMoney(paidCents)}</Text>
                    </View>
                    <View aria-hidden className="flex-row gap-1.5">
                      {sampleBills.map(({ bill }, index) => (
                        <View key={bill.id} className="h-2 flex-1 overflow-hidden rounded-full bg-white/20">
                          <View {...sampleMotion.meter} className="h-full rounded-full bg-mint-200"
                            style={{ width: index < paidCount ? '100%' : '0%' }} />
                        </View>
                      ))}
                    </View>
                  </View>
                </View>
                <Text className="px-1 text-sm leading-5 text-ink-600 dark:text-ink-300">Check off a bill to update the total. No money moves.</Text>
              </View>
              <SampleBillCalendar key={revision} paid={paid}
                sideBySide={billsSideBySide}
                renderBills={(bills) => bills.map(({ bill, date, amountCents }) => {
                  const complete = paid.includes(bill.id);
                  return (
                    <View key={bill.id} className={`flex-row flex-wrap items-center border-t border-ink-100 dark:border-ink-800 ${compactBills ? 'gap-2 pt-2' : 'gap-3 pt-4'}`}>
                      <View className={`max-w-full flex-1 gap-1 ${compactBills ? 'min-w-[92px]' : 'min-w-[116px]'}`}>
                        <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{bill.name}</Text>
                        <Text className="text-sm text-ink-500 dark:text-ink-400" accessibilityLabel={formatFullDate(date)}>
                          {compactBills ? formatShortDate(date) : formatFullDate(date)}
                        </Text>
                      </View>
                      <Money size="sm" cents={amountCents} />
                      <Pressable accessibilityRole="checkbox" accessibilityLabel={`Paid, ${bill.name}`}
                        accessibilityState={{ checked: complete }} aria-checked={complete}
                        {...sampleMotion.control}
                        className={`${touchSize} flex-row items-center justify-center gap-1.5 rounded-xl border py-2 ${compactBills ? 'min-w-[44px] px-1' : 'px-3'} ${focus} ${complete
                          ? 'border-mint-600 bg-mint-50 dark:border-mint-500 dark:bg-mint-950'
                          : 'border-ink-300 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800'}`}
                        onPress={() => updateSample((current) => ({
                          ...current,
                          paid: toggleSampleBill(current.paid, bill.id),
                        }))}>
                        <Ionicons name={complete ? 'checkmark-circle' : 'ellipse-outline'} color={complete ? colors.accent : colors.textMuted}
                          size={compactBills ? 22 : 17} accessible={false} aria-hidden />
                        {compactBills ? null : <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Paid</Text>}
                      </Pressable>
                    </View>
                  );
                })} />
              {!billsSideBySide && paidCount > 0 ? (
                <Text className="px-1 text-center text-sm font-medium leading-5 tabular-nums text-mint-800 dark:text-mint-200">
                  {dueCents ? `${formatMoney(dueCents)} still expected in the next 30 days.` : 'All sample bills are marked paid.'}
                </Text>
              ) : null}
            </>
          ) : null}
          {page === 'goal' ? (
            <Card className={goalSideBySide ? 'flex-row items-stretch overflow-hidden' : 'overflow-hidden'}>
              <View className={`min-w-0 justify-between bg-mint-800 ${goalSideBySide ? 'flex-1' : ''}`}>
                <View className={readableWidth < 380 ? 'gap-2 p-4' : 'gap-3 p-5 sm:p-6'}>
                  <Text accessibilityRole="header" aria-level={2} className="text-base font-medium text-mint-100">{sampleGoal.name}</Text>
                  <View className="flex-row flex-wrap items-baseline gap-x-2">
                    <Text className="text-[34px] font-semibold leading-10 tracking-[-1.3px] text-white">{formatMoney(goal.remainingCents, { hideCents: true })}</Text>
                    <Text className="text-base font-medium text-mint-100">to go</Text>
                  </View>
                  <View className="h-2 overflow-hidden rounded-full bg-white/20" aria-hidden>
                    <View className="h-full rounded-full bg-mint-300" style={{ width: `${goal.progress * 100}%` }} />
                  </View>
                  <Text className="text-sm leading-5 text-mint-100">
                    {formatMoney(sampleGoal.savedCents, { hideCents: true })} of {formatMoney(sampleGoal.targetCents, { hideCents: true })} saved · {Math.round(goal.progress * 100)}%
                  </Text>
                </View>
                {isWeb && (goalSideBySide || readableWidth >= 380) ? <LisbonSkyline /> : null}
              </View>
              <View className={`min-w-0 justify-center ${goalSideBySide ? 'flex-[1.08]' : ''} ${readableWidth < 380 ? 'gap-3 p-4' : 'gap-4 p-5 sm:p-6'}`}>
                <Text className="text-base font-semibold text-ink-900 dark:text-ink-100">Set aside each month</Text>
                <View className="flex-row flex-wrap gap-2" role="group" accessibilityLabel="Monthly contribution">
                  {sampleContributions.map((cents) => (
                    <Pressable key={cents} accessibilityRole="button" aria-pressed={monthlyCents === cents}
                      accessibilityState={{ selected: monthlyCents === cents }}
                      onPress={() => updateSample((current) => ({ ...current, monthlyCents: cents }))}
                      {...sampleMotion.control}
                      className={`min-h-12 max-w-full flex-[1_1_4.25rem] items-center justify-center rounded-full px-2 py-2 ${focus} ${monthlyCents === cents ? 'bg-ink-900 dark:bg-mint-300' : 'bg-ink-100 hover:bg-ink-200 dark:bg-ink-800 dark:hover:bg-ink-700'}`}>
                      <Text className={`text-center text-base font-semibold tabular-nums ${monthlyCents === cents ? 'text-white dark:text-ink-950' : 'text-ink-800 dark:text-ink-100'}`}>{formatMoney(cents, { hideCents: true })}</Text>
                    </Pressable>
                  ))}
                </View>
                <View accessibilityLiveRegion="polite" aria-live="polite" aria-atomic="true" className="gap-1">
                  <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Projected completion</Text>
                  <Text key={goal.completionDate ?? 'none'} {...sampleMotion.result} className="text-2xl font-semibold tracking-tight text-mint-800 dark:text-mint-200">
                    {goal.completionDate ? formatFullDate(goal.completionDate) : 'No estimate'}
                  </Text>
                  <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">{goalPace}</Text>
                </View>
                <Text className="text-sm leading-5 text-ink-500 dark:text-ink-400">Assumes monthly deposits starting next month, with no interest or withdrawals.</Text>
              </View>
            </Card>
          ) : null}
          {page !== 'overview' ? <>
            {signedIn ? compactAccountActions : null}
            <Button variant="ghost" label={backLabel} onPress={() => returnTo(previous)} />
          </> : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
