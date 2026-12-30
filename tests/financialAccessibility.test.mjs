import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { budgetProgress } from '../packages/core/src/domain/budget.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { formSubmitProps } from '../apps/mintea/lib/formKeyboard.ts';
import * as segmentStyles from '../apps/mintea/lib/segmentStyles.ts';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import { movePickerRadioFocus } from '../apps/mintea/lib/choiceKeyboard.ts';
import { activityAccountCatalog } from '../apps/mintea/lib/accountDisambiguation.ts';

const require = createRequire(import.meta.url);
const web = require('react-native-web');
const container = ({ children }) => createElement('div', null, children);
const text = ({ children, accessibilityLabel }) => createElement('span', { 'aria-label': accessibilityLabel }, children);
const pressable = ({ children, accessibilityRole, accessibilityLabel, className, ...props }) =>
  createElement('button', {
    role: accessibilityRole, 'aria-label': accessibilityLabel, 'aria-checked': props['aria-checked'],
    className, disabled: props.disabled,
  }, children);
const reactNative = {
  Animated: { View: container },
  Modal: container,
  Platform: { OS: 'web' },
  Pressable: pressable,
  ScrollView: container,
  SectionList: ({ sections, keyExtractor, renderItem }) => sections.flatMap(({ data }) =>
    data.map((item) => createElement('div', { key: keyExtractor(item) }, renderItem({ item })))),
  Text: text,
  TextInput: ({ accessibilityLabel }) => createElement('input', { 'aria-label': accessibilityLabel }),
  View: container,
};
const theme = { useTheme: () => ({ colors: { accent: 'green', textMuted: 'grey' } }) };

function loadComponent(file, additional = {}) {
  const modules = {
    'react-native': reactNative,
    'react-native-safe-area-context': { SafeAreaView: container },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: (props) => createElement('span', { 'aria-hidden': props['aria-hidden'] }, '\uE001') },
    '@mintea/core': { formatMoney },
    nativewind: { cssInterop: (component) => component },
    '../lib/theme': theme,
    '../lib/segmentStyles': segmentStyles,
    '../lib/useMotionAllowed': { useMotionAllowed: () => false },
    '../lib/formKeyboard': { formSubmitProps },
    '../lib/accountDisambiguation': { activityAccountCatalog },
    ...additional,
  };
  const source = readFileSync(new URL(`../apps/mintea/components/${file}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name] ?? require(name), exports);
  return exports;
}

const ui = loadComponent('ui.tsx');
const scene = { SceneModal: container };
const picker = loadComponent('PickerModal.tsx', {
  './SceneModal': scene, '../lib/modalRouteFocus': {},
  '../lib/breakpoints': { BREAKPOINTS: { md: 768 } },
  '../lib/useWebVisualViewport': { useWebVisualViewport: () => undefined },
});
const { AmountSheet, ChoiceSheet, MultiSelectSheet } = loadComponent('FilterSheet.tsx', {
  './ui': ui, './SceneModal': scene, './PickerModal': picker, '../lib/choiceKeyboard': { movePickerRadioFocus },
});

test('financial values preserve the exact sign and cents at the largest supported size', () => {
  for (const [cents, expected] of [[0, '$0.00'], [1, '$0.01'], [-1, '-$0.01'],
    [Number.MAX_SAFE_INTEGER, '$90,071,992,547,409.91'], [-Number.MAX_SAFE_INTEGER, '-$90,071,992,547,409.91']]) {
    const { props } = ui.Money({ cents, size: 'xl' });
    assert.equal(props.children, expected);
    assert.equal(props.accessibilityLabel, expected);
    assert.equal(props.numberOfLines, undefined);
    assert.equal(props.adjustsFontSizeToFit, undefined);
    assert.match(props.className, /overflow-wrap:anywhere/);
  }

  const { props } = ui.Money({ cents: -155, hideCents: true });
  assert.equal(props.children, '-$2');
  assert.equal(props.accessibilityLabel, '-$1.55');
  assert.equal(ui.Money({ cents: 0.5 }).props.children, 'Out of range');
  assert.equal(ui.Money({ cents: Number.MAX_SAFE_INTEGER + 1 }).props.children, 'Out of range');
});

test('decorative symbols set the web and native accessibility exclusions', () => {
  const { props } = ui.DecorativeIcon({ name: 'checkmark', size: 16 });
  assert.equal(props.name, 'checkmark');
  assert.equal(props['aria-hidden'], true);
  assert.equal(props.accessible, false);
  assert.equal(props.accessibilityElementsHidden, true);
  assert.equal(props.importantForAccessibility, 'no-hide-descendants');
});

test('shared actions allow a specific spoken name while retaining the short visible label', () => {
  const press = () => {};
  const open = ui.Button({ label: 'Open', accessibilityLabel: 'Open receipt 2 of 3, parking', onPress: press });
  assert.equal(open.props.accessibilityLabel, 'Open receipt 2 of 3, parking');
  assert.equal(ui.Button({ label: 'Save', onPress: press }).props.accessibilityLabel, 'Save');
  assert.equal(open.props.onPress, press);
  assert.equal(open.props.disabled, false);
});

test('shared buttons, fields, modal close and retries keep native minimum targets', () => {
  for (const [os, size] of [['ios', 44], ['android', 48]]) {
    const fields = [];
    const controls = [];
    const loaded = loadComponent('ui.tsx', { 'react-native': {
      ...reactNative, Platform: { OS: os }, TextInput: (props) => { fields.push(props); return null; },
      useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
      Pressable: (props) => { controls.push(props); return null; },
    } });
    renderToStaticMarkup(createElement(loaded.Field, { placeholder: 'Balance' }));
    renderToStaticMarkup(createElement(loaded.Field, { placeholder: 'Name', compact: true }));
    for (const field of fields) {
      assert.ok(field.className.split(' ').includes(`${os}:min-h-[48px]`), 'the editable area excludes the iOS focus border');
    }
    renderToStaticMarkup(createElement(loaded.ModalHeader, { title: 'Edit balance', onClose() {} }));
    const targets = [loaded.Button({ label: 'Save', onPress() {} }).props,
      controls.find(({ accessibilityLabel }) => accessibilityLabel === 'Close Edit balance'),
      loaded.ErrorNotice({ message: 'Could not save', onRetry() {} }).props.children[1].props];
    for (const target of targets) assert.ok(target.className.split(' ').includes(`${os}:min-h-[${size}px]`));
  }
});

test('the Android switch keeps the native control, theme and 48 dp touch area together', () => {
  const colors = { textMuted: 'muted', accent: 'green' };
  const style = { marginLeft: 6 };
  const onValueChange = () => {};
  for (const OS of ['android', 'ios', 'web']) {
    let isDark = false;
    const { Switch } = loadComponent('Switch.tsx', {
      'react-native': { Platform: { OS }, Switch: 'NativeSwitch' },
      '../lib/theme': { palette, useTheme: () => ({ colors, isDark }) },
    });
    for (const value of [false, true]) {
      const field = Switch({ accessibilityLabel: 'Include exact amounts', value, onValueChange, style });
      assert.equal(field.type, 'NativeSwitch');
      assert.equal(field.props.accessibilityLabel, 'Include exact amounts');
      assert.equal(field.props.onValueChange, onValueChange);
      assert.equal(field.props.value, value);
      assert.deepEqual(field.props.trackColor, { false: 'muted', true: 'green' });
      if (OS === 'android') {
        assert.deepEqual(Object.assign({}, ...field.props.style), { ...style, minWidth: 48, minHeight: 48 });
        assert.equal(field.props.thumbColor, palette.white);
      } else {
        assert.equal(field.props.style, style);
        assert.equal(field.props.thumbColor, undefined);
      }
    }
    isDark = true;
    const night = Switch({ value: true });
    const track = OS === 'android' ? { false: palette['field-outline'], true: palette.mint[500] }
      : { false: 'muted', true: 'green' };
    assert.deepEqual(night.props.trackColor, track);
    assert.equal(night.props.thumbColor, OS === 'android' ? palette.white : undefined);
    const locked = Switch({ disabled: true, trackColor: { true: 'custom' }, thumbColor: 'thumb' });
    assert.equal(locked.props.disabled, true);
    assert.equal(locked.props.thumbColor, 'thumb');
    assert.deepEqual(locked.props.trackColor, { ...track, true: 'custom' });
  }
});

test('the final action links its visible warning on web and passes the hint on native', () => {
  for (const os of ['web', 'android', 'ios']) {
    const { Button } = loadComponent('ui.tsx', { 'react-native': { ...reactNative, Platform: { OS: os } } });
    const { props } = Button({ label: 'Sign out', describedBy: 'warning', accessibilityHint: 'Leaves this device.', onPress() {} });
    assert.equal(props.accessibilityLabel, 'Sign out');
    assert.equal(props['aria-describedby'], os === 'web' ? 'warning' : undefined);
    if (os !== 'web') assert.equal(props.accessibilityHint, 'Leaves this device.');
  }
});

test('a decorative activity icon and a fallback initial stay outside the accessible name', () => {
  const { ActivityGlyph } = loadComponent('ActivityGlyph.tsx');
  for (const category of ['Groceries', 'Unlisted']) {
    const { props } = ActivityGlyph({ category, name: 'Corner store' });
    assert.equal(props['aria-hidden'], true);
    assert.equal(props.accessibilityElementsHidden, true);
    assert.equal(props.importantForAccessibility, 'no-hide-descendants');
  }
});

test('the same categories keep their Activity colors on Overview in both themes', () => {
  for (const isDark of [false, true]) {
    const { ActivityGlyph, OverviewActivityGlyph } = loadComponent('ActivityGlyph.tsx', {
      '../lib/theme': { useTheme: () => ({ isDark, colors: { accent: 'green', textMuted: 'grey' } }) },
    });
    for (const category of ['Housing', 'Transport', 'Dining', 'Groceries']) {
      const glyph = ActivityGlyph({ category, name: 'Corner store' }).props;
      const preview = OverviewActivityGlyph({ category }).props;
      assert.equal(preview.children.props.name, glyph.children.props.name);
      assert.equal(preview.children.props.color, glyph.children.props.color);
      if (category === 'Groceries') assert.equal(preview.children.props.color, isDark ? '#C8B6FF' : '#614C9D');
    }
  }
});

test('Overview activity glyphs identify categories, verified accounts, and transfer directions without extra accessible text', () => {
  const { OverviewActivityGlyph } = loadComponent('ActivityGlyph.tsx');
  for (const [entry, icon, color] of [
    [{ category: 'Maple groceries' }, 'basket-outline', '#614C9D'],
    [{ category: 'Maple housing' }, 'home-outline', '#335C83'],
    [{ category: 'Mortgage' }, 'home-outline', '#335C83'],
    [{ category: 'Transit' }, 'car-outline', '#256294'],
    [{ category: 'Current events' }, 'receipt-outline', 'grey'],
    [{ category: 'Groceries', incoming: true }, 'basket-outline', 'green'],
    [{ category: 'Uncategorized', hasAccount: true }, 'wallet-outline', 'grey'],
    [{ category: 'Uncategorized' }, 'receipt-outline', 'grey'],
    [{ category: 'Uncategorized', incoming: true }, 'arrow-down-outline', 'green'],
    [{ category: 'Transfer in', incoming: true, transfer: 'in' }, 'arrow-down-outline', 'grey'],
    [{ category: 'Transfer out', transfer: 'out' }, 'arrow-up-outline', 'grey'],
    [{ category: 'Transfer', transfer: 'pair' }, 'swap-horizontal-outline', 'grey'],
  ]) {
    const { props } = OverviewActivityGlyph(entry);
    assert.equal(props.children.props.name, icon);
    assert.equal(props.children.props.color, color);
    assert.equal(props.children.props.accessible, false);
    assert.equal(props['aria-hidden'], true);
    assert.equal(props.accessibilityElementsHidden, true);
    assert.equal(props.importantForAccessibility, 'no-hide-descendants');
    assert.match(props.className, color === 'green' ? /dark:bg-mint-950/ : color === 'grey' ? /dark:bg-ink-800/ : /dark:bg-\[#/);
  }
});

test('filter choices have names and checked state independent of the decorative glyphs', () => {
  const common = { visible: true, title: 'Accounts', onChange() {}, onClose() {} };
  const multi = renderToStaticMarkup(createElement(MultiSelectSheet, { ...common, selected: ['one'],
    options: [{ id: 'one', label: 'Emergency savings', sublabel: 'Account ending 0012' }] }));
  assert.match(multi, /role="checkbox" aria-label="Emergency savings, Account ending 0012" aria-checked="true"/);
  assert.match(multi, /aria-hidden="true">\uE001/);
  assert.match(multi, /focus-visible:ring-inset/);

  const single = renderToStaticMarkup(createElement(ChoiceSheet, { ...common, value: 'one',
    options: [{ value: 'one', label: 'All transactions', description: 'Spending and income' },
      { value: 'two', label: 'Income' }] }));
  assert.match(single, /role="radio" aria-label="All transactions, Spending and income" aria-checked="true"/);
  assert.match(single, /role="radio" aria-label="Income" aria-checked="false"/);
  assert.match(single, /aria-hidden="true">\uE001/);
});

test('amount inputs have distinct names and segments can wrap while retaining focus styles', () => {
  const amount = renderToStaticMarkup(createElement(AmountSheet, {
    visible: true, min: '100.01', max: '900.09', onChange() {}, onClose() {},
  }));
  assert.match(amount, /<input aria-label="At least"/);
  assert.match(amount, /<input aria-label="At most"/);

  const selectedRef = { current: null };
  const control = ui.SegmentedControl({
    selectedRef,
    options: [{ value: 'scheduled', label: 'Scheduled payments' }, { value: 'other', label: 'Other' }],
    onChange() {}, value: 'scheduled',
  });
  assert.equal(control.props.children[0].props.ref, selectedRef);
  assert.equal(control.props.children[1].props.ref, undefined);
  assert.match(control.props.className, /flex-wrap/);
  assert.match(control.props.children[0].props.className, /min-h-11 min-w-11/);
  assert.match(control.props.children[0].props.className, /focus-visible:ring-inset/);
  assert.equal(control.props.children[0].props.accessibilityLabel, 'Scheduled payments');
  assert.equal(control.props.children[0].props['aria-pressed'], true);
  assert.equal(control.props.children[1].props['aria-pressed'], false);
  assert.match(control.props.children[0].props.className, /bg-mint-800 dark:bg-mint-200/);
  assert.match(control.props.children[0].props.children.props.className, /text-white dark:text-mint-950/);
  assert.doesNotMatch(control.props.children[1].props.className, /bg-mint-800|bg-mint-200/);
  assert.match(control.props.children[1].props.className, /web:motion-safe:transition-colors/);
  for (const choice of control.props.children) {
    assert.match(choice.props.className, /ios:min-h-\[44px\] ios:min-w-\[44px\]/);
    assert.match(choice.props.className, /android:min-h-\[48px\] android:min-w-\[48px\]/);
  }
});

test('spending evidence names the actual entry, omits unsafe numbers and announces how many remain', () => {
  const { SpendingTransactions } = loadComponent('SpendingTransactions.tsx', {
    '../lib/routeModal': { useRouteModal: () => () => {} },
    './ui': ui,
    '@mintea/core': { formatMoney, formatFullDate: () => 'December 2, 2026', formatShortDate: () => 'Dec 2' },
  });
  const transactions = Array.from({ length: 13 }, (_, index) => ({
    id: String(index), parent_id: index === 1 ? 'original' : null, description: 'Expense ' + index,
    category: { name: 'Art' }, account: { name: 'Everyday' }, currency: 'USD',
    amount_cents: index ? -1905 : Number.MAX_SAFE_INTEGER + 1,
  }));
  const result = renderToStaticMarkup(createElement(SpendingTransactions, { transactions, showContext: true }));
  assert.match(result, /aria-label="View Expense 0, December 2, 2026, Amount outside the supported range, Art, Everyday"/);
  assert.match(result, /aria-label="View Expense 1, December 2, 2026, -\$19.05 USD, split, Art, Everyday"/);
  assert.match(result, /Show 1 more transaction\. 12 of 13 shown/);
  assert.doesNotMatch(result, /90,071,992|Expense 12/);
});

test('spending evidence keeps Activity numbering for hidden and filtered accounts without widening access', () => {
  const { SpendingEvidenceAccounts, SpendingTransactions } = loadComponent('SpendingTransactions.tsx', {
    '../lib/routeModal': { useRouteModal: () => () => {} }, './ui': ui,
    '@mintea/core': { formatMoney, formatFullDate: () => 'December 2, 2026', formatShortDate: () => 'Dec 2' },
  });
  const first = { id: 'first', name: 'Willow Checking', type: 'depository', currency: 'USD', is_manual: true,
    household_id: 'home', owner_user_id: 'reader', visibility: 'private' };
  const second = { ...first, id: 'second' };
  const hidden = { ...first, id: 'earlier-hidden', is_hidden: true };
  const credit = { id: 'credit', account_id: first.id, account: { name: 'Stale embedded name' },
    description: 'Interest', date: '2026-12-02', currency: 'USD', amount_cents: 128 };
  const render = (accounts, transaction = credit) => renderToStaticMarkup(createElement(SpendingEvidenceAccounts,
    { accounts, viewerId: 'reader', householdId: 'home' }, createElement(SpendingTransactions, { transactions: [transaction], showContext: true })));

  const html = render([second, hidden, first]);
  assert.match(html, /aria-label="View Interest, December 2, 2026, \$1\.28 USD, Uncategorized, Willow Checking · Account 2"/);
  assert.match(html, />Dec 2 · Uncategorized · Willow Checking · Account 2<\/span>/);
  assert.doesNotMatch(html, /Account 1|Account 3|Stale embedded name/);
  const hiddenRow = render([first, hidden], { ...credit, account_id: hidden.id });
  assert.match(hiddenRow, /Willow Checking · Account 1/);
  assert.doesNotMatch(hiddenRow, /Stale embedded name/);

  // The first account participates in the reader's numbering but is not in this Family view.
  const shared = [first, second, { ...first, id: 'third' }].map((item) => ({
    ...item, visibility: 'family', owner_user_id: 'family-member',
  }));
  const filtered = render(shared, { ...credit, account_id: 'third' });
  assert.match(filtered, /Willow Checking · Account 3/);
  assert.doesNotMatch(filtered, /Account 1|Account 2|Stale embedded name/);
  assert.doesNotMatch(render([first, { ...hidden, deleted_at: '2026-12-01' }]), /Account 1|Account 2/);
  assert.doesNotMatch(render([first, { ...hidden, household_id: 'other' }]), /Willow Checking|Stale embedded name/);
  assert.doesNotMatch(render(undefined), /Willow Checking|Stale embedded name/);
  assert.doesNotMatch(render([first, { ...second, owner_user_id: 'different-reader' }]), /Willow Checking|Stale embedded name/);
});

test('compact toolbar buttons retain their full name and tap target when the label wraps', () => {
  const props = { label: 'Review bill requests', variant: 'secondary', onPress() {} };
  const button = ui.Button({ ...props, compact: true }).props;
  assert.equal(button.accessibilityLabel, props.label);
  assert.match(button.className, /min-h-12 min-w-11/);
  assert.match(button.className, /android:min-h-\[48px\] .*android:min-w-\[48px\]/);
  assert.match(button.className, /\bpx-2\b/);
  assert.match(button.children[0].props.className, /\btext-sm\b/);
  assert.equal(button.children[0].props.numberOfLines, undefined);
  assert.match(ui.Button(props).props.children[0].props.className, /\btext-base\b/);
});

test('a busy button keeps the same label dimensions and one accessible busy action in every theme', () => {
  for (const [variant, color] of [['primary', 'onPrimary'], ['danger', '#fff'], ['secondary', 'foreground'], ['ghost', 'accent']]) {
    const { Button } = loadComponent('ui.tsx', {
      'react-native': { ...reactNative, ActivityIndicator: () => null },
      '../lib/theme': { useTheme: () => ({ colors: { text: 'foreground', accent: 'accent', onPrimary: 'onPrimary' } }) },
    });
    const props = { label: 'Save budget changes', variant, onPress() {} };
    const idle = Button(props).props;
    const loading = Button({ ...props, loading: true, disabled: true }).props;
    assert.equal(loading.disabled, true);
    assert.equal(loading['aria-busy'], true);
    assert.deepEqual(loading.accessibilityState, { disabled: true, busy: true });
    assert.equal(loading.accessibilityLabel, props.label);
    assert.equal(loading.children[0].props.children, idle.children[0].props.children);
    assert.match(loading.children[0].props.className, /opacity-0/);
    assert.equal(loading.children[1].props['aria-hidden'], true);
    assert.match(loading.children[1].props.className, /absolute/);
    assert.equal(loading.children[1].props.children.props.color, color);
    assert.doesNotMatch(loading.className, /opacity-50/);
    assert.equal(idle.disabled, false);
  }
});

test('tabbing through a budget category without transactions reaches only its edit action', () => {
  const { BudgetSpendingRow } = loadComponent('budget/BudgetSpendingRow.tsx', {
    'react-native': web,
    '../../lib/theme': theme,
    '../SpendingTransactions': { SpendingTransactions: () => null },
  });
  const props = { label: 'Groceries', progress: budgetProgress(4000, 0), partial: false,
    expanded: false, onExpand() {}, onEdit() {} };
  const withoutTransactions = renderToStaticMarkup(createElement(BudgetSpendingRow, props));
  assert.match(withoutTransactions, /No posted activity/);
  assert.match(withoutTransactions, /<button[^>]*aria-label="Edit Groceries limit"[^>]*tabindex="0"/);
  assert.equal(withoutTransactions.match(/tabindex="0"/g)?.length, 1);
  assert.equal(withoutTransactions.match(/aria-hidden="true">\uE001/g)?.length, 1);

  const entry = { amountCents: 1550, transactions: [{ id: 'groceries' }] };
  const withTransactions = renderToStaticMarkup(createElement(BudgetSpendingRow, {
    ...props, entry, progress: budgetProgress(4000, entry.amountCents),
  }));
  assert.match(withTransactions, /<button[^>]*aria-label="1 transaction for Groceries[^>]*tabindex="0"/);
  assert.equal(withTransactions.match(/tabindex="0"/g)?.length, 2);
  assert.equal(withTransactions.match(/aria-hidden="true">\uE001/g)?.length, 2);
});

test('web loading preserves a named, visible indicator and busy action with reduced motion', () => {
  for (const motion of [false, true]) {
    const { Button, Loading } = loadComponent('ui.tsx', {
      'react-native': web,
      '../lib/useMotionAllowed': { useMotionAllowed: () => motion },
    });
    const loading = renderToStaticMarkup(createElement(Loading, { label: 'Loading bills…' }));
    assert.match(loading, /aria-label="Loading bills…" role="progressbar"/);
    assert.match(loading, /<svg height="100%" viewBox="0 0 32 32" width="100%"/);
    assert.doesNotMatch(loading, /r-visibility-/);
    assert.equal(/r-animationPlayState-/.test(loading), !motion);

    const saving = renderToStaticMarkup(createElement(Button, { label: 'Save limit', onPress() {}, loading: true }));
    assert.match(saving, /<button[^>]*aria-busy="true"[^>]*aria-label="Save limit"/);
    assert.match(saving, /aria-hidden="true"[^>]*><div role="progressbar"/);
    assert.doesNotMatch(saving, /r-visibility-/);
    assert.equal(/r-animationPlayState-/.test(saving), !motion);
  }
});
