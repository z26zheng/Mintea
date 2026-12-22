import {
  addDays,
  differenceInCalendarDays,
  endOfMonth,
  format,
  isValid,
  parseISO,
  startOfMonth,
} from 'date-fns';

/** A calendar date with no time or zone, `YYYY-MM-DD`. Matches Postgres `date`. */
export type IsoDate = string;

export type DateRange = { start: IsoDate; end: IsoDate };

export type RangePreset = '1M' | '3M' | '6M' | 'YTD' | '1Y' | 'ALL';

export const RANGE_PRESETS: RangePreset[] = ['1M', '3M', '6M', 'YTD', '1Y', 'ALL'];

export const toIsoDate = (date: Date): IsoDate => format(date, 'yyyy-MM-dd');

/**
 * Parses `YYYY-MM-DD` as local midnight. Using `parseISO` rather than
 * `new Date(str)` matters: the latter treats a date-only string as UTC, which
 * shifts every transaction a day backwards for anyone west of Greenwich.
 */
export const fromIsoDate = (value: IsoDate): Date => parseISO(value);

export const isValidIsoDate = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && isValid(parseISO(value));

export const todayIso = (): IsoDate => toIsoDate(new Date());

/** Whether `value` names an IANA time zone supported by this runtime. */
export function isValidTimeZone(value: string): boolean {
  return tryToIsoDateInTimeZone(new Date(), value) !== null;
}

/** The device zone used to initialize or explicitly update a household. */
export function getDeviceTimeZone(): string {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return timeZone && isValidTimeZone(timeZone) ? timeZone : 'UTC';
}

const reportingFormatters = new Map<string, Intl.DateTimeFormat>();

export class ReportingTimeZoneError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'ReportingTimeZoneError';
  }
}

const intlUnavailable = (error: unknown) => error instanceof RangeError || error instanceof TypeError;

function reportingFormatter(timeZone: string) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) throw new ReportingTimeZoneError('Invalid IANA time zone');
  const cached = reportingFormatters.get(timeZone);
  if (cached) return cached;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'iso8601',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    reportingFormatters.set(timeZone, formatter);
    return formatter;
  } catch (error) {
    if (intlUnavailable(error)) throw new ReportingTimeZoneError(`Invalid IANA time zone: ${timeZone}`);
    throw error;
  }
}

/** Formats an instant as a calendar date in the household's IANA time zone. */
export function toIsoDateInTimeZone(date: Date, timeZone: string): IsoDate {
  if (!Number.isFinite(date.getTime())) throw new RangeError('Invalid reporting date');
  try {
    return formatReportingDay(date, timeZone);
  } catch (error) {
    if (intlUnavailable(error) && !(error instanceof ReportingTimeZoneError)) {
      throw new ReportingTimeZoneError(`Could not format the calendar date in ${timeZone}`);
    }
    throw error;
  }
}

function formatReportingDay(date: Date, timeZone: string): IsoDate {
  const formatter = reportingFormatter(timeZone);
  const parts = formatter.formatToParts?.(date);
  let year = parts?.find(({ type }) => type === 'year')?.value;
  let month = parts?.find(({ type }) => type === 'month')?.value;
  let day = parts?.find(({ type }) => type === 'day')?.value;
  if (!year || !month || !day) {
    // Older native Intl implementations can format a date without exposing
    // parts. This formatter always requests an en-US Gregorian calendar and
    // uses the household zone even in the fallback.
    const rendered = formatter.format(date).trim();
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rendered);
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{1,4})$/.exec(rendered);
    if (iso) [, year, month, day] = iso;
    else if (us) [, month, day, year] = us;
  }

  if (year && month && day) {
    const iso = `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const utc = new Date(`${iso}T00:00:00Z`);
    if (Number.isFinite(utc.getTime()) && utc.toISOString().slice(0, 10) === iso) return iso;
  }
  throw new ReportingTimeZoneError(`Could not format the calendar date in ${timeZone}`);
}

/** Optional labels can omit a date when the device cannot render the household calendar. */
export function tryToIsoDateInTimeZone(date: Date, timeZone: string): IsoDate | null {
  if (!Number.isFinite(date.getTime())) return null;
  try {
    return toIsoDateInTimeZone(date, timeZone);
  } catch (error) {
    if (error instanceof ReportingTimeZoneError) return null;
    throw error;
  }
}

export function reportingTimestampFormatter(timeZone: string): (date: Date) => string | null {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return () => null;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
  } catch (error) {
    if (intlUnavailable(error)) return () => null;
    throw error;
  }
  return (date) => {
    if (!Number.isFinite(date.getTime())) return null;
    try {
      return formatter.format(date);
    } catch (error) {
      if (intlUnavailable(error)) return null;
      throw error;
    }
  };
}

/**
 * Resolves a preset into concrete bounds.
 *
 * The legacy `ALL` key means up to five years in the UI. Clamp to the first
 * known activity inside that window, leaving the end at the reporting date.
 */
export function resolveRange(
  preset: RangePreset,
  options: { today?: Date; todayIso?: IsoDate; earliest?: IsoDate } = {},
): DateRange {
  if (options.todayIso !== undefined && !isValidIsoDate(options.todayIso)) {
    throw new RangeError(`Invalid ISO date: ${options.todayIso}`);
  }

  const end = options.todayIso ?? toIsoDate(options.today ?? new Date());
  // Once the household day is known, do civil calendar arithmetic in UTC.
  // Device-local Date operations can skip a date that did exist elsewhere.
  function monthsEarlier(months: number) {
    const date = new Date(`${end}T00:00:00Z`);
    const day = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() - months + 1, 0);
    date.setUTCDate(Math.min(day, date.getUTCDate()));
    return date.toISOString().slice(0, 10);
  }

  switch (preset) {
    case '1M':
      return { start: monthsEarlier(1), end };
    case '3M':
      return { start: monthsEarlier(3), end };
    case '6M':
      return { start: monthsEarlier(6), end };
    case 'YTD':
      return { start: `${end.slice(0, 4)}-01-01`, end };
    case '1Y':
      return { start: monthsEarlier(12), end };
    case 'ALL': {
      const floor = monthsEarlier(60);
      const earliest = options.earliest;
      return {
        start: earliest && isValidIsoDate(earliest) && earliest > floor && earliest <= end ? earliest : floor,
        end,
      };
    }
  }
}

export function monthRange(date: Date): DateRange {
  return {
    start: toIsoDate(startOfMonth(date)),
    end: toIsoDate(endOfMonth(date)),
  };
}

/** Inclusive day count, used to pick chart tick density. */
export const rangeLengthInDays = (range: DateRange): number =>
  differenceInCalendarDays(fromIsoDate(range.end), fromIsoDate(range.start)) + 1;

export function eachDayInRange(range: DateRange): IsoDate[] {
  const days: IsoDate[] = [];
  const end = fromIsoDate(range.end);
  let cursor = fromIsoDate(range.start);

  while (cursor <= end) {
    days.push(toIsoDate(cursor));
    cursor = addDays(cursor, 1);
  }

  return days;
}

/**
 * Section headers in the transaction list: "Today", "Yesterday", then a
 * weekday-qualified date, dropping the year unless it differs from now.
 */
export function formatTransactionDate(
  value: IsoDate,
  today: Date = new Date(),
): string {
  const date = fromIsoDate(value);
  const dayDelta = differenceInCalendarDays(today, date);

  if (dayDelta === 0) return 'Today';
  if (dayDelta === 1) return 'Yesterday';

  return date.getFullYear() === today.getFullYear()
    ? format(date, 'EEE, MMM d')
    : format(date, 'MMM d, yyyy');
}

export const formatShortDate = (value: IsoDate): string =>
  format(fromIsoDate(value), 'MMM d');

export const formatMonthLabel = (value: IsoDate): string =>
  format(fromIsoDate(value), 'MMM yyyy');

export const formatFullDate = (value: IsoDate): string =>
  format(fromIsoDate(value), 'MMMM d, yyyy');
