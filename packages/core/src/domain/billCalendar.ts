import type { BillEvent } from './recurring';

/** Use the displayed due date, including a reschedule, in a half-open range. */
export function calendarReminders(events: BillEvent[], start: string, endExclusive: string): BillEvent[] {
  return events.filter((event) => {
    const plan = event.bill.plan;
    return plan?.state === 'tracked' && event.status === 'expected' && !event.paymentId
      && event.date >= start && event.date < endExclusive
      && (!plan.cancellation_effective_date ||
        (event.date < plan.cancellation_effective_date && event.nominalDate < plan.cancellation_effective_date));
  });
}

function calendarText(value: string) {
  return value.replace(/[\\,;]/g, '\\$&')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[\u0000-\u001f\u007f]/g, '');
}

/** RFC 5545 counts octets, so fold without splitting a multibyte character. */
function foldedLine(line: string): string {
  let result = '';
  let bytes = 0;
  for (const character of line) {
    const point = character.codePointAt(0)!;
    const width = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes + width > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += character;
    bytes += width;
  }
  return result;
}

/** A download of explicitly tracked, unpaid dates. It does not schedule notifications. */
export function billCalendarFile(events: BillEvent[], now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mintea//Bill reminders//EN', 'CALSCALE:GREGORIAN',
  ];
  for (const event of events) {
    if (event.status !== 'expected' || event.bill.plan?.state !== 'tracked') continue;
    const due = event.date.replaceAll('-', '');
    const key = event.bill.id.replace(/[^A-Za-z0-9_-]/g, '');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${key}-${event.nominalDate.replaceAll('-', '')}@mintea.app`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${due}`,
      `SUMMARY:${calendarText(event.bill.name)} due`,
      'DESCRIPTION:Payment date tracked in Mintea.',
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P1D', 'DESCRIPTION:Bill due tomorrow', 'END:VALARM',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldedLine).join('\r\n') + '\r\n';
}
