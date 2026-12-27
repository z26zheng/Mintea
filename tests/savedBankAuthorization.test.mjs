import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';
import { reportingTimestampFormatter } from '../packages/core/src/domain/dates.ts';
import { localSessionId } from '../apps/mintea/lib/authSession.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import * as locks from '../apps/mintea/lib/deviceLockState.ts';
import siteUrl from '../apps/mintea/lib/siteUrl.js';

function compile(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const load = new Function('exports', 'require', 'window', 'document', outputText);
  return (modules, browserWindow, browserDocument) => {
    const exports = {};
    load(exports, (name) => {
      assert.ok(Object.hasOwn(modules, name), name);
      return modules[name];
    }, browserWindow, browserDocument);
    return exports;
  };
}

const api = compile('../packages/core/src/plaid/index.ts')({
  '../db/client': {}, '../domain/exportPages': {}, '../domain/plaidSync': {}, '../domain/phone': {},
});
const connect = compile('../apps/mintea/lib/usePlaidConnect.ts');
const component = compile('../apps/mintea/components/settings/SavedBankAuthorization.tsx');
const selector = 'a'.repeat(64);
const review = () => ({ selector, stagedAt: '2025-12-25T17:35:00.000Z', expiresAt: new Date(Date.now() + 60_000).toISOString() });
const item = { id: '12345678-1234-4234-8234-123456789abc', owner_user_id: 'reader', household_id: 'home', institution_name: 'Example Bank' };
const previewLabel = 'Review saved authorization';
const finishLabel = 'Finish saved authorization';
function login(id = 'original') {
  const body = Buffer.from(JSON.stringify({ sub: 'reader', session_id: id })).toString('base64url');
  return { access_token: `fixture.${body}.signature`, user: { id: 'reader' } };
}

function settings() {
  const requests = [];
  const slots = [];
  const routeEvents = new EventTarget();
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const onlineListeners = new Set();
  const data = {
    session: login(), serverSession: login(), scope: {}, household: 'home', serverHousehold: 'home',
    online: true, focused: true, mfaStatus: 'ready', access: { status: 'ready', revision: 0 }, items: [],
  };
  let cursor = 0;
  let layout;
  const client = {
    auth: { getSession: async () => ({ data: { session: data.serverSession } }) },
    from: () => ({ select: () => ({ eq: () => ({ setHeader: (_key, value) => ({ abortSignal: (signal) => ({ async single() {
      assert.equal(signal.aborted, false);
      assert.equal(value, `Bearer ${data.serverSession.access_token}`);
      return { data: { household_id: data.serverHousehold } };
    } }) }) }) }) }),
    functions: { async invoke(name, { body, headers, signal }) {
      assert.equal(name, 'plaid-exchange');
      assert.equal(headers.Authorization, `Bearer ${data.serverSession.access_token}`);
      requests.push(body);
      const reply = await data.respond?.(body.action, signal) ??
        (body.action === 'review-saved' ? { review: review() } : { itemId: item.id });
      return { data: reply };
    } },
  };
  const react = {
    useCallback(fn, deps) {
      const slot = cursor++;
      const prior = slots[slot];
      if (prior?.deps.length === deps.length && deps.every((value, index) => Object.is(value, prior.deps[index]))) return prior.fn;
      slots[slot] = { fn, deps };
      return fn;
    },
    useSyncExternalStore: (_subscribe, read) => read(),
    useRef: (value) => slots[cursor++] ??= { current: value },
    useState(value) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = value;
      return [slots[slot], (next) => { slots[slot] = next; }];
    },
    useLayoutEffect(effect, deps) {
      const slot = cursor++;
      layout.push(() => {
        const previous = slots[slot];
        if (deps && previous?.deps && deps.every((value, i) => Object.is(previous.deps[i], value))) return;
        previous?.dispose?.();
        slots[slot] = { deps, dispose: effect() };
      });
    },
  };
  const core = { ...api, profileQuery: () => ({}), reportingTimestampFormatter };
  const native = { Platform: { OS: 'web' }, Text: 'Text', View: 'View' };
  const monitor = { getSnapshot: () => data.access };
  const connected = {
    isOnline: () => data.online,
    subscribe(listener) {
      onlineListeners.add(listener);
      return () => onlineListeners.delete(listener);
    },
  };
  const query = { onlineManager: connected, useQuery: () => ({ data: { id: 'reader', household_id: data.household } }) };
  const hooks = connect({
    react, 'react-native': native, '@tanstack/react-query': query, '@mintea/core': core,
    'expo-constants': {}, './siteUrl.js': siteUrl,
    './authSession': { localSessionId }, './requestDeadline': deadlines,
    './auth': { useAuth: () => {
      const scope = data.scope;
      return { client, session: data.session, sessionScope: scope, mfaStatus: data.mfaStatus, isCurrentSession: () => data.scope === scope };
    } },
  });
  const route = { isFocused: () => data.focused, addListener(name, listener) {
    routeEvents.addEventListener(name, listener);
    return () => routeEvents.removeEventListener(name, listener);
  } };
  const node = (type, props) => ({ type, props });
  const { SavedBankAuthorization, bankConnectionSnapshot } = component({
    react, 'react-native': native, 'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'expo-router': { useNavigation: () => route }, '@tanstack/react-query': query, '@mintea/core': core,
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ ...data.access, monitor }) },
    '../../lib/deviceLock': { useDeviceLock: () => null }, '../../lib/deviceLockState': locks,
    '../../lib/requestDeadline': deadlines, '../../lib/usePlaidConnect': hooks,
    '../ui': { Button: 'Button', ErrorNotice: 'ErrorNotice' },
  }, window, document);
  const { store } = hooks.usePlaidExchangeReview();
  slots.length = 0;
  let check = null;
  function checkConnections() {
    const current = store.observe(store.read(), 'pending');
    check = { store, review: current, revision: store.getRevision(), snapshot: bankConnectionSnapshot(data.items) };
  }
  const readConnections = async (signal) => {
    requests.push('read connections');
    return await data.read?.(signal) ?? data.items;
  };
  function render() {
    cursor = 0;
    layout = [];
    const tree = SavedBankAuthorization({ check, ready: data.focused, snapshot: bankConnectionSnapshot(data.items),
      timeZone: 'America/New_York', readConnections, loadingConnections: false });
    layout.forEach((effect) => effect());
    const actions = new Map();
    const text = [];
    function visit(value) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (typeof value === 'string') text.push(value);
      else if (value?.props) {
        if (value.type === 'Button') actions.set(value.props.label, value.props.onPress);
        if (value.type === 'ErrorNotice') text.push(value.props.message);
        visit(value.props.children);
      }
    }
    visit(tree);
    return { actions, text: text.join(' ') };
  }
  return { data, store, render, requests, checkConnections, unmount: () => slots.forEach((slot) => slot?.dispose?.()),
    blur: () => window.dispatchEvent(new Event('blur')),
    hideAndShow() {
      document.visibilityState = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      document.visibilityState = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    },
    loseFocus() {
      data.focused = false;
      routeEvents.dispatchEvent(new Event('blur'));
      data.focused = true;
    },
    offline() {
      data.online = false;
      onlineListeners.forEach(listener => listener(false));
    },
  };
}

test('saved recovery requires a checked list, explicit review, and a separate finish', async () => {
  const screen = settings();
  assert.equal(screen.render().actions.has(previewLabel), false);
  screen.checkConnections();
  const preview = screen.render().actions.get(previewLabel);
  preview();
  preview();
  await flush();
  assert.deepEqual(screen.requests, [{ action: 'review-saved' }]);
  const reviewed = screen.render();
  assert.match(reviewed.text, /Dec 25, 2025.*12:35 PM EST/);
  assert.match(reviewed.text, /couldn’t verify which bank.*recognize this attempt.*matching connection.*Refresh banks/);
  assert.doesNotMatch(reviewed.text, new RegExp(selector));
  reviewed.actions.get('Cancel')();
  reviewed.actions.get(finishLabel)();
  assert.equal(screen.render().actions.has(finishLabel), false);
  screen.render().actions.get(previewLabel)();
  await flush();
  reviewed.actions.get(finishLabel)();
  assert.deepEqual(screen.requests, [{ action: 'review-saved' }, { action: 'review-saved' }]);

  screen.data.respond = (action) => {
    assert.equal(action, 'finish-saved');
    screen.data.items = [item];
    return { itemId: item.id };
  };
  const finish = screen.render().actions.get(finishLabel);
  finish();
  finish();
  await flush();
  assert.deepEqual(screen.requests, [{ action: 'review-saved' }, { action: 'review-saved' },
    'read connections', { action: 'finish-saved', selector }, 'read connections']);
  assert.equal(screen.store.read().phase, 'saved');
  assert.equal(screen.render().actions.has(finishLabel), false);
  screen.unmount();
});

test('null, expired, and malformed worker previews expose no finish action or selector', async () => {
  for (const result of [null, { ...review(), expiresAt: '2025-12-25T17:36:00.000Z' }, { ...review(), bank: 'sensitive' }]) {
    const screen = settings();
    screen.checkConnections();
    screen.data.respond = () => ({ review: result });
    screen.render().actions.get(previewLabel)();
    await flush();
    const rendered = screen.render();
    assert.equal(rendered.actions.has(finishLabel), false);
    assert.doesNotMatch(rendered.text, new RegExp(selector));
    assert.equal(screen.store.read().phase, 'pending');
    screen.unmount();
  }
});

test('an interruption aborts preview immediately and keeps late responses out of the review', async () => {
  for (const event of ['hideAndShow', 'blur', 'loseFocus', 'offline']) {
    const screen = settings();
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    screen.checkConnections();
    screen.data.respond = (_action, signal) => { started.resolve(signal); return response.promise; };
    screen.render().actions.get(previewLabel)();
    const signal = await started.promise;
    screen[event]();
    assert.equal(signal.aborted, true);
    response.resolve({ review: review() });
    await flush();
    assert.equal(screen.render().actions.has(finishLabel), false);
    screen.unmount();
  }
});

test('a retired login, household, access revision, MFA, or changed list requires a fresh review', async () => {
  for (const change of [
    (data) => { data.scope = {}; data.session = login('replacement'); },
    (data) => { data.household = 'different'; },
    (data) => { data.access = { ...data.access, revision: 1 }; },
    (data) => { data.mfaStatus = 'required'; },
    (data) => { data.items = [item]; },
  ]) {
    const screen = settings();
    screen.checkConnections();
    screen.render().actions.get(previewLabel)();
    await flush();
    const finish = screen.render().actions.get(finishLabel);
    assert.ok(finish);
    change(screen.data);
    screen.render();
    finish();
    await flush();
    assert.equal(screen.render().actions.has(finishLabel), false);
    assert.deepEqual(screen.requests, [{ action: 'review-saved' }]);
    screen.unmount();
  }
});

test('a change to the saved environment invalidates an authorization reviewed against the same bank', async () => {
  const screen = settings();
  screen.data.items = [{ ...item, plaid_environment: 'sandbox' }];
  screen.checkConnections();
  screen.render().actions.get(previewLabel)();
  await flush();
  screen.data.read = async () => [{ ...item, plaid_environment: 'production' }];
  screen.render().actions.get(finishLabel)();
  await flush();
  assert.deepEqual(screen.requests, [{ action: 'review-saved' }, 'read connections']);
  assert.equal(screen.render().actions.has(finishLabel), false);
  screen.unmount();
});

test('the finish preflight rejects a changed connection list or a mismatched server login or household', async () => {
  for (const change of [
    (data) => { data.read = async () => [item]; },
    (data) => { data.serverHousehold = 'different'; },
    (data) => { data.serverSession = login('replacement'); },
  ]) {
    const screen = settings();
    screen.checkConnections();
    screen.render().actions.get(previewLabel)();
    await flush();
    change(screen.data);
    screen.render().actions.get(finishLabel)();
    await flush();
    assert.deepEqual(screen.requests, [{ action: 'review-saved' }, 'read connections']);
    assert.equal(screen.render().actions.has(finishLabel), false);
    screen.unmount();
  }
});

test('losing the foreground during the fresh connection read prevents finish after returning', async () => {
  const screen = settings();
  const started = Promise.withResolvers();
  const result = Promise.withResolvers();
  screen.checkConnections();
  screen.render().actions.get(previewLabel)();
  await flush();
  screen.data.read = (signal) => { started.resolve(signal); return result.promise; };
  const finish = screen.render().actions.get(finishLabel);
  finish();
  const signal = await started.promise;
  screen.hideAndShow();
  assert.equal(signal.aborted, true);
  result.resolve([]);
  await flush();
  assert.deepEqual(screen.requests, [{ action: 'review-saved' }, 'read connections']);
  assert.equal(screen.render().actions.has(finishLabel), false);
  screen.unmount();
});

test('an uncertain finish or mismatched saved item cannot replay the reviewed selector', async () => {
  for (const respond of [
    () => { throw new Error('lost response ' + selector); },
    () => ({ itemId: item.id }),
    () => ({ itemId: item.id, authorization: selector }),
  ]) {
    const screen = settings();
    screen.checkConnections();
    screen.render().actions.get(previewLabel)();
    await flush();
    screen.data.respond = respond;
    const finish = screen.render().actions.get(finishLabel);
    finish();
    await flush();
    assert.equal(screen.store.read().phase, 'unconfirmed');
    const result = screen.render();
    assert.match(result.text, /Could not confirm.*Check bank connections/);
    assert.doesNotMatch(result.text, new RegExp(selector));
    assert.equal(result.actions.has(previewLabel), false);
    assert.equal(result.actions.has(finishLabel), false);
    finish();
    assert.equal(screen.requests.filter((entry) => entry.action === 'finish-saved').length, 1);
    screen.unmount();
  }
});
