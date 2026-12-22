import assert from 'node:assert/strict';
import test from 'node:test';
import {
  billCalendarFocusDay, billCalendarKey, billHistoryStatus, billOverviewIntent, overviewCalendarDay,
  billScheduleDraftStatus, billScheduleStatus, billWorkspaceNeedsProfile, fallsBeforeCancellation, selectedBillCalendarDay,
} from '../apps/mintea/components/billCalendarView.ts';

test('calendar labels distinguish tracked deadlines, suggestions, and payment outcomes', () => {
  const today = '2026-12-21';
  assert.equal(billScheduleStatus('expected', true, '2026-12-20', today), 'Past due');
  assert.equal(billScheduleStatus('expected', true, today, today), 'Due today');
  assert.equal(billScheduleStatus('expected', true, '2026-12-22', today), 'Scheduled');
  assert.equal(billScheduleStatus('expected', false, '2026-12-20', today), 'Estimate');
  assert.equal(billScheduleStatus('posted', true, today, today), 'Posted');
  assert.equal(billScheduleStatus('paid', true, today, today), 'Marked paid');
  assert.equal(billScheduleStatus('skipped', true, today, today), 'Skipped');
});

test('incomplete history labels expected tracked events as schedules at any date', () => {
  const today = '2026-12-21';
  for (const date of ['2026-12-20', today, '2026-12-22']) {
    assert.equal(billScheduleStatus('expected', true, date, today, false), 'Scheduled');
  }
  assert.equal(billScheduleStatus('expected', false, today, today, false), 'Estimate');
  assert.equal(billScheduleStatus('posted', true, today, today, false), 'Posted');
});

test('moving a due date cannot silently push it past the subscription cutoff', () => {
  const cancellation = '2026-12-24';
  assert.equal(fallsBeforeCancellation('2026-12-23', cancellation), true);
  assert.equal(fallsBeforeCancellation('2026-12-24', cancellation), false);
  assert.equal(fallsBeforeCancellation('2026-12-25', cancellation), false);
  assert.equal(fallsBeforeCancellation('2026-12-25', null), true);
});

test('calendar keys move by a day, week, week boundary, or month', () => {
  assert.deepEqual(billCalendarKey('ArrowLeft', 2), { days: -1 });
  assert.deepEqual(billCalendarKey('ArrowDown', 2), { days: 7 });
  assert.deepEqual(billCalendarKey('Home', 2), { days: -2 });
  assert.deepEqual(billCalendarKey('End', 2), { days: 4 });
  assert.deepEqual(billCalendarKey('PageUp', 2), { months: -1 });
  assert.deepEqual(billCalendarKey('PageDown', 2), { months: 1 });
  assert.equal(billCalendarKey('Enter', 2), null);
});

test('Overview accepts one named action only when the current editor can yield', () => {
  assert.equal(billOverviewIntent('add', true), 'add');
  assert.equal(billOverviewIntent('calendar', true), 'calendar');
  assert.equal(billOverviewIntent('upcoming', true), 'upcoming');
  assert.equal(billOverviewIntent('estimate-review', true), 'estimate-review');
  assert.equal(billOverviewIntent('estimate-review', false), null);
  assert.equal(billOverviewIntent('upcoming', false), null);
  assert.equal(billOverviewIntent(['upcoming', 'calendar'], true), null);
  assert.equal(billOverviewIntent('add', false), null);
  assert.equal(billOverviewIntent('calendar', false), null);
  assert.equal(billOverviewIntent(['add', 'calendar'], true), null);
  assert.equal(billOverviewIntent('subscriptions', true), null);
});

test('calendar focus always resolves to a date in the visible month after navigation', () => {
  assert.equal(billCalendarFocusDay('2027-01-01', '2026-12-21', '2026-12-18', '2026-12-30'), '2027-01-01');
  assert.equal(billCalendarFocusDay('2027-01-01', '2026-12-21', '2027-01-10', '2026-12-30'), '2027-01-10');
  assert.equal(billCalendarFocusDay('2027-01-01', '2026-12-21', '2027-01-10', '2027-01-12'), '2027-01-12');
  assert.equal(billCalendarFocusDay('2026-12-01', '2026-12-21', null, null), '2026-12-21');
});

test('the Today agenda follows the reporting day while an exact calendar selection stays on its date', () => {
  assert.equal(selectedBillCalendarDay('today', '2026-12-31', '2026-12-01'), '2026-12-31');
  assert.equal(selectedBillCalendarDay('today', '2027-01-01', '2027-01-01'), '2027-01-01');
  assert.equal(selectedBillCalendarDay('2026-12-31', '2027-01-01', '2026-12-01'), '2026-12-31');
  assert.equal(selectedBillCalendarDay('2026-12-31', '2027-01-01', '2027-01-01'), null);
});

test('a failed or paused profile refresh retries the profile even with a previously loaded household', () => {
  assert.equal(billWorkspaceNeedsProfile(true, false, false), false);
  assert.equal(billWorkspaceNeedsProfile(true, true, false), true);
  assert.equal(billWorkspaceNeedsProfile(true, false, true), true);
  assert.equal(billWorkspaceNeedsProfile(false, false, false), true);
});

test('empty fresh evidence is ready, while cached results during a recheck or failure stay unverified', () => {
  const empty = { hasResult: true, checking: false, unavailable: false, truncated: false };
  assert.equal(billHistoryStatus(empty), 'ready');
  assert.equal(billHistoryStatus({ ...empty, hasResult: false }), 'checking');
  assert.equal(billHistoryStatus({ ...empty, checking: true }), 'checking');
  assert.equal(billHistoryStatus({ ...empty, checking: true, unavailable: true }), 'unavailable');
  assert.equal(billHistoryStatus({ ...empty, truncated: true }), 'partial');
});

test('an open schedule can save only against the same available revision', () => {
  assert.equal(billScheduleDraftStatus('current-revision', 'current-revision'), 'current');
  assert.equal(billScheduleDraftStatus('old-revision', 'current-revision'), 'changed');
  assert.equal(billScheduleDraftStatus('old-revision', undefined), 'missing');
});

test('a bill opens its current day across a year boundary and never a stale or ambiguous link', () => {
  const dates = [{ date: '2026-12-31' }, { date: '2027-01-02' }, { date: '2027-01-02' }];
  assert.deepEqual(overviewCalendarDay(undefined, dates), { selected: null, missing: false });
  assert.deepEqual(overviewCalendarDay('2027-01-02', dates), { selected: '2027-01-02', missing: false });
  for (const value of ['2027-01-02 ', '2027-01-01', ['2027-01-02'], '']) {
    assert.deepEqual(overviewCalendarDay(value, dates), { selected: null, missing: true });
  }
  assert.deepEqual(overviewCalendarDay('2027-01-02', []), { selected: null, missing: true });
});

test('an exact bill calendar link checks the plan, original due date and effective date against current evidence', () => {
  const date = '2027-01-04';
  const nominalDate = '2027-01-02';
  const occurrence = { date, nominalDate, bill: { plan: { id: 'intended' } } };
  const sameDay = { date, nominalDate: date, bill: { plan: { id: 'unrelated' } } };
  const link = { planId: 'intended', nominalDate };
  assert.deepEqual(overviewCalendarDay(date, [sameDay, occurrence], link), { selected: date, missing: false });
  assert.deepEqual(overviewCalendarDay(date, [sameDay], link), { selected: null, missing: true });
  assert.deepEqual(overviewCalendarDay(date, [{ ...occurrence, date: '2027-01-05' }, sameDay], link), { selected: null, missing: true });
  assert.deepEqual(overviewCalendarDay(date, [occurrence], { planId: ['intended'], nominalDate }), { selected: null, missing: true });
});
