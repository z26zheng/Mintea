import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney, formatShortDate, type BillEvent, type DateRange } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { LeafContours } from '../overview/MonthlyCards';
import { SpendingTransactions } from '../SpendingTransactions';
import { Button, Card, DecorativeIcon, IconBadge, Money } from '../ui';
import type { weeklyActivity, weeklyBills } from './reviewData';
import type { WeeklyComparisonStatus } from './useWeeklyReview';

type Activity = Extract<ReturnType<typeof weeklyActivity>, { kind: 'ready' }>;
type Bills = NonNullable<ReturnType<typeof weeklyBills>>;
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const title = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const currencyText = 'font-semibold tabular-nums text-white web:[overflow-wrap:anywhere]';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const reviewAmount = (cents: number | null, currency: string) => cents === null ? 'Unavailable' : formatMoney(cents, { currency });

export function reviewDateLabel(range: DateRange) {
  const firstYear = range.start.slice(0, 4);
  const lastYear = range.end.slice(0, 4);
  const start = firstYear === lastYear ? formatShortDate(range.start) : `${formatShortDate(range.start)}, ${firstYear}`;
  return `${start} – ${formatShortDate(range.end)}, ${lastYear}`;
}

function FlowMeasure({ label, current, previous, compare, maximum, currency }: {
  label: string;
  current: number | null;
  previous: number | null;
  compare: boolean;
  maximum: number | null;
  currency: string;
}) {
  return (
    <View className="min-w-[112px] flex-1 gap-1.5">
      <Text className="text-sm font-medium text-mint-100">{label}</Text>
      <Text className={`${currencyText} text-lg sm:text-2xl`}>{reviewAmount(current, currency)}</Text>
      {maximum !== null && current !== null ? (
        <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="gap-1">
          <View className="h-1.5 overflow-hidden rounded-full bg-white/15"><View className="h-full rounded-full bg-[#A2EBC5]" style={{ width: `${current / maximum * 100}%` }} /></View>
          {compare && previous !== null ? <View className="h-1.5 overflow-hidden rounded-full bg-white/15"><View className="h-full rounded-full bg-[#A9B6FF]" style={{ width: `${previous / maximum * 100}%` }} /></View> : null}
        </View>
      ) : null}
      {compare ? <Text className="text-xs leading-5 text-mint-100">Prior {reviewAmount(previous, currency)}</Text> : null}
    </View>
  );
}

export function WeeklyFlow({ model, currency, currentRange, previousRange, comparison, retryComparison, openReport }: {
  model: Activity;
  currency: string;
  currentRange: DateRange;
  previousRange: DateRange;
  comparison: WeeklyComparisonStatus;
  retryComparison: () => void;
  openReport: () => void;
}) {
  const { current, previous, compare } = model;
  const net = reviewAmount(current.netCents, currency);
  const amounts = [current.inflowCents, current.outflowCents, ...(compare && previous ? [previous.inflowCents, previous.outflowCents] : [])];
  const maximum = amounts.some((amount) => amount === null) ? null : amounts.reduce<number>((max, amount) => Math.max(max, amount ?? 0), 1);
  return (
    <View className="gap-3 overflow-hidden rounded-[22px] bg-[#0A4937] p-4 dark:bg-[#104734] sm:gap-4 sm:p-6">
      <LeafContours />
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-mint-100">Net cash flow</Text>
        <Text className={`${currencyText} tracking-tight ${net.length > 15 ? 'text-lg sm:text-2xl' : 'text-3xl sm:text-[39px] sm:leading-[46px]'}`}>
          {net}
        </Text>
        <View className="flex-row flex-wrap items-center justify-between gap-x-3">
          <Text className="min-w-0 max-w-full shrink text-sm leading-5 text-mint-100">{reviewDateLabel(currentRange)} · {currency}</Text>
          <Pressable accessibilityRole="button" onPress={openReport} className="min-h-[44px] min-w-[44px] max-w-full flex-row items-center gap-2 rounded-lg px-2 py-1 hover:bg-white/10 active:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-300 android:min-h-[48px]">
            <Text className="min-w-0 shrink text-sm font-semibold text-mint-100 web:[overflow-wrap:anywhere]">Open latest 7 days in Reports</Text>
            <DecorativeIcon name="arrow-forward" size={15} color="#A2EBC5" />
          </Pressable>
        </View>
      </View>
      <View className="flex-row flex-wrap gap-x-4 gap-y-3 border-t border-white/20 pt-3 sm:gap-x-7 sm:pt-4">
        <FlowMeasure label="Money in" current={current.inflowCents} previous={previous?.inflowCents ?? null} compare={compare} maximum={maximum} currency={currency} />
        <FlowMeasure label="Money out" current={current.outflowCents} previous={previous?.outflowCents ?? null} compare={compare} maximum={maximum} currency={currency} />
      </View>
      {!current.entries.length ? <Text className="text-sm text-mint-100">No posted money movement in the latest seven days.</Text> : null}
      <View className="flex-row flex-wrap items-center justify-between gap-x-4">
        <View className="min-w-[160px] flex-1 gap-0.5">
          <Text className="text-xs leading-5 text-mint-100">Prior 7 days · {reviewDateLabel(previousRange)}</Text>
          {compare && previous ? <Text className={`${currencyText} text-sm`}>{previous.netCents === null ? 'Net flow unavailable' : `${reviewAmount(previous.netCents, currency)} net`}</Text>
            : <Text accessibilityLiveRegion="polite" className="text-sm text-mint-100">
              {comparison === 'loading' ? 'Checking prior activity…'
                : comparison === 'partial' ? 'Too much prior activity for a complete comparison.'
                  : previous ? 'No prior posted movement' : 'Prior amounts unavailable'}
            </Text>}
          {compare && previous && previous.entries.length < 3 ? (
            <Text className="text-xs text-mint-100">{previous.entries.length} posted {previous.entries.length === 1 ? 'entry' : 'entries'}</Text>
          ) : null}
        </View>
        {comparison === 'unavailable' ? (
          <Pressable accessibilityRole="button" onPress={retryComparison}
            className="min-h-11 justify-center self-start rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-300">
            <Text className="text-sm font-semibold text-mint-100">Retry prior activity</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function CategoryChanges({ model, currency, expanded, setExpanded, idFor, registerEvidence, openTransaction }: {
  model: Activity;
  currency: string;
  expanded: string | null;
  setExpanded: (value: string | null) => void;
  idFor: (key: string) => string;
  registerEvidence: (key: string, control: View | null) => void;
  openTransaction: (id: string, key?: string, fallbackKey?: string) => void;
}) {
  const { colors } = useTheme();
  return (
    <Card className="overflow-hidden rounded-[22px]">
      <View className="gap-1 px-4 pb-3 pt-4 sm:px-5 sm:pt-5">
        <Text accessibilityRole="header" aria-level={2} className={title}>{model.compare ? 'Biggest spending changes' : 'Spending by category'}</Text>
        <Text className={detail}>{model.compare ? 'Net spending compared with the prior seven days.' : 'Net spending in the latest seven days.'}</Text>
      </View>
      {!model.categories.length ? (
        <Text className={`px-4 pb-4 sm:px-5 ${detail}`}>{model.compare ? 'No category spending changed.' : 'No posted category spending in these dates.'}</Text>
      ) : model.categories.map((row) => {
        const open = expanded === row.id;
        const amount = model.compare ? row.changeCents : row.currentCents;
        const magnitude = amount === null ? null : Math.abs(amount);
        const label = model.compare ? row.decreasing ? 'Less net spending' : 'More net spending' : row.decreasing ? 'Net credit' : 'Net spending';
        const key = `category:${row.id}`;
        const openEntry = (id: string, entryKey?: string) => openTransaction(id, entryKey, key);
        return (
          <View key={row.id} className="border-t border-ink-100 dark:border-ink-800">
            <Pressable ref={(control) => { registerEvidence(key, control); }}
              nativeID={idFor(key)} accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }}
              accessibilityLabel={`${row.label}, ${label}, ${reviewAmount(magnitude, currency)}`}
              onPress={() => setExpanded(open ? null : row.id)}
              className={`min-h-14 flex-row items-center gap-3 px-4 py-3 hover:bg-ink-50 dark:hover:bg-ink-800 sm:px-5 ${focus}`}>
              <View className="min-w-0 flex-1">
                <Text className="text-sm font-semibold leading-5 text-ink-900 dark:text-ink-50">{row.label}</Text>
                <Text className="mt-0.5 text-xs leading-5 text-ink-600 dark:text-ink-300">{label}</Text>
              </View>
              <View className="max-w-[46%]"><Money cents={magnitude} currency={currency} size="sm" /></View>
              <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
            </Pressable>
            {open ? (
              <View className="gap-2 bg-ink-50 px-3 py-3 dark:bg-ink-950 sm:px-4">
                <Text className="px-2 text-sm font-semibold text-ink-900 dark:text-ink-50">Latest 7 days · {reviewAmount(row.currentCents, currency)}</Text>
                {row.currentRows.length ? <SpendingTransactions transactions={row.currentRows} openTransaction={openEntry}
                  evidence={{ scope: `${key}:current`, idFor, register: registerEvidence }} /> : <Text className={`px-2 ${detail}`}>No entries in this period.</Text>}
                {model.compare ? (
                  <>
                    <Text className="mt-1 px-2 text-sm font-semibold text-ink-900 dark:text-ink-50">Prior 7 days · {reviewAmount(row.previousCents, currency)}</Text>
                    {row.previousRows.length ? <SpendingTransactions transactions={row.previousRows} openTransaction={openEntry}
                      evidence={{ scope: `${key}:prior`, idFor, register: registerEvidence }} /> : <Text className={`px-2 ${detail}`}>No entries in the prior period.</Text>}
                  </>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </Card>
  );
}

export function MajorMovements({ model, idFor, registerEvidence, openTransaction }: {
  model: Activity;
  idFor: (key: string) => string;
  registerEvidence: (key: string, control: View | Text | null) => void;
  openTransaction: (id: string, key?: string, fallbackKey?: string) => void;
}) {
  const key = 'movements';
  const openEntry = (id: string, entryKey?: string) => openTransaction(id, entryKey, key);
  return (
    <Card className="gap-3 rounded-[22px] p-4 sm:p-5">
      <Text ref={(control) => { registerEvidence(key, control); }} nativeID={idFor(key)} tabIndex={-1}
        accessibilityRole="header" aria-level={2} className={title}>Largest movements</Text>
      <View className="gap-4 md:flex-row md:items-start">
        {([{ label: 'Money in', rows: model.incoming }, { label: 'Money out', rows: model.outgoing }]).map(({ label, rows }) => (
          <View key={label} className="min-w-0 gap-1.5 md:flex-1">
            <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
            {rows.length ? <SpendingTransactions transactions={rows} openTransaction={openEntry}
              evidence={{ scope: key, idFor, register: registerEvidence }} /> : <Text className={detail}>No posted entries in this period.</Text>}
          </View>
        ))}
      </View>
    </Card>
  );
}

const BILLS_PER_PAGE = 5;
const billOccurrenceKey = ({ bill, nominalDate }: BillEvent) => `${bill.id}:${nominalDate}`;

export function UpcomingBills({ model, range, currency, openBills }: { model: Bills; range: DateRange; currency: string; openBills: (event?: BillEvent) => void }) {
  const [limit, setLimit] = useState(BILLS_PER_PAGE);
  const focusAddedBill = useInlineFocus();
  const nextBill = model.events[limit];
  const more = model.events.length - limit;
  return (
    <Card className="gap-3 rounded-[22px] p-4 sm:p-5">
      <View className="flex-row items-start gap-3">
        <IconBadge name="calendar-outline" size={42} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text accessibilityRole="header" aria-level={2} className={title}>Bills due in the next 7 days</Text>
          <Text className={detail}>{reviewDateLabel(range)} · {currency}</Text>
        </View>
      </View>
      {model.events.length ? (
        <>
          <View className="flex-row flex-wrap gap-x-4 gap-y-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
            <View className="min-w-[92px] flex-1 gap-0.5">
              <Text className={detail}>Tracked due</Text>
              <Money cents={model.trackedCents} currency={currency} />
            </View>
            {model.possibleCents > 0 ? <View className="min-w-[92px] flex-1 gap-0.5">
              <Text className={detail}>Check scheduled payments</Text>
              <Money cents={model.possibleCents} currency={currency} />
            </View> : null}
            {model.estimatedCents > 0 ? <View className="min-w-[92px] flex-1 gap-0.5">
              <Text className={detail}>Estimated</Text>
              <Money cents={model.estimatedCents} currency={currency} />
            </View> : null}
          </View>
          <View>
            {model.events.slice(0, limit).map((event) => {
              const key = billOccurrenceKey(event);
              const date = formatFullDate(event.date);
              const status = event.hasPossibleMatch ? 'Possible payment' : event.bill.plan ? 'Tracked'
                : event.hasPossibleScheduleOverlap ? 'Estimated · Possible overlap' : 'Estimated';
              return (
                <Pressable key={key} ref={focusAddedBill.target(key)} accessibilityRole="button"
                  accessibilityLabel={`Review ${event.bill.name} on ${date}, ${status}, ${event.hasPossibleMatch ? 'scheduled ' : ''}${formatMoney(event.amountCents, { currency })}`}
                  onPress={() => openBills(event)}
                  className={`min-h-11 flex-row items-center gap-2 rounded-lg border-b border-ink-100 px-1 py-3 dark:border-ink-800 ${focus}`}>
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text className="text-sm font-semibold leading-5 text-ink-900 dark:text-ink-50">{event.bill.name}</Text>
                    <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{date} · {status}</Text>
                  </View>
                  <View className="max-w-[47%]"><Money cents={event.amountCents} currency={currency} size="sm" /></View>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : <Text className={detail}>No expected bills in this currency for these dates.</Text>}
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Button label="Open bill calendar" variant="secondary" onPress={() => openBills()} />
        {nextBill ? <Button label={`Show ${Math.min(more, BILLS_PER_PAGE)} more ${more === 1 ? 'bill' : 'bills'}`} variant="ghost"
          onPress={() => {
            focusAddedBill.request(billOccurrenceKey(nextBill));
            setLimit(limit + BILLS_PER_PAGE);
          }} /> : null}
      </View>
    </Card>
  );
}
