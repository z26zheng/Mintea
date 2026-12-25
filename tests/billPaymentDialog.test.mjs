import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const source = new URL('../apps/mintea/components/BillPaymentDialog.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const node = (type, props, key) => ({ type, props, key });
const shared = { userId: 'owner', householdId: 'home' };
const sample = {
  bill_id: 'bill', payment_id: 'transaction', nominal_date: '2026-12-18', payment_date: '2026-12-22',
  plan_revision: 'plan', occurrence_revision: 'mark', payment_revision: 'ledger', review_token: 'proof',
  amount_cents: 1995, payment_description: 'Forest network',
};
const plan = { id: 'bill', user_id: 'owner', household_id: 'home', updated_at: 'plan', state: 'tracked' };
const key = ['recurring-bill-plans', 'owner', 'home'];

function dialog({ remove = false, wait = 5_000 } = {}) {
  const event = {
    bill: { id: 'bill', currency: 'USD', accountId: 'account', accountName: 'Checking', name: 'Broadband', plan },
    date: remove ? sample.payment_date : '2026-12-24', nominalDate: sample.nominal_date, status: remove ? 'posted' : 'expected',
    amountCents: sample.amount_cents, override: { moved_date: '2026-12-24', updated_at: 'mark' },
    reviewedPaymentMatch: remove ? sample : undefined,
  };
  const calls = { saves: [], reads: [], done: [], invalidations: [], closes: 0 };
  const props = { event, latest: event, today: '2026-12-24', scope: shared, refreshing: false, visible: true,
    onClose() { calls.closes++; }, onDone(...args) { calls.done.push(args); } };
  const auth = { client: {}, mfaStatus: 'ready', session: { user: { id: 'owner' } }, current: true, isCurrentSession: () => auth.current };
  const query = { data: [sample], isFetching: false, refetch() {} };
  const operations = {
    choices: async () => [sample],
    save: async () => sample,
    read: async () => ({ plans: [plan], reviewedPaymentMatches: [sample] }),
  };
  const slots = [];
  let cursor;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (fn) => { slots[index] = typeof fn === 'function' ? fn(slots[index]) : fn; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useLayoutEffect(fn, dependencies) {
      const index = cursor++;
      if (slots[index] && dependencies.every((value, i) => slots[index].deps[i] === value)) return;
      slots[index]?.cleanup?.();
      slots[index] = { deps: dependencies, cleanup: fn() };
    },
  };
  const modules = {
    react,
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { View: 'View', Pressable: 'Pressable', Text: 'Text' },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: ({ queryKey }) => calls.invalidations.push(queryKey) }),
      useQuery: (options) => { calls.query = options; return query; },
    },
    'expo-crypto': { randomUUID: () => 'reviewed-request' },
    '@mintea/core': {
      addBillDays, formatFullDate, formatMoney, queryKeys: { notifications: ['notifications'] },
      billPlansQuery: () => ({ queryKey: key }),
      fetchBillPaymentChoices: (...args) => operations.choices(...args),
      saveReviewedBillPaymentMatch: (...args) => { calls.saves.push(args); return operations.save(...args); },
      fetchBillTracking: (...args) => { calls.reads.push(args); return operations.read(...args); },
    },
    '../lib/auth': { useAuth: () => auth },
    '../lib/requestDeadline': { withQueryDeadline,
      withRequestDeadline: (fn, message, _, controller) => withRequestDeadline(fn, message, wait, controller) },
    './BillEditor': { BillDialog: 'BillDialog' },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Loading: 'Loading' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  function render() {
    cursor = 0;
    const elements = [];
    const tree = exports.BillPaymentDialog(props);
    function visit(n) {
      if (Array.isArray(n)) return n.map(visit).join(' ');
      if (typeof n === 'string') return n;
      if (!n?.props) return '';
      elements.push(n);
      return `${visit(n.props.children)} ${visit(n.props.footer)}`.trim();
    }
    const text = visit(tree);
    const controls = elements.filter(({ type }) => type === 'Pressable' || type === 'Button').map(({ props }) => props);
    const find = (name) => controls.find((button) => typeof name === 'string' ? button.label === name : name.test(button.accessibilityLabel));
    return { ...tree.props, text, controls, find, press(name) {
      const control = find(name);
      assert.ok(control, String(name));
      control.onPress();
    } };
  }
  const choose = () => render().press(/^Review Forest network/);
  return { props, auth, calls, query, operations, render, choose };
}

test('the selection and confirmation name the exact account, debit, effective due date and posting date', async () => {
  const ui = dialog();
  const choices = ui.render();
  assert.deepEqual(ui.calls.query.queryKey, [...key, 'payment-candidates', 'bill', '2026-12-18', 'plan', 'mark', '2026-12-24']);
  assert.equal(ui.calls.query.retry, false);
  assert.equal(ui.calls.query.gcTime, 0);
  assert.match(choices.text, /Broadband.*\$19\.95.*Due.*December 24, 2026.*Checking.*Forest network.*December 22, 2026/);
  assert.equal(choices.find('Confirm match'), undefined);
  assert.deepEqual(choices.footer.props.children.filter(Boolean).map(({ props }) => props.label), ['Cancel']);
  ui.choose();
  const confirmation = ui.render();
  assert.match(confirmation.text, /No money moves/);
  assert.deepEqual(confirmation.footer.props.children.filter(Boolean).map(({ props }) => props.label), ['Confirm match', 'Cancel']);
  assert.notEqual(choices.focusKey, confirmation.focusKey);
  confirmation.press('Choose another payment');
  const returning = ui.render();
  assert.ok(returning.focusTarget);
  assert.equal(returning.focusTarget, returning.find(/^Review Forest network/).ref);
  ui.choose();
  ui.render().press('Cancel');
  assert.equal(ui.calls.closes, 1);
  assert.deepEqual(ui.calls.saves, []);
});

test('selecting a payment writes once only after explicit confirmation and refreshes affected readers', async () => {
  const ui = dialog();
  ui.choose();
  const step = ui.render();
  step.press('Confirm match');
  step.press('Confirm match');
  ui.render().onClose();
  assert.equal(ui.calls.closes, 0);
  await setImmediate();
  assert.equal(ui.calls.saves.length, 1);
  assert.deepEqual(ui.calls.saves[0].slice(1, 5), [shared, sample, 'reviewed-request', false]);
  assert.deepEqual(ui.calls.invalidations, [key, ['notifications']]);
  assert.equal(ui.calls.done[0][1], sample.payment_id);
});

test('reviewing a detected renewal uses the historical posting amount and keeps its due date distinct', async () => {
  const ui = dialog();
  const renewal = { ...sample, payment_date: '2026-12-17' };
  ui.props.event.amountCents = 2495;
  ui.props.event.reviewableDetectedPayment = { id: renewal.payment_id, date: renewal.payment_date, amountCents: renewal.amount_cents };
  ui.query.data = [renewal];
  ui.operations.choices = async () => [renewal];
  const choices = ui.render();
  assert.deepEqual(await ui.calls.query.queryFn({ signal: new AbortController().signal }), [renewal]);
  assert.match(choices.text, /\$19\.95.*Due\s+December 24, 2026.*Forest network.*Posted\s+December 17, 2026/);
  assert.doesNotMatch(choices.text, /\$24\.95/);
  ui.choose();
  assert.ok(ui.render().find('Confirm match'));
  ui.props.latest = { ...ui.props.event, reviewableDetectedPayment: { ...ui.props.event.reviewableDetectedPayment, id: 'different' } };
  assert.equal(ui.render().find('Confirm match'), undefined);
  assert.deepEqual(ui.calls.saves, []);
});

test('a fresh detected-renewal list with another eligible posting invalidates an open confirmation', () => {
  const ui = dialog();
  ui.props.event.reviewableDetectedPayment = { id: sample.payment_id, date: sample.payment_date, amountCents: sample.amount_cents };
  ui.choose();
  const priorConfirm = ui.render().find('Confirm match');
  assert.ok(priorConfirm);

  const other = { ...sample, payment_id: 'another', payment_date: '2026-12-23' };
  ui.query.data = [sample, other];
  const changed = ui.render();
  assert.match(changed.text, /This bill or payment changed/);
  assert.equal(changed.find('Confirm match'), undefined);
  assert.equal(changed.find(/^Review Forest network/), undefined);
  priorConfirm.onPress();
  assert.deepEqual(ui.calls.saves, []);
});

test('removal requires confirmation and retains both the due date and the earlier posting date', async () => {
  const ui = dialog({ remove: true });
  const step = ui.render();
  assert.equal(ui.calls.query.enabled, false);
  assert.match(step.text, /December 24, 2026.*December 22, 2026/);
  assert.deepEqual(step.footer.props.children.filter(Boolean).map(({ props }) => props.label), ['Remove match', 'Keep match']);
  step.press('Keep match');
  assert.equal(ui.calls.closes, 1);
  assert.equal(ui.calls.saves.length, 0);
  const active = dialog({ remove: true });
  active.render().press('Remove match');
  await setImmediate();
  assert.equal(active.calls.saves[0][4], true);
  assert.equal(active.calls.done[0][1], null);
});

test('changed charge proof, schedule, partial history and a stale viewer all block the old confirmation', async () => {
  for (const change of [
    (ui) => { ui.query.data = [{ ...sample, review_token: 'replacement' }]; },
    (ui) => { ui.query.data = [{ ...sample, payment_description: 'Different provider' }]; },
    (ui) => { ui.query.isFetching = true; },
    (ui) => { ui.query.isError = true; },
    (ui) => { ui.props.latest = undefined; },
    (ui) => { ui.props.latest = { ...ui.props.latest, date: '2026-12-25' }; },
    (ui) => { ui.auth.mfaStatus = 'checking'; },
    (ui) => { ui.auth.session.user.id = 'someone-else'; },
  ]) {
    const ui = dialog();
    ui.choose();
    const original = ui.render();
    change(ui);
    assert.equal(ui.render().find('Confirm match'), undefined);
    original.press('Confirm match');
    assert.equal(ui.calls.saves.length, 0);
  }
  const lost = dialog();
  lost.choose();
  const original = lost.render();
  lost.auth.current = false;
  original.press('Confirm match');
  assert.equal(lost.calls.saves.length, 0);
});

test('candidate reads constrain amount, date and revision and stop on cancellation', async () => {
  const ui = dialog();
  ui.render();
  const read = (signal = new AbortController().signal) => ui.calls.query.queryFn({ signal });
  for (const values of [{ amount_cents: 1 }, { payment_date: '2026-12-16' }, { payment_date: '2026-12-25' },
    { occurrence_revision: null }, { plan_revision: 'stale' }, { bill_id: 'other' }]) {
    ui.operations.choices = async () => [{ ...sample, ...values }];
    await assert.rejects(read(), /changed/);
  }
  const hold = Promise.withResolvers();
  const controller = new AbortController();
  ui.operations.choices = () => hold.promise;
  const waiting = read(controller.signal);
  controller.abort();
  await assert.rejects(waiting);
  hold.resolve([sample]);
});

test('a lost reply permits only a fresh read, including repeated unavailable checks and a removed match', async () => {
  for (const remove of [false, true]) {
    const ui = dialog({ remove });
    if (!remove) ui.choose();
    ui.operations.save = async () => { throw new Error('transport'); };
    const confirmation = ui.render();
    confirmation.press(remove ? 'Remove match' : 'Confirm match');
    await setImmediate();
    assert.equal(ui.render().find('Confirm match'), undefined);
    confirmation.press(remove ? 'Remove match' : 'Confirm match');
    ui.operations.read = async () => { throw new Error('still offline'); };
    ui.render().press('Check payment');
    await setImmediate();
    assert.match(ui.render().text, /Couldn’t check the current match/);
    ui.operations.read = async () => ({ plans: [plan], reviewedPaymentMatches: remove ? [] : [sample] });
    ui.render().press('Check payment');
    await setImmediate();
    assert.equal(ui.calls.reads.length, 2);
    assert.equal(ui.calls.saves.length, 1);
    assert.equal(ui.calls.done[0][1], remove ? null : sample.payment_id);
  }
});

test('a rejected stale write offers to check the same due date and keeps that context if the read fails', async () => {
  const ui = dialog();
  ui.choose();
  ui.operations.save = async () => { throw { code: '40001' }; };
  ui.render().press('Confirm match');
  await setImmediate();
  const rejected = ui.render();
  assert.match(rejected.text, /changed before Mintea could save.*Check which payment is matched to this due date/);
  assert.doesNotMatch(rejected.text, /Close this review and check the latest due date/);
  ui.operations.read = async () => { throw new Error('offline'); };
  rejected.press('Check payment');
  await setImmediate();
  assert.match(ui.render().text, /changed before Mintea could save.*Couldn’t check the current match/);
  assert.equal(ui.calls.saves.length, 1);
});

test('a read after an uncertain write can be stopped or dismissed and ignores late results', async () => {
  const ui = dialog();
  ui.choose();
  ui.operations.save = async () => { throw new Error('transport'); };
  const confirmation = ui.render();
  confirmation.press('Confirm match');
  await setImmediate();
  for (const dismiss of [false, true]) {
    const hold = Promise.withResolvers();
    ui.operations.read = () => hold.promise;
    const recovery = ui.render();
    recovery.press('Check payment');
    const checking = ui.render();
    assert.equal(checking.busy, false);
    assert.notEqual(checking.focusKey, recovery.focusKey);
    assert.equal(checking.find('Check payment'), undefined);
    const signal = ui.calls.reads.at(-1).at(-1);
    if (dismiss) checking.onClose();
    else checking.press('Stop checking');
    assert.equal(signal.aborted, true);
    hold.resolve({ plans: [plan], reviewedPaymentMatches: [sample] });
    await setImmediate();
    assert.deepEqual(ui.calls.done, []);
    assert.equal(ui.calls.closes, dismiss ? 1 : 0);
  }
  assert.match(ui.render().text, /Couldn’t confirm this change/);
  assert.ok(ui.render().find('Check payment'));
  confirmation.press('Confirm match');
  assert.equal(ui.calls.saves.length, 1);
});

test('a hidden review aborts a pending write and ignores any late response for the prior user', async () => {
  const ui = dialog();
  const hold = Promise.withResolvers();
  ui.operations.save = () => hold.promise;
  ui.choose();
  ui.render().press('Confirm match');
  const signal = ui.calls.saves[0].at(-1);
  ui.props.visible = false;
  ui.render();
  assert.equal(signal.aborted, true);
  hold.resolve(sample);
  await setImmediate();
  assert.deepEqual(ui.calls.done, []);
  assert.deepEqual(ui.calls.invalidations, []);
  ui.props.visible = true;
  assert.ok(ui.render().find('Check payment'));
});

test('the review names the original date after a move and keeps proof separate from an inferred match', () => {
  const ui = dialog();
  Object.assign(ui.props.event, { date: sample.payment_date, status: 'posted', paymentId: sample.payment_id });
  const view = ui.render();
  assert.match(view.text, /Due.*December 24, 2026.*Originally due.*December 18, 2026/);
  ui.choose();
  assert.ok(ui.render().find('Confirm match'));
  assert.equal(ui.calls.saves.length, 0);
});

test('a changed choice refreshes the list and waits for an explicit new selection', () => {
  const ui = dialog();
  const second = { ...sample, payment_id: 'second', payment_description: 'Another merchant', review_token: 'new proof' };
  ui.query.data = [sample, second];
  ui.choose();
  const original = ui.render();
  ui.query.data = [second];
  ui.render();
  const refreshed = ui.render();
  assert.match(refreshed.text, /selected charge changed.*Another merchant/);
  assert.equal(refreshed.find('Confirm match'), undefined);
  original.press('Confirm match');
  assert.equal(ui.calls.saves.length, 0);
  refreshed.press(/^Review Another merchant/);
  assert.ok(ui.render().find('Confirm match'));
  assert.equal(ui.calls.saves.length, 0);
});

test('same-day debits carry their distinguishing note into confirmation or go to Activity for inspection', () => {
  const ui = dialog();
  const inspected = [];
  ui.props.onInspect = (id) => inspected.push(id);
  const rows = [sample, { ...sample, payment_id: 'other' }];
  ui.query.data = rows.map((row) => ({ ...row, indistinguishable: true }));
  const exact = ui.render();
  assert.equal(exact.find(/^Review Forest/), undefined);
  exact.press(/^Open in Activity.*payment 2 of 2$/);
  assert.deepEqual(inspected, ['other']);
  ui.query.data = rows.map((row, i) => ({ ...row, distinction: i ? 'Work phone' : 'Home phone' }));
  ui.render().press(/^Review Forest.*Work phone$/);
  assert.match(ui.render().text, /Work phone/);
  assert.doesNotMatch(ui.render().text, /Home phone/);
  assert.deepEqual(ui.calls.saves, []);
});

test('a partial history explains why new matches are paused while a confirmed payment remains removable', () => {
  const ui = dialog();
  ui.choose();
  const selected = ui.render();
  ui.props.partialHistory = true;
  const limited = ui.render();
  assert.equal(limited.focusKey, 'partial');
  assert.equal(ui.calls.query.enabled, false);
  assert.match(limited.text, /part of your payment history.*Activity/);
  assert.doesNotMatch(limited.text, /changed|Forest|Checking|Broadband/);
  assert.ok(limited.find('Close review'));
  selected.press('Confirm match');
  assert.equal(ui.calls.saves.length, 0);

  const remove = dialog({ remove: true });
  remove.props.partialHistory = true;
  assert.ok(remove.render().find('Remove match'));
});

test('an unavailable history hides old private details and keeps a close action during the refresh', () => {
  const ui = dialog();
  ui.choose();
  ui.props.refreshing = true;
  ui.props.latest = undefined;
  const pending = ui.render();
  assert.equal(pending.focusKey, 'reading');
  assert.ok(pending.find('Close review'));
  assert.equal(pending.visible, true);
  assert.equal(pending.busy, false);
  assert.doesNotMatch(pending.text, /Forest|Checking|Broadband/);
  ui.props.unavailable = true;
  ui.props.refreshing = false;
  const failed = ui.render();
  assert.notEqual(failed.focusKey, pending.focusKey);
  assert.equal(failed.visible, true);
  assert.doesNotMatch(failed.text, /Forest|Checking|Broadband/);
  failed.onClose();
  assert.equal(ui.calls.closes, 1);
  assert.equal(ui.calls.saves.length, 0);
});
