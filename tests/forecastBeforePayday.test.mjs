import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { formatFullDate, formatMonthLabel, formatShortDate } from '../packages/core/src/domain/dates.ts';
import { formatBudgetAmount, parseBudgetAmount } from '../packages/core/src/domain/budget.ts';
import { forecastLimitations } from '../apps/mintea/components/planning/forecastScope.ts';
import { decimalFormAmount } from '../apps/mintea/lib/formKeyboard.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import * as planning from '../packages/core/src/domain/planning.ts';
import { buildGroupTypeByCategoryId, reportActivityTrend, summarizeUncategorizedInflows } from '../packages/core/src/domain/reports.ts';
import { scopedPlanEntries } from '../apps/mintea/components/planning/planDataScope.ts';

const require = createRequire(import.meta.url);
const components = new URL('../apps/mintea/components/planning/', import.meta.url);
const forecastModel = new URL('../packages/core/src/domain/cashForecast.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === forecastModel && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const { projectDailyCash, summarizeForecastShortfall } = await import(forecastModel);
hooks.deregister();
const defaults = {
  '../../lib/formKeyboard': { decimalFormAmount },
  '../../lib/useInlineFocus': { inlineEscape: () => ({}), useInlineFocus: () => ({ request() {}, target() {} }) },
};

function load(file, modules) {
  const source = readFileSync(new URL(file, components), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name] ?? defaults[name] ?? require(name), exports);
  return exports;
}

test('before payday levels its headings and opens the right details for estimated and entered pay', () => {
  const buttons = new Map();
  const opened = [];
  const focused = [];
  const modules = {
    '@mintea/core': { formatFullDate, formatShortDate, formatMoney },
    'react-native': {
      View: ({ children }) => createElement('div', {}, children),
      Text: ({ accessibilityRole, 'aria-level': level, children }) =>
        createElement(accessibilityRole === 'header' ? `h${level ?? 1}` : 'span', {}, children),
    },
    '../ui': {
      Button: ({ label, onPress }) => {
        buttons.set(label, onPress);
        return createElement('button', {}, label);
      },
      Money: ({ cents, currency }) => formatMoney(cents, { currency }),
    },
  };
  let openDate = null;
  const { ForecastBeforePayday } = load('ForecastBeforePayday.tsx', {
    ...modules,
    './ForecastDayReview': load('ForecastDayReview.tsx', modules),
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ request: (key) => focused.push(key), target: () => undefined }) },
    react: { useState: () => [openDate, (next) => { openDate = next; }] },
  });

  const day = (date, balanceCents, events = []) => ({ date, openingCents: 400, balanceCents, everydayCents: 0, scenarioCents: 0, events });
  const evidence = { id: 'payroll-record', date: '2026-12-11', amountCents: 36_000 };
  const paycheck = { id: 'expected-pay', kind: 'paycheck', date: '2026-12-25', name: 'Payroll', amountCents: 36_000,
    paycheckEvidence: [evidence] };
  const summary = {
    payday: day(paycheck.date, 33_900, [paycheck]), deposits: [paycheck], depositCents: 36_000, hasPaydayOutflow: true,
    lowest: day('2026-12-24', -2100), firstShortfall: day('2026-12-22', -1500),
  };
  const render = (current = summary) => {
    buttons.clear();
    return renderToStaticMarkup(createElement(ForecastBeforePayday, {
      summary: current, currency: 'USD', assumptions: 'Everyday spending is off.',
      actions: { openPaycheck: (id) => opened.push(id) },
    }));
  };

  const initial = render();
  assert.match(initial, /<h3>Before payday<\/h3>.*Estimated paycheck.*December 25, 2026.*Lowest projected closing cash.*December 24, 2026/);
  assert.match(initial, /First possible shortfall .*December 22, 2026/);
  assert.match(initial, /Payments on payday may clear before the deposit/);
  assert.doesNotMatch(initial, />Opening cash</);

  buttons.get('Review Dec 24')();
  assert.match(render(), /<h4>December 24, 2026<\/h4>.*Opening cash/);
  buttons.get('Review first shortfall')();
  assert.match(render(), /<h4>December 22, 2026<\/h4>.*Closing cash/);
  buttons.get('Review pay evidence')();
  assert.match(render(), /<h4>December 25, 2026<\/h4>.*Hide observed deposits/);
  buttons.get(`${formatFullDate(evidence.date)} · ${formatMoney(evidence.amountCents, { currency: 'USD' })}`)();
  assert.deepEqual(opened, [evidence.id]);
  assert.deepEqual(focused, ['day', 'day', 'day']);
  buttons.get('Hide pay evidence')();
  assert.doesNotMatch(render(), />Opening cash</);

  const entered = { ...paycheck, paycheckSource: 'entered', paycheckEvidence: undefined, name: 'Paycheck' };
  const enteredSummary = { ...summary, payday: day(entered.date, 33_900, [entered]), deposits: [entered] };
  assert.match(render(enteredSummary), /Entered paycheck.*Review payday details/);
  buttons.get('Review payday details')();
  assert.match(render(enteredSummary), /<h4>December 25, 2026<\/h4>.*entered for this forecast/);
  assert.equal(buttons.has('Show observed deposits'), false);
  const mixed = { ...enteredSummary, payday: day(entered.date, 69900, [paycheck, { ...entered, id: 'entered' }]),
    depositCents: 72000, deposits: [paycheck, entered] };
  assert.match(render(mixed), /Entered and estimated paychecks.*720\.00.*Show observed deposits.*entered for this forecast/);
});

test('the cash shortfall alert does not add a page heading', () => {
  const { ForecastShortfallReview } = load('ForecastDayReview.tsx', {
    '@mintea/core': { formatMoney, formatShortDate, summarizeForecastShortfall: () => ({
      date: '2026-12-22', firstGapCents: 700, recoveryDate: null, cushionCents: 700,
    }) },
    'react-native': {
      View: ({ children }) => createElement('div', {}, children),
      Text: ({ accessibilityRole, 'aria-level': level, children }) =>
        createElement(accessibilityRole === 'header' ? `h${level ?? 1}` : 'span', {}, children),
    },
    '../ui': { Button: () => null, Money: ({ cents, currency }) => formatMoney(cents, { currency }) },
  });
  const first = { date: '2026-12-22', balanceCents: -700 };
  const forecast = { firstShortfall: first, lowest: first, days: [first], openingOverdraftCents: 0 };
  const html = renderToStaticMarkup(createElement(ForecastShortfallReview, { result: forecast, beforeCushion: forecast, currency: 'USD' }));
  assert.match(html, /<h3>Possible shortfall/);
  assert.doesNotMatch(html, /<h1/);
});

test('each reason for withholding the purchase or payday comparison explains what to review', () => {
  const ok = {
    unavailable: false, balanceReview: null, unverifiedAccounts: 0, unassignedBills: 0, excludedBills: 0,
    overdue: 0, possiblePayments: false, partialStatementPayments: false, possibleOverlaps: false, lateEstimates: false,
    missingSpending: false, incompleteDebt: false, missingRegularDebtPayment: false,
  };
  assert.deepEqual(forecastLimitations(ok), []);
  const cases = {
    unavailable: /Refresh/, unverifiedAccounts: /recent balance/,
    unassignedBills: /no payment account/, excludedBills: /outside the available cash balances/,
    overdue: /overdue payment/, possiblePayments: /already be paid/, possibleOverlaps: /overlap/,
    partialStatementPayments: /full planned amount.*review the statement in Bills/,
    lateEstimates: /past estimated bill/, missingSpending: /too little history/, incompleteDebt: /debt plan/,
    missingRegularDebtPayment: /regular debt payment.*Review the payment in Bills/,
  };
  for (const [key, explanation] of Object.entries(cases)) {
    const reasons = forecastLimitations({ ...ok, [key]: typeof ok[key] === 'number' ? 1 : true });
    assert.equal(reasons.length, 1);
    assert.match(reasons[0], explanation);
  }
  assert.match(forecastLimitations({ ...ok, balanceReview: 'later-date' })[0], /dated after the latest balance/);
  assert.match(forecastLimitations({ ...ok, balanceReview: 'same-day-uncertain' })[0],
    /Check whether the balance includes posted activity from that day.*even if the amount matches/);
  assert.match(forecastLimitations({ ...ok, unassignedBills: 2, overdue: 3 }).join(' '), /2 bills.*3 overdue payments/);
});

test('monthly scenarios distinguish a net expense credit and show the exact inflows in a usable recent average', () => {
  const group = { id: 'expenses', type: 'expense' };
  const category = { id: 'shopping', group_id: group.id };
  let transactions = [
    ['2026-09-12', -1000], ['2026-10-15', 10000], ['2026-11-19', -1000],
  ].map(([date, amount_cents]) => ({
    id: date, date, amount_cents, account_id: 'checking', household_id: 'home', currency: 'USD',
    category_id: category.id, category, is_pending: false, is_hidden: false, has_splits: false,
  }));
  const renderChildren = ({ children }) => createElement('div', {}, children);
  const reviews = [];
  const evidenceAccounts = [];
  const accounts = [{ id: 'checking', name: 'Willow Checking' }, { id: 'second-checking', name: 'Willow Checking' }];
  const { CashFlowPlan } = load('CashFlowPlan.tsx', {
    '@mintea/core': { ...planning, buildGroupTypeByCategoryId, reportActivityTrend, summarizeUncategorizedInflows,
      formatBudgetAmount, formatMoney, formatMonthLabel },
    'expo-crypto': {},
    'react-native': { Text: renderChildren, View: renderChildren },
    '@tanstack/react-query': { useQuery: () => ({ data: { transactions, categories: [category], groups: [group] } }) },
    './usePlanAccounts': { usePlanAccounts: () => ({ householdId: 'home', userId: 'reader', accounts }) },
    './planDataScope': { scopedPlanEntries },
    './CashFlowComparison': {},
    '../UncategorizedIncomeReview': { UncategorizedIncomeReview: (props) => { reviews.push(props); return null; } },
    '../SpendingTransactions': { SpendingEvidenceAccounts: ({ children, ...scope }) => { evidenceAccounts.push(scope); return children; } },
    '../ui': { Button: () => null, Card: renderChildren, Field: () => null, SegmentedControl: () => null },
    './fields': {
      PlanHeading: ({ title }) => title,
      PlanFigure: ({ cents }) => formatMoney(cents),
      MoneyField: ({ label, value }) => createElement('input', { 'aria-label': label, defaultValue: value }),
      readPlanMoney: (value) => value === '' ? null : parseBudgetAmount(value),
    },
  });
  const render = () => renderToStaticMarkup(createElement(CashFlowPlan, { active: true, today: '2026-12-21', scenarios: [], canKeep: true }));
  const html = render();
  assert.match(html, /Expense credits exceeded spending over the last three completed months/);
  assert.match(html, /aria-label="Usual monthly spending"/);
  assert.doesNotMatch(html, /recent average needs posted activity/);
  assert.deepEqual(reviews, []);

  const correction = { ...transactions[1], id: 'uncategorized', amount_cents: 300, category_id: null, category: null };
  transactions = [transactions[0], correction, transactions[2],
    { ...correction, id: 'current-month', date: '2026-12-01' }, { ...correction, id: 'foreign', currency: 'CAD' },
    { ...correction, id: 'other-account', account_id: 'savings' }, { ...correction, id: 'pending', is_pending: true }];
  const withAverage = render();
  assert.match(withAverage, /Recent average uses posted USD activity in visible accounts from Sep 2026 through Nov 2026/);
  assert.match(withAverage, /aria-label="Usual monthly income" value="1\.00"/);
  assert.deepEqual(reviews, [{ currency: 'USD', range: { start: '2026-09-01', end: '2026-11-30' },
    evidence: { amountCents: 300, entries: [correction] } }]);
  assert.deepEqual(evidenceAccounts, [{ accounts, householdId: 'home', viewerId: 'reader' }]);
});

test('a short monthly plan keeps adjustments explicit when saving, reopening and correcting them', async () => {
  const state = [];
  let slot = 0;
  const focus = [];
  const fields = new Map();
  const actions = new Map();
  const directions = [];
  const saved = [];
  const children = ({ children }) => children;
  const modules = {
    react: {
      useState(initial) {
        const i = slot++;
        if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial;
        return [state[i], (next) => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
      },
      useEffect() {}, useMemo: (fn) => fn(), useRef: (current) => ({ current }),
    },
    '@mintea/core': { ...planning, formatBudgetAmount, formatMoney, formatMonthLabel, parseBudgetAmount },
    'expo-crypto': { randomUUID: () => 'scenario-a' },
    'react-native': { Text: children, View: children },
    '@tanstack/react-query': { useQuery: () => ({}) },
    './usePlanAccounts': { usePlanAccounts: () => ({ accounts: [] }) },
    './planDataScope': { scopedPlanEntries },
    './CashFlowComparison': { ScenarioChoices: () => null, CashFlowComparison: () => null },
    '../UncategorizedIncomeReview': {}, '../SpendingTransactions': {},
    '../ui': {
      Card: children, Money: ({ cents }) => formatMoney(cents),
      Button: (props) => { actions.set(props.label, props); return null; },
      Field: (props) => {
        fields.set(props.label, props);
        if (props.ref) props.ref.current = { focus: () => focus.push(props.label) };
        return props.error ?? null;
      },
      SegmentedControl: (props) => {
        if (props.options[0].value === 'more') directions.push(props);
        return null;
      },
    },
  };
  const { CashFlowPlan } = load('CashFlowPlan.tsx', { ...modules, './fields': load('fields.tsx', modules) });
  function render() {
    slot = directions.length = 0;
    fields.clear();
    actions.clear();
    return renderToStaticMarkup(createElement(CashFlowPlan, {
      active: true, today: '2026-12-21', scenarios: saved, canKeep: true,
      onSave: async (item) => { saved.push(item); },
    }));
  }
  function fill(label, value) { fields.get(label).onChangeText(value); }
  function press(label) {
    const control = actions.get(label);
    assert.ok(control && !control.disabled, label);
    control.onPress();
  }
  const add = 'Add monthly changes or a one-time cost';
  render();
  assert.equal(actions.get(add).expanded, false);
  assert.deepEqual([...fields.keys()], ['Scenario name', 'Usual monthly income', 'Usual monthly spending']);
  fields.get('Scenario name').onSubmitEditing();
  fields.get('Usual monthly income').onSubmitEditing();
  assert.deepEqual(focus, ['Usual monthly income', 'Usual monthly spending']);
  fill('Scenario name', 'Winter');
  fill('Usual monthly income', '800');
  fill('Usual monthly spending', '600');
  assert.match(render(), /Projected surplus\$1,200.00/);
  assert.equal(actions.get('Keep scenario').disabled, false);
  press(add);
  render();
  fill('Monthly income change', '25');
  directions[0].onChange('less');
  fill('Monthly spending change', '10');
  fill('One-time cost', '90');
  render();
  fill('Cost month', '2027-13');
  assert.match(render(), /Use YYYY-MM/);
  assert.equal(actions.get('Hide adjustments').disabled, true);
  assert.equal(actions.get('Keep scenario').disabled, true);
  fill('Cost month', '2027-02');
  render();
  press('Hide adjustments');
  const summary = render();
  assert.match(summary, /Income · -\$25.00 monthly/);
  assert.match(summary, /Spending · \+\$10.00 monthly/);
  assert.match(summary, /One-time cost · \$90.00/);
  assert.match(summary, /Feb 2027/);
  assert.match(summary, /Projected surplus\$900.00/);
  assert.equal(actions.get('Edit adjustments').expanded, false);
  press('Keep scenario');
  await Promise.resolve();
  assert.equal(saved[0].assumptions.incomeChangeCents, -2500);
  assert.equal(saved[0].assumptions.spendingChangeCents, 1000);
  assert.equal(saved[0].assumptions.oneTimeDate, '2027-02-01');
  render();
  press('Edit Winter');
  render();
  assert.equal(actions.get('Hide adjustments').expanded, true);
  assert.equal(fields.get('Cost month').value, '2027-02');
  assert.equal(directions[0].value, 'less');
  assert.equal(directions[1].value, 'more');
  press('Cancel editing');
  render();
  press('New scenario');
  render();
  assert.equal(actions.get(add).expanded, false);
  assert.equal(fields.has('One-time cost'), false);
});

test('partial cash never promises a safe closing balance and preserves the projected amount', () => {
  const { ForecastShortfallReview } = load('ForecastDayReview.tsx', {
    '@mintea/core': { formatMoney, formatShortDate, summarizeForecastShortfall: () => null },
    'react-native': {
      View: ({ children }) => createElement('div', {}, children),
      Text: ({ children }) => createElement('span', {}, children),
    },
    '../ui': {
      Button: ({ label }) => label,
      Money: ({ cents, currency }) => formatMoney(cents, { currency }),
    },
  });
  const low = { date: '2026-12-22', balanceCents: 8375 };
  const result = { firstShortfall: null, lowest: low, days: [low], openingOverdraftCents: 0 };
  const render = (limitations, scheduledOnly = false) => renderToStaticMarkup(createElement(ForecastShortfallReview, {
    result, beforeCushion: result, currency: 'USD', limitations, scheduledOnly,
  }));
  const partial = render(['Bills need a payment account.', 'Update the balance.']);
  assert.match(partial, /Partial cash forecast.*Dec 22.*\$83.75.*Bills need a payment account.*Review balance and 2 issues/);
  assert.doesNotMatch(partial, /stays at or above zero/);
  assert.match(render([]), /Projected closing cash stays at or above zero/);
  const scheduled = render([], true);
  assert.match(scheduled, /Scheduled balances.*Lowest scheduled balance.*\$83\.75/);
  assert.doesNotMatch(scheduled, /Partial cash forecast|too little history|stays at or above zero/);
  assert.match(render(['Bills need a payment account.'], true), /Partial cash forecast.*Bills need a payment account/);
});

test('a CAD cushion can be applied, edited, canceled and removed without changing the original forecast', () => {
  let slot = 0;
  const states = [];
  const buttons = new Map();
  const fields = new Map();
  const focus = [];
  let escape;
  const { ForecastShortfallReview } = load('ForecastDayReview.tsx', {
    '@mintea/core': { formatMoney, formatShortDate, formatFullDate, formatBudgetAmount, parseBudgetAmount, summarizeForecastShortfall },
    'react-native': {
      Keyboard: { dismiss() {} }, Platform: { OS: 'ios' },
      View: ({ children, onEscape }) => { if (onEscape) escape = onEscape; return createElement('div', {}, children); },
      Text: ({ children }) => createElement('span', {}, children),
    },
    '../../lib/formKeyboard': { decimalFormAmount: (value) => decimalFormAmount(value, 'fr-FR') },
    '../../lib/useInlineFocus': {
      inlineEscape: (close) => ({ onEscape: close }),
      useInlineFocus: () => ({ request: (key) => focus.push(key), target: () => undefined }),
    },
    react: {
      useRef: () => ({ current: null }),
      useState(initial) {
        const index = slot++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (next) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
      },
    },
    '../ui': {
      Button: ({ label, onPress }) => { buttons.set(label, onPress); return createElement('button', {}, label); },
      Money: ({ cents, currency }) => formatMoney(cents, { currency }),
      Field: (props) => { fields.set(props.label, props); return createElement('span', {}, props.error); },
      ErrorNotice: ({ message }) => message,
    },
  });
  const today = '2026-12-21';
  const due = '2026-12-22';
  const input = { today, horizon: 30, startingCents: 8000, everydayCents: 0, events: [
    { id: 'bill', date: due, name: 'Power', amountCents: -10_000, kind: 'tracked-bill' },
    { id: 'pay', date: '2026-12-24', name: 'Pay', amountCents: 10_000, kind: 'paycheck' },
    { id: 'rent', date: '2026-12-27', name: 'Rent', amountCents: -17_000, kind: 'tracked-bill' },
  ] };
  let cushion = null;
  let beforeCushion = projectDailyCash(input);
  const field = 'Cash cushion amount (CAD)';
  function render() {
    slot = 0;
    buttons.clear();
    fields.clear();
    const result = cushion && projectDailyCash({ ...input, cushion });
    return renderToStaticMarkup(createElement(ForecastShortfallReview, {
      result: result ?? beforeCushion, beforeCushion, cushion, cushionApplied: !!result, currency: 'CAD',
      onCushion(next) {
        if (next && !projectDailyCash({ ...input, cushion: next })) return false;
        cushion = next;
        return true;
      },
    }));
  }

  assert.match(render(), /Possible shortfall of CA\$20\.00 on Dec 22.*Try CA\$90\.00 cash cushion/);
  buttons.get('Enter custom cushion')();
  assert.match(render(), /Preview a one-time deposit on December 22, 2026/);
  assert.equal(fields.get(field).value, '90.00');
  assert.equal(focus.at(-1), 'amount');
  fields.get(field).onChangeText('12,345');
  render();
  buttons.get('Apply cushion')();
  assert.match(render(), /Enter an amount above zero/);
  assert.equal(cushion, null);
  fields.get(field).onChangeText('12,34');
  render();
  fields.get(field).onSubmitEditing();
  assert.deepEqual(cushion, { date: due, amountCents: 1234 });
  assert.match(render(), /Possible shortfall of CA\$7\.66 on Dec 22.*returns to zero or above on Dec 24.*Previewing CA\$12\.34.*Lowest without cushion · Dec 27.*-CA\$90\.00/);
  assert.equal(focus.at(-1), 'cushion');

  buttons.get('Edit cash cushion')();
  render();
  assert.equal(fields.get(field).value, '12.34');
  fields.get(field).onChangeText('90071992547409.91');
  assert.match(render(), /Previewing CA\$12\.34/);
  buttons.get('Apply cushion')();
  assert.match(render(), /This amount exceeds the supported forecast balance/);
  assert.equal(cushion.amountCents, 1234);
  buttons.get('Cancel')();
  assert.match(render(), /Previewing CA\$12\.34/);
  assert.equal(fields.has(field), false);
  buttons.get('Edit cash cushion')();
  render();
  fields.get(field).onChangeText('250.01');
  render();
  buttons.get('Apply cushion')();
  assert.match(render(), /The cushion covers the projected shortfalls.*Previewing CA\$250\.01/);
  buttons.get('Remove cash cushion')();
  assert.match(render(), /Possible shortfall of CA\$20\.00 on Dec 22/);
  assert.equal(cushion, null);
  buttons.get('Enter custom cushion')();
  render();
  escape();
  assert.match(render(), /Try CA\$90\.00 cash cushion/);
  assert.equal(fields.has(field), false);

  buttons.get('Try CA$90.00 cash cushion')();
  assert.match(render(), /Previewing CA\$90\.00/);
  input.startingCents = 30_000;
  beforeCushion = projectDailyCash(input);
  assert.match(render(), /Projected closing cash stays at or above zero.*Previewing CA\$90\.00/);
  assert.doesNotMatch(render(), /The cushion covers the projected shortfalls/);
});

test('excluded plans open the exact bill occurrence, including a date moved into the new year', () => {
  const actions = new Map();
  let expanded = false;
  const { ForecastExcludedBills } = load('ForecastExcludedBills.tsx', {
    '@mintea/core': { formatMoney, formatShortDate, formatFullDate },
    'react-native': {
      View: ({ children }) => createElement('div', {}, children),
      Text: ({ children }) => createElement('span', {}, children),
      Pressable: ({ children, onPress, accessibilityLabel }) => {
        actions.set(accessibilityLabel, onPress);
        return createElement('button', {}, children);
      },
    },
    '../ui': { Money: ({ cents, currency }) => formatMoney(cents, { currency }) },
    '../../lib/useInlineFocus': { inlineEscape: () => ({}), useInlineFocus: () => ({ target: () => undefined }) },
    react: { useState: () => [expanded, (next) => { expanded = next; }] },
  });
  const reviews = [];
  const plans = [
    { id: 'manual', name: 'Cell plan', date: '2026-12-24', amountCents: 9900, reason: 'unassigned',
      billOccurrence: { billId: 'manual', date: '2026-12-24', nominalDate: '2026-12-24' } },
    { id: 'card', name: 'Music', date: '2027-01-04', amountCents: 1200, reason: 'outside-cash', accountName: 'Travel card',
      billOccurrence: { billId: 'card', date: '2027-01-04', nominalDate: '2026-12-31' } },
  ];
  const render = (bills) => {
    actions.clear();
    return renderToStaticMarkup(createElement(ForecastExcludedBills, {
      bills, currency: 'CAD', onReview: (occurrence) => reviews.push(occurrence),
    }));
  };
  assert.equal(render([]), '');
  const compact = render(plans);
  assert.match(compact, /2 bills outside this forecast.*Cell plan.*CA\$99.00 on Dec 24/);
  assert.doesNotMatch(compact, /Music|111.00/);
  actions.values().next().value();
  const details = render(plans);
  assert.match(details, /No payment account.*Review Dec 24 in Bills.*Music.*Scheduled on Travel card.*Review Jan 4 in Bills/);
  for (const [label, open] of actions) if (label.startsWith('Review ')) open();
  assert.deepEqual(reviews, plans.map(({ billOccurrence }) => billOccurrence));
  actions.get('2 bills outside this forecast')();
  assert.match(render([plans[1]]), /1 bill outside this forecast.*CA\$12.00 on Jan 4/);
});
