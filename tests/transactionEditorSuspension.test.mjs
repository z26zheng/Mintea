import assert from 'node:assert/strict';
import * as nativeTabIntent from '../apps/mintea/lib/nativeTabIntent.ts';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as exit from '../apps/mintea/lib/transactionEditorExit.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import * as accounts from '../packages/core/src/domain/manualAccounts.ts';
import * as editor from '../packages/core/src/domain/transactionEditor.ts';

function transactionScreen() {
  const slots = [];
  const effects = new Map();
  const timers = new Set();
  const dispatched = [];
  let hook = 0;
  let commit = [];
  let removeGuard;
  const initial = {
    transaction: { id: 'transaction', account_id: 'checking', description: 'Original', date: '2026-12-21',
      currency: 'USD', amount_cents: -1200, notes: null, category_id: null, merchant_id: null, is_hidden: false },
    context: { tag_ids: [], rule_enabled: false },
  };
  const useState = (initialValue) => {
    const index = hook++;
    if (!(index in slots)) slots[index] = typeof initialValue === 'function' ? initialValue() : initialValue;
    return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  };
  const useEffect = (effect, deps) => {
    const index = hook++;
    const prior = effects.get(index);
    if (prior?.deps.length === deps.length && deps.every((value, i) => Object.is(value, prior.deps[i]))) return;
    commit.push(() => {
      prior?.cleanup?.();
      effects.set(index, { deps, cleanup: effect() });
    });
  };
  const node = (type, props) => ({ type, props });
  const query = () => ({ queryKey: [] });
  const modules = {
    react: { useState, useEffect, useRef: (current) => useState(() => ({ current }))[0], useCallback: (fn) => fn },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'ios' }, Keyboard: { dismiss() {} } },
    'expo-router': { useRouter: () => ({}), useNavigation: () => ({ isFocused: () => true, dispatch: (action) => dispatched.push(action) }),
      useIsFocused: () => true, useRoute: () => ({ key: 'transaction' }), useFocusEffect: (effect) => useEffect(effect, [effect]) },
    'expo-router/react-navigation': { usePreventRemove: (guarded, callback) => useEffect(() => {
      removeGuard = guarded ? callback : undefined;
      return () => { removeGuard = undefined; };
    }, [guarded, callback]) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => ({ isSuccess: true, isFetchedAfterMount: true, data: queryKey[1] === 'editor' ? initial : [] }),
      useQueryClient: () => ({}),
      useMutation: () => ({}),
    },
    '@mintea/core': { ...accounts, ...editor, isValidIsoDate, formatFullDate: (date) => date,
      accountsQuery: query, categoriesQuery: query, categoryTreeQuery: query, profileQuery: query,
      tagsQuery: query, transactionQuery: query, transferCandidatesQuery: query },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/receiptScan': { receiptTextReader: { available: false } },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/useReportingDate': { useReportingDate: () => '2026-12-21' },
    '../../lib/transactionEditorExit': exit,
    '../../lib/nativeTabIntent': nativeTabIntent,
    '../../lib/formKeyboard': formKeyboard,
    '../../components/transactionPresentation': { transactionCategoryLabel: () => 'Uncategorized' },
  };
  const components = new Proxy({}, { get: (_, name) => name });
  const file = new URL('../apps/mintea/app/transaction/[id].tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { TransactionDetail };', {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)(
    (id) => modules[id] ?? components, exports,
    (callback) => { timers.add(callback); return callback; }, (callback) => timers.delete(callback),
  );
  return {
    dispatched,
    back(action) { assert.ok(removeGuard); removeGuard({ data: { action } }); },
    suspend() {
      for (const { cleanup } of effects.values()) cleanup?.();
      effects.clear();
    },
    expireTimers() {
      for (const timer of [...timers]) { timers.delete(timer); timer(); }
    },
    render() {
      hook = 0;
      commit = [];
      const tree = exports.TransactionDetail({ id: initial.transaction.id });
      for (const effect of commit) effect();
      const nodes = [];
      function walk(value) {
        if (Array.isArray(value)) { value.forEach(walk); return; }
        if (!value?.props) return;
        nodes.push(value);
        walk(value.props.children);
      }
      walk(tree);
      return (type, label) => nodes.find((value) => value.type === type &&
        (label === undefined || value.props.label === label))?.props;
    },
  };
}

test('an interrupted iOS dismissal keeps transaction edits and requires a fresh discard confirmation', () => {
  const screen = transactionScreen();
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Retained edit');
  screen.render();
  const back = { type: 'POP', target: 'root-stack' };
  screen.back(back);
  screen.render()('Button', 'Discard changes').onPress();
  const interrupted = screen.render()('LedgerActionDialog');
  assert.equal(interrupted.visible, false);

  screen.suspend();
  screen.render();
  screen.expireTimers();
  let get = screen.render();
  assert.equal(get('LedgerActionDialog').visible, true);
  assert.equal(get('Field', 'Description').value, 'Retained edit');
  assert.deepEqual(screen.dispatched, []);

  get('Button', 'Discard changes').onPress();
  get = screen.render();
  assert.equal(get('LedgerActionDialog').visible, false);
  interrupted.onDismiss();
  assert.deepEqual(screen.dispatched, []);
  get('LedgerActionDialog').onDismiss();
  assert.deepEqual(screen.dispatched, [back]);
});
