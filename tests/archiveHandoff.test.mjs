import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { browserFileHandoff } from './exportHandoffHarness.mjs';

const source = new URL('../apps/mintea/components/export/ArchiveExport.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const jsx = (type, props) => ({ type, props });

function archiveScreen(platform = 'web') {
  const slots = [];
  let index;
  let sessionScope = {};
  let revision = 1;
  let cleanup;
  let verify = async () => {};
  let preparation;
  let chooser;
  const shares = [];
  const handoffs = [];
  const browser = browserFileHandoff();
  const { fileHandoff } = browser;
  const appStateEvents = new Set();
  const data = new Proxy({ account_sharing_history: { changes: [] }, preferences: { notifications: [] },
    local_plan: { goals: [], scenarios: [] } }, { get: (object, key) => object[key] ?? [] });
  const preview = { archive: { created_at: '2026-12-23', data }, access: { timezone: 'UTC' } };
  const useState = (initial) => {
    const slot = index++;
    if (!(slot in slots)) slots[slot] = initial;
    return [slots[slot], (value) => { slots[slot] = value; }];
  };
  const modules = {
    react: { useState, useRef: (current) => useState({ current })[0], useCallback: (callback) => callback },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View',
      AppState: { addEventListener(_, callback) {
        appStateEvents.add(callback);
        return { remove: () => appStateEvents.delete(callback) };
      } },
    },
    'expo-router': { useNavigation: () => ({ isFocused: () => true }), useFocusEffect: (callback) => { cleanup ??= callback(); } },
    '@expo/vector-icons/Ionicons': {},
    '@mintea/core': { safeFileName: () => 'mintea-archive.json', toIsoDateInTimeZone: () => '2026-12-23' },
    '../../lib/auth': { useAuth: () => {
      const startingScope = sessionScope;
      return { session: { user: { id: 'reader' } }, sessionScope, isCurrentSession: () => startingScope === sessionScope };
    } },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({
      revision, monitor: { getSnapshot: () => ({ revision, status: 'ready' }) },
    }) },
    '../../lib/archive': { ARCHIVE_EXCLUSIONS: [], ARCHIVE_LIMIT: 5000 },
    '../../lib/archiveQueries': { prepareArchive: async () => { if (preparation) await preparation; return preview; },
      verifyArchiveBeforeSave: (...args) => verify(args[6]) },
    '../../lib/fileHandoff': fileHandoff,
    '../../lib/saveFile': { saveTextFile: async (name, contents, mime, isCurrent, verify, options) => {
      handoffs.push(options);
      if (platform === 'web') {
        const started = await browser.saveTextFile(name, contents, mime, isCurrent, verify, options);
        if (started) shares.push('archive');
        return started;
      }
      await fileHandoff.prepareFileHandoff(verify, options);
      if (!isCurrent()) return false;
      options.onHandoff();
      shares.push('archive');
      await chooser;
      return true;
    } },
    '../../lib/usePlanningWorkspace': { usePlanningWorkspace: () => ({ data: { scenarios: [] }, localGoals: [] }) },
    '../ui': { Badge: 'Badge', Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice', IconBadge: 'IconBadge' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  function find(type, label) {
    index = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      nodes.push(node);
      visit(node.props.children);
    }
    visit(exports.ArchiveExport({ readerId: 'reader' }));
    return nodes.find((node) => node.type === type && (!label || node.props.label === label || node.props.children === label))?.props;
  }
  const button = (label) => find('Button', label);
  return { browser, button, shares, handoffs, error: () => find('ErrorNotice')?.message,
    approve: () => find('Pressable').onPress(),
    verifyWith: (next) => { verify = next; },
    rotate: (scope) => { if (scope === 'reader') sessionScope = {}; else revision++; },
    blur() { cleanup(); cleanup = undefined; },
    changeAppState: (state) => appStateEvents.forEach((callback) => callback(state)),
    waitForShare: (pending) => { chooser = pending; },
    delayPreparation: (pending) => { preparation = pending; },
    shows: (message) => Boolean(find('Text', message)),
  };
}

test('archive cancellation and deadline keep the current preview but still require a fresh check', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = archiveScreen();
  await view.button('Prepare archive').onPress();
  view.approve();
  const stuck = Promise.withResolvers();
  view.verifyWith(() => stuck.promise);
  view.button('Download archive').onPress();
  view.button('Cancel archive export').onPress();
  assert.equal(view.button('Download archive').disabled, false);

  view.button('Download archive').onPress();
  t.mock.timers.tick(60_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(view.error(), /final export check took too long/);
  assert.equal(view.button('Download archive').disabled, false);
  assert.deepEqual(view.shares, []);

  view.verifyWith(async () => { throw new Error('The archive changed. Prepare it again.'); });
  view.button('Download archive').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(view.error(), /archive changed/);
  assert.equal(view.button('Download archive'), undefined);
  stuck.resolve();
  assert.deepEqual(view.shares, []);
});

test('native backgrounding cancels archive preparation without showing a stale preview or an abort error', async () => {
  const view = archiveScreen('ios');
  const preparing = Promise.withResolvers();
  view.delayPreparation(preparing.promise);
  view.button('Prepare archive').onPress();
  view.changeAppState('inactive');
  view.changeAppState('active');
  preparing.reject(new Error('Aborted'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.error(), undefined);
  assert.equal(view.button('Save or share archive'), undefined);
  assert.equal(view.button('Prepare archive').disabled, false);
  assert.ok(view.shows('Archive preparation canceled.'));
  assert.deepEqual(view.shares, []);
});

test('archive retires its preview on blur, reader change or access revision', async () => {
  for (const interruption of ['blur', 'reader', 'access']) {
    const view = archiveScreen();
    await view.button('Prepare archive').onPress();
    view.approve();
    const verifying = Promise.withResolvers();
    view.verifyWith(() => verifying.promise);
    view.button('Download archive').onPress();
    if (interruption === 'blur') view.blur();
    else view.rotate(interruption);
    assert.equal(view.button('Download archive'), undefined);
    verifying.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(view.shares, []);
  }
});


test('browser archive retirement aborts verification and the auth-lock wait without reviving an old file', async () => {
  for (const event of ['blur', 'hide']) {
    const view = archiveScreen();
    await view.button('Prepare archive').onPress();
    view.approve();
    const interrupt = () => {
      if (event === 'blur') view.browser.blur();
      else {
        view.browser.visibility('hidden');
        view.browser.visibility('visible');
      }
    };
    const check = Promise.withResolvers();
    view.verifyWith(() => check.promise);
    view.button('Download archive').onPress();
    assert.equal(view.handoffs[0].signal.aborted, false);
    interrupt();
    assert.equal(view.handoffs[0].signal.aborted, true);
    check.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(view.error(), undefined);
    assert.equal(view.button('Download archive').disabled, false);
    assert.deepEqual(view.browser.files, []);

    view.verifyWith(async () => {});
    const lock = Promise.withResolvers();
    const waiting = Promise.withResolvers();
    view.browser.waitForLock(() => { waiting.resolve(); return lock.promise; });
    view.button('Download archive').onPress();
    await waiting.promise;
    interrupt();
    assert.equal(view.handoffs[1].signal.aborted, true);
    lock.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(view.browser.files, []);

    view.browser.waitForLock(undefined);
    view.browser.afterHandoff(() => {
      interrupt();
      assert.equal(view.handoffs[2].signal.aborted, false);
    });
    view.button('Download archive').onPress();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(view.browser.files.length, 1);
    assert.equal(view.browser.files[0].name, 'mintea-archive.json');
  }
});

test('archive rejects a replacement login inside the browser auth lock without a render', async () => {
  const view = archiveScreen();
  await view.button('Prepare archive').onPress();
  view.approve();
  const lock = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  view.browser.waitForLock(() => { waiting.resolve(); return lock.promise; });
  view.button('Download archive').onPress();
  await waiting.promise;
  view.rotate('reader');
  lock.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(view.browser.files, []);
  assert.equal(view.button('Download archive'), undefined);
});

test('native archive retires before handoff and preserves a chooser that already opened', async () => {
  const view = archiveScreen('ios');
  await view.button('Prepare archive').onPress();
  view.approve();
  const check = Promise.withResolvers();
  view.verifyWith(() => check.promise);
  view.button('Save or share archive').onPress();
  view.changeAppState('inactive');
  view.changeAppState('active');
  assert.equal(view.handoffs[0].signal.aborted, true);
  check.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(view.shares, []);

  view.verifyWith(async () => {});
  const chooser = Promise.withResolvers();
  view.waitForShare(chooser.promise);
  view.button('Save or share archive').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  view.changeAppState('inactive');
  view.blur();
  assert.equal(view.handoffs[1].signal.aborted, false);
  assert.equal(view.shares.length, 1);
  chooser.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(view.handoffs[1].signal.aborted, false);
});
