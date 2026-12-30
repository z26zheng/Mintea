import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as paymentCardText from '../packages/core/src/domain/paymentCardText.ts';

import * as refresh from '../apps/mintea/lib/refreshRecordedActivity.ts';
import { createManualRecordingStore } from '../apps/mintea/lib/manualRecordingStore.ts';
import * as requestDeadline from '../apps/mintea/lib/requestDeadline.ts';

const scope = 'reader:household:session';
const other = 'other:household:other-session';
const first = 'test-manual-recording-001';
const next = 'test-manual-recording-002';
const passEvent = () => new Promise((resolve) => setImmediate(resolve));

function disk() {
  let raw = null;
  return { getItem: () => raw, setItem: (_key, value) => { raw = value; }, removeItem: () => { raw = null; } };
}

test('manual recording metadata is scoped, bounded, serialized, expires and survives a fresh reader', async () => {
  let now = 1000;
  const storage = disk();
  const writer = createManualRecordingStore(storage, () => now);
  await Promise.all([writer.remember(scope, first), writer.remember(scope, next), writer.remember(other, first)]);
  const reader = createManualRecordingStore(storage, () => now);
  assert.equal((await reader.latest(scope)).requestId, next);
  assert.equal((await reader.latest(other)).requestId, first);
  assert.equal(await reader.latest('reader:household:replacement'), null);
  assert.ok(JSON.parse(storage.getItem()).every((entry) => Object.keys(entry).join() === 'scope,requestId,expiresAt'));
  await reader.forget(scope, next);
  assert.equal((await reader.latest(scope)).requestId, first);
  now += 60_000;
  await reader.remember(scope, first);
  assert.equal((await reader.latest(scope)).expiresAt, 1000 + 86_400_000);
  now = 1000 + 86_400_000;
  assert.equal(await reader.latest(scope), null);
  assert.equal(storage.getItem(), null);

  for (let n = 10; n < 19; n++) await reader.remember(scope, `test-manual-recording-0${n}`);
  assert.equal(JSON.parse(storage.getItem()).length, 8);
  storage.setItem(null, JSON.stringify([{ ...await reader.latest(scope), amount: 12345, description: 'private fixture' }]));
  await reader.latest(scope);
  assert.doesNotMatch(storage.getItem(), /amount|private fixture/);
});

test('manual recording adapters forward abort signals and validate lookup results', async () => {
  const path = '../packages/core/src/db/manualCapture.ts';
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((specifier) => {
    if (specifier === '@mintea/core/domain/paymentCardText') return paymentCardText;
    assert.equal(specifier, './client');
    return { unwrap: ({ data, error }) => {
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
      if (data == null) throw new Error('Query returned no data');
      return data;
    } };
  }, exports);
  const signal = new AbortController().signal;
  const id = '527daf08-4dfe-4073-9921-f847614063b9';
  let response;
  const client = { rpc(name, parameters) {
    assert.equal(name, 'check_manual_recording');
    assert.deepEqual(parameters, { p_household_id: 'home', p_request_id: first });
    return { async abortSignal(received) {
      assert.equal(received, signal);
      return response;
    } };
  } };
  const check = () => exports.checkManualRecording(client, 'home', first, signal);
  response = { data: [{ transaction_id: id }], error: null };
  assert.equal(await check(), id);
  for (const data of [[], {}, { transaction_id: id }, [null], [{ transaction_id: 7 }],
    [{ transaction_id: '/accounts' }], [{ transaction_id: id }, { transaction_id: id }]]) {
    response = { data, error: null };
    assert.equal(await check(), null);
  }
  response = { data: null, error: null };
  await assert.rejects(check(), /Query returned no data/);
  response = { data: null, error: { message: 'Denied' } };
  await assert.rejects(check(), /Denied/);

  const captureInput = { householdId: 'home', accountId: 'account', accountVisibility: 'private', currency: 'USD',
    requestId: first, kind: 'expense', amountCents: 425, date: '2026-12-24', description: 'Tea' };
  let captureSignal;
  const captured = [];
  const recorder = { rpc(name, parameters) {
    assert.equal(name, 'capture_manual_transaction');
    assert.equal(parameters.p_request_id, first);
    assert.equal(parameters.p_amount_cents, 425);
    captured.push(parameters);
    return {
      abortSignal(received) { captureSignal = received; return this; },
      single: async () => ({ data: { transaction_id: id }, error: null }),
    };
  } };
  assert.deepEqual(await exports.captureManualTransaction(recorder, captureInput), { transaction_id: id });
  assert.equal(captureSignal, undefined);
  assert.deepEqual(await exports.captureManualTransaction(recorder, captureInput, signal), { transaction_id: id });
  assert.equal(captureSignal, signal);
  assert.deepEqual(await exports.captureManualTransaction(recorder, { ...captureInput, skipSavedRules: false }), { transaction_id: id });
  assert.ok(captured.every(parameters => !Object.hasOwn(parameters, 'p_skip_saved_rules')));
  assert.deepEqual(await exports.captureManualTransaction(recorder, { ...captureInput, skipSavedRules: true }), { transaction_id: id });
  assert.deepEqual(captured.at(-1), { ...captured[0], p_skip_saved_rules: true });

  let requests = 0;
  const olderServer = { rpc(name, parameters) {
    requests++;
    assert.equal(name, 'capture_manual_transaction');
    assert.equal(parameters.p_skip_saved_rules, true);
    return { single: async () => ({ data: null, error: { code: 'PGRST202', message: 'No matching RPC' } }) };
  } };
  await assert.rejects(exports.captureManualTransaction(olderServer, { ...captureInput, skipSavedRules: true }), { code: 'PGRST202' });
  assert.equal(requests, 1);
});

const file = 'components/ManualRecordingCheck.tsx';
const { outputText } = ts.transpileModule(readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8'), {
  fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function screen(store, forEntry = false) {
  const reads = [];
  const opened = [];
  const slots = [];
  const layouts = new Set();
  let renderIndex;
  let effects;
  let focused = true;
  let online = true;
  let workspace = scope;
  let revision = 0;
  let status = 'ready';
  let response = async () => null;
  const invalidations = [];
  const monitor = { getSnapshot: () => ({ status, revision }) };
  const node = (type, props, childKey) => ({ type, props, key: childKey });
  function useEffect(effect, deps) {
    const i = renderIndex++;
    const old = slots[i];
    if (old && deps.every((value, index) => Object.is(value, old.deps[index]))) return;
    effects.push(() => { old?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
  }
  const modules = {
    react: {
      useState(initial) {
        const i = renderIndex++;
        const current = slots;
        if (!(i in current)) current[i] = initial;
        return [current[i], (next) => { current[i] = next; }];
      },
      useRef(value) { return slots[renderIndex++] ??= { current: value }; },
      useCallback(callback, deps) {
        const i = renderIndex++;
        const old = slots[i];
        if (old && deps.every((value, index) => Object.is(value, old.deps[index]))) return old.callback;
        slots[i] = { callback, deps };
        return callback;
      },
      useMemo(calculate, deps) {
        const i = renderIndex++;
        const old = slots[i];
        if (old && deps.every((value, index) => Object.is(value, old.deps[index]))) return old.value;
        const value = calculate();
        slots[i] = { value, deps };
        return value;
      },
      useEffect, useLayoutEffect(effect, deps) {
        layouts.add(renderIndex);
        useEffect(effect, deps);
      },
      useSyncExternalStore: (_, read) => read(),
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => ({ isFocused: () => focused }) },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online }, useQueryClient: () => ({ invalidateQueries: async ({ queryKey }) => { invalidations.push(queryKey); } }),
    },
    '@mintea/core': { checkManualRecording: async (_client, householdId, requestId, signal) => {
      reads.push({ householdId, requestId, signal });
      return response();
    } },
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ status, revision, monitor }) },
    '../lib/auth': { useAuth: () => ({ session: {}, queryViewer: 'reader' }) },
    '../lib/manualRecording': { manualRecordingScope: () => workspace, manualRecordingStore: store },
    '../lib/refreshRecordedActivity': refresh,
    '../lib/requestDeadline': requestDeadline,
    '../lib/routeModal': { useRouteModal: () => (route) => opened.push(route) },
    './ui': { Button: 'Button' },
  };
  const { useManualRecordingCheck, ManualRecordingReview } = (() => {
    const exports = {};
    new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)(
      (specifier) => { assert.ok(modules[specifier], specifier); return modules[specifier]; }, exports, () => 1, () => {});
    return exports;
  })();

  function render() {
    renderIndex = 0;
    effects = [];
    const review = useManualRecordingCheck('household');
    const nodes = [];
    function flatten(value) {
      if (Array.isArray(value)) value.forEach(flatten);
      else if (value != null) {
        nodes.push(value);
        flatten(value.props?.children);
      }
    }
    flatten(ManualRecordingReview({ review, forEntry }));
    effects.forEach((effect) => effect());
    return {
      button: (label) => nodes.find((entry) => entry.type === 'Button' && entry.props.label === label)?.props,
      text: nodes.filter((entry) => typeof entry === 'string').join(' '),
      blocksEntry: review.blocksEntry,
    };
  }

  return {
    render, reads, opened, invalidations: () => invalidations,
    respondWith: (read) => { response = read; },
    setOnline: (value) => { online = value; },
    setScope: (value) => { workspace = value; render(); },
    setFocus: (value) => { focused = value; render(); },
    revokeAccess: () => { status = 'unavailable'; revision++; render(); },
    suspendLayout() {
      for (const layout of layouts) {
        slots[layout]?.cleanup?.();
        delete slots[layout];
      }
    },
  };
}

test('opening a confirmed transaction keeps its marker until Done clears only that recording', async () => {
  const storage = disk();
  const writer = createManualRecordingStore(storage);
  await writer.remember(scope, first);
  await writer.remember(scope, next);
  const reader = createManualRecordingStore(storage);
  const ui = screen(reader);
  ui.render();
  await passEvent();
  assert.deepEqual(ui.reads, []);
  ui.setOnline(false);
  assert.equal(ui.render().button('Check recording').disabled, true);
  await ui.render().button('Check recording').onPress();
  assert.deepEqual(ui.reads, []);
  ui.setOnline(true);
  ui.respondWith(async () => 'confirmed-transaction');
  await ui.render().button('Check recording').onPress();
  assert.deepEqual(ui.reads.map(({ householdId, requestId }) => ({ householdId, requestId })), [{ householdId: 'household', requestId: next }]);
  assert.equal((await reader.latest(scope)).requestId, next);
  assert.deepEqual(ui.invalidations(), [
    ['transactions'], ['budget', 'spending'], ['budget', 'history'], ['reports'],
    ['financial-chart'], ['tags'], ['notifications'], ['family', 'shared-activity'],
    ['transaction-rules', 'preview'],
  ]);
  assert.match(ui.render().text, /Transaction was recorded/);
  ui.render().button('View transaction').onPress();
  assert.deepEqual(ui.opened, [{ pathname: '/transaction/[id]', params: { id: 'confirmed-transaction' } }]);
  ui.setFocus(false);
  ui.setFocus(true);
  await passEvent();
  assert.equal((await reader.latest(scope)).requestId, next);
  await ui.render().button('Check recording').onPress();
  await ui.render().button('Done').onPress();
  await passEvent();
  assert.equal((await reader.latest(scope)).requestId, first);
  assert.ok(ui.render().button('Check recording'));
});

test('starting a different entry works offline and leaves an unconfirmed receipt available', async () => {
  const store = createManualRecordingStore(disk());
  await store.remember(scope, first);
  const ui = screen(store, true);
  assert.equal(ui.render().blocksEntry, true);
  await passEvent();
  assert.equal(ui.render().blocksEntry, true);
  await ui.render().button('Check recording').onPress();
  assert.match(ui.render().text, /Couldn’t confirm/);
  assert.equal(ui.render().blocksEntry, true);
  ui.setOnline(false);
  ui.render().button('Start a different entry').onPress();
  assert.equal(ui.render().blocksEntry, false);
  assert.equal(ui.render().button('Check again').disabled, true);
  assert.equal((await store.latest(scope)).requestId, first);
  ui.setFocus(false);
  ui.setFocus(true);
  await passEvent();
  assert.equal(ui.render().blocksEntry, false);
  const reopened = screen(store, true);
  reopened.render();
  await passEvent();
  assert.equal(reopened.render().blocksEntry, true);
});

test('a storage read failure releases the form and leaves the earlier recording warning', async () => {
  const storage = disk();
  storage.getItem = () => { throw new Error('Storage unavailable'); };
  const ui = screen(createManualRecordingStore(storage), true);
  const loading = ui.render();
  assert.equal(loading.blocksEntry, true);
  assert.ok(loading.button('Start a different entry'));
  await passEvent();
  assert.equal(ui.render().blocksEntry, false);
  assert.match(ui.render().text, /Couldn’t check for an earlier recording/);
  assert.deepEqual(ui.reads, []);
});

test('an explicit Done waiting on storage cannot dismiss a check after the viewer goes away', async () => {
  const storage = disk();
  const { getItem } = storage;
  const store = createManualRecordingStore(storage);
  await store.remember(scope, first);
  const ui = screen(store);
  ui.render();
  await passEvent();
  ui.respondWith(async () => 'confirmed-transaction');
  await ui.render().button('Check recording').onPress();
  const pending = Promise.withResolvers();
  storage.getItem = () => pending.promise;
  const completing = ui.render().button('Done').onPress();
  await passEvent();
  ui.setFocus(false);
  pending.resolve(getItem());
  await completing;
  storage.getItem = getItem;
  assert.equal((await store.latest(scope)).requestId, first);
});

test('missing, failed and late results never confirm a recording or discard another scope’s marker', async () => {
  const store = createManualRecordingStore(disk());
  await store.remember(scope, first);
  await store.remember(other, next);
  const ui = screen(store);
  ui.render();
  await passEvent();
  await ui.render().button('Check recording').onPress();
  assert.match(ui.render().text, /Couldn’t confirm/);
  assert.equal((await store.latest(scope)).requestId, first);
  ui.respondWith(async () => { throw new Error('403'); });
  await ui.render().button('Check again').onPress();
  assert.match(ui.render().text, /Couldn’t confirm/);

  const delayed = Promise.withResolvers();
  ui.respondWith(() => delayed.promise);
  const pending = ui.render().button('Check again').onPress();
  ui.setScope(other);
  assert.equal(ui.reads.at(-1).signal.aborted, true);
  delayed.resolve('prior-account-transaction');
  await pending;
  await passEvent();
  assert.doesNotMatch(ui.render().text, /was recorded/);
  assert.equal(ui.render().button('View transaction'), undefined);
  assert.deepEqual(ui.invalidations(), []);
  assert.equal((await store.latest(scope)).requestId, first);
  assert.equal((await store.latest(other)).requestId, next);

  ui.respondWith(async () => null);
  await ui.render().button('Check recording').onPress();
  await ui.render().button('Dismiss check').onPress();
  await passEvent();
  assert.equal(await store.latest(other), null);
  assert.equal((await store.latest(scope)).requestId, first);
});

test('losing focus or account access cancels the status read and ignores a late positive result', async () => {
  for (const leave of [(ui) => ui.setFocus(false), (ui) => ui.revokeAccess()]) {
    const store = createManualRecordingStore(disk());
    await store.remember(scope, first);
    const ui = screen(store);
    ui.render();
    await passEvent();
    const delayed = Promise.withResolvers();
    ui.respondWith(() => delayed.promise);
    const checking = ui.render().button('Check recording').onPress();
    leave(ui);
    assert.equal(ui.reads[0].signal.aborted, true);
    delayed.resolve('now-inaccessible');
    await checking;
    assert.equal(ui.render().text, '');
    assert.deepEqual(ui.invalidations(), []);
    assert.equal((await store.latest(scope)).requestId, first);
  }
});

test('a stalled status lookup releases the check and preserves its marker for retry', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const store = createManualRecordingStore(disk());
  await store.remember(scope, first);
  const ui = screen(store);
  ui.render();
  await passEvent();

  const delayed = Promise.withResolvers();
  ui.respondWith(() => delayed.promise);
  const checking = ui.render().button('Check recording').onPress();
  assert.equal(ui.render().button('Check recording').loading, true);
  context.mock.timers.tick(15_000);
  await checking;
  assert.equal(ui.reads[0].signal.aborted, true);
  assert.match(ui.render().text, /Couldn’t confirm this recording/);
  assert.equal(ui.render().button('Check again').loading, false);
  assert.equal((await store.latest(scope)).requestId, first);

  delayed.resolve('late-transaction');
  await passEvent();
  assert.equal(ui.render().button('View transaction'), undefined);
  assert.deepEqual(ui.invalidations(), []);
  ui.respondWith(async () => 'confirmed-transaction');
  await ui.render().button('Check again').onPress();
  assert.deepEqual(ui.reads.map(({ requestId }) => requestId), [first, first]);
  assert.match(ui.render().text, /Transaction was recorded/);
});

test('a suspended editor can check again even when it returns with the same scope and focus', async () => {
  const store = createManualRecordingStore(disk());
  await store.remember(scope, first);
  const ui = screen(store, true);
  ui.render();
  await passEvent();
  const delayed = Promise.withResolvers();
  ui.respondWith(() => delayed.promise);
  const checking = ui.render().button('Check recording').onPress();
  ui.suspendLayout();
  ui.render();
  await passEvent();
  assert.equal(ui.reads[0].signal.aborted, true);
  assert.equal(ui.render().button('Check recording').loading, false);
  delayed.resolve('prior-reading');
  await checking;
  assert.doesNotMatch(ui.render().text, /was recorded/);
  assert.equal((await store.latest(scope)).requestId, first);
});
