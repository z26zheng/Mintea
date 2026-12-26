import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { addBillDays, addBillMonths } from '../packages/core/src/domain/recurring.ts';
import { formatFullDate, formatMonthLabel } from '../packages/core/src/domain/dates.ts';
import {
  billCalendarFocusDay, billCalendarKey, billHistoryStatus, billOverviewIntent, overviewCalendarDay,
  billScheduleDraftStatus, billScheduleStatus, billWorkspaceNeedsProfile, fallsBeforeCancellation, selectedBillCalendarDay,
} from '../apps/mintea/components/billCalendarView.ts';

function calendar(platform, fontScale, initialMonth = '2026-09-01') {
  const source = new URL('../apps/mintea/components/BillCalendar.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const node = (type, props) => ({ type, props });
  const calls = [];
  const state = [];
  const effects = [];
  const today = '2026-09-30';
  let month = initialMonth;
  let slot = 0;
  const body = {};
  const document = { body, activeElement: body, visibilityState: 'visible', getElementById: (id) => ({
    focus(options) { document.activeElement = this; calls.push(['focus', id, options]); },
    scrollIntoView(options) { calls.push(['scroll', id, options]); },
  }) };
  const dependencies = {
    react: {
      useEffect: (effect) => effects.push(effect),
      useId: () => 'days',
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View',
      useWindowDimensions: () => ({ width: 320, fontScale }) },
    '@mintea/core': { addBillDays, addBillMonths, formatFullDate, formatMonthLabel },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './billCalendarView': { billCalendarFocusDay, billCalendarKey },
    './ui': { DecorativeIcon: 'DecorativeIcon' },
  };
  const exports = {};
  new Function('require', 'exports', 'document', outputText)((name) => dependencies[name], exports, document);
  return {
    calls,
    setFocus: (target = body) => { document.activeElement = target; },
    render() {
      slot = 0;
      const elements = [];
      function visit(value) {
        if (Array.isArray(value)) return value.forEach(visit);
        if (!value?.props) return;
        elements.push(value);
        visit(value.props.children);
      }
      const tree = exports.BillCalendar({ today, month, earliestMonth: '2026-08-01', latestMonth: '2026-11-01', selected: null,
        events: [], completeHistory: true, onMonth(next) { month = next; calls.push(['month', next]); },
        onSelect(day) { calls.push(['date', day]); }, onToday() { calls.push(['today']); } });
      visit(tree);
      effects.splice(0).forEach((effect) => effect());
      return {
        tree, elements, date: (day) => elements.find(({ props }) => props.nativeID === `days-${day}`)?.props,
        control: (label) => elements.find(({ props }) => props.accessibilityLabel === label)?.props,
      };
    },
  };
}

test('the calendar lets the month and its controls wrap and keeps full date names at large text sizes', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const view = calendar(platform, 2);
    const { tree, date, elements } = view.render();
    const [headingRow] = tree.props.children;
    assert.match(headingRow.props.className, /flex-wrap/);
    const [heading, controls] = headingRow.props.children;
    assert.equal(heading.props.children, 'Sep 2026');
    assert.equal(heading.props.style.flexBasis, 300);
    assert.deepEqual(controls.props.children.flatMap(({ props }) => props.accessibilityLabel ?? props.children.map((child) => child.props.accessibilityLabel)),
      ['Go to today', 'Previous month', 'Next month']);
    const weekdayLabels = elements.filter(({ type, props }) => type === 'Text' && props.className.includes('text-center'));
    assert.deepEqual(weekdayLabels.map(({ props }) => props.children), ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']);
    assert.ok(weekdayLabels.every(({ props }) => props.numberOfLines === 1));
    assert.equal(date('2026-09-30').accessibilityLabel, 'September 30, 2026, Today');
    date('2026-09-30').onPress();
    assert.deepEqual(view.calls, [['date', '2026-09-30']]);
  }
});

test('web calendar yields modified browser keys and scrolls to the new roving target across months', () => {
  const view = calendar('web', 1);
  const current = view.render().date('2026-09-30');
  assert.equal(current.tabIndex, 0);
  for (const [key, modifier] of [['ArrowLeft', 'altKey'], ['Home', 'ctrlKey'], ['End', 'metaKey'], ['PageDown', 'shiftKey']]) {
    current.onKeyDown({ key, [modifier]: true, preventDefault() { assert.fail(`${key} is handled by the browser`); } });
  }
  assert.deepEqual(view.calls, []);
  current.onKeyDown({ key: 'ArrowRight', preventDefault() { view.calls.push(['prevented']); } });
  const next = view.render();
  assert.equal(next.date('2026-10-01').tabIndex, 0);
  assert.deepEqual(view.calls, [
    ['prevented'], ['month', '2026-10-01'],
    ['focus', 'days-2026-10-01', { preventScroll: true }],
    ['scroll', 'days-2026-10-01', { block: 'nearest', inline: 'nearest', behavior: 'instant' }],
  ]);
});

test('a keyboard month button that becomes disabled hands focus to the new month’s date grid', () => {
  for (const [label, initialMonth, firstDate] of [
    ['Previous month', '2026-09-01', '2026-08-01'], ['Next month', '2026-10-01', '2026-11-01'],
  ]) {
    const view = calendar('web', 1, initialMonth);
    const button = {};
    view.setFocus(button);
    const control = view.render().control(label);
    assert.equal(control.disabled, false);
    control.onPress({ currentTarget: button, nativeEvent: { detail: 0 } });
    view.setFocus(); // The browser blurs the month control when it disables.
    const arrived = view.render();
    assert.equal(arrived.control(label).disabled, true);
    assert.equal(arrived.date(firstDate).tabIndex, 0);
    assert.deepEqual(view.calls, [
      ['month', firstDate],
      ['focus', `days-${firstDate}`, { preventScroll: true }],
      ['scroll', `days-${firstDate}`, { block: 'nearest', inline: 'nearest', behavior: 'instant' }],
    ]);
  }
});

test('month buttons preserve pointer behavior and leave deliberate focus changes alone', () => {
  for (const [platform, detail, moved, initialMonth, expectedMonth] of [
    ['web', 1, false, '2026-10-01', '2026-11-01'],
    ['web', 0, true, '2026-10-01', '2026-11-01'],
    ['web', 0, false, '2026-09-01', '2026-10-01'],
    ['android', 0, false, '2026-10-01', '2026-11-01'],
    ['ios', 0, false, '2026-10-01', '2026-11-01'],
  ]) {
    const view = calendar(platform, 1, initialMonth);
    const button = {};
    view.setFocus(button);
    view.render().control('Next month').onPress({ currentTarget: button, nativeEvent: { detail } });
    if (moved) view.setFocus({});
    view.render();
    assert.deepEqual(view.calls, [['month', expectedMonth]], JSON.stringify({ platform, detail, moved, initialMonth }));
  }
});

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
  assert.equal(billOverviewIntent('subscriptions', true), 'subscriptions');
  assert.equal(billOverviewIntent('subscriptions', false), null);
  assert.equal(billOverviewIntent(['subscriptions', 'calendar'], true), null);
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
