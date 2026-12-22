import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const file = new URL('../apps/mintea/components/SmartTransactions.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function picker(platform = 'ios') {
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
      TextInput: 'TextInput', useWindowDimensions: () => ({ width: 390, height: 700 }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './PickerModal': { PickerModal: 'PickerModal', usePickerReturnFocus: () => restoreFocus },
    './Switch': {},
    './ui': { ErrorNotice: 'ErrorNotice', Divider: 'Divider' },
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
      return {
        list,
        search: find(tree, 'TextInput').onChangeText,
        clearSearch: find(tree, 'Pressable', { accessibilityLabel: 'Clear merchant search' }),
        dismiss: tree.props.onDismiss,
        create: find(list.ListHeaderComponent, 'Pressable', { testID: 'merchant-picker-create' }),
        clear: find(list.ListHeaderComponent, 'Pressable', { accessibilityRole: 'radio' }),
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
