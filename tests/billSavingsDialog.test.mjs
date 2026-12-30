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
const { addBillDays, billScheduleDates, buildRecurringWorkspace, isCalendarBillCadence } = await import('../packages/core/src/domain/recurring.ts');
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
  const effects = [];
  const actions = new Map();
  const inputs = new Map();
  const focused = [];
  const props = {
    bill: { plan: { name: 'Fixture account 12345', cadence: 'monthly', classification: 'subscription',
      currency: 'USD', amount_cents: 2_400, anchor_date: '2027-01-31', month_anchor_day: 31 }, nextTrackedDue: '2027-03-31', latestPayment,
      marks: [], calendarReady: true, paymentDates: { posted: new Set(), uncertain: new Set() } },
    today: '2027-03-20', visible: true, onDraft: (draft) => { props.draft = draft; }, onClose: empty, onRetry: empty,
  };
  let cursor = 0;
  let dialogOptions;
  const modules = {
    react: {
      useId, useRef: (current) => ({ current }),
      useEffect: (effect) => effects.push(effect),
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
      Pressable: ({ accessibilityLabel, children, onPress, ref }) => {
        const label = accessibilityLabel ?? children?.props?.children;
        if (ref) ref.current = { focus: () => focused.push(label) };
        actions.set(label, onPress);
        return children;
      },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...budget, ...dates, ...money, ...savings, addBillDays, billScheduleDates, isCalendarBillCadence },
    '../lib/formKeyboard': keyboard,
    './budget/BudgetDialog': { BudgetDialog: (options) => {
      dialogOptions = options;
      return options.visible ? createElement('section', { 'aria-label': options.title }, options.children) : null;
    } },
    './BillProviderDirectory': { BillProviderDirectory: ({ kind }) => 'Official provider directory for ' + kind },
    './BillPrivateRequest': { BillPrivateRequest: ({ kind }) => 'Request template for ' + kind },
    './BillCancellationDialog': { BILL_CANCELLATION_CHANNELS: [{ label: 'Provider', steps: 'Check your billing settings.' }] },
    './RecurringBills': { BILL_CADENCE_LABELS: { weekly: 'Weekly', biweekly: 'Every two weeks', monthly: 'Monthly', quarterly: 'Quarterly', annual: 'Annual' } },
    './BillDateInput': { BillDateInput: ({ label, value, onChange, error }) => {
      inputs.set(label, onChange);
      return createElement('span', null, label, ' ', value, error ? ' ' + error : '');
    } },
    '../lib/theme': { useTheme: () => ({ colors: { accent: 'accent' } }) },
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
    props, actions, focused, get dialogOptions() { return dialogOptions; },
    render() {
      cursor = 0;
      actions.clear();
      inputs.clear();
      const markup = renderToStaticMarkup(createElement(exports.BillSavingsDialog, props));
      for (const effect of effects.splice(0)) effect();
      return markup;
    },
    press(label) { actions.get(label)(); },
    enter(label, value) { inputs.get(label)(value); this.render(); },
  };
}

test('a monthly accepted quote keeps the quarterly baseline and prices each promotion and fee separately', () => {
  const screen = dialog();
  screen.props.bill.plan = { ...screen.props.bill.plan, amount_cents: 12000, cadence: 'quarterly', anchor_date: '2027-04-15', month_anchor_day: null };
  screen.props.bill.nextTrackedDue = '2027-04-15';
  screen.props.acceptedQuote = { type: 'quote', monthly_cents: 4000, intro_cents: 2000, intro_months: 3, setup_cents: 1000, exit_cents: 500,
    commitment_months: 12, renewal: 'month_to_month', service: 'same', verified_terms: true, expires_on: '2027-03-25' };
  const initial = screen.render();
  assert.match(initial, /Compare your accepted quote.*Next charge on current plan 2027-04-15.*First charge under offer <\/span>/);
  screen.press('Review comparison');
  assert.match(screen.render(), /Enter today or a future billing date/);
  screen.enter('First charge under offer', '2027-04-15');
  assert.deepEqual([screen.props.draft.currentCadence, screen.props.draft.offerCadence, screen.props.draft.introductory,
    screen.props.draft.offer, screen.props.draft.fee], ['quarterly', 'monthly', '20.00', '40.00', '10.00']);
  screen.press('Review comparison');
  const result = screen.render();
  assert.match(result, /\$50\.00 less with the offer.*\$480\.00.*4 × \$120\.00 quarterly.*\$430\.00/s);
  assert.match(result, /3 × \$20\.00 monthly.*9 × \$40\.00 monthly.*One-time fees on the first offer charge \$10\.00/s);
});

test('negotiation notes work before a quote, reflect edited offer terms, and reset to scheduled terms', () => {
  const screen = dialog();
  screen.render();
  screen.press('Prepare to negotiate');
  let guide = screen.render();
  assert.match(guide, /\$24\.00 monthly or less/);
  assert.match(guide, /Negotiation script.*Official provider directory for negotiate.*Request template for negotiate/s);
  assert.doesNotMatch(guide, /Bill help and requests/);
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
  assert.doesNotMatch(comparison, /Current-plan charges before the offer/);
  assert.match(comparison, /overlapping charges, prorated amounts, refunds, or an early exit fee/);
  screen.press('Edit prices');
  assert.match(screen.render(), /Next charge on current plan 2027-01-15.*First charge under offer 2027-01-01/);
  screen.enter('First charge under offer', '2028-01-15');
  screen.press('Review comparison');
  assert.match(screen.render(), /Both first charges must fall within the same comparison year/);
  screen.press('Reset prices');
  assert.match(screen.render(), /Next charge on current plan 2027-01-15.*First charge under offer 2027-01-15/);
});

test('a month-end offer requires its repeat day and uses it for the promotional cutoff and target', () => {
  const screen = dialog();
  screen.props.bill.nextTrackedDue = '2027-04-30';
  screen.props.bill.plan.amount_cents = 2_000;
  screen.render();
  screen.press('End date');
  screen.render();
  screen.enter('Introductory price per charge', '10.00');
  screen.enter('First date outside the promotion', '2027-05-31');
  screen.enter('Price per charge after promotion', '20.00');

  screen.press('Review comparison');
  assert.equal(screen.focused.at(-1), 'Other day or not sure');
  assert.doesNotMatch(screen.render(), /First-year comparison/);
  screen.press('Prepare to negotiate');
  let guide = screen.render();
  assert.match(guide, /Confirm the day of later offer charges/);
  assert.doesNotMatch(guide, /Price to ask for/);
  screen.press('Edit terms');
  screen.render();

  screen.press('Last day of the month');
  screen.render();
  screen.press('Review comparison');
  let comparison = screen.render();
  assert.match(comparison, /\$10\.00 less with the offer.*April 30, 2027 through April 29, 2028/);
  assert.match(comparison, /\$230\.00.*First charge April 30, 2027.*last day of each billing month.*1 × \$10\.00 monthly before May 31, 2027.*11 × \$20\.00 monthly/);
  screen.press('Show assumptions');
  assert.match(screen.render(), /Its anniversary is April 30, 2028/);
  screen.press('Prepare to negotiate');
  guide = screen.render();
  assert.match(guide, /\$20\.90 monthly or less.*11 regular charges/);

  screen.press('Edit terms');
  screen.render();
  screen.press('Same day as first charge');
  screen.render();
  screen.press('Review comparison');
  comparison = screen.render();
  assert.match(comparison, /\$20\.00 less with the offer.*\$220\.00.*day 30 of each billing month.*2 × \$10\.00 monthly/);
});

test('the offer repeat day is cleared when changing the first charge or cadence', () => {
  const screen = dialog();
  screen.props.bill.nextTrackedDue = '2027-04-30';
  screen.render();
  screen.press('Offer billing frequency, Monthly');
  screen.render();
  screen.press('Quarterly');
  assert.match(screen.render(), /Day of later offer charges/);
  screen.press('Last day of the month');
  assert.match(screen.render(), /Later charges fall on the last day of each billing month/);
  screen.enter('First charge under offer', '2027-06-30');
  assert.equal(screen.props.draft.offerBillingDay, undefined);
  assert.match(screen.render(), /Confirm the day of later offer charges/);
  screen.press('Last day of the month');
  screen.render();
  screen.press('Annual');
  assert.match(screen.render(), /Day of later offer charges/);
  assert.equal(screen.props.draft.offerBillingDay, undefined);
  screen.press('Last day of the month');
  screen.render();
  screen.press('Weekly');
  assert.doesNotMatch(screen.render(), /Day of later offer charges|last day of each billing month/);
  assert.equal(screen.props.draft.offerBillingDay, undefined);
  screen.press('Monthly');
  assert.match(screen.render(), /Confirm the day of later offer charges/);
});

test('a suggested first charge that moves requires the offer billing day to be confirmed again', () => {
  const screen = dialog();
  screen.props.bill.nextTrackedDue = '2027-04-30';
  screen.render();
  screen.press('Last day of the month');
  screen.render();
  screen.press('Prepare to negotiate');
  assert.match(screen.render(), /Price to ask for/);

  screen.props.bill.nextTrackedDue = '2027-05-31';
  const guide = screen.render();
  assert.match(guide, /Confirm the day of later offer charges/);
  assert.doesNotMatch(guide, /Price to ask for/);
  screen.press('Edit terms');
  assert.match(screen.render(), /First charge under offer 2027-05-31/);
  screen.press('Last day of the month');
  assert.match(screen.render(), /Later charges fall on the last day of each billing month/);
});

test('the next estimated charge reflects monthly and quarterly February starts', () => {
  for (const [firstCharge, cadence, nextCharge] of [
    ['2027-02-28', 'Monthly', 'March 31, 2027'],
    ['2027-02-28', 'Quarterly', 'May 31, 2027'],
    ['2028-02-29', 'Monthly', 'March 31, 2028'],
    ['2028-02-29', 'Quarterly', 'May 31, 2028'],
  ]) {
    const screen = dialog();
    screen.props.today = firstCharge;
    screen.props.bill.nextTrackedDue = firstCharge;
    screen.props.bill.plan.anchor_date = firstCharge;
    screen.render();
    if (cadence !== 'Monthly') {
      screen.press('Offer billing frequency, Monthly');
      screen.render();
      screen.press(cadence);
      screen.render();
    }
    assert.match(screen.render(), /Confirm the day of later offer charges/);
    screen.press('Last day of the month');
    assert.ok(screen.render().includes(`Next estimated charge ${nextCharge}.`));
    screen.press('Prepare to negotiate');
    assert.match(screen.render(), /Price to ask for/);
    assert.ok(screen.render().includes(`Would the next charge be on ${nextCharge}?`));
  }
});

test('a quote with an off-cycle first charge keeps the entered date and confirms the next modeled charge', () => {
  const screen = dialog();
  screen.props.today = '2027-02-10';
  screen.props.bill.nextTrackedDue = '2027-02-28';
  screen.props.acceptedQuote = { type: 'quote', monthly_cents: 2_000, intro_cents: 1_000, intro_months: 1, setup_cents: 0, exit_cents: 0,
    commitment_months: 12, renewal: 'month_to_month', service: 'same', verified_terms: true, expires_on: '2027-02-25' };
  screen.render();
  screen.enter('First charge under offer', '2027-02-15');
  screen.press('Last day of the month');
  screen.render();
  screen.press('Review comparison');
  const comparison = screen.render();
  assert.match(comparison, /First charge February 15, 2027.*Next estimated charge March 31, 2027.*1 × \$10\.00 monthly before March 15, 2027.*11 × \$20\.00 monthly/);
  screen.press('Prepare to negotiate');
  const guide = screen.render();
  assert.match(guide, /February 15, 2027 through February 14, 2028/);
  assert.match(guide, /Would the next charge be on March 31, 2027\?/);
  assert.match(guide, /\$25\.27 monthly or less.*11 regular charges/);
});

test('a delayed offer with unknown transition costs blocks savings and the negotiation target', () => {
  const screen = dialog();
  screen.props.today = '2027-01-01';
  screen.props.bill.nextTrackedDue = '2027-01-01';
  Object.assign(screen.props.bill.plan, { anchor_date: '2027-01-01', month_anchor_day: 1, amount_cents: 10_000 });
  screen.render();
  screen.enter('First charge under offer', '2027-07-01');
  screen.enter('Offer price per charge', '100.00');
  screen.press('Review comparison');
  let comparison = screen.render();
  assert.match(comparison, /Confirm what you’ll still pay on the current plan before the first offer charge/);
  assert.doesNotMatch(comparison, /First-year comparison|less with the offer/);
  screen.press('Prepare to negotiate');
  let guide = screen.render();
  assert.match(guide, /Which current-plan charges would I still owe before the first offer charge or on the same day/);
  assert.doesNotMatch(guide, /Price to ask for/);
  screen.press('Edit terms');
  screen.render();
  screen.press('I’ll pay all scheduled charges');
  screen.render();
  screen.press('Review comparison');
  comparison = screen.render();
  assert.match(comparison, /Same first-year cost/);
  assert.match(comparison, /Current-plan charges before the offer \$600\.00 · 6 × \$100\.00 monthly/);
  screen.press('Prepare to negotiate');
  guide = screen.render();
  assert.match(guide, /\$100\.00 monthly or less/);
  assert.match(guide, /\$600\.00 in fees, introductory charges, and current-plan charges paid before the offer starts/);
  screen.press('Edit terms');
  screen.render();
  screen.press('All charges are waived');
  screen.render();
  screen.press('Review comparison');
  comparison = screen.render();
  assert.match(comparison, /\$600\.00 less with the offer/);
  assert.match(comparison, /Current-plan charges before the offer waived · \$0\.00/);
  screen.press('Prepare to negotiate');
  assert.match(screen.render(), /\$200\.00 monthly or less/);
});

test('review returns to the unanswered transition choice when all other fields are valid', () => {
  const screen = dialog();
  screen.render();
  screen.enter('First charge under offer', '2027-05-02');
  screen.enter('Offer price per charge', '21.00');
  screen.press('Review comparison');
  assert.equal(screen.focused.at(-1), 'Not sure');
  assert.doesNotMatch(screen.render(), /First-year comparison/);
});

test('editing a date, price, frequency, billing day, or fee clears a transition confirmation', () => {
  for (const edit of [
    (screen) => screen.enter('Next charge on current plan', '2027-04-01'),
    (screen) => screen.enter('First charge under offer', '2027-07-01'),
    (screen) => screen.enter('Current price per charge', '26.00'),
    (screen) => screen.enter('Offer price per charge', '27.00'),
    (screen) => screen.enter('One-time fees (optional)', '5.00'),
    (screen) => screen.press('Last day of the month'),
    (screen) => {
      screen.press('Current billing frequency, Monthly');
      screen.render();
      screen.press('Weekly');
    },
    (screen) => {
      screen.press('Offer billing frequency, Monthly');
      screen.render();
      screen.press('Quarterly');
    },
  ]) {
    const screen = dialog();
    screen.render();
    screen.enter('First charge under offer', '2027-06-01');
    screen.enter('Offer price per charge', '25.00');
    screen.press('I’ll pay all scheduled charges');
    screen.render();
    assert.equal(screen.props.draft.transition.choice, 'kept');
    edit(screen);
    assert.match(screen.render(), /Confirm what you’ll still pay on the current plan/);
    assert.equal(screen.props.draft.transition, undefined);
    screen.press('Prepare to negotiate');
    assert.doesNotMatch(screen.render(), /Price to ask for/);
  }
});

test('a confirmed delayed transition can set a negotiation target before the offer price is known', () => {
  const screen = dialog();
  screen.render();
  screen.enter('First charge under offer', '2027-04-30');
  screen.press('Same day as first charge');
  screen.render();
  screen.press('I’ll pay all scheduled charges');
  screen.render();
  screen.press('Prepare to negotiate');
  assert.match(screen.render(), /\$22\.00 monthly or less.*12 regular charges and \$24\.00 in fees, introductory charges, and current-plan charges/);
});

test('a verified tracked charge change clears a saved transition confirmation', () => {
  const original = dialog();
  original.render();
  original.enter('First charge under offer', '2027-06-01');
  original.enter('Offer price per charge', '25.00');
  original.press('I’ll pay all scheduled charges');
  original.render();

  const reopened = dialog();
  reopened.props.draft = original.props.draft;
  reopened.render();
  reopened.press('Review comparison');
  assert.match(reopened.render(), /Current-plan charges before the offer \$72\.00 · 3 × \$24\.00 monthly/);

  reopened.props.bill.calendarReady = false;
  assert.doesNotMatch(reopened.render(), /First-year comparison/);
  assert.equal(reopened.props.draft.transition.choice, 'kept');
  reopened.props.bill.calendarReady = true;
  assert.match(reopened.render(), /First-year comparison/);

  reopened.props.bill.marks = [{ nominal_date: '2027-05-31', moved_date: '2027-06-03', status: 'expected' }];
  assert.match(reopened.render(), /Confirm what you’ll still pay on the current plan/);
  assert.equal(reopened.props.draft.transition, undefined);
  reopened.props.bill.marks = [];
  assert.match(reopened.render(), /Confirm what you’ll still pay on the current plan/);
  reopened.props.bill.marks = [{ nominal_date: '2027-05-31', moved_date: '2027-06-03', status: 'expected' }];
  reopened.render();
  reopened.press('I’ll pay all scheduled charges');
  reopened.render();
  reopened.press('Review comparison');
  assert.match(reopened.render(), /Current-plan charges before the offer \$48\.00 · 2 × \$24\.00 monthly/);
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
  screen.press('Same day as first charge');
  screen.render();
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
  screen.press('I’ll pay all scheduled charges');
  screen.render();
  screen.press('Review comparison');
  const comparison = screen.render();
  assert.match(comparison, /2 × \$7\.50 monthly before June 1, 2027/);
  assert.match(comparison, /10 × \$18\.00 monthly after the promotion/);
  screen.press('Prepare to negotiate');
  assert.match(screen.render(), /confirm a first charge on April 30, 2027/);
});

test('a recent reviewed rate is optional, never edits the schedule and keeps the rest of the comparison', () => {
  const charge = { id: 'checked', amountCents: 1900, date: '2027-03-10' };
  const screen = dialog(charge);
  screen.props.bill.reviewedRatePayment = charge;
  const label = 'Use confirmed rate · $19.00';
  assert.match(screen.render(), /reviewed a .*19\.00.*confirmed rate on March 10, 2027/);
  assert.ok(screen.actions.has(label));
  assert.equal([...screen.actions.keys()].some((item) => item?.startsWith('Use recent matched charge')), false);
  assert.equal(screen.props.draft, undefined);
  screen.enter('Offer price per charge', '16.00');
  assert.equal(screen.props.draft.current, '24.00');
  screen.press(label);
  screen.render();
  assert.equal(screen.props.draft.current, '19.00');
  assert.equal(screen.props.draft.offer, '16.00');
  assert.equal(screen.props.bill.plan.amount_cents, 2400);
  assert.equal(screen.actions.has(label), false);
  screen.enter('Current price per charge', '21.00');
  screen.props.bill.reviewedRatePayment = { ...charge, date: '2026-09-01' };
  screen.render();
  assert.equal(screen.actions.has(label), false);
  assert.equal(screen.props.draft.current, '21.00');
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
  screen.press('Bill help and requests');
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
    assert.match(initial, /Fixture account 12345.*\$24\.00.*Monthly.*Next scheduled charge.*Mar 31, 2027.*Prepare to negotiate.*Bill help and requests.*Current terms.*Offer terms/s);
    assert.equal(screen.dialogOptions.avoidAndroidKeyboard, true);
    const targetButton = initial.match(/<button class="([^"]+)" data-variant="ghost">Bill help and requests<\/button>/)?.[1];
    assert.match(targetButton, stacked ? /w-full/ : /flex-1/);
    screen.press('Bill help and requests');
    assert.equal(requests, 1);
    assert.equal(screen.props.draft, undefined);

    screen.press('Prepare to negotiate');
    assert.match(screen.render(), /Negotiation script.*Official provider directory for negotiate.*Request template for negotiate.*Bill help and requests/s);
    assert.equal(screen.dialogOptions.avoidAndroidKeyboard, true);
    screen.press('Bill help and requests');
    assert.equal(requests, 2);
    assert.equal(screen.props.draft, undefined);

    screen.props.issue = 'changed';
    assert.doesNotMatch(screen.render(), /Fixture account|Bill help and requests/);
    assert.equal(screen.actions.has('Bill help and requests'), false);
  }
});
