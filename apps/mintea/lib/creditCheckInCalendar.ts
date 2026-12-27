export const creditCheckInTitle = 'Personal check-in';

function calendarDay(value: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

export function firstCheckInDay(today: string) {
  const date = calendarDay(today);
  if (!date || today === '9999-12-31') return null;
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export function nextMonthCheckInDay(today: string) {
  const date = calendarDay(today);
  if (!date) return null;
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 1);
  if (date.getUTCFullYear() > 9999) return firstCheckInDay(today);
  const last = new Date(date);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

export function isFutureCheckInDay(day: string, today: string) {
  return Boolean(calendarDay(today) && calendarDay(day) && day > today);
}

/** A DATE event with no DTEND has a duration of one day in iCalendar. */
export function creditCheckInCalendar(day: string, today: string, uid: string, now: Date) {
  if (!isFutureCheckInDay(day, today) || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(uid) ||
      !Number.isFinite(now.getTime()) || now.getUTCFullYear() < 1 || now.getUTCFullYear() > 9999) {
    throw new Error('Could not prepare the check-in date. Review the date and try again.');
  }
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mintea//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + stamp,
    'DTSTART;VALUE=DATE:' + day.replaceAll('-', ''),
    'SUMMARY:' + creditCheckInTitle,
    'CLASS:PRIVATE',
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
