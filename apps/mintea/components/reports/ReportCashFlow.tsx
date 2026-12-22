import { useEffect, useId, useState } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { formatMoney, type ReportCashFlow as CashFlow, type ReportFlowLane } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { SpendingTransactions } from '../SpendingTransactions';
import { Card, DecorativeIcon, Money } from '../ui';

type DrawnLane = { lane: ReportFlowLane; y: number; middleY: number; height: number; color: string };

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

function layoutLanes(
  lanes: ReportFlowLane[], height: number, scale: number, gap: number, volume: number, palette: typeof PALETTE.light,
) {
  const span = volume * scale;
  let y = (height - span - (lanes.length - 1) * gap) / 2;
  let middleY = (height - span) / 2;
  return lanes.map((lane, index): DrawnLane => {
    const thickness = lane.amountCents * scale;
    const point = { lane, y, middleY, height: thickness, color: laneColor(lane, index, palette) };
    y += thickness + gap;
    middleY += thickness;
    return point;
  });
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
  flow, width, readableWidth, fontScale, selected, choose, palette, dark, currency,
}: {
  flow: CashFlow;
  width: number;
  readableWidth: number;
  fontScale: number;
  selected: string | null;
  choose: (id: string) => void;
  palette: typeof PALETTE.light;
  dark: boolean;
  currency: string;
}) {
  const mostLanes = Math.max(flow.inflows.length, flow.outflows.length);
  const height = Math.max(width >= 560 ? 216 : 140, mostLanes * 32);
  const padding = 12;
  const gap = width >= 560 ? Math.min(38, 84 / mostLanes) : Math.min(22, 56 / mostLanes);
  const scale = (height - padding * 2 - (mostLanes - 1) * gap) / flow.volumeCents;
  if (width < 60 || !Number.isFinite(scale) || scale <= 0) return <View style={{ height }} />;

  const from = layoutLanes(flow.inflows, height, scale, gap, flow.volumeCents, palette);
  const to = layoutLanes(flow.outflows, height, scale, gap, flow.volumeCents, palette);
  const middle = width / 2;
  const nodeWidth = 6;
  const centerWidth = 8;
  const startX = 9;
  const endX = width - startX - nodeWidth;
  const faded = dark ? 0.43 : 0.32;
  const opacityFor = (point: DrawnLane) => selected === point.lane.id ? 1 : selected ? 0.12 : faded;

  // react-native-svg forwards native responder props to the DOM when a
  // web path has onPress. Native SVG nodes use click events directly on web.
  const drawRibbon = (point: DrawnLane, d: string) => {
    const props = { d, fill: point.color, fillOpacity: opacityFor(point) };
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
        <Rect
          x={middle - centerWidth / 2} y={(height - scale * flow.volumeCents) / 2}
          width={centerWidth} height={scale * flow.volumeCents} rx={2}
          fill={dark ? '#78A997' : '#357E70'}
        />
        {[...from.map((point) => ({ ...point, x: startX })), ...to.map((point) => ({ ...point, x: endX }))].map((point) => {
          const props = { fill: point.color, fillOpacity: selected && selected !== point.lane.id ? 0.58 : 1,
            x: point.x, y: point.y, width: nodeWidth, height: point.height, rx: 2 };
          const press = point.lane.transactions.length ? () => choose(point.lane.id) : undefined;
          return Platform.OS === 'web'
            ? <rect key={point.lane.id} {...props} onClick={press} style={press ? { cursor: 'pointer' } : undefined} />
            : <Rect key={point.lane.id} {...props} onPress={press} />;
        })}
      </Svg>
      {([from, to] as const).map((points, side) => points.map((point) => {
        if (point.height / fontScale < 30 || readableWidth < 440) return null;
        const showValue = point.height / fontScale > 56 && readableWidth >= 560;
        const lineHeight = 18 * fontScale;
        return (
          <View key={point.lane.id}
            style={{ position: 'absolute', top: point.y + point.height / 2 - lineHeight * (showValue ? 1 : 0.5),
              ...(side ? { right: 22 } : { left: 22 }), width: width / 2 - 36, pointerEvents: 'none' }}>
            <Text numberOfLines={1} className={`font-semibold leading-[18px] ${width >= 560 ? 'text-sm' : 'text-xs'} ${side ? 'text-right' : ''} ${selected === point.lane.id ? 'text-white dark:text-ink-950' : 'text-ink-900 dark:text-ink-50'}`}>
              {point.lane.kind === 'deficit' ? 'Shortfall' : point.lane.kind === 'surplus' ? 'Surplus' : point.lane.label}
            </Text>
            {showValue ? (
              <Text numberOfLines={1} className={`text-xs leading-[18px] tabular-nums ${side ? 'text-right' : ''} ${selected === point.lane.id ? 'text-white dark:text-ink-950' : 'text-ink-800 dark:text-ink-100'}`}>
                {formatMoney(point.lane.amountCents, { currency })}
              </Text>
            ) : null}
          </View>
        );
      }))}
    </View>
  );
}

function LaneList({
  heading, side, lanes, currency, selected, choose, palette, evidenceId, evidenceByChart,
}: {
  heading: string;
  side: 'in' | 'out';
  lanes: ReportFlowLane[];
  currency: string;
  selected: string | null;
  choose: (id: string) => void;
  palette: typeof PALETTE.light;
  evidenceId: string;
  evidenceByChart: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View className="min-w-0 flex-1 gap-1">
      <Text accessibilityRole="header" aria-level={3} className="px-2 text-sm font-semibold text-ink-900 dark:text-ink-50">{heading}</Text>
      {!lanes.length ? <Text className="px-2 py-1 text-sm text-ink-600 dark:text-ink-300">No posted {side === 'in' ? 'inflows' : 'outflows'}.</Text> : null}
      {lanes.map((lane, index) => {
        const expanded = selected === lane.id;
        const amount = formatMoney(lane.amountCents, { currency });
        return (
          <View key={lane.id} className="border-t border-ink-100 dark:border-ink-800">
            <Pressable
              accessibilityRole="button"
              aria-expanded={expanded}
              aria-controls={expanded ? evidenceId : undefined}
              accessibilityState={{ expanded }}
              accessibilityLabel={`${lane.label}, ${amount} ${side === 'in' ? 'in' : 'out'}, ${lane.transactions.length} posted ${lane.transactions.length === 1 ? 'entry' : 'entries'}`}
              onPress={() => choose(lane.id)}
              className={`min-h-12 flex-row items-center gap-2 rounded-lg px-2 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 ${expanded
                ? 'bg-mint-50 dark:bg-mint-950/70' : 'hover:bg-ink-50 dark:hover:bg-ink-800/60'}`}
            >
              <View aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: laneColor(lane, index, palette) }} />
              <View className="min-w-0 flex-1">
                <Text className="text-sm font-medium leading-5 text-ink-900 dark:text-ink-50">{lane.label}</Text>
                {lane.groupedCount ? <Text className="text-xs text-ink-600 dark:text-ink-300">{lane.groupedCount} groups</Text> : null}
              </View>
              <View className="max-w-[47%] shrink-0 items-end">
                <Money cents={lane.amountCents} currency={currency} size="sm" className="text-right" />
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
  const inflows = flow?.inflows.filter(({ kind }) => kind !== 'deficit') ?? [];
  const outflows = flow?.outflows.filter(({ kind }) => kind !== 'surplus') ?? [];

  return (
    <Card className="gap-4 overflow-hidden p-4 sm:p-5">
      <View className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Posted cash movements</Text>
        {groupPicker}
      </View>
      {!flow || flow.volumeCents === 0 ? (
        <Text className="rounded-xl bg-ink-50 p-3 text-sm leading-5 text-ink-600 dark:bg-ink-950/70 dark:text-ink-300">
          {flow ? 'There are no nonzero inflows or outflows in this view.'
            : 'Gross inflows or outflows exceed the supported chart range. Narrow the dates or filters.'}
        </Text>
      ) : (
        <>
          <View className="rounded-2xl bg-ink-50 pt-3 dark:bg-ink-950/70">
            <View className="flex-row flex-wrap justify-between gap-x-4 gap-y-2 px-3.5">
              <View className="min-w-0 max-w-full gap-0.5">
                <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">Gross money in</Text>
                <Money cents={flow.grossInCents} currency={currency} size="lg" />
              </View>
              <View className="min-w-0 max-w-full gap-0.5">
                <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">Gross money out</Text>
                <Money cents={flow.grossOutCents} currency={currency} size="lg" />
              </View>
            </View>
            <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
              <FlowGraphic flow={flow} currency={currency} width={width} readableWidth={readableWidth} fontScale={fontScale}
                selected={selected} choose={(id) => choose(id, 'chart')} palette={palette} dark={isDark} />
            </View>
          </View>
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
          {flow.netCents !== 0 ? <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-950">
            <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">
              {flow.netCents < 0 ? 'Outflows exceed inflows by' : 'Inflows exceed outflows by'}
            </Text>
            <Money cents={Math.abs(flow.netCents)} currency={currency} size="sm" />
          </View> : null}
          <View className={`gap-4 ${readableWidth >= 560 ? 'flex-row items-start' : ''}`}>
            <LaneList heading="Posted inflows" lanes={inflows} side="in" currency={currency} selected={selected}
              choose={(id) => choose(id, 'list')} palette={palette} evidenceId={evidenceId} evidenceByChart={evidenceByChart} />
            <LaneList heading="Posted outflows" lanes={outflows} side="out" currency={currency} selected={selected}
              choose={(id) => choose(id, 'list')} palette={palette} evidenceId={evidenceId} evidenceByChart={evidenceByChart} />
          </View>
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
            Expense credits count as money in. Income reversals count as money out.
          </Text>
        </>
      )}
    </Card>
  );
}
