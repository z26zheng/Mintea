import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as calendar from '../apps/mintea/lib/creditCheckInCalendar.ts';

const today = '2026-12-24';
const chosen = '2027-01-03';
const uid = '2996c72c-9e5a-4d18-804f-1640a97876ee';
const stamp = new Date('2026-12-24T19:45:03.741Z');

test('calendar serialization allows one all-day event with a generic title and opaque UID', () => {
  const file = calendar.creditCheckInCalendar(chosen, today, uid, stamp);
  assert.deepEqual(file.split('\r\n'), [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mintea//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:20261224T194503Z',
    'DTSTART;VALUE=DATE:20270103',
    'SUMMARY:Personal check-in',
    'CLASS:PRIVATE',
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]);
  assert.equal(calendar.firstCheckInDay('2028-02-28'), '2028-02-29');
  assert.equal(calendar.firstCheckInDay('2026-12-31'), '2027-01-01');
  assert.equal(calendar.firstCheckInDay('2026-02-29'), null);
  assert.equal(calendar.firstCheckInDay('9999-12-31'), null);
  assert.ok(calendar.isFutureCheckInDay('9999-12-31', today));
  for (const bad of [today, '2026-01-01', '2027-02-29', '2027-01-3', '2027-01-03\r\nSUMMARY:identity']) {
    assert.throws(() => calendar.creditCheckInCalendar(bad, today, uid, stamp), /check-in date/);
  }
  assert.throws(() => calendar.creditCheckInCalendar(chosen, today, 'identifier\r\nATTENDEE:private', stamp), /check-in date/);
  assert.throws(() => calendar.creditCheckInCalendar(chosen, today, uid, new Date(NaN)), /check-in date/);
});

const path = new URL('../apps/mintea/components/credit/CreditCheckInCalendar.tsx', import.meta.url);
const source = ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;

function calendarView({ platform = 'web', canSaveFiles = true, nativeAvailable = true, onSave } = {}) {
  const props = { viewer: 'fictional-viewer', today, paused: false };
  const state = {
    current: true, viewer: props.viewer, scope: {}, visible: true, focused: true, unlocked: true, reportingDay: today,
    cachedProfileOwner: props.viewer,
  };
  const slots = [];
  const pending = [];
  const saves = [];
  let cursor = 0;

  function effect(callback, deps) {
    const index = cursor++;
    const previous = slots[index];
    if (previous && deps?.length === previous.deps?.length && deps.every((dependency, i) => Object.is(previous.deps[i], dependency))) return;
    pending.push(() => {
      previous?.cleanup?.();
      slots[index] = { deps, cleanup: callback() };
    });
  }

  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++;
        slots[index] ??= { value: initial };
        return [slots[index].value, value => { slots[index].value = value; }];
      },
      useRef(initial) {
        const index = cursor++;
        return slots[index] ??= { current: initial };
      },
      useEffect: effect,
      useLayoutEffect: effect,
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': {
      Platform: { OS: platform }, AppState: { get currentState() { return state.visible ? 'active' : 'background'; } },
      View: 'View', Text: 'Text',
    },
    'expo-router': { useNavigation: () => ({ isFocused: () => state.focused }) },
    'expo-crypto': { randomUUID: () => uid },
    'expo-sharing': { isAvailableAsync: async () => nativeAvailable },
    '@tanstack/react-query': { useQueryClient: () => ({ getQueryData: () => ({ id: state.cachedProfileOwner, timezone: 'America/Toronto' }) }) },
    '@mintea/core': {
      formatFullDate: day => day, profileQuery: () => ({ queryKey: ['profile'] }), tryToIsoDateInTimeZone: () => state.reportingDay,
    },
    '../../lib/auth': { useAuth: () => ({
      client: {}, isCurrentSession: () => state.current, queryViewer: state.viewer, sessionScope: state.scope,
    }) },
    '../../lib/creditCheckInCalendar': calendar,
    '../../lib/deviceLock': { useDeviceLock: () => ({ getSnapshot: () => ({ appState: 'active', locked: !state.unlocked }) }) },
    '../../lib/deviceLockState': { deviceLockCoversSession: (device) => device.locked },
    '../../lib/saveFile': {
      canSaveFiles,
      async saveTextFile(filename, file, mime, current, _verify, options) {
        const tryHandoff = () => {
          if (options.signal.aborted || !current()) return false;
          saves.push({ filename, file, mime });
          options.onHandoff();
          return true;
        };
        return onSave ? onSave(tryHandoff, options) : tryHandoff();
      },
    },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../DateInput': { DateInput: 'DateInput' },
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../ui': { Button: 'Button' },
    './CreditParts': { detail: '', emphasis: '' },
  };
  const exports = {};
  const document = { get visibilityState() { return state.visible ? 'visible' : 'hidden'; } };
  new Function('require', 'exports', 'document', source)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports, document);
  function render() {
    cursor = 0;
    const view = exports.CreditCheckInCalendar(props);
    pending.splice(0).forEach(callback => callback());
    return view;
  }
  function query(type, label) {
    function inTree(element) {
      if (Array.isArray(element)) return element.map(inTree).find(Boolean);
      if (!element?.props) return;
      const text = Array.isArray(element.props.children) ? element.props.children.join('') : element.props.children;
      if (element.type === type && (label === undefined || [element.props.label, text].includes(label))) return element.props;
      return inTree(element.props.children) ?? inTree(element.props.footer);
    }
    return inTree(render());
  }
  function press(label) {
    const button = query('Button', label);
    assert.ok(button, label);
    assert.notEqual(button.disabled, true, label);
    return button.onPress();
  }
  function confirmDate() {
    press('Plan a report check-in');
    const field = query('DateInput', 'Check-in date');
    assert.equal(field.min, '2026-12-25');
    assert.equal(query('Button', 'Review check-in').disabled, true);
    field.onChange(chosen);
    query('DateInput', 'Check-in date').onSubmitEditing();
    assert.ok(query('Text', 'Personal check-in'));
    assert.ok(query('Text', 'All day on 2027-01-03'));
    assert.match(query('Text', 'The file includes one event with a generic title. People with access to your destination calendar can see it.').children, /destination calendar/);
  }
  render();
  return { props, state, saves, query, press, confirmDate, render, unmount: () => slots.forEach(slot => slot?.cleanup?.()) };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('the chosen day is reviewed before Web download and only generic calendar bytes leave the app', async () => {
  const screen = calendarView();
  screen.confirmDate();
  assert.deepEqual(screen.saves, []);
  screen.press('Download calendar file');
  await tick();
  assert.deepEqual(screen.saves.map(({ filename, mime }) => [filename, mime]), [['mintea-personal-check-in.ics', 'text/calendar']]);
  assert.match(screen.saves[0].file, /DTSTART;VALUE=DATE:20270103\r\nSUMMARY:Personal check-in/);
  assert.doesNotMatch(screen.saves[0].file, /fictional-viewer|equifax|experian|credit|report|score|ATTENDEE|ORGANIZER|RRULE/i);
  assert.ok(screen.query('Text', 'Download started. Open the file in your calendar to add the event.'));
  screen.press('Done');
  assert.equal(screen.query('DateInput'), undefined);
  screen.unmount();
});

test('capability and stale journal state govern the action and final export', async () => {
  const unavailable = calendarView({ canSaveFiles: false });
  assert.equal(unavailable.query('Button', 'Plan a report check-in'), undefined);
  unavailable.unmount();
  const nativeUnavailable = calendarView({ platform: 'ios', nativeAvailable: false });
  await tick();
  assert.equal(nativeUnavailable.query('Button', 'Plan a report check-in'), undefined);
  nativeUnavailable.unmount();

  const screen = calendarView();
  screen.props.paused = true;
  assert.equal(screen.query('Button', 'Plan a report check-in').disabled, true);
  screen.props.paused = false;
  screen.confirmDate();
  screen.props.paused = true;
  assert.equal(screen.query('Button', 'Download calendar file').disabled, true);
  assert.deepEqual(screen.saves, []);
  screen.props.paused = false;
  screen.state.reportingDay = chosen;
  assert.equal(screen.query('Button', 'Download calendar file').disabled, true);
  screen.press('Change date');
  assert.equal(screen.query('DateInput', 'Check-in date').min, '2027-01-04');
  screen.unmount();
});

test('cancel, stale data, backgrounding, lock, focus loss and session changes block pending handoff', async () => {
  for (const block of [
    screen => screen.press('Cancel preparation'),
    screen => { screen.props.paused = true; screen.render(); },
    screen => { screen.state.visible = false; },
    screen => { screen.state.unlocked = false; },
    screen => { screen.state.focused = false; },
    screen => { screen.state.current = false; },
    screen => { screen.state.scope = {}; screen.render(); },
    screen => { screen.state.cachedProfileOwner = 'different-reader'; },
    screen => { screen.state.reportingDay = chosen; },
    screen => screen.unmount(),
  ]) {
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const screen = calendarView({ onSave: async present => { await hold; return present(); } });
    screen.confirmDate();
    screen.press('Download calendar file');
    block(screen);
    release();
    await tick();
    assert.deepEqual(screen.saves, []);
    screen.unmount();
  }
});

test('native file handoff preserves the reviewed date on error and does not claim a share-sheet save', async () => {
  let available = false;
  const screen = calendarView({ platform: 'ios', onSave: async present => {
    if (!available) throw new Error('provider diagnostic');
    return present();
  } });
  await tick();
  screen.confirmDate();
  screen.press('Save or share calendar file');
  await tick();
  assert.ok(screen.query('Text', 'Could not prepare the calendar file. Try again.'));
  assert.ok(screen.query('Text', 'All day on 2027-01-03'));
  assert.deepEqual(screen.saves, []);
  available = true;
  screen.press('Save or share calendar file');
  await tick();
  assert.equal(screen.saves.length, 1);
  assert.ok(screen.query('Text', 'If you saved a copy, open it in your calendar to add the event.'));
  screen.unmount();
});
