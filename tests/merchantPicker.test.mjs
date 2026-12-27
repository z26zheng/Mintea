import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as keyboard from '../apps/mintea/lib/choiceKeyboard.ts';

const file = new URL('../apps/mintea/components/SmartTransactions.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function picker(platform = 'ios', width = 320) {
  let search = '';
  const choices = [];
  const focus = [];
  const searchInput = { current: { focus() { focus.push('search'); } } };
  const restoreFocus = () => focus.push('trigger');
  const render = (type, props) => ({ type, props });
  const modules = {
    react: { useEffect() {}, useRef: () => searchInput, useMemo: (make) => make(), useState: () => [search, (value) => { search = value; }] },
    'react/jsx-runtime': { jsx: render, jsxs: render, Fragment: 'Fragment' },
    'react-native': { FlatList: 'FlatList', Platform: { OS: platform }, Pressable: 'Pressable', View: 'View', Text: 'Text',
      TextInput: 'TextInput', useWindowDimensions: () => ({ width, height: 700, fontScale: 2 }) },
    '../lib/choiceKeyboard': keyboard,
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './PickerModal': { PickerBackdrop: 'PickerBackdrop', PickerModal: 'PickerModal', usePickerReturnFocus: () => restoreFocus },
    './Switch': {},
    './ui': { ErrorNotice: 'ErrorNotice', Divider: 'Divider', DecorativeIcon: 'DecorativeIcon' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports);

  function find(element, type, props = {}) {
    if (Array.isArray(element)) return element.map((child) => find(child, type, props)).find(Boolean);
    if (!element?.props) return undefined;
    if (element.type === type && Object.entries(props).every(([key, value]) => element.props[key] === value)) return element.props;
    return find(element.props.children, type, props);
  }

  const options = [{ id: 'market', name: 'Main Street Market' }];
  return {
    choices, focus,
    render(props) {
      const tree = exports.MerchantPicker({ visible: true, merchants: options, selectedId: 'market', selectedName: '',
        onSelect: (choice) => choices.push(choice), onClose() {}, ...props });
      const list = find(tree, 'FlatList');
      const input = find(tree, 'TextInput');
      return {
        list, input, find,
        search: input.onChangeText,
        panel: find(tree, 'View', { testID: 'merchant-picker' }),
        cancel: find(tree, 'Pressable', { accessibilityLabel: 'Cancel merchant selection' }),
        clearSearch: find(tree, 'Pressable', { accessibilityLabel: 'Clear merchant search' }),
        dismiss: tree.props.onDismiss,
        create: find(list.ListHeaderComponent, 'Pressable', { testID: 'merchant-picker-create' }),
        clear: find(list.ListHeaderComponent, 'Pressable', { accessibilityLabel: 'No merchant' }),
      };
    },
  };
}

test('merchant matching uses the same whitespace handling as the entered merchant name', () => {
  const view = picker();
  view.render().search('  mAIN   STREET  market ');
  const { list, create } = view.render();
  assert.equal(create, undefined);
  assert.deepEqual(list.data.map(({ id }) => id), ['market']);
  list.renderItem({ item: list.data[0] }).props.onPress();
  assert.deepEqual(view.choices, [{ id: 'market', name: 'Main Street Market' }]);
});

test('a failed or pending catalog preserves search and clearing while withholding unverified options', () => {
  const view = picker();
  view.render().search('  New   market ');
  const waiting = view.render({ loading: true });
  assert.deepEqual(waiting.list.data, []);
  assert.equal(waiting.create, undefined);
  assert.equal(waiting.list.ListEmptyComponent.props.children, 'Checking available merchants…');

  let retries = 0;
  const failed = view.render({ error: 'Could not load available merchants.', onRetry: () => { retries++; } });
  assert.deepEqual(failed.list.data, []);
  assert.equal(failed.create, undefined);
  assert.equal(failed.list.ListEmptyComponent.props.message, 'Could not load available merchants.');
  failed.list.ListEmptyComponent.props.onRetry();
  assert.equal(retries, 1);
  failed.clear.onPress();
  view.render().create.onPress();
  assert.deepEqual(view.choices, [{ id: null, name: '' }, { id: null, name: 'New market' }]);
});

test('clearing a web merchant search returns focus to the field and closing restores the original trigger', () => {
  const view = picker('web');
  view.render().search('no match');
  const filtered = view.render();
  assert.deepEqual(filtered.list.data, []);
  assert.equal(filtered.create.accessibilityLabel, 'Create merchant no match');
  filtered.clearSearch.onPress();
  const reset = view.render();
  assert.equal(reset.clearSearch, undefined);
  assert.equal(reset.create, undefined);
  assert.equal(reset.list.data.length, 1);
  assert.deepEqual(view.focus, ['search']);
  reset.dismiss();
  assert.deepEqual(view.focus, ['search', 'trigger']);
  assert.deepEqual(view.choices, []);
});

test('merchant search arrows browse mounted matches separately from Create and No merchant', () => {
  const view = picker('web');
  const merchants = [
    { id: 'market', name: 'Main Street Market' },
    { id: 'bakery', name: 'Corner Bakery' },
    { id: 'corner', name: 'Corner Market' },
    ...Array.from({ length: 24 }, (_, index) => ({ id: `market-${index}`, name: `Market Branch ${index}` })),
  ];
  let closed = 0;
  const props = { merchants, onClose() { closed++; } };
  view.render(props).search('market');
  const { list, panel, clear, create } = view.render(props);
  assert.equal(list.accessibilityRole, 'radiogroup');
  assert.equal(list.accessibilityLabel, 'Existing merchants');
  assert.equal(list.data.length, 26);
  assert.equal(clear.accessibilityRole, 'button');
  assert.equal(create.accessibilityRole, 'button');

  const doc = {};
  const input = { tagName: 'INPUT', closest: () => null };
  const group = { querySelectorAll: () => actions.filter(({ role }) => role === 'radio') };
  const makeTarget = (props) => ({
    role: props.accessibilityRole,
    tagName: 'DIV',
    ownerDocument: doc,
    closest: (selector) => selector === '[role="radiogroup"]' ? group : null,
    getAttribute: (attribute) => attribute === 'role' ? props.accessibilityRole : String(props['aria-checked']),
    focus() { doc.activeElement = this; },
    click: props.onPress,
  });
  const row = (item) => list.renderItem({ item }).props;
  const [first, second] = list.data.slice(0, 2).map((item) => makeTarget(row(item)));
  const actions = [makeTarget(clear), makeTarget(create), first, second];
  const container = { querySelectorAll: (selector) => actions.filter(({ role }) =>
    selector.includes(`[role="radiogroup"] [role="${role}"]`)) };
  const key = (name, currentTarget, target) => ({
    key: name, currentTarget, target, nativeEvent: {}, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  });
  for (const [name, result] of [['ArrowDown', first], ['ArrowUp', second]]) {
    const event = key(name, container, input);
    panel.onKeyDownCapture(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(doc.activeElement, result);
  }
  list.onKeyDown(key('ArrowDown', group, second));
  assert.equal(doc.activeElement, first);
  list.onKeyDown(key('ArrowRight', group, first));
  assert.equal(doc.activeElement, second);
  for (const action of actions.slice(0, 2)) {
    const event = key('ArrowDown', group, action);
    list.onKeyDown(event);
    assert.equal(event.defaultPrevented, false);
  }
  assert.deepEqual(view.choices, []);
  assert.equal(closed, 0);
  assert.equal(row(list.data[0])['aria-checked'], true);
  assert.equal(row(list.data[1])['aria-checked'], false);

  // Model a later cell appearing after a virtualized list scroll.
  const lastRow = row(list.data.at(-1));
  assert.equal(lastRow.tabIndex, 0);
  assert.equal(lastRow.accessibilityLabel, 'Market Branch 23');
  const last = makeTarget(lastRow);
  actions.push(last);
  list.onKeyDown(key('ArrowDown', group, second));
  assert.equal(doc.activeElement, last);
  assert.deepEqual(view.choices, []);
  keyboard.activateChoiceWithSpace(key(' ', group, last));
  assert.deepEqual(view.choices, [{ id: 'market-23', name: 'Market Branch 23' }]);
  assert.equal(closed, 1);
});

test('compact merchant actions have distinct names, focus indicators and room to wrap at large text sizes', () => {
  const name = 'The Independent Neighborhood Grocers Cooperative';
  for (const platform of ['ios', 'android', 'web']) {
    const view = picker(platform);
    const props = { merchants: [{ id: 'grocery', name }], selectedId: null };
    view.render(props).search('Neighborhood Grocers');
    const { input, cancel, clear, clearSearch, list, create, find } = view.render(props);
    const row = list.renderItem({ item: list.data[0] });
    assert.equal(input.accessibilityLabel, 'Search or create a merchant');
    assert.match(input.className, /min-h-11 min-w-0/);
    assert.equal(input.autoFocus, false);
    assert.equal(clear.accessibilityState.selected, true);
    assert.equal(row.props.accessibilityLabel, name);
    assert.equal(row.props.tabIndex, platform === 'web' ? 0 : undefined);
    assert.equal(create.accessibilityLabel, 'Create merchant Neighborhood Grocers');
    for (const action of [cancel, clear, clearSearch, row.props, create]) {
      assert.match(action.className, /focus-visible:ring-2/);
    }
    for (const text of [find(row, 'Text', { children: name }), find(create.children, 'Text', { children: 'Neighborhood Grocers' })]) {
      assert.equal(text.numberOfLines, undefined);
      assert.match(text.className, /overflow-wrap:anywhere/);
    }
    clearSearch.onPress();
    assert.deepEqual(view.focus, ['search']);
  }
  assert.equal(picker('web', 1024).render().input.autoFocus, true);
});
