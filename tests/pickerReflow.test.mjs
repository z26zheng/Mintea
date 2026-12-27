import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { accountDisplayBalance } from '../packages/core/src/domain/accounts.ts';
import { csvSourceAccountLabel } from '../packages/core/src/domain/csvImport.ts';
import { MANUAL_ACCOUNT_CURRENCIES } from '../packages/core/src/domain/manualAccounts.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { reportCurrencyCode } from '../packages/core/src/domain/reports.ts';
import * as choiceKeyboard from '../apps/mintea/lib/choiceKeyboard.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import * as categoryImpact from '../apps/mintea/lib/categoryImpact.ts';
import { loadMotionHook } from './support/motionHook.mjs';

const pickerModalSource = new URL('../apps/mintea/components/PickerModal.tsx', import.meta.url);
const pickerModalCode = ts.transpileModule(readFileSync(pickerModalSource, 'utf8'), {
  fileName: pickerModalSource.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;

function pickerLayout(os, dimensions) {
  const exports = {};
  const modules = {
    react: {},
    'react/jsx-runtime': {},
    'react-native': { Platform: { OS: os }, useWindowDimensions: () => dimensions },
    'react-native-safe-area-context': {},
    './SceneModal': {},
    '../lib/breakpoints': { BREAKPOINTS: { md: 768 } },
    '../lib/useWebVisualViewport': { useWebVisualViewport: (enabled) => enabled ? dimensions.bounds : undefined },
    '../lib/modalRouteFocus': {},
  };
  new Function('require', 'exports', pickerModalCode)((name) => modules[name], exports);
  return exports.usePickerLayout;
}

function renderer(file, { os, width = 320, height = 1000, fontScale = 1, categoryGroups = [{ id: 'food', name: 'Food', categories: [{ id: 'cafes', name: 'Cafes' }] }] } = {}) {
  const source = new URL(`../apps/mintea/components/${file}.tsx`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const state = [];
  const dimensions = { width, height, fontScale };
  const focus = [];
  const queries = [];
  let cursor = 0;
  const makeNode = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState(initial) {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (value) => { state[slot] = value; }];
      },
      useMemo: (callback) => callback(),
      useRef(initial) {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = { current: initial };
        return state[slot];
      },
    },
    'react/jsx-runtime': { jsx: makeNode, jsxs: makeNode },
    'react-native': { Platform: { OS: os }, FlatList: 'FlatList', Pressable: 'Pressable', Text: 'Text', View: 'View', TextInput: 'TextInput' },
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    '@tanstack/react-query': { useQuery: (query) => { queries.push(query); return { data: categoryGroups }; } },
    '../lib/auth': { useClient: () => ({}) },
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '@mintea/core': { accountDisplayBalance, csvSourceAccountLabel, formatMoney, MANUAL_ACCOUNT_CURRENCIES, reportCurrencyCode, categoryTreeQuery: () => ({}) },
    '../lib/breakpoints': { useBreakpoint: () => ({ width, fontScale, isWide: width >= 768 }) },
    '../lib/categoryImpact': categoryImpact,
    '../lib/accountDisambiguation': accountDisambiguation,
    '../lib/choiceKeyboard': choiceKeyboard,
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useInlineFocus': { useInlineFocus: () => ({ request: (target) => focus.push(target), target: () => undefined }) },
    './PickerModal': { PickerModal: 'PickerModal', PickerBackdrop: 'PickerBackdrop',
      usePickerLayout: pickerLayout(os, dimensions), usePickerReturnFocus: () => () => {} },
    './ui': { Loading: 'Loading', ErrorNotice: 'ErrorNotice', Field: 'Field', IconBadge: 'IconBadge', DecorativeIcon: 'DecorativeIcon', Money: 'Money' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  return {
    focus, queries,
    resize(next) { Object.assign(dimensions, next); },
    render(name, props) {
      cursor = 0;
      return exports[name](props);
    },
  };
}

test('short account and category pickers keep their controls and results inside the visible viewport', () => {
  const account = { id: 'wallet', name: 'Wallet', type: 'depository', is_asset: true, current_balance_cents: 0, currency: 'USD' };
  const category = { id: 'books', name: 'Books' };
  for (const [name, props, searchLabel, closeLabel, search] of [
    ['AccountPicker', { accounts: [account] }, 'Search accounts', 'Close account picker', 'Wallet'],
    ['CategoryPicker', {}, 'Search categories', 'Close category picker', 'Books'],
  ]) {
    for (const os of ['web', 'ios', 'android']) {
      const view = renderer(name, { os, width: 844, height: 1000, fontScale: 2,
        categoryGroups: [{ id: 'expense', name: 'Expenses', categories: [category] }] });
      const render = () => view.render(name, { ...props, visible: true, onClose() {}, onSelect() {} });
      const tall = render();
      const input = find(tall, 'TextInput');
      input.onChangeText(search);
      assert.ok(find(tall, 'PickerBackdrop'));
      assert.equal(tall.props.transparent, true);

      view.resize({ height: 390 });
      const short = render();
      const compactSearch = find(short, 'TextInput');
      const results = find(short, 'FlatList');
      assert.equal(short.props.transparent, tall.props.transparent);
      assert.equal(short.props.surface, 'bg-ink-50 dark:bg-ink-950');
      assert.equal(find(short, 'PickerBackdrop'), undefined);
      assert.match(find(short, 'View', (p) => p.accessibilityViewIsModal).className, /min-h-0.*flex-1/);
      assert.match(results.className, /min-h-0 grow shrink/);
      assert.equal(results.keyboardShouldPersistTaps, 'handled');
      assert.equal(results.data.length, 1);
      assert.equal(compactSearch.ref, input.ref);
      assert.equal(compactSearch.value, search);
      assert.equal(compactSearch.accessibilityLabel, searchLabel);
      assert.equal(compactSearch.autoFocus, false);
      assert.match(find(short, 'Pressable', (p) => p.accessibilityLabel === closeLabel).className, /h-\[48px\] w-\[48px\]/);
      assert.equal(find(short, 'View', (p) => p.accessibilityViewIsModal).onKeyDownCapture,
        os === 'web' ? choiceKeyboard.enterPickerResults : undefined);

      if (os === 'web') {
        const bounds = { position: 'absolute', top: 34, left: 0, width: 844, height: 245 };
        view.resize({ height: 1000, bounds });
        const keyboard = render();
        assert.equal(find(keyboard, 'View', (p) => p.style === bounds).style, bounds);
        assert.equal(find(keyboard, 'TextInput').ref, input.ref);
        assert.equal(find(keyboard, 'TextInput').value, search);
        assert.equal(find(keyboard, 'PickerBackdrop'), undefined);
      }
    }
  }
});

test('refund category picking offers only genuine expense categories without changing the full picker', () => {
  const expense = { id: 'expenses', name: 'Food', type: 'expense', categories: [
    { id: 'cafes', name: 'Cafes' }, { id: 'none', name: 'Uncategorized', system_key: 'uncategorized' },
  ] };
  const categoryGroups = [expense, { id: 'income', name: 'Income', type: 'income', categories: [{ id: 'salary', name: 'Salary' }] },
    { id: 'transfer', name: 'Transfers', type: 'transfer', categories: [{ id: 'bank', name: 'Bank payments' }] }];
  const view = renderer('CategoryPicker', { os: 'web', categoryGroups });
  const render = (expenseOnly) => view.render('CategoryPicker', { visible: true, expenseOnly });
  assert.deepEqual(find(render(true), 'FlatList').data, [{ ...expense, categories: [expense.categories[0]] }]);
  assert.deepEqual(find(render(false), 'FlatList').data, categoryGroups);
});

test('the picker bounds a long Activity name and lets its signed amount wrap at large text sizes', () => {
  for (const os of ['web', 'ios', 'android']) {
    const view = renderer('CategoryPicker', { os, width: 320, fontScale: 2 });
    const targetSummary = { name: 'Willow ceramics '.repeat(6).trim(), amount: '-CA$123,456.78' };
    const tree = view.render('CategoryPicker', { visible: true, targetSummary, description: 'Review status stays the same.' });
    const name = find(tree, 'Text', ({ children }) => children === targetSummary.name);
    const amount = find(tree, 'Text', ({ children }) => children === targetSummary.amount);
    assert.equal(name.accessibilityLabel, targetSummary.name);
    assert.equal(name.numberOfLines, 1);
    assert.match(name.className, /max-w-full shrink/);
    assert.equal(amount.numberOfLines, undefined);
    assert.match(amount.className, /max-w-full.*overflow-wrap:anywhere/);
    assert.ok(find(tree, 'View', ({ className }) => className?.includes('flex-wrap items-baseline')));
    assert.ok(find(tree, 'Text', ({ children }) => children === 'Review status stays the same.'));
    const closed = view.render('CategoryPicker', { visible: false, targetSummary });
    assert.equal(find(closed, 'Text', ({ children }) => children === targetSummary.name || children === targetSummary.amount), undefined);
  }
});

test('browsing starts with the known direction while search and mixed selections keep all choices', () => {
  const salary = { id: 'salary', name: 'Payroll' };
  const bonus = { id: 'bonus', name: 'Bonus' };
  const dining = { id: 'dining', name: 'Dining' };
  const custom = { id: 'custom', name: 'Art supplies' };
  const categoryGroups = [
    { id: 'income', name: 'Income', type: 'income', categories: [salary, bonus] },
    { id: 'transfer', name: 'Transfers', type: 'transfer', categories: [{ id: 'bank', name: 'Bank transfer' }] },
    { id: 'food', name: 'Food', type: 'expense', categories: [dining] },
    { id: 'hobbies', name: 'My custom group', type: 'expense', categories: [custom] },
  ];
  const [income, transfer, expense, customExpense] = categoryGroups;
  const view = renderer('CategoryPicker', { os: 'web', width: 320, categoryGroups });
  const render = (amounts) => view.render('CategoryPicker', {
    visible: true,
    impact: amounts && categoryImpact.categoryImpactContext(amounts.map((amount_cents) => ({ amount_cents })), 'USD'),
  });
  const list = (amounts) => find(render(amounts), 'FlatList').data;
  assert.deepEqual(list([-4000]), [expense, customExpense, income, transfer]);
  assert.deepEqual(list([175]), categoryGroups);
  assert.deepEqual(list([-4000, 175]), categoryGroups);
  assert.deepEqual(list([0]), categoryGroups);
  assert.deepEqual(list(), categoryGroups);
  const reordered = renderer('CategoryPicker', { os: 'web', categoryGroups: [expense, transfer, customExpense, income] });
  assert.deepEqual(find(reordered.render('CategoryPicker', {
    visible: true, impact: categoryImpact.categoryImpactContext([{ amount_cents: 175 }], 'USD'),
  }), 'FlatList').data, [income, expense, transfer, customExpense]);

  find(render([-4000]), 'TextInput').onChangeText('bonus');
  assert.deepEqual(list([-4000]), [{ ...income, categories: [bonus] }]);
  find(render([175]), 'TextInput').onChangeText(' custom GROUP ');
  assert.deepEqual(list([175]), [customExpense]);
  find(render([175]), 'TextInput').onChangeText('dining');
  assert.deepEqual(list([175]), [expense]);
  find(render([175]), 'TextInput').onChangeText('bank transfer');
  assert.deepEqual(list([175]), [transfer]);
});

test('a shared category warning is visible once while each choice keeps its consequence', () => {
  const salary = { id: 'salary', name: 'Payroll' };
  const bonus = { id: 'bonus', name: 'Bonus' };
  const income = { id: 'income', name: 'Income', type: 'income', categories: [salary, bonus] };
  const impact = categoryImpact.categoryImpactContext([{ amount_cents: -4000 }], 'USD');
  const warning = categoryImpact.categoryImpact(salary, 'income', impact);
  for (const os of ['web', 'ios', 'android']) {
    const view = renderer('CategoryPicker', { os, categoryGroups: [income] });
    const events = [];
    const tree = view.render('CategoryPicker', { visible: true, impact, selectedId: bonus.id,
      onSelect: (entry) => events.push(entry), onClose: () => events.push('close') });
    const group = find(tree, 'FlatList').renderItem({ item: income });
    const notes = nodes(group).filter(({ type, props }) => type === 'Text' && props.children === warning);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].props['aria-hidden'], true);
    assert.equal(notes[0].props.accessibilityElementsHidden, true);
    assert.equal(notes[0].props.importantForAccessibility, 'no-hide-descendants');
    const choices = nodes(group).filter(({ props }) => props.accessibilityRole === 'radio');
    assert.deepEqual(choices.map(({ props }) => props.accessibilityLabel), [`Payroll. ${warning}`, `Bonus. ${warning}`]);
    assert.equal(choices[1].props.accessibilityState.checked, true);
    choices[1].props.onPress();
    assert.deepEqual(events, [bonus, 'close']);
  }
});

test('different consequences remain on the individual refund and Budget category choices', () => {
  const expense = { id: 'food', name: 'Food', type: 'expense', categories: [
    { id: 'cafe', name: 'Cafes' },
    { id: 'dining', name: 'Dining', exclude_from_budget: true },
    { id: 'none', name: 'Uncategorized', system_key: 'uncategorized' },
  ] };
  const impact = categoryImpact.categoryImpactContext([{ amount_cents: 150 }], 'USD');
  const view = renderer('CategoryPicker', { os: 'ios', categoryGroups: [expense] });
  const tree = view.render('CategoryPicker', { visible: true, impact });
  const group = find(tree, 'FlatList').renderItem({ item: expense });
  const choices = nodes(group).filter(({ props }) => props.accessibilityRole === 'radio');
  for (const [index, match] of [[0, /credits also reduce spending in Budget/], [1, /category is excluded from Budget/]]) {
    assert.match(choices[index].props.accessibilityLabel, match);
    assert.ok(find(choices[index], 'Text', ({ children }) => match.test(children)));
  }
  assert.equal(choices[2].props.accessibilityLabel, 'Uncategorized');
  assert.equal(find(group, 'Text', ({ accessibilityElementsHidden }) => accessibilityElementsHidden), undefined);
});

test('a fast refund tap uses the editor snapshot and keeps the search open when rejected', () => {
  const dining = { id: 'dining', name: 'Dining' };
  const data = [{ id: 'food', name: 'Food', type: 'expense', categories: [dining] }];
  for (const os of ['web', 'ios', 'android']) {
    const view = renderer('CategoryPicker', { os });
    const calls = [];
    let accepted = false;
    const render = (status = {}) => view.render('CategoryPicker', {
      visible: true, expenseOnly: true, categoryTree: { data, isSuccess: true, ...status },
      onSelect: (entry) => { calls.push(entry); if (!accepted) return false; },
      onClose: () => calls.push('closed'),
    });
    for (const state of ['isFetching', 'isPaused', 'isPending', 'isPlaceholderData', 'isError']) {
      const pending = render({ [state]: true });
      assert.equal(find(pending, 'FlatList'), undefined);
      assert.ok(find(pending, 'Loading') || find(pending, 'ErrorNotice'));
    }
    find(render(), 'TextInput').onChangeText('dini');
    const choose = () => {
      const list = find(render(), 'FlatList');
      assert.deepEqual(list.data, data);
      find(list.renderItem({ item: list.data[0] }), 'Pressable').onPress();
    };
    choose();
    assert.deepEqual(calls, [dining]);
    assert.ok(find(render(), 'Text', ({ accessibilityRole }) => accessibilityRole === 'alert'));
    assert.equal(find(render(), 'TextInput').value, 'dini');
    accepted = true;
    choose();
    assert.deepEqual(calls, [dining, dining, 'closed']);
    assert.equal(find(render(), 'TextInput').value, '');
    assert.equal(find(render(), 'Text', ({ accessibilityRole }) => accessibilityRole === 'alert'), undefined);
    assert.ok(view.queries.every(({ enabled, subscribed }) => !enabled && !subscribed));
  }
});

test('an exceptional category explains its effect to touch and keyboard readers before selection', () => {
  const bank = { id: 'transfer', name: 'Bank transfer' };
  const group = { id: 'transfer', name: 'Transfers', type: 'transfer', categories: [bank] };
  const view = renderer('CategoryPicker', { os: 'web', categoryGroups: [group] });
  const chosen = [];
  const picker = view.render('CategoryPicker', { visible: true,
    impact: categoryImpact.categoryImpactContext([{ amount_cents: -200 }], 'USD'),
    onSelect: (entry) => chosen.push(entry), onClose: () => {},
  });
  const choice = find(find(picker, 'FlatList').renderItem({ item: group }), 'Pressable');
  assert.match(choice.accessibilityLabel, /^Bank transfer\. Excluded from Reports and Budget/);
  assert.ok(find({ props: choice }, 'Text', ({ children }) => /does not link two transactions/.test(children)));
  choice.onPress();
  assert.deepEqual(chosen, [bank]);
});

function nodes(element) {
  if (Array.isArray(element)) return element.flatMap(nodes);
  return element?.props ? [element, ...nodes(element.props.children)] : [];
}

function find(element, type, predicate = () => true) {
  return nodes(element).find((node) => (!type || node.type === type) && predicate(node.props))?.props;
}

test('account options keep distinguishing digits and precise foreign balances at large text sizes', () => {
  const asset = {
    id: 'cash', name: 'Primary account with a long shared prefix', type: 'depository',
    mask: '73109244', is_asset: true, current_balance_cents: -9007199254740990, currency: 'CHF',
  };
  const card = { ...asset, id: 'credit', type: 'credit', mask: '3125', is_asset: false, currency: 'EUR' };
  const accounts = [asset, card];
  for (const [os, width, panelWidth] of [['ios', 320, 320], ['android', 412, 404], ['web', 1100, 576]]) {
    const view = renderer('AccountPicker', { os, width, fontScale: 2 });
    const calls = [];
    function render() {
      return view.render('AccountPicker', {
        visible: true, accounts, selectedId: card.id,
        onSelect: (account) => calls.push(account.id), onClose: () => calls.push('close'),
      });
    }
    find(render(), 'View', (props) => props.accessibilityViewIsModal)
      .onLayout({ nativeEvent: { layout: { width: panelWidth } } });
    const tree = render();
    const list = find(tree, 'FlatList');
    const cashRow = list.renderItem({ item: asset });
    const cardRow = list.renderItem({ item: card });
    assert.match(cashRow.props.accessibilityLabel, /ending in 9244/);
    assert.doesNotMatch(cashRow.props.accessibilityLabel, /73109244/);
    assert.match(cardRow.props.accessibilityLabel, /ending in 3125/);
    assert.equal(cardRow.props['aria-checked'], true);
    assert.equal(cardRow.props.accessibilityState.checked, true);
    assert.ok(find(cardRow, 'DecorativeIcon', ({ name }) => name === 'checkmark'));
    const layout = nodes(cashRow).find(({ props }) => props.className?.startsWith('min-w-0 flex-1 gap-x-3'));
    assert.match(layout.props.className, /items-start/);
    assert.doesNotMatch(layout.props.className, /flex-row/);
    const mask = find(cashRow, 'Text', ({ children }) => Array.isArray(children) && children.join('') === '••9244');
    assert.ok(mask);
    assert.equal(mask.numberOfLines, undefined);
    const visibleAmount = find(cashRow, 'Money');
    assert.equal(visibleAmount.cents, asset.current_balance_cents);
    const spokenAmount = formatMoney(visibleAmount.cents, { currency: visibleAmount.currency });
    assert.ok(cashRow.props.accessibilityLabel.endsWith(spokenAmount));
    assert.ok(spokenAmount.startsWith('-'));
    assert.equal(find(cardRow, 'Money').cents, Math.abs(card.current_balance_cents));
    assert.equal(cashRow.props.tabIndex, os === 'web' ? 0 : undefined);
    assert.equal(list.onKeyDown, os === 'web' ? choiceKeyboard.movePickerRadioFocus : undefined);
    assert.equal(find(tree, 'View', (p) => p.accessibilityViewIsModal).onKeyDownCapture,
      os === 'web' ? choiceKeyboard.enterPickerResults : undefined);
    assert.match(find(tree, 'Pressable', ({ accessibilityLabel }) => accessibilityLabel === 'Close account picker').className, /h-12 w-12/);
    find(tree, 'TextInput').onChangeText('7310');
    assert.deepEqual(find(render(), 'FlatList').data, []);
    find(render(), 'TextInput').onChangeText('9244');
    assert.deepEqual(find(render(), 'FlatList').data, [asset]);
    find(render(), 'TextInput').onChangeText('eur');
    assert.deepEqual(find(render(), 'FlatList').data, [card]);
    find(render(), 'TextInput').onChangeText('');
    cashRow.props.onPress();
    assert.deepEqual(calls, ['cash', 'close']);
  }
});

test('the account chooser keeps its wide layout and does not assign an unknown denomination', () => {
  const view = renderer('AccountPicker', { os: 'web', width: 1100 });
  const account = { id: 'old', name: 'Old account', type: 'depository', is_asset: true, current_balance_cents: 1234, currency: '?' };
  const tree = view.render('AccountPicker', { visible: true, accounts: [account], onClose() {}, onSelect() {} });
  const row = find(tree, 'FlatList').renderItem({ item: account });
  assert.match(row.props.accessibilityLabel, /Currency unavailable$/);
  assert.equal(find(row, 'Money'), undefined);
  assert.ok(find(row, 'View', ({ className }) => className?.includes('flex-row flex-wrap')));
});

test('the account picker releases the web focus trap on selection without an exit animation', () => {
  const account = { id: 'to', name: 'Destination', type: 'depository', is_asset: true, current_balance_cents: 0, currency: 'USD' };
  for (const [os, width, animation] of [['web', 1100, 'fade'], ['web', 320, 'slide'], ['ios', 320, 'slide'], ['android', 320, 'slide']]) {
    const view = renderer('AccountPicker', { os, width });
    let visible = true;
    let chosen = null;
    const render = () => view.render('AccountPicker', {
      visible, accounts: [account], selectedId: chosen?.id, subtitle: 'Choose the account money went to',
      onSelect: (selection) => { chosen = selection; }, onClose: () => { visible = false; },
    });
    const opened = render();
    assert.equal(opened.props.animationType, animation);
    const row = find(opened, 'FlatList').renderItem({ item: account });
    assert.equal(row.props.accessibilityRole, 'radio');
    row.props.onPress();
    assert.equal(chosen, account);
    assert.equal(render().props.visible, false);
    assert.equal(render().props.animationType, os === 'web' ? 'none' : animation);
  }
});

function pickerMotionScene(os) {
  let reduced = false;
  let cursor = 0;
  const listeners = new Set();
  const state = [];
  const effects = new Map();
  const pendingEffects = [];
  const add = (_name, listener) => { listeners.add(listener); };
  function useEffect(effect, dependencies) {
    const slot = cursor++;
    const previous = effects.get(slot);
    if (previous && dependencies.every((value, i) => value === previous.dependencies[i])) return;
    pendingEffects.push(() => {
      previous?.cleanup?.();
      effects.set(slot, { dependencies, cleanup: effect() });
    });
  }
  const react = {
    useEffect, useLayoutEffect: useEffect,
    useState(initial) {
      const slot = cursor++;
      if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
      return [state[slot], (value) => { state[slot] = value; }];
    },
  };
  const runtime = {
    Platform: { OS: os }, Modal: 'Modal', AccessibilityInfo: {
      addEventListener(name, listener) { add(name, listener); return { remove: () => listeners.delete(listener) }; },
      isReduceMotionEnabled: async () => reduced,
    },
  };
  const modules = {
    react, 'react-native': runtime, 'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    '../lib/useMotionAllowed': loadMotionHook({ react, 'react-native': runtime }, {
      matchMedia: () => ({ get matches() { return reduced; }, addEventListener: add,
        removeEventListener: (_name, listener) => listeners.delete(listener) }),
    }),
  };
  const source = new URL('../apps/mintea/components/SceneModal.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  return {
    render(props) {
      cursor = 0;
      const scene = exports.SceneModal(props);
      const modal = scene?.type(scene.props);
      pendingEffects.splice(0).forEach((effect) => effect());
      return modal?.props;
    },
    setReduced(value) {
      reduced = value;
      for (const listener of listeners) listener(reduced);
    },
    listeners,
    unmount() { effects.forEach(({ cleanup }) => cleanup?.()); },
  };
}

for (const [os, width, animation] of [['web', 1100, 'fade'], ['web', 320, 'slide'], ['ios', 320, 'slide'], ['android', 320, 'slide']]) {
  test(`an account picker reopens with the live motion preference after immediate selection dismissal (${os}, ${animation})`, async () => {
    const account = { id: 'to', name: 'Destination', type: 'depository', is_asset: true, current_balance_cents: 0, currency: 'USD' };
    const picker = renderer('AccountPicker', { os, width });
    const scene = pickerMotionScene(os);
    let visible = true;
    let selectedId;
    const events = [];
    const render = () => picker.render('AccountPicker', {
      visible, accounts: [account], selectedId, dismissWithoutAnimation: os !== 'web',
      onSelect: (selection) => { selectedId = selection.id; events.push('selected'); },
      onClose: () => { visible = false; events.push('closed'); },
      onDismiss: () => events.push('dismissed'),
    });
    const row = (pickerView) => find(pickerView, 'FlatList').renderItem({ item: account }).props;
    try {
      assert.equal(scene.render(render().props), undefined);
      assert.equal(scene.render(render().props).visible, true);
      await Promise.resolve();
      row(render()).onPress();
      const closing = scene.render(render().props);
      assert.equal(closing.visible, false);
      assert.equal(closing.animationType, 'none', os);
      closing.onDismiss();
      assert.deepEqual(events, ['selected', 'closed', 'dismissed']);

      visible = true;
      const reopened = render();
      assert.equal(scene.render(reopened.props).animationType, animation, os);
      assert.equal(row(reopened).accessibilityState.checked, true);

      visible = false;
      assert.equal(scene.render(render().props).animationType, 'none', os);
      scene.setReduced(true);
      visible = true;
      assert.equal(scene.render(render().props).animationType, 'none', os);
      visible = false;
      assert.equal(scene.render(render().props).animationType, 'none', os);
      scene.setReduced(false);
      visible = true;
      assert.equal(scene.render(render().props).animationType, animation, os);
      assert.equal(scene.listeners.size, 1);
      assert.deepEqual(events, ['selected', 'closed', 'dismissed']);
    } finally {
      scene.unmount();
    }
    assert.equal(scene.listeners.size, 0);
  });
}

test('duplicate option qualifiers stay visible and searchable when the picker narrows', () => {
  const view = renderer('AccountPicker', { os: 'web', width: 320 });
  const account = { id: 'one', name: 'Debit', type: 'depository', is_asset: true, current_balance_cents: 100, currency: 'USD', mask: '0001' };
  const second = { ...account, id: 'two' };
  const qualifiers = new Map([['one', 'Phone ending in 0101'], ['two', 'Phone ending in 0102']]);
  const selected = [];
  const render = () => view.render('AccountPicker', { visible: true, accounts: [account, second], qualifiers,
    onClose() {}, onSelect: (choice) => selected.push(choice) });
  find(render(), 'TextInput').onChangeText('0102');
  const list = find(render(), 'FlatList');
  assert.deepEqual(list.data, [second]);
  const row = list.renderItem({ item: second });
  assert.match(row.props.accessibilityLabel, /Debit · Phone ending in 0102/);
  assert.ok(find(row, 'Text', ({ children }) => children === 'Debit · Phone ending in 0102'));
  row.props.onPress();
  assert.deepEqual(selected, [second]);
});

test('currency choices give the code a flexible row and preserve selected, keyboard and return-focus behavior', () => {
  for (const os of ['ios', 'android', 'web']) {
    const view = renderer('ManualCurrencyPicker', { os, fontScale: 2 });
    const selected = [];
    const onSelect = (code) => selected.push(code);
    const renderPicker = () => view.render('ManualCurrencyPicker', { value: 'CAD', household: 'USD', onSelect });
    const trigger = find(renderPicker(), 'Pressable');
    trigger.onPress();
    const list = find(renderPicker(), undefined, (props) => props.household === 'USD');
    const choices = renderer('ManualCurrencyPicker', { os, fontScale: 2 });
    const tree = choices.render('CurrencyList', { value: 'CAD', household: 'USD', onSelect: list.onSelect });
    const group = find(tree, 'View', ({ role }) => role === 'group');
    assert.equal(tree.props.onKeyDownCapture, os === 'web' ? choiceKeyboard.enterPickerResults : undefined);
    assert.equal(group.onKeyDown, os === 'web' ? choiceKeyboard.movePickerFocus : undefined);
    const cad = nodes(tree).find(({ props }) => props.accessibilityLabel?.startsWith('CAD,'));
    const usd = nodes(tree).find(({ props }) => props.accessibilityLabel?.startsWith('USD,'));
    assert.match(cad.props.className, /min-h-12.*bg-mint-50/);
    assert.equal(cad.props['aria-pressed'], true);
    assert.equal(cad.props.accessibilityState.selected, true);
    assert.ok(find(cad, 'DecorativeIcon', ({ name }) => name === 'checkmark'));
    assert.match(usd.props.accessibilityLabel, /household default/);
    assert.equal(usd.props.accessibilityState.selected, false);
    const code = find(usd, 'Text', ({ children }) => children === 'USD');
    assert.doesNotMatch(code.className, /\bw-10\b/);
    assert.ok(find(usd, 'View', ({ className }) => className?.includes('flex-wrap')));
    usd.props.onPress();
    assert.deepEqual(selected, ['USD']);
    assert.deepEqual(view.focus, ['trigger']);
  }
});

test('category and statement searches share web keyboard navigation and skip ambiguous sources', () => {
  for (const os of ['web', 'ios', 'android']) {
    const web = os === 'web';
    const category = renderer('CategoryPicker', { os }).render('CategoryPicker', { visible: true });
    const results = find(category, 'FlatList');
    assert.equal(find(category, 'View', (p) => p.accessibilityViewIsModal).onKeyDownCapture,
      web ? choiceKeyboard.enterPickerResults : undefined);
    assert.equal(results.onKeyDown, web ? choiceKeyboard.movePickerRadioFocus : undefined);
    assert.equal(find(results.renderItem({ item: results.data[0] }), 'Pressable').tabIndex, web ? 0 : undefined);
    const groups = Array.from({ length: 13 }, (_, i) => ({
      label: 'Account ' + i, value: 'Account ' + i, count: 1, ambiguous: i === 0,
    }));
    const source = renderer('CsvSourceAccountPicker', { os }).render('CsvSourceAccountPicker', { groups });
    assert.ok(find(source, 'Field'));
    assert.equal(find(source, 'View').onKeyDownCapture, web ? choiceKeyboard.enterPickerResults : undefined);
    assert.equal(find(source, 'View', (p) => p.role === 'radiogroup').onKeyDown, web ? choiceKeyboard.movePickerRadioFocus : undefined);
    const radios = nodes(source).filter((n) => n.props.accessibilityRole === 'radio');
    assert.equal(radios.length, 12);
    assert.equal(radios[0].props.disabled, true);
    assert.equal(radios[0].props.tabIndex, undefined);
    assert.equal(radios[1].props.tabIndex, web ? 0 : undefined);
  }
});
