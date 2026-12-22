import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import * as splits from '../packages/core/src/domain/splits.ts';
import * as presentation from '../apps/mintea/components/transactionPresentation.ts';
import * as keyboard from '../apps/mintea/lib/formKeyboard.ts';

const require = createRequire(import.meta.url);
const component = (path, imports) => {
  const source = readFileSync(new URL(`../apps/mintea/${path}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: path, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => imports[name] ??
    (name.startsWith('.') ? new Proxy({}, { get: (_, key) => key }) : require(name)), exports);
  return exports;
};

function hooks() {
  const slots = [];
  let index;
  let effects;
  function state(initial) {
    const slot = index++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
  }
  return {
    imports: { useState: state, useRef: (current) => state({ current })[0], useCallback: (fn) => fn,
      useEffect: (effect) => effects.push(effect), Activity: 'Activity' },
    render(renderComponent) {
      index = 0;
      effects = [];
      const element = renderComponent();
      effects.forEach((effect) => effect());
      return element;
    },
  };
}

function* elements(node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* elements(child);
  } else if (node?.props) {
    yield node;
    yield* elements(node.props.children);
  }
}

function find(tree, check) { return [...elements(tree)].find(check); }
function button(tree, label) { return find(tree, ({ type, props }) => type === 'Button' && props.label === label); }

test('a failed split refresh leaves Cancel reachable and preserves the reviewed amount', () => {
  const react = hooks();
  const parent = { id: 'original', updated_at: 'p1', has_splits: true, currency: 'USD', amount_cents: -300 };
  const result = { isSuccess: true, data: [
    { id: 'part-a', updated_at: 'a1', amount_cents: -100 },
    { id: 'part-b', updated_at: 'b1', amount_cents: -200 },
  ] };
  const queries = {
    useMutation: () => ({ mutate() {} }),
    useQueryClient: () => ({}),
    useQuery: ({ key }) => key === 'split' ? result : { isSuccess: true, data: [] },
  };
  const { TransactionSplitEditor } = component('components/TransactionSplitEditor.tsx', {
    react: react.imports,
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View', Pressable: 'Pressable' },
    '@tanstack/react-query': queries,
    '@mintea/core': { ...splits, transactionSplitsQuery: () => ({ key: 'split' }), categoryTreeQuery: () => ({ key: 'tree' }) },
    '../lib/auth': { useClient: () => ({}) },
    '../lib/formKeyboard': keyboard,
    './transactionPresentation': presentation,
  });
  const render = (record = parent) => react.render(() => TransactionSplitEditor({ parent: record, categoryById: new Map() }));
  button(render(), 'Edit split').props.onPress();
  const edited = render();
  assert.equal(button(edited, 'Save split').props.disabled, false);

  Object.assign(result, { isSuccess: false, isError: true });
  const failed = render({ ...parent, amount_cents: -600, updated_at: 'p2' });
  assert.equal(button(failed, 'Save split').props.disabled, true);
  assert.ok(find(failed, ({ props }) => props.children === 'Transaction total -$3.00'));
  assert.equal(button(failed, 'Cancel').props.disabled, undefined);
  button(failed, 'Cancel').props.onPress();
  assert.ok(find(render(), ({ type, props }) => type === 'ErrorNotice' && props.message === 'Could not load this split.'));
});

test('a rule revision stays fixed and a late completion cannot dismiss a new tag-source panel', async () => {
  const react = hooks();
  const account = { id: 'account', currency: 'USD', name: 'Card' };
  const rule = { id: 'rule', account_id: account.id, household_id: 'home', match_description: 'Card debit', updated_at: 'r1' };
  const data = {
    account: [account], rules: [rule], merchants: [], categories: [], tags: [], suggestions: [],
    source: { source_revision: 'source-revision', rule_id: null, household_id: 'home',
      account_name: 'Card', bank_description: 'Another debit' },
  };
  const refetch = async () => {};
  let focusEffect;
  let tagSource;
  let settings;
  const { default: Route } = component('app/rules/index.tsx', {
    react: react.imports,
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View', ScrollView: 'ScrollView' },
    'expo-router': {
      useLocalSearchParams: () => ({ tagSource }),
      useRouter: () => ({ setParams: (params) => { settings = params; tagSource = params.tagSource; } }),
      useFocusEffect: (effect) => { focusEffect = effect; },
      useIsFocused: () => true,
    },
    '@tanstack/react-query': {
      useMutation: () => ({ reset() {} }),
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useQuery: ({ queryKey: [key] }) => ({ data: data[key === 'transaction-rule-tag-source' ? 'source'
        : key === 'transaction-rule-suggestions' ? 'suggestions' : key], refetch, isSuccess: true, isFetchedAfterMount: true }),
    },
    '@mintea/core': {
      accountsQuery: () => ({ queryKey: ['account'] }), transactionRulesQuery: () => ({ queryKey: ['rules'] }),
      merchantsQuery: () => ({ queryKey: ['merchants'] }), categoriesQuery: () => ({ queryKey: ['categories'] }),
      tagsQuery: () => ({ queryKey: ['tags'] }), queryKeys: { transactionRules: ['rules'] },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/formKeyboard': keyboard,
  });
  const screen = Route().props.children.type;
  const render = () => react.render(screen);
  render();
  focusEffect();
  await Promise.resolve();
  await Promise.resolve();
  const card = find(render(), ({ type }) => type === 'TransactionRuleCard');
  card.props.onEditConditions();
  const dialog = () => find(render(), ({ type }) => type?.name === 'RulePanelDialog');
  const prior = dialog();
  assert.equal(prior.props.open.rule.updated_at, 'r1');
  data.rules = [{ ...rule, updated_at: 'r2' }];
  assert.equal(dialog().props.stale, true);
  assert.equal(dialog().props.open.rule.updated_at, 'r1');

  tagSource = 'new-entry';
  render();
  assert.equal(dialog().props.open.section, 'new');
  prior.props.onSaved('Saved');
  assert.equal(dialog().props.open.source.transactionId, 'new-entry');
  assert.equal(settings, undefined);
});
