import { useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import { addBillDays, formatFullDate, formatMoney, formatMonthLabel, formatShortDate, type IsoDate } from '@mintea/core';
import { sampleBills, sampleDate } from '../../lib/sample';
import { BillCalendar } from '../BillCalendar';
import { Button, Card } from '../ui';

const firstMonth = `${sampleDate.slice(0, 7)}-01`;
const lastMonth = `${sampleBills.at(-1)!.date.slice(0, 7)}-01`;
const markerLabels = { due: 'Scheduled', paid: 'Paid' };
const dateRange = `${formatShortDate(sampleDate)} – ${formatShortDate(addBillDays(sampleDate, 29))}`;
const months = [...new Set(sampleBills.map(({ date }) => `${date.slice(0, 7)}-01`))].map((start) => ({
  start, entries: sampleBills.filter(({ date }) => date.slice(0, 7) === start.slice(0, 7)),
}));

export function SampleBillCalendar({ paid, sideBySide, renderBills }: {
  paid: readonly string[];
  sideBySide: boolean;
  renderBills: (bills: typeof sampleBills) => ReactNode;
}) {
  // The 30-day amount includes both sides of the month boundary. Show the
  // entire agenda until a reader chooses a calendar month or a single day.
  const [filter, setFilter] = useState<IsoDate | null>(null);
  const [day, setDay] = useState<IsoDate | null>(null);
  const month = filter ?? firstMonth;
  const agendaHeading = useRef<Text>(null);
  const bills = months.find(({ start }) => start === month)?.entries ?? [];
  const visibleBills = day ? bills.filter(({ date }) => date === day) : bills;

  function showMonth(next: IsoDate | null) {
    setFilter(next);
    setDay(null);
  }

  function focusAgenda() {
    requestAnimationFrame(() => {
      if (!agendaHeading.current) return;
      if (Platform.OS === 'web') agendaHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(agendaHeading.current, 'focus');
    });
  }

  const calendar = (
    <BillCalendar today={sampleDate} referenceDateLabel="Demo date"
      month={month} earliestMonth={firstMonth} latestMonth={lastMonth}
      selected={day} completeHistory markerLabels={markerLabels}
      events={bills.map(({ date, bill }) => ({ date, tracked: true, status: paid.includes(bill.id) ? 'paid' : 'expected' }))}
      onMonth={showMonth} onSelect={(next) => {
        setFilter(month);
        setDay((current) => current === next ? null : next);
      }}
      onToday={() => showMonth(firstMonth)} />
  );

  return (
    <Card className={`overflow-hidden rounded-[22px] ${sideBySide ? 'flex-row items-start' : ''}`}>
      {sideBySide ? <View className="w-1/2 min-w-0">{calendar}</View> : null}
      <View className={sideBySide ? 'min-w-0 flex-1 self-stretch border-l border-ink-100 dark:border-ink-800' : 'w-full'}>
        {sideBySide && !filter ? null : (
          <View className="flex-row flex-wrap items-center justify-between gap-x-2 px-4 pt-2">
            <Text accessibilityRole={filter ? undefined : 'header'} aria-level={filter ? undefined : 2}
              className="max-w-full text-sm font-semibold tabular-nums text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">{dateRange}</Text>
            <Button variant="ghost" className="!px-1.5" label={filter ? 'Show 30 days' : 'View calendar'}
              expanded={sideBySide ? undefined : !!filter} onPress={() => {
                showMonth(filter ? null : firstMonth);
                if (sideBySide) focusAgenda();
              }} />
          </View>
        )}
        {!sideBySide && filter ? calendar : null}
        <View className="gap-4 px-4 pb-4 pt-3">
          {sideBySide || filter ? (
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text ref={agendaHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
                accessibilityLiveRegion="polite" aria-live="polite" className="max-w-full text-base font-semibold text-ink-900 dark:text-ink-100">
                {day ? formatFullDate(day) : filter ? 'Bills this month' : 'Next 30 days'}
              </Text>
              {day ? <Button label="Show full month" variant="ghost" onPress={() => { setDay(null); focusAgenda(); }} />
                : !filter ? <Text className="text-sm tabular-nums text-ink-600 dark:text-ink-300">{dateRange}</Text> : null}
            </View>
          ) : null}
          {!filter ? months.map(({ start, entries }) => {
            const remaining = entries.reduce((sum, entry) => paid.includes(entry.bill.id) ? sum : sum + entry.amountCents, 0);
            return (
              <View key={start} className="gap-3">
                <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-700 dark:text-ink-200">
                    {formatMonthLabel(start)}
                  </Text>
                  <Text className="max-w-full text-sm font-medium tabular-nums text-mint-800 dark:text-mint-200">
                    {remaining ? `${formatMoney(remaining)} left` : 'All paid'}
                  </Text>
                </View>
                {renderBills(entries)}
              </View>
            );
          }) : visibleBills.length ? renderBills(visibleBills) : (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              No sample bills on this date.
            </Text>
          )}
        </View>
      </View>
    </Card>
  );
}
