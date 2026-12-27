import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { toIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const dates = new URL('../packages/core/src/domain/dates.ts', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === '@mintea/core' ? dates : specifier, context);
  },
});
const { FIRST_DATE, LAST_DATE, calendarMonth, initialChooserDate, shiftChooserDate, validChooserDate } =
  await import('../apps/mintea/components/dateChooser.ts');
hooks.deregister();

test('the chooser uses the reporting-zone day and respects the caller range', () => {
  const now = new Date('2026-12-22T04:00:00Z');
  const householdDay = toIsoDateInTimeZone(now, 'America/Los_Angeles');
  assert.equal(householdDay, '2026-12-21');
  assert.equal(initialChooserDate('', householdDay, FIRST_DATE, LAST_DATE), '2026-12-21');
  assert.equal(initialChooserDate('2026-12-15', householdDay, FIRST_DATE, LAST_DATE), '2026-12-15');
  assert.equal(initialChooserDate('2026-12-15', householdDay, '2026-12-17', '2026-12-20'), '2026-12-17');
  assert.equal(initialChooserDate('2026-12-', householdDay, '2026-12-17', '2026-12-20'), '2026-12-20');
  assert.equal(initialChooserDate('', undefined, FIRST_DATE, LAST_DATE), null);
  assert.equal(initialChooserDate('', householdDay, '2026-12-20', '2026-12-17'), null);
});

test('calendar paging preserves valid civil days across months and supported year boundaries', () => {
  assert.deepEqual(calendarMonth('2024-02-22'), { firstWeekday: 4, days: 29 });
  assert.deepEqual(calendarMonth('0004-02-01'), { firstWeekday: 0, days: 29 });
  assert.equal(shiftChooserDate('2024-01-31', { months: 1 }), '2024-02-29');
  assert.equal(shiftChooserDate('2025-01-31', { months: 1 }), '2025-02-28');
  assert.equal(shiftChooserDate('2025-12-31', { days: 1 }), '2026-01-01');
  assert.equal(shiftChooserDate('0001-01-01', { days: -1 }), FIRST_DATE);
  assert.equal(shiftChooserDate('0001-01-01', { months: -1 }), FIRST_DATE);
  assert.equal(shiftChooserDate('9999-12-31', { days: 1 }), LAST_DATE);
  assert.equal(shiftChooserDate('9999-12-31', { months: 1 }), LAST_DATE);
  for (const invalid of ['0000-12-31', '2025-02-29', '2024-2-9', '', undefined]) {
    assert.equal(validChooserDate(invalid), false);
  }
});
