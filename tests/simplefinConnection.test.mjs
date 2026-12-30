import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

import * as adapter from '../apps/mintea/lib/simplefin.ts';
import { withQueryDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import { CSV_IMPORT_ROW_LIMIT } from '../packages/core/src/domain/csvImport.ts';
import { isManualAccountCurrency, MANUAL_ACCOUNT_CURRENCIES } from '../packages/core/src/domain/manualAccounts.ts';

const ownerId = '2bfb71ed-ec70-4825-85df-6de123eb4e03';
const householdId = '2c3936b6-b2a4-4c0a-a71d-d98049ec089f';
const connectionId = '251718ea-1544-4811-95f3-e6a045439a03';
const scope = { ownerId, householdId };
const status = { enabled: true, connectionId, refreshAfter: null };
const account = {
  reviewId: 'f530365c-8906-4210-8820-f81b01a32554',
  name: 'Fictional checking', currency: 'USD', balanceCents: 5_000, availableBalanceCents: 4_000,
  balanceDate: '2026-11-27', transactions: [{ date: '2026-11-27', amountCents: -444, description: 'Bakery' }],
};
const signal = () => new AbortController().signal;
const ok = (data) => ({ data, error: null });

test('the standalone SimpleFIN currency allowlist matches the manual ledger', () => {
  const bridgeUrl = new URL('../supabase/functions/_shared/simplefinBridge.ts', import.meta.url);
  const source = readFileSync(bridgeUrl, 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const bridge = {};
  new Function('exports', 'require', outputText)(bridge, createRequire(bridgeUrl));
  for (const currency of new Set([...MANUAL_ACCOUNT_CURRENCIES, ...Intl.supportedValuesOf('currency'), 'QQQ'])) {
    assert.equal(bridge.isSimplefinPreviewCurrency(currency), isManualAccountCurrency(currency), currency);
  }
});

test('SimpleFIN passes only the exact action fields and projects private preview data', async () => {
  const calls = [];
  const client = { functions: { invoke: async (path, request) => {
    calls.push({ path, body: request.body, signal: request.signal });
    if (request.body.action === 'read') return ok({
      ...status, snapshot: { accounts: [{ ...account, providerId: 'never forward', routing: 'never forward',
        transactions: [{ ...account.transactions[0], providerId: 'never forward' }] }],
      skippedPendingCount: 2, warnings: ['account_incomplete', 'an untrusted error'] },
    });
    return ok(request.body.action === 'forget' ? { ...status, connectionId: null } : status);
  } } };
  const abort = signal();
  await adapter.requestSimplefin(client, scope, { action: 'status' }, abort, true);
  await adapter.requestSimplefin(client, scope, { action: 'claim', setupToken: ' synthetic-only ' }, abort, true);
  const result = await adapter.requestSimplefin(client, scope, { action: 'read', connectionId }, abort, true);
  await adapter.requestSimplefin(client, scope, { action: 'forget', connectionId }, abort, true);
  assert.deepEqual(calls, [
    { path: 'simplefin-connect', body: { action: 'status', ...scope }, signal: abort },
    { path: 'simplefin-connect', body: { action: 'claim', ...scope, setupToken: 'synthetic-only' }, signal: abort },
    { path: 'simplefin-connect', body: { action: 'read', ...scope, connectionId }, signal: abort },
    { path: 'simplefin-connect', body: { action: 'forget', ...scope, connectionId }, signal: abort },
  ]);
  assert.deepEqual(result, { ...status, snapshot: { accounts: [account], skippedPendingCount: 2,
    warnings: ['account_incomplete', 'unknown'] } });
});

test('SimpleFIN replaces server error text and requires explicit status recovery for uncertain results', async () => {
  const invoke = async () => ({ data: null, error: {
    message: 'private token', context: { json: async () => ({ error: 'private account number', code: 'quota from an unknown provider' }) },
  } });
  await assert.rejects(adapter.requestSimplefin({ functions: { invoke } }, scope, { action: 'claim', setupToken: 'fictional' }, signal(), true),
    (error) => error.checkStatus && !/private|quota/.test(error.message));

  const invalidPayloads = [
    ...[undefined, null, 'raw-provider-id'].map((reviewId) => ({
      ...status, snapshot: { accounts: [{ ...account, reviewId }], skippedPendingCount: 0, warnings: [] },
    })),
    { ...status, snapshot: { accounts: [account, { ...account, name: 'Second' }], skippedPendingCount: 0, warnings: [] } },
    { ...status, refreshAfter: '2026-02-31T11:00:00.000Z' },
    { ...status, claimState: 'unconfirmed' },
    { ...status, connectionId: 'raw provider data' },
    { ...status, snapshot: { accounts: [{ ...account, balanceCents: 1.5 }], skippedPendingCount: 0, warnings: [] } },
  ];
  for (const data of invalidPayloads) {
    const reject = async () => ok(data);
    await assert.rejects(adapter.requestSimplefin({ functions: { invoke: reject } }, scope, { action: 'read', connectionId }, signal(), true),
      { checkStatus: true });
  }
});

test('the native build setting requires boolean true and the adapter fences restricted actions', async () => {
  for (const platform of ['ios', 'android']) {
    for (const value of [undefined, null, 'true', 1, false]) assert.equal(adapter.allowsSimplefinActivity(platform, value), false);
    assert.equal(adapter.allowsSimplefinActivity(platform, true), true);
  }
  assert.equal(adapter.allowsSimplefinActivity('web', false), true);
  assert.equal(adapter.allowsSimplefinActivity('web', undefined), true);
  const attempted = [];
  const client = { functions: { invoke: async (_name, { body }) => {
    attempted.push(body.action);
    return ok(body.action === 'forget' ? { ...status, connectionId: null } : status);
  } } };
  for (const request of [{ action: 'claim', setupToken: 'fixture-token' }, { action: 'read', connectionId }]) {
    await assert.rejects(adapter.requestSimplefin(client, scope, request, signal(), false), /statement file/);
  }
  await adapter.requestSimplefin(client, scope, { action: 'status' }, signal(), false);
  await adapter.requestSimplefin(client, scope, { action: 'forget', connectionId }, signal(), false);
  assert.deepEqual(attempted, ['status', 'forget']);
});

function harness(invoke, acceptsChoice = () => true) {
  const ui = { focus: true, profile: { id: ownerId, household_id: householdId }, scope: {},
    platform: 'ios', nativeSimplefin: true,
    destinations: { state: 'ready', currencies: ['USD', 'EUR'] },
    buttons: new Map(), accessibleButtons: new Map(), notices: [], text: [], busy: [], chosen: [], focusRequests: [] };
  const effects = new Map();
  const callbacks = {};
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const window = new EventTarget();
  let instance;
  let cursor;
  let effectsToRun;
  const useState = (initial) => {
    const component = instance;
    const slot = cursor++;
    if (!(slot in component)) component[slot] = typeof initial === 'function' ? initial() : initial;
    return [component[slot], (update) => {
      component[slot] = typeof update === 'function' ? update(component[slot]) : update;
    }];
  };
  const depsEqual = (previous, next) => previous?.length === next?.length && next?.every((item, index) => Object.is(item, previous[index]));
  const useEffect = (setup, deps) => {
    const slots = effects.get(instance) ?? [];
    effects.set(instance, slots);
    const slot = cursor++;
    if (!deps || !depsEqual(slots[slot]?.deps, deps)) {
      effectsToRun.push(() => {
        slots[slot]?.cleanup?.();
        slots[slot] = { deps, cleanup: setup() };
      });
    }
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const navigation = {
    isFocused: () => ui.focus,
    addListener: (event, handler) => {
      callbacks[event] = handler;
      return () => { if (callbacks[event] === handler) delete callbacks[event]; };
    },
  };
  const client = { functions: { invoke } };
  const modules = {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useCallback: (callback) => useState(() => callback)[0], useEffect, useLayoutEffect: useEffect, useState,
      useRef: (value) => useState(() => ({ current: value }))[0],
    },
    'react-native': {
      Platform: { get OS() { return ui.platform; } }, Text: 'Text', View: 'View', Pressable: 'Pressable', AppState: {
        currentState: 'active', addEventListener: (_event, change) => {
          callbacks.appState = change;
          return { remove: () => { if (callbacks.appState === change) delete callbacks.appState; } };
        },
      },
    },
    'expo-constants': { __esModule: true, default: { get expoConfig() {
      return ui.nativeSimplefin === undefined ? undefined : { extra: { nativeSimplefin: ui.nativeSimplefin } };
    } } },
    'expo-router': { useNavigation: () => navigation, useIsFocused: () => ui.focus },
    '@tanstack/react-query': { useQuery: ({ enabled }) => { ui.profileEnabled = enabled; return {
      data: ui.profile, isSuccess: Boolean(ui.profile), isPlaceholderData: false,
    }; } },
    '@mintea/core': { CSV_IMPORT_ROW_LIMIT, profileQuery: () => ({}), formatExactMoney: (value) => String(value), formatFullDate: (value) => value },
    '../lib/auth': { useAuth: () => ({
      client, session: { user: { id: ownerId } }, sessionScope: ui.scope, queryViewer: ownerId,
      mfaStatus: 'ready', isCurrentSession: () => true,
    }) },
    '../lib/useInlineFocus': { useInlineFocus: () => ({
      request: (target) => ui.focusRequests.push(target), target: () => undefined, cancel() {},
    }) },
    '../lib/simplefin': adapter,
    '../lib/requestDeadline': { withQueryDeadline },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './PublicResources': { PublicResourceLink: 'Link' },
    './ui': { Button: 'Button', DecorativeIcon: 'Icon', ErrorNotice: 'Notice', Field: 'Field' },
  };
  const source = readFileSync(new URL('../apps/mintea/components/SimplefinConnection.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', 'document', 'window', outputText)((name) => modules[name], exports, document, window);
  const state = new Map();
  function render() {
    effectsToRun = [];
    const seen = new Set();
    ui.buttons.clear();
    ui.accessibleButtons.clear();
    ui.notices = [];
    ui.text = [];
    ui.links = [];
    ui.field = undefined;
    ui.checkbox = undefined;
    function visit(node) {
      if (node == null || typeof node === 'boolean') return;
      if (Array.isArray(node)) return node.forEach(visit);
      if (typeof node === 'string' || typeof node === 'number') return ui.text.push(String(node));
      if (typeof node.type === 'function') {
        const key = node.type.name + ':' + node.key;
        const component = state.get(key) ?? [];
        state.set(key, component);
        seen.add(key);
        instance = component;
        cursor = 0;
        return visit(node.type(node.props));
      }
      if (node.type === 'Button') {
        ui.buttons.set(node.props.label, node.props);
        ui.accessibleButtons.set(node.props.accessibilityLabel ?? node.props.label, node.props);
      }
      if (node.type === 'Field') ui.field = node.props;
      if (node.type === 'Pressable' && node.props.accessibilityRole === 'checkbox') ui.checkbox = node.props;
      if (node.type === 'Link') ui.links.push(node.props.href);
      if (node.type === 'Notice') {
        ui.text.push(node.props.message);
        ui.notices.push(node.props);
      }
      visit(node.props.children);
    }
    visit(ui.statement ? jsx(exports.SimplefinStatementActions, ui.statement) :
      jsx(exports.SimplefinConnection, { disabled: false, managementOnly: ui.managementOnly, onChoose: (selected, snapshot) => {
        if (!acceptsChoice()) return false;
        ui.chosen.push(selected);
        ui.chosenSnapshot = snapshot;
        return true;
      }, onBusyChange: (busy) => ui.busy.push(busy), destinations: ui.destinations,
      isAccessCurrent: () => ui.accessCurrent !== false, onAddDestination: ui.onAddDestination, openOnArrival: ui.openOnArrival }));
    for (const [key, component] of state) {
      if (seen.has(key)) continue;
      for (const entry of effects.get(component) ?? []) entry?.cleanup?.();
      effects.delete(component);
      state.delete(key);
    }
    effectsToRun.forEach((setup) => setup());
  }
  function press(label) {
    const button = ui.buttons.get(label) ?? ui.accessibleButtons.get(label);
    assert.ok(button, label);
    assert.equal(Boolean(button.disabled), false, label);
    button.onPress();
  }
  const settle = async () => { await new Promise((resolve) => setImmediate(resolve)); render(); };
  return { ui, press, render, settle, callbacks, blurWindow: () => window.dispatchEvent(new Event('blur')) };
}

test('a bank setup shortcut opens the status panel once after access verification', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const actions = [];
    const app = harness(async (_name, { body }) => {
      actions.push(body.action);
      return ok({ ...status, connectionId: null });
    });
    const openOnArrival = { current: true };
    Object.assign(app.ui, { platform, nativeSimplefin: false, openOnArrival, accessCurrent: false });
    app.render();
    await app.settle();
    assert.deepEqual(actions, []);
    assert.equal(openOnArrival.current, true);

    app.ui.accessCurrent = true;
    app.render();
    app.render();
    await app.settle();
    assert.equal(openOnArrival.current, false);
    assert.deepEqual(actions, ['status']);
    assert.equal(app.ui.buttons.has('Connect SimpleFIN'), platform === 'web');
    assert.equal(app.ui.buttons.has('Preview transactions'), false);
    if (platform === 'web') assert.match(app.ui.text.join(' '), /Check or forget saved access.*File imports are free/);
    app.press('Close SimpleFIN');
    app.render();
    await app.settle();
    assert.deepEqual(actions, ['status']);
    assert.deepEqual(app.ui.focusRequests, ['heading', 'trigger']);
    assert.equal(app.ui.buttons.has(platform === 'web' ? 'Open SimpleFIN' : 'Manage SimpleFIN connection'), true);
  }
});

test('default-closed iOS and Android show connection management without setup or preview', async () => {
  for (const platform of ['ios', 'android']) for (const nativeSimplefin of [undefined, false, 'true']) {
    const calls = [];
    const app = harness(async (_name, { body }) => {
      calls.push(body.action);
      return ok({ ...status, connectionId: null });
    });
    Object.assign(app.ui, { platform, nativeSimplefin });
    app.ui.onAddDestination = () => assert.fail('management-only builds cannot start SimpleFIN setup');
    app.render();
    assert.match(app.ui.text.join(' '), /File imports are free/);
    app.press('Manage SimpleFIN connection');
    app.render();
    await app.settle();
    assert.deepEqual(calls, ['status']);
    assert.equal(app.ui.field, undefined);
    assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
    assert.equal(app.ui.buttons.has('Preview transactions'), false);
    assert.equal(app.ui.buttons.has('Add manual destination account'), false);
    assert.deepEqual(app.ui.links, []);
    assert.doesNotMatch(app.ui.text.join(' '), /paid service|setup token|Preview 30 days/i);
    assert.match(app.ui.text.join(' '), /no saved SimpleFIN connection in this household/);
  }
});

test('only eligible native readers are directed to SimpleFIN in the browser', async () => {
  for (const platform of ['ios', 'android']) for (const enabled of [true, false]) {
    const app = harness(async () => ok({ ...status, enabled, connectionId: null }));
    Object.assign(app.ui, { platform, nativeSimplefin: false });
    app.render();
    const guidance = /sign in to the same Mintea account in a browser\. In Import, choose Open SimpleFIN/;
    assert.doesNotMatch(app.ui.text.join(' '), guidance);
    app.press('Manage SimpleFIN connection');
    app.render();
    await app.settle();
    const text = app.ui.text.join(' ');
    assert.equal(guidance.test(text), enabled);
    assert.match(text, /Use a statement file to import transactions on this device/);
    assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
    assert.equal(app.ui.buttons.has('Preview transactions'), false);
  }
});

test('boolean true opens the native flow and web stays subject to the service response', async () => {
  for (const [platform, nativeSimplefin, enabled] of [['ios', true, true], ['android', true, true], ['web', false, true], ['web', 'true', false]]) {
    const calls = [];
    const app = harness(async (_name, { body }) => {
      calls.push(body.action);
      return ok({ ...status, enabled, connectionId: body.action === 'status' ? null : connectionId });
    });
    Object.assign(app.ui, { platform, nativeSimplefin });
    app.render();
    app.press('Open SimpleFIN');
    app.render();
    await app.settle();
    if (enabled) {
      app.ui.field.onChangeText('fixture-token');
      app.render();
      app.press('Connect SimpleFIN');
      await app.settle();
      assert.equal(app.ui.buttons.has('Preview transactions'), true);
      assert.deepEqual(calls, ['status', 'claim']);
    } else {
      assert.equal(app.ui.field, undefined);
      assert.deepEqual(calls, ['status']);
    }
  }
});

test('management-only builds direct unconfirmed setup to provider revocation', async () => {
  for (const platform of ['ios', 'android']) {
    const actions = [];
    const app = harness(async (_name, { body }) => {
      actions.push(body.action);
      return ok({ ...status, connectionId: null, claimState: actions.length === 1 ? 'pending' : 'unconfirmed' });
    });
    Object.assign(app.ui, { platform, nativeSimplefin: false });
    app.render();
    app.press('Manage SimpleFIN connection');
    app.render();
    await app.settle();
    assert.match(app.ui.text.join(' '), /Wait a minute, then check the connection/);
    app.press('Check connection');
    await app.settle();
    assert.deepEqual(actions, ['status', 'status']);
    assert.match(app.ui.text.join(' '), /Sign in to SimpleFIN Bridge and revoke any Mintea access/);
    assert.doesNotMatch(app.ui.text.join(' '), /saved SimpleFIN connection/);
    assert.equal(app.ui.buttons.has('Check connection'), false);
    assert.equal(app.ui.buttons.has('Forget SimpleFIN connection'), false);
    assert.equal(app.ui.field, undefined);
    assert.equal(app.ui.checkbox, undefined);
    assert.deepEqual(app.ui.links, []);
  }
});

test('managing Bridge access during a Plaid review can check and forget, never claim or preview', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const calls = [];
    const app = harness(async (_name, { body }) => {
      calls.push(body.action);
      if (body.action === 'forget') return ok({ ...status, connectionId: null });
      return ok(status);
    });
    Object.assign(app.ui, { platform, managementOnly: true, nativeSimplefin: true });
    app.render();
    assert.deepEqual(calls, []);
    app.press('Manage SimpleFIN connection');
    app.render();
    await app.settle();
    assert.deepEqual(calls, ['status']);
    assert.match(app.ui.text.join(' '), /saved SimpleFIN connection in this household/);
    assert.doesNotMatch(app.ui.text.join(' '), /same Mintea account in a browser/);
    assert.equal(app.ui.buttons.has('Preview transactions'), false);
    app.press('Forget SimpleFIN connection');
    app.render();
    assert.deepEqual(calls, ['status']);
    app.press('Forget connection');
    await app.settle();
    assert.deepEqual(calls, ['status', 'forget']);
    assert.equal(app.ui.field, undefined);
    assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
    assert.equal(app.ui.buttons.has('Preview transactions'), false);
    assert.match(app.ui.text.join(' '), /Mintea forgot the connection/);
  }
});

test('a closed native gate still supports forgetting and checking a lost Forget reply', async () => {
  const calls = [];
  let failed = false;
  const app = harness(async (_name, { body }) => {
    calls.push(body.action);
    if (body.action !== 'forget') return ok(status);
    if (!failed) { failed = true; throw new Error('Lost reply'); }
    return ok({ ...status, connectionId: null });
  });
  app.ui.nativeSimplefin = undefined;
  app.render();
  app.press('Manage SimpleFIN connection');
  app.render();
  await app.settle();
  assert.equal(app.ui.buttons.has('Preview transactions'), false);
  assert.match(app.ui.text.join(' '), /have a saved SimpleFIN connection in this household/);
  app.press('Forget SimpleFIN connection');
  app.render();
  app.press('Forget connection');
  await app.settle();
  assert.doesNotMatch(app.ui.text.join(' '), /saved SimpleFIN connection/);
  app.press('Check connection');
  await app.settle();
  app.press('Forget SimpleFIN connection');
  app.render();
  app.press('Forget connection');
  await app.settle();
  assert.deepEqual(calls, ['status', 'forget', 'status', 'forget']);
  assert.match(app.ui.text.join(' '), /Mintea forgot the connection/);
  assert.deepEqual(app.ui.links, []);
});

test('a gate change retires stale setup handlers and aborts a pending preview while keeping status recovery', async () => {
  const setupCalls = [];
  const setup = harness(async (_name, { body }) => {
    setupCalls.push(body.action);
    return ok({ ...status, connectionId: null });
  });
  setup.render();
  setup.press('Open SimpleFIN');
  setup.render();
  await setup.settle();
  const staleField = setup.ui.field;
  staleField.onChangeText('fixture-token');
  setup.render();
  const staleClaim = setup.ui.buttons.get('Connect SimpleFIN');
  setup.ui.nativeSimplefin = false;
  staleField.onChangeText('stale-token');
  staleClaim.onPress();
  setup.render();
  assert.deepEqual(setupCalls, ['status']);
  assert.equal(setup.ui.field, undefined);
  setup.ui.nativeSimplefin = true;
  setup.render();
  staleField.onChangeText('stale-token');
  staleClaim.onPress();
  setup.render();
  assert.equal(setup.ui.field.value, '');
  assert.deepEqual(setupCalls, ['status']);

  const readCalls = [];
  const delayed = Promise.withResolvers();
  let previewSignal;
  const read = harness(async (_name, { body, signal }) => {
    readCalls.push(body.action);
    if (body.action === 'read') { previewSignal = signal; return delayed.promise; }
    return ok(status);
  });
  read.render();
  read.press('Open SimpleFIN');
  read.render();
  await read.settle();
  const stalePreview = read.ui.buttons.get('Preview transactions');
  stalePreview.onPress();
  assert.equal(previewSignal.aborted, false);
  read.ui.nativeSimplefin = false;
  read.render();
  assert.equal(previewSignal.aborted, true);
  await read.settle();
  delayed.resolve(ok({ ...status, snapshot: { accounts: [account], skippedPendingCount: 0, warnings: [] } }));
  await read.settle();
  stalePreview.onPress();
  assert.equal(read.ui.buttons.has('Preview transactions'), false);
  assert.doesNotMatch(read.ui.text.join(' '), /Fictional checking/);
  assert.deepEqual(read.ui.chosen, []);
  read.press('Check connection');
  await read.settle();
  assert.deepEqual(readCalls, ['status', 'read', 'status']);
  assert.equal(read.ui.buttons.has('Forget SimpleFIN connection'), true);
});

test('a disabled SimpleFIN only checks status after it is opened', async () => {
  const requests = [];
  const app = harness(async (_name, { body }) => {
    requests.push(body.action);
    return ok({ enabled: false, connectionId: null, refreshAfter: null });
  });
  app.render();
  assert.deepEqual(requests, []);
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  assert.deepEqual(requests, ['status']);
  assert.match(app.ui.text.join(' '), /SimpleFIN is currently unavailable/);
  assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
  assert.equal(app.ui.buttons.has('Preview transactions'), false);
  assert.deepEqual(app.ui.chosen, []);
});

test('keeping the connection preserves an hourly preview and only the active review can forget it', async (t) => {
  const requests = [];
  const refreshAfter = new Date(Date.now() + 3_600_000).toISOString();
  const app = harness(async (_name, { body }) => {
    requests.push(body.action);
    if (body.action === 'read') return ok({ ...status, refreshAfter, snapshot: { accounts: [account], warnings: [], skippedPendingCount: 0 } });
    return ok(body.action === 'forget' ? { ...status, connectionId: null } : status);
  });
  t.after(() => { app.callbacks.blur?.(); app.render(); });
  app.render();
  assert.equal(app.ui.profileEnabled, false);
  assert.deepEqual(requests, []);
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  assert.deepEqual(requests, ['status']);
  app.press('Preview transactions');
  await app.settle();
  assert.match(app.ui.text.join(' '), /balance as of\s+2026-11-27/);
  const choose = app.ui.buttons.get('Review this account').onPress;
  app.press('Forget SimpleFIN connection');
  app.render();
  assert.deepEqual(requests, ['status', 'read']);
  assert.match(app.ui.text.join(' '), /Revoke the token in SimpleFIN/);
  assert.match(app.ui.text.join(' '), /Fictional checking/);
  assert.equal(app.ui.buttons.get('Review this account').disabled, true);
  choose();
  const staleForget = app.ui.buttons.get('Forget connection').onPress;
  app.press('Keep connection');
  staleForget();
  app.render();
  assert.equal(app.ui.buttons.get('Review this account').disabled, false);
  assert.equal(app.ui.buttons.has('Preview transactions'), false);
  assert.match(app.ui.text.join(' '), /Refresh available/);
  app.press('Forget SimpleFIN connection');
  app.render();
  staleForget();
  assert.deepEqual(requests, ['status', 'read']);
  app.press('Forget connection');
  await app.settle();
  assert.deepEqual(requests, ['status', 'read', 'forget']);
  assert.doesNotMatch(app.ui.text.join(' '), /Fictional checking/);
  assert.deepEqual(app.ui.chosen, []);
});

test('a failed forget retires the preview and requires a status check before continuing', async () => {
  const calls = [];
  const replacement = 'ca225329-d826-4b4d-a364-b126b60cfcc6';
  const app = harness(async (_name, { body }) => {
    calls.push(body);
    if (body.action === 'read') return ok({
      ...status, snapshot: { accounts: [account], warnings: [], skippedPendingCount: 0 },
    });
    if (body.action === 'forget') return ok({ error: 'provider details', code: 'access_denied' });
    return ok(calls.length === 1 ? status : { ...status, connectionId: replacement });
  });
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  await app.settle();
  const oldRead = app.ui.buttons.get('Refresh preview').onPress;
  const choose = app.ui.buttons.get('Review this account').onPress;
  app.press('Forget SimpleFIN connection');
  app.render();
  app.press('Forget connection');
  await app.settle();
  choose();
  oldRead();
  assert.deepEqual(calls.map(({ action }) => action), ['status', 'read', 'forget']);
  assert.doesNotMatch(app.ui.text.join(' '), /Fictional checking|provider details/);
  assert.match(app.ui.text.join(' '), /Check the connection before continuing/);
  assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
  assert.deepEqual(app.ui.chosen, []);
  app.press('Check connection');
  await app.settle();
  oldRead();
  app.press('Preview transactions');
  assert.deepEqual(calls.map(({ action, connectionId }) => [action, connectionId]), [
    ['status', undefined], ['read', connectionId], ['forget', connectionId], ['status', undefined], ['read', replacement],
  ]);
  await app.settle();
});

test('an old forget confirmation cannot run after the household changes', async () => {
  const actions = [];
  const app = harness(async (_name, { body }) => {
    actions.push(body.action);
    return ok(status);
  });
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Forget SimpleFIN connection');
  app.render();
  const confirm = app.ui.buttons.get('Forget connection').onPress;
  app.ui.profile = { ...app.ui.profile, household_id: '7d2bc41f-eebd-413a-858a-82244002baea' };
  app.render();
  confirm();
  await app.settle();
  assert.deepEqual(actions, ['status']);
  assert.equal(app.ui.buttons.has('Open SimpleFIN'), true);
});

test('SimpleFIN switching shows source balances and can add a missing currency from the same preview', async () => {
  const canadian = { ...account, reviewId: '37b91110-6e0a-47aa-ba45-3757d4a3a11b', currency: 'CAD' };
  const other = { ...account, reviewId: '7ef6f080-b196-4a64-bc4b-c7be07042d28', providerId: 'private account reference',
    balanceCents: 9000, balanceDate: '2026-11-26',
    transactions: [{ ...account.transactions[0], description: 'Books' }] };
  const actions = [];
  const app = harness(async (_name, { body }) => {
    actions.push(body.action);
    return ok(body.action === 'read' ? { ...status, refreshAfter: new Date(Date.now() + 60_000).toISOString(),
      snapshot: { accounts: [account, canadian, other], warnings: [], skippedPendingCount: 0 } } : status);
  });
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  await app.settle();
  const label = 'Fictional checking · USD · 1 posted transaction';
  assert.match(app.ui.text.join(' '), /Fictional checking · USD · 1 posted transaction · Account 1/);
  assert.match(app.ui.text.join(' '), /Fictional checking · USD · 1 posted transaction · Account 3/);
  assert.doesNotMatch(app.ui.text.join(' '), /private account reference/);
  app.press(`Review ${label} · Account 1. 5000 USD balance as of 2026-11-27`);
  const [selected] = app.ui.chosen;
  assert.deepEqual(selected, account);
  const switched = [];
  const setups = [];
  app.ui.statement = { snapshot: app.ui.chosenSnapshot, account: selected, destinations: { state: 'ready', currencies: ['USD'] },
    onChange: (entry) => switched.push(entry), onAddDestination: (preview) => setups.push(preview) };
  app.render();
  app.press('Review another SimpleFIN account');
  app.render();
  assert.match(app.ui.text.join(' '), /5000 USD balance as of 2026-11-27/);
  assert.match(app.ui.text.join(' '), /9000 USD balance as of 2026-11-26/);
  assert.doesNotMatch(app.ui.text.join(' '), /private account reference/);
  const add = app.ui.buttons.get('Add a CAD manual account');
  const opener = {};
  add.ref(opener);
  add.onPress();
  assert.equal(setups[0].getOpener(), opener);
  assert.equal(setups[0].account, app.ui.chosenSnapshot.accounts[1]);
  assert.equal(setups[0].snapshot, app.ui.chosenSnapshot);
  app.press(`Review ${label} · Account 3. 9000 USD balance as of 2026-11-26`);
  assert.equal(switched[0], app.ui.chosenSnapshot.accounts[2]);
  assert.equal(switched[0].transactions[0].description, 'Books');
  assert.equal(Object.hasOwn(switched[0], 'providerId'), false);
  assert.deepEqual(actions, ['status', 'read']);
});

test('choosing a preview account hands off the normalized rows and clears the private panel', async () => {
  const app = harness(async (_name, { body }) => ok(body.action === 'read' ? {
    ...status, snapshot: { accounts: [account], warnings: ['account_incomplete'], skippedPendingCount: 2 },
  } : status));
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  await app.settle();
  assert.match(app.ui.text.join(' '), /Some posted transactions may be missing/);
  assert.match(app.ui.text.join(' '), /Skipped\s+2\s+pending/);
  app.press('Review this account');
  app.render();
  assert.deepEqual(app.ui.chosen, [account]);
  assert.equal(app.ui.buttons.has('Open SimpleFIN'), true);
  assert.doesNotMatch(app.ui.text.join(' '), /Fictional checking/);
});

test('the preview explains skipped currencies and keeps eligible accounts available for review', async () => {
  for (const accounts of [[account], []]) {
    const app = harness(async (_name, { body }) => ok(body.action === 'read' ? {
      ...status, snapshot: { accounts, warnings: ['unsupported_currency'], skippedPendingCount: 0 },
    } : status));
    app.render();
    app.press('Open SimpleFIN');
    app.render();
    await app.settle();
    app.press('Preview transactions');
    await app.settle();
    const copy = app.ui.text.join(' ');
    assert.match(copy, /Accounts in currencies that Mintea cannot import were skipped/);
    assert.doesNotMatch(copy, /SimpleFIN returned no accounts/);
    if (accounts.length) {
      app.press('Review this account');
      assert.deepEqual(app.ui.chosen, [account]);
    } else {
      assert.match(copy, /This preview has no accounts in currencies Mintea can import/);
      assert.equal(app.ui.buttons.has('Review this account'), false);
    }
  }
});

test('eligible currencies and manual account setup are available before an approved preview', async () => {
  const calls = [];
  const app = harness(async (_name, { body }) => { calls.push(body.action); return ok(status); });
  app.ui.destinations = { state: 'ready', currencies: ['USD', 'CAD', 'USD'] };
  let added = 0;
  app.ui.onAddDestination = () => { added++; };
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  assert.match(app.ui.text.join(' '), /eligible manual accounts use CAD, USD.*add a matching account from the preview/);
  app.press('Add manual destination account');
  assert.equal(added, 1);
  assert.deepEqual(calls, ['status']);
  app.ui.accessCurrent = false;
  app.press('Add manual destination account');
  app.press('Preview transactions');
  assert.equal(added, 1);
  assert.deepEqual(calls, ['status']);
});

test('a preview offers account setup even when the currency is already available, without another hourly read', async (t) => {
  const actions = [];
  const eligible = { ...account, name: 'Fictional Canadian card', currency: 'CAD' };
  const empty = { ...account, reviewId: null, name: 'Empty history', currency: 'EUR', transactions: [] };
  const oversized = { ...account, reviewId: null, name: 'Large history', currency: 'GBP',
    transactions: Array(CSV_IMPORT_ROW_LIMIT + 1).fill(account.transactions[0]) };
  const result = { ...status, refreshAfter: new Date(Date.now() + 60_000).toISOString() };
  const app = harness(async (_name, { body }) => {
    actions.push(body.action);
    if (body.action === 'read') return ok({ ...result,
      snapshot: { accounts: [eligible, empty, oversized], warnings: [], skippedPendingCount: 0 } });
    return ok(actions.includes('read') ? result : status);
  });
  app.ui.platform = 'web';
  app.ui.destinations = { state: 'ready', currencies: ['USD'] };
  const openings = [];
  app.ui.onAddDestination = (opener, preview) => { openings.push({ opener, preview }); return true; };
  t.after(() => {
    if (app.ui.buttons.has('Close SimpleFIN')) app.press('Close SimpleFIN');
    app.render();
  });
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  await app.settle();

  const label = 'Add a CAD manual account';
  const mismatch = app.ui.buttons.get(label);
  assert.ok(mismatch);
  assert.equal(app.ui.buttons.has('Add a EUR manual account'), false);
  assert.equal(app.ui.buttons.has('Add a GBP manual account'), false);
  assert.match(app.ui.text.join(' '), /Add a matching account here, then review the transactions in this preview/);
  assert.deepEqual(openings, []);

  app.ui.destinations = { state: 'ready', currencies: ['USD', 'CAD'] };
  app.render();
  assert.ok(app.ui.buttons.has(label));
  assert.ok(app.ui.buttons.has('Review this account'));

  app.ui.destinations = { state: 'refreshing' };
  app.render();
  mismatch.onPress({ currentTarget: {} });
  assert.deepEqual(openings, []);
  assert.equal(app.ui.buttons.has(label), false);

  app.ui.destinations = { state: 'ready', currencies: ['USD', 'CAD'] };
  app.render();
  const target = {};
  const control = {};
  app.ui.buttons.get(label).ref(control);
  app.ui.buttons.get(label).onPress({ currentTarget: target });
  app.render();
  assert.deepEqual(openings.map(({ opener, preview }) => [opener, preview.account]), [[target, eligible]]);
  assert.equal(openings[0].preview.getOpener(), control);
  app.ui.buttons.get(label).ref(null);
  assert.equal(openings[0].preview.getOpener(), undefined);
  assert.equal(app.ui.buttons.has(label), true);
  assert.match(app.ui.text.join(' '), /Fictional Canadian card/);
  assert.equal(app.ui.buttons.has('Refresh preview'), false);
  assert.match(app.ui.text.join(' '), /Refresh available/);
  assert.deepEqual(actions, ['status', 'read']);
});

test('browser window blur aborts an open preview even when the tab stays visible', async () => {
  let finishRead;
  let readSignal;
  const app = harness(async (_name, { body, signal }) => {
    if (body.action !== 'read') return ok(status);
    readSignal = signal;
    return new Promise((resolve) => { finishRead = resolve; });
  });
  app.ui.platform = 'web';
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  app.render();
  app.blurWindow();
  assert.equal(readSignal.aborted, true);
  finishRead(ok({ ...status, snapshot: { accounts: [account], warnings: [], skippedPendingCount: 0 } }));
  await app.settle();
  assert.equal(app.ui.buttons.has('Open SimpleFIN'), true);
  assert.equal(app.ui.buttons.has('Review this account'), false);
  assert.doesNotMatch(app.ui.text.join(' '), /Fictional checking/);
});

test('an access change before a read reply discards the data and releases the panel', async () => {
  let finishRead;
  const app = harness(async (_name, { body }) => body.action === 'read'
    ? new Promise((resolve) => { finishRead = resolve; }) : ok(status));
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  app.render();
  app.ui.accessCurrent = false;
  finishRead(ok({ ...status, snapshot: { accounts: [account], warnings: [], skippedPendingCount: 0 } }));
  // Settle while access is unavailable without rendering the cover first.
  await new Promise(setImmediate);
  app.ui.accessCurrent = true;
  app.render();
  assert.equal(app.ui.buttons.has('Review this account'), false);
  assert.equal(app.ui.buttons.get('Preview transactions').disabled, false);
});

test('an oversized SimpleFIN account does not consume the usable preview', async () => {
  const oversized = { ...account, reviewId: null, name: 'Large history', transactions: Array(CSV_IMPORT_ROW_LIMIT + 1).fill(account.transactions[0]) };
  let accept = false;
  const app = harness(async (_name, { body }) => ok(body.action === 'read' ? {
    ...status, snapshot: { accounts: [account, oversized], warnings: [], skippedPendingCount: 0 },
  } : status), () => accept);
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  await app.settle();
  assert.match(app.ui.text.join(' '), /too many transactions for one preview/);
  app.press('Review this account');
  app.render();
  assert.equal(app.ui.buttons.has('Review this account'), true, 'a refused handoff keeps the panel and snapshot open');
  accept = true;
  app.press('Review this account');
  app.render();
  assert.deepEqual(app.ui.chosen, [account]);
  assert.equal(app.ui.buttons.has('Open SimpleFIN'), true);
});

test('a background destination check hides the preview, restores it without spending a read, and retires it on failure', async () => {
  const requests = [];
  const app = harness(async (_name, { body }) => {
    requests.push(body.action);
    return ok(body.action === 'read' ? {
      ...status, snapshot: { accounts: [account], warnings: [], skippedPendingCount: 0 },
    } : status);
  });
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  await app.settle();
  const choose = app.ui.buttons.get('Review this account').onPress;
  for (const state of ['refreshing', 'unavailable']) {
    app.ui.destinations = { state, retry() {} };
    app.render();
    await app.settle();
    assert.equal(app.ui.buttons.has('Review this account'), false);
    choose();
    assert.deepEqual(app.ui.chosen, []);
    app.ui.destinations = { state: 'ready', currencies: [account.currency] };
    app.render();
    assert.equal(app.ui.buttons.has('Review this account'), state === 'refreshing');
  }
  assert.deepEqual(requests, ['status', 'read']);
});

test('setup accepts a verified empty account list and rejects stale or repeated token submissions', async () => {
  const requests = [];
  const app = harness(async (_name, { body }) => {
    requests.push(body.action);
    return ok(body.action === 'claim' ? status : { ...status, connectionId: null });
  });
  app.ui.destinations = { state: 'loading' };
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  assert.match(app.ui.text.join(' '), /Checking destination accounts/);
  assert.equal(app.ui.field, undefined);

  let retries = 0;
  app.ui.destinations = { state: 'unavailable', retry: () => { retries++; } };
  app.render();
  assert.equal(app.ui.field, undefined);
  assert.match(app.ui.text.join(' '), /Could not verify destination accounts/);
  app.ui.notices[0].onRetry();
  assert.equal(retries, 1);

  app.ui.destinations = { state: 'ready', currencies: [] };
  app.render();
  assert.match(app.ui.text.join(' '), /Preview your transactions first, then add a matching manual bank or card account/);
  app.ui.field.onChangeText('fictional-token');
  app.render();
  const submit = app.ui.buttons.get('Connect SimpleFIN').onPress;
  const enterToken = app.ui.field.onChangeText;
  app.ui.destinations = { state: 'unavailable', retry() {} };
  app.render();
  enterToken('fictional-token');
  submit();
  await app.settle();
  assert.deepEqual(requests, ['status']);
  app.ui.destinations = { state: 'ready', currencies: [] };
  app.render();
  assert.equal(app.ui.field.value, '');
  app.ui.field.onChangeText('fictional-token');
  app.render();
  const claim = app.ui.buttons.get('Connect SimpleFIN').onPress;
  claim();
  claim();
  await app.settle();
  assert.deepEqual(requests, ['status', 'claim']);
  assert.equal(app.ui.field, undefined);
  assert.equal(app.ui.buttons.get('Preview transactions').disabled, false);
});

test('an empty account list can preview once and offer a first destination after a refresh', async () => {
  const requests = [];
  const providerReply = Promise.withResolvers();
  const app = harness(async (_name, { body }) => {
    requests.push(body.action);
    if (body.action === 'read') return providerReply.promise;
    return ok(status);
  });
  const openings = [];
  const destinationButton = `Add a ${account.currency} manual account`;
  app.ui.destinations = { state: 'ready', currencies: [] };
  app.ui.onAddDestination = (_opener, preview) => { openings.push(preview); return true; };
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  app.ui.destinations = { state: 'refreshing' };
  app.render();
  providerReply.resolve(ok({ ...status, refreshAfter: new Date(Date.now() + 60_000).toISOString(),
    snapshot: { accounts: [account], warnings: [], skippedPendingCount: 0 } }));
  await app.settle();
  assert.equal(app.ui.buttons.has(destinationButton), false);
  app.ui.destinations = { state: 'ready', currencies: [] };
  app.render();
  assert.equal(app.ui.buttons.has('Review this account'), false);
  const addDestination = app.ui.buttons.get(destinationButton).onPress;

  app.ui.destinations = { state: 'refreshing' };
  app.render();
  addDestination({ currentTarget: {} });
  assert.deepEqual(openings, []);
  app.ui.destinations = { state: 'ready', currencies: [] };
  app.render();
  app.ui.buttons.get(destinationButton).onPress({ currentTarget: {} });
  assert.equal(openings.length, 1);
  assert.deepEqual(openings[0].account, account);
  assert.equal(openings[0].snapshot.accounts[0], openings[0].account);
  assert.deepEqual(requests, ['status', 'read']);
  app.press('Close SimpleFIN');
  app.render();
});

test('a saved SimpleFIN connection can be forgotten without an eligible destination', async () => {
  const requests = [];
  const app = harness(async (_name, { body }) => {
    requests.push(body.action);
    return ok(body.action === 'forget' ? { ...status, connectionId: null } : status);
  });
  app.ui.destinations = { state: 'unavailable', retry() {} };
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  assert.equal(app.ui.buttons.has('Preview transactions'), false);
  app.press('Forget SimpleFIN connection');
  app.render();
  app.press('Forget connection');
  await app.settle();
  assert.deepEqual(requests, ['status', 'forget']);
  assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
});

for (const action of ['status', 'claim', 'read', 'forget']) {
  test(`a hung SimpleFIN ${action} releases Import and recovers only through Check connection`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const calls = [];
    let lateReply;
    const app = harness(async (_name, { body, signal: requestSignal }) => {
      calls.push({ action: body.action, signal: requestSignal });
      if (body.action === action && !lateReply) return new Promise((resolve) => { lateReply = resolve; });
      if (action === 'claim') return ok({ ...status, connectionId: null, ...(lateReply ? { claimState: 'pending' } : {}) });
      return ok(status);
    });
    app.render();
    app.press('Open SimpleFIN');
    app.render();
    await app.settle();
    if (action === 'claim') {
      app.ui.field.onChangeText('fixture-token');
      app.render();
      app.press('Connect SimpleFIN');
    } else if (action === 'read') app.press('Preview transactions');
    else if (action === 'forget') {
      app.press('Forget SimpleFIN connection');
      app.render();
      app.press('Forget connection');
    }
    app.render();
    assert.equal(app.ui.busy.at(-1), true);
    assert.equal(calls.at(-1).action, action);
    assert.equal(calls.at(-1).signal.aborted, false);
    t.mock.timers.tick(15_000);
    await app.settle();
    assert.equal(calls.at(-1).signal.aborted, true);
    assert.equal(app.ui.busy.at(-1), false);
    assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
    const expectedCalls = action === 'status' ? ['status'] : ['status', action];
    assert.deepEqual(calls.map(({ action }) => action), expectedCalls);
    lateReply(ok({ ...status, snapshot: { accounts: [account], skippedPendingCount: 0, warnings: [] } }));
    await app.settle();
    assert.equal(app.ui.buttons.has('Review this account'), false);
    app.press('Check connection');
    await app.settle();
    assert.deepEqual(calls.map(({ action }) => action), [...expectedCalls, 'status']);
    if (action === 'claim') assert.equal(app.ui.field, undefined);
  });
}

test('tokens are cleared immediately and a lost claim reply only offers an explicit status check', async () => {
  const requests = [];
  let failClaim;
  const app = harness(async (_name, { body }) => {
    requests.push(body.action);
    if (body.action === 'claim') return await new Promise((_, reject) => { failClaim = reject; });
    return ok({ ...status, connectionId: requests.length === 1 ? null : connectionId });
  });
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.ui.field.onChangeText('fictional-token');
  app.render();
  app.press('Connect SimpleFIN');
  app.render();
  assert.equal(app.ui.field.value, '');
  failClaim(new Error('fictional-token'));
  await app.settle();
  assert.deepEqual(requests, ['status', 'claim']);
  assert.doesNotMatch(app.ui.text.join(' '), /fictional-token/);
  app.press('Check connection');
  await app.settle();
  assert.deepEqual(requests, ['status', 'claim', 'status']);
});

test('an unresolved setup requires a fresh revocation acknowledgment before a replacement claim', async () => {
  const attempts = [];
  const app = harness(async (_name, { body }) => {
    attempts.push(body.action);
    if (body.action === 'claim') return ok(status);
    return ok({ ...status, connectionId: null, claimState: attempts.length === 1 ? 'pending' : 'unconfirmed' });
  });
  app.ui.platform = 'web';
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  assert.equal(app.ui.field, undefined);
  assert.equal(app.ui.buttons.has('Connect SimpleFIN'), false);
  assert.match(app.ui.text.join(' '), /Wait a minute/);
  app.press('Check connection');
  await app.settle();
  assert.deepEqual(attempts, ['status', 'status']);
  assert.match(app.ui.text.join(' '), /revoke any Mintea access/);
  assert.deepEqual(app.ui.links, ['https://bridge.simplefin.org/']);
  assert.equal(app.ui.field, undefined);
  assert.equal(app.ui.checkbox.accessibilityState.checked, false);
  app.ui.checkbox.onPress();
  app.render();
  assert.equal(app.ui.checkbox.accessibilityState.checked, true);
  app.ui.field.onChangeText('discarded-token');
  app.render();
  const oldSubmit = app.ui.buttons.get('Connect SimpleFIN').onPress;
  app.ui.checkbox.onPress();
  app.render();
  oldSubmit();
  assert.equal(app.ui.field, undefined);
  assert.deepEqual(attempts, ['status', 'status']);
  app.ui.checkbox.onPress();
  app.render();
  assert.equal(app.ui.field.value, '');
  oldSubmit();
  assert.deepEqual(attempts, ['status', 'status']);
  app.ui.field.onChangeText('replacement-token');
  app.render();
  app.press('Connect SimpleFIN');
  await app.settle();
  assert.deepEqual(attempts, ['status', 'status', 'claim']);
});

test('a backgrounded preview aborts and its late reply never reaches a reopened or switched session', async () => {
  const requests = [];
  let finishRead;
  const app = harness(async (_name, { body, signal: abort }) => {
    requests.push({ action: body.action, abort });
    if (body.action === 'read') return await new Promise((resolve) => { finishRead = resolve; });
    return ok(status);
  });
  app.render();
  app.press('Open SimpleFIN');
  app.render();
  await app.settle();
  app.press('Preview transactions');
  app.render();
  app.callbacks.appState('background');
  app.ui.scope = {};
  app.render();
  assert.equal(requests[1].abort.aborted, true);
  await app.settle();
  assert.deepEqual(app.ui.busy, [true, false, true, false], 'clear busy while the transport still waits');
  finishRead(ok({ ...status, snapshot: { accounts: [account], warnings: [], skippedPendingCount: 0 } }));
  await app.settle();
  assert.equal(app.ui.buttons.has('Review this account'), false);
  assert.deepEqual(app.ui.busy, [true, false, true, false]);
  assert.deepEqual(app.ui.chosen, []);
});
