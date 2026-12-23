import assert from 'node:assert/strict';
import * as categoryImpact from '../apps/mintea/lib/categoryImpact.ts';
import * as nativeTabIntent from '../apps/mintea/lib/nativeTabIntent.ts';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as exit from '../apps/mintea/lib/transactionEditorExit.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import * as accounts from '../packages/core/src/domain/manualAccounts.ts';
import * as editor from '../packages/core/src/domain/transactionEditor.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';

function transactionScreen({ record = {}, focus, accountOwner = 'reader', unavailable = false, receiptScan = false,
  canUndoRemoval = false, loseRemovalResponse = false, loseUndoResponse = false, visibility = 'private', preview = {}, previewStatus = {},
  moveTarget = false, moveError, moveRead = {}, categoryGroups = [], treeStatus = {}, platform = 'ios',
  insets = { top: 0, right: 0, bottom: 0, left: 0 } } = {}) {
  const slots = [];
  const effects = new Map();
  const timers = new Set();
  const layoutSlots = new Set();
  const dispatched = [];
  const opened = [];
  const removals = [];
  const undos = [];
  const moves = [];
  const saves = [];
  const dismissed = [];
  const mutations = [];
  let pendingAction;
  const params = { focus };
  let hook = 0;
  let commit = [];
  let removeGuard;
  let motionAllowed = false;
  let focused = true;
  let saveRequest;
  let mutationIndex;
  const initial = {
    transaction: { id: 'transaction', account_id: 'checking', description: 'Original', date: '2026-12-21',
      currency: 'USD', amount_cents: -1200, notes: null, category_id: null, merchant_id: null, is_hidden: false,
      parent_id: null, is_pending: false, updated_at: 'reviewed-revision', ...record },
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
  const useLayoutEffect = (effect, deps) => {
    layoutSlots.add(hook);
    useEffect(effect, deps);
  };
  const node = (type, props) => ({ type, props });
  const query = () => ({ queryKey: [] });
  const accountRows = [{ id: 'checking', name: 'Checking', owner_user_id: accountOwner, visibility,
    type: 'depository', is_manual: moveTarget, updated_at: 'source-revision' }];
  if (moveTarget) accountRows.push({ id: 'wallet', name: 'Wallet', owner_user_id: accountOwner, visibility: 'private',
    type: 'depository', is_manual: true, updated_at: 'destination-revision' });
  const targets = moveTarget ? [{ source_id: 'checking', source_revision: 'source-revision',
    destination_id: 'wallet', destination_revision: 'destination-revision' }] : [];
  let latest = initial;
  const editorResult = () => ({
    isSuccess: !unavailable, isError: unavailable, isFetchedAfterMount: true,
    data: unavailable ? undefined : latest, refetch: async () => editorResult(),
  });
  const navigation = {
    isFocused: () => focused,
    dispatch: (action) => dispatched.push(action),
    setParams: (change) => Object.assign(params, change),
  };
  const modules = {
    react: { useState, useEffect, useLayoutEffect, useRef: (current) => useState(() => ({ current }))[0], useCallback: (fn) => fn },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Keyboard: { dismiss() {} }, Text: 'Text', View: 'View', ScrollView: 'ScrollView',
      BackHandler: { addEventListener: () => ({ remove() {} }) } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => insets },
    'expo-router': { useRouter: () => ({}), useNavigation: () => navigation, usePathname: () => '/transaction/transaction',
      useIsFocused: () => focused, useRoute: () => ({ key: 'transaction' }), useFocusEffect: (effect) => useEffect(effect, [effect]) },
    'expo-crypto': { randomUUID: () => 'fixed-removal-id' },
    'expo-router/react-navigation': { usePreventRemove: (guarded, callback) => useEffect(() => {
      removeGuard = guarded ? callback : undefined;
      return () => { removeGuard = undefined; };
    }, [guarded, callback]) },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => true },
      useQuery: ({ queryKey }) => queryKey[1] === 'editor' ? editorResult()
        : ({ isSuccess: true, ...(queryKey[0] === 'category-tree' ? treeStatus : {}),
          ...(queryKey[0] === 'transaction-removal-preview' ? previewStatus : {}),
          ...(['accounts', 'transaction-move-preview'].includes(queryKey[0]) ? {
            ...moveRead[queryKey[0]],
            refetch: async () => { moveRead.refresh?.(queryKey[0], accountRows, targets); },
          } : {}),
          data: queryKey[0] === 'accounts' ? accountRows
          : queryKey[0] === 'categories' ? categoryGroups.flatMap(({ categories }) => categories)
          : queryKey[0] === 'category-tree' ? categoryGroups
          : queryKey[0] === 'transaction-move-preview' ? targets
          : queryKey[0] === 'transaction-removal-preview' ? {
            rows: [{ id: initial.transaction.id, updated_at: initial.transaction.updated_at }],
            undoAccountRevision: canUndoRemoval ? 'account-revision' : null, ...preview,
          } : [] }),
      useQueryClient: () => ({
        getQueryData: () => latest, cancelQueries: async () => {}, setQueryData() {}, invalidateQueries: async () => {},
      }),
      useMutation: (options) => {
        const index = mutationIndex++;
        if (index === 0) return {
          reset() {},
          mutate(request) {
            saves.push(request);
            saveRequest = async () => {
              latest = { ...latest, transaction: { ...latest.transaction, ...request.patch, updated_at: `edited-${saves.length}` } };
              await options.onSuccess(latest, request);
              options.onSettled();
            };
          },
        };
        return {
          ...mutations[index],
          reset() { mutations[index] = {}; },
          mutate(variables) {
            mutations[index] = { isPending: true, variables };
            pendingAction = (async () => {
              try {
                const result = await options.mutationFn(variables);
                await options.onSuccess?.(result, variables);
                mutations[index] = { isSuccess: true, data: result, variables };
              } catch (error) {
                await options.onError?.(error, variables);
                mutations[index] = { isError: true, error, variables };
              } finally {
                options.onSettled?.();
              }
            })();
          },
        };
      },
    },
    '@mintea/core': { ...accounts, ...editor, BUDGET_CURRENCY: 'USD', isValidIsoDate, formatFullDate: (date) => date, formatMoney, canCalculateReceiptItems: () => receiptScan,
      accountsQuery: () => ({ queryKey: ['accounts'] }), categoriesQuery: () => ({ queryKey: ['categories'] }),
      categoryTreeQuery: () => ({ queryKey: ['category-tree'] }), profileQuery: query,
      tagsQuery: query, transactionQuery: query, transferCandidatesQuery: query,
      applyReviewedTransactionAction: async (_client, id) => { removals.push({ id }); unavailable = true; },
      removeManualTransactionWithUndo: async (_client, request) => {
        removals.push(request);
        unavailable = true;
        if (loseRemovalResponse && removals.length === 1) throw new Error('Connection lost');
        return { status: 'removed', expires_at: new Date(Date.now() + 600_000).toISOString() };
      },
      undoManualTransactionRemoval: async (_client, id, requestId) => {
        undos.push({ id, requestId });
        unavailable = false;
        if (loseUndoResponse) throw new Error('Connection lost');
      },
      moveManualTransaction: async (_client, request) => {
        moves.push(request);
        if (moves.length === 1 && moveError) throw moveError;
        latest = { ...latest, transaction: { ...latest.transaction, account_id: request.target.destination_id,
          updated_at: 'moved-revision' } };
        return request.id;
      },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/categoryImpact': categoryImpact,
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: () => new Map() },
    '../../lib/receiptFile': { canUseReceiptFiles: true },
    '../../lib/receiptScan': { receiptTextReader: { available: receiptScan } },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useDismiss': { useDismiss: () => () => { dismissed.push(true); } },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => motionAllowed },
    '../../lib/routeModal': { useRouteModal: () => (...args) => opened.push(args) },
    '../../lib/useReportingDate': { useReportingDate: () => '2026-12-21' },
    '../../lib/transactionEditorExit': exit,
    '../../lib/webSignInRecovery': webRecovery,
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
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', outputText)(
    (id) => modules[id] ?? components, exports,
    (callback) => { timers.add(callback); return callback; }, (callback) => timers.delete(callback),
    () => 1, () => {},
  );
  return {
    dispatched,
    opened,
    removals,
    undos,
    moves,
    saves,
    dismissed,
    finishAction: () => pendingAction,
    setFocused(value) { focused = value; },
    setMotionAllowed(value) { motionAllowed = value; },
    finishSave() { assert.ok(saveRequest); return saveRequest(); },
    restoreAccess() { unavailable = false; },
    receiveRevision(changes) { latest = { ...latest, transaction: { ...latest.transaction, ...changes } }; },
    back(action) { assert.ok(removeGuard); removeGuard({ data: { action } }); },
    suspend() {
      for (const { cleanup } of effects.values()) cleanup?.();
      effects.clear();
    },
    suspendLayout() {
      for (const slot of layoutSlots) {
        effects.get(slot)?.cleanup?.();
        effects.delete(slot);
      }
    },
    expireTimers() {
      for (const timer of [...timers]) { timers.delete(timer); timer(); }
    },
    render() {
      hook = 0;
      mutationIndex = 0;
      commit = [];
      const tree = exports.TransactionDetail({ id: initial.transaction.id, focus: params.focus });
      for (const effect of commit) effect();
      const nodes = [];
      function walk(value) {
        if (Array.isArray(value)) { value.forEach(walk); return; }
        if (!value?.props) return;
        nodes.push(value);
        walk(value.props.children);
      }
      walk(tree);
      return (type, label) => nodes.find((value) => (value.type === type || value.type?.name === type) &&
        (typeof label === 'function' ? label(value.props) : label === undefined || value.props.label === label))?.props;
    },
  };
}

test('Android reserves the navigation inset outside the editor viewport and keeps focus and end scrolling available', () => {
  const insets = { left: 20, right: 10, top: 24, bottom: 42 };
  const screen = transactionScreen({ platform: 'android', insets });
  screen.render();
  let get = screen.render();
  const scroll = get('ScrollView');
  const editor = get('Screen').children[0];
  assert.equal(editor.props.className, 'flex-1');
  assert.deepEqual(editor.props.style, { paddingLeft: 20, paddingRight: 10, paddingBottom: 42 });
  assert.equal(editor.props.children.props.children[1].props, scroll);
  assert.equal(scroll.contentContainerStyle, undefined);
  assert.match(scroll.contentContainerClassName, /\bpb-16\b/);
  assert.notEqual(scroll.scrollsChildToFocus, false);
  assert.equal(scroll.keyboardShouldPersistTaps, 'handled');
  assert.equal(scroll.keyboardDismissMode, 'on-drag');
  assert.equal(scroll.automaticallyAdjustKeyboardInsets, false);

  insets.bottom = 0;
  get = screen.render();
  assert.equal(get('Screen').children[0].props.style.paddingBottom, 0);
});

test('iOS keeps automatic keyboard insets and web keeps its existing scroll spacing', () => {
  for (const [platform, bottom, outerPadding, contentPadding, keyboardDismissMode] of [
    ['ios', 34, { paddingLeft: 20, paddingRight: 10 }, { paddingBottom: 64 }, 'interactive'],
    ['ios', 56, { paddingLeft: 20, paddingRight: 10 }, { paddingBottom: 80 }, 'interactive'],
    ['web', 56, undefined, undefined, 'none'],
  ]) {
    const screen = transactionScreen({ platform, insets: { left: 20, right: 10, top: 24, bottom } });
    screen.render();
    const get = screen.render();
    assert.deepEqual(get('Screen').children[0].props.style, outerPadding);
    const scroll = get('ScrollView');
    assert.deepEqual(scroll.contentContainerStyle, contentPadding);
    assert.match(scroll.contentContainerClassName, /\bpb-16\b/);
    assert.equal(scroll.keyboardShouldPersistTaps, 'handled');
    assert.equal(scroll.keyboardDismissMode, keyboardDismissMode);
    assert.equal(scroll.automaticallyAdjustKeyboardInsets, platform === 'ios');
  }
});

test('an invalid edit from Actions reveals the Details errors at the top', () => {
  const screen = transactionScreen();
  screen.render();
  let get = screen.render();
  const scrolls = [];
  get('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
  get('Field', 'Description').onChangeText('');
  get('SegmentedControl').onChange('actions');
  get = screen.render();
  assert.equal(get('Field', 'Description'), undefined);

  get('TransactionFormHeader').onSave();
  assert.deepEqual(scrolls, []);
  get = screen.render();
  assert.equal(get('Field', 'Description').error, 'Enter a description.');
  const firstVisible = get('ScrollView').children.find(Boolean);
  assert.equal(firstVisible.props.accessibilityRole, 'alert');
  assert.deepEqual(scrolls, [{ y: 0, animated: false }]);
});

test('a delayed edit save uses the motion preference at completion', async () => {
  const screen = transactionScreen();
  screen.setMotionAllowed(true);
  screen.render();
  let get = screen.render();
  const scrolls = [];
  get('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
  get('Field', 'Description').onChangeText('Edited description');
  get = screen.render();
  get('TransactionFormHeader').onSave();
  const save = screen.finishSave();
  screen.setMotionAllowed(false);
  screen.render();
  await save;
  assert.deepEqual(scrolls, [{ y: 0, animated: false }]);
});

test('a refund previews its expense credit, can be canceled, and uses the regular Save and Undo', async () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  const salary = { id: 'salary', name: 'Salary', system_key: null };
  const expense = { type: 'expense', categories: [dining] };
  const screen = transactionScreen({ record: { amount_cents: 578, category_overridden: false }, categoryGroups: [
    expense, { type: 'income', categories: [salary] },
  ] });
  screen.render();
  function chooseRefund() {
    screen.render()('Button', 'Categorize as refund').onPress();
    return screen.render()('CategoryPicker', ({ visible, expenseOnly }) => visible && expenseOnly);
  }
  let picker = chooseRefund();
  assert.equal(picker.title, 'Choose a refund category');
  assert.match(picker.description, /\$5\.78 credit/);
  picker.onSelect(salary);
  assert.equal(screen.render()('TransactionFormHeader').disabled, true);
  picker.onClose();
  assert.equal(screen.render()('CategoryPicker', ({ visible }) => visible), undefined);

  picker = chooseRefund();
  picker.onSelect(dining);
  picker.onClose();
  let details = screen.render();
  assert.ok(details('Text', ({ children }) => /\$5\.78 as a credit to Dining spending/.test(children)));
  assert.equal(screen.saves.length, 0);
  expense.type = 'income';
  details = screen.render();
  assert.equal(details('TransactionFormHeader').disabled, true);
  details('TransactionFormHeader').onSave();
  assert.equal(screen.saves.length, 0);
  details('Button', 'Cancel refund').onPress();
  assert.equal(screen.render()('TransactionFormHeader').disabled, true);

  expense.type = 'expense';
  picker = chooseRefund();
  picker.onSelect(dining);
  picker.onClose();
  screen.render()('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[0].patch, { category_id: 'dining' });
  await screen.finishSave();
  details = screen.render();
  assert.equal(details('Button', 'Categorize as refund'), undefined);
  details('Button', 'Undo last save').onPress();
  assert.deepEqual(screen.saves[1].patch, { category_id: null, category_overridden: false });
});

test('receipt-enabled editors refresh when choosing a refund and reject unverified choices without closing', () => {
  const dining = { id: 'dining', name: 'Dining' };
  const categoryGroups = [{ type: 'expense', categories: [dining] }];
  const requests = [];
  const treeStatus = { refetch: (options) => requests.push(options) };
  const screen = transactionScreen({ record: { amount_cents: 578 }, receiptScan: true, categoryGroups, treeStatus });
  screen.render();
  screen.render()('Button', 'Categorize as refund').onPress();
  assert.deepEqual(requests, [{ cancelRefetch: false }]);
  const currentPicker = () => screen.render()('CategoryPicker', ({ visible, expenseOnly }) => visible && expenseOnly);
  for (const state of ['isFetching', 'isPaused', 'isPlaceholderData']) {
    treeStatus[state] = true;
    const picker = currentPicker();
    assert.equal(picker.categoryTree[state], true);
    assert.equal(picker.onSelect(dining), false);
    treeStatus[state] = false;
  }
  const picker = currentPicker();
  assert.notEqual(picker.onSelect(dining), false);
  picker.onClose();
  treeStatus.isPlaceholderData = true;
  screen.render()('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves, []);
  treeStatus.isPlaceholderData = false;
  screen.render()('TransactionFormHeader').onSave();
  assert.equal(screen.saves[0].patch.category_id, 'dining');
});

test('the refund shortcut respects posted, private, unsplit activity and keeps the full category chooser', () => {
  for (const options of [
    { record: { amount_cents: -578 } }, { record: { is_pending: true } }, { record: { has_splits: true } },
    { record: { parent_id: 'purchase' } }, { record: { transfer_pair_id: 'paired' } },
    { record: { plaid_category: { primary: 'TRANSFER_IN' } } }, { record: { is_hidden: true } },
    { record: { category_id: 'salary' } }, { visibility: 'family' }, { accountOwner: 'partner' }, { unavailable: true },
  ]) {
    const screen = transactionScreen({ ...options, record: { amount_cents: 578, ...options.record } });
    screen.render();
    assert.equal(screen.render()('Button', 'Categorize as refund'), undefined);
  }
  const screen = transactionScreen({ record: { amount_cents: 578, category_id: 'none' }, categoryGroups: [
    { type: 'expense', categories: [{ id: 'none', system_key: 'uncategorized' }] },
  ] });
  screen.render();
  const form = screen.render();
  assert.ok(form('Button', 'Categorize as refund'));
  form('EditorChoice', 'Category').onPress();
  const picker = screen.render()('CategoryPicker', ({ visible }) => visible);
  assert.ok(picker);
  assert.equal(picker.expenseOnly, undefined);
});

test('the ordinary editor explains an expense credit without changing the existing amount', () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null, exclude_from_budget: true };
  const screen = transactionScreen({ record: { amount_cents: 578 }, categoryGroups: [{ type: 'expense', categories: [dining] }] });
  screen.render();
  screen.render()('EditorChoice', 'Category').onPress();
  const picker = screen.render()('CategoryPicker', ({ visible }) => visible);
  assert.match(categoryImpact.categoryImpact(dining, 'expense', picker.impact), /reduces spending in Reports.*excluded from Budget/);
  picker.onSelect(dining);
  picker.onClose();
  const form = screen.render();
  assert.ok(form('Text', ({ children }) => typeof children === 'string' && /reduces spending in Reports.*excluded from Budget/.test(children)));
  form('TransactionFormHeader').onSave();
  assert.equal(screen.saves[0].patch.category_id, dining.id);
  assert.equal(screen.saves[0].patch.amount_cents, undefined);
});

test('scanned items reveal the measured split panel on iOS and Android with the latest motion preference', () => {
  for (const platform of ['ios', 'android']) {
    const screen = transactionScreen({ platform, focus: 'receipt', receiptScan: true,
      insets: { left: 0, right: 0, top: 24, bottom: 48 } });
    screen.setMotionAllowed(true);
    screen.render();
    screen.render();
    let get = screen.render();
    const scrolls = [];
    const content = {};
    get('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
    get('ScrollView').innerViewRef.current = content;
    get('TransactionReceipt').scanTarget.onApply([]);
    get = screen.render();
    const split = get('View', (props) => props.children?.type === 'TransactionSplitEditor');
    let measured;
    split.ref.current = { measureLayout: (relativeTo, callback) => {
      assert.equal(relativeTo, content);
      measured = callback;
    } };
    split.onLayout();
    assert.deepEqual(scrolls, []);
    screen.setMotionAllowed(false);
    screen.render();
    measured(0, 412);
    assert.deepEqual(scrolls, [{ y: 412, animated: false }]);
  }
});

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

test('iOS transaction detail ignores dismissal from a suspended window before the recovery timer', () => {
  const screen = transactionScreen();
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Retained edit');
  screen.render();
  screen.back({ type: 'POP', target: 'root-stack' });
  screen.render()('Button', 'Discard changes').onPress();
  const closing = screen.render()('LedgerActionDialog');
  assert.equal(closing.visible, false);

  screen.suspendLayout();
  closing.onDismiss();
  assert.deepEqual(screen.dispatched, []);
  const restored = screen.render();
  assert.equal(restored('LedgerActionDialog')?.visible, true);
  assert.equal(restored('Field', 'Description').value, 'Retained edit');
});

test('the bank import panel lists saved overrides from the baseline even while a draft and a newer revision exist', () => {
  const screen = transactionScreen({ record: {
    plaid_transaction_id: 'bank-entry', amount_overridden: true, date_overridden: true,
    merchant_overridden: true, category_overridden: true, review_overridden: true,
  } });
  screen.render();
  const form = screen.render();
  assert.equal(form('Text', ({ children }) => children === 'Bank import').accessibilityRole, 'header');
  const overrideText = ({ children }) => children?.[0] === 'Saved values kept during bank sync · ';
  assert.equal(form('Text', overrideText)?.children.join(''), 'Saved values kept during bank sync · Amount, Date, Merchant, Category');
  form('Field', 'Amount (USD)').onChangeText('25.00');
  screen.receiveRevision({ amount_overridden: false, date_overridden: false, updated_at: 'new-revision' });
  screen.render();
  const afterRefresh = screen.render();
  assert.equal(afterRefresh('Field', 'Amount (USD)').value, '25.00');
  assert.equal(afterRefresh('Text', overrideText)?.children.join(''), 'Saved values kept during bank sync · Amount, Date, Merchant, Category');
});

test('bank wording can be copied into the draft without implying an override', () => {
  const screen = transactionScreen({ record: {
    plaid_transaction_id: 'bank-entry', description: 'Coffee shop', original_description: 'CARD PURCHASE COFFEE SHOP', review_overridden: true,
  } });
  screen.render();
  let form = screen.render();
  assert.equal(form('Text', ({ children }) => children?.[0] === 'Saved values kept during bank sync · '), undefined);
  assert.ok(form('Text', ({ children }) => children?.join?.('') === 'Bank description · CARD PURCHASE COFFEE SHOP'));
  form('Button', 'Use bank description').onPress();
  form = screen.render();
  assert.equal(form('Field', 'Description').value, 'CARD PURCHASE COFFEE SHOP');
  assert.equal(form('Button', 'Use bank description'), undefined);
  assert.equal(form('Button', 'Help with a wrong charge').disabled, false);
  assert.deepEqual(screen.saves, []);
});

test('manual transactions, split children, and bank split adjustments do not show bank import help', () => {
  for (const record of [{}, { plaid_transaction_id: 'bank-entry', parent_id: 'original' },
    { plaid_transaction_id: 'bank-entry', plaid_split_adjustment: true }]) {
    const screen = transactionScreen({ record: { original_description: 'BANK WORDING', amount_overridden: true, ...record } });
    screen.render();
    const form = screen.render();
    assert.equal(form('Text', ({ children }) => children === 'Bank import'), undefined);
    assert.equal(form('Button', 'Help with a wrong charge'), undefined);
  }
});

test('the wrong charge guide opens with a generic topic and the edited transaction still needs discard confirmation on return', () => {
  const screen = transactionScreen({ record: { plaid_transaction_id: 'bank-entry', original_description: 'BANK WORDING' } });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Draft description');
  const button = screen.render()('Button', 'Help with a wrong charge');
  const opener = {};
  button.ref.current = opener;
  assert.equal(button.disabled, false);
  button.onPress({ currentTarget: opener });
  const [[route, pressed, returnFocus]] = screen.opened;
  assert.deepEqual(route, { pathname: '/help', params: { topic: 'wrong-charge' } });
  assert.equal(pressed, opener);
  assert.equal(returnFocus(), opener);

  screen.setFocused(false);
  assert.equal(screen.render()('Button', 'Help with a wrong charge').disabled, true);
  button.onPress({ currentTarget: opener });
  assert.equal(screen.opened.length, 1);
  screen.setFocused(true);
  assert.equal(screen.render()('Field', 'Description').value, 'Draft description');
  screen.back({ type: 'POP', target: 'root-stack' });
  const returned = screen.render();
  assert.equal(returned('LedgerActionDialog').title, 'Discard changes?');
  assert.equal(returned('Field', 'Description').value, 'Draft description');
  assert.deepEqual(screen.dispatched, []);
  assert.deepEqual(screen.saves, []);
});

test('an allocation owner can explicitly open the original receipt gallery without losing an edited allocation', () => {
  const allocation = transactionScreen({ record: { id: 'allocation', parent_id: 'purchase' } });
  allocation.render();
  let get = allocation.render();
  assert.equal(get('Button', 'Receipts'), undefined);
  assert.equal(get('TransactionReceipt'), undefined);
  get('Field', 'Description').onChangeText('Edited allocation');
  get = allocation.render();
  const opener = {};
  const button = get('Button', 'View receipts on original transaction');
  assert.equal(button.disabled, false);
  button.ref.current = opener;
  button.onPress({ currentTarget: opener });
  const [[route, pressed, returnFocus]] = allocation.opened;
  assert.deepEqual(route, { pathname: '/transaction/[id]', params: { id: 'purchase', focus: 'receipt' } });
  assert.equal(pressed, opener);
  assert.equal(returnFocus(), opener);
  assert.equal(allocation.render()('Field', 'Description').value, 'Edited allocation');

  const original = transactionScreen({ record: { id: route.params.id }, focus: route.params.focus });
  original.render();
  original.render();
  const receipt = original.render()('TransactionReceipt');
  assert.equal(receipt.transactionId, 'purchase');
  assert.equal(receipt.initiallyAdding, false);
  assert.equal(receipt.canAttach, true);
});

test('receipt requests never open an allocation gallery or expose receipts to a family reader', () => {
  const allocation = { id: 'allocation', parent_id: 'purchase' };
  const owner = transactionScreen({ record: allocation, focus: 'add-receipt' });
  owner.render();
  owner.render();
  const get = owner.render();
  assert.ok(get('Button', 'View receipts on original transaction'));
  assert.equal(get('TransactionReceipt'), undefined);
  assert.deepEqual(owner.opened, []);

  for (const record of [allocation, { id: 'purchase' }]) {
    const reader = transactionScreen({ record, focus: 'receipt', accountOwner: 'partner' });
    reader.render();
    reader.render();
    const view = reader.render();
    assert.equal(view('Button', 'View receipts on original transaction'), undefined);
    assert.equal(view('Button', 'Receipts'), undefined);
    assert.equal(view('TransactionReceipt'), undefined);
    assert.deepEqual(reader.opened, []);
  }
});

test('an unavailable original shows receipt recovery and opens the same original after a successful retry', async () => {
  const allocation = transactionScreen({ record: { id: 'allocation', parent_id: 'purchase' } });
  allocation.render();
  allocation.render()('Button', 'View receipts on original transaction').onPress({ currentTarget: {} });
  const [[{ params }]] = allocation.opened;
  const missing = transactionScreen({ record: { id: params.id }, focus: params.focus, unavailable: true });
  const view = missing.render();
  assert.equal(view('TransactionReceipt'), undefined);
  const error = view('ErrorNotice');
  assert.equal(error.message, 'Could not open the transaction to check its receipts.');
  missing.restoreAccess();
  error.onRetry();
  await Promise.resolve();
  missing.render();
  assert.equal(missing.render()('TransactionReceipt').transactionId, 'purchase');
});

test('ordinary transactions retain the receipt button and Record and add receipt handoff', () => {
  const normal = transactionScreen();
  normal.render();
  const view = normal.render();
  assert.equal(view('Button', 'View receipts on original transaction'), undefined);
  view('Button', 'Receipts').onPress();
  assert.equal(normal.render()('TransactionReceipt').transactionId, 'transaction');

  const recorded = transactionScreen({ focus: 'add-receipt' });
  recorded.render();
  recorded.render();
  const added = recorded.render()('TransactionReceipt');
  assert.equal(added.initiallyAdding, true);
  assert.equal(added.canAttach, true);

  const pending = transactionScreen({ focus: 'add-receipt', record: { is_pending: true } });
  pending.render();
  pending.render();
  assert.equal(pending.render()('TransactionReceipt'), undefined);
});

function reviewRemoval(screen) {
  screen.render();
  screen.render()('SegmentedControl').onChange('actions');
  screen.render()('Button', 'Remove transaction').onPress();
  return screen.render();
}

function confirmRemoval(screen) {
  reviewRemoval(screen)('Button', (props) => props.label === 'Remove transaction' && 'loading' in props).onPress();
  return screen.finishAction();
}

function reviewMove(screen) {
  screen.render();
  screen.render()('SegmentedControl').onChange('actions');
  screen.render()('Button', 'Move to another account').onPress();
  screen.render()('LedgerActionChoice', 'Wallet').onPress();
  return screen.render();
}

test('a manual move shows the reviewed source and destination and reopens the same transaction after saving', async () => {
  const screen = transactionScreen({ moveTarget: true });
  const review = reviewMove(screen);
  assert.ok(review('Text', ({ children }) => String(children).includes('From ,Checking')));
  assert.ok(review('Text', ({ children }) => String(children).includes('To ,Wallet')));
  assert.deepEqual(screen.moves, []);
  review('Button', 'Move transaction').onPress();
  await screen.finishAction();
  assert.deepEqual(screen.moves, [{
    id: 'transaction', revision: 'reviewed-revision', requestId: 'fixed-removal-id',
    target: { source_id: 'checking', source_revision: 'source-revision',
      destination_id: 'wallet', destination_revision: 'destination-revision' },
  }]);
  const saved = screen.render();
  assert.equal(saved('LedgerActionDialog'), undefined);
  assert.ok(saved('Text', ({ children }) => String(children).startsWith('Wallet')));
  assert.ok(saved('Text', ({ children }) => children === 'Transaction moved.'));
});

test('move and removal confirmations identify the exact entry before any change', () => {
  for (const [open, amount] of [[reviewMove, -5725], [reviewRemoval, 3480]]) {
    const screen = transactionScreen({ moveTarget: true, record: {
      description: 'Market receipt', date: '2026-12-12', currency: 'CAD', amount_cents: amount,
    } });
    const review = open(screen);
    const dialog = review('LedgerActionDialog');
    const inside = [];
    function visit(node) {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node?.props) return;
      inside.push(node);
      visit(node.props.children);
    }
    visit(dialog.children);
    const contains = (text) => inside.some(({ type, props }) => type === 'Text' && String(props.children).includes(text));
    assert.ok(contains('Market receipt'));
    assert.ok(contains('2026-12-12'));
    assert.ok(contains('Checking'));
    assert.ok(inside.some(({ type, props }) => type === 'TransactionAmount' && props.cents === amount && props.currency === 'CAD'));
    assert.deepEqual(screen.moves, []);
    assert.deepEqual(screen.removals, []);
  }
});

test('a second editor changing the entry retires a move confirmation and any earlier success notice', async () => {
  const screen = transactionScreen({ moveTarget: true });
  reviewMove(screen)('Button', 'Move transaction').onPress();
  await screen.finishAction();
  const success = ({ children }) => children === 'Transaction moved.';
  assert.ok(screen.render()('Text', success));
  screen.receiveRevision({ account_id: 'checking', updated_at: 'changed-elsewhere' });
  screen.render();
  assert.equal(screen.render()('Text', success), undefined);
});

test('a removal whose entry changed elsewhere offers a new review and suppresses stale Undo promises', () => {
  const screen = transactionScreen({ canUndoRemoval: true });
  reviewRemoval(screen);
  screen.receiveRevision({ amount_cents: -1500, updated_at: 'changed-elsewhere' });
  const reviewed = screen.render();
  const remove = reviewed('Button', (props) => props.label === 'Remove transaction' && 'loading' in props);
  assert.equal(remove.disabled, true);
  assert.ok(reviewed('ErrorNotice', ({ message }) => message.includes('Review it again before removing')).onRetry);
  assert.equal(reviewed('Text', ({ children }) => /most recent removal/.test(String(children))), undefined);
  remove.onPress();
  assert.deepEqual(screen.removals, []);
});

test('a stale destination reloads both account labels and server choices before the next move', async () => {
  let renamed = false;
  const refreshed = new Set();
  const moveRead = { refresh: (resource, rows, targets) => {
    if (!renamed) return;
    refreshed.add(resource);
    if (resource === 'accounts') Object.assign(rows[1], { name: 'New wallet', updated_at: 'second-revision' });
    if (resource === 'transaction-move-preview') targets[0] = { ...targets[0], destination_revision: 'second-revision' };
  } };
  const screen = transactionScreen({ moveTarget: true, moveRead,
    moveError: Object.assign(new Error('Revision changed'), { code: '40001' }) });
  reviewMove(screen)('Button', 'Move transaction').onPress();
  await screen.finishAction();
  renamed = true;
  screen.render()('ErrorNotice', ({ message }) => message.includes('Review the move again')).onRetry();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...refreshed].sort(), ['accounts', 'transaction-move-preview']);
  const current = screen.render();
  if (!current('LedgerActionDialog')) current('Button', 'Move to another account').onPress();
  screen.render()('LedgerActionChoice', 'New wallet').onPress();
  screen.render()('Button', 'Move transaction').onPress();
  await screen.finishAction();
  assert.equal(screen.moves[0].target.destination_revision, 'destination-revision');
  assert.equal(screen.moves[1].target.destination_revision, 'second-revision');
});

test('a failed account or move preview read at confirmation offers a retry instead of waiting forever', () => {
  for (const resource of ['accounts', 'transaction-move-preview']) {
    const refreshed = new Set();
    const moveRead = { refresh: (key) => refreshed.add(key) };
    const screen = transactionScreen({ moveTarget: true, moveRead });
    reviewMove(screen);
    refreshed.clear();
    moveRead[resource] = { isSuccess: false, isError: true };
    const failed = screen.render();
    assert.equal(failed('Button', 'Move transaction').disabled, true);
    assert.equal(failed('Loading', 'Checking account details…'), undefined);
    failed('ErrorNotice', ({ message }) => message.includes('Could not check eligible accounts')).onRetry();
    assert.deepEqual([...refreshed].sort(), ['accounts', 'transaction-move-preview']);
    assert.equal(screen.moves.length, 0);
  }
});

test('an unconfirmed move retries the same request and a stale move requires review', async () => {
  const interrupted = transactionScreen({ moveTarget: true, moveError: new Error('Network lost') });
  reviewMove(interrupted)('Button', 'Move transaction').onPress();
  await interrupted.finishAction();
  interrupted.render()('Button', 'Retry move').onPress();
  await interrupted.finishAction();
  assert.equal(interrupted.moves.length, 2);
  assert.deepEqual(interrupted.moves[0], interrupted.moves[1]);

  const stale = transactionScreen({ moveTarget: true, moveError: Object.assign(new Error('Revision changed'), { code: '40001' }) });
  reviewMove(stale)('Button', 'Move transaction').onPress();
  await stale.finishAction();
  const blocked = stale.render();
  assert.equal(blocked('Button', 'Move transaction').disabled, true);
  assert.ok(blocked('ErrorNotice', ({ message }) => message.includes('Review the move again')).onRetry);
  assert.equal(stale.moves.length, 1);
});

test('shared removals state who loses the entry, what happens to related rows and whether Undo is possible', () => {
  for (const preview of [{}, { splitParts: 3 }, { linked: true }]) {
    const screen = transactionScreen({ visibility: 'family', preview });
    const get = reviewRemoval(screen);
    const explanation = get('Text', (props) => String(props.children).includes('everyone who can see this account'));
    assert.ok(explanation);
    if (preview.splitParts) assert.match(String(explanation.children), /3 split parts/);
    if (preview.linked) assert.match(String(explanation.children), /stay in the ledger and become unlinked/);
    assert.ok(get('Text', (props) => props.children === 'You can’t undo this removal.'));
    get('Button', 'Cancel removal').onPress();
    assert.equal(screen.render()('Button', 'Cancel removal'), undefined);
    assert.deepEqual(screen.removals, []);
  }
  const eligible = reviewRemoval(transactionScreen({ canUndoRemoval: true }));
  assert.ok(eligible('Text', (props) => String(props.children).includes('most recent removal for up to 10 minutes')));
  assert.equal(eligible('Text', (props) => /everyone who can see|can’t undo/.test(String(props.children))), undefined);
});

test('an incomplete removal preview never promises Undo or allows a stale review to be submitted', () => {
  for (const previewStatus of [{ isPaused: true }, { isFetching: true },
    { isSuccess: false, isPending: true }, { isSuccess: false, isError: true }]) {
    const screen = transactionScreen({ canUndoRemoval: true, previewStatus });
    const get = reviewRemoval(screen);
    assert.equal(get('Text', (props) => /most recent removal|can’t undo/.test(String(props.children))), undefined);
    const button = get('Button', (props) => props.label === 'Remove transaction' && 'loading' in props);
    assert.equal(button.disabled, true);
    button.onPress();
    assert.deepEqual(screen.removals, []);
  }
});

test('a recoverable removal offers Undo and Done even after the editor record disappears', async () => {
  const screen = transactionScreen({ canUndoRemoval: true });
  await confirmRemoval(screen);
  let get = screen.render();
  assert.equal(get('ModalHeader').title, 'Transaction removed');
  assert.equal(get('Field', 'Description'), undefined);
  assert.ok(get('Button', 'Done'));
  get('Button', 'Undo removal').onPress();
  await screen.finishAction();
  get = screen.render();
  assert.equal(get('ModalHeader').title, 'Transaction restored');
  assert.equal(get('Button', 'Undo removal'), undefined);
  assert.deepEqual(screen.undos, [{ id: 'transaction', requestId: 'fixed-removal-id' }]);
  get('Button', 'Done').onPress();
  assert.deepEqual(screen.dismissed, [true]);
});

test('a lost remove response can be checked with the same operation and expiry clears the action', async () => {
  const screen = transactionScreen({ canUndoRemoval: true, loseRemovalResponse: true });
  await confirmRemoval(screen);
  let get = screen.render();
  assert.equal(get('ModalHeader').title, 'Removal unconfirmed');
  get('Button', 'Check removal').onPress();
  await screen.finishAction();
  assert.deepEqual(screen.removals, [screen.removals[0], screen.removals[0]]);
  get = screen.render();
  assert.ok(get('Button', 'Undo removal'));
  screen.expireTimers();
  get = screen.render();
  assert.equal(get('Button', 'Undo removal'), undefined);
  assert.equal(get('Button', 'Check removal'), undefined);
  assert.ok(get('Button', 'Done'));
  assert.deepEqual(screen.undos, []);
});

test('expiry after a lost Undo response leaves the transaction status unconfirmed', async () => {
  const screen = transactionScreen({ canUndoRemoval: true, loseUndoResponse: true });
  await confirmRemoval(screen);
  screen.render()('Button', 'Undo removal').onPress();
  const pendingTitle = screen.render()('ModalHeader').title;
  await screen.finishAction();
  const beforeExpiry = screen.render();
  assert.match(beforeExpiry('ErrorNotice').message, /Could not confirm Undo/);
  assert.ok(beforeExpiry('Button', 'Undo removal'));
  screen.expireTimers();
  const expired = screen.render();
  assert.equal(expired('ModalHeader').title, 'Undo unavailable');
  assert.ok(expired('Text', (props) => /Return to Activity to check/.test(String(props.children))));
  assert.equal(pendingTitle, 'Checking Undo…');
  assert.equal(beforeExpiry('ModalHeader').title, 'Undo unconfirmed');
  assert.equal(expired('Button', 'Undo removal'), undefined);
  assert.equal(expired('Button', 'Check removal'), undefined);
  expired('Button', 'Done').onPress();
  assert.deepEqual(screen.dismissed, [true]);
  assert.deepEqual(screen.undos, [{ id: 'transaction', requestId: 'fixed-removal-id' }]);
});

test('an unsupported transaction uses legacy reviewed removal and dismisses without an Undo offer', async () => {
  const screen = transactionScreen();
  await confirmRemoval(screen);
  const get = screen.render();
  assert.equal(get('Button', 'Undo removal'), undefined);
  assert.deepEqual(screen.removals, [{ id: 'transaction' }]);
  assert.deepEqual(screen.dismissed, [true]);
});
