import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatShortDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';

const source = new URL('../apps/mintea/components/RecurringBills.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const node = (type, props) => ({ type, props });
const modules = {
  'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
  'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable' },
  '@mintea/core': { formatShortDate, formatMoney },
  './overview/MonthlyCards': { LeafContours: 'LeafContours' },
  react: {}, '@expo/vector-icons/Ionicons': {}, '../lib/theme': {}, './billCalendarView': {}, './ui': {},
};
const components = {};
new Function('require', 'exports', outputText)((name) => {
  assert.ok(Object.hasOwn(modules, name), name);
  return modules[name];
}, components);

function summary({ trackedCount = 1, count = 2, historyStatus, days = 14 }) {
  const selections = [];
  const buttons = [];
  function visit(value) {
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(visit).join('');
    if (!value?.props) return '';
    if (typeof value.type === 'function') return visit(value.type(value.props));
    if (value.type === 'Pressable') buttons.push(value.props);
    return visit(value.props.children);
  }
  const text = visit(components.BillSummary({
    historyStatus, days, count, trackedCount, start: '2026-12-21', end: '2027-01-03',
    totals: count ? [{ currency: 'USD', amountCents: 4200 }] : [], onDays: (value) => selections.push(value),
  }));
  return { text, buttons, selections };
}

test('the due summary shows amounts and a verified empty state with complete history', () => {
  const { text } = summary({ historyStatus: 'ready' });
  assert.match(text, /\$42\.00/);
  assert.match(text, /1 tracked/);
  assert.match(text, /1 estimated/);
  assert.match(summary({ historyStatus: 'ready', count: 0, trackedCount: 0 }).text, /No payments due/);
});

test('unverified history keeps date windows usable and labels visible tracked reminders without a due total', () => {
  for (const [historyStatus, message] of [
    ['checking', 'Checking payment history…'],
    ['partial', 'Payment history is incomplete'],
    ['unavailable', 'Payment history unavailable'],
  ]) {
    for (const days of [7, 14, 30]) {
      const { text, buttons, selections } = summary({ historyStatus, days });
      assert.ok(text.includes(message));
      assert.match(text, /1 scheduled reminder/);
      assert.doesNotMatch(text, /\$|No payments due|1 tracked|1 estimated/);
      assert.deepEqual(buttons.map((button) => button.accessibilityLabel), ['Next 7 days', 'Next 14 days', 'Next 30 days']);
      assert.deepEqual(buttons.map((button) => button.accessibilityState.selected), [7, 14, 30].map((length) => length === days));
      buttons.forEach((button) => button.onPress());
      assert.deepEqual(selections, [7, 14, 30]);
    }
    const empty = summary({ historyStatus, count: 0, trackedCount: 0 });
    assert.ok(empty.text.includes(message));
    assert.doesNotMatch(empty.text, /\$|No payments due|0 scheduled reminders/);
  }
});
