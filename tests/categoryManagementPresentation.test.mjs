import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as segmentStyles from '../apps/mintea/lib/segmentStyles.ts';
import * as managementStyles from '../apps/mintea/lib/managementStyles.ts';
import { editorRows } from '../apps/mintea/lib/editorRows.ts';
import { moveInlineRadio } from '../apps/mintea/lib/choiceKeyboard.ts';
import * as categoryGroups from '../packages/core/src/domain/categoryGroups.ts';

const route = new URL('../apps/mintea/app/categories/index.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(route, 'utf8'), {
  fileName: route.pathname,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const node = (type, props) => ({ type, props });
const elements = (...names) => Object.fromEntries(names.map((name) => [name, name]));

function screen(os = 'web', groupCount = 30, extraCategories = 0) {
  const state = [];
  let position = 0;
  const groups = Array.from({ length: groupCount }, (_, index) =>
    ({ id: String(index), name: `Group ${index + 1}`, type: 'expense', display_order: index, categories: [] }));
  groups[0].categories.push({ id: 'first', name: 'Existing', system_key: null });
  for (let i = 1; i <= extraCategories; i++) {
    groups[0].categories.push({ id: 'extra-' + i, name: 'Item ' + i, system_key: null });
  }
  function useState(initial) {
    const slot = position++;
    if (!(slot in state)) state[slot] = initial;
    return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
  }
  const modules = {
    react: { useState, useRef: (current) => useState({ current })[0] },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { ...elements('Pressable', 'ScrollView', 'Text', 'TextInput', 'View'), Platform: { OS: os } },
    '../../lib/segmentStyles': segmentStyles,
    '../../lib/managementStyles': managementStyles,
    '../../lib/editorRows': { editorRows },
    '../../lib/choiceKeyboard': { moveInlineRadio },
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    '@tanstack/react-query': {
      useQuery: (data) => ({ data }),
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: (options) => ({
        async mutate(variables) {
          const started = options.onMutate?.();
          const result = await options.mutationFn(variables);
          await options.onSuccess(result, variables, started);
        },
      }),
    },
    '@mintea/core': {
      ...categoryGroups,
      categoryTreeQuery: () => groups,
      profileQuery: () => ({ household_id: 'household' }),
      createCategoryGroup: async (_client, input) => {
        const group = { id: 'new-group', name: input.name, type: input.type, display_order: input.displayOrder, categories: [] };
        groups.push(group);
        return group;
      },
      createCategory: async (_client, input) => {
        const entry = { id: 'new-category', name: input.name, system_key: null };
        groups.find(({ id }) => id === input.groupId).categories.push(entry);
        return entry;
      },
    },
    '../../lib/auth': { useClient: () => ({}) },
    '../../components/ui': elements('Button', 'Card', 'Divider', 'ErrorNotice', 'Field', 'IconBadge', 'IconButton', 'Loading', 'ModalHeader', 'Screen'),
    '../../components/Switch': elements('Switch'),
    '../../components/RequireAuth': elements('RequireAuth'),
    '../../components/LedgerActionDialog': elements('LedgerActionChoice', 'LedgerActionDialog'),
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);

  return function render() {
    position = 0;
    const nodes = [];
    const text = [];
    function visit(value) {
      if (Array.isArray(value)) return value.forEach(visit);
      if (typeof value === 'string') { text.push(value); return; }
      if (!value?.props) return;
      if (typeof value.type === 'function') return visit(value.type(value.props));
      nodes.push(value);
      visit(value.props.children);
    }
    visit(exports.default());
    const index = (label) => nodes.findIndex(({ props }) => (props.label ?? props.accessibilityLabel) === label);
    return { find: (label) => nodes[index(label)]?.props, index, text: text.join(' ') };
  };
}

test('New group is reachable before the list and new items stay visible when created from a search', async () => {
  const render = screen();
  const searchLabel = 'Search categories and groups';
  const original = render();
  assert.ok(original.index('New group') < original.index('Edit group Group 1'));
  original.find(searchLabel).onChangeText('Existing');
  render().find('Add category to Group 1').onPress();
  render().find('New category in Group 1').onChangeText('New expense');
  await render().find('Save category in Group 1').onPress();
  assert.equal(render().find(searchLabel).value, 'New expense');
  assert.ok(render().find('Edit New expense'));
  assert.match(render().text, /Added New expense/);

  render().find('New group').onPress();
  render().find('New group name').onChangeText('New budget group');
  assert.ok(render().index('New group name') < render().index('Edit group Group 1'));
  await render().find('Add group').onPress();
  assert.equal(render().find(searchLabel).value, 'New budget group');
  assert.ok(render().find('Edit group New budget group'));
  render().find(searchLabel).accessory.props.onPress();
  assert.equal(render().find(searchLabel).value, '');
  assert.ok(render().find('Edit group Group 30'));
});

test('clearing a search keeps an off-page draft visible until the user cancels it', () => {
  const render = screen('web', 1, 30);
  const search = 'Search categories and groups';
  assert.equal(render().find('Edit Item 30'), undefined);
  render().find(search).onChangeText('Item 30');
  render().find('Edit Item 30').onPress();
  render().find('Name for Item 30').onChangeText('Revised name');
  render().find(search).accessory.props.onPress();
  const expanded = render();
  assert.equal(expanded.find('Name for Item 30').value, 'Revised name');
  assert.ok(expanded.index('Name for Item 30') < expanded.index('Edit Existing'));
  assert.ok(expanded.find('Show more in Group 1'));
  expanded.find('Cancel editing Item 30').onPress();
  assert.equal(render().find('Edit Item 30'), undefined);
  render().find('Show more in Group 1').onPress();
  assert.ok(render().find('Edit Item 30'));
});

test('the editor only retains a row from the current list, once, without changing the original order', () => {
  const rows = [{ id: 'first' }, { id: 'next' }, { id: 'last' }];
  assert.deepEqual(editorRows(rows, 2, 'first'), rows.slice(0, 2));
  assert.deepEqual(editorRows(rows, 2, 'removed'), rows.slice(0, 2));
  assert.deepEqual(editorRows(rows, 2, 'last'), [rows[2], rows[0], rows[1]]);
  assert.deepEqual(editorRows(rows, 3, 'last'), rows);
  assert.deepEqual(rows.map(row => row.id), ['first', 'next', 'last']);
});

test('category type follows one web Tab stop and native choices have an adequate touch area', () => {
  const render = screen();
  render().find('New group').onPress();
  const group = () => render().find('New group reporting type');
  assert.equal(group().onKeyDown, moveInlineRadio);
  const selected = () => group().children.filter(({ props }) => props.tabIndex === 0);
  assert.deepEqual(selected().map(({ props }) => props.accessibilityLabel), ['Spending']);
  render().find('Income').onPress();
  assert.equal(render().find('Spending')['aria-checked'], false);
  assert.equal(render().find('Income')['aria-checked'], true);
  assert.deepEqual(selected().map(({ props }) => props.accessibilityLabel), ['Income']);
  const ios = screen('ios');
  ios().find('New group').onPress();
  const native = ios().find('New group reporting type');
  assert.equal(native.onKeyDown, undefined);
  for (const { props } of native.children) {
    assert.equal(props.tabIndex, undefined);
    assert.match(props.className, /ios:min-h-\[44px\]/);
    assert.match(props.className, /android:min-h-\[48px\]/);
  }
});

test('focusing the first move destination never chooses where to send existing categories', () => {
  const render = screen();
  render().find('Edit group Group 1').onPress();
  render().find('Delete Group 1').onPress();
  const choices = () => render().find('Destination group').children.map(({ props }) => props);
  assert.ok(choices().every((option) => !option['aria-checked']));
  assert.equal(choices().filter((option) => option.tabIndex === 0).length, 1);
  assert.equal(choices()[0].tabIndex, 0);
  assert.equal(render().find('Delete group').disabled, true);
  choices()[1].onPress();
  assert.equal(choices()[1]['aria-checked'], true);
  assert.equal(choices()[1].tabIndex, 0);
  assert.equal(choices()[0].tabIndex, -1);
  assert.equal(render().find('Delete group').disabled, false);
});

test('the last populated group explains how to keep its categories', () => {
  const render = screen('web', 1);
  render().find('Edit group Group 1').onPress();
  render().find('Delete Group 1').onPress();
  assert.equal(render().find('Destination group'), undefined);
  assert.match(render().text, /Create another group first/);
  assert.equal(render().find('Delete group').disabled, true);
});

test('duplicate reporting names explain the problem on their own field', () => {
  const render = screen();
  render().find('New group').onPress();
  render().find('New group name').onChangeText('Group 2');
  assert.match(render().find('New group name').error, /Group 2/);
  assert.equal(render().find('Add group').disabled, true);
  render().find('New group name').onChangeText('Utilities');
  assert.equal(render().find('New group name').error, undefined);
  assert.equal(render().find('Add group').disabled, false);
});
