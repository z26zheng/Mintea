import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate, formatShortDate } from '../packages/core/src/domain/dates.ts';
import { BILL_IGNORED_PAYMENT_LIMIT, canRecordBillCancellation } from '../packages/core/src/domain/recurring.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { billScheduleStatus } from '../apps/mintea/components/billCalendarView.ts';

const node = (type, props, key) => ({ type, props, key });
let dimensions;
let expandedAt;
let optionsOpen = false;
const modules = {
  'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
  'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable', Platform: { OS: 'web' }, useWindowDimensions: () => dimensions },
  '@mintea/core': { BILL_IGNORED_PAYMENT_LIMIT, formatFullDate, formatShortDate, formatMoney, canRecordBillCancellation, isCardStatementPlan: () => false, canCompareBill: () => false },
  './overview/MonthlyCards': { LeafContours: 'LeafContours' },
  react: {
    Fragment: 'Fragment',
    useState: (initial) => initial === false ? [optionsOpen, (update) => { optionsOpen = typeof update === 'function' ? update(optionsOpen) : update; }]
      : [expandedAt ?? initial, () => {}],
    useRef: (current) => ({ current }),
    useId: () => 'bill-options',
  },
  '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
  '../lib/theme': { useTheme: () => ({ colors: {} }) }, './billCalendarView': { billScheduleStatus }, './ui': { Button: 'Button', Money: 'Money' },
};
function load(path) {
  const source = new URL(`../apps/mintea/${path}`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  return exports;
}
modules['../lib/useInlineFocus'] = load('lib/useInlineFocus.ts');
const components = load('components/RecurringBills.tsx');

function summary({ trackedCount = 1, count = 2, needsSetup = false, historyStatus, days = 14, totals }) {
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
    historyStatus, days, count, trackedCount, needsSetup, start: '2026-12-21', end: '2027-01-03',
    totals: totals ?? (count ? [{ currency: 'USD', amountCents: 4200 }] : []), onDays: (value) => selections.push(value), onRetry: () => { retries++; },
  }));
  return { text, buttons, selections, region, retry, get retries() { return retries; } };
}

test('the due summary shows amounts and a verified empty state with complete history', () => {
  const { text } = summary({ historyStatus: 'ready' });
  assert.match(text, /\$42\.00/);
  assert.match(text, /1 tracked/);
  assert.match(text, /1 estimated/);
  const empty = summary({ historyStatus: 'ready', count: 0, trackedCount: 0 });
  assert.match(empty.text, /No upcoming payments found.*tracked bills and available estimates/);
  assert.equal(empty.buttons.length, 3);
  const setup = summary({ historyStatus: 'ready', count: 0, trackedCount: 0, needsSetup: true });
  assert.match(setup.text, /^No bills tracked yetAdd a bill to track due dates and payments\.$/);
  assert.equal(setup.region['aria-live'], 'polite');
  assert.equal(setup.buttons.length, 0);
});

test('the overlap subtotal stays beside the affected currency and follows history verification', () => {
  const totals = [
    { currency: 'EUR', amountCents: 6000 },
    { currency: 'USD', amountCents: 9900, possibleOverlapCents: 1200 },
  ];
  const { text } = summary({ historyStatus: 'ready', count: 3, totals });
  assert.match(text, /EUR.*60\.00USD\$99\.00Includes \$12\.00 in estimates that may duplicate tracked bills\./);
  assert.equal(text.match(/may duplicate/g)?.length, 1);
  for (const historyStatus of ['checking', 'partial', 'unavailable']) {
    assert.doesNotMatch(summary({ historyStatus, totals }).text, /12\.00|99\.00|duplicate/);
  }
  const overflow = [{ currency: 'EUR', amountCents: 2 ** 53, possibleOverlapCents: 2 ** 53 }];
  assert.match(summary({ historyStatus: 'ready', totals: overflow }).text, /Out of rangeSome estimates may duplicate tracked bills\./);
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
    const empty = summary({ historyStatus, count: 0, trackedCount: 0, needsSetup: true });
    assert.ok(empty.text.includes(message));
    assert.doesNotMatch(empty.text, /\$|No upcoming payments found|No bills tracked yet|0 scheduled reminders/);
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
      visit(value.props.children, value.type === 'Fragment' ? parent : value);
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
    function visit(value, group) {
      if (Array.isArray(value)) return value.forEach((child) => visit(child, group));
      if (!value?.props) return;
      if (typeof value.type === 'function') return visit(value.type(value.props), group);
      const keyedGroup = value.key ?? group;
      if (value.type === 'Pressable') presses.push({ ...value.props, keyedGroup });
      visit(value.props.children, keyedGroup);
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
  const rows = presses.filter(({ accessibilityLabel }) => accessibilityLabel?.startsWith('Music,'));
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
  const updatedRows = updated.filter(({ accessibilityLabel }) => accessibilityLabel?.startsWith('Music,'));
  const row = {};
  updatedRows[1].ref(row);
  assert.equal(target.current, row);
  updatedRows[1].ref(null);
  assert.equal(target.current, null);
  assert.deepEqual(updatedRows.map((press) => press['aria-expanded']), [false, true]);
  assert.notEqual(action(updated, 'Not this payment').keyedGroup, undo.keyedGroup);
  assert.equal(updated.find(({ accessibilityLabel }) => accessibilityLabel === 'Bill options').keyedGroup,
    presses.find(({ accessibilityLabel }) => accessibilityLabel === 'Bill options').keyedGroup);
});

test('compact bill occurrences prioritize payments and disclose only secondary schedule actions', () => {
  const date = '2026-12-21';
  const bill = { id: 'recycling', name: 'November recycling', currency: 'USD', cadence: 'quarterly', payments: [],
    estimatedAmountCents: 3725, plan: { id: 'recycling', classification: 'bill', state: 'tracked' } };
  const due = { bill, date, nominalDate: date, amountCents: 3725, status: 'expected' };
  const labels = (actions) => [...actions.keys()];
  const calls = [];
  const actions = {
    priceReviewFor: () => undefined,
    onEdit: (...args) => calls.push(['edit', ...args]),
    onHide: (...args) => calls.push(['hide', ...args]),
    onComparePrices: (...args) => calls.push(['compare', ...args]),
    onMove: (...args) => calls.push(['move', ...args]),
    onCalendarStatus: (...args) => calls.push(['status', ...args]),
  };
  function render(event, props = {}) {
    const found = new Map();
    function visit(value, parent) {
      if (Array.isArray(value)) return value.forEach((child) => visit(child, parent));
      if (!value?.props) return;
      if (typeof value.type === 'function') return visit(value.type(value.props), parent);
      const label = value.props.accessibilityLabel === 'Bill options' ? 'Bill options' : value.props.children?.props?.children;
      if (value.type === 'Pressable' && typeof label === 'string') found.set(label, { ...value.props, parent });
      visit(value.props.children, value.type === 'Fragment' ? parent : value);
    }
    visit(components.BillEvents({ events: [event], today: date, initialExpanded: event, ...actions, ...props }));
    return found;
  }

  const compare = modules['@mintea/core'].canCompareBill;
  modules['@mintea/core'].canCompareBill = (plan) => plan?.state === 'tracked' && !plan.cancellation_effective_date;
  try {
    for (const [width, fontScale] of [[320, 1], [640, 2]]) {
      dimensions = { width, fontScale };
      const compact = render(due);
      assert.deepEqual(labels(compact), ['Mark paid', 'Move date', 'Skip this payment', 'Bill options']);
      for (const control of compact.values()) assert.match(control.className, /min-h-11/);
      assert.match(compact.get('Mark paid').className, /bg-mint-700/);
      const options = compact.get('Bill options');
      assert.equal(options.accessibilityRole, 'button');
      assert.equal(options['aria-expanded'], false);
      assert.equal(options.accessibilityState.expanded, false);
      assert.match(options.parent.props.className, /flex-wrap/);
      const opener = {};
      compact.get('Mark paid').onPress({ currentTarget: opener });
      compact.get('Move date').onPress();
      compact.get('Skip this payment').onPress({ currentTarget: opener });
      assert.deepEqual(calls.splice(0), [['status', due, 'paid', opener], ['move', due], ['status', due, 'skipped', opener]]);
      const paymentReview = (event) => ({ dates: new Map([[event.bill.id, [event]]]), open: (entry) => calls.push(['review', entry]) });
      const choices = render(due, { paymentReview: paymentReview(due) });
      assert.ok(choices.has('Mark paid'));
      choices.get('Match posted payment').onPress();
      assert.deepEqual(calls.splice(0), [['review', due]]);
      const confirmed = {
        ...due, status: 'posted', paymentId: 'posted', override: { moved_date: date, ignored_payment_ids: [] },
        reviewedPaymentMatch: { payment_date: date, payment_id: 'posted', amount_cents: 3725 },
      };
      const matched = render(confirmed, { paymentReview: paymentReview(confirmed) });
      for (const label of ['Not this payment', 'Review move', 'Mark paid', 'Skip this payment', 'Match posted payment']) {
        assert.equal(matched.has(label), false, label);
      }
      matched.get('Remove match').onPress();
      assert.deepEqual(calls.splice(0), [['review', confirmed]]);
      assert.equal(render(confirmed, { paymentStatusPending: true, paymentReview: paymentReview(confirmed) }).get('Remove match').disabled, true);
      for (const status of ['expected', 'paid', 'skipped', 'posted']) {
        const moved = { ...due, status, paymentId: status === 'posted' ? 'posted-payment' : undefined,
          override: { moved_date: date, ignored_payment_ids: [] } };
        const movedActions = render(moved);
        assert.equal(movedActions.has('Move date'), false);
        movedActions.get('Review move').onPress();
        assert.deepEqual(calls.splice(0), [['move', moved]]);
      }
      options.onPress();
      const open = render(due);
      assert.deepEqual(labels(open), [...labels(compact), 'Edit schedule', 'Compare prices', 'Hide bill']);
      assert.equal(open.get('Bill options')['aria-expanded'], true);
      assert.equal(open.get('Bill options')['aria-controls'], open.get('Edit schedule').parent.props.nativeID);
      open.get('Edit schedule').onPress();
      open.get('Compare prices').onPress();
      open.get('Hide bill').onPress();
      assert.deepEqual(calls.splice(0), [['edit', bill], ['compare', bill], ['hide', bill]]);
      let returnedFocus = 0;
      open.get('Bill options').ref.current = { focus: () => { returnedFocus++; } };
      const panel = open.get('Edit schedule').parent.props;
      const escape = () => ({
        key: 'Escape', defaultPrevented: false, stopped: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; },
      });
      const keyDown = escape();
      panel.onKeyDown(keyDown);
      assert.equal(keyDown.stopped, true);
      assert.equal(returnedFocus, 0);
      panel.onKeyUp(escape());
      assert.equal(returnedFocus, 1);
      const collapsed = render(due).get('Bill options');
      assert.equal(collapsed.onKeyDown, undefined);
      collapsed.onPress();
      const trigger = render(due).get('Bill options');
      trigger.ref.current = { focus: () => { returnedFocus++; } };
      const triggerEscape = escape();
      trigger.onKeyDown(triggerEscape);
      assert.equal(triggerEscape.stopped, true);
      trigger.onKeyUp(escape());
      assert.equal(returnedFocus, 2);
      assert.equal(render(due).has('Edit schedule'), false);
      const paid = { ...due, status: 'paid' };
      const review = render(paid);
      assert.deepEqual(labels(review), ['Undo mark paid', 'Bill options']);
      review.get('Undo mark paid').onPress({ currentTarget: opener });
      assert.deepEqual(calls.splice(0), [['status', paid, 'expected', opener]]);
      assert.equal(render(due, { isSaving: true }).get('Mark paid').disabled, true);
      assert.deepEqual(labels(render({ ...due, status: 'skipped' })), ['Undo skip', 'Bill options']);
      assert.deepEqual(labels(render({ ...due, status: 'posted', paymentId: 'matched' })), ['Not this payment', 'Bill options']);
      const full = { ...due, status: 'posted', paymentId: 'matched',
        override: { ignored_payment_ids: Array.from({ length: 20 }, (_, index) => String(index)) } };
      const atLimit = render(full, { onMatch: (...args) => calls.push(['match', ...args]) });
      assert.deepEqual(labels(atLimit), ['Recheck matches', 'Bill options']);
      atLimit.get('Recheck matches').onPress();
      assert.deepEqual(calls.splice(0), [['match', full, false]]);
      assert.deepEqual(labels(render({ ...due, override: { ignored_payment_ids: ['ignored'] } })),
        ['Mark paid', 'Move date', 'Skip this payment', 'Recheck matches', 'Bill options']);
    }

    dimensions = { width: 1024, fontScale: 1 };
    assert.deepEqual(labels(render(due)), ['Mark paid', 'Move date', 'Skip this payment', 'Edit schedule', 'Compare prices', 'Hide bill']);

    dimensions = { width: 320, fontScale: 1 };
    const hidden = { ...due, bill: { ...bill, plan: { ...bill.plan, state: 'hidden' } } };
    assert.deepEqual(labels(render(hidden)), ['Restore bill']);
    const cancelled = { ...due, bill: { ...bill, plan: { ...bill.plan, cancellation_effective_date: date } } };
    assert.equal(render(cancelled).has('View cancellation'), true);
    assert.equal(render(cancelled).has('Bill options'), false);
    assert.deepEqual(labels(render(due, { onDismiss() {} })), ['Mark paid', 'Move date', 'Skip this payment', 'Dismiss for now']);
  } finally {
    optionsOpen = false;
    modules['@mintea/core'].canCompareBill = compare;
  }
});
