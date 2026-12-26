import { useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import { formatFullDate, type IsoDate } from '@mintea/core';
import { sampleBills, sampleDate } from '../../lib/sample';
import { BillCalendar } from '../BillCalendar';
import { Button, Card } from '../ui';

const firstMonth = `${sampleDate.slice(0, 7)}-01`;
const lastMonth = `${sampleBills.at(-1)!.date.slice(0, 7)}-01`;
const markerLabels = { due: 'Scheduled', paid: 'Paid' };

export function SampleBillCalendar({ paid, sideBySide, renderBills }: {
  paid: readonly string[];
  sideBySide: boolean;
  renderBills: (bills: typeof sampleBills) => ReactNode;
}) {
  const [month, setMonth] = useState(firstMonth);
  const [day, setDay] = useState<IsoDate | null>(null);
  const agendaHeading = useRef<Text>(null);
  const bills = sampleBills.filter(({ date }) => date.slice(0, 7) === month.slice(0, 7));
  const visibleBills = day ? bills.filter(({ date }) => date === day) : bills;

  function showMonth(next: IsoDate) {
    setMonth(next);
    setDay(null);
  }

  function clearDay() {
    setDay(null);
    requestAnimationFrame(() => {
      if (!agendaHeading.current) return;
      if (Platform.OS === 'web') agendaHeading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(agendaHeading.current, 'focus');
    });
  }

  return (
    <Card className={`overflow-hidden rounded-[22px] ${sideBySide ? 'flex-row items-start' : ''}`}>
      <View className={sideBySide ? 'w-1/2 min-w-0' : 'w-full'}>
        <BillCalendar today={sampleDate} referenceDateLabel="Demo date"
          month={month} earliestMonth={firstMonth} latestMonth={lastMonth}
          selected={day} completeHistory markerLabels={markerLabels}
          events={bills.map(({ date, bill }) => ({ date, tracked: true, status: paid.includes(bill.id) ? 'paid' : 'expected' }))}
          onMonth={showMonth} onSelect={(next) => setDay((current) => current === next ? null : next)}
          onToday={() => showMonth(firstMonth)} />
      </View>
      <View className={`gap-3 px-4 pb-4 pt-3 dark:border-ink-800 ${sideBySide
        ? 'min-w-0 flex-1 self-stretch border-l border-ink-100' : 'w-full border-t border-ink-100'}`}>
        <View className="min-h-9 flex-row flex-wrap items-center justify-between gap-2">
          <Text ref={agendaHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
            accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-semibold text-ink-900 dark:text-ink-100">
            {day ? formatFullDate(day) : 'Bills this month'}
          </Text>
          {day ? <Button label="Show full month" variant="ghost" onPress={clearDay} /> : null}
        </View>
        {visibleBills.length ? renderBills(visibleBills) : (
          <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            No sample bills on this date.
          </Text>
        )}
      </View>
    </Card>
  );
}
