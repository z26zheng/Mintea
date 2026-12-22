import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { isManualAccountCurrency, manualAccountContribution, parseManualAccountAmount, reviewAccountEdits } from '../packages/core/src/domain/manualAccounts.ts';

import { formatMoney } from '../packages/core/src/domain/money.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';

const entryModule = new URL('../apps/mintea/lib/manualAccountEntry.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === entryModule && specifier === './formKeyboard' ? './formKeyboard.ts' : specifier, context);
} });
const { accountTypeColumns, normalizeOpeningBalance } = await import(entryModule);
hooks.deregister();

test('account type rows stay balanced on desktop, phone and larger type', () => {
  for (const [width, scale, expected] of [[628, 1, 3], [480, 1, 3], [308, 1, 2], [246, 1, 2],
    [225, 1, 1], [308, 1.5, 1], [540, 1.6, 2], [0, 1, 1]]) {
    assert.equal(accountTypeColumns(width, scale), expected);
  }
});

test('accepts phone decimal commas and preserves whole-amount grouping', () => {
  for (const [input, cents] of [[' 12,5 ', 1250], ['12,34', 1234], [',25', 25], ['1,234', 123400],
    ['1,234.50', 123450], ['0', 0], ['0,00', 0], ['−0,01', -1], ['-2,50', -250], ['−1,234.56', -123456]]) {
    assert.equal(parseManualAccountAmount(normalizeOpeningBalance(input)), cents);
  }
});

test('does not guess at unsupported separators or turn empty balances into zero', () => {
  for (const input of ['', ' ', '1,,0', '1.234,50', '1,23.45', '−-12,34', '1-2,00']) {
    assert.equal(parseManualAccountAmount(normalizeOpeningBalance(input)), null);
  }
});

const review = (name, balance) => reviewAccountEdits({ name: 'Bayside', balance: '-20.25' }, name, normalizeOpeningBalance(balance));

test('formatting-only edits leave the account unmodified and omit balances from rename requests', () => {
  for (const amount of ['-20.25', ' -020,25 ', '−20,25']) {
    assert.deepEqual(review(' Bayside ', amount), {
      dirty: false, invalidName: false, invalidBalance: false, changes: {},
    });
    assert.deepEqual(review(' Savings ', amount).changes, { name: 'Savings' });
  }
  assert.deepEqual(reviewAccountEdits({ name: 'Linked account', balance: '' }, 'Other name', ''), {
    dirty: true, invalidName: false, invalidBalance: false, changes: { name: 'Other name' },
  });
  assert.deepEqual(review('Bayside', '0').changes, { balanceCents: 0 });
  assert.deepEqual(review('Bay', '−20,26').changes, { name: 'Bay', balanceCents: -2026 });
});

test('a blank, unsafe or unfinished amount still protects an unsaved account draft', () => {
  for (const amount of ['', '  ', '-', '12.345', '90071992547409.92']) {
    assert.deepEqual(review('Bayside', amount), {
      dirty: true, invalidName: false, invalidBalance: true, changes: {},
    });
  }
  assert.deepEqual(review('   ', '-20,25'), { dirty: true, invalidName: true, invalidBalance: false, changes: {} });
});

test('native balances reject ambiguous grouping and preserve decimal-keyboard cents', () => {
  const parse = (value, platform, locale) => parseManualAccountAmount(normalizeOpeningBalance(value, platform, locale));
  for (const platform of ['ios', 'android']) {
    assert.equal(parse('1,234', platform, 'fr-FR'), null);
    assert.equal(parse('−1,23', platform, 'fr-FR'), -123);
    assert.equal(parse('12,', platform, 'fr-FR'), 1200);
    assert.equal(parse('90071992547409,91', platform, 'fr-FR'), Number.MAX_SAFE_INTEGER);
    assert.equal(parse('90071992547409,92', platform, 'fr-FR'), null);
    assert.equal(parse('1,234', platform, 'en-US'), 123400);
  }
  assert.equal(parse('1,234', 'web', 'fr-FR'), 123400);
  assert.deepEqual(reviewAccountEdits({ name: 'Bayside', balance: '10.00' }, 'Bay',
    normalizeOpeningBalance('1,234', 'ios', 'fr-FR')), {
    dirty: true, invalidName: false, invalidBalance: true, changes: { name: 'Bay' },
  });
});

function load(file, modules) {
  const source = readFileSync(new URL(`../apps/mintea/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  return exports;
}

function accountEntry(platform) {
  const virtual = (type, props) => ({ type, props });
  const profile = { data: { id: 'viewer', household_id: 'home' }, isSuccess: true, isPaused: false };
  const defaultCurrency = { data: 'USD', isPaused: false };
  const writes = [];
  const retries = [];
  const options = [];
  const slots = [];
  const effects = [];
  const focus = [];
  let draftExit;
  let mutation;
  let pending = false;
  let completed = false;
  let taken = false;
  let dismissed = 0;
  let slot = 0;
  const noop = () => {};
  const hosts = new Proxy({}, { get: (_, name) => name });
  const { default: Route } = load('app/account/new.tsx', {
    react: {
      useState(initial) {
        const index = slot++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
      },
      useRef(initial) { return slots[slot++] ??= { current: initial }; },
      useEffect: (effect) => effects.push(effect),
    },
    'react/jsx-runtime': { jsx: virtual, jsxs: virtual, Fragment: 'Fragment' },
    'react-native': {
      AccessibilityInfo: { sendAccessibilityEvent: (target) => focus.push(target.name) }, Keyboard: { dismiss: noop }, Platform: { OS: platform },
      Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
      useWindowDimensions: () => ({ fontScale: 1 }),
    },
    'expo-router': { useIsFocused: () => true, useRouter: () => ({}) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: noop }),
      useQuery: (query) => {
        const key = query.queryKey[0];
        options.push(query);
        return { ...(key === 'profile' ? profile : defaultCurrency), refetch: () => retries.push(key) };
      },
      useMutation: (callbacks) => {
        mutation = callbacks;
        return { isPending: pending, mutate: (input) => { writes.push(input); pending = true; } };
      },
    },
    '@mintea/core': { formatMoney, isManualAccountCurrency, manualAccountContribution, parseManualAccountAmount,
      profileQuery: () => ({ queryKey: ['profile'] }) },
    '../../components/ManualCurrencyPicker': hosts,
    '../../components/RequireAuth': hosts,
    '../../components/family/NewAccountAudience': { useNewAccountAudience: (_client, _profile, visibility) =>
      visibility === 'family' ? { expectedReaders: ['member'] } : {} },
    '../../components/ui': hosts,
    '../../components/useDraftExit': { useDraftExit: (input) => { draftExit = input; return {}; } },
    '../../lib/accountAccessBoundary': { useAccountFormReceipt: () => ({ completed,
      finish: () => { completed = true; }, take: () => { if (taken) return false; taken = true; return true; },
    }) },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'viewer' } } }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/choiceKeyboard': {},
    '../../lib/formKeyboard': formKeyboard,
    '../../lib/manualAccountEntry': { accountTypeColumns, normalizeOpeningBalance },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useDismiss': { useDismiss: () => () => { dismissed++; } },
  });
  function render() {
    slot = 0;
    options.length = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      if (node.props.selectedRef) node.props.selectedRef.current = { name: 'visibility', focus: () => focus.push('visibility') };
      nodes.push(node);
      visit(node.props.children);
    }
    visit(Route());
    effects.splice(0).forEach((effect) => effect());
    return (label) => nodes.find(({ type, props }) => [props.label, props.accessibilityLabel, props.children, type].includes(label) ||
      props.options?.some((option) => option.label === label))?.props;
  }
  return {
    defaultCurrency, options, profile, render, retries, writes, focus,
    get dirty() { return draftExit.dirty; }, get dismissed() { return dismissed; },
    reject(error) { mutation.onError(error, writes.at(-1)); pending = false; mutation.onSettled(); },
    complete() { mutation.onSuccess(); pending = false; mutation.onSettled(); },
  };
}

for (const platform of ['web', 'ios', 'android']) {
  test(`${platform} keeps each opening balance with its original currency`, () => {
    const entry = accountEntry(platform);
    let screen = entry.render();
    screen('Account name').onChangeText('My cash');
    screen('Balance held (USD)').onChangeText('1032.17');
    entry.render()('SegmentedControl').onChange('reverse');
    entry.defaultCurrency.data = 'EUR';
    screen = entry.render();
    assert.equal(screen('Overdrawn balance (USD)').value, '1032.17');
    assert.equal(screen('ManualCurrencyPicker').household, 'EUR');

    screen('ManualCurrencyPicker').onSelect('CAD');
    screen = entry.render();
    assert.equal(screen('Balance held (CAD)').value, '');
    assert.match(screen('Balance held (CAD)').description, /other currencies are kept/);
    screen('Balance held (CAD)').onChangeText('35,12');
    entry.render()('SegmentedControl').onChange('usual');
    entry.render()('ManualCurrencyPicker').onSelect('USD');
    screen = entry.render();
    assert.equal(screen('Overdrawn balance (USD)').value, '1032.17');
    assert.ok(screen(formatMoney(-103217, { currency: 'USD' })));
    screen('Overdrawn balance (USD)').onSubmitEditing();
    assert.deepEqual(entry.focus, ['visibility']);
    assert.deepEqual(entry.writes, []);
    entry.render()('ManualCurrencyPicker').onSelect('CAD');
    screen = entry.render();
    assert.equal(screen('Balance held (CAD)').value, '35,12');
    screen('ManualCurrencyPicker').onSelect('USD');
    screen = entry.render();
    screen('Add account').onPress();
    assert.equal(entry.writes.length, 1);
    assert.deepEqual(entry.writes.map(({ currency, expectedDefaultCurrency, balanceCents }) =>
      ({ currency, expectedDefaultCurrency, balanceCents })), [{ currency: 'USD', expectedDefaultCurrency: 'EUR', balanceCents: -103217 }]);
  });
}

test('a paused setup offers the correct retry and preserves the opening balance and direction', () => {
  const entry = accountEntry('ios');
  const form = entry.render();
  form('Account name').onChangeText('My cash');
  form('Balance held (USD)').onChangeText('50');
  form('SegmentedControl').onChange('reverse');
  entry.render()('Cash or bank').onPress();
  entry.defaultCurrency.isPaused = true;
  const waitingForCurrency = entry.render();
  assert.equal(waitingForCurrency('Overdrawn balance (USD)').value, '50');
  assert.equal(waitingForCurrency('Add account').disabled, true);
  waitingForCurrency('Add account').onPress();
  assert.deepEqual(entry.writes, []);
  assert.match(waitingForCurrency('ErrorNotice').message, /Reconnect/);
  waitingForCurrency('ErrorNotice').onRetry();
  assert.deepEqual(entry.retries, ['manual-account-currency']);

  entry.defaultCurrency.isPaused = false;
  entry.profile.isPaused = true;
  const waitingForProfile = entry.render();
  assert.equal(entry.options.find(({ queryKey }) => queryKey[0] === 'manual-account-currency').enabled, false);
  waitingForProfile('ErrorNotice').onRetry();
  assert.deepEqual(entry.retries, ['manual-account-currency', 'profile']);
  entry.profile.isPaused = false;
  const ready = entry.render();
  assert.equal(ready('Add account').disabled, false);
  ready('Add account').onPress();
  assert.equal(entry.writes[0].balanceCents, -5000);
});

test('changing the account type resets every direction while keeping amounts in their currencies', () => {
  const entry = accountEntry('web');
  entry.render()('Balance held (USD)').onChangeText('1032.17');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('ManualCurrencyPicker').onSelect('CAD');
  entry.render()('Balance held (CAD)').onChangeText('35.12');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('Credit card').onPress();
  assert.equal(entry.render()('Amount owed (CAD)').value, '35.12');
  entry.render()('ManualCurrencyPicker').onSelect('USD');
  const card = entry.render();
  assert.equal(card('Amount owed (USD)').value, '1032.17');
  assert.ok(card(formatMoney(-103217, { currency: 'USD' })));
  card('Cash or bank').onPress();
  assert.equal(entry.render()('Balance held (USD)').value, '1032.17');
});

test('a direction-only draft stays dirty across currencies without becoming a blank balance of zero', () => {
  const entry = accountEntry('web');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('ManualCurrencyPicker').onSelect('CAD');
  const cad = entry.render();
  assert.equal(cad('Balance held (CAD)').value, '');
  assert.equal(entry.dirty, true);
  cad('ManualCurrencyPicker').onSelect('USD');
  const usd = entry.render();
  assert.equal(usd('Overdrawn balance (USD)').value, '');
  usd('Overdrawn balance (USD)').onSubmitEditing();
  assert.deepEqual(entry.focus, []);
  assert.match(entry.render()('Overdrawn balance (USD)').error, /Enter 0 or a positive amount/);
  entry.render()('Balance held').onChange('usual');
  entry.render();
  assert.equal(entry.dirty, false);
  assert.deepEqual(entry.writes, []);
});

test('the reviewed visibility and signed balance survive errors and a successful save clears the draft guard', () => {
  const entry = accountEntry('web');
  const form = entry.render();
  form('Account name').onChangeText('My cash');
  form('Balance held (USD)').onChangeText('1032.17');
  entry.render()('Overdrawn balance').onChange('reverse');
  entry.render()('Overdrawn balance (USD)').onSubmitEditing();
  entry.render()('Family').onChange('family');
  entry.render()('Add account').onPress();
  const first = entry.writes[0];
  assert.deepEqual(first.expectedReaders, ['member']);
  assert.equal(first.visibility, 'family');
  assert.equal(first.balanceCents, -103217);

  entry.reject(new Error('Connection lost'));
  entry.render()('Add account').onPress();
  assert.deepEqual(entry.writes[1], first);
  entry.reject(Object.assign(new Error('Household currency changed'), { code: '22023' }));
  entry.defaultCurrency.data = 'EUR';
  const retry = entry.render();
  assert.equal(retry('Overdrawn balance (USD)').value, '1032.17');
  retry('Add account').onPress();
  assert.notEqual(entry.writes[2].requestId, first.requestId);
  assert.equal(entry.writes[2].balanceCents, -103217);
  assert.equal(entry.writes[2].expectedDefaultCurrency, 'EUR');

  entry.complete();
  const saved = entry.render();
  assert.equal(entry.dirty, false);
  assert.equal(entry.dismissed, 1);
  assert.equal(saved('Add account').disabled, true);
  saved('Add account').onPress();
  assert.equal(entry.writes.length, 3);
});
