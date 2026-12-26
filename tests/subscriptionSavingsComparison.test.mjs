import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatFullDate, formatShortDate, formatMonthLabel } from '../packages/core/src/domain/dates.ts';
import { formatExactMoney, formatMoney } from '../packages/core/src/domain/money.ts';
import { addBillDays, buildRecurringWorkspace, subscriptionCalendarMonths, subscriptionReviewAgenda } from '../packages/core/src/domain/recurring.ts';
import { selectedSubscriptionSavings, subscriptionSavingsOptions } from '../apps/mintea/components/subscriptionSavingsComparison.ts';

const TODAY = '2028-02-29';
const scope = { userId: 'reader', householdId: 'home' };
const plan = (id, changes = {}) => ({
  id, user_id: scope.userId, household_id: scope.householdId, account_id: 'checking', updated_at: 'initial',
  name: id, classification: 'subscription', cadence: 'monthly', currency: 'USD', amount_cents: 1500,
  anchor_date: '2028-01-31', month_anchor_day: 31, state: 'tracked', source_payment_id: null,
  evidence_ids: [], cancellation_effective_date: null, ...changes,
});
const override = (bill_id, nominal_date, status, moved_date = null) => ({ bill_id, nominal_date, status, moved_date });

function agenda(plans, { overrides = [], ledger = [], adjust = (events) => events } = {}) {
  const workspace = buildRecurringWorkspace({ plans, overrides, ledger, accounts: [{ id: 'checking', name: 'Checking' }],
    detected: [], today: TODAY });
  return subscriptionReviewAgenda(workspace.bills, adjust(workspace.events), TODAY, true);
}

test('comparison uses effective upcoming charges and anniversary boundaries and keeps currencies separate', () => {
  const data = agenda([
    plan('monthly'), plan('weekly', { cadence: 'weekly', anchor_date: TODAY, amount_cents: 200 }),
    plan('annual-cad', { cadence: 'annual', currency: 'CAD', anchor_date: TODAY, amount_cents: 3099 }),
  ], { overrides: [
    override('monthly', TODAY, 'expected', '2028-03-31'), override('monthly', '2028-04-30', 'skipped'),
    override('monthly', '2028-05-31', 'paid'),
  ] });
  assert.equal(data.through, '2029-02-28');
  const options = subscriptionSavingsOptions(data, scope, TODAY);
  const monthly = options.find(({ id }) => id === 'monthly');
  assert.equal(monthly.firstDate, '2028-03-31');
  assert.equal(monthly.chargeCount, 10);
  assert.equal(monthly.cents, 15000n);
  assert.equal(options.find(({ id }) => id === 'weekly').chargeCount, 53);
  assert.equal(options.find(({ id }) => id === 'annual-cad').chargeCount, 1);
  const selections = new Map(options.map(({ id, fingerprint }) => [id, fingerprint]));
  assert.deepEqual(selectedSubscriptionSavings(options, selections), {
    selectedCount: 3, chargeCount: 64, changedCount: 0, totals: [['CAD', 3099n], ['USD', 25600n]],
  });
});

test('private estimates omit other owners, ending plans, overlaps and posted or possibly matched charges', () => {
  const overlaps = { name: 'Potential duplicate' };
  const data = agenda([
    plan('one', overlaps), plan('two', overlaps),
    plan('other-owner', { user_id: 'another-member' }), plan('other-home', { household_id: 'another-home' }),
    plan('ending', { cancellation_effective_date: '2028-06-01' }),
    plan('uncertain'), plan('posted', { cadence: 'annual', anchor_date: TODAY }),
  ], {
    ledger: [{ id: 'settled', date: TODAY, amountCents: 1500, accountId: 'checking', currency: 'USD',
      payee: 'posted', normalizedName: 'posted' }],
    adjust: (events) => events.map((event) => event.bill.id === 'uncertain' && event.date === TODAY
      ? { ...event, hasPossibleMatch: true } : event),
  });
  const options = subscriptionSavingsOptions(data, scope, TODAY);
  assert.deepEqual(options.map(({ id }) => id), ['uncertain']);
  assert.equal(options[0].possibleMatches, 1);
  assert.equal(options[0].chargeCount, 11);
  assert.equal(options[0].firstDate, '2028-03-31');
});

test('a confirmed, ambiguous or unusually high early debit removes only its own charge from potential savings', () => {
  const scheduled = plan('music', { anchor_date: '2028-03-02', month_anchor_day: 2 });
  const debit = { id: 'early', date: TODAY, accountId: 'checking', currency: 'USD', payee: 'music', normalizedName: 'music' };
  const due = scheduled.anchor_date;
  const next = '2028-04-02';
  const before = subscriptionSavingsOptions(agenda([scheduled]), scope, TODAY);
  const selection = new Map(before.map(({ id, fingerprint }) => [id, fingerprint]));
  for (const [amountCents, evidence, possibleMatches] of [[1500, 'posted', 0], [2500, 'possible', 1], [3500, 'unusual', 1]]) {
    const data = agenda([scheduled], { ledger: [{ ...debit, amountCents }] });
    const [current, following] = data.upcoming;
    if (evidence === 'posted') assert.equal(current.nominalDate, next);
    else {
      assert.equal(current.nominalDate, due);
      assert.equal(Boolean(current.hasPossibleMatch), evidence === 'possible');
      assert.equal(Boolean(current.hasPossibleUnusualCharge), evidence === 'unusual');
      assert.equal(following.nominalDate, next);
      assert.equal(following.hasPossibleUnusualCharge, undefined);
    }
    assert.equal(data.rows[0].unambiguousUpcoming, 11);
    assert.equal(data.possiblePayments, possibleMatches);
    const months = subscriptionCalendarMonths(data, TODAY, scope)[0].months;
    assert.equal(months.find(({ month }) => month === '2028-03-01').possible, possibleMatches);
    assert.equal(months.find(({ month }) => month === '2028-04-01').possible, 0);
    const options = subscriptionSavingsOptions(data, scope, TODAY);
    assert.deepEqual(options.map(({ cents, chargeCount, firstDate, possibleMatches: excluded }) =>
      [cents, chargeCount, firstDate, excluded]), [[16500n, 11, next, possibleMatches]]);
    assert.equal(selectedSubscriptionSavings(options, selection).changedCount, 1);
  }

  for (const ledger of [
    [{ ...debit, amountCents: 3500, payee: 'other merchant', normalizedName: 'other merchant' }],
    [{ ...debit, amountCents: 3500 }, { ...debit, id: 'second-debit', amountCents: 4000 }],
  ]) {
    const data = agenda([scheduled], { ledger });
    assert.equal(data.upcoming[0].hasPossibleUnusualCharge, undefined);
    assert.deepEqual(subscriptionSavingsOptions(data, scope, TODAY).map(({ cents, chargeCount, firstDate }) =>
      [cents, chargeCount, firstDate]), [[18000n, 12, due]]);
  }

  const annual = { ...scheduled, cadence: 'annual' };
  const annualWithDebit = agenda([annual], { ledger: [{ ...debit, amountCents: 3500 }] });
  assert.equal(annualWithDebit.upcoming[0].hasPossibleUnusualCharge, true);
  assert.deepEqual(subscriptionSavingsOptions(annualWithDebit, scope, TODAY), []);
});

test('calendar months reconcile with the exact 12-month schedule, including both partial months and moves', () => {
  const data = agenda([plan('music'), plan('annual-cad', { cadence: 'annual', currency: 'CAD', anchor_date: TODAY, amount_cents: 3099 })], {
    overrides: [override('music', TODAY, 'expected', '2028-03-31'), override('music', '2028-04-30', 'skipped'),
      override('music', '2028-05-31', 'paid')],
    adjust: (events) => events.map((event) => event.nominalDate === '2028-03-31' ? { ...event, hasPossibleMatch: true } : event),
  });
  const [cad, usd] = subscriptionCalendarMonths(data, TODAY, scope);
  assert.equal(cad.months.length, 13);
  assert.equal(cad.months[0].start, TODAY);
  assert.equal(cad.months[0].end, TODAY);
  assert.equal(cad.months[0].cents, 3099);
  assert.equal(cad.months.at(-1).end, '2029-02-27');
  assert.equal(cad.months.at(-1).cents, 0);
  assert.equal(cad.months.filter((row) => row.partial).length, 2);
  assert.deepEqual(usd.months.slice(0, 5).map(({ cents }) => cents), [0, 3000, 0, 0, 1500]);
  assert.deepEqual(usd.months[1].charges.map(({ nominalDate }) => nominalDate), [TODAY, '2028-03-31']);
  assert.equal(usd.months[1].possible, 1);
  for (const { currency, months } of [usd, cad]) {
    assert.equal(months.reduce((sum, month) => sum + month.cents, 0), data.totals.find((t) => t.currency === currency).amountCents);
  }
  const first = '2028-03-01';
  const workspace = buildRecurringWorkspace({ plans: [plan('music')], overrides: [], ledger: [],
    accounts: [{ id: 'checking', name: 'Checking' }], detected: [], today: first });
  const full = subscriptionCalendarMonths(subscriptionReviewAgenda(workspace.bills, workspace.events, first, true), first, scope);
  assert.equal(full[0].months.length, 12);
  assert.equal(full[0].months.some(({ partial }) => partial), false);
});

test('uncertain, invalid or out-of-scope totals never yield a month-by-month amount', () => {
  const data = agenda([plan('music')]);
  const overlap = agenda([plan('one', { name: 'music' }), plan('two', { name: 'music' }), plan('ok', { currency: 'CAD' })]);
  assert.deepEqual(subscriptionCalendarMonths(overlap, TODAY, scope).map(({ currency }) => currency), ['CAD']);
  assert.deepEqual(subscriptionCalendarMonths(data, TODAY, { ...scope, userId: 'different' }), []);
  assert.deepEqual(subscriptionCalendarMonths(data, TODAY, { ...scope, householdId: 'different' }), []);
  assert.deepEqual(subscriptionCalendarMonths(data, '2028-03-01', scope), []);
  assert.deepEqual(subscriptionCalendarMonths({ ...data, upcoming: data.upcoming.slice(1) }, TODAY, scope), []);
  assert.deepEqual(subscriptionCalendarMonths({ ...data, totals: [] }, TODAY, scope), []);
  for (const patch of [{ status: 'paid' }, { amountCents: 0.1 }, { date: '2028-02-28' }, { date: data.through }]) {
    const upcoming = [{ ...data.upcoming[0], ...patch }, ...data.upcoming.slice(1)];
    assert.deepEqual(subscriptionCalendarMonths({ ...data, upcoming }, TODAY, scope), []);
  }
});

test('selecting a month exposes only its charge dates and opens the actual day on the calendar', () => {
  const source = new URL('../apps/mintea/components/SubscriptionTimeline.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const state = [];
  let cursor;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    } },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Platform: { OS: 'web' }, View: 'View', Text: 'Text', Pressable: 'Pressable' },
    '@mintea/core': { formatFullDate, formatShortDate, formatMonthLabel, formatMoney },
    '../lib/choiceKeyboard': { moveInlineRadio() {} }, './ui': { DecorativeIcon: 'DecorativeIcon' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  const series = subscriptionCalendarMonths(agenda([plan('music'), plan('annual', { cadence: 'annual', anchor_date: TODAY, currency: 'CAD' })], {
    overrides: [override('music', TODAY, 'expected', '2028-03-04')],
    adjust: (events) => events.map((event) => event.nominalDate === '2028-03-31' ? { ...event, hasPossibleUnusualCharge: true } : event),
  }), TODAY, scope);
  const opened = [];
  const chargeTrigger = {};
  function render(initialCharge) {
    cursor = 0;
    const controls = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (node.type === 'Pressable') controls.push(node.props);
      visit(node.props.children);
    }
    visit(exports.SubscriptionTimeline({ series, initialCharge, chargeTrigger,
      onOpen: (bill, day, nominalDate) => opened.push([bill.id, day, nominalDate]) }));
    return (re) => controls.find((props) => re.test(props.accessibilityLabel));
  }
  assert.equal(render()(/^Feb 29, 2028/)['aria-checked'], true);
  assert.equal(render()(/^Previous charge/).disabled, true);
  render()(/^Next charge/).onPress();
  assert.equal(render()(/^Mar 2028,.*0 charges/)['aria-checked'], true);
  render()(/^USD$/).onPress();
  assert.equal(render()(/^Mar 2028, \$30\.00, 2 charges/)['aria-checked'], true);
  render()(/^2 charges · 1 possible match in Mar 2028/).onPress();
  assert.deepEqual(opened, []);
  assert.ok(render()(/^Open music.*March 31, 2028.*Check an unusually high charge/));
  render()(/^Open music.*March 4, 2028.*Moved from February 29/).onPress();
  assert.deepEqual(opened, [['music', '2028-03-04', TODAY]]);
  render()(/^Feb 1–27, 2029/).onPress();
  assert.equal(render()(/^Next charge/).disabled, true);
  assert.equal(render()(/^Open music/), undefined);
  state.length = 0;
  const restored = render(series.find(({ currency }) => currency === 'USD').months[1].charges[0]);
  assert.equal(restored(/^USD$/)['aria-checked'], true);
  assert.equal(restored(/^Mar 2028,/)['aria-checked'], true);
  assert.equal(restored(/^2 charges · 1 possible match in Mar 2028/)['aria-expanded'], true);
  assert.equal(restored(/^Open music.*March 4, 2028/).ref, chargeTrigger);
  assert.equal(restored(/^Open music.*March 31, 2028/).ref, undefined);
});

test('a moved date, revised schedule or lost access invalidates the corresponding selection', () => {
  const plans = [plan('first'), plan('second', { currency: 'CAD', amount_cents: 100 })];
  const before = subscriptionSavingsOptions(agenda(plans), scope, TODAY);
  const selections = new Map(before.map(({ id, fingerprint }) => [id, fingerprint]));
  const after = subscriptionSavingsOptions(agenda(plans, { overrides: [override('first', TODAY, 'expected', '2028-03-01')] }), scope, TODAY);
  assert.deepEqual(selectedSubscriptionSavings(after, selections), {
    selectedCount: 1, chargeCount: 12, changedCount: 1, totals: [['CAD', 1200n]],
  });
  assert.equal(selectedSubscriptionSavings(subscriptionSavingsOptions(agenda([
    { ...plans[0], updated_at: 'changed' }, { ...plans[1], account_id: 'revoked' },
  ]), scope, TODAY), selections).changedCount, 2);
  const reselected = new Map(after.map(({ id, fingerprint }) => [id, fingerprint]));
  assert.equal(selectedSubscriptionSavings(after, reselected).selectedCount, 2);
});

test('the scenario uses checked controls, hides stale totals, and displays only current selections after refresh', () => {
  const source = new URL('../apps/mintea/components/SubscriptionSavingsDialog.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const state = [];
  const effects = [];
  let cursor;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], (value) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      },
      useEffect: (effect) => effects.push(effect),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { View: 'View', Text: 'Text', Pressable: 'Pressable' },
    '@mintea/core': { addBillDays, formatFullDate, formatShortDate, formatExactMoney },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './BillEditor': { BillDialog: 'BillDialog' },
    './RecurringBills': { BILL_CADENCE_LABELS: { monthly: 'Monthly' } },
    './subscriptionSavingsComparison': { selectedSubscriptionSavings },
    './ui': { Button: 'Button', DecorativeIcon: 'DecorativeIcon' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  const plans = [plan('First service'), plan('Second service', { currency: 'CAD', amount_cents: 650 })];
  const initial = subscriptionSavingsOptions(agenda(plans), scope, TODAY);
  function render(options = initial, ready = true) {
    cursor = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      nodes.push(node);
      visit(node.props.children);
    }
    visit(exports.SubscriptionSavingsDialog({ options, today: TODAY, through: '2029-02-28', ready, close() {} }));
    effects.splice(0).forEach((effect) => effect());
    return {
      checkboxes: nodes.filter(({ props }) => props.accessibilityRole === 'checkbox').map(({ props }) => props),
      text: nodes.flatMap(({ props }) => [props.children].flat(Infinity).filter((value) => typeof value === 'string')).join(' ').replace(/\s+/g, ' '),
    };
  }
  assert.ok(render().checkboxes.every((item) => item['aria-checked'] === false));
  render().checkboxes.forEach((control) => control.onPress());
  const checked = render();
  assert.ok(checked.checkboxes.every((item) => item['aria-checked'] === true));
  assert.match(checked.text, /2 subscriptions.*24 scheduled.*CAD.*78\.00.*USD.*180\.00/);
  assert.doesNotMatch(render([], false).text, /180\.00|78\.00/);

  const moved = subscriptionSavingsOptions(agenda(plans, { overrides: [override('First service', TODAY, 'expected', '2028-03-01')] }), scope, TODAY);
  const refreshed = render(moved);
  assert.match(refreshed.text, /Some selected schedules changed or became unavailable/);
  assert.doesNotMatch(refreshed.text.slice(0, refreshed.text.indexOf('Some selected')), /180\.00/);
  assert.deepEqual(render(moved).checkboxes.map((item) => item['aria-checked']), [true, false]);
});
