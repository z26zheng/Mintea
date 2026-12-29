import { type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, type LayoutChangeEvent, Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Line,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from 'react-native-svg';
import { area, curveMonotoneX, curveStepAfter, line } from 'd3-shape';
import {
  formatCompactDate,
  formatFullDate,
  formatMoney,
  formatMonthLabel,
  formatShortDate,
  type ChartGranularity,
  type FinancialChartPoint,
} from '@mintea/core';

import { balancePlotPaths, recordedBalanceArea, chartHeadlineSize, chartTouchDirection, chartValueOffset, chartValueWindow, forecastScale, indexAtPosition, moveCursor, nearestPlotMarker } from '../lib/plot';
import { focusReturnedControl } from '../lib/modalRouteFocus';
import { useTheme } from '../lib/theme';

export type FinancialChartType = 'line' | 'bar';

const PADDING = { top: 12, right: 10, bottom: 12, left: 10 };

function OverviewPlotMarks({ children, takeTransition }: { children: ReactNode; takeTransition?: () => boolean }) {
  const [opacity] = useState(() => new Animated.Value(1));
  // The marks are memoized. Changes to data or layout finish the current
  // fade without fading in a second set of financial marks.
  useLayoutEffect(() => {
    if (!takeTransition?.()) return;
    opacity.setValue(0.55);
    const animation = Animated.timing(opacity, {
      toValue: 1, duration: 160, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    animation.start();
    return () => {
      animation.stop();
      opacity.setValue(1);
    };
  }, [children, opacity, takeTransition]);
  return <Animated.View pointerEvents="none" style={{ opacity }}>{children}</Animated.View>;
}

export function balancePointStatus(point: FinancialChartPoint, carriedLabel?: string, includeCoverage = true) {
  const coverage = point.coverage;
  if (!coverage) return null;
  const status = !coverage.recordedAccounts
    ? carriedLabel ?? (coverage.lastRecordedDate ? `Carried from ${formatFullDate(coverage.lastRecordedDate)}` : 'Carried forward')
    : coverage.recordedAccounts < coverage.coveredAccounts
      ? `${coverage.recordedAccounts} of ${coverage.coveredAccounts} balances updated` : 'Recorded';
  return includeCoverage && coverage.coveredAccounts < coverage.eligibleAccounts
    ? `${status} · ${coverage.coveredAccounts} of ${coverage.eligibleAccounts} accounts represented` : status;
}

export function FinancialChart({
  series,
  chartType,
  granularity,
  label,
  headlineLabel,
  headlineCents,
  currency = 'USD',
  includeZero = false,
  forecast = false,
  height = 200,
  featured = false,
  secondaryBalanceHeadline = false,
  webTextScale = 1,
  overviewPreview = false,
  overviewDisclosure,
  onOverviewAxisReady,
  onExplorePreview,
  takeTransition,
  comparison,
  pointControl,
  recordedOnly = false,
  valuesHeadingLevel = 2,
}: {
  series: FinancialChartPoint[];
  chartType: FinancialChartType;
  granularity: ChartGranularity;
  label: string;
  headlineLabel: string;
  headlineCents: number;
  currency?: string;
  includeZero?: boolean;
  forecast?: boolean;
  height?: number;
  featured?: boolean;
  secondaryBalanceHeadline?: boolean;
  webTextScale?: number;
  overviewPreview?: boolean;
  overviewDisclosure?: { id: string; view: string; trigger: ReactNode; ranges: ReactNode };
  onOverviewAxisReady?: (axis: View) => void | (() => void);
  onExplorePreview?: () => void;
  takeTransition?: () => boolean;
  comparison?: ReactNode;
  pointControl?: { date: string; onSelect: (date: string) => void; label?: (point: FinancialChartPoint) => string; hint?: string };
  recordedOnly?: boolean;
  valuesHeadingLevel?: 2 | 3 | 4;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  // Keep a cursor on its date if a refresh adds or removes earlier rows.
  const scope = JSON.stringify([label, currency, chartType, granularity, overviewDisclosure?.view]);
  const [selection, setSelection] = useState<{ date: string; scope: string; pinned: boolean } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const separatePreview = featured && !pointControl;
  const balanceLine = chartType === 'line' && Boolean(series[0]?.coverage);
  const singleBalance = separatePreview && balanceLine && series.length === 1;
  const tooShortForLine = singleBalance || (chartType === 'line' && !balanceLine && series.length < 2);
  const canInspect = !overviewPreview && !tooShortForLine && series.length >= (balanceLine ? 2 : 1);
  const dateIndices = useMemo(() => new Map(series.map(({ date }, index) => [date, index])), [series]);
  const selectedDate = pointControl?.date ?? (canInspect && selection?.scope === scope ? selection.date : undefined);
  const selectedIndex = selectedDate === undefined ? null : dateIndices.get(selectedDate) ?? null;
  const activeIndex = (separatePreview && canInspect && preview !== null ? dateIndices.get(preview) : undefined) ?? selectedIndex;
  const firstTouch = useRef<{ x: number; y: number; scrubbing: boolean } | null>(null);
  const previewTap = useRef<{ id: number | string; x: number; y: number } | null>(null);
  function selectIndex(next: number | null, pinned: boolean) {
    if (pinned) firstTouch.current = null;
    const row = next === null ? null : series[next];
    if (pointControl) {
      if (row && row.date !== pointControl.date) pointControl.onSelect(row.date);
      return;
    }
    if (separatePreview) {
      setPreview(pinned ? null : row?.date ?? null);
      if (!pinned && row) return;
    }
    setSelection((previous) => row
      ? previous?.date === row.date && previous.scope === scope && previous.pinned === pinned
        ? previous : { date: row.date, scope, pinned }
      : null);
  }

  const valuesView = overviewDisclosure?.view;
  const [values, setValues] = useState<{ view?: string; date: string | undefined; offset: number | undefined } | null>(null);
  const plotControl = useRef<View>(null);
  const dateAxis = useRef<View>(null);
  const valueHeading = useRef<Text>(null);
  const reading = useRef<View>(null);
  const pendingReading = useRef<object | null>(null);
  useLayoutEffect(() => () => { pendingReading.current = null; }, [scope]);
  const pinned = selection?.scope === scope && selection.pinned && selectedIndex !== null;
  if (selection && selectedIndex === null) setSelection(null);
  if (preview !== null && (!canInspect || !dateIndices.has(preview))) setPreview(null);
  if (values !== null && (!canInspect || values.view !== valuesView)) setValues(null);
  const expanded = canInspect && values !== null && values.view === valuesView;
  const [comparisonHeight, setComparisonHeight] = useState(0);
  const compact = featured && width < 500;
  // Reports and Overview remain mounted together. Every SVG reference must
  // resolve to the definitions in this chart, even when another tab is hidden.
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');

  const onLayout = (event: LayoutChangeEvent) =>
    setWidth(event.nativeEvent.layout.width);

  const { recordedIndices, hasCarriedValues } = useMemo(() => ({
    recordedIndices: balanceLine ? series.flatMap((point, index) => point.coverage?.recordedAccounts ? [index] : []) : [],
    hasCarriedValues: series.some((point) => point.coverage && !point.coverage.recordedAccounts),
  }), [balanceLine, series]);

  const plot = useMemo(() => {
    if (series.length === 0 || width <= PADDING.left + PADDING.right) return null;

    const innerWidth = width - PADDING.left - PADDING.right;
    const innerHeight = height - PADDING.top - PADDING.bottom;
    const values = series.map((point) => point.valueCents);
    const actualMin = Math.min(...values);
    const actualMax = Math.max(...values);
    const crossesZero = actualMin < 0 && actualMax > 0;
    const anchorAtZero = includeZero || chartType === 'bar' || crossesZero;
    const context = forecast && !anchorAtZero ? forecastScale(actualMin, actualMax) : null;
    const domainMin = anchorAtZero ? Math.min(actualMin, 0) : context?.low ?? actualMin;
    const domainMax = anchorAtZero ? Math.max(actualMax, 0) : context?.high ?? actualMax;

    let paddedMin: number;
    let paddedMax: number;

    if (domainMin === domainMax) {
      const band = Math.max(Math.abs(domainMax) * 0.1, 100);
      paddedMin = domainMin === 0 && anchorAtZero ? -band : domainMin - band;
      paddedMax = domainMax + band;
    } else {
      const span = domainMax - domainMin;
      paddedMin =
        anchorAtZero && domainMin === 0 ? 0 : domainMin - span * 0.1;
      paddedMax =
        anchorAtZero && domainMax === 0 ? 0 : domainMax + span * 0.1;
    }

    const timestamps = balanceLine ? series.map(({ date }) => Date.parse(date + 'T00:00:00Z')) : [];
    const firstTime = timestamps[0] ?? 0;
    const timeSpan = (timestamps.at(-1) ?? firstTime) - firstTime;
    const scaleX = (index: number) =>
      series.length === 1
        ? PADDING.left + innerWidth / 2
        : PADDING.left + (timeSpan > 0 ? (timestamps[index]! - firstTime) / timeSpan : index / (series.length - 1)) * innerWidth;

    const scaleY = (value: number) =>
      PADDING.top +
      innerHeight -
      ((value - paddedMin) / (paddedMax - paddedMin)) * innerHeight;

    const points = series.map((point, index) => ({
      x: scaleX(index),
      y: scaleY(point.valueCents),
    }));

    let segment = 0;
    const balanceMarkers = balanceLine ? points.map((point, index) => {
      const row = series[index]!;
      if (row.breakBefore) segment += 1;
      return { ...point, date: row.date, scope: `${segment}/${row.coverage?.coveredAccounts}/${row.coverage?.eligibleAccounts}`,
        recorded: Boolean(row.coverage?.recordedAccounts) };
    }) : null;
    const dense = Boolean(balanceMarkers && timeSpan > 0 && innerWidth / (timeSpan / 86_400_000) < 6);
    const balancePaths = balanceMarkers ? balancePlotPaths(balanceMarkers, dense, recordedOnly) : null;

    const linePath =
      series.length > 1 && !balanceLine
        ? line<{ x: number; y: number }>()
            .x((point) => point.x)
            .y((point) => point.y)
            .curve(forecast ? curveStepAfter : curveMonotoneX)(points) ?? ''
        : '';

    const zeroY = scaleY(0);
    const areaBaseline =
      anchorAtZero && zeroY >= PADDING.top && zeroY <= PADDING.top + innerHeight
        ? zeroY
        : PADDING.top + innerHeight;

    const areaPath = balanceMarkers ? recordedBalanceArea(balanceMarkers, areaBaseline, dense) :
      series.length > 1
        ? area<{ x: number; y: number }>()
            .x((point) => point.x)
            .y0(areaBaseline)
            .y1((point) => point.y)
            .curve(forecast ? curveStepAfter : curveMonotoneX)(points) ?? ''
        : '';

    const slotWidth = innerWidth / Math.max(series.length, 1);
    const barWidth = Math.min(Math.max(slotWidth * 0.65, 2), 40);
    const bars = series.map((point, index) => {
      const y = scaleY(point.valueCents);
      const centerX = PADDING.left + slotWidth * index + slotWidth / 2;

      return {
        x: centerX - barWidth / 2,
        y: Math.min(y, zeroY),
        width: barWidth,
        height: Math.max(Math.abs(zeroY - y), 1),
      };
    });

    return {
      points,
      scaleY,
      bars,
      linePath,
      areaPath,
      balancePaths,
      zeroY,
      actualMin,
      actualMax,
      innerWidth,
      innerHeight,
      anchorAtZero,
      showSignedColors: includeZero && actualMin < 0,
    };
  }, [balanceLine, chartType, forecast, height, includeZero, recordedOnly, series, width]);

  useLayoutEffect(() => {
    // A preview or release after a resize or refresh belongs to the old plot.
    previewTap.current = null;
    if (separatePreview) setPreview(null);
    if (!firstTouch.current) return;
    firstTouch.current = null;
    if (!separatePreview && !pinned) setSelection(null);
  }, [pinned, plot, separatePreview]);

  const scrubTo = (locationX: number, pinned = false) => {
    if (!plot) return;
    selectIndex(balanceLine ? nearestPlotMarker(locationX, plot.points)
      : indexAtPosition(locationX - PADDING.left, plot.innerWidth, series.length, chartType), pinned);
  };

  // A new metric can mount with zero width. Wait until the real labels
  // and width-dependent headline are laid out before revealing the chart.
  const axisReady = Boolean(plot && canInspect);
  useLayoutEffect(() => {
    if (axisReady && dateAxis.current) return onOverviewAxisReady?.(dateAxis.current);
  }, [axisReady, onOverviewAxisReady]);
  const active = activeIndex === null ? null : series[activeIndex];
  const displayedValue = active?.valueCents ?? headlineCents;
  const selectedPoint = activeIndex === null ? null : plot?.points[activeIndex];
  const bar = activeIndex === null ? null : plot?.bars[activeIndex];
  const activePoint = bar && chartType === 'bar' ? { x: bar.x + bar.width / 2, y: bar.y } : selectedPoint;
  const spanDays = (Date.parse((series.at(-1)?.date ?? '') + 'T00:00:00Z') -
    Date.parse((series[0]?.date ?? '') + 'T00:00:00Z')) / 86_400_000;
  const sparseDates = balanceLine && spanDays > series.length - 1;
  const labelScale = Math.max(1, fontScale, webTextScale);
  const axisWidth = featured ? width / labelScale : width;
  const tickCount = Math.min(series.length, sparseDates ? 2 : axisWidth >= 560 ? 5 : axisWidth >= 320 ? 3 : 2);
  const tickIndices = tickCount < 2 ? [] : [...new Set(Array.from({ length: tickCount }, (_, i) => {
    if (balanceLine && plot) return nearestPlotMarker(PADDING.left + i * plot.innerWidth / (tickCount - 1), plot.points) ?? 0;
    return Math.round(i * (series.length - 1) / (tickCount - 1));
  }))];
  const formatDate = granularity === 'daily' && !(spanDays >= 360) ? formatShortDate : formatMonthLabel;
  const fullDate = granularity === 'daily' ? formatFullDate : formatMonthLabel;
  const pointDate = (point: FinancialChartPoint) => point.coverage ? formatFullDate(point.date) : fullDate(point.date);
  const describePoint = (point: FinancialChartPoint) => {
    const context = balancePointStatus(point);
    const dateLabel = pointControl?.label?.(point) ?? pointDate(point);
    return `${dateLabel}${context ? ` · ${context}` : ''}`;
  };
  const cursorIndex = activeIndex ?? series.length - 1;
  const cursor = series[cursorIndex];
  const value = cursor ? `${describePoint(cursor)}, ${formatMoney(cursor.valueCents, { currency })}` : '';
  const keyboardIndex = separatePreview ? selectedIndex : activeIndex;
  const announcedIndex = separatePreview ? selectedIndex ?? series.length - 1 : cursorIndex;
  const announcedPoint = series[announcedIndex];
  const announcedValue = separatePreview && announcedPoint
    ? `${describePoint(announcedPoint)}, ${formatMoney(announcedPoint.valueCents, { currency })}` : value;
  const hasCarry = Boolean(plot?.balancePaths?.carried || hasCarriedValues);
  function clearPreview() {
    if (separatePreview) setPreview(null);
    else if (!pinned) setSelection(null);
  }
  function cancelTouch() {
    firstTouch.current = null;
    clearPreview();
  }
  function clearPoint() {
    firstTouch.current = null;
    selectIndex(null, false);
    if (!plotControl.current) return;
    if (Platform.OS === 'web') (plotControl.current as unknown as HTMLElement).focus({ preventScroll: true });
    else AccessibilityInfo.sendAccessibilityEvent(plotControl.current, 'focus');
  }
  function touchStart(x: number, y: number, position: number) {
    firstTouch.current = { x, y, scrubbing: false };
    if (separatePreview) clearPreview();
    else if (!pointControl && !pinned) scrubTo(position);
  }
  function touchMove(x: number, y: number, position: number) {
    const start = firstTouch.current;
    if (!start) return;
    if (separatePreview) {
      const direction = start.scrubbing ? 'scrub' : chartTouchDirection(x - start.x, y - start.y);
      if (direction === 'scroll') cancelTouch();
      if (direction === 'scrub') {
        start.scrubbing = true;
        scrubTo(position);
      }
      return;
    }
    const dy = Math.abs(y - start.y);
    if (dy > 8 && dy > Math.abs(x - start.x)) cancelTouch();
    else if (!pointControl && !pinned) scrubTo(position);
  }
  function touchEnd(x: number, y: number, position: number) {
    const start = firstTouch.current;
    if (!start) return;
    firstTouch.current = null;
    if (separatePreview && !start.scrubbing && chartTouchDirection(x - start.x, y - start.y) === 'scroll') return;
    scrubTo(position, true);
  }
  function cancelPreviewTap() {
    previewTap.current = null;
  }
  function checkPreviewTap(id: number | string, x: number, y: number) {
    const start = previewTap.current;
    if (!start || start.id !== id) return false;
    if (chartTouchDirection(x - start.x, y - start.y) === 'pending') return true;
    cancelPreviewTap();
    return false;
  }
  function endPreviewTap(id: number | string, x: number, y: number) {
    const activate = checkPreviewTap(id, x, y);
    cancelPreviewTap();
    if (activate) onExplorePreview?.();
  }
  const showExtremes = !compact || expanded;
  const showStats = hasCarry || showExtremes || series.length === 1;
  // A hidden Clear action keeps its place when someone starts scrubbing.
  // At large type sizes or in narrow columns reserve the whole action row.
  const shortClear = featured && !showExtremes && axisWidth < 340;
  const inlineLegend = !featured || axisWidth >= 560 || (axisWidth >= 284 && !showExtremes && series.length > 1);
  const activeStatus = featured && active ? balancePointStatus(active, 'Carried forward', false) : null;
  const partialUpdate = active?.coverage && active.coverage.recordedAccounts > 0 &&
    active.coverage.recordedAccounts < active.coverage.coveredAccounts;
  const balanceEvidence = featured && !includeZero && Boolean(series[0]?.coverage);
  const compactEvidence = balanceEvidence && axisWidth < 400;
  const headlineTitle = featured
    ? active ? pointDate(active) : includeZero ? 'Period total' : secondaryBalanceHeadline ? 'Chart closing balance' : 'Closing balance'
    : active ? describePoint(active) : headlineLabel;
  const shortHeadlineTitle = compactEvidence && active?.coverage ? formatCompactDate(active.date) : headlineTitle;
  const headlineCoverage = featured && !includeZero ? (active ?? series.at(-1))?.coverage : undefined;
  const coverageLabel = headlineCoverage && headlineCoverage.coveredAccounts < headlineCoverage.eligibleAccounts
    ? `${headlineCoverage.coveredAccounts} of ${headlineCoverage.eligibleAccounts} accounts` : null;
  const carried = active?.coverage?.recordedAccounts === 0;
  const carriedFrom = carried ? active.coverage?.lastRecordedDate : null;
  // Reserve space for the entire range, including partially covered dates.
  // Keep the variable-length evidence below the plot so it cannot move the
  // touch target as the cursor passes from one balance to the next.
  const partialCoverage = useMemo(() => series.some(({ coverage }) =>
    coverage && coverage.coveredAccounts < coverage.eligibleAccounts), [series]);
  const headlineWidth = axisWidth - 32;
  const titleLines = !balanceEvidence || !canInspect ? 1
    : compactEvidence ? (headlineWidth < 116 ? 3 : headlineWidth < 150 || (partialCoverage && headlineWidth < 250) ? 2 : 1) : 1;
  const titleSpace = titleLines === 3 ? 'web:min-h-[3.75rem]' : titleLines === 2 ? 'web:min-h-10' : '';
  const visibleTitle = [shortHeadlineTitle, coverageLabel].filter(Boolean).join(' · ');
  const spokenTitle = [headlineTitle, coverageLabel].filter(Boolean).join(' · ');
  // Leave room for either the comparison or the selected point’s status.
  // Use the measured comparison when wrapping requires more room.
  const comparisonMinimum = compactEvidence ? headlineWidth < 120 ? 40 : 24 : 44;
  const evidenceTarget = featured ? 'min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px]' : 'min-h-11 min-w-11';
  const pointEvidence = featured && (carriedFrom || partialUpdate) ? (
    <Text accessibilityLabel={compactEvidence && carriedFrom ? `Last recorded ${formatFullDate(carriedFrom)}` : undefined}
      className="mt-1 px-4 text-xs leading-5 text-ink-600 dark:text-ink-300">
      {carriedFrom ? `Last recorded ${compactEvidence ? formatCompactDate(carriedFrom) : formatFullDate(carriedFrom)}` : activeStatus}
    </Text>
  ) : null;
  const story = formatMoney(displayedValue, { currency });
  const headlineExamples = useMemo(() => {
    if (!featured) return [];
    const amounts = plot ? [headlineCents, plot.actualMin, plot.actualMax] : [headlineCents];
    return [...new Set(amounts.map((cents) => formatMoney(cents, { currency })))];
  }, [currency, featured, headlineCents, plot]);
  const headlineCharacters = featured ? Math.max(...headlineExamples.map((amount) => amount.length)) : story.length;
  const featuredWeb = featured && Platform.OS === 'web';
  // Web padding uses rem, but the amount is rendered in CSS pixels. Scaling
  // its measured character width again would halve it at 200% text zoom.
  const { size, wrap } = chartHeadlineSize(width, headlineCharacters, featured,
    featuredWeb ? 1 : fontScale, featuredWeb ? 32 * webTextScale + 4 : 36);
  const fittedSize = featuredWeb ? Math.max(size, 16 * webTextScale) : size;
  const headlineSize = secondaryBalanceHeadline ? Math.min(fittedSize, 20 * (featuredWeb ? webTextScale : 1)) : fittedSize;
  const amountClass = 'min-w-0 max-w-full font-semibold tabular-nums web:[overflow-wrap:anywhere]';
  const amountStyle = {
    color: displayedValue < 0 && !featured ? colors.negative : colors.text,
    fontSize: headlineSize,
    letterSpacing: -headlineSize * 0.044,
    lineHeight: Math.ceil(headlineSize * 1.22),
  };
  const amountLabel = featured && !active ? [headlineLabel, coverageLabel, story].filter(Boolean).join(', ') : story;
  const amount = featuredWeb ? (
    <View className="web:grid web:grid-cols-1">
      {/* Layer the current amount over invisible samples in the same grid cell.
          A wrapped extreme reserves its room without moving the plot on scrub. */}
      {headlineExamples.map((example) => (
        <Text key={example} aria-hidden accessible={false} selectable={false}
          className={`${amountClass} web:invisible web:col-start-1 web:row-start-1`} style={amountStyle}>
          {example}
        </Text>
      ))}
      <Text accessibilityLabel={amountLabel} className={`${amountClass} web:col-start-1 web:row-start-1`} style={amountStyle}>
        {story}
      </Text>
    </View>
  ) : (
    <Text numberOfLines={Platform.OS === 'web' && !wrap ? 1 : undefined}
      accessibilityLabel={amountLabel} className={amountClass} style={amountStyle}>
      {story}
    </Text>
  );
  // Include the inspected carried value when the list opens. Keep it in the
  // same position until closing so row selection and paging retain focus.
  const listed = expanded ? series.flatMap((point, index) =>
    !balanceLine || index === 0 || index === series.length - 1 || point.coverage?.recordedAccounts || point.date === values.date
      ? [{ point, index }] : []) : [];
  const inspected = listed.findIndex(({ point }) => point.date === values?.date);
  const page = chartValueWindow(listed.length, values?.offset ?? chartValueOffset(listed.length, inspected));
  function showValues(offset?: number) {
    setValues({ view: valuesView, date: offset === undefined ? announcedPoint?.date : values?.date, offset });
    requestAnimationFrame(() => {
      if (!valueHeading.current) return;
      if (Platform.OS === 'web') valueHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(valueHeading.current, 'focus');
    });
  }
  function selectListedValue(index: number) {
    selectIndex(index, true);
    const current = featuredWeb ? reading.current : null;
    if (!current) return;
    const target = current as unknown as HTMLElement;
    const doc = target.ownerDocument;
    const from = doc.activeElement as HTMLElement | null;
    const request = {};
    pendingReading.current = request;
    requestAnimationFrame(() => {
      if (pendingReading.current !== request || reading.current !== current) return;
      pendingReading.current = null;
      // Once the reading has updated, reveal it inside the chart's scroll
      // area. If the reader already moved focus, leave their new target alone.
      focusReturnedControl({ opener: target, fallback: () => null, replaceFocus: from, scrollBlock: 'start' }, doc);
    });
  }
  const webControls = Platform.OS === 'web' ? {
    'aria-valuemin': 1,
    'aria-valuemax': series.length,
    'aria-valuenow': announcedIndex + 1,
    'aria-valuetext': announcedValue,
    onKeyDown: (event: { key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean; preventDefault(): void }) => {
      if (event.ctrlKey || event.altKey || event.metaKey ||
          !['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      selectIndex(moveCursor(event.key, keyboardIndex, series.length), true);
    },
    onBlur: clearPreview,
  } : {};
  const last = plot?.points[series.length - 1];

  const dimmedBarIndex = !featured && chartType === 'bar' ? activeIndex : null;
  const marks = useMemo(() => plot ? (
    <Svg aria-hidden accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ pointerEvents: 'none' }} width={width} height={height}>
      <Defs>
        <LinearGradient
          id={id + "financialChartFill"}
          x1="0"
          y1="0%"
          x2="0"
          y2="100%"
        >
          <Stop offset="0" stopColor={colors.accent} stopOpacity={featured ? 0.22 : 0.3} />
          <Stop offset="1" stopColor={colors.accent} stopOpacity="0" />
        </LinearGradient>
        <LinearGradient
          id={id + "financialChartPositiveFill"}
          x1="0"
          y1={PADDING.top}
          x2="0"
          y2={plot.zeroY}
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0" stopColor={colors.accent} stopOpacity="0.30" />
          <Stop offset="1" stopColor={colors.accent} stopOpacity="0" />
        </LinearGradient>
        <LinearGradient
          id={id + "financialChartNegativeFill"}
          x1="0"
          y1={plot.zeroY}
          x2="0"
          y2={PADDING.top + plot.innerHeight}
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0" stopColor={colors.negative} stopOpacity="0" />
          <Stop offset="1" stopColor={colors.negative} stopOpacity="0.3" />
        </LinearGradient>
        <ClipPath id={id + "financialChartPositiveClip"}>
          <Rect
            x={0}
            y={PADDING.top}
            width={width}
            height={Math.max(plot.zeroY - PADDING.top, 0)}
          />
        </ClipPath>
        <ClipPath id={id + "financialChartNegativeClip"}>
          <Rect
            x={0}
            y={plot.zeroY}
            width={width}
            height={Math.max(
              PADDING.top + plot.innerHeight - plot.zeroY,
              0,
            )}
          />
        </ClipPath>
      </Defs>

      {(featured || forecast) && plot.actualMin !== plot.actualMax ? [plot.actualMin, plot.actualMax].map((v) => (
        <Line key={v} x1={PADDING.left} y1={plot.scaleY(v)} x2={width - PADDING.right} y2={plot.scaleY(v)}
          stroke={colors.grid} strokeWidth={1} strokeDasharray="3,5" />
      )) : null}

      {plot.anchorAtZero &&
      plot.zeroY >= PADDING.top &&
      plot.zeroY <= PADDING.top + plot.innerHeight ? (
        <Line
          x1={PADDING.left}
          y1={plot.zeroY}
          x2={width - PADDING.right}
          y2={plot.zeroY}
          stroke={colors.grid}
          strokeWidth={1.25}
          opacity={0.9}
        />
      ) : null}

      {chartType === 'line' ? (
        <>
          {plot.areaPath ? (
            plot.showSignedColors ? (
              <>
                <Path
                  d={plot.areaPath}
                  fill={`url(#${id}financialChartPositiveFill)`}
                  clipPath={`url(#${id}financialChartPositiveClip)`}
                />
                <Path
                  d={plot.areaPath}
                  fill={`url(#${id}financialChartNegativeFill)`}
                  clipPath={`url(#${id}financialChartNegativeClip)`}
                />
              </>
            ) : (
              <Path
                d={plot.areaPath}
                fill={`url(#${id}financialChartFill)`}
              />
            )
          ) : null}
          {plot.balancePaths?.carried ? (
            <Path d={plot.balancePaths.carried} stroke={colors.textMuted} strokeWidth={2}
              strokeDasharray="4 5" strokeLinecap="round" fill="none" />
          ) : null}
          {plot.balancePaths?.recorded ? (
            <Path d={plot.balancePaths.recorded} stroke={colors.accent} strokeWidth={featured ? 2.75 : 2.5}
              strokeLinecap="round" strokeLinejoin="round" fill="none" />
          ) : null}
          {recordedOnly || recordedIndices.length <= 8 ? recordedIndices.map((index) => {
            const point = plot.points[index]!;
            return <Circle key={series[index]?.date} cx={point.x} cy={point.y} r={recordedIndices.length > 8 ? 2.5 : 3.5}
              fill={colors.accent} strokeWidth={1.5} stroke={colors.surface} />;
          }) : null}
          {plot.linePath ? (
            plot.showSignedColors ? (
              <>
                <Path
                  d={plot.linePath}
                  stroke={colors.accent}
                  strokeWidth={2.75}
                  strokeLinecap="round"
                  fill="none"
                  clipPath={`url(#${id}financialChartPositiveClip)`}
                />
                <Path
                  d={plot.linePath}
                  stroke={colors.negative}
                  strokeWidth={2.75}
                  strokeLinecap="round"
                  fill="none"
                  clipPath={`url(#${id}financialChartNegativeClip)`}
                />
              </>
            ) : (
              <Path
                d={plot.linePath}
                stroke={colors.accent}
                strokeWidth={2.5}
                strokeLinecap="round"
                fill="none"
              />
            )
          ) : null}
        </>

      ) : (
        plot.bars.map((bar, index) => (
          <Rect
            key={series[index]?.date ?? index}
            x={bar.x}
            y={bar.y}
            width={bar.width}
            height={bar.height}
            rx={Math.min(bar.width / 3, 4)}
            fill={includeZero && (series[index]?.valueCents ?? 0) < 0 ? colors.negative : colors.accent}
            stroke={series[index]?.coverage && series[index].coverage.coveredAccounts < series[index].coverage.eligibleAccounts
              ? colors.textMuted : undefined}
            strokeDasharray="3 3"
            opacity={
              dimmedBarIndex === index ? 0.9 : dimmedBarIndex !== null ||
                (series[index]?.coverage && !series[index]?.coverage?.recordedAccounts) ? 0.35 : 0.9
            }
          />
        ))
      )}
    </Svg>
  ) : null, [chartType, colors, dimmedBarIndex, featured, forecast, height, id, includeZero, plot, recordedIndices, recordedOnly, series, width]);

  const status = activeStatus ? (
    <View className="min-w-0 max-w-full flex-row items-center gap-2">
      {balanceEvidence ? <View aria-hidden accessible={false} className={carried
        ? 'w-[10px] shrink-0 border-t-2 border-dashed border-ink-500 dark:border-ink-400'
        : 'h-[6px] w-[6px] shrink-0 rounded-full bg-mint-600 dark:bg-mint-400'} /> : null}
      <Text className="min-w-0 shrink text-sm leading-5 font-medium text-ink-700 dark:text-ink-200">
        {partialUpdate ? 'Partly updated' : activeStatus}
      </Text>
    </View>
  ) : null;
  const headline = (
    <View ref={featuredWeb ? reading : undefined} tabIndex={featuredWeb ? -1 : undefined}
      role={featuredWeb ? 'group' : undefined} accessibilityLabel={featuredWeb && active ? announcedValue : undefined}
      className={`${compact ? 'px-4' : 'px-4 pb-1'} web:scroll-mt-2 web:focus-visible:outline-offset-[-2px]`}>
      {headlineLabel && !overviewPreview && !overviewDisclosure ? (
        <Text accessibilityLabel={visibleTitle !== spokenTitle ? spokenTitle : undefined}
          className={`text-sm leading-5 text-ink-500 dark:text-ink-400 ${featured ? 'font-medium' : ''} ${titleSpace}`}
          style={Platform.OS !== 'web' && titleLines > 1 ? { minHeight: 20 * titleLines * Math.max(1, fontScale) } : undefined}>
          {visibleTitle}
        </Text>
      ) : null}
      {amount}
      {overviewDisclosure ? active ? (
        <View className="flex-row flex-wrap items-center gap-x-2" style={{ minHeight: comparisonHeight }}>
          <Text accessibilityLabel={visibleTitle !== spokenTitle ? spokenTitle : undefined}
            className="max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300">{visibleTitle}</Text>
          {status}
        </View>
      ) : (
        <View onLayout={(event) => setComparisonHeight(event.nativeEvent.layout.height)}>{comparison}</View>
      ) : overviewPreview ? comparison : featured ? (
        <View className="mt-1 justify-center" style={{ minHeight: Math.max(comparisonHeight, comparisonMinimum * labelScale) }}>
          {!active ? (
            <View onLayout={(event) => setComparisonHeight(Math.max(24, event.nativeEvent.layout.height))}>{comparison}</View>
          ) : status}
        </View>
      ) : null}
    </View>
  );
  const carryLegend = hasCarry ? (
    <View className="flex-row items-center gap-1.5">
      <View className={chartType === 'line' ? 'w-4 border-t-2 border-dashed' : 'h-2 w-2 rounded-sm bg-mint-500/40'}
        style={chartType === 'line' ? { borderColor: colors.textMuted } : undefined} />
      <Text className="shrink text-xs text-ink-500 dark:text-ink-400">Carried forward</Text>
    </View>
  ) : null;
  const previewPlot = overviewPreview ? (
      <>
        <View aria-hidden accessible={false} importantForAccessibility="no-hide-descendants"
          className={onExplorePreview ? 'web:cursor-pointer' : undefined}
          style={{ height, pointerEvents: onExplorePreview ? 'auto' : 'none', ...(Platform.OS === 'web' ? { touchAction: 'pan-y pinch-zoom' as const } : {}) }}
          onPointerDown={({ nativeEvent }) => {
            if (Platform.OS !== 'web') return;
            const { pointerId, isPrimary, button, clientX, clientY } = nativeEvent;
            previewTap.current = isPrimary && button === 0 ? { id: pointerId, x: clientX, y: clientY } : null;
          }}
          onPointerMove={({ nativeEvent }) => {
            if (Platform.OS === 'web') checkPreviewTap(nativeEvent.pointerId, nativeEvent.clientX, nativeEvent.clientY);
          }}
          onPointerLeave={() => { if (Platform.OS === 'web') cancelPreviewTap(); }}
          onPointerCancel={() => { if (Platform.OS === 'web') cancelPreviewTap(); }}
          onPointerUp={({ nativeEvent }) => {
            if (Platform.OS === 'web' && nativeEvent.isPrimary && nativeEvent.button === 0) {
              endPreviewTap(nativeEvent.pointerId, nativeEvent.clientX, nativeEvent.clientY);
            }
          }}
          onTouchStart={({ nativeEvent }) => {
            if (nativeEvent.touches.length !== 1) cancelPreviewTap();
            else if (Platform.OS !== 'web') {
              previewTap.current = { id: nativeEvent.identifier, x: nativeEvent.pageX, y: nativeEvent.pageY };
            }
          }}
          onTouchMove={({ nativeEvent }) => {
            if (nativeEvent.touches.length !== 1) cancelPreviewTap();
            else if (Platform.OS !== 'web') checkPreviewTap(nativeEvent.identifier, nativeEvent.pageX, nativeEvent.pageY);
          }}
          onTouchEnd={({ nativeEvent }) => {
            if (nativeEvent.touches.length) cancelPreviewTap();
            else if (Platform.OS !== 'web') endPreviewTap(nativeEvent.identifier, nativeEvent.pageX, nativeEvent.pageY);
          }}
          onTouchCancel={cancelPreviewTap}>
          {marks}
        </View>
        {carryLegend ? <View className="px-4 pb-2">{carryLegend}</View> : null}
      </>
  ) : null;
  const fullPlot = !overviewPreview ? (
    <>
      {tooShortForLine && cursor ? (
        <View className="mx-4 mb-3 mt-2 justify-center gap-1 rounded-2xl bg-mint-50 p-4 dark:bg-mint-950"
          style={featured && !singleBalance ? { minHeight: height } : undefined}>
          <View className="flex-row items-center gap-3">
            {!singleBalance || axisWidth >= 300 ? (
              <View className="h-10 w-10 items-center justify-center rounded-full bg-mint-100 dark:bg-mint-900">
                <Ionicons name={singleBalance ? 'calendar-outline' : 'analytics-outline'} color={colors.accent} size={21}
                  aria-hidden accessible={false} />
              </View>
            ) : null}
            <View className="min-w-0 flex-1">
              <Text className="text-sm font-semibold text-ink-900 dark:text-mint-50">
                {singleBalance ? cursor.coverage?.recordedAccounts ? 'One balance date' : 'Balance carried forward'
                  : includeZero ? 'One period recorded' : 'One balance recorded'}
              </Text>
              <Text className="mt-1 text-sm leading-5 text-ink-600 dark:text-mint-100">
                {includeZero ? 'Choose a longer range to compare periods.' : 'Your trend will appear when this range includes balances recorded on two different days.'}
              </Text>
            </View>
          </View>
        </View>
      ) : (
      <View
        ref={plotControl}
        style={{ height, ...(Platform.OS === 'web' ? { touchAction: 'pan-y pinch-zoom' as const } : {}) }}
        className={`rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 ${pointControl ? 'web:cursor-pointer' : featured && canInspect ? 'web:cursor-crosshair' : ''}`}
        accessible={canInspect}
        accessibilityRole={canInspect ? 'adjustable' : undefined}
        accessibilityLabel={`${label} ${chartType} chart`}
        accessibilityHint={pointControl?.hint ?? (separatePreview ? Platform.OS === 'web'
          ? 'Use arrow keys to inspect values. Press Escape to return to the period summary.'
          : 'Adjust to explore each date and value.' : pointControl
            ? 'Adjust to select a period and its supporting entries.' : 'Adjust to explore each date and value.')}
        accessibilityValue={{ min: 1, max: series.length, now: announcedIndex + 1, text: announcedValue }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => {
          selectIndex(moveCursor(nativeEvent.actionName === 'increment' ? 'ArrowRight' : 'ArrowLeft', keyboardIndex, series.length), true);
        }}
        tabIndex={canInspect ? 0 : -1}
        {...(canInspect ? webControls : {})}
        onPointerDown={({ nativeEvent, currentTarget }) => {
          if (Platform.OS !== 'web' || nativeEvent.pointerType === 'mouse') return;
          if (separatePreview && nativeEvent.isPrimary === false) { cancelTouch(); return; }
          const element = currentTarget as unknown as HTMLElement;
          touchStart(nativeEvent.clientX, nativeEvent.clientY, nativeEvent.clientX - element.getBoundingClientRect().left);
        }}
        onPointerMove={({ nativeEvent, currentTarget }) => {
          if (Platform.OS !== 'web') return;
          if (separatePreview && nativeEvent.isPrimary === false) return;
          const element = currentTarget as unknown as HTMLElement;
          const position = nativeEvent.clientX - element.getBoundingClientRect().left;
          if (nativeEvent.pointerType !== 'mouse') touchMove(nativeEvent.clientX, nativeEvent.clientY, position);
          else if (!pointControl && !pinned) scrubTo(position);
        }}
        onPointerLeave={(event) => { if (event.nativeEvent.pointerType === 'mouse') clearPreview(); }}
        onPointerUp={({ nativeEvent, currentTarget }) => {
          if (Platform.OS !== 'web') return;
          if (separatePreview && nativeEvent.isPrimary === false) return;
          const position = nativeEvent.clientX - (currentTarget as unknown as HTMLElement).getBoundingClientRect().left;
          if (nativeEvent.pointerType === 'mouse') {
            if (nativeEvent.button === 0) scrubTo(position, true);
          } else touchEnd(nativeEvent.clientX, nativeEvent.clientY, position);
        }}
        onPointerCancel={() => { if (Platform.OS === 'web') cancelTouch(); }}
        onTouchStart={({ nativeEvent }) => {
          if (Platform.OS === 'web') return;
          if (separatePreview && nativeEvent.touches.length > 1) cancelTouch();
          else touchStart(nativeEvent.pageX, nativeEvent.pageY, nativeEvent.locationX);
        }}
        onTouchMove={({ nativeEvent }) => {
          if (Platform.OS !== 'web') touchMove(nativeEvent.pageX, nativeEvent.pageY, nativeEvent.locationX);
        }}
        onTouchEnd={({ nativeEvent }) => {
          if (Platform.OS !== 'web') touchEnd(nativeEvent.pageX, nativeEvent.pageY, nativeEvent.locationX);
        }}
        onTouchCancel={() => { if (Platform.OS !== 'web') cancelTouch(); }}
      >
        {featured && marks ? <OverviewPlotMarks takeTransition={takeTransition}>{marks}</OverviewPlotMarks> : marks}
        {plot && width > 0 ? (
          <Svg aria-hidden accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            width={width} height={height} pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, pointerEvents: 'none' }}>
            {!activePoint && chartType === 'line' && last ? (
              <>
                <Circle cx={last.x} cy={last.y} r={9} fill={colors.accent} opacity={0.14} />
                <Circle cx={last.x} cy={last.y} r={4.5}
                  fill={cursor?.coverage?.recordedAccounts === 0 ? colors.surface
                    : plot.showSignedColors && (cursor?.valueCents ?? 0) < 0 ? colors.negative : colors.accent}
                  strokeWidth={2} stroke={cursor?.coverage?.recordedAccounts === 0 ? colors.textMuted : colors.surface} />
              </>
            ) : null}
            {activePoint ? (
              <>
                <Line
                  x1={activePoint.x}
                  y1={PADDING.top}
                  x2={activePoint.x}
                  y2={PADDING.top + plot.innerHeight}
                  stroke={featured ? colors.accent : colors.border}
                  strokeWidth={1}
                  strokeDasharray={featured ? "3 4" : undefined}
                />
                {chartType === 'line' ? (
                  <Circle
                    cx={activePoint.x}
                    cy={activePoint.y}
                    r={5}
                    fill={colors.surface}
                    stroke={
                      active?.coverage?.recordedAccounts === 0 ? colors.textMuted : plot.showSignedColors &&
                      (active?.valueCents ?? 0) < 0
                        ? colors.negative
                        : colors.accent
                    }
                    strokeWidth={2.5}
                  />
                ) : featured && bar ? (
                  <Rect x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx={Math.min(bar.width / 3, 4)}
                    fill="none" stroke={colors.text} strokeWidth={1.5} />
                ) : null}
              </>
            ) : null}
          </Svg>
        ) : null}
      </View>
      )}

      {/* With one point the min and max axis labels are the same number
          printed twice, and the date row is a single label pinned left. Both
          only make sense once there's a range to describe. */}
      {plot && !tooShortForLine && (!balanceLine || series.length > 1) ? (
        <>
          <View ref={dateAxis} collapsable={false} className="flex-row justify-between px-4">
            {tickIndices.map((index) => {
              const point = series[index];
              return point ? (
                <Text
                  key={`${point.date}-${index}`}
                  className="text-xs text-ink-500 dark:text-ink-400"
                >
                  {formatDate(point.date)}
                </Text>
              ) : null;
            })}
          </View>
          {!compactEvidence ? pointEvidence : null}
          <View className={`${inlineLegend ? 'mt-1 flex-row flex-wrap items-center gap-x-2' : compactEvidence ? 'mt-1' : 'mt-2'} px-4 ${showStats ? 'justify-between' : 'justify-end'}`}>
            {showStats ? <View className="min-w-0 max-w-full flex-row flex-wrap items-center gap-x-3 gap-y-1">
              {carryLegend}
              {series.length === 1 && cursor ? (
                <Text className="text-xs text-ink-500 dark:text-ink-400">{describePoint(cursor)}</Text>
              ) : !showExtremes ? null : plot.actualMin !== plot.actualMax ? (
                <>
                  <Text className="text-xs tabular-nums text-ink-600 dark:text-ink-300">Low {formatMoney(plot.actualMin, { currency })}</Text>
                  <Text className="text-xs tabular-nums text-ink-600 dark:text-ink-300">High {formatMoney(plot.actualMax, { currency })}</Text>
                </>
              ) : !hasCarry ? <Text className="text-xs text-ink-500 dark:text-ink-400">No change</Text> : null}
            </View> : null}
            <View className={`max-w-full flex-row flex-wrap items-center gap-x-2 ${compactEvidence && !inlineLegend ? 'justify-between' : 'justify-end'}`}>
              {featured || (pinned && active) ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Clear point" onPress={clearPoint} disabled={!pinned} aria-hidden={!pinned}
                  importantForAccessibility={pinned ? 'auto' : 'no-hide-descendants'} tabIndex={pinned ? 0 : -1}
                  className={`${evidenceTarget} max-w-full items-center justify-center rounded-lg px-1 focus-visible:ring-2 focus-visible:ring-mint-500 ${pinned ? '' : 'opacity-0'}`}>
                  <Text className="text-xs font-semibold text-mint-700 dark:text-mint-300">{shortClear ? 'Clear' : 'Clear point'}</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Hide values' : 'View values'} accessibilityState={{ expanded }}
                accessibilityHint={`${expanded ? 'Close' : 'Open'} the list of ${label.toLowerCase()} values by date.`}
                aria-expanded={expanded} onPress={() => expanded ? setValues(null) : showValues()}
                className={`${evidenceTarget} max-w-full flex-row items-center gap-1.5 rounded-lg px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500`}>
                {!compactEvidence || axisWidth >= 155 ? <Ionicons name="list-outline" size={15} color={colors.accent} aria-hidden accessible={false} /> : null}
                <Text className="min-w-0 shrink text-xs font-semibold text-mint-700 dark:text-mint-300">
                  {expanded ? 'Hide values' : 'View values'}
                </Text>
              </Pressable>
            </View>
          </View>
          {compactEvidence ? pointEvidence : null}
          {expanded ? (
            <View className="mx-4 pb-2">
              <Text ref={valueHeading} accessibilityRole="header" aria-level={valuesHeadingLevel} tabIndex={-1} aria-live="polite" accessibilityLiveRegion="polite"
                className="py-2 text-sm font-semibold text-ink-700 dark:text-ink-200">
                {label} · {page.first + 1}–{page.first + page.end - page.start} of {listed.length} values
              </Text>
              {listed.slice(page.start, page.end).reverse().map(({ point, index }) => {
                const selected = index === announcedIndex;
                const description = describePoint(point);
                const amount = formatMoney(point.valueCents, { currency });
                return (
                  <Pressable key={point.date} accessibilityRole="button" accessibilityLabel={`${description}, ${amount}`}
                    accessibilityState={{ selected }} aria-pressed={selected} onPress={() => selectListedValue(index)}
                    className={`min-h-11 flex-row flex-wrap items-center justify-between gap-2 rounded-lg border-t border-ink-100 px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 dark:border-ink-800 ${
                      selected ? 'bg-mint-50 dark:bg-mint-950' : 'hover:bg-ink-50 dark:hover:bg-ink-900'}`}>
                    <View className="min-w-0 max-w-full flex-row items-center gap-1.5">
                      {selected ? <Ionicons name="checkmark" size={15} color={colors.accent} aria-hidden accessible={false} /> : null}
                      <Text className="min-w-0 shrink text-sm text-ink-600 dark:text-ink-300">{description}</Text>
                    </View>
                    <Text className="max-w-full text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{amount}</Text>
                  </Pressable>
                );
              })}
              {page.previous !== null || page.next !== null ? (
                <View className="flex-row flex-wrap justify-between gap-2">
                  {([['Newer', page.previous], ['Earlier', page.next]] as const).map(([title, target]) =>
                    target !== null ? (
                      <Pressable key={title} accessibilityRole="button" accessibilityLabel={`Show ${title.toLowerCase()} values`}
                        onPress={() => showValues(target)} className="min-h-11 flex-row items-center gap-1 rounded-lg px-1 focus-visible:ring-2 focus-visible:ring-mint-500">
                        <Ionicons name={title === 'Earlier' ? 'arrow-down' : 'arrow-up'} size={14} color={colors.accent} aria-hidden accessible={false} />
                        <Text className="text-sm font-medium text-mint-700 dark:text-mint-300">{title}</Text>
                      </Pressable>
                    ) : null)}
                </View>
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
    </>
  ) : null;
  return (
    <View onLayout={onLayout}>
      {headline}
      {overviewDisclosure?.trigger}
      {previewPlot}
      {overviewDisclosure ? (
        <View nativeID={overviewDisclosure.id} className={overviewPreview ? undefined : 'pt-2'}>
          {overviewPreview ? null : <>{overviewDisclosure.ranges}{fullPlot}</>}
        </View>
      ) : fullPlot}
    </View>
  );
}
