import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { createManualRecordingStore } from '../apps/mintea/lib/manualRecordingStore.ts';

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

test('the status adapter accepts only one valid transaction ID and surfaces RPC errors', async () => {
  const path = '../packages/core/src/db/manualCapture.ts';
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: path, compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((specifier) => {
    assert.equal(specifier, './client');
    return { unwrap: ({ data, error }) => {
      if (error) throw new Error(error.message);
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
});

const file = 'components/ManualRecordingCheck.tsx';
const { outputText } = ts.transpileModule(readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8'), {
  fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function screen(store) {
  const reads = [];
  const opened = [];
  let slots = [];
  let renderIndex;
  let effects;
  let key;
  let focused = true;
  let online = true;
  let workspace = scope;
  let revision = 0;
  let status = 'ready';
  let response = async () => null;
  let invalidations = 0;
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
      useEffect, useLayoutEffect: useEffect, useSyncExternalStore: (_, read) => read(),
    },
    'react/jsx-runtime': { jsx: node, jsxs: node },
    'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => ({ isFocused: () => focused }) },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online }, useQueryClient: () => ({ invalidateQueries: async () => { invalidations++; } }),
    },
    '@mintea/core': { checkManualRecording: async (_client, householdId, requestId, signal) => {
      reads.push({ householdId, requestId, signal });
      return response();
    } },
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ status, revision, monitor }) },
    '../lib/auth': { useAuth: () => ({ session: {}, queryViewer: 'reader' }) },
    '../lib/manualRecording': { manualRecordingScope: () => workspace, manualRecordingStore: store },
    '../lib/routeModal': { useRouteModal: () => (route) => opened.push(route) },
    './ui': { Button: 'Button' },
  };
  const { ManualRecordingCheck } = (() => {
    const exports = {};
    new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)(
      (specifier) => { assert.ok(modules[specifier], specifier); return modules[specifier]; }, exports, () => 1, () => {});
    return exports;
  })();

  function render() {
    const child = ManualRecordingCheck({ householdId: 'household' });
    if (child?.key !== key) {
      slots.forEach((slot) => slot?.cleanup?.());
      slots = [];
      key = child?.key;
    }
    renderIndex = 0;
    effects = [];
    const nodes = [];
    function flatten(value) {
      if (Array.isArray(value)) value.forEach(flatten);
      else if (value != null) {
        nodes.push(value);
        flatten(value.props?.children);
      }
    }
    flatten(child?.type(child.props));
    effects.forEach((effect) => effect());
    return {
      button: (label) => nodes.find((entry) => entry.type === 'Button' && entry.props.label === label)?.props,
      text: nodes.filter((entry) => typeof entry === 'string').join(' '),
    };
  }

  return {
    render, reads, opened, invalidations: () => invalidations,
    respondWith: (read) => { response = read; },
    setOnline: (value) => { online = value; },
    setScope: (value) => { workspace = value; render(); },
    setFocus: (value) => { focused = value; render(); },
    revokeAccess: () => { status = 'unavailable'; revision++; render(); },
  };
}

test('a reopened recording can check a server result, clear just its marker and open the exact transaction', async () => {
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
  assert.equal((await reader.latest(scope)).requestId, first);
  assert.equal(ui.invalidations(), 1);
  assert.match(ui.render().text, /Transaction was recorded/);
  ui.render().button('View transaction').onPress();
  assert.deepEqual(ui.opened, [{ pathname: '/transaction/[id]', params: { id: 'confirmed-transaction' } }]);
  await ui.render().button('Done').onPress();
  await passEvent();
  assert.ok(ui.render().button('Check recording'));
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
  assert.equal(ui.invalidations(), 0);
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
    assert.equal(ui.invalidations(), 0);
    assert.equal((await store.latest(scope)).requestId, first);
  }
});
