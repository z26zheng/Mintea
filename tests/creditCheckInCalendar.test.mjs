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

test('next month’s date clamps to the last day in short months and at the calendar limit', () => {
  for (const [today, next] of [
    ['2027-01-31', '2027-02-28'], ['2028-01-31', '2028-02-29'], ['2027-12-31', '2028-01-31'],
    ['2027-05-31', '2027-06-30'], ['2026-02-29', null], ['9999-12-30', '9999-12-31'], ['9999-12-31', null],
  ]) {
    assert.equal(calendar.nextMonthCheckInDay(today), next, today);
  }
});

test('six monthly dates restore the chosen day after a short month and stay within calendar bounds', () => {
  for (const [day, expected] of [
    ['2027-01-31', ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30']],
    ['2027-12-31', ['2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30', '2028-05-31']],
    ['9999-07-31', ['9999-07-31', '9999-08-31', '9999-09-30', '9999-10-31', '9999-11-30', '9999-12-31']],
    ['9999-08-01', null], ['2027-02-29', null], ['0000-01-01', null],
  ]) {
    assert.deepEqual(calendar.monthlyImportCheckInDays(day), expected, day);
  }
});

test('a calendar with several events rejects duplicate identities or any date that has rolled over', () => {
  const events = [
    { day: chosen, uid },
    { day: '2027-02-03', uid: '9a06be30-e064-47ee-818e-03ba3b335363' },
  ];
  const file = calendar.personalCheckInCalendar(events, today, stamp);
  assert.deepEqual(file.match(/^DTSTART;VALUE=DATE:\d{8}/gm), ['DTSTART;VALUE=DATE:20270103', 'DTSTART;VALUE=DATE:20270203']);
  assert.throws(() => calendar.personalCheckInCalendar(events, chosen, stamp), /check-in date/);
  assert.throws(() => calendar.personalCheckInCalendar([events[0], { ...events[1], uid: uid.toUpperCase() }], today, stamp), /check-in date/);
});

const path = new URL('../apps/mintea/components/credit/CreditCheckInCalendar.tsx', import.meta.url);
const source = ts.transpileModule(readFileSync(path, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;

function calendarView({ platform = 'web', canSaveFiles = true, nativeAvailable = true, onSave } = {}) {
  const props = { viewer: 'fictional-viewer', today, paused: false };
  const state = {
    current: true, viewer: props.viewer, scope: {}, visible: true, focused: true, unlocked: true, reportingDay: today,
    cachedProfileOwner: props.viewer, resumeGeneration: 1,
  };
  const appChanges = new Set();
  const routeBlur = new Set();
  const document = new EventTarget();
  Object.defineProperty(document, 'visibilityState', { get: () => state.visible ? 'visible' : 'hidden' });
  const navigation = {
    isFocused: () => state.focused,
    addListener(event, listener) {
      assert.equal(event, 'blur');
      routeBlur.add(listener);
      return () => routeBlur.delete(listener);
    },
  };
  const device = { getSnapshot: () => ({ appState: 'active', locked: !state.unlocked, nativeResumeGeneration: state.resumeGeneration }) };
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
      useCallback(callback, deps) {
        const index = cursor++;
        const previous = slots[index];
        if (!previous || deps.some((dependency, i) => !Object.is(previous.deps[i], dependency))) {
          slots[index] = { deps, callback };
        }
        return slots[index].callback;
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': {
      Platform: { OS: platform }, AppState: {
        get currentState() { return state.visible ? 'active' : 'background'; },
        addEventListener(event, listener) {
          assert.equal(event, 'change');
          appChanges.add(listener);
          return { remove: () => appChanges.delete(listener) };
        },
      },
      View: 'View', Text: 'Text',
    },
    'expo-router': { useNavigation: () => navigation },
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
    '../../lib/deviceLock': { useDeviceLock: () => ({ ...device, ...device.getSnapshot() }) },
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
  return { props, state, saves, query, press, confirmDate, render, appChanges, routeBlur,
    show(visible) {
      state.visible = visible;
      document.dispatchEvent(new Event('visibilitychange'));
      appChanges.forEach(listener => listener(visible ? 'active' : 'background'));
    },
    blur() { state.focused = false; routeBlur.forEach(listener => listener()); },
    unmount: () => slots.forEach(slot => slot?.cleanup?.()),
  };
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

test('a background or route-blur event retires preparation even after the page becomes active again', async () => {
  for (const [platform, retire] of [
    ['ios', screen => { screen.show(false); screen.show(true); }],
    ['web', screen => { screen.show(false); screen.show(true); }],
    ['web', screen => { screen.blur(); screen.state.focused = true; }],
  ]) {
    const pending = Promise.withResolvers();
    const signals = [];
    const screen = calendarView({ platform, onSave: async (present, options) => {
      signals.push(options.signal);
      if (signals.length === 1) await pending.promise;
      return present();
    } });
    await tick();
    screen.confirmDate();
    const action = platform === 'web' ? 'Download calendar file' : 'Save or share calendar file';
    screen.press(action);
    retire(screen);
    assert.equal(signals[0].aborted, true);
    pending.resolve();
    await tick();
    assert.deepEqual(screen.saves, []);
    screen.press(action);
    await tick();
    assert.equal(screen.saves.length, 1);
    assert.equal(signals[1].aborted, false);
    screen.unmount();
    assert.equal(screen.appChanges.size, 0);
    assert.equal(screen.routeBlur.size, 0);
  }
});

test('a new native resume generation or a failed live predicate permanently retires the file', async () => {
  for (const reason of ['resume', 'focus', 'visibility', 'lock', 'date']) {
    const pending = Promise.withResolvers();
    const check = Promise.withResolvers();
    const screen = calendarView({ platform: 'ios', onSave: (present, { signal }) => {
      check.resolve({ present, signal });
      return pending.promise;
    } });
    await tick();
    screen.confirmDate();
    screen.press('Save or share calendar file');
    const { present, signal } = await check.promise;
    const field = { resume: 'resumeGeneration', focus: 'focused', visibility: 'visible', lock: 'unlocked', date: 'reportingDay' }[reason];
    const initial = screen.state[field];
    screen.state[field] = reason === 'resume' ? 2 : reason === 'date' ? chosen : false;
    assert.equal(present(), false, reason);
    assert.equal(signal.aborted, true, reason);
    if (reason !== 'resume') screen.state[field] = initial;
    assert.equal(present(), false, reason);
    pending.resolve(false);
    await tick();
    assert.deepEqual(screen.saves, []);
    assert.notEqual(screen.query('Button', 'Save or share calendar file').disabled, true);
    screen.unmount();
  }
});

test('native lifecycle changes leave a started calendar share with the system chooser', async () => {
  const chooser = Promise.withResolvers();
  const handoff = Promise.withResolvers();
  const screen = calendarView({ platform: 'ios', onSave: async (present, options) => {
    assert.equal(present(), true);
    handoff.resolve(options.signal);
    await chooser.promise;
    return true;
  } });
  await tick();
  screen.confirmDate();
  screen.press('Save or share calendar file');
  const signal = await handoff.promise;
  screen.show(false);
  screen.blur();
  screen.state.resumeGeneration++;
  screen.state.unlocked = false;
  assert.equal(screen.query('BudgetDialog').busy, true);
  assert.equal(screen.query('Button', 'Cancel preparation'), undefined);
  screen.query('BudgetDialog').close();
  assert.equal(signal.aborted, false);
  screen.show(true);
  screen.state.focused = true;
  screen.state.unlocked = true;
  chooser.resolve();
  await tick();
  assert.equal(screen.saves.length, 1);
  assert.ok(screen.query('Text', 'If you saved a copy, open it in your calendar to add the event.'));
  screen.unmount();
  assert.equal(signal.aborted, false);
});
