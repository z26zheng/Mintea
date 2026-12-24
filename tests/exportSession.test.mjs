import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import ts from 'typescript';

import * as authSession from '../apps/mintea/lib/authSession.ts';
import { safeFileName, toCsv } from '../packages/core/src/domain/csv.ts';

const source = readFileSync(new URL('../apps/mintea/app/export/index.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});

function session(user, signIn, refresh = 'initial') {
  const claims = Buffer.from(JSON.stringify({ sub: user, session_id: signIn })).toString('base64url');
  return { user: { id: user }, access_token: `fixture.${claims}.${refresh}` };
}

function exportScreen(handoff) {
  const original = session('reader', 'first-login');
  const key = 'fixture-session';
  const slots = [];
  const reads = [];
  const downloads = [];
  const queries = new QueryClient();
  const fields = () => [{ header: 'Name', value: (row) => row.name }];
  let stored = original;
  let position = 0;
  let focused = true;
  let focusEffect;
  let settling;

  function useState(initial) {
    const slot = position++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], (value) => { slots[slot] = value; }];
  }

  const read = (dataSet, options) => {
    const request = Promise.withResolvers();
    reads.push({ ...request, dataSet, options });
    return request.promise;
  };

  const modules = {
    react: { useState, useRef: (current) => useState(() => ({ current }))[0], useCallback: (callback) => callback },
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    'react-native': { Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'expo-router': { useFocusEffect: (effect) => { focusEffect = effect; }, useNavigation: () => ({ isFocused: () => focused }) },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '@tanstack/react-query': {
      useQuery: () => ({ data: { timezone: 'UTC' } }),
      useMutation(options) {
        const [observer] = useState(() => new MutationObserver(queries, options));
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), mutate: (request) => {
          settling = observer.mutate(request).catch(() => {});
        } };
      },
    },
    '@mintea/core': {
      safeFileName, toCsv, EXPORT_ROW_LIMIT: 50_000, profileQuery: () => ({}),
      accountExportColumns: fields, transactionExportColumns: fields,
      fetchAccountsForExport: () => read('accounts'), fetchTransactionsForExport: (_client, options) => read('transactions', options),
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: original, sessionVersion: 1 }) },
    '../../lib/authSession': authSession,
    '../../lib/sessionState': { interruptedExit: () => false },
    '../../lib/sessionStorage': { authSessionKey: key },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: true }) },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/saveFile': { canSaveFiles: true, saveTextFile: async (name, csv, isCurrent) => {
      await handoff?.();
      if (!isCurrent()) return false;
      downloads.push([name, csv]);
      return true;
    } },
    '../../components/ui': Object.fromEntries(['Badge', 'Button', 'Card', 'Divider', 'ErrorNotice', 'IconBadge', 'ModalHeader', 'Screen']
      .map((name) => [name, name])),
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
  };
  const exports = {};
  new Function('require', 'exports', 'window', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports, { localStorage: {
    getItem(name) { assert.equal(name, key); return stored ? JSON.stringify(stored) : null; },
  } });

  function render() {
    position = 0;
    const tree = exports.default().props.children.type();
    const nodes = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (!element?.props) return;
      nodes.push(element);
      visit(element.props.children);
    }
    visit(tree);
    return nodes;
  }

  render();
  let blur = focusEffect();
  return {
    downloads, reads,
    setStored(next) { stored = next; },
    reopen() { focused = false; blur(); focused = true; blur = focusEffect(); },
    chooseAccounts() { render().find(({ props }) => props.label === 'Accounts').props.onPress(); },
    download() {
      render().find(({ props }) => props.label === 'Download CSV').props.onPress();
      return settling;
    },
  };
}

for (const dataSet of ['accounts', 'transactions']) {
  test(`waiting for the browser lock rechecks the ${dataSet} login and visit`, async () => {
    for (const action of ['switch', 'leave', 'sign-out']) {
      const entered = Promise.withResolvers();
      const released = Promise.withResolvers();
      const screen = exportScreen(() => { entered.resolve(); return released.promise; });
      if (dataSet === 'accounts') screen.chooseAccounts();
      const pending = screen.download();
      await new Promise((resolve) => setImmediate(resolve));
      screen.reads[0].resolve([{ name: 'Fictional entry' }]);
      await Promise.race([entered.promise, pending.then(() => assert.fail('Missing locked handoff'))]);
      if (action === 'leave') screen.reopen();
      else screen.setStored(action === 'switch' ? session('another-reader', 'another-login') : null);
      released.resolve();
      await pending;
      assert.deepEqual(screen.downloads, []);
    }
  });

  test(`exporting ${dataSet} completes after a token refresh in the same sign-in`, async () => {
    const screen = exportScreen();
    if (dataSet === 'accounts') screen.chooseAccounts();
    const pending = screen.download();
    await new Promise((resolve) => setImmediate(resolve));
    const [read] = screen.reads;
    assert.equal(read.dataSet, dataSet);
    screen.setStored(session('reader', 'first-login', 'refreshed'));
    read.resolve([{ name: 'Fictional entry' }]);
    await pending;
    assert.equal(screen.downloads.length, 1);
    assert.match(screen.downloads[0][0], new RegExp(`^mintea-${dataSet}-.*\\.csv$`));
    assert.match(screen.downloads[0][1], /Fictional entry/);
  });

  test(`a pending export of ${dataSet} stays private after sign-out or a replacement sign-in`, async () => {
    for (const replacement of [null, session('another-reader', 'another-login'), session('reader', 'new-login')]) {
      const screen = exportScreen();
      if (dataSet === 'accounts') screen.chooseAccounts();
      const pending = screen.download();
      await new Promise((resolve) => setImmediate(resolve));
      // The response in this tab arrives before its storage event.
      screen.setStored(replacement);
      screen.reads[0].resolve([{ name: 'Fictional entry' }]);
      await pending;
      assert.deepEqual(screen.downloads, []);
    }
  });
}

test('leaving and reopening the export screen retires its pending progress and download', async () => {
  const screen = exportScreen();
  const pending = screen.download();
  await new Promise((resolve) => setImmediate(resolve));
  const [read] = screen.reads;
  screen.reopen();
  assert.throws(() => read.options.onProgress({ loaded: 500 }), /Export canceled/);
  read.resolve([{ name: 'Fictional entry' }]);
  await pending;
  assert.deepEqual(screen.downloads, []);
});

test('sign-out during CSV formatting prevents file handoff', async () => {
  const screen = exportScreen();
  const pending = screen.download();
  await new Promise((resolve) => setImmediate(resolve));
  screen.reads[0].resolve([{ get name() { screen.setStored(null); return 'Fictional entry'; } }]);
  await pending;
  assert.deepEqual(screen.downloads, []);
});
