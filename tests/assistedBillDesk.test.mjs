import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';
import * as desk from '../apps/mintea/lib/assistedBillDesk.ts';
import { moveInlineRadio } from '../apps/mintea/lib/choiceKeyboard.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const source = (name) => readFileSync(new URL(`../apps/mintea/${name}`, import.meta.url), 'utf8');
const now = Date.parse('2026-12-22T20:00:00Z');
const item = {
  id: 'case-key', revision: 2, kind: 'negotiate', currency: 'CAD', reference: 'MT-SYNTHETIC', status: 'working',
  assigned_until: '2026-12-22T21:00:00Z', expires_at: '2026-12-23T20:00:00Z', contacted: false,
  provider: { id: 'isp-ca', name: 'Example ISP', market: 'Canada', channel: 'online', url: 'https://support.example.test' },
};
const snapshot = { intake_enabled: true, available_until: '2026-12-22T22:00:00Z', queue: [], assigned: [item] };
const check = {
  case_id: item.id, revision: item.revision, kind: item.kind, provider: item.provider,
  reference: item.reference, checked_until: '2026-12-22T20:05:00Z',
};
const empty = () => {};
const quoteInput = {
  monthly: '35.00', intro: '25,00', introMonths: '3', setup: '10', exit: '20', commitment: '12', expiry: '2027-01-02',
  renewal: 'month_to_month', service: 'same',
};

function deskUi(name, { platform = 'web', width = 1024, fontScale = 1 } = {}) {
  const slots = [];
  let cursor = 0;
  const node = (type, props) => ({ type, props });
  const modules = {
    react: { useState(initial) {
      const position = cursor++;
      if (!(position in slots)) slots[position] = initial;
      return [slots[position], (value) => { slots[position] = typeof value === 'function' ? value(slots[position]) : value; }];
    } },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View',
      useWindowDimensions: () => ({ width, fontScale }) },
    '@mintea/core': { addBillDays, isValidIsoDate },
    '../AssistedBillHistory': { AssistedBillOffer: 'AssistedBillOffer' },
    '../BillDateInput': { BillDateInput: 'BillDateInput' },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../ui': { Button: 'Button', DecorativeIcon: 'DecorativeIcon', ErrorNotice: 'ErrorNotice', Field: 'Field' },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/assistedBillDesk': desk,
    '../../lib/choiceKeyboard': { moveInlineRadio },
    './DeskQuoteForm': { DeskCheck: 'DeskCheck', DeskChoice: 'DeskChoice', DeskQuoteForm: 'DeskQuoteForm' },
  };
  const file = name === 'DeskChoice' ? 'DeskQuoteForm' : name;
  const { outputText } = ts.transpileModule(source(`components/serviceDesk/${file}.tsx`), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((module) => {
    assert.ok(Object.hasOwn(modules, module), module);
    return modules[module];
  }, exports);
  function screen(props) {
    cursor = 0;
    const elements = [];
    const texts = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (typeof element === 'string' || typeof element === 'number') { texts.push(element); return; }
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props));
      elements.push(element);
      visit(element.props.children);
    }
    visit(exports[name](props));
    return {
      text: texts.join(' '),
      tags: elements,
      get: (tag, label) => elements.find((element) =>
        element.type === tag && (label === undefined || element.props.label === label))?.props,
    };
  }
  return { screen, exports };
}

function deskWorkspace(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mounted = new Map();
  const layouts = [];
  const effects = [];
  const calls = [];
  const intervals = new Map();
  const dismiss = t.mock.fn();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  let slots;
  let cursor = 0;
  let focused = true;
  let auth = { staffId: 'test-staff', scope: {} };
  let id = 0;
  function memo(create, deps) {
    const index = cursor++;
    const prior = slots[index];
    if (!prior || deps.some((value, i) => !Object.is(value, prior.deps[i]))) slots[index] = { value: create(), deps };
    return slots[index].value;
  }
  function queueEffect(queue, effect, deps) {
    const state = slots;
    const index = cursor++;
    const prior = state[index];
    if (prior && deps.every((value, i) => Object.is(value, prior.deps[i]))) return;
    queue.push(() => {
      prior?.cleanup?.();
      state[index] = { deps, cleanup: effect() };
    });
  }
  const react = {
    useCallback: (callback, deps) => memo(() => callback, deps),
    useEffect: (effect, deps) => queueEffect(effects, effect, deps),
    useLayoutEffect: (effect, deps) => queueEffect(layouts, effect, deps),
    useState(initial) {
      const state = slots;
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], (value) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
  };
  const client = { rpc: (name, input) => ({ abortSignal(signal) {
    const result = Promise.withResolvers();
    calls.push({ name, input, signal, finish: (data) => result.resolve({ data, error: null }),
      reject: (code, status) => result.resolve({ error: { code }, status }) });
    return result.promise;
  } }) };
  const navigation = { isFocused: () => focused };
  const node = (type, props, key) => ({ type, props, key });
  const modules = {
    react, 'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Platform: { OS: 'web' }, ScrollView: 'ScrollView', Text: 'Text', View: 'View',
      useWindowDimensions: () => ({ width: 390, fontScale: 1 }) },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => navigation },
    'expo-crypto': { randomUUID: () => `request-${++id}` },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' }, '@mintea/core': { formatFullDate: (day) => day },
    '../components/AssistedBillHistory': { AssistedBillOffer: 'AssistedBillOffer' },
    '../components/budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../components/DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../components/serviceDesk/DeskRequestDialog': { DeskRequestDialog: 'DeskRequestDialog' },
    '../components/ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice', IconButton: 'IconButton', Loading: 'Loading' },
    '../lib/auth': { useAuth() {
      const current = auth;
      return { client, isCurrentSession: () => auth === current, queryViewer: current.staffId, mfaStatus: 'ready',
        session: { user: { id: current.staffId } }, sessionScope: current.scope };
    } },
    '../lib/assistedBillDesk': desk, '../lib/requestDeadline': { withRequestDeadline },
    '../lib/useDismiss': { useDismiss: () => dismiss }, '../lib/deviceLock': { useDeviceLock: () => undefined }, '../lib/deviceLockState': {},
  };
  const { outputText } = ts.transpileModule(source('app/service-desk.tsx'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const Route = new Function('require', 'exports', 'Date', 'document', 'setInterval', 'clearInterval', `${outputText}
return ServiceDesk;`)(
    (module) => { assert.ok(Object.hasOwn(modules, module), module); return modules[module]; }, {},
    class extends Date { static now() { return now; } }, document,
    (callback, duration) => { intervals.set(duration, callback); return duration; }, (interval) => intervals.delete(interval),
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  function unmount(component, instance) {
    for (const slot of instance.slots) slot?.cleanup?.();
    mounted.delete(component);
  }
  t.after(() => { for (const [component, instance] of mounted) unmount(component, instance); });

  function screen() {
    const seen = new Set();
    const elements = [];
    const texts = [];
    function visit(element, parent) {
      if (Array.isArray(element)) return element.forEach((child) => visit(child, parent));
      if (typeof element === 'string' || typeof element === 'number') { texts.push(element); return; }
      if (!element?.props) return;
      if (typeof element.type === 'function') {
        const previous = mounted.get(element.type);
        // Match the route key and parent mount so a route or visibility change
        // runs cleanup and cannot reuse the previous workspace's hook state.
        const same = previous && previous.key === element.key && previous.parent === parent;
        if (previous && !same) unmount(element.type, previous);
        const instance = same ? previous : { key: element.key, parent, slots: [] };
        mounted.set(element.type, instance);
        seen.add(element.type);
        slots = instance.slots;
        cursor = 0;
        return visit(element.type(element.props), instance);
      }
      elements.push(element);
      visit(element.props.children, parent);
    }
    visit(Route());
    for (const [component, instance] of mounted) {
      if (!seen.has(component)) unmount(component, instance);
    }
    for (const effect of [...layouts.splice(0), ...effects.splice(0)]) effect();
    return {
      text: texts.join(' '),
      get: (type, label) => elements.find((element) => element.type === type &&
        (label === undefined || element.props.label === label))?.props,
    };
  }
  return { screen, calls, dismiss, poll: () => intervals.get(15_000)(), settle,
    async timeout() { t.mock.timers.tick(15_000); await settle(); },
    leave() { focused = false; return screen(); },
    reopen() { focused = true; return screen(); },
    show(visible) {
      document.visibilityState = visible ? 'visible' : 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      return screen();
    },
    signIn(staffId = auth.staffId) { auth = { staffId, scope: {} }; return screen(); },
  };
}

const queued = { ...item, created_at: '2026-12-22T19:00:00Z', status: 'queued', assigned_until: null };
const availableDesk = { ...snapshot, queue: [queued], assigned: [] };

test('the desk stops checking on deadline and ignores a late reply without polling over an in-flight read', async (t) => {
  const view = deskWorkspace(t);
  assert.equal(view.screen().get('Loading').label, 'Checking verified staff access…');
  const [stalled] = view.calls;
  view.poll();
  view.poll();
  assert.equal(view.calls.length, 1);
  assert.equal(stalled.signal.aborted, false);
  await view.timeout();
  assert.equal(stalled.signal.aborted, true);
  const unavailable = view.screen();
  assert.match(unavailable.get('ErrorNotice').message, /Checking staff access took too long/);
  assert.equal(unavailable.get('Loading'), undefined);
  unavailable.get('ErrorNotice').onRetry();
  view.calls.at(-1).finish(availableDesk);
  await view.settle();
  assert.match(view.screen().text, /Example ISP/);
  view.poll();
  await view.timeout();
  assert.doesNotMatch(view.screen().text, /Example ISP/);
  stalled.finish(availableDesk);
  await view.settle();
  assert.doesNotMatch(view.screen().text, /Example ISP/);
});

test('a stalled case write allows closing and can replay only its checked request ID and payload', async (t) => {
  const view = deskWorkspace(t);
  view.screen();
  view.calls[0].finish(availableDesk);
  await view.settle();
  const claim = view.screen().get('Button', 'Claim request').onPress;
  view.poll();
  const superseded = view.calls.at(-1);
  claim();
  const original = view.calls.at(-1);
  assert.equal(superseded.signal.aborted, true);
  assert.equal(original.name, 'assisted_bill_staff_case');
  await view.settle();
  assert.equal(view.screen().get('ErrorNotice'), undefined);
  assert.equal(view.screen().get('IconButton', 'Close service desk').disabled, true);
  await view.timeout();
  assert.equal(original.signal.aborted, true);
  const uncertain = view.screen();
  assert.match(uncertain.text, /Could not confirm the request update/);
  assert.doesNotMatch(uncertain.text, /Example ISP|assigned to you/i);
  assert.equal(uncertain.get('IconButton', 'Close service desk').disabled, false);
  assert.equal(uncertain.get('Button', 'Retry same action'), undefined);
  claim();
  assert.equal(view.calls.filter(({ name }) => name === original.name).length, 1);
  view.calls.at(-1).finish(availableDesk);
  await view.settle();
  assert.equal(view.screen().get('Button', 'Claim request').disabled, true);
  view.screen().get('Button', 'Retry same action').onPress();
  const retry = view.calls.at(-1);
  assert.equal(retry.name, original.name);
  assert.deepEqual(retry.input, original.input);
  retry.finish(queued.id);
  await view.settle();
  view.calls.at(-1).finish({ ...snapshot, assigned: [{ ...item, revision: queued.revision + 1 }] });
  await view.settle();
  original.finish(queued.id);
  await view.settle();
  assert.match(view.screen().text, /Request assigned to you/);
  assert.equal(view.screen().get('Button', 'Retry same action'), undefined);
});

test('staff can review a delayed offer and continue without replaying it', async (t) => {
  const view = deskWorkspace(t);
  const available = { ...snapshot, assigned: [{ ...item, contacted: true, created_at: queued.created_at }] };
  view.screen();
  view.calls[0].finish(available);
  await view.settle();
  const offer = { monthly_cents: 3500, expires_on: '2026-12-24' };
  view.screen().get('Button', 'Enter offer').onPress();
  view.screen().get('DeskRequestDialog').save({ action: 'quote', result: offer });
  view.calls.at(-1).reject('');
  await view.settle();
  assert.equal(view.screen().get('AssistedBillOffer'), undefined);
  view.calls.at(-1).finish(available);
  await view.settle();
  const review = view.screen();
  assert.match(review.text, /Publish verified offer/);
  assert.deepEqual(review.get('AssistedBillOffer').quote, { type: 'quote', ...offer });
  assert.equal(review.get('AssistedBillOffer').currency, 'CAD');
  const oldRetry = review.get('Button', 'Retry same action').onPress;
  review.get('Button', 'Continue without retrying').onPress();
  assert.equal(view.calls.at(-1).name, 'assisted_bill_staff_queue');
  view.calls.at(-1).finish(available);
  await view.settle();
  oldRetry();
  assert.equal(view.calls.filter(({ name }) => name === 'assisted_bill_staff_case').length, 1);
  assert.match(view.screen().text, /No retry sent/);
  assert.equal(view.screen().get('Button', 'End shift').disabled, false);
  assert.equal(view.screen().get('AssistedBillOffer'), undefined);
});

test('an expired assignment keeps checking the exact publication receipt after an initial miss', async (t) => {
  const view = deskWorkspace(t);
  view.screen();
  view.calls[0].finish({ ...snapshot, assigned: [{ ...item, contacted: true }] });
  await view.settle();
  view.screen().get('Button', 'Enter offer').onPress();
  const submission = view.screen().get('DeskRequestDialog').save;
  submission({ action: 'quote', result: { monthly_cents: 3500 } });
  const write = view.calls.at(-1);
  write.reject('');
  await view.settle();
  assert.match(view.screen().text, /Could not confirm the request update/);
  const expired = { ...snapshot, assigned: [{ ...item, assigned_until: '2026-12-22T19:59:59Z' }] };
  view.calls.at(-1).finish(expired);
  await view.settle();
  const receipt = view.calls.at(-1);
  assert.equal(receipt.name, 'assisted_bill_staff_published');
  assert.deepEqual(receipt.input, write.input);
  assert.doesNotMatch(view.screen().text, /Result published/);
  receipt.finish(false);
  await view.settle();
  const unconfirmed = view.screen();
  assert.match(unconfirmed.text, /Could not confirm that the result was published/);
  assert.doesNotMatch(unconfirmed.text, /Result published|Example ISP|MT-SYNTHETIC/);
  assert.equal(unconfirmed.get('Button', 'Retry same action'), undefined);
  assert.equal(unconfirmed.get('AssistedBillOffer'), undefined);
  submission({ action: 'quote', result: { monthly_cents: 3500 } });
  unconfirmed.get('Button', 'Check publication').onPress();
  view.calls.at(-1).finish(expired);
  await view.settle();
  const recheck = view.calls.at(-1);
  assert.equal(recheck.name, receipt.name);
  assert.deepEqual(recheck.input, write.input);
  recheck.finish(true);
  await view.settle();
  assert.match(view.screen().text, /Result published for the owner/);
  assert.equal(view.screen().get('Button', 'Check publication'), undefined);
  assert.equal(view.calls.filter(({ name }) => name === 'assisted_bill_staff_case').length, 1);
});

const quoteReadyDesk = { ...snapshot, assigned: [{ ...item, contacted: true, created_at: queued.created_at }] };

async function dispatchOffer(view) {
  if (!view.screen().get('Button', 'Enter offer')) {
    view.calls.at(-1).finish(quoteReadyDesk);
    await view.settle();
  }
  view.screen().get('Button', 'Enter offer').onPress();
  const save = view.screen().get('DeskRequestDialog').save;
  save({ action: 'quote', result: { monthly_cents: 3500, expires_on: '2026-12-24' } });
  return { write: view.calls.at(-1), save };
}

test('returning to the desk checks an interrupted publication before presenting an exact replay', async (t) => {
  const view = deskWorkspace(t);
  const { write, save } = await dispatchOffer(view);
  assert.equal(write.name, 'assisted_bill_staff_case');
  assert.equal(view.show(false).text, '');
  assert.equal(write.signal.aborted, true);
  const returned = view.show(true);
  const check = view.calls.at(-1);
  assert.equal(check.name, 'assisted_bill_staff_queue');
  assert.match(returned.text, /Could not confirm the request update/);
  assert.doesNotMatch(returned.text, /Example ISP|MT-SYNTHETIC|Result published/);
  assert.equal(returned.get('AssistedBillOffer'), undefined);
  assert.equal(returned.get('Button', 'Retry same action'), undefined);

  // The old transport ignores abort and delivers its successful reply after remount.
  write.finish(item.id);
  save({ action: 'quote', result: { monthly_cents: 4400, expires_on: '2026-12-24' } });
  await view.settle();
  assert.equal(view.calls.at(-1), check);
  assert.doesNotMatch(view.screen().text, /Result published/);

  check.finish(quoteReadyDesk);
  await view.settle();
  const reviewed = view.screen();
  assert.equal(reviewed.get('AssistedBillOffer').quote.monthly_cents, 3500);
  reviewed.get('Button', 'Retry same action').onPress();
  const retry = view.calls.at(-1);
  assert.equal(retry.name, write.name);
  assert.deepEqual(retry.input, write.input);
  reviewed.get('Button', 'Retry same action').onPress();
  assert.equal(view.calls.filter(({ name }) => name === write.name).length, 2);
  retry.finish(item.id);
  await view.settle();
  view.calls.at(-1).finish({ ...snapshot, assigned: [] });
  await view.settle();
  assert.match(view.screen().text, /Result published for the owner/);
  assert.equal(view.screen().get('AssistedBillOffer'), undefined);
});

test('a reopened desk confirms the interrupted offer only from its exact receipt after the assignment revision changes', async (t) => {
  const view = deskWorkspace(t);
  const { write } = await dispatchOffer(view);
  view.leave();
  assert.equal(write.signal.aborted, true);
  view.reopen();
  view.calls.at(-1).finish({ ...quoteReadyDesk, assigned: [{ ...quoteReadyDesk.assigned[0], revision: item.revision + 1 }] });
  await view.settle();
  const receipt = view.calls.at(-1);
  assert.equal(receipt.name, 'assisted_bill_staff_published');
  assert.deepEqual(receipt.input, write.input);
  assert.equal(view.screen().get('AssistedBillOffer'), undefined);
  assert.equal(view.screen().get('Button', 'Retry same action'), undefined);
  receipt.finish(true);
  await view.settle();
  const updated = view.screen();
  assert.match(updated.text, /Result published for the owner/);
  assert.equal(updated.get('AssistedBillOffer'), undefined);
  assert.equal(updated.get('Button', 'Retry same action'), undefined);
  assert.equal(updated.get('Button', 'Enter offer').disabled, false);
  assert.equal(view.calls.filter(({ name }) => name === write.name).length, 1);
});

test('the receipt check uses the exact failed cancellation and limitation publications', async (t) => {
  for (const [button, command] of [
    ['Post cancellation steps', { action: 'cancellation_steps', result: { next_step: 'cancel_online' } }],
    ['Report limitation', { action: 'unavailable', result: { reason: 'owner_required' } }],
  ]) await t.test(command.action, async (scenario) => {
    const view = deskWorkspace(scenario);
    view.screen();
    view.calls[0].finish({ ...snapshot, assigned: [{ ...item, kind: 'cancel' }] });
    await view.settle();
    view.screen().get('Button', button).onPress();
    view.screen().get('DeskRequestDialog').save(command);
    const write = view.calls.at(-1);
    write.reject('');
    await view.settle();
    view.calls.at(-1).finish({ ...snapshot, assigned: [] });
    await view.settle();
    const receipt = view.calls.at(-1);
    assert.equal(receipt.name, 'assisted_bill_staff_published');
    assert.deepEqual(receipt.input, write.input);
    assert.equal(view.screen().get('Button', 'Retry same action'), undefined);
    receipt.finish(false);
    await view.settle();
    view.poll();
    view.calls.at(-1).finish({ ...snapshot, assigned: [] });
    await view.settle();
    const recheck = view.calls.at(-1);
    assert.equal(recheck.name, receipt.name);
    assert.deepEqual(recheck.input, write.input);
    recheck.finish(true);
    await view.settle();
    assert.match(view.screen().text, /Result published for the owner/);
    assert.equal(view.calls.filter(({ name }) => name === write.name).length, 1);
  });
});

test('stopping an in-flight publication check ignores its late success and clears read-only recovery', async (t) => {
  const view = deskWorkspace(t);
  const { write } = await dispatchOffer(view);
  write.reject('');
  await view.settle();
  const deskWithoutAssignment = { ...snapshot, assigned: [] };
  view.calls.at(-1).finish(deskWithoutAssignment);
  await view.settle();
  const firstCheck = view.calls.at(-1);
  firstCheck.finish(false);
  await view.settle();

  const retry = view.screen().get('Button', 'Check publication').onPress;
  retry();
  view.calls.at(-1).finish(deskWithoutAssignment);
  await view.settle();
  const inFlight = view.calls.at(-1);
  assert.equal(inFlight.name, firstCheck.name);
  const stop = view.screen().get('Button', 'Stop checking');
  assert.equal(Boolean(stop.disabled), false);
  stop.onPress();
  assert.equal(inFlight.signal.aborted, true);
  inFlight.finish(true);
  await view.settle();
  assert.doesNotMatch(view.screen().text, /Result published|Could not confirm the request update/);
  assert.equal(view.screen().get('Button', 'Check publication'), undefined);
  assert.equal(view.screen().get('Button', 'Stop checking'), undefined);

  view.calls.at(-1).finish(deskWithoutAssignment);
  await view.settle();
  view.poll();
  view.calls.at(-1).finish(deskWithoutAssignment);
  await view.settle();
  assert.equal(view.screen().get('Button', 'End shift').disabled, false);
  assert.equal(view.calls.filter(({ name }) => name === inFlight.name).length, 2);
  assert.equal(view.calls.filter(({ name }) => name === write.name).length, 1);
});

test('a timed-out publication lookup can be rechecked without showing the retired draft', async (t) => {
  const view = deskWorkspace(t);
  const { write, save } = await dispatchOffer(view);
  write.reject('');
  await view.settle();
  view.calls.at(-1).finish({ ...snapshot, assigned: [] });
  await view.settle();
  const stalled = view.calls.at(-1);
  assert.equal(stalled.name, 'assisted_bill_staff_published');
  await view.timeout();
  assert.equal(stalled.signal.aborted, true);
  assert.match(view.screen().get('ErrorNotice').message, /Checking the publication took too long/);
  assert.doesNotMatch(view.screen().text, /Example ISP|MT-SYNTHETIC|Result published/);
  view.screen().get('Button', 'Check publication').onPress();
  view.calls.at(-1).finish(quoteReadyDesk);
  await view.settle();
  const retry = view.calls.at(-1);
  assert.equal(retry.name, stalled.name);
  assert.deepEqual(retry.input, write.input);
  assert.equal(view.screen().get('AssistedBillOffer'), undefined);
  assert.equal(view.screen().get('Button', 'Retry same action'), undefined);
  stalled.finish(true);
  await view.settle();
  assert.doesNotMatch(view.screen().text, /Result published/);
  retry.finish(false);
  await view.settle();
  save({ action: 'quote', result: { monthly_cents: 3500, expires_on: '2026-12-24' } });
  assert.match(view.screen().text, /Could not confirm that the result was published/);
  assert.equal(view.calls.filter(({ name }) => name === write.name).length, 1);
});

test('an interrupted publication lookup ignores late success across background and sign-in changes', async (t) => {
  const view = deskWorkspace(t);
  const { write } = await dispatchOffer(view);
  write.reject('');
  await view.settle();
  const unavailable = { ...snapshot, assigned: [] };
  view.calls.at(-1).finish(unavailable);
  await view.settle();
  const oldReceipt = view.calls.at(-1);
  assert.equal(oldReceipt.name, 'assisted_bill_staff_published');
  assert.equal(view.show(false).text, '');
  assert.equal(oldReceipt.signal.aborted, true);
  view.show(true);
  view.calls.at(-1).finish(unavailable);
  await view.settle();
  const resumed = view.calls.at(-1);
  assert.equal(resumed.name, oldReceipt.name);
  assert.deepEqual(resumed.input, write.input);
  oldReceipt.finish(true);
  await view.settle();
  assert.doesNotMatch(view.screen().text, /Result published/);
  view.signIn();
  assert.equal(resumed.signal.aborted, true);
  resumed.finish(true);
  view.calls.at(-1).finish(unavailable);
  await view.settle();
  assert.doesNotMatch(view.screen().text, /Result published|Could not confirm the request update|MT-SYNTHETIC/);
  assert.equal(view.calls.filter(({ name }) => name === write.name).length, 1);
});

test('publication receipt authorization or shift loss clears private recovery state', async (t) => {
  for (const code of ['42501', '55000']) await t.test(code, async (scenario) => {
    const view = deskWorkspace(scenario);
    const { write } = await dispatchOffer(view);
    write.reject('');
    await view.settle();
    view.calls.at(-1).finish({ ...snapshot, assigned: [] });
    await view.settle();
    const firstCheck = view.calls.at(-1);
    firstCheck.finish(false);
    await view.settle();
    view.screen().get('Button', 'Check publication').onPress();
    view.calls.at(-1).finish({ ...snapshot, assigned: [] });
    await view.settle();
    const denied = view.calls.at(-1);
    assert.equal(denied.name, 'assisted_bill_staff_published');
    denied.reject(code);
    await view.settle();
    const unavailable = view.screen();
    assert.doesNotMatch(unavailable.text, /Result published|Could not confirm the request update|MT-SYNTHETIC/);
    assert.equal(unavailable.get('AssistedBillOffer'), undefined);
    assert.equal(unavailable.get('Button', 'Check publication'), undefined);
    assert.equal(unavailable.get('Button', 'Stop checking'), undefined);
    unavailable.get('ErrorNotice').onRetry();
    view.calls.at(-1).finish({ ...snapshot, available_until: null, assigned: [] });
    await view.settle();
    assert.equal(view.screen().get('Button', 'Start shift').disabled, false);
    assert.equal(view.calls.filter(({ name }) => name === denied.name).length, 2);
  });
});

test('an explicit access denial discards an interrupted offer even if staff access later returns', async (t) => {
  const view = deskWorkspace(t);
  const { write } = await dispatchOffer(view);
  view.show(false);
  view.show(true);
  view.calls.at(-1).reject('42501');
  await view.settle();
  const denied = view.screen();
  assert.match(denied.get('ErrorNotice').message, /Staff access requires a verified authenticator session/);
  assert.doesNotMatch(denied.text, /Could not confirm the request update|Example ISP|MT-SYNTHETIC/);
  assert.equal(denied.get('AssistedBillOffer'), undefined);

  denied.get('ErrorNotice').onRetry();
  view.calls.at(-1).finish(quoteReadyDesk);
  await view.settle();
  const restored = view.screen();
  assert.equal(restored.get('Button', 'Enter offer').disabled, false);
  assert.equal(restored.get('Button', 'Retry same action'), undefined);
  assert.equal(view.calls.filter(({ name }) => name === write.name).length, 1);
});

test('neither a new login for the same staff member nor another staff member receives an interrupted offer', async (t) => {
  const view = deskWorkspace(t);
  for (const replacement of [undefined, 'other-staff']) {
    const { write } = await dispatchOffer(view);
    view.signIn(replacement);
    assert.equal(write.signal.aborted, true);
    const returned = view.screen();
    assert.doesNotMatch(returned.text, /Could not confirm the request update|Example ISP/);
    assert.equal(returned.get('AssistedBillOffer'), undefined);
    const fresh = view.calls.at(-1);
    write.finish(item.id);
    fresh.finish(quoteReadyDesk);
    await view.settle();
    const verified = view.screen();
    assert.doesNotMatch(verified.text, /Result published|Could not confirm the request update/);
    assert.equal(verified.get('Button', 'Retry same action'), undefined);
    assert.equal(verified.get('AssistedBillOffer'), undefined);
    assert.equal(verified.get('Button', 'Enter offer').disabled, false);
  }
});

test('an unconfirmed shift reads the live sign-in state before offering shift actions again', async (t) => {
  const view = deskWorkspace(t);
  view.screen();
  view.calls[0].finish(snapshot);
  await view.settle();
  view.screen().get('Button', 'End shift').onPress();
  const shift = view.calls.at(-1);
  assert.equal(shift.name, 'assisted_bill_staff_shift');
  await view.timeout();
  assert.equal(shift.signal.aborted, true);
  assert.match(view.screen().text, /Could not confirm the shift change/);
  assert.equal(view.screen().get('Button', 'Start shift'), undefined);
  assert.equal(view.screen().get('IconButton', 'Close service desk').disabled, false);
  view.calls.at(-1).finish({ ...snapshot, available_until: null, assigned: [] });
  await view.settle();
  assert.match(view.screen().text, /This sign-in is off duty/);
  assert.equal(view.screen().get('Button', 'Start shift').disabled, false);
  assert.equal(view.calls.filter(({ name }) => name === shift.name).length, 1);
});

test('contact permission lookup times out, and leaving discards an in-flight reply', async (t) => {
  const view = deskWorkspace(t);
  view.screen();
  view.calls[0].finish(snapshot);
  await view.settle();
  view.screen().get('Button', 'Check contact permission').onPress();
  const first = view.screen().get('DeskRequestDialog').verify();
  await view.timeout();
  assert.equal(await first, undefined);
  assert.match(view.screen().get('DeskRequestDialog').error, /Checking contact permission took too long/);
  assert.equal(view.screen().get('DeskRequestDialog').busy, false);
  view.calls.at(-1).finish(snapshot);
  await view.settle();
  const second = view.screen().get('DeskRequestDialog').verify();
  const verification = view.calls.at(-1);
  view.leave();
  assert.equal(verification.signal.aborted, true);
  verification.finish(check);
  assert.equal(await second, undefined);
  assert.equal(view.calls.at(-1), verification);
});

test('contact permission is exact and expires on the earliest scope deadline', () => {
  assert.equal(desk.deskCanContact(check, item, snapshot, now), true);
  assert.equal(desk.deskCanContact(check, item, snapshot, now + 5 * 60_000), false);
  assert.equal(desk.deskCanContact(check, { ...item, revision: item.revision + 1 }, snapshot, now), false);
  assert.equal(desk.deskCanContact(check, { ...item, reference: 'MT-different' }, snapshot, now), false);
  assert.equal(desk.deskCanContact(check, item, { ...snapshot, intake_enabled: false }, now), false);
  assert.equal(desk.deskCanContact(check, item, { ...snapshot, assigned: [] }, now), false);
  assert.equal(desk.deskCanWork(item, { ...snapshot, available_until: '2026-12-22T19:00:00Z' }, now), false);
  assert.equal(desk.deskCanContact({ ...check, checked_until: '2026-12-22T21:00:01Z' }, item, snapshot, now), false);
  assert.equal(desk.deskCanContact({ ...check, kind: 'cancel' }, item, snapshot, now), false);
  for (const provider of [null, { ...item.provider, channel: 'support' },
    { ...item.provider, url: 'https://changed.example.test' }, { ...item.provider, scope_version: 'renewed' }]) {
    assert.equal(desk.deskCanContact({ ...check, provider }, item, snapshot, now), false);
  }
});

test('the contact RPC rejects a mismatched provider scope before returning its handoff', async () => {
  const signal = new AbortController().signal;
  let reply = check;
  const client = { rpc(name, input) {
    assert.equal(name, 'assisted_bill_staff_prepare_contact');
    assert.deepEqual(input, { p_case_id: item.id, p_revision: item.revision, p_reference: item.reference });
    return { abortSignal(observed) {
      assert.equal(observed, signal);
      return Promise.resolve({ data: reply, error: null });
    } };
  } };
  const read = () => desk.prepareBillDeskContact(client, item, signal);
  assert.equal(await read(), check);
  for (const invalid of [{ ...check, checked_until: 'invalid' }, { ...check, kind: 'cancel' },
    { ...check, provider: { ...check.provider, url: 'https://changed.example.test' } }]) {
    reply = invalid;
    await assert.rejects(read(), /Could not check contact permission/);
  }
});

test('handoff reveals a selectable provider channel and reference only after explicit approval and a current server check', async () => {
  let verifications = 0;
  const { screen } = deskUi('DeskRequestDialog');
  const props = { task: 'check-contact', item, snapshot, now, busy: false, error: '', close: empty, save: empty,
    verify: async () => { verifications++; return check; } };
  const getScreen = () => screen(props);
  assert.doesNotMatch(getScreen().text, /MT-SYNTHETIC|support\.example\.test/);
  getScreen().get('Button', 'Check permission now').onPress();
  assert.equal(verifications, 0);
  getScreen().get('DeskCheck').onChange(true);
  getScreen().get('Button', 'Check permission now').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(getScreen().text, /Current owner permission verified/);
  assert.match(getScreen().text, /MT-SYNTHETIC/);
  assert.match(getScreen().text, /support\.example\.test/);
  assert.equal(getScreen().tags.some(({ props }) => props.href || props.accessibilityRole === 'link'), false);
  props.now += 5 * 60_000;
  assert.doesNotMatch(getScreen().text, /MT-SYNTHETIC|support\.example\.test/);
  assert.match(getScreen().get('ErrorNotice').message, /expired/);
});

test('quote payload accepts bounded all-in terms and rejects incomplete, inconsistent and arbitrary inputs', () => {
  const { exports } = deskUi('DeskQuoteForm');
  const review = '2026-12-22';
  assert.deepEqual(exports.readDeskQuote(quoteInput, review), {
    monthly_cents: 3500, intro_cents: 2500, intro_months: 3, setup_cents: 1000, exit_cents: 2000,
    commitment_months: 12, expires_on: '2027-01-02', renewal: 'month_to_month', service: 'same', verified_terms: true,
  });
  for (const invalid of [
    { monthly: 'credit card identifier' }, { setup: '' }, { exit: '-1' }, { commitment: '0' }, { intro: '45' },
    { intro: '', introMonths: '3' }, { commitment: '12.5' }, { commitment: '37' }, { expiry: '2099-01-01' },
    { renewal: 'ends', commitment: '2' }, { monthly: '30,000' }, { service: '' },
  ]) assert.equal(exports.readDeskQuote({ ...quoteInput, ...invalid }, review), null, JSON.stringify(invalid));
});

test('a negotiation offer can be entered only after recorded contact on the assignment', () => {
  const calls = [];
  const { screen } = deskUi('DeskRequestDialog');
  const props = { task: 'quote', item, snapshot, now, busy: false, error: '', close: empty, save: (command) => calls.push(command) };
  const beforeContact = screen(props);
  assert.match(beforeContact.text, /Record actual provider contact for this assignment/);
  assert.equal(beforeContact.get('DeskQuoteForm'), undefined);
  const afterContact = screen({ ...props, item: { ...item, contacted: true } });
  const { exports } = deskUi('DeskQuoteForm');
  const quote = exports.readDeskQuote(quoteInput, '2026-12-22');
  afterContact.get('DeskQuoteForm').publish(quote);
  assert.deepEqual(calls, [{ action: 'quote', result: quote }]);
  assert.equal(desk.deskError('PT409'), desk.quoteContactRequired);
});

test('changing a shift distinguishes a stale sign-in from a changed case', async () => {
  const signal = new AbortController().signal;
  const client = { rpc: (name, args) => {
    assert.equal(name, 'assisted_bill_staff_shift');
    assert.deepEqual(args, { p_on_duty: false });
    return { abortSignal: (requestSignal) => {
      assert.equal(requestSignal, signal);
      return { error: { code: '40001' } };
    } };
  } };
  await assert.rejects(desk.setBillDeskShift(client, false, signal), /This sign-in no longer owns the shift/);
});

test('a publication receipt accepts only a boolean response', async () => {
  const signal = new AbortController().signal;
  const command = { action: 'unavailable', result: { reason: 'owner_required' } };
  for (const data of [true, false, 'true', { published: true }, null]) {
    const client = { rpc: (name, args) => {
      assert.equal(name, 'assisted_bill_staff_published');
      assert.deepEqual(args, {
        p_case_id: item.id, p_revision: item.revision, p_request_id: 'request-key',
        p_action: command.action, p_result: command.result,
      });
      return { abortSignal: (requestSignal) => {
        assert.equal(requestSignal, signal);
        return { data, error: null };
      } };
    } };
    const result = desk.readBillDeskPublication(client, item, 'request-key', command, signal);
    if (typeof data === 'boolean') assert.equal(await result, data);
    else await assert.rejects(result, /Could not check whether the result was published/);
  }
});

test('owner handoff and staff contact remain explicit actions and unsupported outcomes use structured reasons', () => {
  const make = (task, fixture = item) => {
    const calls = [];
    const { screen } = deskUi('DeskRequestDialog');
    return { calls, render: () => screen({ task, item: fixture, snapshot, now, busy: false, error: '', close: empty,
      save: (payload) => calls.push(payload) }) };
  };
  const contact = make('record-contact');
  contact.render().get('Button', 'Record provider contact').onPress();
  assert.deepEqual(contact.calls, []);
  contact.render().get('DeskCheck').onChange(true);
  contact.render().get('Button', 'Record provider contact').onPress();
  assert.deepEqual(contact.calls, [{ action: 'provider_contacted' }]);
  const cancel = make('cancel', { ...item, kind: 'cancel' });
  cancel.render().get('DeskCheck').onChange(true);
  cancel.render().get('Button', 'Publish cancellation steps').onPress();
  assert.deepEqual(cancel.calls, [{ action: 'cancellation_steps', result: { next_step: 'cancel_online' } }]);
  const limit = make('unavailable', { ...item, kind: 'cancel' });
  assert.equal(limit.render().get('DeskChoice').options.some(({ value }) => value === 'no_eligible_offer'), false);
  limit.render().get('DeskChoice').onChange('owner_required');
  limit.render().get('Button', 'Publish limitation').onPress();
  assert.deepEqual(limit.calls, [{ action: 'unavailable', result: { reason: 'owner_required' } }]);
});

test('the route and discovery entry use guarded access, foreground-only workspace state, and shared focus restoration', () => {
  const route = source('app/service-desk.tsx');
  const layout = source('app/_layout.tsx');
  const settings = source('components/settings/SettingsLinks.tsx');
  assert.match(route, /<RequireAuth><StaffDeskRoute \/><\/RequireAuth>/);
  assert.match(route, /focused && queryViewer && !retainingSession/);
  assert.match(route, /foreground \? <DeskWorkspace \/> : null/);
  assert.match(route, /deviceLockCoversSession\(device/);
  assert.doesNotMatch(route, /persist|localStorage|AsyncStorage|useQuery/);
  assert.match(layout, /DeviceLockScene sensitive=\{\["service-desk"/);
  assert.match(layout, /name="service-desk" options=\{\{ presentation: "modal"/);
  assert.match(settings, /rpc\('assisted_bill_staff_access'\)/);
  assert.match(settings, /staffAccess\.data && !staffAccess\.isError/);
  assert.match(settings, /rememberRoute\('\/service-desk'/);
  assert.match(settings, /nativeFocus\.remember\('service-desk'\)/);
});

test('quote preview requires a separate written-terms attestation before publishing', () => {
  const published = [];
  const { screen } = deskUi('DeskQuoteForm');
  const props = { currency: 'CAD', today: '2026-12-22', busy: false, publish: (quote) => published.push(quote), onReview: empty };
  const render = () => screen(props);
  const fields = {
    'Ongoing monthly charge': quoteInput.monthly, 'Introductory monthly charge': quoteInput.intro,
    'Introductory months': quoteInput.introMonths, 'Combined one-time charges': quoteInput.setup,
    'Maximum early exit fee': quoteInput.exit, 'Commitment in months': quoteInput.commitment,
  };
  for (const [label, value] of Object.entries(fields)) render().get('Field', label).onChangeText(value);
  render().get('BillDateInput').onChange(quoteInput.expiry);
  const choose = (label) => render().tags.find(({ type, props }) =>
    type === 'Pressable' && props.accessibilityRole === 'radio' && props.children.props.children === label).props.onPress();
  choose('Renews monthly');
  choose('Same service');
  render().get('Button', 'Review offer').onPress();
  assert.equal(render().get('AssistedBillOffer').quote.monthly_cents, 3500);
  render().get('Button', 'Publish verified offer').onPress();
  assert.deepEqual(published, []);
  render().tags.find(({ type, props }) => type === 'Pressable' && props.accessibilityRole === 'checkbox').props.onPress();
  render().get('Button', 'Publish verified offer').onPress();
  assert.equal(published[0].verified_terms, true);
});

test('quote choice groups use arrows and one enabled tab stop on web', () => {
  const options = [{ value: 'same', label: 'Same service' }, { value: 'bundle', label: 'Bundled service' }];
  for (const platform of ['web', 'ios', 'android']) {
    const { screen } = deskUi('DeskChoice', { platform });
    for (const value of ['', 'bundle']) {
      const view = screen({ label: 'Change in service', value, options, onChange: empty });
      const group = view.tags.find(({ props }) => props.accessibilityRole === 'radiogroup').props;
      const choices = view.tags.filter(({ props }) => props.accessibilityRole === 'radio').map(({ props }) => props);
      assert.equal(group.onKeyDown, platform === 'web' ? moveInlineRadio : undefined);
      assert.deepEqual(choices.map(({ tabIndex }) => tabIndex), platform === 'web'
        ? (value ? [-1, 0] : [0, -1]) : [undefined, undefined]);
      assert.deepEqual(choices.map(({ accessibilityState }) => accessibilityState.checked), [false, Boolean(value)]);
      const disabled = screen({ label: 'Change in service', value, options, onChange: empty, disabled: true });
      assert.deepEqual(disabled.tags.filter(({ props }) => props.accessibilityRole === 'radio').map(({ props }) => props.tabIndex),
        platform === 'web' ? [-1, -1] : [undefined, undefined]);
    }
  }
});

test('offer amount fields stack on phones and large text and share rows at normal desktop size', () => {
  for (const [width, fontScale, paired] of [[320, 1, false], [820, 2, false], [1024, 1, true]]) {
    const { screen } = deskUi('DeskQuoteForm', { width, fontScale });
    const view = screen({ currency: 'CAD', today: '2026-12-22', busy: false, publish: empty, onReview: empty });
    for (const label of ['Introductory monthly charge', 'Combined one-time charges', 'Maximum early exit fee']) {
      const field = view.get('Field', label);
      assert.equal(field.className, paired ? 'min-w-0 flex-1' : '');
    }
  }
});
