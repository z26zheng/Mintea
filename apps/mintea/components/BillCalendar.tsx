import { useEffect, useId, useState } from 'react';
import { Platform, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { addBillDays, addBillMonths, formatFullDate, formatMonthLabel, type BillEvent, type IsoDate } from '@mintea/core';
import { useTheme } from '../lib/theme';
import { billCalendarFocusDay, billCalendarKey } from './billCalendarView';
import { DecorativeIcon } from './ui';

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const MARKERS = [
  { key: 'due', label: 'Tracked due', active: 'bg-[#B4FADA]', color: 'bg-mint-600 dark:bg-mint-400' },
  { key: 'estimated', label: 'Estimate', active: 'bg-[#C8D1FF]', color: 'bg-[#7A89DE] dark:bg-[#A0AFFF]' },
  { key: 'paid', label: 'Paid or posted', active: 'border-white', color: 'border-ink-500 dark:border-ink-300' },
  { key: 'skipped', label: 'Skipped', active: 'bg-white', color: 'bg-ink-500 dark:bg-ink-300' },
] as const;

type Marker = Record<(typeof MARKERS)[number]['key'], number>;
type CalendarKeyEvent = Pick<KeyboardEvent, 'key' | 'preventDefault' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

function CalendarMarker({ item, selected = false }: { item: (typeof MARKERS)[number]; selected?: boolean }) {
  return <View className={`${item.key === 'paid' ? 'h-1.5 w-1.5 rounded-sm border'
    : item.key === 'skipped' ? 'h-0.5 w-1.5 rounded-full' : 'h-1.5 w-1.5 rounded-full'} ${selected ? item.active : item.color}`} />;
}

function monthStart(date: IsoDate): IsoDate {
  return `${date.slice(0, 7)}-01`;
}

export function BillCalendar({ today, month, earliestMonth, latestMonth, selected, events, completeHistory, onMonth, onSelect, onToday }: {
  today: IsoDate;
  month: IsoDate;
  earliestMonth: IsoDate;
  latestMonth: IsoDate;
  selected: IsoDate | null;
  events: BillEvent[];
  completeHistory: boolean;
  onMonth: (month: IsoDate) => void;
  onSelect: (day: IsoDate) => void;
  onToday: () => void;
}) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const gridId = useId();
  const [keyboardDay, setKeyboardDay] = useState<IsoDate | null>(null);
  const [requestedFocus, setRequestedFocus] = useState<IsoDate | null>(null);
  const nextMonth = addBillMonths(month, 1);
  const firstWeekday = new Date(month + 'T00:00:00Z').getUTCDay();
  const count = Number(addBillDays(nextMonth, -1).slice(8));
  const weeks = Math.ceil((firstWeekday + count) / 7);
  const focusDay = billCalendarFocusDay(month, today, selected, keyboardDay);
  const markers = new Map<IsoDate, Marker>();
  const markerLabel = (item: (typeof MARKERS)[number]) => item.key === 'due' && !completeHistory ? 'Scheduled' : item.label;
  for (const event of events) {
    const marker = markers.get(event.date) ?? { due: 0, estimated: 0, paid: 0, skipped: 0 };
    if (event.status === 'posted' || event.status === 'paid') marker.paid += 1;
    else if (event.status === 'skipped') marker.skipped += 1;
    else if (event.bill.plan) marker.due += 1;
    else marker.estimated += 1;
    markers.set(event.date, marker);
  }

  useEffect(() => {
    if (Platform.OS !== 'web' || !requestedFocus || monthStart(requestedFocus) !== month) return;
    const target = document.getElementById(`${gridId}-${requestedFocus}`);
    target?.focus({ preventScroll: true });
    if (target && document.activeElement === target) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    setRequestedFocus(null);
  }, [gridId, month, requestedFocus]);

  function moveFocus(event: CalendarKeyEvent, date: IsoDate) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = billCalendarKey(event.key, new Date(date + 'T00:00:00Z').getUTCDay());
    if (!step) return;
    event.preventDefault();
    const next = step.months === undefined ? addBillDays(date, step.days) : addBillMonths(date, step.months);
    const targetMonth = monthStart(next);
    if (targetMonth !== month && (targetMonth < earliestMonth || targetMonth > latestMonth)) return;
    setKeyboardDay(next);
    setRequestedFocus(next);
    if (targetMonth !== month) onMonth(targetMonth);
  }

  const navButton = `h-11 w-11 items-center justify-center rounded-xl border border-ink-200 bg-white hover:bg-ink-100 disabled:opacity-40 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 ${FOCUS}`;
  return (
    <View role="group" accessibilityLabel="Bill calendar" className="gap-3 px-2.5 pb-4 pt-4 sm:px-4">
      <View className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
        <Text accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite"
          className="min-w-0 max-w-full grow text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-100"
          style={{ flexBasis: 150 * Math.max(1, fontScale) }}>
          {formatMonthLabel(month)}
        </Text>
        <View className="max-w-full flex-row flex-wrap items-center gap-1">
          <Pressable accessibilityRole="button" accessibilityLabel="Go to today" onPress={() => { setKeyboardDay(null); onToday(); }}
            className={`min-h-11 shrink justify-center rounded-xl px-2.5 hover:bg-mint-50 dark:hover:bg-mint-950 ${FOCUS}`}>
            <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">Today</Text>
          </Pressable>
          <View className="flex-row gap-1">
            <Pressable accessibilityRole="button" accessibilityLabel="Previous month" disabled={month <= earliestMonth}
              onPress={() => onMonth(addBillMonths(month, -1))} className={navButton}>
              <DecorativeIcon name="chevron-back" size={17} color={colors.text} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Next month" disabled={month < earliestMonth || month >= latestMonth}
              onPress={() => onMonth(nextMonth)} className={navButton}>
              <DecorativeIcon name="chevron-forward" size={17} color={colors.text} />
            </Pressable>
          </View>
        </View>
      </View>

      <View className="flex-row" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {WEEKDAYS.map((day) => (
          <Text key={day} numberOfLines={1} className="min-w-0 flex-1 text-center text-[11px] font-medium text-ink-600 dark:text-ink-400">{day}</Text>
        ))}
      </View>
      <View className="gap-0.5">
        {Array.from({ length: weeks }, (_, week) => (
          <View key={week} className="flex-row">
            {WEEKDAYS.map((weekday, weekdayIndex) => {
              const offset = week * 7 + weekdayIndex - firstWeekday;
              if (offset < 0 || offset >= count) return <View key={weekday} className="flex-1" />;
              const day = addBillDays(month, offset);
              const marker = markers.get(day);
              const isToday = today === day;
              const isSelected = selected === day;
              const web = Platform.OS === 'web' ? {
                tabIndex: (focusDay === day ? 0 : -1) as 0 | -1,
                onFocus: () => setKeyboardDay(day),
                onKeyDown: (event: CalendarKeyEvent) => moveFocus(event, day),
                'aria-current': isToday ? 'date' as const : undefined,
              } : {};
              return (
                <Pressable key={day} nativeID={`${gridId}-${day}`} {...web}
                  accessibilityRole="button" accessibilityState={{ selected: isSelected }} aria-pressed={isSelected}
                  accessibilityLabel={[formatFullDate(day), isToday ? 'Today' : null,
                    ...MARKERS.flatMap((item) => marker?.[item.key] ? [`${marker[item.key]} ${markerLabel(item).toLowerCase()}`] : [])]
                    .filter(Boolean).join(', ')}
                  onPress={() => onSelect(day)}
                  className={`min-h-11 min-w-0 flex-1 items-center justify-center gap-1 rounded-[10px] ${FOCUS} ${isSelected
                    ? 'bg-[#0A4937] dark:border dark:border-mint-500 dark:bg-[#164E3B]'
                    : isToday ? 'border border-mint-300 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                      : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}>
                  <Text numberOfLines={1} className={`text-sm tabular-nums ${isSelected ? 'font-semibold text-white'
                    : isToday ? 'font-bold text-mint-800 dark:text-mint-200' : 'text-ink-800 dark:text-ink-100'}`}>
                    {Number(day.slice(8))}
                  </Text>
                  <View className="h-1.5 flex-row items-center gap-0.5" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    {MARKERS.map((item) => marker?.[item.key] ? <CalendarMarker key={item.key} item={item} selected={isSelected} /> : null)}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
      <View className="flex-row flex-wrap justify-center gap-x-4 gap-y-1 px-1">
        {MARKERS.map((item) => (
          <View key={item.key} className="flex-row items-center gap-1.5">
            <CalendarMarker item={item} />
            <Text className="text-xs text-ink-600 dark:text-ink-400">{markerLabel(item)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
