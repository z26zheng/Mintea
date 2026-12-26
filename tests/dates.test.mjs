import assert from 'node:assert/strict';
import test from 'node:test';

import {
  eachDayInRange,
  formatFullDate,
  formatMonthLabel,
  formatShortDate,
  formatTransactionDate,
  isValidIsoDate,
  isValidTimeZone,
  monthRange,
  rangeLengthInDays,
  resolveRange,
  toIsoDateInTimeZone,
} from '../packages/core/src/domain/dates.ts';
import { calendarDateInTimeZone } from '../supabase/functions/_shared/dates.ts';

const UTC_AFTER_MIDNIGHT = new Date('2026-07-28T06:30:00.000Z');

test('the same instant uses the household calendar on client and Edge', () => {
  assert.equal(
    toIsoDateInTimeZone(UTC_AFTER_MIDNIGHT, 'America/Los_Angeles'),
    '2026-07-27',
  );
  assert.equal(
    calendarDateInTimeZone(UTC_AFTER_MIDNIGHT, 'America/Los_Angeles'),
    '2026-07-27',
  );

  assert.equal(toIsoDateInTimeZone(UTC_AFTER_MIDNIGHT, 'UTC'), '2026-07-28');
  assert.equal(calendarDateInTimeZone(UTC_AFTER_MIDNIGHT, 'UTC'), '2026-07-28');
});

test('reporting-zone formatting handles both sides of the date line', () => {
  const instant = new Date('2026-01-01T00:30:00.000Z');

  assert.equal(toIsoDateInTimeZone(instant, 'America/New_York'), '2025-12-31');
  assert.equal(toIsoDateInTimeZone(instant, 'Pacific/Kiritimati'), '2026-01-01');
});

test('native date formatting without formatToParts still uses the household calendar', () => {
  const prototype = Intl.DateTimeFormat.prototype;
  const parts = Object.getOwnPropertyDescriptor(prototype, 'formatToParts');
  delete prototype.formatToParts;
  try {
    const instant = new Date('2026-01-01T07:00:00.000Z');
    assert.equal(toIsoDateInTimeZone(instant, 'Pacific/Honolulu'), '2025-12-31');
    assert.equal(toIsoDateInTimeZone(instant, 'Pacific/Kiritimati'), '2026-01-01');
    assert.throws(() => toIsoDateInTimeZone(instant, 'Unavailable/Device_Zone'), /Invalid IANA time zone/);
  } finally {
    Object.defineProperty(prototype, 'formatToParts', parts);
  }
});

test('invalid IANA time zones are rejected instead of silently using UTC', () => {
  assert.equal(isValidTimeZone('America/Los_Angeles'), true);
  assert.equal(isValidTimeZone('Not/A_Real_Zone'), false);
  assert.throws(
    () => toIsoDateInTimeZone(UTC_AFTER_MIDNIGHT, 'Not/A_Real_Zone'),
    /Invalid IANA time zone/,
  );
  assert.throws(
    () => calendarDateInTimeZone(UTC_AFTER_MIDNIGHT, 'Not/A_Real_Zone'),
    /Invalid IANA time zone/,
  );
});

test('chart ranges end on the zone-resolved reporting date', () => {
  assert.deepEqual(
    resolveRange('1M', { todayIso: '2026-07-27' }),
    { start: '2026-06-27', end: '2026-07-27' },
  );
  assert.deepEqual(
    resolveRange('YTD', { todayIso: '2026-01-01' }),
    { start: '2026-01-01', end: '2026-01-01' },
  );
});

test('the five-year chart honors shorter histories and ignores invalid or future bounds', () => {
  const bounds = (earliest) => resolveRange('ALL', { todayIso: '2024-02-29', earliest });
  for (const value of ['2000-01-01', '2024-03-01', '2021-02-29', undefined]) {
    assert.deepEqual(bounds(value), { start: '2019-02-28', end: '2024-02-29' });
  }
  assert.equal(bounds('2022-04-17').start, '2022-04-17');
  assert.equal(bounds('2024-02-29').start, '2024-02-29');
});

test('invalid reporting dates cannot produce malformed chart ranges', () => {
  assert.throws(
    () => resolveRange('1M', { todayIso: '2026-02-31' }),
    /Invalid ISO date/,
  );
});

test('chart ranges keep household dates skipped by the device time zone', () => {
  const original = process.env.TZ;
  try {
    process.env.TZ = 'Pacific/Apia';
    assert.equal(new Date(2011, 11, 30).getDate(), 31);
    assert.deepEqual(resolveRange('1M', { todayIso: '2012-01-30' }), { start: '2011-12-30', end: '2012-01-30' });
    assert.deepEqual(resolveRange('1Y', { todayIso: '2012-02-29' }), { start: '2011-02-28', end: '2012-02-29' });
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test('a skipped device date still has its own ledger label, relative day and chart point', () => {
  const original = process.env.TZ;
  try {
    const range = { start: '2011-12-29', end: '2011-12-31' };
    for (const zone of ['Pacific/Apia', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      process.env.TZ = zone;
      assert.equal(formatFullDate('2011-12-30'), 'December 30, 2011', zone);
      assert.equal(formatShortDate('2011-12-30'), 'Dec 30', zone);
      assert.equal(formatTransactionDate('2011-12-30', '2011-12-30'), 'Today', zone);
      assert.equal(formatTransactionDate('2011-12-30', new Date(2011, 11, 31, 20)), 'Yesterday', zone);
      assert.equal(formatTransactionDate('2011-12-30', '2011-12-28'), 'Fri, Dec 30', zone);
      assert.equal(formatTransactionDate('2011-12-30', '2012-01-01'), 'Dec 30, 2011', zone);
      assert.equal(rangeLengthInDays({ ...range, start: '2011-12-30' }), 2, zone);
      assert.deepEqual(eachDayInRange(range), ['2011-12-29', '2011-12-30', '2011-12-31'], zone);
    }
    process.env.TZ = 'Pacific/Kiritimati';
    assert.equal(formatMonthLabel('1994-12-31'), 'Dec 1994');
    assert.equal(formatMonthLabel('1994-12'), 'Dec 1994');
    assert.equal(formatFullDate('1994-12-31'), 'December 31, 1994');
    assert.deepEqual(monthRange(new Date(1994, 11, 15)), { start: '1994-12-01', end: '1994-12-31' });
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test('impossible calendar dates cannot roll over to another label or chart sample', () => {
  for (const date of ['2026-02-29', '2026-04-31', '2026-1-21', '2026-07-27T01:00:00Z']) {
    assert.equal(isValidIsoDate(date), false);
    assert.throws(() => formatFullDate(date), RangeError);
    assert.deepEqual(eachDayInRange({ start: date, end: '2026-07-28' }), []);
  }
  assert.equal(isValidIsoDate('2024-02-29'), true);
  assert.equal(formatMonthLabel('2024-02-29'), 'Feb 2024');
  assert.deepEqual(eachDayInRange({ start: '2024-02-29', end: '2024-02-28' }), []);
});
