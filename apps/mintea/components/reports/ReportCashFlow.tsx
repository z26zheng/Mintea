import { useEffect, useId, useState } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import Svg, { G as Group, Path, Rect } from 'react-native-svg';
import { formatMoney, type ReportCashFlow as CashFlow, type ReportFlowLane } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { SpendingTransactions } from '../SpendingTransactions';
import { Card, DecorativeIcon, Money } from '../ui';

type KeyedLane = { lane: ReportFlowLane; number: number; color: string };
type DrawnLane = KeyedLane & { y: number; middleY: number; height: number; markerY: number };

const MARKER_SIZE = 20;
const MARKER_STEP = 24;
const muted = 'text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

const PALETTE = {
  light: {
    inflows: ['#00774F', '#008078', '#3C8373', '#426F8A'],
    outflows: ['#337B77', '#5468A2', '#75679B', '#547E8E'],
    credit: '#866115',
    reversal: '#926047',
    surplus: '#00774F',
    deficit: '#B3464C',
    neutral: '#586B65',
  },
  dark: {
    inflows: ['#46D794', '#60C9BE', '#84C7AE', '#8DB8D8'],
    outflows: ['#6CC5BC', '#A0ACE8', '#C2ABD9', '#99BDCF'],
    credit: '#D7AF68',
    reversal: '#D69D75',
    surplus: '#46D794',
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

function LaneMarker({ number, color }: Pick<KeyedLane, 'number' | 'color'>) {
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      className="h-5 w-5 shrink-0 items-center justify-center rounded-md border bg-white dark:bg-ink-900"
      style={{ borderColor: color }}>
      <Text allowFontScaling={false} className="text-[11px] font-semibold tabular-nums leading-[13px] text-ink-900 dark:text-ink-50">
        {number}
      </Text>
    </View>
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
  const ribbonOpacity = (point: DrawnLane) => selected === point.lane.id ? 0.94 : selected ? 0.20 : dark ? 0.52 : 0.44;

  // react-native-svg forwards native responder props to the DOM when a
  // web path has onPress. Native SVG nodes use click events directly on web.
  const drawRibbon = (point: DrawnLane, d: string) => {
    const props = { d, fill: point.color, fillOpacity: ribbonOpacity(point) };
    const press = point.lane.transactions.length ? () => choose(point.lane.id) : undefined;
    return Platform.OS === 'web'
      ? <path key={point.lane.id} {...props} onClick={press} style={press ? { cursor: 'pointer' } : undefined} />
      : <Path key={point.lane.id} {...props} onPress={press} />;
  };

  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={width} height={height}>
        {from.map((point) => drawRibbon(point,
          ribbon(startX + nodeWidth, middle - centerWidth / 2, point.y, point.middleY, point.height)))}
        {to.map((point) => drawRibbon(point,
          ribbon(middle + centerWidth / 2, endX, point.middleY, point.y, point.height)))}
        <Rect x={middle - centerWidth / 2} y={(height - scale * volume) / 2}
          width={centerWidth} height={scale * volume} rx={2} fill={dark ? '#78A997' : '#357E70'} />
        {endpoints.map((point) => {
          const opacity = selected && selected !== point.lane.id ? 0.5 : 1;
          const nodeY = point.y + point.height / 2;
          const nodeX = point.right ? point.x + nodeWidth : point.x;
          const direction = point.right ? 1 : -1;
          const props = { fill: point.color, fillOpacity: opacity,
            x: point.x, y: point.y, width: nodeWidth, height: point.height, rx: 2 };
          const press = point.lane.transactions.length ? () => choose(point.lane.id) : undefined;
          return (
            <Group key={point.lane.id}>
              <Path d={`M ${nodeX} ${nodeY} L ${nodeX + direction * 8} ${point.markerY}`} fill="none"
                stroke={point.color} strokeOpacity={opacity} strokeWidth={1} />
              {Platform.OS === 'web'
                ? <rect {...props} onClick={press} style={press ? { cursor: 'pointer' } : undefined} />
                : <Rect {...props} onPress={press} />}
            </Group>
          );
        })}
      </Svg>
      {endpoints.map((point) => (
        <View key={point.lane.id} pointerEvents="none"
          className={`absolute items-center gap-1 ${point.right ? 'flex-row' : 'flex-row-reverse'}`}
          style={{ top: point.markerY - MARKER_SIZE / 2, height: MARKER_SIZE,
            ...(point.right ? { right: 5 } : { left: 5 }), width: rail - 13 }}>
          <LaneMarker number={point.number} color={point.color} />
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
              className={`min-h-12 flex-row items-center gap-2 rounded-lg px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${expanded
                ? 'bg-mint-50 dark:bg-mint-950/70' : 'hover:bg-ink-50 dark:hover:bg-ink-800/60'}`}>
              <LaneMarker number={point.number} color={point.color} />
              <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <View className="min-w-0 max-w-full shrink">
                  <Text className="text-sm font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{name}</Text>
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
  flow, currency, groupPicker,
}: {
  groupPicker?: React.ReactNode;
  flow: CashFlow | null;
  currency: string;
}) {
  const { isDark } = useTheme();
  const { fontScale } = useWindowDimensions();
  const evidenceId = useId();
  const palette = isDark ? PALETTE.dark : PALETTE.light;
  const [width, setWidth] = useState(0);
  const [chosen, setChosen] = useState<{ id: string; from: 'chart' | 'list' } | null>(null);
  const activeInflow = flow?.inflows.find(({ id }) => id === chosen?.id);
  const activeLane = activeInflow ?? flow?.outflows.find(({ id }) => id === chosen?.id);
  const selected = activeLane?.id ?? null;
  const evidenceByChart = !!activeLane && chosen?.from === 'chart';
  const readableWidth = width / fontScale;
  function choose(id: string, from: 'chart' | 'list') {
    setChosen((current) => current?.id === id && (from === 'list' || current.from === from) ? null : { id, from });
  }
  useEffect(() => {
    if (Platform.OS === 'web' && evidenceByChart) {
      document.getElementById(`${evidenceId}-heading`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [evidenceByChart, evidenceId, selected]);
  const inflows = keyLanes(flow?.inflows ?? [], 0, palette);
  const outflows = keyLanes(flow?.outflows ?? [], inflows.length, palette);
  const shortfall = inflows.find(({ lane }) => lane.kind === 'deficit');
  const balance = shortfall ?? outflows.find(({ lane }) => lane.kind === 'surplus');
  const sideBySide = readableWidth >= 560;
  const totalsSideBySide = readableWidth >= 280;
  const totalClass = totalsSideBySide ? 'min-w-0 flex-1 gap-0.5'
    : 'min-w-0 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5';

  return (
    <Card className="min-w-0 gap-4 overflow-hidden p-4 sm:p-5">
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
            <View className={`gap-x-3 gap-y-2 px-3.5${totalsSideBySide ? ' flex-row' : ''}`}>
              <View className={totalClass}>
                <Text className={muted}>Gross inflow</Text>
                <Money cents={flow.grossInCents} currency={currency} size="lg" />
              </View>
              <View className={totalsSideBySide ? totalClass + ' items-end' : totalClass}>
                <Text className={muted}>Gross outflow</Text>
                <Money cents={flow.grossOutCents} currency={currency} size="lg" className="text-right" />
              </View>
            </View>
            <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
              <FlowGraphic inflows={inflows} outflows={outflows} volume={flow.volumeCents} width={width} fontScale={fontScale}
                selected={selected} choose={(id) => choose(id, 'chart')} dark={isDark} />
            </View>
            {width >= 120 ? <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              className="px-3.5 text-xs text-ink-600 dark:text-ink-300">
              Wider bands show larger amounts. Match the numbers to the breakdown below.
            </Text> : null}
          </View>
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
          {evidenceByChart && activeLane ? (
            <View nativeID={evidenceId} className="overflow-hidden rounded-xl border border-ink-100 dark:border-ink-800">
              <View nativeID={`${evidenceId}-heading`} className="flex-row flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{activeLane.label}</Text>
                <View className="max-w-full flex-row flex-wrap items-baseline gap-x-2">
                  <Text className="text-xs text-ink-600 dark:text-ink-300">{activeInflow ? 'Money in' : 'Money out'}</Text>
                  <Money cents={activeLane.amountCents} currency={currency} size="sm" />
                </View>
              </View>
              <SpendingTransactions key={activeLane.id} transactions={activeLane.transactions} showContext currency={currency} />
            </View>
          ) : null}
          <View className={`gap-4 ${sideBySide ? 'flex-row items-start' : ''}`}>
            <LaneList heading="Posted inflows" lanes={inflows.filter(({ lane }) => lane.kind !== 'deficit')} side="in" currency={currency} selected={selected}
              choose={(id) => choose(id, 'list')} evidenceId={evidenceId} evidenceByChart={evidenceByChart} sideBySide={sideBySide} />
            <LaneList heading="Posted outflows" lanes={outflows.filter(({ lane }) => lane.kind !== 'surplus')} side="out" currency={currency} selected={selected}
              choose={(id) => choose(id, 'list')} evidenceId={evidenceId} evidenceByChart={evidenceByChart} sideBySide={sideBySide} />
          </View>
          {inflows.some(({ lane }) => lane.kind === 'expense-credit') || outflows.some(({ lane }) => lane.kind === 'income-reversal') ? (
            <Text className="text-xs text-ink-600 dark:text-ink-300">
              Expense credits count as money in. Income reversals count as money out.
            </Text>
          ) : null}
        </>
      )}
    </Card>
  );
}
