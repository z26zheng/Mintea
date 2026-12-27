import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatCompactDate, formatFullDate, isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/components/BillCancellationDialog.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } },
);
const summary = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/components/BillSheetSummary.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } },
).outputText;

function cancellation(width = 360, fontScale = 1, platform = 'web') {
  const rendered = [];
  const state = [];
  const node = (type, props) => ({ type, props });
  const record = [];
  let cursor;
  const modules = {
    react: { useState(initial) {
      const slot = cursor++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], (value) => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }];
    } },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Text: 'Text', View: 'View', Pressable: 'Pressable',
      useWindowDimensions: () => ({ width, fontScale }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
    '@mintea/core': { formatCompactDate, formatFullDate, formatMoney, isValidIsoDate },
    '../lib/choiceKeyboard': { moveInlineRadio() {} },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './BillDateInput': { BillDateInput: 'BillDateInput' },
    './BillEditor': { BillDialog: 'BillDialog' },
    './BillProviderDirectory': { BillProviderDirectory: 'BillProviderDirectory', PublicBillGuideLink: 'PublicBillGuideLink' },
    './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Money: 'Money' },
  };
  const exports = {};
  const resolve = (name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  };
  modules['./BillSheetSummary'] = {};
  new Function('require', 'exports', summary)(resolve, modules['./BillSheetSummary']);
  new Function('require', 'exports', outputText)(resolve, exports);
  function render(component, props) {
    cursor = 0;
    rendered.length = 0;
    const text = [];
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (typeof element === 'string') { text.push(element); return; }
      if (!element?.props) return;
      if (typeof element.type === 'function') return visit(element.type(element.props));
      rendered.push(element);
      visit(element.props.children);
    }
    visit(component(props));
    const find = (type, value) => rendered.find((item) => item.type === type &&
      (value === undefined || item.props.label === value || item.props.accessibilityRole === value))?.props;
    return Object.assign(find, { text: text.join(' '), all: (role) => rendered.filter(({ props }) => props.accessibilityRole === role).map(({ props }) => props) });
  }
  const today = '2026-12-21';
  const bill = { id: 'private-subscription', name: 'Streaming', nextTrackedDue: '2026-12-24', cadence: 'monthly', currency: 'CAD',
    estimatedAmountCents: 3499, plan: { updated_at: 'initial', amount_cents: 3499 } };
  return {
    record,
    instructions: (channel) => render(exports.CancellationChannelInstructions, { channel }),
    dialog: (props) => render(exports.BillCancellationDialog,
      { bill, today, visible: true, busy: false, onRecord: (date) => record.push(date), ...props }),
    bill,
  };
}

test('store shortcuts resolve public guides and direct provider search stays user-chosen', () => {
  const ui = cancellation();
  for (const [channel, providerId] of [['Apple App Store', 'apple'], ['Google Play', 'google-play']]) {
    assert.deepEqual(ui.instructions(channel)('PublicBillGuideLink'), { providerId, kind: 'cancel' });
  }
  assert.equal(ui.instructions('Provider')('PublicBillGuideLink'), undefined);
  assert.equal(ui.dialog()('BillProviderDirectory').kind, 'cancel');
});

test('cancellation gives schedule context, equal choices and clear separate actions at small widths', () => {
  for (const [platform, width, fontScale, stacked] of [['web', 360, 1, false], ['ios', 360, 1.7, true], ['android', 320, 1, true]]) {
    const ui = cancellation(width, fontScale, platform);
    let requested = 0;
    const render = () => ui.dialog({ onGetHelp: () => requested++ });
    const options = render();
    assert.match(options.text, /Streaming Monthly Next scheduled charge\s+Dec 24, 2026\s+Who bills you/);
    assert.match(options.text, /Use the service named on your receipt to cancel/);
    assert.match(options.text, /written confirmation of the effective date/);
    assert.equal(options('Money').cents, 3499);
    assert.equal(options('Money').currency, 'CAD');
    const channels = options.all('radio');
    assert.deepEqual(channels.map(({ accessibilityLabel }) => accessibilityLabel), ['Provider', 'Apple App Store', 'Google Play']);
    assert.ok(channels.every(({ className }) => (stacked ? /w-full/ : /flex-1/).test(className)));
    assert.deepEqual(channels.map(({ tabIndex }) => tabIndex), platform === 'web' ? [0, -1, -1] : [undefined, undefined, undefined]);
    channels[1].onPress();
    assert.equal(render()('PublicBillGuideLink').providerId, 'apple');
    assert.equal(options('BillProviderDirectory').fullWidth, true);
    assert.equal(options('BillDialog').avoidAndroidKeyboard, true);
    assert.match(options('Button', 'I have confirmation').className, /w-full/);
    assert.equal(options('Button', 'Optional concierge help').variant, 'ghost');
    assert.match(options('Button', 'Optional concierge help').className, /w-full/);
    options('Button', 'Optional concierge help').onPress();
    assert.equal(requested, 1);
    assert.deepEqual(ui.record, []);
    options('Button', 'I have confirmation').onPress();
    const recording = render();
    assert.equal(recording('BillDialog').avoidAndroidKeyboard, true);
    assert.ok(recording('BillDateInput', 'Effective cancellation date'));
  }
});

test('cancellation guidance and the self-service template work without a concierge action', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const ui = cancellation(320, 1, platform);
    const view = ui.dialog({ request: 'Cancellation request template' });
    assert.ok(view('BillProviderDirectory'));
    assert.match(view.text, /Cancellation request template/);
    assert.equal(view('Button', 'Optional concierge help'), undefined);
    assert.ok(view('Button', 'I have confirmation'));
    assert.deepEqual(ui.record, []);
  }
});

test('an untracked payment opens guidance with posted evidence and no recording action', () => {
  for (const [platform, fontScale] of [['web', 1], ['ios', 1.7], ['android', 1]]) {
    const ui = cancellation(320, fontScale, platform);
    let closed = 0;
    const render = () => ui.dialog({
      bill: { ...ui.bill, accountName: 'Personal checking', plan: null,
        payments: [{ id: 'synthetic-charge', date: '2026-11-24', amountCents: 1299 }] },
      onRecord: undefined, onClose: () => closed++, request: 'Cancellation request template',
    });
    const options = render();
    assert.equal(options('BillDialog').title, 'Find cancellation steps');
    assert.match(options.text, /Streaming.*Last posted charge.*12\.99.*November 24, 2026.*Personal checking.*Check your receipt/);
    assert.match(options.text, /Cancellation request template/);
    assert.doesNotMatch(options.text, /Next scheduled charge|Record that date here/);
    assert.equal(options('Button', 'I have confirmation'), undefined);
    assert.equal(options('Button', 'Optional concierge help'), undefined);
    assert.equal(options('BillDateInput'), undefined);
    assert.equal(options('PublicBillGuideLink'), undefined);
    options.all('radio')[2].onPress();
    assert.equal(render()('PublicBillGuideLink').providerId, 'google-play');
    render()('Button', 'Done').onPress();
    assert.equal(closed, 1);
    assert.deepEqual(ui.record, []);
  }
});

test('a cancellation record binds to the entered date and the current schedule without losing the date on reload', () => {
  const ui = cancellation();
  ui.dialog()('Button', 'I have confirmation').onPress();
  ui.dialog()('BillDateInput').onChange('2027-01-01');
  const record = () => ui.dialog()('Button', 'Record cancellation');
  assert.equal(record().disabled, true);
  ui.dialog()('Pressable', 'checkbox').onPress();
  assert.equal(record().disabled, false);
  ui.dialog()('BillDateInput').onChange('2027-01-02');
  assert.equal(record().disabled, true);

  ui.dialog()('Pressable', 'checkbox').onPress();
  let loaded = false;
  const stale = { stale: true, onReload: () => { loaded = true; } };
  assert.equal(ui.dialog(stale)('Button', 'Record cancellation').disabled, true);
  ui.dialog(stale)('Button', 'Record cancellation').onPress();
  assert.deepEqual(ui.record, []);
  ui.dialog(stale)('Button', 'Check latest schedule').onPress();
  assert.equal(loaded, true);
  const refreshed = { bill: { ...ui.bill, plan: { updated_at: 'current' } } };
  assert.equal(ui.dialog(refreshed)('BillDateInput').value, '2027-01-02');
  assert.equal(ui.dialog(refreshed)('Button', 'Record cancellation').disabled, true);
  ui.dialog(refreshed)('Pressable', 'checkbox').onPress();
  ui.dialog(refreshed)('Button', 'Record cancellation').onPress();
  assert.deepEqual(ui.record, ['2027-01-02']);
});

test('recorded cancellation explains the final charge and leaves the bill review optional', () => {
  const ui = cancellation();
  let reviews = 0;
  let closed = 0;
  const view = ui.dialog({ recordedDate: '2027-01-15', onReviewFinalCharge: () => reviews++, onClose: () => closed++ });
  assert.equal(view('BillDialog').title, 'Cancellation recorded');
  assert.match(view.text, /schedule shows a cancellation date of\s+January 15, 2027.*a final charge due on or after that date.*one-time bill/);
  assert.equal(view('Button', 'Record cancellation'), undefined);
  assert.equal(view('BillProviderDirectory'), undefined);
  assert.equal(reviews, 0);
  view('Button', 'Review final charge').onPress();
  view('Button', 'Done').onPress();
  assert.equal(reviews, 1);
  assert.equal(closed, 1);
  assert.deepEqual(ui.record, []);
});

test('a narrow recorded cancellation can retry or dismiss a final charge lookup', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const ui = cancellation(320, 2, platform);
    let reviews = 0;
    let closed = 0;
    const props = { recordedDate: '2027-01-15', onReviewFinalCharge: () => reviews++, onClose: () => closed++ };
    const checking = ui.dialog({ ...props, finalChargeStatus: 'checking' });
    assert.equal(checking('Button', 'Checking final charge…').loading, true);
    assert.match(checking('Button', 'Checking final charge…').className, /w-full/);
    assert.match(checking.text, /Looking for a saved final charge/);
    assert.equal(checking('BillDialog').busy, false);
    assert.equal(checking('Button', 'Done').disabled, false);
    checking('Button', 'Done').onPress();

    const failed = ui.dialog({ ...props, finalChargeStatus: 'failed' });
    assert.match(failed('ErrorNotice').message, /Could not check for a saved final charge/);
    failed('Button', 'Retry final charge check').onPress();
    const duplicate = ui.dialog({ ...props, finalChargeDuplicate: true });
    assert.match(duplicate.text, /Check whether a final charge was recorded/);
    duplicate('Button', 'Find saved final charge').onPress();
    let refreshed = 0;
    const unavailable = ui.dialog({ ...props, finalChargeStatus: 'unavailable', onRefreshBills: () => refreshed++ });
    assert.match(unavailable('ErrorNotice').message, /Refresh Bills and reopen the current cancellation/);
    assert.equal(unavailable('Button', 'Review final charge'), undefined);
    unavailable('Button', 'Refresh Bills').onPress();
    assert.equal(refreshed, 1);
    assert.equal(reviews, 2);
    assert.equal(closed, 1);
  }
});

test('an uncertain cancellation shows a read-only check and explains a different saved date', () => {
  const ui = cancellation();
  let checks = 0;
  const check = () => checks++;
  const pending = ui.dialog({ recovery: 'unconfirmed', showSummary: false, onCheckStatus: check });
  assert.equal(pending('BillDialog').title, 'Check cancellation status');
  assert.equal(pending('BillDateInput'), undefined);
  assert.equal(pending('Button', 'Record cancellation'), undefined);
  assert.equal(pending('Money'), undefined);
  assert.match(pending.text, /cancellation date is unconfirmed/);
  pending('Button', 'Check cancellation status').onPress();
  assert.equal(checks, 1);
  assert.deepEqual(ui.record, []);

  const checked = ui.dialog({ recordedDate: '2027-01-21', checkedAgainst: '2027-01-15' });
  assert.match(checked.text, /schedule shows a cancellation date of\s+January 21, 2027/);
  assert.match(checked.text, /You entered\s+January 15, 2027.*Check the date on the schedule against the provider’s confirmation/);
});
