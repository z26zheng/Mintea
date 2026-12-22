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
      useEffect: noop,
    },
    'react/jsx-runtime': { jsx: virtual, jsxs: virtual, Fragment: 'Fragment' },
    'react-native': {
      AccessibilityInfo: { sendAccessibilityEvent: noop }, Keyboard: { dismiss: noop }, Platform: { OS: platform },
      Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
      useWindowDimensions: () => ({ fontScale: 1 }),
    },
    'expo-router': { useIsFocused: () => true, useRouter: () => ({}) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '@tanstack/react-query': {
      useQueryClient: () => ({}),
      useQuery: (query) => {
        const key = query.queryKey[0];
        options.push(query);
        return { ...(key === 'profile' ? profile : defaultCurrency), refetch: () => retries.push(key) };
      },
      useMutation: () => ({ mutate: (input) => writes.push(input) }),
    },
    '@mintea/core': { formatMoney, isManualAccountCurrency, manualAccountContribution, parseManualAccountAmount,
      profileQuery: () => ({ queryKey: ['profile'] }) },
    '../../components/ManualCurrencyPicker': hosts,
    '../../components/RequireAuth': hosts,
    '../../components/family/NewAccountAudience': { useNewAccountAudience: () => ({}) },
    '../../components/ui': hosts,
    '../../components/useDraftExit': { useDraftExit: () => ({}) },
    '../../lib/accountAccessBoundary': { useAccountFormReceipt: () => ({}) },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'viewer' } } }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: false }) },
    '../../lib/choiceKeyboard': {},
    '../../lib/formKeyboard': formKeyboard,
    '../../lib/manualAccountEntry': { accountTypeColumns, normalizeOpeningBalance },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useDismiss': { useDismiss: noop },
  });
  function render() {
    slot = 0;
    options.length = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (typeof node.type === 'function') return visit(node.type(node.props));
      nodes.push(node);
      visit(node.props.children);
    }
    visit(Route());
    return (label) => nodes.find(({ type, props }) => [props.label, props.accessibilityLabel, type].includes(label))?.props;
  }
  return { defaultCurrency, options, profile, render, retries, writes };
}

for (const platform of ['web', 'ios', 'android']) {
  test(`${platform} keeps each opening balance with its original currency`, () => {
    const entry = accountEntry(platform);
    let screen = entry.render();
    screen('Account name').onChangeText('My cash');
    screen('Balance held (USD)').onChangeText('108.27');
    entry.defaultCurrency.data = 'EUR';
    screen = entry.render();
    assert.equal(screen('Balance held (USD)').value, '108.27');
    assert.equal(screen('ManualCurrencyPicker').household, 'EUR');

    screen('ManualCurrencyPicker').onSelect('CAD');
    screen = entry.render();
    assert.equal(screen('Balance held (CAD)').value, '');
    assert.match(screen('Balance held (CAD)').description, /other currencies are kept/);
    screen('Balance held (CAD)').onChangeText('12,50');
    entry.render()('ManualCurrencyPicker').onSelect('USD');
    assert.equal(entry.render()('Balance held (USD)').value, '108.27');
    entry.render()('ManualCurrencyPicker').onSelect('CAD');
    screen = entry.render();
    assert.equal(screen('Balance held (CAD)').value, '12,50');
    screen('Add account').onPress();
    assert.equal(entry.writes.length, 1);
    assert.deepEqual(entry.writes.map(({ currency, expectedDefaultCurrency, balanceCents }) =>
      ({ currency, expectedDefaultCurrency, balanceCents })), [{ currency: 'CAD', expectedDefaultCurrency: 'EUR', balanceCents: 1250 }]);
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
