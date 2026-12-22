import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate, isValidIsoDate } from '../packages/core/src/domain/dates.ts';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('../apps/mintea/components/BillCancellationDialog.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } },
);

function cancellation() {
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
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View', Pressable: 'Pressable' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
    '@mintea/core': { formatFullDate, isValidIsoDate },
    '../lib/choiceKeyboard': { moveInlineRadio() {} },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './BillDateInput': { BillDateInput: 'BillDateInput' },
    './BillEditor': { BillDialog: 'BillDialog' },
    './BillProviderDirectory': { BillProviderDirectory: 'BillProviderDirectory', PublicBillGuideLink: 'PublicBillGuideLink' },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  function render(component, props) {
    cursor = 0;
    rendered.length = 0;
    function visit(element) {
      if (Array.isArray(element)) return element.forEach(visit);
      if (!element?.props) return;
      rendered.push(element);
      visit(element.props.children);
    }
    visit(component(props));
    return (type, value) => rendered.find((item) => item.type === type &&
      (value === undefined || item.props.label === value || item.props.accessibilityRole === value))?.props;
  }
  const today = '2026-12-21';
  const bill = { id: 'private-subscription', name: 'Streaming', nextTrackedDue: '2026-12-24', plan: { updated_at: 'initial' } };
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
