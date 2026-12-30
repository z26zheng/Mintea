import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as budget from '../packages/core/src/domain/budget.ts';
import * as dates from '../packages/core/src/domain/dates.ts';
import { formatExactMoney } from '../packages/core/src/domain/money.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';
import * as creationIds from '../apps/mintea/lib/billCreationStore.ts';
import * as choices from '../apps/mintea/lib/choiceKeyboard.ts';
import * as keyboard from '../apps/mintea/lib/formKeyboard.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import * as recovery from '../apps/mintea/lib/subscriptionRateCreationStore.ts';
import * as evidence from '../apps/mintea/components/subscriptionRateEvidence.ts';

const source = readFileSync(new URL('../apps/mintea/components/SubscriptionRateReviewDialog.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
const rateQuerySource = readFileSync(new URL('../apps/mintea/lib/subscriptionRates.ts', import.meta.url), 'utf8');
const { outputText: rateQueryModule } = ts.transpileModule(rateQuerySource, { compilerOptions: { module: ts.ModuleKind.CommonJS } });

const today = '2026-12-26';
const userId = '12345678-1234-4234-8234-000000000001';
const householdId = '12345678-1234-4234-8234-000000000002';
const billId = '12345678-1234-4234-8234-000000000003';
const accountId = '12345678-1234-4234-8234-000000000004';
const plan = { id: billId, account_id: accountId, amount_cents: 1500, currency: 'EUR', name: 'Example plan',
  updated_at: 'revision-one', anchor_date: '2026-01-26', cadence: 'monthly' };
const scope = { userId, householdId, billId };
const providerTerms = 'My provider confirmed this amount';
const comparableTerms = 'The first charge covers a full period';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const posted = { payment_id: randomUUID(), payment_date: today, payment_cents: 999, payment_revision: 'payment-one',
  description: 'First charge' };
const rate = { id: randomUUID(), bill_id: billId, plan_revision: plan.updated_at, current: true, comparable: true,
  baseline_cents: 1500, confirmed_cents: 999, currency: 'EUR', first_charge_on: today, cadence: plan.cadence,
  revision: 1, payment_id: null, payment_date: null, payment_cents: null };
const reviewedRate = { ...rate, revision: 2, payment_id: posted.payment_id, payment_date: posted.payment_date,
  payment_cents: posted.payment_cents };

function device() {
  const values = new Map();
  return {
    values,
    async getItem(key) { return values.get(key) ?? null; },
    async updateIfCurrent(key, matches, updates) {
      if (!matches(values.get(key) ?? null)) return false;
      for (const [name, value] of updates) {
        if (value === null) values.delete(name);
        else values.set(name, value);
      }
      return true;
    },
  };
}

function dialog({ storage = device(), change = async () => {}, finish = async () => {}, refresh = async () => [],
  candidates, verifyPayments = async () => [], useRateQuery, readRates } = {}) {
  const slots = [];
  let effects;
  let cursor = 0;
  const auth = { client: {}, sessionScope: {}, isCurrentSession: () => true };
  const requests = [];
  const props = { ...scope, plan, today, nextDue: today, visible: true,
    close: () => { props.visible = false; } };
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) { return react.useState(() => ({ current: initial }))[0]; },
    useEffect(effect, deps) {
      const i = cursor++;
      const current = slots[i];
      if (current && deps.every((value, index) => Object.is(value, current.deps[index]))) return;
      effects.push(() => {
        current?.cleanup?.();
        slots[i] = { deps, cleanup: effect() };
      });
    },
  };
  const element = (type, props) => ({ type, props });
  const exports = {};
  const rateQueries = {};
  const rateModules = {
    '@tanstack/react-query': { useQuery: useRateQuery ?? (() => ({
      data: props.review ? [props.review] : [], isSuccess: true, isFetchedAfterMount: true,
      refetch: async () => ({ data: await refresh() }),
    })) },
    '@mintea/core': { readSubscriptionRateReviews: readRates },
    './auth': { useAuth: () => auth },
    './requestDeadline': deadlines,
  };
  new Function('require', 'exports', rateQueryModule)((name) => rateModules[name], rateQueries);
  const modules = {
    react,
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@tanstack/react-query': { useQuery: () => ({ data: candidates }) },
    'expo-crypto': { randomUUID },
    '@mintea/core': {
      ...budget, ...dates, formatExactMoney, addBillDays,
      isBillSavingsAmount: (value) => Number.isSafeInteger(value) && Math.abs(value) <= 1_000_000_000_000,
      changeSubscriptionRateReview: (_client, household, input, signal) => {
        requests.push([household, input]);
        return change(input, signal);
      },
      finishSubscriptionRateReviewCreate: (_client, household, id, signal) => finish(household, id, signal),
      listSubscriptionRateReviewPayments: (_client, household, review, signal) => verifyPayments(household, review, signal),
    },
    '../lib/auth': { useAuth: () => auth },
    '../lib/theme': { useTheme: () => ({ colors: { accent: 'accent', textMuted: 'muted' } }) },
    '../lib/billCreationStore': creationIds,
    '../lib/choiceKeyboard': choices,
    '../lib/formKeyboard': keyboard,
    '../lib/requestDeadline': deadlines,
    '../lib/sessionStorage': { sessionStorage: storage },
    '../lib/subscriptionRateCreationStore': recovery,
    '../lib/subscriptionRates': rateQueries,
    './subscriptionRateEvidence': evidence,
    './BillDateInput': { BillDateInput: 'BillDateInput' },
    './BillEditor': { BillDialog: 'BillDialog' },
    './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
    './ui': { Button: 'Button', DecorativeIcon: 'DecorativeIcon', ErrorNotice: 'ErrorNotice', Field: 'Field', Loading: 'Loading' },
  };
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  function render() {
    cursor = 0;
    effects = [];
    const root = exports.SubscriptionRateReviewDialog(props);
    const nodes = [];
    function collect(node) {
      if (Array.isArray(node)) node.forEach(collect);
      else if (node?.props) {
        if (typeof node.type === 'function') collect(node.type(node.props));
        else {
          nodes.push(node);
          collect(node.props.children);
        }
      }
    }
    collect(root);
    effects.forEach((effect) => effect());
    const find = (type, label) => nodes.find((node) => node.type === type && (!label || node.props.label === label))?.props;
    return {
      button: (label) => find('Button', label),
      field: find('Field'),
      date: find('BillDateInput'),
      modal: root.props,
      notice: find('ErrorNotice'),
      group: nodes.find(({ props }) => props.accessibilityRole === 'radiogroup')?.props,
      radio: (description) => nodes.find(({ type, props }) => type === 'Pressable' && props.accessibilityRole === 'radio' &&
        props.accessibilityLabel.includes(description))?.props,
      text: nodes.filter(({ type }) => type === 'Text').flatMap(({ props }) => props.children).join(' '),
      consent: (label) => nodes.find(({ type, props }) => type === 'Pressable' &&
        props.accessibilityRole === 'checkbox' && props.children.some(({ props }) => props.children?.startsWith?.(label)))?.props,
    };
  }
  return {
    auth, props, requests, render,
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
    async open() { render(); await tick(); return render(); },
  };
}

function enter(view, value = '9,99') {
  view.render().field.onChangeText(value);
  view.render().consent(providerTerms).onPress();
  view.render().consent(comparableTerms).onPress();
}

function assertChecked(control, checked) {
  const { Pressable } = createRequire(import.meta.url)('react-native-web');
  const output = renderToStaticMarkup(createElement(Pressable, { ...control, children: null }));
  assert.equal(control.accessibilityState.checked, checked);
  assert.ok(output.includes(`role="${control.accessibilityRole}"`));
  assert.ok(output.includes(`aria-checked="${checked}"`));
  assert.ok(output.includes(`aria-label="${control.accessibilityLabel}"`));
}

test('native and web consent follow the visible checkmarks, including resets after edits', async () => {
  const view = dialog();
  const initial = await view.open();
  for (const terms of [providerTerms, comparableTerms]) assertChecked(initial.consent(terms), false);
  enter(view);
  for (const terms of [providerTerms, comparableTerms]) assertChecked(view.render().consent(terms), true);
  view.render().date.onChange('2026-12-27');
  for (const terms of [providerTerms, comparableTerms]) assertChecked(view.render().consent(terms), false);
});

test('posted charge selection has one enabled Tab stop and drops a stale payment revision', async () => {
  const next = { ...posted, payment_id: randomUUID(), description: 'Alternative' };
  const candidates = [posted, next, { ...next, payment_id: randomUUID(), description: 'Another debit' }];
  const view = dialog({ candidates });
  view.props.review = reviewedRate;
  (await view.open()).button('Change reviewed charge').onPress();
  const initial = view.render();
  assert.equal(initial.group.onKeyDown, choices.moveInlineRadio);
  assertChecked(initial.radio(posted.description), true);
  assertChecked(initial.radio(next.description), false);
  const stops = () => candidates.map(({ description }) => view.render().radio(description).tabIndex);
  assert.deepEqual(stops(), [-1, 0, -1]);
  initial.radio('Another debit').onPress();
  assertChecked(view.render().radio(posted.description), false);
  assertChecked(view.render().radio('Another debit'), true);
  assert.deepEqual(stops(), [-1, -1, 0]);
  candidates[2] = { ...candidates[2], payment_revision: 'replaced' };
  assertChecked(view.render().radio('Another debit'), false);
  assertChecked(view.render().radio(posted.description), true);
  assert.deepEqual(stops(), [-1, 0, -1]);
  assert.equal(view.render().button('Replace reviewed charge').disabled, true);
});

test('the pending rate store scopes one opaque request to its reader, household and bill', async () => {
  const storage = device();
  const store = recovery.createSubscriptionRateCreationStore(storage);
  const id = randomUUID();
  const replacement = randomUUID();
  const { signal } = new AbortController();
  assert.deepEqual(await Promise.all([store.reserve(scope, id, signal), store.reserve(scope, replacement, signal)]), [id, id]);
  assert.deepEqual([...storage.values.values()], [id]);
  assert.equal(await store.read({ ...scope, userId: randomUUID() }), null);
  assert.equal(await store.read({ ...scope, householdId: randomUUID() }), null);
  assert.equal(await store.read({ ...scope, billId: randomUUID() }), null);
  await store.forget(scope, replacement, signal);
  assert.equal(await store.read(scope), id);
  await store.forget(scope, id, signal);
  assert.equal(await store.read(scope), null);
});

test('rate entry accepts a localized decimal and rejects ambiguous precision, with fresh consent after edits', async () => {
  const view = dialog();
  await view.open();
  for (const value of ['0,005', '9.999']) {
    enter(view, value);
    assert.match(view.render().field.error, /two decimal places/);
    assert.equal(view.render().button('Save confirmed rate').disabled, true);
  }
  enter(view);
  assert.equal(view.render().button('Save confirmed rate').disabled, false);
  view.render().date.onChange('2026-12-27');
  assert.equal(view.render().button('Save confirmed rate').disabled, true);
  assert.equal(view.render().consent(comparableTerms).accessibilityState.checked, false);
  view.render().consent(providerTerms).onPress();
  view.render().consent(comparableTerms).onPress();
  view.render().field.onChangeText('8,75');
  assert.equal(view.render().consent(comparableTerms).accessibilityState.checked, false);
  assert.equal(view.render().button('Save confirmed rate').disabled, true);
  view.render().consent(providerTerms).onPress();
  view.render().button('Save confirmed rate').onPress();
  await tick();
  const [, request] = view.requests[0];
  assert.equal(request.confirmedCents, 875);
  assert.equal(request.firstChargeOn, '2026-12-27');
  assert.equal(request.comparable, false);
});

test('a changed plan requires a fresh draft before sending already reviewed terms', async () => {
  const view = dialog();
  await view.open();
  enter(view);
  const staleSave = view.render().button('Save confirmed rate');
  view.props.plan = { ...plan, updated_at: 'revision-two', amount_cents: 2000 };
  const stale = view.render();
  staleSave.onPress();
  assert.deepEqual(view.requests, []);
  assert.equal(stale.button('Save confirmed rate'), undefined);
  stale.button('Review current schedule').onPress();
  const current = view.render();
  assert.equal(current.field.value, '');
  assert.equal(current.consent(providerTerms).accessibilityState.checked, false);
  assert.equal(current.consent(comparableTerms).accessibilityState.checked, false);
  assert.match(current.text, /€20\.00/);
});

test('a lost create reply survives closing, checks the exact fence and only then allows another save', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = device();
  const stalled = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const fenced = new Set();
  const writes = [];
  const first = dialog({ storage, change: async (input) => {
    ready.resolve(input.id);
    await stalled.promise;
    if (!fenced.has(input.id)) writes.push(input.id);
  } });
  await first.open();
  enter(first);
  first.render().button('Save confirmed rate').onPress();
  const id = await ready.promise;
  assert.deepEqual([...storage.values.values()], [id]);
  t.mock.timers.tick(10_000);
  await tick();
  const timedOut = first.render();
  assert.equal(timedOut.modal.busy, false);
  timedOut.modal.onClose();
  first.unmount();

  const returned = dialog({ storage, finish: async (household, requestId) => {
    assert.equal(household, householdId);
    fenced.add(requestId);
  } });
  const pending = await returned.open();
  assert.equal(pending.button('Save confirmed rate'), undefined);
  pending.button('Check saved rate').onPress();
  await tick();
  assert.deepEqual([...fenced], [id]);
  assert.deepEqual([...storage.values.values()], []);
  assert.match(returned.render().text, /No confirmed rate is saved/);
  assert.ok(returned.render().button('Save confirmed rate'));
  stalled.resolve();
  await tick();
  assert.deepEqual(writes, []);
});

test('checking a committed create removes only its saved request marker', async () => {
  const storage = device();
  const store = recovery.createSubscriptionRateCreationStore(storage);
  const id = randomUUID();
  const otherScope = { ...scope, billId: randomUUID() };
  const otherId = randomUUID();
  const { signal } = new AbortController();
  await store.reserve(scope, id, signal);
  await store.reserve(otherScope, otherId, signal);
  const reviewed = { id, bill_id: billId, plan_revision: plan.updated_at, current: true, currency: plan.currency,
    baseline_cents: 1500, confirmed_cents: 999, first_charge_on: today, cadence: plan.cadence };
  const checked = [];
  const view = dialog({ storage, finish: async (_household, request) => { checked.push(request); }, refresh: async () => {
    view.props.review = reviewed;
    return [reviewed];
  } });
  const pending = await view.open();
  assert.match(pending.text, /Check the earlier save before entering a new rate/);
  pending.button('Check saved rate').onPress();
  await tick();
  assert.deepEqual(checked, [id]);
  assert.deepEqual(view.requests, []);
  assert.deepEqual([...storage.values.values()], [otherId]);
  assert.match(view.render().text, /Confirmed rate saved/);
  assert.equal(view.render().button('Save confirmed rate'), undefined);
});

test('a stalled rate refresh leaves the check action and Close available', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const review = { id: randomUUID(), bill_id: billId, plan_revision: plan.updated_at, current: true, baseline_cents: 1500,
    confirmed_cents: 999, currency: 'EUR', first_charge_on: today, cadence: plan.cadence, payment_id: null };
  const paused = Promise.withResolvers();
  const view = dialog({ refresh: () => paused.promise });
  view.props.review = review;
  await view.open();
  view.render().button('Remove saved rate').onPress();
  view.render().button('Confirm removal').onPress();
  await tick();
  assert.equal(view.render().modal.busy, true);
  t.mock.timers.tick(10_000);
  await tick();
  assert.equal(view.render().modal.busy, false);
  view.render().button('Check saved rate').onPress();
  await tick();
  t.mock.timers.tick(10_000);
  await tick();
  const retry = view.render();
  assert.equal(retry.modal.busy, false);
  assert.equal(retry.button('Check saved rate').disabled, false);
  retry.modal.onClose();
  assert.equal(view.props.visible, false);
  paused.resolve([]);
});

test('a late create reply cannot refresh or erase pending data after the login changes', async () => {
  const storage = device();
  const response = Promise.withResolvers();
  const started = Promise.withResolvers();
  let reads = 0;
  const view = dialog({
    storage,
    change: (input) => { started.resolve(input.id); return response.promise; },
    refresh: async () => { reads++; return []; },
  });
  await view.open();
  enter(view);
  view.render().button('Save confirmed rate').onPress();
  const id = await started.promise;
  view.auth.sessionScope = {};
  view.props.userId = randomUUID();
  view.props.plan = { ...plan, user_id: view.props.userId };
  await view.open();
  response.resolve();
  await tick();
  assert.equal(reads, 0);
  assert.deepEqual([...storage.values.values()], [id]);
  const signedIn = view.render();
  assert.equal(signedIn.button('Check saved rate'), undefined);
  assert.equal(signedIn.field.value, '');
  assert.equal(signedIn.consent(providerTerms).accessibilityState.checked, false);
});

test('reopening while Subscriptions stays mounted reads the shared cache before showing savings', async (t) => {
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  const key = ['transactions', 'subscription-rate-reviews', userId, householdId];
  cache.setQueryData(key, [reviewedRate]);
  const returned = Promise.withResolvers();
  let reads = 0;
  const read = () => ++reads === 1 ? Promise.resolve([reviewedRate]) : returned.promise;
  const list = new QueryObserver(cache, { queryKey: key, queryFn: read });
  t.after(list.subscribe(() => {}));
  t.after(() => cache.clear());
  function openRateDialog() {
    let observer;
    let unsubscribe;
    const view = dialog({ readRates: read, useRateQuery(options) {
      if (!observer) {
        observer = new QueryObserver(cache, options);
        unsubscribe = observer.subscribe(() => {});
      }
      return observer.getCurrentResult();
    } });
    return { view, close() { view.unmount(); unsubscribe(); } };
  }

  const first = openRateDialog();
  assert.match((await first.view.open()).text, /€5\.01\s+less/);
  first.close();
  assert.equal(reads, 1);
  const reopened = openRateDialog();
  t.after(reopened.close);
  assert.doesNotMatch((await reopened.view.open()).text, /€5\.01\s+less|Reviewed charge/);
  assert.equal(reads, 2);
  returned.resolve([{ ...rate, revision: 3, evidence_needs_review: true }]);
  await tick();
  const current = reopened.view.render();
  assert.doesNotMatch(current.text, /€5\.01\s+less|Reviewed charge/);
  assert.match(current.text, /reviewed charge changed/);
  assert.ok(current.button('Check posted charges'));
});

test('the picker keeps the current charge visible and prevents confirming it again', async () => {
  const view = dialog({ candidates: [posted] });
  view.props.review = reviewedRate;
  (await view.open()).button('Change reviewed charge').onPress();
  const picker = view.render();
  assert.match(picker.text, /Currently reviewed charge/);
  assert.deepEqual(picker.radio(posted.description).accessibilityState, { checked: true, disabled: true });
  assertChecked(picker.radio(posted.description), true);
  assert.equal(picker.radio(posted.description).tabIndex, -1);
  assert.equal(picker.button('Replace reviewed charge').disabled, true);
  assert.deepEqual(view.requests, []);
});

test('checking an interrupted confirmation requires the next review revision and exact posted debit revision', async (t) => {
  const cases = [
    { name: 'unchanged review', saved: rate, verified: false, list: false },
    { name: 'later review revision', saved: { ...reviewedRate, revision: 3 }, verified: false, list: false },
    { name: 'edited debit confirmed elsewhere', saved: reviewedRate, payments: [{ ...posted, payment_revision: 'payment-two' }], verified: false, list: true },
    { name: 'indistinguishable debit found', saved: reviewedRate, payments: [posted, { ...posted, payment_id: randomUUID() }], verified: false, list: true },
    { name: 'same debit at the selected revision', saved: reviewedRate, payments: [posted], verified: true, list: true },
  ];
  for (const { name, saved, payments, verified, list } of cases) {
    await t.test(name, async () => {
      const checks = [];
      const view = dialog({
        candidates: [posted],
        change: async () => { throw new Error('Lost confirmation reply'); },
        refresh: async () => { view.props.review = saved; return [saved]; },
        verifyPayments: async (household, review) => {
          checks.push([household, review.revision]);
          return payments;
        },
      });
      view.props.review = rate;
      (await view.open()).button('Check posted charges').onPress();
      view.render().radio(posted.description).onPress();
      view.render().button('Confirm first charge').onPress();
      await tick();
      view.render().button('Check saved rate').onPress();
      await tick();
      assert.match(view.render().text, verified ? /Posted charge reviewed\./ : /change could not be verified/);
      assert.deepEqual(checks, list ? [[householdId, 2]] : []);
      assert.equal(view.requests.length, 1);
    });
  }
});
