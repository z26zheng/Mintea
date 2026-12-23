import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate, formatShortDate } from '../packages/core/src/domain/dates.ts';
import { canRecordBillCancellation } from '../packages/core/src/domain/recurring.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { billScheduleStatus } from '../apps/mintea/components/billCalendarView.ts';

const source = new URL('../apps/mintea/components/RecurringBills.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const node = (type, props, key) => ({ type, props, key });
let dimensions;
let expandedAt;
const modules = {
  'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
  'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable', useWindowDimensions: () => dimensions },
  '@mintea/core': { formatFullDate, formatShortDate, formatMoney, canRecordBillCancellation, isCardStatementPlan: () => false, canCompareBill: () => false },
  './overview/MonthlyCards': { LeafContours: 'LeafContours' },
  react: { useState: (initial) => [expandedAt ?? initial, () => {}], useRef: (current) => ({ current }) },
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
  assert.match(summary({ historyStatus: 'ready', count: 0, trackedCount: 0 }).text, /No payments due in this window/);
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

test('expanded Upcoming, Calendar, and Manage rows expose one wrapping cancellation action after payment controls', () => {
  const date = '2026-12-21';
  const tracked = {
    id: 'music', name: 'A long example subscription', currency: 'USD', cadence: 'monthly', payments: [],
    estimatedAmountCents: 1000, plan: { classification: 'subscription', state: 'tracked', account_id: 'checking', card_account_id: null },
    accountName: 'Checking', nextDate: date,
  };
  const eventFor = (bill) => ({ date, nominalDate: date, bill, status: 'expected', amountCents: bill.estimatedAmountCents });
  const calls = [];
  const actions = { priceReviewFor: () => undefined, onRecordCancellation: (...args) => calls.push(args) };
  dimensions = { width: 360, fontScale: 1.6 };
  const domains = [
    { render: (bill) => components.BillEvents({ events: [eventFor(bill)], today: date, agenda: true, ...actions }), expanded: `music-${date}-` },
    { render: (bill) => components.BillEvents({ events: [eventFor(bill)], today: date, hideDateHeading: true, ...actions }), expanded: `music-${date}-` },
    { render: (bill) => components.BillScheduleRows({ bills: [bill], ...actions }), expanded: 'music' },
    { render: (bill) => components.BillEvents({ events: [eventFor(bill)], today: date, onDismiss() {}, ...actions }), expanded: `music-${date}-` },
  ];
  function controls(view) {
    const result = [];
    function visit(value, parent) {
      if (Array.isArray(value)) return value.forEach((child) => visit(child, parent));
      if (!value?.props) return;
      if (typeof value.type === 'function') return visit(value.type(value.props), parent);
      if (value.type === 'Pressable') result.push({ props: value.props, parent });
      visit(value.props.children, value);
    }
    visit(view);
    return result;
  }
  const label = (control) => control?.props.children?.props?.children;
  for (const { render, expanded } of domains) {
    expandedAt = undefined;
    assert.equal(controls(render(tracked)).some((control) => label(control) === 'Cancellation options'), false);
    expandedAt = expanded;
    const detail = controls(render(tracked));
    const cancel = detail.find((control) => label(control) === 'Cancellation options');
    assert.equal(detail.filter((control) => label(control) === 'Cancellation options').length, 1);
    assert.match(cancel.parent.props.className, /flex-wrap/);
    assert.match(cancel.props.className, /max-w-full/);
    assert.equal(cancel.props.accessibilityRole, 'button');
    if (expanded !== 'music') assert.ok(detail.findIndex((control) => label(control) === 'Mark paid') < detail.indexOf(cancel));
    cancel.props.onPress();
    const [bill, focus] = calls.at(-1);
    assert.equal(bill, tracked);
    assert.equal(focus.action, cancel.props.ref);
    assert.equal(focus.row, detail[0].props.ref);
    for (const unavailable of [
      { ...tracked, plan: null },
      { ...tracked, accountName: undefined },
      ...[{ state: 'hidden' }, { classification: 'bill' }, { card_account_id: 'card' },
        { cancellation_effective_date: date }].map((patch) => ({ ...tracked, plan: { ...tracked.plan, ...patch } })),
    ]) assert.equal(controls(render(unavailable)).some((control) => label(control) === 'Cancellation options'), false);
  }
  expandedAt = undefined;
});

test('Calendar gives Undo the exact row and keeps that row expanded when Undo reveals a posted payment', () => {
  dimensions = { width: 360, fontScale: 1 };
  const date = '2026-12-21';
  const bill = { id: 'music', name: 'Music', currency: 'USD', cadence: 'weekly', payments: [],
    estimatedAmountCents: 1000, plan: { id: 'music', classification: 'bill', state: 'tracked' } };
  const paid = { bill, date, nominalDate: date, amountCents: 1000, status: 'paid' };
  const skipped = { ...paid, nominalDate: '2026-12-14', status: 'skipped' };
  const posted = { ...skipped, status: 'posted', paymentId: 'posted-match' };
  function controls(view) {
    const presses = [];
    function visit(value, parent) {
      if (Array.isArray(value)) return value.forEach((child) => visit(child, parent));
      if (!value?.props) return;
      if (typeof value.type === 'function') return visit(value.type(value.props), parent);
      if (value.type === 'Pressable') presses.push({ ...value.props, parent });
      visit(value.props.children, value);
    }
    visit(view);
    return presses;
  }
  const statusCalls = [];
  const calendarStatusCalls = [];
  const opener = {};
  const props = { events: [paid, skipped], today: date, initialExpanded: skipped,
    priceReviewFor: () => undefined, onStatus: (...args) => statusCalls.push(args) };
  const action = (presses, label) => presses.find(({ children }) => children?.props?.children === label);
  action(controls(components.BillEvents(props)), 'Undo skip').onPress({ currentTarget: opener });
  assert.deepEqual(statusCalls, [[skipped, 'expected']]);

  const calendar = { ...props, onCalendarStatus: (...args) => calendarStatusCalls.push(args) };
  const presses = controls(components.BillEvents(calendar));
  const rows = presses.filter(({ 'aria-expanded': expanded }) => expanded !== undefined);
  assert.deepEqual(rows.map(({ 'aria-expanded': expanded }) => expanded), [false, true]);
  const undo = action(presses, 'Undo skip');
  undo.onPress({ currentTarget: opener });
  const [event, status, pressed] = calendarStatusCalls[0];
  assert.equal(event, skipped);
  assert.equal(status, 'expected');
  assert.equal(pressed, opener);
  assert.equal(statusCalls.length, 1);

  const target = { current: null };
  const updated = controls(components.BillEvents({ ...calendar, events: [paid, posted], focusTarget: { event: posted, ref: target } }));
  const updatedRows = updated.filter((press) => press['aria-expanded'] !== undefined);
  const row = {};
  updatedRows[1].ref(row);
  assert.equal(target.current, row);
  updatedRows[1].ref(null);
  assert.equal(target.current, null);
  assert.deepEqual(updated.filter((press) => press['aria-expanded'] !== undefined)
    .map((press) => press['aria-expanded']), [false, true]);
  assert.notEqual(action(updated, 'Not this payment').parent.key, undo.parent.key);
});
