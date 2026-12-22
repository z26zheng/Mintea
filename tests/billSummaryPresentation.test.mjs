import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate, formatShortDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { billScheduleStatus } from '../apps/mintea/components/billCalendarView.ts';

const source = new URL('../apps/mintea/components/RecurringBills.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const node = (type, props) => ({ type, props });
let dimensions;
const modules = {
  'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
  'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable', useWindowDimensions: () => dimensions },
  '@mintea/core': { formatFullDate, formatShortDate, formatMoney },
  './overview/MonthlyCards': { LeafContours: 'LeafContours' },
  react: { useState: (initial) => [initial, () => {}] },
  '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
  '../lib/theme': { useTheme: () => ({ colors: {} }) }, './billCalendarView': { billScheduleStatus }, './ui': { Button: 'Button', Money: 'Money' },
};
const components = {};
new Function('require', 'exports', outputText)((name) => {
  assert.ok(Object.hasOwn(modules, name), name);
  return modules[name];
}, components);

function summary({ trackedCount = 1, count = 2, historyStatus, days = 14 }) {
  const selections = [];
  const buttons = [];
  let retry;
  let retries = 0;
  let region;
  function visit(value) {
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(visit).join('');
    if (!value?.props) return '';
    if (typeof value.type === 'function') return visit(value.type(value.props));
    if (value.type === 'Pressable') buttons.push(value.props);
    if (value.type === 'Button' && value.props.label === 'Try again') retry = value.props.onPress;
    if (value.props.accessibilityLiveRegion) region = value.props;
    return visit(value.props.children);
  }
  const text = visit(components.BillSummary({
    historyStatus, days, count, trackedCount, start: '2026-12-21', end: '2027-01-03',
    totals: count ? [{ currency: 'USD', amountCents: 4200 }] : [], onDays: (value) => selections.push(value), onRetry: () => { retries++; },
  }));
  return { text, buttons, selections, region, retry, get retries() { return retries; } };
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
      const { text, buttons, selections, region } = summary({ historyStatus, days });
      assert.ok(text.includes(message));
      assert.match(text, /Upcoming schedules/);
      assert.match(text, /1 scheduled reminder/);
      assert.doesNotMatch(text, /\$|No payments due|Due soon|1 tracked|1 estimated/);
      assert.equal(region.accessibilityLiveRegion, 'polite');
      assert.equal(region['aria-live'], 'polite');
      assert.deepEqual(buttons.map((button) => button.accessibilityLabel), ['Next 7 days', 'Next 14 days', 'Next 30 days']);
      assert.deepEqual(buttons.map((button) => button.accessibilityState.selected), [7, 14, 30].map((length) => length === days));
      buttons.forEach((button) => button.onPress());
      assert.deepEqual(selections, [7, 14, 30]);
    }
    const empty = summary({ historyStatus, count: 0, trackedCount: 0 });
    assert.ok(empty.text.includes(message));
    assert.doesNotMatch(empty.text, /\$|No payments due|0 scheduled reminders/);
    if (historyStatus === 'unavailable') {
      empty.retry();
      assert.equal(empty.retries, 1);
    } else {
      assert.equal(empty.retry, undefined);
    }
  }
});

test('bill rows keep full names and wrap the amount and status beneath them on narrow or large-text layouts', () => {
  const bill = { id: 'annual', name: 'Neighborhood Internet Service Annual Renewal', currency: 'USD', cadence: 'annual',
    estimatedAmountCents: 123456, categoryName: 'Utilities', plan: { classification: 'subscription' } };
  const date = '2026-12-21';
  const event = { date, nominalDate: date, bill, status: 'expected', amountCents: bill.estimatedAmountCents };
  for (const [width, fontScale, compact] of [[320, 1, true], [640, 2, true], [1024, 1, false]]) {
    dimensions = { width, fontScale };
    const priceReviewFor = () => undefined;
    const views = [components.BillEvents({ events: [event], today: date, agenda: true, priceReviewFor }),
      components.BillScheduleRows({ bills: [{ ...bill, nextTrackedDue: date }], priceReviewFor })];
    for (const view of views) {
      function findRow(node) {
        if (Array.isArray(node)) return node.map(findRow).find(Boolean);
        if (!node?.props) return undefined;
        if (typeof node.type === 'function') return findRow(node.type(node.props));
        if (node.type === 'Pressable') return node.props;
        return findRow(node.props.children);
      }
      const row = findRow(view);
      const [, title, trailingAmount] = row.children;
      const [name, , inlineAmount] = title.props.children;
      assert.equal(name.props.children, bill.name);
      assert.equal(name.props.numberOfLines, compact ? undefined : 2);
      const amount = compact ? inlineAmount : trailingAmount;
      assert.equal(amount.props.children[0].props.cents, event.amountCents);
      assert.match(row.accessibilityLabel, /Neighborhood Internet Service Annual Renewal, \$1,234\.56/);
      assert.match(amount.props.className, compact ? /flex-wrap/ : /items-end/);
      assert.equal(row.accessibilityState.expanded, false);
    }
  }
});
