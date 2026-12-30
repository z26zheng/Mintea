import { useEffect, useId, useMemo, useState } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import {
  formatFullDate, formatMonthLabel, summarizeReportSpending,
  type DateRange, type ReportSpendingDay,
} from '@mintea/core';

import { billCalendarKey } from '../billCalendarView';
import { useTheme } from '../../lib/theme';
import { calendarMonth, clampDate, monthStart, shiftChooserDate } from '../dateChooser';
import { SpendingTransactions } from '../SpendingTransactions';
import { Card, IconButton, Money, SegmentedControl } from '../ui';
import { spendingDisplay } from './spendingDisplay';
import { reportRangeLabel } from './ReportControls';
import { defaultSpendingDay, spendingCalendarGrid, spendingCalendarWeek, spendingWindowRows, stepSpendingWindow } from './spendingCalendarDates';

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const windows = [{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }] as const;
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const hint = 'text-xs leading-5 text-ink-600 dark:text-ink-300';
const stepButton = 'web:!h-[44px] web:!w-[44px]';
const spendTones = [
  'bg-mint-50 dark:bg-mint-950',
  'bg-mint-100 dark:bg-mint-900',
  'bg-mint-200 dark:bg-mint-800',
  'bg-mint-300 dark:bg-mint-700',
];

function monthWindow(month: string, range: DateRange): DateRange {
  const last = `${month.slice(0, 7)}-${calendarMonth(month).days}`;
  return { start: month < range.start ? range.start : month, end: last > range.end ? range.end : last };
}

function spokenSpending(day: ReportSpendingDay | undefined, currency: string) {
  if (!day) return 'No posted spending';
  const { netCents, transactions } = day;
  const count = `${transactions.length} ${transactions.length === 1 ? 'entry' : 'entries'}`;
  const display = spendingDisplay(netCents, currency);
  if (!display.valid) return `Net spending out of range, ${count}`;
  return `${display.amount} ${currency} ${display.label.toLowerCase()}, ${count}`;
}

function cellTone(day: ReportSpendingDay | undefined, peak: number) {
  if (!day) return 'bg-ink-50 dark:bg-ink-950/70';
  if (day.netCents < 0) return 'bg-sky-50 dark:bg-sky-950';
  if (!Number.isSafeInteger(day.netCents) || day.netCents === 0) return 'bg-white dark:bg-ink-900';
  return spendTones[Math.min(3, Math.floor(day.netCents / peak * spendTones.length))];
}

export function SpendingCalendar({ days, range, currency, today, webTextScale = 1 }: {
  days: ReadonlyMap<string, ReportSpendingDay>;
  range: DateRange;
  currency: string;
  today: string;
  webTextScale?: number;
}) {
  const id = useId();
  const [selected, setSelected] = useState(() => defaultSpendingDay(days, range));
  const [focusedDay, setFocusedDay] = useState(selected);
  const [focusRequest, setFocusRequest] = useState<string | null>(null);
  const [mode, setMode] = useState<'day' | 'week'>('day');
  const [width, setWidth] = useState(0);
  const [gridWidth, setGridWidth] = useState(0);
  const { isDark } = useTheme();
  const { fontScale: deviceScale } = useWindowDimensions();
  const fontScale = Math.max(1, deviceScale, webTextScale);
  const month = monthStart(focusedDay);
  const web = Platform.OS === 'web';
  const wide = width / fontScale >= 792;
  const stacked = width / fontScale < 272;
  const readableGridWidth = gridWidth / fontScale;
  const showAmounts = readableGridWidth >= 460;
  // Seven two-digit days must fit the month. React Native Web ignores
  // adjustsFontSizeToFit and otherwise turns 28, 29 and 30 into “2…”, “2…” and “3…”.
  const dayWidth = (gridWidth - 6 * 2) / 7 - 2; // six gaps and the two cell borders
  const daySize = web && gridWidth > 0 && webTextScale > 1
    ? Math.min(14 * webTextScale, Math.max(12, Math.floor(dayWidth / 1.4)))
    : undefined;
  const week = spendingCalendarWeek(selected, range);
  const detailStart = mode === 'week' ? week.start : selected;
  const detailEnd = mode === 'week' ? week.end : selected;
  const detailRows = useMemo(() => spendingWindowRows(days, { start: detailStart, end: detailEnd }), [days, detailStart, detailEnd]);
  const detail = useMemo(() => summarizeReportSpending(detailRows), [detailRows]);
  const visible = monthWindow(month, range);
  const monthNet = useMemo(() => summarizeReportSpending(spendingWindowRows(days, { start: visible.start, end: visible.end })).netCents,
    [days, visible.start, visible.end]);
  const oneMonth = monthStart(range.start) === monthStart(range.end);
  const monthTotal = spendingDisplay(monthNet, currency);
  const selectionTotal = spendingDisplay(detail.netCents, currency);
  const weeks = spendingCalendarGrid(month);
  const peak = Math.max(1, ...weeks.flatMap((row) => row.map((date) => {
    const net = date ? days.get(date)?.netCents ?? 0 : 0;
    return Number.isSafeInteger(net) ? net : 0;
  })));

  useEffect(() => {
    if (!web || !focusRequest) return;
    document.getElementById(`${id}-${focusRequest}`)?.focus();
    setFocusRequest(null);
  }, [web, id, focusRequest]);

  function selectDate(date: string) {
    setSelected(date);
    setFocusedDay(date);
  }

  function turnPage(direction: number) {
    const nextMonth = monthStart(shiftChooserDate(month, { months: direction }));
    const next = monthStart(selected) === nextMonth
      ? selected : defaultSpendingDay(days, monthWindow(nextMonth, range));
    setFocusedDay(next);
  }

  function stepPeriod(direction: -1 | 1) {
    selectDate(stepSpendingWindow(selected, mode, range, direction));
  }

  function navigateDays(event: { key: string; preventDefault(): void }, date: string, column: number) {
    const step = billCalendarKey(event.key, column);
    if (!step) return;
    event.preventDefault();
    const next = clampDate(shiftChooserDate(date, step), range.start, range.end);
    if (next === date) return;
    setFocusedDay(next);
    setFocusRequest(next);
  }

  const activePeriod = (
    <Text accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite"
      className={`text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50 sm:text-lg ${stacked ? 'text-center' : ''}`}>
      {reportRangeLabel({ start: detailStart, end: detailEnd })}
    </Text>
  );

  return (
    <View className={`gap-4 ${wide ? 'flex-row items-start' : ''}`} onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      <Card className={`min-w-0 gap-3 p-3 sm:p-5 ${wide ? 'flex-[1.4]' : ''} ${stacked ? '!px-[8px]' : ''}`}>
        {oneMonth ? (
          <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">
              {formatMonthLabel(month)}
            </Text>
            <View className="max-w-full gap-0.5">
              <Text className="text-xs text-ink-600 dark:text-ink-300">{monthTotal.label} · {reportRangeLabel(visible)}</Text>
              <Text className="text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50">{monthTotal.amount}</Text>
            </View>
          </View>
        ) : (
          <>
            <View className="flex-row items-center justify-between gap-1.5 web:!gap-[6px]">
              <IconButton name="chevron-back" label="Previous calendar month" disabled={month === monthStart(range.start)}
                onPress={() => turnPage(-1)} className={stepButton} />
              <Text accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite"
                className="min-w-0 flex-1 text-center text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">{formatMonthLabel(month)}</Text>
              <IconButton name="chevron-forward" label="Next calendar month" disabled={month === monthStart(range.end)}
                onPress={() => turnPage(1)} className={stepButton} />
            </View>
            <View className="flex-row flex-wrap items-baseline justify-between gap-x-2 rounded-xl bg-ink-50 px-2.5 py-2 dark:bg-ink-950/70">
              <Text className={`max-w-full ${hint}`}>{monthTotal.label} · {reportRangeLabel(visible)}</Text>
              <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{monthTotal.amount}</Text>
            </View>
          </>
        )}
        <View accessibilityLabel="Spending calendar, Monday through Sunday" role="group" className="gap-1"
          onLayout={({ nativeEvent }) => setGridWidth(nativeEvent.layout.width)}>
          <View aria-hidden className="flex-row gap-0.5 web:!gap-[2px]">
            {weekdays.map((day) => (
              <Text key={day} className="min-w-0 flex-1 text-center text-[11px] font-medium text-ink-600 dark:text-ink-300">
                {readableGridWidth >= 320 ? day : day[0]}
              </Text>
            ))}
          </View>
          {weeks.map((row, index) => (
            <View key={index} className="flex-row gap-0.5 web:!gap-[2px]">
              {row.map((date, column) => {
                if (!date) return <View key={column} className="flex-1" />;
                const available = date >= range.start && date <= range.end;
                const entry = days.get(date);
                const active = selected === date;
                const net = entry?.netCents;
                const inSelectedWeek = mode === 'week' && date >= week.start && date <= week.end;
                const label = `${formatFullDate(date)}${today === date ? ', today' : ''}, ${available ? spokenSpending(entry, currency) : 'outside the report dates'}`;
                const display = net !== undefined ? spendingDisplay(net, currency) : null;
                const tone = active ? display?.credit ? 'bg-sky-700 dark:bg-sky-300' : 'bg-mint-700 dark:bg-mint-300'
                  : available ? cellTone(entry, peak) : '';
                const edge = active && display?.credit ? 'border-sky-600 dark:border-sky-300'
                  : active || inSelectedWeek ? 'border-mint-500 dark:border-mint-400'
                  : display?.credit ? 'border-sky-300 dark:border-sky-700'
                    : entry && (!Number.isSafeInteger(net) || net === 0) ? 'border-ink-300 dark:border-ink-600' : 'border-transparent';
                return (
                  <Pressable key={column} nativeID={`${id}-${date}`} accessibilityRole="button" accessibilityLabel={label}
                    accessibilityState={{ selected: active, disabled: !available }} aria-pressed={active} disabled={!available}
                    onPress={() => selectDate(date)}
                    className={`min-h-[44px] android:min-h-[48px] min-w-0 flex-1 items-center justify-start rounded-lg border py-1 ${showAmounts ? 'px-0.5' : ''} ${tone} ${edge} ${focus}`}
                    {...(web ? {
                      tabIndex: (available && focusedDay === date ? 0 : -1) as 0 | -1,
                      'aria-current': date === today ? 'date' as const : undefined,
                      onFocus: () => setFocusedDay(date),
                      onKeyDown: (event: { key: string; preventDefault(): void }) => navigateDays(event, date, column),
                    } : {})}>
                    <Text numberOfLines={1} adjustsFontSizeToFit style={daySize ? { fontSize: daySize } : undefined}
                      className={`max-w-full text-sm font-semibold tabular-nums ${active ? 'text-white dark:text-ink-950'
                      : available ? 'text-ink-900 dark:text-ink-50' : 'text-ink-500 dark:text-ink-400'}`}>{Number(date.slice(8))}</Text>
                    {showAmounts && display?.valid ? (
                      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}
                        className={`w-full text-center text-[10px] tabular-nums ${active ? 'text-white dark:text-ink-950' : 'text-ink-800 dark:text-ink-100'}`}>
                        {display.amount}
                      </Text>
                    ) : !showAmounts && entry ? (
                      <Text aria-hidden className={`text-[10px] font-semibold leading-3 ${active ? 'text-white dark:text-ink-950' : 'text-ink-700 dark:text-ink-200'}`}>
                        {entry.netCents < 0 ? '+' : '•'}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
        <Text className={hint}>{days.size ? `${isDark ? 'Brighter' : 'Darker'} green means higher spending. Blue + marks a net credit.`
          : 'No posted expenses or credits in these dates.'}</Text>
      </Card>
      <Card className={`min-w-0 overflow-hidden ${wide ? 'flex-1' : ''}`}>
        <View className={`gap-3 p-3 sm:p-5 ${stacked ? 'web:!px-[12px]' : ''}`}>
          <SegmentedControl options={[...windows]} value={mode} onChange={setMode} compact={stacked}
            className={stacked ? 'w-full' : 'w-full max-w-[220px]'} />
          {stacked ? activePeriod : null}
          <View className="flex-row items-center gap-2 web:!gap-[8px]">
            <IconButton name="chevron-back" label={`Previous spending ${mode}`} disabled={detailStart === range.start}
              className={stepButton} onPress={() => stepPeriod(-1)} />
            <View className="min-w-0 flex-1 gap-0.5">
              {stacked ? null : activePeriod}
              <Text className={`${hint} ${stacked ? 'text-center' : ''}`}>{detailRows.length
                ? `${detailRows.length} posted ${detailRows.length === 1 ? 'entry' : 'entries'}` : 'No posted expenses or credits.'}</Text>
            </View>
            <IconButton name="chevron-forward" label={`Next spending ${mode}`} disabled={detailEnd === range.end}
              className={stepButton} onPress={() => stepPeriod(1)} />
          </View>
          {detailRows.length ? (
            <View className={stacked ? 'gap-2' : 'flex-row flex-wrap gap-x-3 gap-y-2'}>
              <View className={stacked ? 'flex-row flex-wrap items-baseline justify-between gap-x-2' : 'min-w-[86px] flex-1 gap-0.5'}>
                <Text className={hint}>{selectionTotal.label}</Text>
                <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{selectionTotal.amount}</Text>
              </View>
              {([['Charges', detail.chargesCents], ['Credits', detail.creditsCents]] as const).map(([label, value]) => (
                <View key={label} className={stacked ? 'flex-row flex-wrap items-baseline justify-between gap-x-2' : 'min-w-[72px] flex-1 gap-0.5'}>
                  <Text className={hint}>{label}</Text>
                  <Money cents={value} currency={currency} size="sm" />
                </View>
              ))}
            </View>
          ) : null}
        </View>
        {detailRows.length ? <SpendingTransactions key={`${detailStart}:${detailEnd}`} transactions={detailRows} showContext currency={currency} /> : null}
      </Card>
    </View>
  );
}
