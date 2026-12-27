import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as categoryGroups from '../packages/core/src/domain/categoryGroups.ts';

const route = new URL('../apps/mintea/app/categories/index.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(route, 'utf8'), {
  fileName: route.pathname,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const node = (type, props) => ({ type, props });
const elements = (...names) => Object.fromEntries(names.map((name) => [name, name]));

function screen() {
  const state = [];
  let position = 0;
  const groups = Array.from({ length: 30 }, (_, index) =>
    ({ id: String(index), name: `Group ${index + 1}`, type: 'expense', display_order: index, categories: [] }));
  groups[0].categories.push({ id: 'first', name: 'Existing', system_key: null });
  function useState(initial) {
    const slot = position++;
    if (!(slot in state)) state[slot] = initial;
    return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
  }
  const modules = {
    react: { useState, useRef: (current) => useState({ current })[0] },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': elements('Pressable', 'ScrollView', 'Text', 'TextInput', 'View'),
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
