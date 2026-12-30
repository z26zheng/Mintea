import { useEffect, useId, useRef, useState } from 'react';
import { Animated, Easing, Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import Svg, { G as Group, Path, Rect } from 'react-native-svg';
import { formatMoney, type ReportCashFlow as CashFlow, type ReportFlowLane } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { SpendingTransactions } from '../SpendingTransactions';
import { Card, DecorativeIcon, Money } from '../ui';

type KeyedLane = { lane: ReportFlowLane; number: number; color: string };
type DrawnLane = KeyedLane & { y: number; middleY: number; height: number; markerY: number };

const MARKER_SIZE = 20;
const MARKER_STEP = 24;
const SELECTION_MS = 160;
const webColorMotion = 'web:motion-safe:transition-colors web:motion-safe:duration-150';
const muted = 'text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

const PALETTE = {
  light: {
    inflows: ['#326840', '#18746C', '#396F5E', '#3B6580'],
    outflows: ['#30756D', '#4B609A', '#705E9A', '#496E81'],
    credit: '#866115',
    reversal: '#926047',
    surplus: '#326840',
    deficit: '#B3464C',
    neutral: '#586B65',
  },
  dark: {
    inflows: ['#9DD47C', '#60C9BE', '#84C7AE', '#8DB8D8'],
    outflows: ['#6CC5BC', '#A0ACE8', '#C2ABD9', '#99BDCF'],
    credit: '#D7AF68',
    reversal: '#D69D75',
    surplus: '#9DD47C',
    deficit: '#EF8B90',
    neutral: '#ABC0B7',
  },
};

function laneColor(lane: ReportFlowLane, index: number, palette: typeof PALETTE.light) {
  switch (lane.kind) {
    case 'income': return palette.inflows[index % palette.inflows.length]!;
    case 'expense': return palette.outflows[index % palette.outflows.length]!;
    case 'expense-credit': return palette.credit;
    case 'income-reversal': return palette.reversal;
    case 'surplus': return palette.surplus;
    case 'deficit': return palette.deficit;
    default: return palette.neutral;
  }
}

function keyLanes(lanes: ReportFlowLane[], offset: number, palette: typeof PALETTE.light): KeyedLane[] {
  return lanes.map((lane, index) => ({ lane, number: offset + index + 1, color: laneColor(lane, index, palette) }));
}

function laneName(lane: ReportFlowLane) {
  if (lane.kind === 'deficit') return 'Cash flow shortfall';
  return lane.label;
}

function layoutLanes(lanes: KeyedLane[], height: number, scale: number, gap: number, volume: number): DrawnLane[] {
  const span = volume * scale;
  let y = (height - span - (lanes.length - 1) * gap) / 2;
  let middleY = (height - span) / 2;
  let markerY = MARKER_SIZE / 2 - MARKER_STEP;
  return lanes.map((point, index) => {
    const thickness = point.lane.amountCents * scale;
    // Reserve room for later markers even when the amounts are only cents apart.
    const lastSlot = height - MARKER_SIZE / 2 - (lanes.length - 1 - index) * MARKER_STEP;
    markerY = Math.min(lastSlot, Math.max(markerY + MARKER_STEP, y + thickness / 2));
    const drawn = { ...point, y, middleY, height: thickness, markerY };
    y += thickness + gap;
    middleY += thickness;
    return drawn;
  });
}

function LaneMarker({ number, color, selected = false }: Pick<KeyedLane, 'number' | 'color'> & { selected?: boolean }) {
  const { isDark } = useTheme();
  const darkInk = selected ? isDark : !isDark;
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      className="h-5 w-5 web:!h-[20px] web:!w-[20px] shrink-0 items-center justify-center rounded-md border"
      style={{ borderColor: color, backgroundColor: selected ? color : color + (isDark ? '29' : '15') }}>
      <Text allowFontScaling={false} className="text-[11px] font-bold tabular-nums leading-[13px]"
        style={{ color: darkInk ? '#17221E' : '#FFFFFF' }}>
        {number}
      </Text>
    </View>
  );
}

/** One composited fade on native, with the band path fixed throughout. */
function NativeLaneHighlight({ d, color, width, height, motion }: {
  d: string;
  color: string;
  width: number;
  height: number;
  motion: boolean;
}) {
  const [opacity] = useState(() => new Animated.Value(motion ? 0 : 1));
  useEffect(() => {
    if (!motion) {
      opacity.setValue(1);
      return;
    }
    const animation = Animated.timing(opacity, {
      toValue: 1, duration: SELECTION_MS, easing: Easing.out(Easing.quad), useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [motion, opacity]);

  return (
    <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, opacity }}>
      <Svg width={width} height={height}>
        <Path d={d} fill={color} fillOpacity={0.9} />
      </Svg>
    </Animated.View>
  );
}

function ribbon(x1: number, x2: number, y1: number, y2: number, height: number) {
  const bend = (x2 - x1) * 0.48;
  return [
    `M ${x1} ${y1}`,
    `C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
    `L ${x2} ${y2 + height}`,
    `C ${x2 - bend} ${y2 + height}, ${x1 + bend} ${y1 + height}, ${x1} ${y1 + height}`,
    'Z',
  ].join(' ');
}

function FlowGraphic({
  inflows, outflows, volume, width, fontScale, selected, choose, dark,
}: {
  inflows: KeyedLane[];
  outflows: KeyedLane[];
  volume: number;
  width: number;
  fontScale: number;
  selected: string | null;
  choose: (id: string) => void;
  dark: boolean;
}) {
  const web = Platform.OS === 'web';
  const motion = useMotionAllowed(width >= 120, true);
  const readableWidth = width / fontScale;
  const mostLanes = Math.max(inflows.length, outflows.length);
  const height = Math.max(readableWidth >= 560 ? 192 : 122, mostLanes * MARKER_STEP + 8);
  const gap = Math.min(12, 52 / mostLanes);
  const scale = (height - 24 - (mostLanes - 1) * gap) / volume;
  if (width < 120 || !Number.isFinite(scale) || scale <= 0) return null;

  const from = layoutLanes(inflows, height, scale, gap, volume);
  const to = layoutLanes(outflows, height, scale, gap, volume);
  const middle = width / 2;
  const nodeWidth = 5;
  const centerWidth = 6;
  const showNames = readableWidth >= 600 && fontScale <= 1.4;
  const rail = showNames ? Math.min(160, width * 0.23) : 34;
  const startX = rail;
  const endX = width - rail - nodeWidth;
  const endpoints = [
    ...from.map((point) => ({ ...point, x: startX, right: false })),
    ...to.map((point) => ({ ...point, x: endX, right: true })),
  ];
  const bands = [
    ...from.map((point) => ({ point, d: ribbon(startX + nodeWidth, middle - centerWidth / 2, point.y, point.middleY, point.height) })),
    ...to.map((point) => ({ point, d: ribbon(middle + centerWidth / 2, endX, point.middleY, point.y, point.height) })),
  ];
  const nativeHighlight = web ? undefined : bands.find(({ point }) => selected === point.lane.id);
  const restOpacity = dark ? 0.72 : 0.78;
  const ribbonOpacity = (point: DrawnLane) => selected === point.lane.id
    ? (web ? 0.97 : restOpacity)
    : selected ? 0.46 : restOpacity;
  const fillTransition = motion && web ? 'fill-opacity ' + SELECTION_MS + 'ms ease-out' : undefined;

  // SVG pointer targets are paired with the keyboard-accessible breakdown rows.
  // On web use DOM handlers to avoid forwarding native responder props.
  const drawRibbon = (point: DrawnLane, d: string) => {
    const props = { d, fill: point.color, fillOpacity: ribbonOpacity(point) };
    const press = point.lane.transactions.length ? () => choose(point.lane.id) : undefined;
    return web
      ? <path key={point.lane.id} {...props} onClick={press} style={{ transition: fillTransition, cursor: press ? 'pointer' : undefined }} />
      : <Path key={point.lane.id} {...props} onPress={press} />;
  };

  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={width} height={height}>
        {bands.map(({ point, d }) => drawRibbon(point, d))}
        <Rect x={middle - centerWidth / 2} y={(height - scale * volume) / 2}
          width={centerWidth} height={scale * volume} rx={2} fill={dark ? '#78A997' : '#357E70'} />
        {endpoints.map((point) => {
          const active = selected === point.lane.id;
          const opacity = selected && !active ? 0.63 : 1;
          const nodeY = point.y + point.height / 2;
          const nodeX = point.right ? point.x + nodeWidth : point.x;
          const direction = point.right ? 1 : -1;
          const props = { fill: point.color, fillOpacity: opacity,
            x: point.x, y: point.y, width: nodeWidth, height: point.height, rx: 2 };
          const press = point.lane.transactions.length ? () => choose(point.lane.id) : undefined;
          const markerHitArea = { x: point.right ? width - rail : 0, y: point.markerY - MARKER_STEP / 2,
            width: rail, height: MARKER_STEP, fill: 'transparent' };
          const leader = { d: `M ${nodeX} ${nodeY} L ${nodeX + direction * 8} ${point.markerY}`,
            fill: 'none', stroke: point.color, strokeOpacity: opacity, strokeWidth: active ? 2 : 1.25 };
          return (
            <Group key={point.lane.id}>
              {web ? (
                <>
                  <path {...leader} style={{ transition: motion ? 'stroke-opacity ' + SELECTION_MS + 'ms ease-out' : undefined }} />
                  <rect {...props} onClick={press} style={{ transition: fillTransition, cursor: press ? 'pointer' : undefined }} />
                  {press ? <rect {...markerHitArea} onClick={press} style={{ cursor: 'pointer' }} /> : null}
                </>
              ) : (
                <>
                  <Path {...leader} />
                  <Rect {...props} onPress={press} />
                  {press ? <Rect {...markerHitArea} onPress={press} /> : null}
                </>
              )}
            </Group>
          );
        })}
      </Svg>
      {nativeHighlight ? (
        <NativeLaneHighlight key={nativeHighlight.point.lane.id} d={nativeHighlight.d}
          color={nativeHighlight.point.color} width={width} height={height} motion={motion} />
      ) : null}
      {endpoints.map((point) => (
        <View key={point.lane.id} pointerEvents="none"
          className={`absolute items-center gap-1 ${point.right ? 'flex-row' : 'flex-row-reverse'}`}
          style={{ top: point.markerY - MARKER_SIZE / 2, height: MARKER_SIZE,
            ...(point.right ? { right: 5 } : { left: 5 }), width: rail - 13 }}>
          <LaneMarker number={point.number} color={point.color} selected={selected === point.lane.id} />
          {showNames ? <Text numberOfLines={1} className={`min-w-0 flex-1 text-xs font-medium text-ink-800 dark:text-ink-100 ${point.right ? '' : 'text-right'}`}>
            {laneName(point.lane)}
          </Text> : null}
        </View>
      ))}
    </View>
  );
}

function LaneList({
  heading, side, lanes, currency, selected, choose, evidenceId, evidenceByChart, sideBySide,
}: {
  heading: string;
  side: 'in' | 'out';
  lanes: KeyedLane[];
  currency: string;
  selected: string | null;
  choose: (id: string) => void;
  evidenceId: string;
  evidenceByChart: boolean;
  sideBySide: boolean;
}) {
  const { colors } = useTheme();
  // Only share width in a row. Stacked lists grow to fit expanded entries.
  return (
    <View className={sideBySide ? 'min-w-0 flex-1' : 'min-w-0'}>
      <Text accessibilityRole="header" aria-level={3} className="px-2 pb-2 text-sm font-semibold text-ink-900 dark:text-ink-50">{heading}</Text>
      {!lanes.length ? <Text className={`px-2 pb-2 ${muted}`}>No posted {side === 'in' ? 'inflows' : 'outflows'}.</Text> : null}
      {lanes.map((point) => {
        const { lane } = point;
        const name = laneName(lane);
        const expanded = selected === lane.id;
        const amount = formatMoney(lane.amountCents, { currency });
        return (
          <View key={lane.id} className="border-t border-ink-100 dark:border-ink-800">
            <Pressable accessibilityRole="button" aria-expanded={expanded} aria-controls={expanded ? evidenceId : undefined}
              accessibilityState={{ expanded }}
              accessibilityLabel={`${name}, ${amount} ${side === 'in' ? 'in' : 'out'}, ${lane.transactions.length} posted ${lane.transactions.length === 1 ? 'entry' : 'entries'}`}
              onPress={() => choose(lane.id)}
              className={`min-h-12 ios:min-h-[44px] android:min-h-[48px] flex-row items-center gap-2 web:!gap-[8px] rounded-lg border-l-[3px] px-2 web:!px-[8px] py-2 ${webColorMotion} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${expanded
                ? 'bg-ink-50 dark:bg-ink-800/70' : 'hover:bg-ink-50 dark:hover:bg-ink-800/60'}`} style={{ borderLeftColor: expanded ? point.color : 'transparent' }}>
              <LaneMarker number={point.number} color={point.color} selected={expanded} />
              <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <View className="min-w-0 max-w-full shrink">
                  <Text className={`text-sm text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${expanded ? 'font-semibold' : 'font-medium'}`}>{name}</Text>
                  {lane.groupedCount ? <Text className={muted}>{lane.groupedCount} groups</Text> : null}
                </View>
                <Money cents={lane.amountCents} currency={currency} size="sm" />
              </View>
              <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} />
            </Pressable>
            {expanded && !evidenceByChart ? (
              <View nativeID={evidenceId}>
                <SpendingTransactions key={lane.id} transactions={lane.transactions} showContext currency={currency} />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export function ReportCashFlow({
  flow, currency, groupPicker, onRevealEvidence, webTextScale = 1,
}: {
  groupPicker?: React.ReactNode;
  flow: CashFlow | null;
  currency: string;
  onRevealEvidence?: (heading: View) => (() => void) | undefined;
  webTextScale?: number;
}) {
  const { isDark } = useTheme();
  const { fontScale: deviceScale } = useWindowDimensions();
  const fontScale = Math.max(1, deviceScale, webTextScale);
  const evidenceId = useId();
  const chartEvidenceHeading = useRef<View>(null);
  const palette = isDark ? PALETTE.dark : PALETTE.light;
  const [width, setWidth] = useState(0);
  const [chosen, setChosen] = useState<{ id: string; from: 'chart' | 'list' } | null>(null);
  const inflows = keyLanes(flow?.inflows ?? [], 0, palette);
  const outflows = keyLanes(flow?.outflows ?? [], inflows.length, palette);
  const activeInflow = inflows.find(({ lane }) => lane.id === chosen?.id);
  const activePoint = activeInflow ?? outflows.find(({ lane }) => lane.id === chosen?.id);
  const selected = activePoint?.lane.id ?? null;
  const evidenceByChart = !!activePoint && chosen?.from === 'chart';
  const readableWidth = width / fontScale;
  function choose(id: string, from: 'chart' | 'list') {
    setChosen((current) => current?.id === id && (from === 'list' || current.from === from) ? null : { id, from });
  }
  useEffect(() => {
    if (!evidenceByChart) return;
    if (Platform.OS === 'web') {
      document.getElementById(`${evidenceId}-heading`)?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else if (chartEvidenceHeading.current) {
      return onRevealEvidence?.(chartEvidenceHeading.current);
    }
  }, [evidenceByChart, evidenceId, onRevealEvidence, selected]);
  const shortfall = inflows.find(({ lane }) => lane.kind === 'deficit');
  const balance = shortfall ?? outflows.find(({ lane }) => lane.kind === 'surplus');
  const chartContext = [
    inflows.some(({ lane }) => lane.kind === 'expense-credit') ? 'Gross inflow includes expense credits.' : null,
    outflows.some(({ lane }) => lane.kind === 'income-reversal') ? 'Gross outflow includes income reversals.' : null,
    shortfall ? 'The shortfall band shows how much posted outflows exceeded inflows.' : null,
  ].filter(Boolean).join(' ');
  const sideBySide = readableWidth >= 560;
  const totalsSideBySide = readableWidth >= 280;
  const totalClass = totalsSideBySide ? 'min-w-0 flex-1 gap-0.5'
    : 'min-w-0 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5';

  return (
    <Card className={`min-w-0 gap-4 overflow-hidden p-4 sm:p-5 ${webTextScale > 1 ? 'web:!px-[16px]' : ''}`}>
      <View className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Text accessibilityRole="header" aria-level={2} className="min-w-0 shrink text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">Posted cash movements</Text>
        {groupPicker}
      </View>
      {!flow || flow.volumeCents === 0 ? (
        <Text className="rounded-xl bg-ink-50 p-3 text-sm leading-5 text-ink-600 dark:bg-ink-950/70 dark:text-ink-300">
          {flow ? 'There are no nonzero inflows or outflows in this view.'
            : 'Gross inflows or outflows exceed the supported chart range. Narrow the dates or filters.'}
        </Text>
      ) : (
        <>
          <View className="gap-2 overflow-hidden rounded-2xl border border-ink-100 bg-ink-50 py-3 dark:border-ink-800 dark:bg-ink-950/70">
            <View className={`gap-x-3 gap-y-2 px-3.5 web:!px-[14px]${totalsSideBySide ? ' flex-row' : ''}`}>
              <View className={totalClass}>
                <Text className={muted}>Gross inflow</Text>
                <Money cents={flow.grossInCents} currency={currency} size="lg" />
              </View>
              <View className={totalsSideBySide ? totalClass + ' items-end' : totalClass}>
                <Text className={muted}>Gross outflow</Text>
                <Money cents={flow.grossOutCents} currency={currency} size="lg" className="text-right" />
              </View>
            </View>
            {chartContext ? <Text className="px-3.5 text-xs leading-5 text-ink-600 dark:text-ink-300">{chartContext}</Text> : null}
            <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
              <FlowGraphic inflows={inflows} outflows={outflows} volume={flow.volumeCents} width={width} fontScale={fontScale}
                selected={selected} choose={(id) => choose(id, 'chart')} dark={isDark} />
            </View>
            {width >= 120 ? <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              className="px-3.5 text-xs text-ink-600 dark:text-ink-300">
              Wider bands show larger amounts. Select a posted band or its matching breakdown row for details.
            </Text> : null}
          </View>
          {evidenceByChart && activePoint ? (
            <View nativeID={evidenceId} className="overflow-hidden rounded-xl border border-ink-100 dark:border-ink-800">
              <View ref={chartEvidenceHeading} collapsable={false} nativeID={`${evidenceId}-heading`}
                className="flex-row flex-wrap items-baseline justify-between gap-2 border-l-[3px] bg-ink-50 px-3 py-2 dark:bg-ink-800/70"
                style={{ borderLeftColor: activePoint.color }}>
                <View className="min-w-0 max-w-full shrink flex-row items-center gap-2">
                  <LaneMarker number={activePoint.number} color={activePoint.color} selected />
                  <Text accessibilityRole="header" aria-level={3} className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                    {activePoint.lane.label}
                  </Text>
                </View>
                <View className="max-w-full flex-row flex-wrap items-baseline gap-x-2">
                  <Text className="text-xs text-ink-600 dark:text-ink-300">{activeInflow ? 'Money in' : 'Money out'}</Text>
                  <Money cents={activePoint.lane.amountCents} currency={currency} size="sm" />
                </View>
              </View>
              <SpendingTransactions key={activePoint.lane.id} transactions={activePoint.lane.transactions} showContext currency={currency} />
            </View>
          ) : null}
          {balance ? (
            <View className="flex-row items-center gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
              <LaneMarker number={balance.number} color={balance.color} />
              <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <View className="min-w-0 max-w-full shrink">
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{laneName(balance.lane)}</Text>
                  <Text className={muted}>{shortfall ? 'Outflows above posted inflows' : 'Money left after posted outflows'}</Text>
                </View>
                <Money cents={balance.lane.amountCents} currency={currency} size="sm" />
              </View>
            </View>
          ) : null}
          <View className={`gap-4 ${sideBySide ? 'flex-row items-start' : ''}`}>
            <LaneList heading="Posted inflows" lanes={inflows.filter(({ lane }) => lane.kind !== 'deficit')} side="in" currency={currency} selected={selected}
              choose={(id) => choose(id, 'list')} evidenceId={evidenceId} evidenceByChart={evidenceByChart} sideBySide={sideBySide} />
            <LaneList heading="Posted outflows" lanes={outflows.filter(({ lane }) => lane.kind !== 'surplus')} side="out" currency={currency} selected={selected}
              choose={(id) => choose(id, 'list')} evidenceId={evidenceId} evidenceByChart={evidenceByChart} sideBySide={sideBySide} />
          </View>
        </>
      )}
    </Card>
  );
}
