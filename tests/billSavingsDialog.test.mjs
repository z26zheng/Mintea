import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { createElement, useId } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import * as budget from '../packages/core/src/domain/budget.ts';
import * as dates from '../packages/core/src/domain/dates.ts';
import * as money from '../packages/core/src/domain/money.ts';
import * as keyboard from '../apps/mintea/lib/formKeyboard.ts';

const require = createRequire(import.meta.url);
const library = new URL('../packages/core/src/domain/billSavings.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === library && specifier.startsWith('.') ? specifier + '.ts' : specifier, context);
} });
const savings = await import(library);
const { addBillDays, buildRecurringWorkspace } = await import('../packages/core/src/domain/recurring.ts');
hooks.deregister();

const source = readFileSync(new URL('../apps/mintea/components/BillSavingsDialog.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
const summary = ts.transpileModule(readFileSync(new URL('../apps/mintea/components/BillSheetSummary.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
}).outputText;
const pass = ({ children }) => children;
const empty = () => null;

function dialog(latestPayment = { date: '2027-03-02', amountCents: 2_550 }, width = 360, fontScale = 1) {
  const state = [];
  const actions = new Map();
  const inputs = new Map();
  const props = {
    bill: { plan: { name: 'Fixture account 12345', cadence: 'monthly', classification: 'subscription',
      currency: 'USD', amount_cents: 2_400, anchor_date: '2027-01-31', month_anchor_day: 31 }, nextTrackedDue: '2027-03-31', latestPayment,
      marks: [], calendarReady: true, paymentDates: { posted: new Set(), uncertain: new Set() } },
    today: '2027-03-20', visible: true, onDraft: (draft) => { props.draft = draft; }, onClose: empty, onRetry: empty,
  };
  let cursor = 0;
  const modules = {
    react: {
      useId, useRef: (current) => ({ current }),
      useState(initial) {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
      },
    },
    'react-native': {
      Keyboard: { dismiss: empty }, Platform: { OS: 'web' }, View: pass,
      useWindowDimensions: () => ({ width, fontScale }),
      Text: ({ children, selectable }) => createElement(selectable ? 'blockquote' : 'span', null, children),
      Pressable: ({ accessibilityLabel, children, onPress }) => {
        actions.set(accessibilityLabel ?? children?.props?.children, onPress);
        return children;
      },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...budget, ...dates, ...money, ...savings, addBillDays },
    '../lib/formKeyboard': keyboard,
    './budget/BudgetDialog': { BudgetDialog: ({ children, title, visible }) => visible ? createElement('section', { 'aria-label': title }, children) : null },
    './BillProviderDirectory': { BillProviderDirectory: ({ kind }) => 'Official provider directory for ' + kind },
    './BillPrivateRequest': { BillPrivateRequest: ({ kind }) => 'Request template for ' + kind },
    './BillCancellationDialog': { BILL_CANCELLATION_CHANNELS: [{ label: 'Provider', steps: 'Check your billing settings.' }] },
    './RecurringBills': { BILL_CADENCE_LABELS: { weekly: 'Weekly', biweekly: 'Every two weeks', monthly: 'Monthly', quarterly: 'Quarterly', annual: 'Annual' } },
    './BillDateInput': { BillDateInput: ({ label, value, onChange, error }) => {
      inputs.set(label, onChange);
      return createElement('span', null, label, ' ', value, error ? ' ' + error : '');
    } },
    './ui': {
      Button: ({ label, onPress, className, variant }) => {
        actions.set(label, onPress);
        return createElement('button', { className, 'data-variant': variant }, label);
      },
      ErrorNotice: ({ message }) => message,
      Field: ({ label, onChangeText }) => { inputs.set(label, onChangeText); return null; },
      Loading: ({ label }) => label,
      Money: ({ currency, cents }) => money.formatMoney(cents, { currency }),
    },
  };
  const exports = {};
  const resolve = (name) => Object.hasOwn(modules, name) ? modules[name] : require(name);
  modules['./BillSheetSummary'] = {};
  new Function('require', 'exports', summary)(resolve, modules['./BillSheetSummary']);
  new Function('require', 'exports', outputText)(resolve, exports);
  return {
    props, actions,
    render() {
      cursor = 0;
      actions.clear();
      inputs.clear();
      return renderToStaticMarkup(createElement(exports.BillSavingsDialog, props));
    },
    press(label) { actions.get(label)(); },
    enter(label, value) { inputs.get(label)(value); this.render(); },
  };
}

test('negotiation notes work before a quote, reflect edited offer terms, and reset to scheduled terms', () => {
  const screen = dialog();
  screen.render();
  screen.press('Prepare to negotiate');
  let guide = screen.render();
  assert.match(guide, /\$24\.00 monthly or less/);
  assert.match(guide, /Negotiation script.*Official provider directory for negotiate.*Request template for negotiate/s);
  assert.doesNotMatch(guide, /Check concierge availability/);
  const notes = guide.match(/<blockquote>(.*?)<\/blockquote>/s)[1];
  assert.doesNotMatch(notes, /12345/);
  assert.equal(notes.split('\n\n').length, 4);

  screen.press('Edit terms');
  screen.render();
  screen.press('Number of months');
  screen.render();
  screen.enter('Introductory price per charge', '10.00');
  screen.enter('Months at the introductory price', '3');
  screen.enter('Price per charge after promotion', '25.00');
  screen.enter('One-time fees (optional)', '15.00');
  screen.press('Review comparison');
  assert.match(screen.render(), /\$18\.00 less with the offer/);
  screen.press('Prepare to negotiate');
  guide = screen.render();
  assert.match(guide, /\$27\.00 monthly or less/);
  assert.match(guide, /\$10\.00 monthly for charges before June 30, 2027, and \$25\.00 monthly for charges on or after that date/);
  assert.match(guide, /\$15\.00 in one-time fees/);
  screen.press('Back to comparison');
  screen.render();

  screen.press('Edit prices');
  screen.render();
  screen.press('Reset prices');
  screen.render();
  screen.press('Prepare to negotiate');
  guide = screen.render();
  assert.match(guide, /\$24\.00 monthly or less/);
  assert.match(guide, /Official provider directory for negotiate/);
  assert.doesNotMatch(guide, /June 30|\$25\.00|\$15\.00/);
});

test('each first billing date is reviewed over the same year with the actual break-even date', () => {
  const screen = dialog();
  screen.props.today = '2027-01-01';
  screen.props.bill.nextTrackedDue = '2027-01-15';
  screen.props.bill.plan.anchor_date = '2027-01-15';
  screen.props.bill.plan.month_anchor_day = 15;
  assert.match(screen.render(), /Next charge on current plan 2027-01-15.*First charge under offer 2027-01-15/);
  screen.enter('First charge under offer', '2027-01-01');
  screen.enter('Offer price per charge', '24.00');
  screen.press('Review comparison');
  const comparison = screen.render();
  assert.match(comparison, /Same first-year cost/);
  assert.match(comparison, /January 1, 2027 through December 31, 2027/);
  assert.match(comparison, /\$288\.00.*Next charge January 15, 2027.*\$288\.00.*First charge January 1, 2027/);
  assert.match(comparison, /costs no more in total from December 15, 2027/);
  assert.match(comparison, /overlapping charges, prorated amounts, refunds, or an early exit fee/);
  screen.press('Edit prices');
  assert.match(screen.render(), /Next charge on current plan 2027-01-15.*First charge under offer 2027-01-01/);
  screen.enter('First charge under offer', '2028-01-15');
  screen.press('Review comparison');
  assert.match(screen.render(), /Both first charges must fall within the same comparison year/);
  screen.press('Reset prices');
  assert.match(screen.render(), /Next charge on current plan 2027-01-15.*First charge under offer 2027-01-15/);
});

test('saved billing dates drive a moved charge comparison, and unverified dates suppress totals', () => {
  const screen = dialog();
  screen.props.bill.nextTrackedDue = '2027-04-03';
  screen.props.bill.marks = [{ nominal_date: '2027-03-31', moved_date: '2027-04-03', status: 'expected' }];
  screen.render();
  screen.enter('Offer price per charge', '25.00');
  screen.press('Review comparison');
  assert.match(screen.render(), /\$12\.00 less with the offer.*\$312\.00.*13 × \$24\.00 monthly.*\$300\.00.*12 × \$25\.00 monthly/);

  screen.props.bill.calendarReady = false;
  assert.match(screen.render(), /Couldn’t verify the tracked charge dates/);
  assert.doesNotMatch(screen.render(), /less with the offer|First-year comparison/);
  assert.equal(screen.actions.has('Review comparison'), false);
  screen.press('Prepare to negotiate');
  assert.match(screen.render(), /Couldn’t verify the tracked charge dates/);
  assert.doesNotMatch(screen.render(), /Price to ask for/);
});

test('a saved comparison follows the tracked schedule after a payment settles the next charge', () => {
  const today = '2027-03-31';
  const first = dialog();
  const plan = { ...first.props.bill.plan, id: 'plan', name: 'Streaming', account_id: 'checking',
    state: 'tracked', evidence_ids: [], source_payment_id: null, updated_at: 'same-plan-revision' };
  const marks = [{ bill_id: plan.id, nominal_date: '2027-04-30', moved_date: '2027-05-03', status: 'expected', ignored_payment_ids: [] }];
  function bill(ledger) {
    const { tracked: [tracked], events } = buildRecurringWorkspace({
      plans: [plan], detected: [], overrides: marks, ledger, accounts: [{ id: 'checking', name: 'Checking' }], today,
    });
    return { plan: tracked.plan, nextTrackedDue: tracked.nextTrackedDue, latestPayment: tracked.payments[0],
      marks, calendarReady: true, paymentDates: {
        posted: new Set(events.filter(({ status }) => status === 'posted').map(({ nominalDate }) => nominalDate)),
        uncertain: new Set(),
      } };
  }
  first.props.today = today;
  first.props.bill = bill([]);
  assert.equal(first.props.bill.nextTrackedDue, today);
  first.render();
  first.enter('Offer price per charge', '25.00');
  first.enter('One-time fees (optional)', '10.00');

  const reopened = dialog();
  reopened.props.today = today;
  reopened.props.bill = bill([{ id: 'posted-charge', accountId: 'checking', currency: plan.currency,
    date: today, amountCents: plan.amount_cents, payee: 'streaming', normalizedName: 'streaming' }]);
  reopened.props.draft = first.props.draft;
  assert.equal(reopened.props.bill.plan.updated_at, first.props.bill.plan.updated_at);
  assert.ok(reopened.props.bill.paymentDates.posted.has(today));
  assert.equal(reopened.props.bill.nextTrackedDue, '2027-05-03');
  assert.match(reopened.render(), /Next charge on current plan 2027-05-03.*First charge under offer 2027-05-03/);
  reopened.press('Review comparison');
  assert.match(reopened.render(), /\$2\.00 less with the offer.*\$312\.00.*13 × \$24\.00 monthly.*\$310\.00.*12 × \$25\.00 monthly/);
});

test('each entered first-charge date is saved independently until prices are reset', () => {
  for (const [field, entered, expectedCurrent, expectedOffer] of [
    ['Next charge on current plan', '2027-04-01', '2027-04-01', '2027-04-30'],
    ['First charge under offer', '2027-03-31', '2027-04-30', '2027-03-31'],
  ]) {
    const first = dialog();
    first.render();
    first.enter(field, entered);

    const reopened = dialog();
    reopened.props.bill.nextTrackedDue = '2027-04-30';
    reopened.props.draft = first.props.draft;
    assert.match(reopened.render(), new RegExp(`Next charge on current plan ${expectedCurrent}.*First charge under offer ${expectedOffer}`));
    reopened.press('Reset prices');
    assert.match(reopened.render(), /Next charge on current plan 2027-04-30.*First charge under offer 2027-04-30/);
  }
});

test('missing tracked dates and promotion dates before the offer block comparison', () => {
  const screen = dialog();
  screen.props.bill.nextTrackedDue = undefined;
  screen.render();
  screen.enter('First charge under offer', '2027-04-30');
  screen.enter('Offer price per charge', '18.00');
  screen.press('Review comparison');
  assert.match(screen.render(), /Next charge on current plan\s+Enter today or a future billing date/);
  screen.enter('Next charge on current plan', '2027-03-31');
  screen.press('End date');
  screen.render();
  screen.enter('Introductory price per charge', '7.50');
  screen.enter('First date outside the promotion', '2027-04-01');
  screen.enter('Price per charge after promotion', '18.00');
  screen.press('Review comparison');
  assert.match(screen.render(), /Enter a date after the first offer charge/);
  screen.enter('First date outside the promotion', '2027-06-01');
  screen.press('Review comparison');
  const comparison = screen.render();
  assert.match(comparison, /2 × \$7\.50 monthly before June 1, 2027/);
  assert.match(comparison, /10 × \$18\.00 monthly after the promotion/);
  screen.press('Prepare to negotiate');
  assert.match(screen.render(), /confirm a first charge on April 30, 2027/);
});

test('uncertain offers, stale payments, and invalidated schedules cannot inform the target', () => {
  const screen = dialog({ date: '2026-12-20', amountCents: 2_550 });
  screen.render();
  assert.equal([...screen.actions.keys()].some((label) => label?.startsWith('Use recent matched charge')), false);
  screen.press('Offer type, Fixed charges in USD');
  screen.render();
  screen.press('Other or unsure');
  screen.render();
  assert.equal(screen.actions.has('Review comparison'), false);
  screen.press('Prepare to negotiate');
  const guide = screen.render();
  assert.match(guide, /Ask for a quote in the bill’s currency/);
  assert.doesNotMatch(guide, /Price to ask for|or less/);
  assert.match(guide, /Could you quote a fixed price and billing frequency/);
  screen.props.issue = 'changed';
  assert.match(screen.render(), /Close this comparison and open it from the current schedule/);
  assert.equal(screen.actions.has('Prepare to negotiate'), false);
});


test('a comparison hides during calendar recovery and resumes at the same step', () => {
  const screen = dialog();
  screen.render();
  screen.press('Prepare to negotiate');
  assert.match(screen.render(), /Ask about a lower price/);

  const verifiedBill = screen.props.bill;
  screen.props.bill = undefined;
  screen.props.issue = 'retry';
  screen.props.visible = false;
  assert.equal(screen.render(), '');
  assert.equal(screen.actions.size, 0);

  screen.props.bill = verifiedBill;
  screen.props.issue = undefined;
  screen.props.visible = true;
  assert.match(screen.render(), /Ask about a lower price/);
});

test('canceling negotiation help restores the current offer and all quoted fees', () => {
  const screen = dialog();
  screen.props.onConcierge = () => { screen.props.visible = false; };
  screen.render();
  screen.enter('Offer price per charge', '18.00');
  screen.enter('One-time fees (optional)', '10.00');
  screen.press('Check concierge availability');
  assert.equal(screen.render(), '');

  screen.props.visible = true;
  screen.render();
  screen.press('Review comparison');
  assert.match(screen.render(), /\$62\.00 less with the offer/);
});

test('comparison leads with the negotiation guide and keeps optional concierge availability separate', () => {
  for (const [width, fontScale, stacked] of [[360, 1, true], [680, 1.7, true], [1024, 1, false]]) {
    const screen = dialog(undefined, width, fontScale);
    let requests = 0;
    screen.props.onConcierge = () => requests++;
    const initial = screen.render();
    assert.match(initial, /Fixture account 12345.*\$24\.00.*Monthly.*Next scheduled charge.*Mar 31, 2027.*Prepare to negotiate.*Check concierge availability.*Current terms.*Offer terms/s);
    const targetButton = initial.match(/<button class="([^"]+)" data-variant="secondary">Check concierge availability<\/button>/)?.[1];
    assert.match(targetButton, stacked ? /w-full/ : /flex-1/);
    screen.press('Check concierge availability');
    assert.equal(requests, 1);
    assert.equal(screen.props.draft, undefined);

    screen.press('Prepare to negotiate');
    assert.match(screen.render(), /Negotiation script.*Official provider directory for negotiate.*Request template for negotiate.*Check concierge availability/s);
    screen.press('Check concierge availability');
    assert.equal(requests, 2);
    assert.equal(screen.props.draft, undefined);

    screen.props.issue = 'changed';
    assert.doesNotMatch(screen.render(), /Fixture account|Check concierge availability/);
    assert.equal(screen.actions.has('Check concierge availability'), false);
  }
});
