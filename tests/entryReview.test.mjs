import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import * as splits from '../packages/core/src/domain/splits.ts';
import * as manualAccounts from '../packages/core/src/domain/manualAccounts.ts';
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

function splitEditor(parent, parts = []) {
  const react = hooks();
  const result = { isSuccess: true, data: parts };
  const requests = [];
  const queries = {
    onlineManager: { isOnline: () => true },
    useMutation: () => ({ mutate: (request) => requests.push(request) }),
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
  return { result, requests, render: (record = parent) =>
    react.render(() => TransactionSplitEditor({ parent: record, categoryById: new Map() })) };
}

function splitFields(tree) {
  return [...elements(tree)].filter(({ type }) => type === 'Field').map(({ props }) => props);
}

function changeSplitMode(tree, mode) {
  find(tree, ({ type }) => type === 'SegmentedControl').props.onChange(mode);
}

test('a cash expense keeps its allocation when changing the split entry mode', () => {
  const parent = { id: 'cash-expense', updated_at: 'p1', currency: 'USD', amount_cents: -1200, category_id: 'groceries' };
  const { render, requests } = splitEditor(parent);
  button(render(), 'Add split').props.onPress();
  const [firstAmount, secondAmount] = splitFields(render());
  firstAmount.onChangeText('9.00');
  secondAmount.onChangeText('3.00');
  changeSplitMode(render(), 'percent');
  const percentages = splitFields(render());
  assert.deepEqual(percentages.map(({ value }) => value), ['75.00', '25.00']);

  percentages[0].onChangeText('66.75');
  percentages[1].onChangeText('33.25');
  changeSplitMode(render(), 'amount');
  assert.deepEqual(splitFields(render()).map(({ value }) => value), ['8.01', '3.99']);
  const save = button(render(), 'Save split').props;
  assert.equal(save.disabled, false);
  save.onPress();
  assert.deepEqual(requests, [{ parent, children: [], parts: [
    { id: undefined, amountCents: -801, categoryId: 'groceries', description: undefined },
    { id: undefined, amountCents: -399, categoryId: 'groceries', description: undefined },
  ] }]);
});

test('switching to percentages cannot silently replace offsets or round the saved allocation', () => {
  for (const [parts, amounts] of [[[-1400, 200], ['14.00', '-2.00']], [[-9999, -10001], ['99.99', '100.01']]]) {
    const parent = { id: 'cash-expense', updated_at: 'p1', has_splits: true, currency: 'USD', amount_cents: parts[0] + parts[1] };
    const children = parts.map((amount_cents, index) => ({ id: `part-${index}`, updated_at: 'a1', amount_cents }));
    const { render, requests } = splitEditor(parent, children);
    button(render(), 'Edit split').props.onPress();
    changeSplitMode(render(), 'percent');
    const percentageDraft = render();
    assert.deepEqual(splitFields(percentageDraft).map(({ value }) => value), ['', '']);
    assert.ok(find(percentageDraft, ({ type, props }) => type === 'ErrorNotice' && props.message.includes('Switch back to Amount')));
    const save = button(percentageDraft, 'Save split').props;
    assert.equal(save.disabled, true);
    save.onPress();
    assert.deepEqual(requests, []);

    changeSplitMode(percentageDraft, 'amount');
    assert.deepEqual(splitFields(render()).map(({ value }) => value), amounts);
    assert.equal(button(render(), 'Save split').props.disabled, false);
  }
});

for (const scenario of [
  { from: 'amount', to: 'percent', typed: '-2,00', original: ['-2,00', '6.00'], alternate: ['50.00', '50.00'],
    accept: 'Use these percentages' },
  { from: 'percent', to: 'amount', typed: '75', original: ['75', '50.00'], alternate: ['6.00', '6.00'],
    accept: 'Use these amounts' },
]) {
  test(`an unfinished ${scenario.from} split keeps its fields and requires a choice before using the other mode`, () => {
    const parent = { id: 'cash-expense', updated_at: 'p1', currency: 'USD', amount_cents: -1200 };
    const { render, requests } = splitEditor(parent);
    button(render(), 'Add split').props.onPress();
    changeSplitMode(render(), 'percent');
    changeSplitMode(render(), scenario.from);
    splitFields(render())[0].onChangeText(scenario.typed);
    assert.equal(button(render(), 'Save split').props.disabled, true);

    changeSplitMode(render(), scenario.to);
    const alternate = render();
    assert.deepEqual(splitFields(alternate).map(({ value }) => value), scenario.alternate);
    const save = button(alternate, 'Save split').props;
    assert.equal(save.disabled, true);
    save.onPress();
    assert.deepEqual(requests, []);

    changeSplitMode(alternate, scenario.from);
    assert.deepEqual(splitFields(render()).map(({ value }) => value), scenario.original);
    assert.equal(button(render(), 'Save split').props.disabled, true);

    changeSplitMode(render(), scenario.to);
    button(render(), scenario.accept).props.onPress();
    const confirmed = button(render(), 'Save split').props;
    assert.equal(confirmed.disabled, false);
    confirmed.onPress();
    assert.deepEqual(requests[0].parts.map(({ amountCents }) => amountCents), [-600, -600]);
  });
}

test('a two-cent split retains the exact entered percentages when both modes assign the same cents', () => {
  const parent = { id: 'cash-expense', updated_at: 'p1', currency: 'USD', amount_cents: -2 };
  const { render, requests } = splitEditor(parent);
  button(render(), 'Add split').props.onPress();
  changeSplitMode(render(), 'percent');
  const [firstShare, secondShare] = splitFields(render());
  firstShare.onChangeText('60');
  secondShare.onChangeText('40,0');
  changeSplitMode(render(), 'amount');
  assert.deepEqual(splitFields(render()).map(({ value }) => value), ['0.01', '0.01']);
  changeSplitMode(render(), 'percent');
  assert.deepEqual(splitFields(render()).map(({ value }) => value), ['60', '40,0']);
  const save = button(render(), 'Save split').props;
  assert.equal(save.disabled, false);
  save.onPress();
  assert.deepEqual(requests[0].parts.map(({ amountCents }) => amountCents), [-1, -1]);
});

test('a failed split refresh leaves Cancel reachable and preserves the reviewed amount', () => {
  const parent = { id: 'original', updated_at: 'p1', has_splits: true, currency: 'USD', amount_cents: -300 };
  const { render, result } = splitEditor(parent, [
    { id: 'part-a', updated_at: 'a1', amount_cents: -100 },
    { id: 'part-b', updated_at: 'b1', amount_cents: -200 },
  ]);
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

test('manual rule settings verify the account currency while linked rules allow other currencies', () => {
  function settings(manual, currency, previous) {
    const react = hooks();
    const requests = [];
    const { RuleSettingsPanel } = component('components/RuleReview.tsx', {
      react: react.imports,
      'react-native': { Text: 'Text', View: 'View' },
      '@tanstack/react-query': { useMutation: () => ({ mutate: (values) => requests.push(values) }) },
      '@mintea/core': manualAccounts,
      '../lib/auth': { useClient: () => ({}) },
      '../lib/theme': { useTheme: () => ({ colors: {} }) },
      '../lib/formKeyboard': keyboard,
    });
    const rule = { manual_account_only: manual, match_currency: previous, match_min_cents: null,
      match_max_cents: null, match_direction: 'outflow', flag_for_review: true };
    const render = () => react.render(() => RuleSettingsPanel({ rule, currency, disabled: false, onBusyChange() {} }));
    return { render, requests, fields: () => splitFields(render()), save: () => button(render(), 'Save settings').props };
  }
  const manual = settings(true, 'USD', 'USD');
  assert.deepEqual(manual.fields().map((field) => field.label), ['Minimum (USD)', 'Maximum (USD)']);
  assert.equal(manual.save().disabled, true);
  manual.fields()[0].onChangeText('12.50');
  manual.save().onPress();
  assert.deepEqual(manual.requests, [{ direction: 'outflow', currency: 'USD', minimum: 1250, maximum: null, flagForReview: true }]);

  const unknown = settings(true, undefined, 'USD');
  assert.equal(unknown.save().disabled, true);
  unknown.save().onPress();
  assert.deepEqual(unknown.requests, []);
  const repair = settings(true, 'CAD', 'USD');
  assert.ok(find(repair.render(), ({ props }) => String(props.children).includes('converted from USD')));
  repair.save().onPress();
  assert.equal(repair.requests[0].currency, 'CAD');
  const linked = settings(false, 'USD', 'USD');
  linked.fields()[0].onChangeText('eur');
  linked.save().onPress();
  assert.equal(linked.requests[0].currency, 'EUR');
});

async function ruleReview({ manual = false } = {}) {
  const react = hooks();
  const account = { id: 'account', currency: 'USD', name: 'Card', owner_user_id: 'reader', is_manual: manual, visibility: 'private' };
  const rule = { id: 'rule', account_id: account.id, household_id: 'home', match_description: 'Card debit', updated_at: 'r1',
    manual_account_only: manual };
  const data = {
    account: [account], rules: [rule], merchants: [], categories: [], tags: [], suggestions: [],
    source: { source_revision: 'source-revision', rule_id: null, household_id: 'home',
      account_name: 'Card', bank_description: 'Another debit' },
  };
  const refetch = async () => {};
  let focusEffect;
  let tagSource;
  let settings;
  let current = true;
  const changes = [];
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
      useMutation: () => ({ reset() {}, mutate: (request) => changes.push(request) }),
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useQuery: ({ queryKey: [key] }) => ({ data: data[key === 'transaction-rule-tag-source' ? 'source'
        : key === 'transaction-rule-suggestions' ? 'suggestions' : key], refetch, isSuccess: true, isFetchedAfterMount: true }),
    },
    '@mintea/core': {
      accountsQuery: () => ({ queryKey: ['account'] }), transactionRulesQuery: () => ({ queryKey: ['rules'] }),
      merchantsQuery: () => ({ queryKey: ['merchants'] }), categoriesQuery: () => ({ queryKey: ['categories'] }),
      tagsQuery: () => ({ queryKey: ['tags'] }), queryKeys: { transactionRules: ['rules'] },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } }, isCurrentSession: () => current }) },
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
  const card = () => find(render(), ({ type }) => type === 'TransactionRuleCard');
  const dialog = () => find(render(), ({ type }) => type?.name === 'RulePanelDialog');
  return { card, dialog, rule, data, changes, setTagSource: (id) => { tagSource = id; render(); },
    settings: () => settings, endSession: () => { current = false; } };
}

test('a rule revision stays fixed and a late completion cannot dismiss a new tag-source panel', async () => {
  const { card, dialog, data, rule, setTagSource, settings } = await ruleReview();
  card().props.onEditConditions();
  const prior = dialog();
  assert.equal(prior.props.open.rule.updated_at, 'r1');
  data.rules = [{ ...rule, updated_at: 'r2' }];
  assert.equal(dialog().props.stale, true);
  assert.equal(dialog().props.open.rule.updated_at, 'r1');

  setTagSource('new-entry');
  assert.equal(dialog().props.open.section, 'new');
  prior.props.onSaved('Saved');
  assert.equal(dialog().props.open.source.transactionId, 'new-entry');
  assert.equal(settings(), undefined);
});

test('a session switch blocks already rendered controls for a private manual rule', async () => {
  const { card, dialog, changes, endSession } = await ruleReview({ manual: true });
  const controls = card().props;
  assert.equal(controls.busy, false);
  controls.onToggle(true);
  assert.equal(changes.length, 1);
  controls.onRequestDelete();
  const confirmation = dialog().props;
  assert.equal(confirmation.verified, true);
  endSession();
  controls.onToggle(false);
  confirmation.onDelete();
  assert.equal(changes.length, 1);
  assert.equal(dialog().props.verified, false);
});
