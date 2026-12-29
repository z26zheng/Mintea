import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';
import { deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';

const source = new URL('../apps/mintea/components/BankAvailability.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function view(platform = 'web') {
  const slots = [];
  const navigationEvents = new EventTarget();
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  let effects = [];
  let cursor = 0;
  let focused = true;
  let revision = 0;
  let queryViewer = 'reader';
  let sessionScope = {};
  let device = { appState: 'active', preference: 'off', userId: queryViewer, locked: false, privacyReady: true };
  const appListeners = new Set();
  const app = {
    currentState: 'active',
    addEventListener(_event, handler) {
      appListeners.add(handler);
      return { remove() { appListeners.delete(handler); } };
    },
  };
  const monitor = { getSnapshot: () => ({ status: 'ready', revision }) };
  const navigation = {
    isFocused: () => focused,
    addListener(type, listen) {
      navigationEvents.addEventListener(type, listen);
      return () => navigationEvents.removeEventListener(type, listen);
    },
  };
  const same = (before, after) => before && after.every((value, index) => Object.is(value, before[index]));
  const node = (type, props) => ({ type, props });
  function useMemo(compute, deps) {
    const index = cursor++;
    if (!same(slots[index]?.deps, deps)) slots[index] = { deps, value: compute() };
    return slots[index].value;
  }
  function useEffect(effect, deps) {
    const index = cursor++;
    const previous = slots[index];
    if (!same(previous?.deps, deps)) effects.push(() => {
      previous?.cleanup?.();
      slots[index] = { deps, cleanup: effect() };
    });
  }
  const modules = {
    react: {
      useId: () => 'check-details',
      useRef: (current) => slots[cursor++] ??= { current },
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (next) => { slots[index] = next; }];
      },
      useMemo,
      useCallback: (callback, deps) => useMemo(() => callback, deps),
      useEffect,
      useLayoutEffect: useEffect,
      useSyncExternalStore: (_subscribe, read) => read(),
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => navigation },
    'react-native': {
      Platform: { OS: platform }, AppState: app,
      Text: 'Text', View: 'View',
    },
    '../lib/auth': { useAuth: () => {
      const captured = sessionScope;
      return { queryViewer, sessionScope, isCurrentSession: () => captured === sessionScope };
    } },
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ ...monitor.getSnapshot(), monitor }) },
    '../lib/deviceLock': { useDeviceLock: () => platform === 'web' ? null : { ...device, getSnapshot: readLock } },
    '../lib/deviceLockState': { deviceLockCoversSession },
    './ui': { Button: 'Button' },
  };
  function readLock() { return device; }
  const exports = {};
  new Function('exports', 'require', 'document', outputText)(exports, (name) => modules[name], page);
  function children(tree) {
    if (!tree?.props) return [];
    return [tree, ...[tree.props.children].flat(Infinity).flatMap(children)];
  }

  return {
    show(props) {
      cursor = 0;
      effects = [];
      const tree = children(exports.BankAvailability(props));
      effects.forEach((effect) => effect());
      return {
        button: tree.find(({ type }) => type === 'Button')?.props,
        status: tree.find(({ props }) => props.role === 'status')?.props.children,
        note: tree.find(({ props }) => props.nativeID === 'check-details')?.props.children,
      };
    },
    blur() { focused = false; navigationEvents.dispatchEvent(new Event('blur')); },
    refocus() { focused = true; },
    switchReader() { queryViewer = 'other'; sessionScope = {}; },
    changeAccess() { revision++; },
    lock() { device = { ...device, preference: 'on', locked: true }; },
    background() {
      app.currentState = 'background';
      device = { ...device, appState: 'background' };
      for (const handler of appListeners) handler('background');
    },
    dispose() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

test('manual availability checks are optional and never show a legacy or failed result as available', async (t) => {
  const ui = view();
  t.after(ui.dispose);
  const replies = [undefined, new Error('internal service error'), { availability: 'available', periodEndsAt: null }];
  let calls = 0;
  const props = { async check() { const result = replies[calls++]; if (result instanceof Error) throw result; return result; } };
  const initial = ui.show(props);
  assert.equal(calls, 0);
  assert.equal(initial.button.label, 'Check availability');
  assert.equal(initial.button.describedBy, 'check-details');
  assert.match(initial.note, /Only starting setup can reserve a slot/);
  for (const expected of [/Couldn’t verify/, /Couldn’t verify/, /Setup was available at this check/]) {
    const { button } = ui.show(props);
    button.onPress();
    button.onPress();
    await flush();
    assert.match(ui.show(props).status, expected);
  }
  assert.equal(calls, 3);
});

test('only the still-current availability check reports an outcome for the bank review', async (t) => {
  for (const retire of [null, (ui) => ui.blur(), (ui) => ui.switchReader()]) {
    const ui = view();
    t.after(ui.dispose);
    const reply = Promise.withResolvers();
    const scope = { phase: 'pending' };
    const recorded = [];
    const enrollment = {
      beginReviewAvailabilityCheck(review) {
        assert.equal(review, scope);
        return (availability) => recorded.push(availability);
      },
    };
    const props = { scope, enrollment, check: () => reply.promise };
    ui.show(props).button.onPress();
    retire?.(ui);
    ui.show(props);
    reply.resolve({ availability: 'unavailable', periodEndsAt: null });
    await reply.promise;
    assert.deepEqual(recorded, retire ? [] : ['unavailable']);
  }
});

test('the disconnect review automatically shows a verified full UTC date without predicting availability', async (t) => {
  const ui = view();
  t.after(ui.dispose);
  let calls = 0;
  const props = { automatic: true, async check() {
    calls++;
    return { availability: 'unavailable', periodEndsAt: '2099-10-03T14:05:06.000Z' };
  } };
  assert.equal(ui.show(props).button, undefined);
  await flush();
  assert.match(ui.show({ ...props, check: () => props.check() }).status, /October 3, 2099 at 2:05:06 PM UTC\. Availability needs review after it ends\./);
  assert.equal(calls, 1);
  ui.blur();
  assert.equal(ui.show(props).status, undefined);
});

test('only a current, explicit positive check can clear an enrollment pause', async (t) => {
  const ui = view();
  t.after(ui.dispose);
  let revision = 1;
  const cleared = [];
  const enrollment = {
    subscribe: () => () => {}, getEnrollmentPauseRevision: () => revision,
    clearEnrollmentPause: (value) => cleared.push(value),
  };
  const positive = { availability: 'available', periodEndsAt: null };
  const reply = Promise.withResolvers();
  const results = [positive, { availability: 'unavailable', periodEndsAt: null }, undefined, reply.promise, positive];
  const props = { enrollment, reviewRequired: true, async check() { return results.shift(); } };

  ui.show({ ...props, automatic: true });
  await flush();
  assert.deepEqual(cleared, []);

  for (const message of [/New bank setup is paused/, /Couldn’t verify/]) {
    ui.show(props).button.onPress();
    await flush();
    assert.match(ui.show(props).status, message);
    assert.deepEqual(cleared, []);
  }

  ui.show(props).button.onPress();
  revision++;
  reply.resolve(positive);
  await flush();
  assert.equal(ui.show(props).status, undefined);
  assert.deepEqual(cleared, []);

  ui.show(props).button.onPress();
  await flush();
  assert.deepEqual(cleared, [2]);
  assert.match(ui.show(props).status, /Setup was available.*Review the earlier connection/);
  revision++;
  assert.equal(ui.show(props).status, undefined);
});

test('availability and the verified period expire separately without polling', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2027-10-03T14:05:06.000Z') });
  const ui = view();
  t.after(ui.dispose);
  let calls = 0;
  const props = { async check() {
    calls++;
    return { availability: 'available', periodEndsAt: '2027-10-03T14:07:06.000Z' };
  } };
  ui.show(props).button.onPress();
  await flush();
  assert.match(ui.show(props).status, /Setup was available.*2:07:06 PM UTC/);
  t.mock.timers.tick(60_000);
  assert.match(ui.show(props).status, /2:07:06 PM UTC/);
  assert.doesNotMatch(ui.show(props).status, /Setup was available/);
  t.mock.timers.tick(60_000);
  assert.equal(ui.show(props).status, undefined);
  assert.equal(calls, 1);
});

for (const platform of ['web', 'ios', 'android']) test(`${platform} setup requires a fresh positive check within the service window`, async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2027-10-03T14:05:06.000Z') });
  const ui = view(platform);
  t.after(ui.dispose);
  let available;
  let canStartSetup;
  const replies = [
    { availability: 'unavailable', periodEndsAt: null },
    { availability: 'unknown', periodEndsAt: null },
    { availability: 'available', periodEndsAt: '2027-10-03T14:05:36.000Z' },
  ];
  const props = { check: async () => replies.shift(), renderSetup(value, control, guard) {
    available = value;
    canStartSetup = guard;
    return control;
  } };
  assert.equal(ui.show({ ...props, check: undefined }).button, undefined);
  assert.equal(canStartSetup(), false);
  const unopened = ui.show({ ...props, showCheck: false });
  assert.equal(unopened.button, undefined);
  assert.equal(available, false);
  for (const expected of [false, false, true]) {
    const { button } = ui.show(props);
    assert.equal(button.label, 'Check bank linking availability');
    assert.equal(available, false);
    button.onPress();
    await flush();
    const { status } = ui.show(props);
    assert.equal(available, expected);
    assert.equal(canStartSetup(), expected);
    if (!expected) assert.match(status, /manual account or import statements for free/);
  }
  const verified = canStartSetup;
  t.mock.timers.tick(30_000);
  assert.equal(verified(), false, 'an old press handler cannot use an expired result');
  assert.equal(ui.show(props).status, undefined);
  assert.equal(available, false);
});

for (const platform of ['ios', 'android']) test(`${platform} keeps a positive check after clearing a pause and retires it on a new denial or background`, async (t) => {
  const ui = view(platform);
  t.after(ui.dispose);
  let pauseRevision = 4;
  let paused = true;
  let canStart;
  const props = {
    check: async () => ({ availability: 'available', periodEndsAt: null }),
    enrollment: {
      subscribe: () => () => {}, getEnrollmentPauseRevision: () => pauseRevision,
      clearEnrollmentPause(revision) { assert.equal(revision, pauseRevision); paused = false; },
    },
    renderSetup(available, control, guard) { canStart = guard; assert.equal(available, guard()); return control; },
  };
  ui.show(props).button.onPress();
  await flush();
  ui.show(props);
  assert.equal(paused, false);
  assert.equal(canStart(), true);
  const beforeDenial = canStart;
  pauseRevision++;
  paused = true;
  assert.equal(beforeDenial(), false);
  ui.show(props).button.onPress();
  await flush();
  ui.show(props);
  assert.equal(paused, false);
  assert.equal(canStart(), true);
  ui.background();
  assert.equal(canStart(), false);
  assert.equal(ui.show(props).button.disabled, true);
});

test('availability replies are discarded after blur, access changes, reader changes, or native lock', async (t) => {
  for (const retire of ['blur', 'changeAccess', 'switchReader', 'lock']) {
    const ui = view(retire === 'lock' ? 'ios' : 'web');
    t.after(ui.dispose);
    const reply = Promise.withResolvers();
    const enrollment = {
      subscribe: () => () => {}, getEnrollmentPauseRevision: () => 1,
      clearEnrollmentPause: () => assert.fail('A stale view cannot clear the pause'),
    };
    const props = { check: () => reply.promise, enrollment };
    ui.show(props).button.onPress();
    ui[retire]();
    ui.show(props);
    reply.resolve({ availability: 'available', periodEndsAt: '2099-10-03T14:05:06.000Z' });
    await flush();
    if (retire === 'blur') ui.refocus();
    assert.equal(ui.show(props).status, undefined, retire);
  }
});
