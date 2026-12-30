import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  balanceTrendComparison,
  buildFinancialChartSeries,
  chartGranularityForPreset,
  financialMetricHeadline,
  financialMetricValue,
  FINANCIAL_METRIC_DEFINITIONS,
  formatFullDate,
  formatMoney,
  formatShortDate,
  RANGE_PRESETS,
  type BalanceChangePeriod,
  type FinancialSeriesPoint,
  type NetWorthSummary,
  type RangePreset,
} from '@mintea/core';
import { useTheme } from '../../lib/theme';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { Card, ErrorNotice, Money } from '../ui';
import { FittedAccountBalance } from '../accounts/FittedAccountBalance';
import { FinancialChart, balancePointStatus } from '../FinancialChart';
import { TrendControls, type TrendDisplay } from './TrendControls';
import { LeafContours } from './MonthlyCards';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { isShortOverviewLandscape, isShortOverviewPhone, overviewBalanceFooter } from '../../lib/overviewLayout';
import type { overviewHistoryScope } from './overviewReadScope';

const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset';
const focus = `${ring} focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300`;

export type { TrendDisplay } from './TrendControls';
export const DEFAULT_TREND_DISPLAY: TrendDisplay = { metric: 'netWorth', chart: 'line' };
type BalanceAction = { label: string; trigger: Ref<View>; open: () => void };

// Preserve the original accessible name and clipboard text on the web.
// Break only between groups, keeping fractional digits with the units.
function groupedAmount(amount: string) {
  if (!amount.includes(',')) return amount;
  if (Platform.OS !== 'web') return amount.replaceAll(',', ',\u200B');
  return amount.split(',').flatMap((part, index) => index ? [',', <wbr key={index} />, part] : [part]);
}

export function TrendPanel({
  data, summary, currency, currencies, onCurrency, preset, onPreset, error, retry, openAccounts, earlierBalances,
  openCashFlow, openCombined, balanceDetails, display, onDisplay, historyScope, balancesStale = false, includesBankBalances = false,
  noBalanceHistory = false, todayBalance, updateBalance, allowPreview = false, revealChart, summaryLayout = false, wideLayout = false,
}: {
  data?: FinancialSeriesPoint[];
  summary: NetWorthSummary | null;
  currency: string;
  currencies: string[];
  onCurrency: (currency: string) => void;
  preset: RangePreset;
  onPreset: (preset: RangePreset) => void;
  error: boolean;
  retry: () => void;
  openAccounts: (event: GestureResponderEvent) => void;
  earlierBalances?: BalanceAction & { showAlongsideToday?: boolean };
  todayBalance?: BalanceAction;
  updateBalance?: BalanceAction;
  noBalanceHistory?: boolean;
  openCashFlow?: () => void;
  openCombined?: () => void;
  balanceDetails?: (period: BalanceChangePeriod) => ReactNode;
  display?: TrendDisplay;
  onDisplay?: (display: TrendDisplay) => void;
  historyScope?: ReturnType<typeof overviewHistoryScope>;
  balancesStale?: boolean;
  includesBankBalances?: boolean;
  allowPreview?: boolean;
  revealChart?: (toggle: View, plot: View, current: () => boolean) => void;
  summaryLayout?: boolean;
  wideLayout?: boolean;
}) {
  const { colors } = useTheme();
  const { fontScale: deviceScale, width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [webTextScale, setWebTextScale] = useState(1);
  const fontScale = Math.max(1, deviceScale, webTextScale);
  const [localDisplay, setLocalDisplay] = useState(DEFAULT_TREND_DISPLAY);
  const { metric, chart } = display ?? localDisplay;
  const noBalanceScope = summary === null && metric !== 'cashFlow';
  const currentTotal = noBalanceHistory && metric === 'netWorth' && !error && !balancesStale ? summary : null;
  const startingHistory = currentTotal !== null;
  const setDisplay = onDisplay ?? setLocalDisplay;
  const [panelWidth, setPanelWidth] = useState(0);
  const [footerWidth, setFooterWidth] = useState(0);
  const readableWidth = (panelWidth || windowWidth || 0) / Math.max(1, fontScale);
  // With no history the Net worth heading already identifies the amount.
  // Preserve the recorded date or coverage explanation for every dated value.
  const shortLandscape = windowWidth > windowHeight && windowHeight / fontScale < 370;
  const conciseStart = startingHistory && (shortLandscape || (readableWidth < 380 && fontScale >= 1.5));
  const small = readableWidth < 440;
  const narrow = readableWidth < 340;
  const standardPlotHeight = panelWidth > 520 ? 183 : narrow ? 108 : small ? 123 : 154;
  // Keep a full touch target for each range before placing all six in one row.
  const rangeWidth = RANGE_PRESETS.length * (Platform.OS === 'android' ? 48 : 44);
  const twoRows = readableWidth < rangeWidth;
  // Explicit rows keep native layout from wrapping six flexible controls
  // into uneven columns as the panel is measured.
  const ranges = twoRows ? [RANGE_PRESETS.slice(0, 3), RANGE_PRESETS.slice(3)] : [RANGE_PRESETS];
  const rangeInset = readableWidth >= rangeWidth + 40 || twoRows ? 'mx-3 p-1 sm:mx-4'
    : readableWidth >= rangeWidth + 8 ? 'p-1' : 'py-1';
  const definition = FINANCIAL_METRIC_DEFINITIONS[metric];
  // Balance lines draw changes on the dates they were recorded.
  const granularity = metric !== 'cashFlow' && chart === 'line'
    ? 'daily'
    : chartGranularityForPreset(preset);
  const balanceEndpoints = useMemo(() => {
    if (metric === 'cashFlow') return null;
    const relevant = (data ?? []).filter(({ balanceCoverage }) => {
      const coverage = balanceCoverage?.[metric];
      return coverage && (coverage.coveredAccounts > 0 || Boolean(coverage.unverifiedAccounts));
    });
    const first = relevant[0];
    const last = relevant.at(-1);
    if (!first || !last) return null;
    const endpoint = (point: FinancialSeriesPoint) => ({
      date: point.date, coverage: point.balanceCoverage?.[metric], valueCents: financialMetricValue(point, metric),
    });
    return {
      first: endpoint(first), last: endpoint(last),
      hasUnverified: relevant.some(({ balanceCoverage }) => Boolean(balanceCoverage?.[metric].unverifiedAccounts)),
    };
  }, [data, metric]);
  const { series, total, balance, first, latest, outOfRange } = useMemo(() => {
    try {
      const series = buildFinancialChartSeries(data ?? [], metric, granularity);
      const daily = metric === 'cashFlow' ? [] : granularity === 'daily' ? series
        : buildFinancialChartSeries(data ?? [], metric, 'daily');
      return {
        series,
        total: financialMetricHeadline(series, metric),
        balance: balanceTrendComparison(daily),
        latest: daily.at(-1),
        first: daily[0],
        outOfRange: false,
      };
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return { series: [], total: null, balance: balanceTrendComparison([]), outOfRange: true };
    }
  }, [data, granularity, metric]);
  // Carry-forward dates are useful context but do not make a sparse balance
  // history dense. Keep the full scale when there are many actual readings.
  const sparseBalancePlot = wideLayout && metric !== 'cashFlow' && chart === 'line' &&
    balance.observations >= 1 && balance.observations <= 5;
  const plotHeight = sparseBalancePlot ? Math.min(standardPlotHeight, 144) : standardPlotHeight;
  const leadBalance = wideLayout && metric === 'netWorth' && !!summary && !error && !balancesStale && !outOfRange;
  const latestCoverage = latest?.coverage;
  const partialCoverage = latestCoverage && latestCoverage.coveredAccounts < latestCoverage.eligibleAccounts;
  const recordedDate = latestCoverage?.lastRecordedDate;
  // A single verified reading can be carried forward. Keep its real date so
  // a partial historical subtotal is never mistaken for current net worth.
  const singleObservation = metric === 'netWorth' && summary && !error && !balancesStale && !outOfRange &&
    latest && recordedDate && recordedDate === first?.date && first.coverage &&
    balance.observations === 1 && !balance.scopeChanged && !balanceEndpoints?.hasUnverified
    ? { date: recordedDate, cents: latest.valueCents, coverage: first.coverage } : null;
  const singleBalance = singleObservation && !partialCoverage &&
    singleObservation.coverage.recordedAccounts === singleObservation.coverage.eligibleAccounts ? singleObservation : null;
  const partialSingleBalance = singleObservation && partialCoverage &&
    singleObservation.coverage.recordedAccounts === singleObservation.coverage.coveredAccounts ? singleObservation : null;
  const separateCurrentNetWorth = metric === 'netWorth' && summary && !balancesStale && !startingHistory && !partialSingleBalance &&
    (error || total === null || partialCoverage || summary.netCents !== total) ? summary : null;
  const compactBalance = startingHistory || singleBalance !== null || partialSingleBalance !== null;
  const duplicateTotals = singleBalance && summary?.netCents === singleBalance.cents &&
    summary.assetsCents === singleBalance.cents && summary.liabilitiesCents === 0;
  const accountTotals = startingHistory || duplicateTotals ? null : summary;
  const showCurrentTotals = Boolean(partialCoverage || singleBalance || (separateCurrentNetWorth && total !== null));
  const motionAllowed = useMotionAllowed(historyScope !== undefined);
  const scope = useMemo(() => JSON.stringify([historyScope, currency]), [currency, historyScope]);
  const [expandedScope, setExpandedScope] = useState<string | null>(null);
  const toggle = useRef<View>(null);
  const revealRequested = useRef<{ scope: string; view: string; opener?: View } | null>(null);
  const chartId = useId();
  // Keep the full explanation when history and current balances disagree,
  // or when a change in coverage would make a short comparison misleading.
  const canPreview = allowPreview && metric === 'netWorth' && chart === 'line' && !compactBalance &&
    !error && !balancesStale && !outOfRange && total !== null && summary?.netCents === total &&
    Boolean(latestCoverage && recordedDate && !partialCoverage && balance.change && !balanceEndpoints?.hasUnverified);
  const preview = canPreview && expandedScope !== scope;
  const shortPortrait = isShortOverviewPhone(windowWidth, windowHeight, fontScale);
  const shortPhoneChart = canPreview && (shortPortrait || isShortOverviewLandscape(windowWidth, windowHeight, fontScale));
  // Make room for the first activity row above bottom navigation on short portraits.
  const previewHeight = shortPortrait && windowHeight <= 520 ? 40 : shortPhoneChart ? 50 : 76;
  const view = `${metric}-${chart}-${preset}`;
  const pendingTransition = useRef<{ scope: string; view: string } | null>(null);
  const canRequestTransition = motionAllowed && !error && !balancesStale;
  const canTransition = canRequestTransition && !preview && !noBalanceScope && !outOfRange && !singleBalance && !partialSingleBalance;
  const openPreview = () => {
    if (canRequestTransition) pendingTransition.current = { scope, view };
    revealRequested.current = revealChart ? { scope, view } : null;
    setExpandedScope(scope);
  };
  const revealAxis = useCallback((axis: View) => {
    const requested = revealRequested.current;
    revealRequested.current = null;
    if (!revealChart || !requested || requested.scope !== scope || requested.view !== view || preview ||
      (!requested.opener && !canPreview)) return;
    let live = true;
    const frame = requestAnimationFrame(() => {
      const control = requested.opener ?? toggle.current;
      const current = () => live && (Platform.OS !== 'web' || !document.hidden) && (requested.opener
        ? Platform.OS !== 'web' || document.activeElement === (control as unknown as HTMLElement)
        : toggle.current === control);
      if (control && current()) revealChart(control, axis, current);
    });
    return () => { live = false; cancelAnimationFrame(frame); };
  }, [canPreview, preview, revealChart, scope, view]);
  function changeView(next: TrendDisplay, nextPreset: RangePreset) {
    if (allowPreview) setExpandedScope(scope);
    const target = `${next.metric}-${next.chart}-${nextPreset}`;
    if (canRequestTransition && target !== view) pendingTransition.current = { scope, view: target };
  }
  const takeTransition = useCallback(() => {
    if (pendingTransition.current?.scope !== scope || pendingTransition.current.view !== view) return false;
    pendingTransition.current = null;
    return true;
  }, [scope, view]);
  useLayoutEffect(() => {
    const reveal = revealRequested.current;
    if (reveal && (!revealChart || preview || reveal.scope !== scope || reveal.view !== view ||
        error || balancesStale || total === null || !series.length)) {
      revealRequested.current = null;
    }
    const pending = pendingTransition.current;
    if (pending && (!canTransition || pending.scope !== scope || pending.view !== view || (data !== undefined && series.length < 2))) {
      pendingTransition.current = null;
    }
  }, [balancesStale, canTransition, data, error, preview, revealChart, scope, series.length, total, view]);
  const start = first?.date;
  const change = balanceEndpoints?.hasUnverified ? null : balance.change;
  const up = (change?.changeCents ?? 0) > 0;
  const favorable = metric === 'liabilities' ? !up : up;
  const showDate = (day: string) => day.slice(0, 4) === latest?.date.slice(0, 4)
    ? formatShortDate(day) : `${formatShortDate(day)}, ${day.slice(0, 4)}`;
  const through = latest && (small && start?.slice(0, 4) === latest.date.slice(0, 4)
    ? formatShortDate(latest.date) : `${formatShortDate(latest.date)}, ${latest.date.slice(0, 4)}`);
  const carriedReading = preview && latestCoverage?.recordedAccounts === 0 ? recordedDate : undefined;
  const compactThrough = preview && latest
    ? `${carriedReading ? 'last recorded' : includesBankBalances ? 'recorded' : 'as of'} ${showDate(carriedReading ?? latest.date)}` : null;
  const latestStatus = latest ? balancePointStatus(latest, recordedDate ? `Latest reading ${showDate(recordedDate)}` : undefined, false) : null;
  const context = [balance.scopeChanged ? 'Accounts in this trend changed' : null,
    !carriedReading && latestStatus !== 'Recorded' ? latestStatus : null].filter(Boolean).join(' · ');
  const unverifiedNotice = balanceEndpoints?.hasUnverified
    ? balanceEndpoints.last.valueCents === null
      ? `No verified ${currency} balance for ${formatFullDate(balanceEndpoints.last.date)}. Only verified amounts appear in the chart.`
      : `Some amounts have a different or unverified currency. The chart shows verified ${currency} balances only.`
    : null;
  // The query returns every requested day. The balance series starts when a value is available.
  const requestedStart = data?.[0]?.date;
  const shorterHistory = !preview && !error && first?.coverage && requestedStart && first.date > requestedStart;
  const historyNotice = shorterHistory
    ? change ? 'This comparison starts at the first available balance.'
      : `Available balances begin ${formatFullDate(first.date)}.`
    : null;
  const changeValue = change ? formatMoney(change.changeCents, { currency, signDisplay: 'exceptZero' }) : '';
  const changePercent = !compactThrough && change && change.changeRatio !== null && Math.abs(change.changeRatio) >= 0.0005
    ? ` (${Math.abs(change.changeRatio * 100).toFixed(1)}%)` : '';
  const changeDates = start && through
    ? compactThrough ? `since ${showDate(start)} · ${compactThrough}` : `${showDate(start)} – ${through}`
    : '';
  const cashFlowAction = metric === 'cashFlow' && openCashFlow ? (
    <Pressable accessibilityRole="button" onPress={openCashFlow}
      className={`min-h-11 flex-row items-center gap-2 self-start rounded-lg px-1 ${focus}`}>
      <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">View this period in Reports</Text>
      <Ionicons aria-hidden name="arrow-forward" color={colors.accent} size={15} accessible={false} />
    </Pressable>
  ) : null;
  const comparison = metric === 'cashFlow' ? (
    cashFlowAction ?? <Text className="text-sm text-ink-500 dark:text-ink-400">Posted income less spending for this period</Text>
  ) : (
    <View className="gap-0.5">
      {change && start ? (
        <View className="flex-row flex-wrap items-center gap-x-2"
          {...(Platform.OS !== 'web' ? {
            accessible: true,
            accessibilityLabel: `${separateCurrentNetWorth ? 'Chart' : definition.label} change, ${changeValue}${changePercent}, ${changeDates}`,
          } : {})}>
          {separateCurrentNetWorth ? <Text className="text-sm text-ink-600 dark:text-ink-300">Chart change</Text> : null}
          <Text className={`max-w-full text-sm font-semibold tabular-nums web:[overflow-wrap:anywhere] ${!change.changeCents
            ? 'text-ink-600 dark:text-ink-300' : favorable ? 'text-positive dark:text-mint-300' : 'text-negative dark:text-red-300'}`}>
            {changeValue}{changePercent}
          </Text>
          <Text className={`max-w-full ${compactThrough ? 'text-xs' : 'text-sm'} text-ink-600 dark:text-ink-300`}>
            {changeDates}
          </Text>
        </View>
      ) : through ? <Text className="text-sm text-ink-600 dark:text-ink-300">Through {through}</Text> : null}
      {historyNotice ? <Text aria-live="polite" accessibilityLiveRegion="polite"
        className="max-w-full text-xs leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{historyNotice}</Text> : null}
      {context ? <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{context}</Text> : null}
    </View>
  );

  // Keep the range above loading, but share a row with the metric on
  // wide cards. Measure the card itself, since desktop columns can be narrow.
  const inlineRanges = !canPreview && panelWidth > 0 && readableWidth >= (currencies.length > 1 || currency !== 'USD' ? 586 : 502);
  const selector = !balancesStale && !noBalanceScope && !startingHistory ? (
    <View accessibilityRole="radiogroup" accessibilityLabel="Chart range"
      {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}
      className={`rounded-2xl bg-ink-50 dark:bg-ink-950 ${inlineRanges ? 'w-[304px] p-1' : 'mb-2 sm:mb-4 ' + rangeInset}`}>
      {ranges.map((row, index) => (
        <View key={index} className="flex-row items-stretch">
          {row.map((option) => {
            const selected = preset === option;
            return (
              <Pressable key={option} accessibilityRole="radio" accessibilityLabel={option === 'ALL' ? 'Up to five years of history' : `${option} chart range`}
                accessibilityState={{ checked: selected }} aria-checked={selected} onPress={() => {
                  changeView({ metric, chart }, option);
                  onPreset(option);
                }}
                tabIndex={Platform.OS === 'web' ? (selected ? 0 : -1) : undefined}
                className={`min-h-[44px] android:min-h-[48px] min-w-0 flex-1 items-center justify-center rounded-xl border ${focus} ${selected
                  ? 'border-mint-200 bg-mint-100 dark:border-mint-800 dark:bg-mint-900'
                  : 'border-transparent hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-700'}`}>
                <Text className={`text-xs ${selected ? 'font-bold text-mint-900 dark:text-mint-100' : 'font-semibold text-ink-600 dark:text-ink-300'}`}>
                  {option === 'ALL' ? '5Y' : option}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  ) : null;
  const balanceAction = startingHistory ? todayBalance ?? earlierBalances
    : data && !error && !outOfRange && !noBalanceScope && metric !== 'cashFlow' && balance.observations < 2
      ? todayBalance ?? earlierBalances : undefined;
  const balanceActions = !balanceAction ? []
    : balanceAction === todayBalance && earlierBalances?.showAlongsideToday ? [balanceAction, earlierBalances] : [balanceAction];
  const highlightBalanceAction = compactBalance || Boolean(todayBalance && balanceAction === todayBalance);
  const ongoingAction = metric === 'netWorth' && !error && !balancesStale && !noBalanceScope &&
    !startingHistory && !todayBalance
    ? updateBalance : undefined;
  // Put routine updates before the plot on phones and narrow cards. The
  // heading can wrap without giving up the currency or chart controls.
  const updateInHeading = Boolean(ongoingAction && !compactBalance && !inlineRanges &&
    (canPreview || windowWidth < 768 || (panelWidth > 0 && small)));
  const footerAction = updateInHeading ? undefined : ongoingAction;
  const accountLabel = !summary || currencies.length > 1 ? `View accounts in ${currency}` : 'View accounts';
  const totals = accountTotals ? [
    { label: 'Assets', cents: accountTotals.assetsCents },
    { label: (accountTotals.liabilitiesCents ?? 0) > 0 ? 'Net credit' : 'Liabilities',
      cents: accountTotals.liabilitiesCents === null ? null : Math.abs(accountTotals.liabilitiesCents) },
  ].map(({ label, cents }) => ({ label, amount: cents !== null && Number.isSafeInteger(cents) ? formatMoney(cents, { currency }) : null })) : [];
  const { columns, inlineActions, fontSize } = overviewBalanceFooter(
    footerWidth || (panelWidth || windowWidth || 0) - 24, fontScale,
    Math.max(1, ...totals.map(({ amount }) => (amount ?? 'Out of range').length)),
    accountLabel.length * 8 + 24 + (footerAction ? footerAction.label.length * 8 + 24 : 0),
  );
  // The web layout measures rem units. A fixed inline pixel size would
  // leave the amounts behind when the reader increases the text size.
  const amountType = fontSize === 20 ? 'text-xl leading-[1.5625rem]' : 'text-sm leading-[1.125rem]';
  const nativeAmountStyle = Platform.OS === 'web' ? undefined : { fontSize, lineHeight: Math.ceil(fontSize * 1.25) };
  const inlineUpdate = footerAction && (!accountTotals || inlineActions);
  const inlineAccounts = accountTotals ? inlineActions : !small;
  const centerBalanceAction = Platform.OS === 'web' && windowWidth >= 768 && Boolean(inlineUpdate);
  const balanceButton = ongoingAction ? (
    <Pressable ref={ongoingAction.trigger} accessibilityRole="button" onPress={ongoingAction.open}
      className={`min-h-[44px] android:min-h-[48px] max-w-full ${centerBalanceAction ? 'self-center' : 'self-start'} justify-center rounded-lg px-2 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
      <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">
        {ongoingAction.label}
      </Text>
    </Pressable>
  ) : null;
  // Keep the headline and disclosure together while the plot and its controls change.
  const disclosure = canPreview ? {
    id: chartId,
    view,
    ranges: selector,
    trigger: (
      <View className="mx-3 flex-row flex-wrap items-center justify-between gap-x-2 border-b border-ink-100 dark:border-ink-800">
        <Pressable ref={toggle} accessibilityRole="button" accessibilityState={{ expanded: !preview }} aria-expanded={!preview}
          aria-controls={chartId} onPress={preview ? openPreview : () => setExpandedScope(null)}
          className={`min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] max-w-full flex-row items-center gap-1 rounded-lg px-1 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
          <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200">
            {preview ? 'Explore chart' : 'Collapse chart'}
          </Text>
          <Ionicons name={preview ? 'chevron-down' : 'chevron-up'} color={colors.accent} size={15} aria-hidden accessible={false} />
        </Pressable>
        {preview ? (
          <Pressable accessibilityRole="button" onPress={openAccounts} accessibilityHint={`Open account balances in ${currency}.`}
            className={`min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] max-w-full flex-row items-center gap-1 rounded-lg px-1 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
            <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200">{accountLabel}</Text>
            <Ionicons name="arrow-forward" color={colors.accent} size={16} aria-hidden accessible={false} />
          </Pressable>
        ) : null}
      </View>
    ),
  } : undefined;
  const chartBalanceLabel = separateCurrentNetWorth ? 'Chart closing balance' : definition.periodLabel;
  const spokenChartBalance = unverifiedNotice
    ? `Verified ${separateCurrentNetWorth ? 'chart closing balance' : definition.label.toLowerCase()}` : chartBalanceLabel;
  const plot = total === null ? null : (
    <FinancialChart key={canPreview ? scope : `${scope}-${view}`}
      series={series} label={definition.label} headlineCents={total} headlineLabel={latest
        ? `${spokenChartBalance}, ${formatFullDate(latest.date)}` : chartBalanceLabel}
      chartType={chart} granularity={granularity} currency={currency} featured webTextScale={webTextScale} comparison={comparison}
      secondaryBalanceHeadline={Boolean(separateCurrentNetWorth)}
      overviewPreview={preview} overviewDisclosure={disclosure}
      onOverviewAxisReady={revealChart ? revealAxis : undefined}
      onExplorePreview={preview ? openPreview : undefined} height={preview ? previewHeight : canPreview && isShortOverviewLandscape(windowWidth, windowHeight, fontScale)
        ? Math.min(plotHeight, 120) : plotHeight}
      takeTransition={canTransition && series.length > 1 ? takeTransition : undefined} includeZero={metric === 'cashFlow'} />
  );

  const tintedBalance = startingHistory || (canPreview && Platform.OS !== 'web');
  const balanceGradient = Platform.OS === 'web' && !startingHistory && (leadBalance || canPreview);

  return (
    <Card className={`grow overflow-hidden px-1 sm:px-2 ${conciseStart || shortPhoneChart ? 'pt-[4px]' : 'pt-2 sm:pt-3'} ${
      tintedBalance ? '!bg-mint-50 dark:!bg-mint-950'
        : balanceGradient ? 'relative !border-mint-200/70 dark:!border-mint-800/70' : ''
    }`}>
      {balanceGradient ? (
        <View aria-hidden pointerEvents="none" className={`absolute inset-x-0 top-0 bg-gradient-to-b to-transparent ${canPreview
          ? 'h-[160px] from-mint-100 dark:from-mint-800' : 'h-[clamp(112px,16vw,180px)] from-mint-50 dark:from-mint-900/75'}`} />
      ) : null}
      {startingHistory ? <LeafContours quiet /> : null}
      {/* Browser text zoom resizes rem units independently of the window.
          Observe one rem without affecting card layout or focus. */}
      {Platform.OS === 'web' ? (
        <View aria-hidden pointerEvents="none" className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
      ) : null}
      <TrendControls balanceAction={updateInHeading ? balanceButton : null} display={{ metric, chart }} onWidth={setPanelWidth} ranges={inlineRanges ? selector : null}
        onDisplay={(next, opener) => {
          if (opener && revealChart && (windowHeight / fontScale <= 620 || windowWidth / fontScale < 600)) {
            revealRequested.current = { scope, view: `${next.metric}-${next.chart}-${preset}`, opener };
          }
          changeView(next, preset);
          setDisplay(next);
        }}
        currency={currency} currencies={currencies} onCurrency={(next) => {
          if (currency !== next) pendingTransition.current = null;
          onCurrency(next);
        }} onCombined={openCombined} />
      {separateCurrentNetWorth ? (
        <View className="mx-3 mb-2 min-w-0 gap-0.5 border-b border-ink-100 px-1 pb-2 pt-1 dark:border-ink-800 sm:mx-4">
          <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">
            {includesBankBalances ? 'Latest saved net worth' : 'Current net worth'}
          </Text>
          <FittedAccountBalance cents={separateCurrentNetWorth.netCents} currency={currency} />
        </View>
      ) : null}
      {!canPreview && !inlineRanges ? selector : null}
      {error && !balancesStale && !noBalanceScope ? <ErrorNotice message={data ? 'History couldn’t refresh. Showing the last loaded values.' : 'History couldn’t load.'} onRetry={retry} /> : null}
      {balancesStale ? (
        <View accessibilityLiveRegion="polite" className="gap-2 px-4 py-4">
          {summary ? <>
            <Text className="text-sm text-ink-600 dark:text-ink-300">Last loaded net worth</Text>
            <FittedAccountBalance cents={summary.netCents} currency={currency} />
          </> : null}
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Refresh Overview to check the trend and source balances.</Text>
        </View>
      ) : noBalanceScope ? (
        <Text className="px-4 py-5 text-sm leading-5 text-ink-600 dark:text-ink-300">
          No {currency} accounts are included in net worth.
        </Text>
      ) : currentTotal || singleBalance || partialSingleBalance ? (
        <View className={`gap-1.5 px-4 pb-2 ${summaryLayout && startingHistory ? 'pt-3' : `grow justify-center ${conciseStart ? '' : 'pt-1 sm:pt-2'}`}`}>
          {!conciseStart ? <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">
            {singleBalance ? `Recorded ${formatFullDate(singleBalance.date)}` : includesBankBalances ? 'Latest saved total' : 'Current total'}
          </Text> : null}
          <FittedAccountBalance cents={singleBalance?.cents ?? summary?.netCents ?? null} currency={currency}
            size={separateCurrentNetWorth ? 'detail' : 'hero'} />
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            {partialSingleBalance ? `History covers ${partialSingleBalance.coverage.coveredAccounts} of ${partialSingleBalance.coverage.eligibleAccounts} accounts on ${formatFullDate(partialSingleBalance.date)}.`
              : singleBalance ? 'A second balance date starts the trend.'
              : balanceAction ? 'Record a balance to start your net worth history.' : 'Your net worth history starts with the first recorded balance.'}
          </Text>
        </View>
      ) : data === undefined ? error ? null : (
        <View aria-live="polite" accessibilityLiveRegion="polite" className="gap-2 px-4 pb-4">
          <Text className="text-sm text-ink-500 dark:text-ink-400">Loading history…</Text>
          {!separateCurrentNetWorth ? <View aria-hidden className="h-12 w-48 max-w-full rounded-xl bg-ink-100 dark:bg-ink-800" /> : null}
          <View aria-hidden style={{ height: 44 * fontScale }} />
          <View aria-hidden className="justify-center" style={{ height: plotHeight + 44 }}>
            <View className="border-t border-dashed border-ink-200 dark:border-ink-700" />
          </View>
        </View>
      ) : outOfRange ? (
        <Text className="px-4 py-12 text-sm leading-5 text-ink-600 dark:text-ink-300">
          These amounts are too large to chart accurately. Choose another metric or a shorter date range.
        </Text>
      ) : total === null ? (
        <View className="gap-2 px-4 py-5">
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{unverifiedNotice ?? definition.emptyMessage}</Text>
        </View>
      ) : plot}
      {includesBankBalances && metric !== 'cashFlow' && !balancesStale && (summary || total !== null) ? (
        <Text className="px-4 pb-2 text-xs leading-5 text-ink-600 dark:text-ink-300">Bank balance dates show when Mintea recorded the amounts.</Text>
      ) : null}
      {!balancesStale && total !== null && unverifiedNotice ? (
        <Text className="px-4 pb-2 text-xs leading-5 text-ink-600 dark:text-ink-300">{unverifiedNotice}</Text>
      ) : null}
      {balanceActions.length ? (
        <View className={`mx-4 flex-row flex-wrap items-center gap-x-2 ${highlightBalanceAction ? 'mb-2' : ''}`}>
          {balanceActions.map((action) => (
            <Pressable key={action === todayBalance ? 'today' : 'earlier'} ref={action.trigger}
              accessibilityRole="button" onPress={action.open}
              className={`min-h-11 max-w-full flex-row items-center gap-2 rounded-lg ${highlightBalanceAction && action === balanceAction
                ? 'bg-mint-50 px-3 py-2 hover:bg-mint-100 dark:bg-mint-950 dark:hover:bg-mint-900' : 'px-1'} ${focus}`}>
              <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">{action.label}</Text>
              <Ionicons aria-hidden name="arrow-forward" color={colors.accent} size={15} accessible={false} />
            </Pressable>
          ))}
        </View>
      ) : null}
      {!balancesStale && total === null && cashFlowAction ? <View className="px-4">{cashFlowAction}</View> : null}
      {!noBalanceScope && metric === 'liabilities' && series.some((point) => point.valueCents < 0) ? (
        <Text className="px-4 pb-2 text-xs leading-5 text-ink-600 dark:text-ink-300">
          Values below zero represent a net credit on your debt accounts.
        </Text>
      ) : null}
      {balanceDetails && !preview && !error && !balancesStale && !outOfRange && !noBalanceScope && !singleBalance && metric !== 'cashFlow' && balanceEndpoints &&
        balanceEndpoints.first.date < balanceEndpoints.last.date
        ? balanceDetails({ metric, currency, first: balanceEndpoints.first, last: balanceEndpoints.last }) : null}
      {!balancesStale && !preview ? (
        <View onLayout={(event) => setFooterWidth(event.nativeEvent.layout.width)}
          className={`mx-3 border-t border-ink-100 dark:border-ink-800 ${inlineUpdate ? 'flex-row flex-wrap items-center gap-x-2' : ''}`}>
          <Pressable accessibilityRole="button" onPress={openAccounts} accessibilityHint={`Open account balances in ${currency}.`}
            className={`min-h-11 gap-2 rounded-lg px-1 py-2.5 hover:bg-ink-50 sm:py-3 dark:hover:bg-ink-800 ${inlineAccounts ? 'flex-row items-center' : 'items-stretch'} ${inlineUpdate ? 'min-w-0 grow' : ''} ${focus}`}>
            {accountTotals ? (
              <View className={`min-w-0 gap-1.5 ${inlineAccounts ? 'flex-1' : ''}`}>
                {showCurrentTotals ? <Text className="text-sm font-semibold text-ink-700 dark:text-ink-200">Current account totals</Text> : null}
                <View className={`gap-2 ${columns ? 'flex-row' : ''}`}>
                  {totals.map(({ label, amount }) => (
                    <View key={label} className={`min-w-0 gap-1 ${columns ? 'flex-1' : ''}`}>
                      <Text className="text-xs font-medium text-ink-500 dark:text-ink-400">{showCurrentTotals ? label : `Latest ${label.toLowerCase()}`}</Text>
                      {amount === null ? <Money cents={null} currency={currency} size="sm" /> : (
                        <Text accessibilityLabel={amount} style={nativeAmountStyle}
                          className={`max-w-full font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${amountType}`}>
                          {columns ? amount : groupedAmount(amount)}
                        </Text>
                      )}
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
            <View className={`max-w-full flex-row items-center gap-1 ${!inlineAccounts || !accountTotals ? 'justify-between' : ''} ${compactBalance && !accountTotals && !small ? 'flex-1' : ''}`}>
              <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200">
                {accountLabel}
              </Text>
              <Ionicons name="arrow-forward" color={colors.accent} size={16} aria-hidden accessible={false} />
            </View>
          </Pressable>
          {footerAction ? balanceButton : null}
        </View>
      ) : null}
    </Card>
  );
}
