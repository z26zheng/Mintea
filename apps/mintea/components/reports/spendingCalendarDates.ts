import type { DateRange, ReportSpendingDay } from '@mintea/core';
import { calendarMonth, clampDate, shiftChooserDate } from '../dateChooser';

export function spendingCalendarGrid(month: string) {
  const { firstWeekday, days } = calendarMonth(month);
  const offset = (firstWeekday + 6) % 7;
  const count = Math.ceil((offset + days) / 7);
  return Array.from({ length: count }, (_, week) =>
    Array.from({ length: 7 }, (_, column) => {
      const date = week * 7 + column - offset + 1;
      return date < 1 || date > days ? null : `${month.slice(0, 7)}-${String(date).padStart(2, '0')}`;
    }),
  );
}

export function spendingCalendarWeek(date: string, range: DateRange): DateRange {
  const mondayIndex = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = shiftChooserDate(date, { days: -mondayIndex });
  const sunday = shiftChooserDate(date, { days: 6 - mondayIndex });
  return {
    start: monday < range.start ? range.start : monday,
    end: sunday > range.end ? range.end : sunday,
  };
}

export function stepSpendingWindow(date: string, mode: 'day' | 'week', range: DateRange, direction: -1 | 1) {
  const span = mode === 'week' ? spendingCalendarWeek(date, range) : { start: date, end: date };
  return clampDate(shiftChooserDate(direction < 0 ? span.start : span.end, { days: direction }), range.start, range.end);
}

export function spendingWindowRows(days: ReadonlyMap<string, ReportSpendingDay>, range: DateRange) {
  return [...days.keys()].filter((date) => date >= range.start && date <= range.end).sort().reverse()
    .flatMap((date) => days.get(date)!.transactions);
}

export function defaultSpendingDay(days: ReadonlyMap<string, ReportSpendingDay>, range: DateRange) {
  let latest = '';
  for (const date of days.keys()) {
    if (date >= range.start && date <= range.end && date > latest) latest = date;
  }
  return latest || range.end;
}
