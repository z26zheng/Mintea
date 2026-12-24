import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(specifier === './requestDeadline' ? specifier + '.ts' : specifier, context);
} });
const fileHandoff = await import('../apps/mintea/lib/fileHandoff.ts');
hooks.deregister();

const source = new URL('../apps/mintea/components/export/ArchiveExport.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const jsx = (type, props) => ({ type, props });

function archiveScreen() {
  const slots = [];
  let index;
  let sessionScope = {};
  let revision = 1;
  let cleanup;
  let verify = async () => {};
  const shares = [];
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
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-router': { useFocusEffect: (callback) => { cleanup = callback(); } },
    '@expo/vector-icons/Ionicons': {},
    '@mintea/core': { safeFileName: () => 'mintea-archive.json', toIsoDateInTimeZone: () => '2026-12-23' },
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, sessionScope, isCurrentSession: () => true }) },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({
      revision, monitor: { getSnapshot: () => ({ revision, status: 'ready' }) },
    }) },
    '../../lib/archive': { ARCHIVE_EXCLUSIONS: [], ARCHIVE_LIMIT: 5000 },
    '../../lib/archiveQueries': { prepareArchive: async () => preview, verifyArchiveBeforeSave: (...args) => verify(args[6]) },
    '../../lib/fileHandoff': fileHandoff,
    '../../lib/saveFile': { saveTextFile: async (_, _contents, _mime, isCurrent, verify, options) => {
      await fileHandoff.prepareFileHandoff(verify, options);
      if (!isCurrent()) return false;
      options.onHandoff();
      shares.push('archive');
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
    return nodes.find((node) => node.type === type && (!label || node.props.label === label))?.props;
  }
  const button = (label) => find('Button', label);
  return { button, shares, error: () => find('ErrorNotice')?.message,
    approve: () => find('Pressable').onPress(),
    verifyWith: (next) => { verify = next; },
    rotate: (scope) => { if (scope === 'reader') sessionScope = {}; else revision++; },
    blur: () => cleanup(),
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
