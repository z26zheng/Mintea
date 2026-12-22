import type { DateRange } from '@mintea/core';

const DAY_MS = 86_400_000;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthNames = MONTHS.flatMap((month) => month.length === 3 ? [month] : [month, month.slice(0, 3)]).concat('sept').join('|');
const monthName = `(?:${monthNames})\\.?`;
const dayNumber = '\\d{1,2}(?:st|nd|rd|th)?';
const optionalYear = '(?:(?:, *| )(\\d{4}))?';
const monthFirst = `(${monthName}) (${dayNumber})${optionalYear}`;
const dayFirst = `(${dayNumber}) (${monthName})${optionalYear}`;
const monthFirstDay = new RegExp(`^${monthFirst}$`);
const dayFirstDay = new RegExp(`^${dayFirst}$`);
const dateText = `(?:\\d{4}-\\d{2}-\\d{2}|${monthName} ${dayNumber}(?:(?:, *| )\\d{4})?|${dayNumber} ${monthName}(?:(?:, *| )\\d{4})?)`;
const explicitRange = new RegExp(`\\s+(from|between) (${dateText}) (to|through|and) (${dateText}|${dayNumber})$`);
const explicitDay = new RegExp(`\\s+on (${dateText})$`);
const explicitMonth = new RegExp(`\\s+(?:in|during|for) (${monthName}) (\\d{4})$`);
const dateClause = new RegExp(`\\s+(?:on|from|between|since|until|before|after|in|during|for) (?:${monthName} \\d|\\d{1,4}[-/]\\d|\\d{1,2} ${monthName}(?:\\s|$))`);
const bareMonth = new RegExp(`\\s+(?:in|during) ${monthName}$`);
const unsupportedPeriod = /\s+(?:tomorrow|(?:last|this|next|past) (?:\d+ |[a-z]+ )?(?:days?|weeks?|months?|quarters?|years?|weekends?))$/;
const ambiguousWeekday = /\s+(?:on|since|until|after|before) (?:(?:last|this|next) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|the weekend)$/;

type DateIssue = 'invalid' | 'future' | 'ambiguous-year' | 'unverified-year' | 'missing-today' | 'unsupported';
export type AskDateSuffix = { startAt: number } & ({ range: DateRange } | { range: null; issue: DateIssue });
export type AskComparisonSuffix = { startAt: number } & (
  | { basis: 'previous' }
  | { basis: 'calendar-month' | 'elapsed-month' | 'explicit'; range: DateRange }
  | { issue: DateIssue }
);
type CalendarDay = { year?: number; month: number; day: number };

function isDate(value: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function completedAskRange(window: DateRange, today: string | undefined): DateRange | null {
  if (!today || !isDate(today)) return null;
  return { start: window.start, end: window.end < today ? window.end : shift(today, -1) };
}

function monthNumber(name: string) {
  return MONTHS.findIndex((month) => month.startsWith(name.slice(0, 3))) + 1;
}

function calendarDay(text: string, inheritedMonth?: number): CalendarDay | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const named = monthFirstDay.exec(text);
  if (named) return { year: named[3] ? Number(named[3]) : undefined, month: monthNumber(named[1]!), day: parseInt(named[2]!, 10) };
  const reversed = dayFirstDay.exec(text);
  if (reversed) return { year: reversed[3] ? Number(reversed[3]) : undefined, month: monthNumber(reversed[2]!), day: parseInt(reversed[1]!, 10) };
  return inheritedMonth ? { month: inheritedMonth, day: parseInt(text, 10) } : null;
}

function isoDay({ year: explicitYear, month, day }: CalendarDay, year: number) {
  return `${String(explicitYear ?? year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function coversAskDates(window: DateRange, range: DateRange) {
  return window.start <= range.start && range.end <= window.end;
}

function resolveCalendarDays(start: CalendarDay, end: CalendarDay, startAt: number, today: string, windows: readonly DateRange[]): AskDateSuffix {
  const knownYear = start.year ?? end.year;
  const rangeFor = (year: number) => ({ start: isoDay(start, year), end: isoDay(end, year) });
  const sample = rangeFor(knownYear ?? 2000); // A leap year distinguishes possible dates from invalid month/day combinations.
  if (!isDate(sample.start) || !isDate(sample.end)) return { startAt, range: null, issue: 'invalid' };
  if (sample.start > sample.end) return { startAt, range: null, issue: start.year === undefined || end.year === undefined ? 'ambiguous-year' : 'invalid' };
  if (knownYear !== undefined) return sample.end <= today ? { startAt, range: sample } : { startAt, range: null, issue: 'future' };

  const candidates = new Map<string, DateRange>();
  for (const window of windows) {
    if (!isDate(window.start) || !isDate(window.end)) continue;
    for (let year = Number(window.start.slice(0, 4)); year <= Number(window.end.slice(0, 4)); year++) {
      const range = rangeFor(year);
      if (range.end <= today && coversAskDates(window, range) && isDate(range.start) && isDate(range.end)) candidates.set(range.start, range);
      if (candidates.size > 1) return { startAt, range: null, issue: 'ambiguous-year' };
    }
  }
  const range = candidates.values().next().value;
  return range ? { startAt, range } : { startAt, range: null, issue: 'unverified-year' };
}

/** Recognize date intent in unsupported forms without treating a name ending in a month as a date. */
export function hasOtherAskDates(question: string, hasEntity: boolean) {
  const unquoted = question.replace(/"[^"]*"|(?:^|\s)'[^']*'(?=\s|$)/g, '');
  return dateClause.test(unquoted) || unsupportedPeriod.test(unquoted) || ambiguousWeekday.test(unquoted) || (!hasEntity && bareMonth.test(unquoted));
}

export function askDateSuffix(question: string, today: string | undefined, windows: readonly DateRange[] = []): AskDateSuffix | null {
  const exact = explicitRange.exec(question);
  const single = explicitDay.exec(question);
  const day = /\s+(?:on )?(today|yesterday)$/.exec(question);
  const rolling = /\s+(?:(?:in|over|during|for) )?(?:the )?(?:last|past) (\d{1,2}|seven|thirty) days$/.exec(question);
  const week = /\s+(?:(?:in|over|during|for) )?(the )?(last|this) week$/.exec(question);
  const month = explicitMonth.exec(question);
  const lastMonth = /\s+(?:(?:in|during|for) )?last month$/.exec(question);
  const thisMonth = /\s+(?:(?:in|during|for) )?this month$/.exec(question);
  const match = exact ?? single ?? day ?? rolling ?? week ?? month ?? lastMonth ?? thisMonth;
  if (!match) return null;
  const startAt = match.index;
  if (!today || !isDate(today)) return { startAt, range: null, issue: 'missing-today' };

  let range: DateRange;
  if (exact || single) {
    const start = calendarDay(exact?.[2] ?? single![1]!);
    const end = exact ? calendarDay(exact[4]!, start?.month) : start;
    if (!start || !end || (exact && (exact[1] === 'between') !== (exact[3] === 'and'))) return { startAt, range: null, issue: 'invalid' };
    return resolveCalendarDays(start, end, startAt, today, windows);
  } else if (day) {
    const date = day[1] === 'yesterday' ? shift(today, -1) : today;
    range = { start: date, end: date };
  } else if (rolling) {
    const days = rolling[1] === 'seven' ? 7 : rolling[1] === 'thirty' ? 30 : Number(rolling[1]);
    if (days < 1 || days > 90) return { startAt, range: null, issue: 'unsupported' };
    range = { start: shift(today, 1 - days), end: today };
  } else if (week) {
    if (week[1]) return { startAt, range: null, issue: 'unsupported' };
    const daysSinceMonday = (new Date(today).getUTCDay() + 6) % 7;
    const last = week[2] === 'last';
    range = { start: shift(today, -daysSinceMonday - (last ? 7 : 0)), end: last ? shift(today, -daysSinceMonday - 1) : today };
  } else {
    const calendar = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    if (month) {
      if (month[2] === '0000') return { startAt, range: null, issue: 'invalid' };
      calendar.setUTCFullYear(Number(month[2]), monthNumber(month[1]!) - 1, 1);
    } else if (!thisMonth) calendar.setUTCMonth(calendar.getUTCMonth() - 1);
    const start = calendar.toISOString().slice(0, 10);
    calendar.setUTCMonth(calendar.getUTCMonth() + 1, 0);
    range = { start, end: thisMonth ? today : calendar.toISOString().slice(0, 10) };
  }
  if (!isDate(range.start) || !isDate(range.end)) return { startAt, range: null, issue: 'invalid' };
  return range.end <= today ? { startAt, range } : { startAt, range: null, issue: 'future' };
}

/** Only split on a recognized right-hand period, outside a quoted merchant or category. */
export function askComparisonSuffix(question: string, today: string | undefined, windows: readonly DateRange[]): AskComparisonSuffix | null {
  const unquoted = question.replace(/"[^"]*"|(?:^|\s)'[^']*'(?=\s|$)/g, (label) => '\u0000'.repeat(label.length));
  const separators = /\s+(vs\.?|versus|compared? (?:to|with|against)|than|against|to|with)\s+/g;
  for (const separator of unquoted.matchAll(separators)) {
    const startAt = separator.index;
    const right = question.slice(startAt + separator[0].length).replace(/^the /, '');
    if (/^(?:previous|comparison) period$/.test(right)) return { startAt, basis: 'previous' };
    if (/^same (?:days|dates|time|period|elapsed days) last month$/.test(right)) {
      const last = askDateSuffix('report last month', today, windows);
      if (!last?.range) return { startAt, issue: last?.issue ?? 'missing-today' };
      const elapsedEnd = last.range.start.slice(0, 8) + today!.slice(8);
      return { startAt, basis: 'elapsed-month', range: { start: last.range.start, end: elapsedEnd < last.range.end ? elapsedEnd : last.range.end } };
    }
    if ((separator[1] === 'to' || separator[1] === 'with') && right !== 'last month') continue;
    const date = askDateSuffix(`report ${right}`, today, windows);
    if (!date || date.startAt !== 'report'.length) continue;
    if (!date.range) return { startAt, issue: date.issue };
    return { startAt, basis: right === 'last month' ? 'calendar-month' : 'explicit', range: date.range };
  }
  return null;
}
