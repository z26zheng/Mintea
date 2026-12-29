import assert from 'node:assert/strict';
import test from 'node:test';
import { cardCycle, cardIntervals, cardReminderDays, isCardDay, latestCardReminderDay } from '../packages/core/src/domain/cardCalendar.ts';
import { addBillDays, addBillMonths } from '../packages/core/src/domain/recurring.ts';

const first = '2028-01-31';

test('calendar arithmetic preserves month ends, leap days, year boundaries and reminder limits', () => {
  assert.deepEqual(cardReminderDays(first, 3, '2028-01-01'), [first, '2028-04-30', '2028-07-31', '2028-10-31']);
  assert.deepEqual(cardReminderDays(first, 1, '2028-01-01').slice(0, 3), [first, '2028-02-29', '2028-03-31']);
  assert.equal(cardReminderDays(first, 12, first).length, 0);
  assert.equal(cardReminderDays('2027-02-29', 3, '2027-01-01').length, 0);
  assert.equal(cardCycle('2028-02-29', 12, '2032-02-01'), '2032-02-29');
  assert.equal(cardCycle('2028-02-29', 12, '2029-01-01'), '2029-02-28');
  assert.equal(cardCycle('2028-12-31', 6, '2030-07-01'), '2030-12-31');
});

test('every reminder frequency follows the original day for one full year, including shorter months', () => {
  assert.deepEqual(cardIntervals, [1, 3, 6, 12]);
  for (const year of [2027, 2028, 2029]) {
    for (let month = 1; month <= 12; month++) {
      for (const day of [28, 29, 30, 31]) {
        const anchor = [year, String(month).padStart(2, '0'), day].join('-');
        if (!isCardDay(anchor)) continue;
        for (const interval of cardIntervals) {
          const days = cardReminderDays(anchor, interval, addBillDays(anchor, -1));
          assert.deepEqual(days, Array.from({ length: 12 / interval }, (_, n) => addBillMonths(anchor, n * interval)));
          assert.equal(new Set(days).size, days.length);
          assert.equal(cardCycle(anchor, interval, addBillDays(days.at(-1), 1)), addBillMonths(anchor, 12));
        }
      }
    }
  }
});

test('unusable dates and unsupported intervals never produce partial or backdated calendar events', () => {
  for (const value of [0, 2, 4, 5, '1', -1, null]) {
    assert.throws(() => cardCycle(first, value, first));
    assert.deepEqual(cardReminderDays(first, value, '2028-01-01'), []);
  }
  for (const value of ['2027-02-29', '2028-02-30', '2028-01-32', '2028-1-01', 'not-a-date', null]) {
    assert.deepEqual(cardReminderDays(value, 1, '2026-01-01'), []);
  }
  assert.deepEqual(cardReminderDays('2199-12-01', 1, '2199-11-30'), []);
  assert.deepEqual(cardReminderDays(first, 6, '2028-02-01'), []);
});

test('each frequency allows the last possible first day and rejects the next day', () => {
  for (const [months, last] of [[1, '2199-01-31'], [3, '2199-03-31'], [6, '2199-06-30'], [12, '2199-12-31']]) {
    assert.equal(latestCardReminderDay(months), last);
    const today = addBillDays(last, -1);
    assert.equal(cardReminderDays(last, months, today).length, 12 / months);
    assert.deepEqual(cardReminderDays(addBillDays(last, 1), months, today), []);
  }
});
