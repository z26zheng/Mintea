import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import { deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, next) {
  return next(context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')
    ? specifier + '.ts' : specifier, context);
} });
const { balanceHistoryCsv } = await import(new URL('domain/balanceHistory.ts', core));
const { verifyBalanceHistoryExport } = await import(new URL('db/balanceHistory.ts', core));
hooks.deregister();

const jsx = (type, props) => ({ type, props });
function transpile(relativePath) {
  const file = new URL(relativePath, import.meta.url);
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}

const componentSource = transpile('../apps/mintea/components/accounts/BalanceHistoryExport.tsx');
const handoffSource = transpile('../apps/mintea/lib/fileHandoff.ts');
const account = {
  id: 'specific-card', household_id: 'home', owner_user_id: 'other-member', visibility: 'family',
  updated_at: 'account-revision', name: '=Private name', is_asset: false,
};
const history = [
  { date: '2026-12-23', balanceCents: -300, currency: 'CAD' },
  { date: '2026-12-22', balanceCents: 100, currency: null },
];
const flush = () => new Promise((resolve) => setImmediate(resolve));

function exportView(platform = 'web') {
  const browserWindow = new EventTarget();
  const browserDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const handoff = {};
  new Function('require', 'exports', 'window', 'document', handoffSource)(() => ({ withRequestDeadline }), handoff, browserWindow, browserDocument);
  const blur = new Set();
  const appStateListeners = new Set();
  const accessListeners = new Set();
  const state = [];
  const copies = [];
  const reads = [];
  let slot = 0;
  let currentEffect;
  let focused = true;
  let sessionCurrent = true;
  let access = { status: 'ready', revision: 1 };
  let readHistory = async () => history;
  let beforeHandoff;
  let shareSheet;
  let saving;
  let exportSignal;
  let refreshes = 0;
  const fakeClient = {};
  const auth = { client: fakeClient, session: { user: { id: 'reader' } }, queryViewer: 'reader', sessionScope: {},
    mfaStatus: 'ready', isCurrentSession: () => sessionCurrent };
  const navigation = {
    isFocused: () => focused,
    addListener(event, listener) {
      assert.equal(event, 'blur');
      blur.add(listener);
      return () => blur.delete(listener);
    },
  };
  const appState = {
    currentState: 'active',
    addEventListener(event, listener) {
      assert.equal(event, 'change');
      appStateListeners.add(listener);
      return { remove: () => appStateListeners.delete(listener) };
    },
  };
  const monitor = {
    getSnapshot: () => access,
    subscribe(listener) {
      accessListeners.add(listener);
      return () => accessListeners.delete(listener);
    },
  };
  const modules = {
    react: {
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      },
      useRef: (initial) => state[slot++] ??= { current: initial },
      useLayoutEffect(run, deps) {
        if (currentEffect && deps.every((value, index) => value === currentEffect.deps[index])) return;
        currentEffect?.cleanup();
        currentEffect = { cleanup: run(), deps };
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { AppState: appState, Platform: { OS: platform }, Text: 'Text', View: 'View' },
    'expo-router': { useNavigation: () => navigation },
    '@mintea/core': {
      balanceHistoryCsv,
      async verifyBalanceHistoryExport(client, reader, selected, signal) {
        assert.equal(client, fakeClient);
        assert.equal(signal.aborted, false);
        reads.push([reader, selected.household_id, selected.id, selected.updated_at, selected.is_asset]);
        return readHistory(signal);
      },
    },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ ...access, monitor }) },
    '../../lib/auth': { useAuth: () => auth },
    '../../lib/deviceLock': { useDeviceLock: () => null },
    '../../lib/deviceLockState': { deviceLockCoversSession },
    '../../lib/fileHandoff': handoff,
    '../../lib/saveFile': { canSaveFiles: true, saveTextFile(name, text, mime, current, verify, options) {
      exportSignal = options.signal;
      saving = (async () => {
        if (!current()) return false;
        await handoff.prepareFileHandoff(verify, options);
        beforeHandoff?.();
        if (!current()) return false;
        options.onHandoff();
        copies.push({ name, text, mime });
        await shareSheet;
        return true;
      })();
      return saving;
    } },
    '../ui': { Button: 'Button', ErrorNotice: 'ErrorNotice' },
  };
  const exports = {};
  new Function('require', 'exports', 'document', componentSource)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, browserDocument);
  const props = { account, viewerId: 'reader', snapshots: history, verified: true, refresh: () => refreshes++ };
  function render() {
    slot = 0;
    const tree = exports.BalanceHistoryExport(props);
    const children = tree?.props.children ?? [];
    return {
      button: children.find((child) => child?.type === 'Button')?.props,
      alert: children.find((child) => child?.type === 'ErrorNotice')?.props,
      status: children.find((child) => child?.props?.['aria-live'])?.props.children,
    };
  }
  return {
    props, reads, copies, render, auth,
    refreshes: () => refreshes,
    press() { render().button.onPress(); },
    async settle() { await saving?.catch(() => {}); await flush(); },
    changeHistory(read) { readHistory = read; },
    beforeHandoff(callback) { beforeHandoff = callback; },
    waitForShare(promise) { shareSheet = promise; },
    isAborted: () => exportSignal?.aborted,
    signOut() { sessionCurrent = false; },
    changeAccess(next) {
      access = next;
      accessListeners.forEach((listener) => listener());
    },
    hide() {
      if (platform === 'web') {
        browserDocument.visibilityState = 'hidden';
        browserDocument.dispatchEvent(new Event('visibilitychange'));
        browserDocument.visibilityState = 'visible';
        browserDocument.dispatchEvent(new Event('visibilitychange'));
      } else {
        for (const status of ['background', 'active']) {
          appState.currentState = status;
          appStateListeners.forEach((listener) => listener(status));
        }
      }
    },
    blur() {
      focused = false;
      blur.forEach((listener) => listener());
      focused = true;
    },
  };
}

test('balance export verifies one visible account and keeps names and account IDs out of the file', async () => {
  const view = exportView();
  assert.equal(view.render().button.label, 'Export balance history CSV');
  view.press();
  await view.settle();
  assert.deepEqual(view.reads, [['reader', 'home', 'specific-card', 'account-revision', false]]);
  assert.deepEqual(view.copies, [{
    name: 'mintea-balance-history.csv', mime: 'text/csv',
    text: '\uFEFFDate,Balance,Currency\r\n2026-12-23,3.00,CAD\r\n2026-12-22,-1.00,\r\n',
  }]);
  assert.equal(view.render().status, 'Balance history download started.');
});

test('unverified, empty, cross-household, or changed balance history cannot be handed off', async () => {
  const view = exportView();
  view.props.verified = false;
  assert.equal(view.render().button.disabled, true);
  view.press();
  assert.deepEqual(view.reads, []);
  view.props.verified = true;
  view.props.snapshots = [];
  assert.equal(view.render().button, undefined);
  view.props.snapshots = history;
  view.props.account = { ...account, visibility: 'private' };
  assert.equal(view.render().button.disabled, true);
  view.props.account = account;
  assert.deepEqual(view.reads, []);
  for (const read of [async () => { throw new Error('Scope lost'); }, async () => [], async () => history.slice(0, 1),
    async () => [{ ...history[0], balanceCents: -900 }, history[1]],
    async () => [history[0], { ...history[1], currency: 'CAD' }],
    async () => [history[0], { ...history[1], date: '2026-12-21' }]]) {
    view.changeHistory(read);
    view.press();
    await view.settle();
    assert.match(view.render().alert.message, /verify the complete balance history/);
    assert.deepEqual(view.copies, []);
  }
  view.render().alert.onRetry();
  assert.equal(view.refreshes(), 1);
});

test('export verification reads exact cents and actual currency with a single scoped RPC', async () => {
  const calls = [];
  const actual = [
    { date: '2026-12-23', balance_cents: '-9223372036854775808', balance_currency: null, investment_currency: 'CAD' },
    { date: '2026-12-22', balance_cents: '100', balance_currency: 'CAD' },
  ];
  let reply = actual;
  const client = createClient('http://localhost', 'test', { auth: { persistSession: false, autoRefreshToken: false }, global: {
    async fetch(url, init) {
      calls.push([new URL(url).pathname, init.method, JSON.parse(init.body)]);
      return Response.json(reply);
    },
  } });
  const signal = new AbortController().signal;
  const read = () => verifyBalanceHistoryExport(client, 'reader', account, signal);
  assert.equal(balanceHistoryCsv(await read(), account.is_asset),
    '\uFEFFDate,Balance,Currency\r\n2026-12-23,92233720368547758.08,\r\n2026-12-22,-1.00,CAD\r\n');
  assert.deepEqual(calls, [['/rest/v1/rpc/verify_balance_history_export', 'POST', {
    p_reader_id: 'reader', p_household_id: 'home', p_account_id: 'specific-card',
    p_expected_updated_at: 'account-revision', p_is_asset: false,
  }]]);
  for (reply of [null, {}, [null], [actual[1], actual[0]], [actual[0], actual[0]],
    [{ ...actual[0], date: '2026-02-30' }], [{ ...actual[0], balance_cents: 100 }],
    [{ ...actual[0], balance_currency: undefined }]]) {
    await assert.rejects(read());
  }
});

test('a brief hide, blur, or access interruption retires an in-flight balance export', async () => {
  for (const [platform, interrupt] of [
    ['web', (view) => view.hide()],
    ['android', (view) => view.hide()],
    ['ios', (view) => view.blur()],
    ['web', (view) => { view.changeAccess({ status: 'checking', revision: 1 }); view.changeAccess({ status: 'ready', revision: 2 }); }],
  ]) {
    const view = exportView(platform);
    const read = Promise.withResolvers();
    view.changeHistory(() => read.promise);
    view.press();
    await flush();
    assert.equal(view.reads.length, 1);
    interrupt(view);
    assert.equal(view.isAborted(), true);
    await view.settle();
    read.resolve(history);
    assert.deepEqual(view.copies, []);
    assert.equal(view.render().status, 'Balance history export canceled.');
    view.changeHistory(async () => history);
    view.press();
    await view.settle();
    assert.equal(view.copies.length, 1);
  }
});

test('the final balance file handoff checks the live session and a native chooser can finish', async () => {
  const web = exportView();
  web.beforeHandoff(() => web.signOut());
  web.press();
  await web.settle();
  assert.equal(web.reads.length, 1);
  assert.deepEqual(web.copies, []);

  const native = exportView('android');
  const sheet = Promise.withResolvers();
  native.waitForShare(sheet.promise);
  native.press();
  await flush();
  assert.equal(native.copies.length, 1);
  native.hide();
  assert.equal(native.isAborted(), false);
  sheet.resolve();
  await native.settle();
  assert.equal(native.render().status, 'Share sheet closed.');
});
