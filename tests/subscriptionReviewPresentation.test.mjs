import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { formatCompactDate, formatFullDate, formatMonthLabel, formatShortDate } from '../packages/core/src/domain/dates.ts';
import { formatExactMoney, formatMoney } from '../packages/core/src/domain/money.ts';
import { ANNUAL_RENEWAL_REVIEW_DAYS, SUBSCRIPTION_REVIEW_DAYS, addBillDays, buildRecurringWorkspace, canRecordBillCancellation, estimatedAnnualSubscriptionCost, previewBillSchedule, subscriptionCalendarMonths, subscriptionPriceChange, subscriptionReviewAgenda } from '../packages/core/src/domain/recurring.ts';
import { subscriptionReviewQueue, subscriptionSavingsOptions } from '../apps/mintea/components/subscriptionSavingsComparison.ts';

const TODAY = '2026-12-21';
const DUE = '2027-01-22';
const bill = ({ revision = 'first', amount = 12000, changed = 13999, ended = false } = {}) => ({
  id: 'annual', name: 'Annual music', currency: 'USD', cadence: 'annual', accountName: 'Checking',
  estimatedAmountCents: amount, payments: [],
  possiblePriceChange: { id: 'payment', amountCents: changed, date: '2026-12-20' },
  plan: { id: 'annual', state: 'tracked', classification: 'subscription', updated_at: revision, review_renewal: false,
    cancellation_effective_date: ended ? TODAY : null, user_id: 'reader', household_id: 'home', currency: 'USD', cadence: 'annual' },
});
function agenda(value, { complete, ended, overlap, annual, reviewed, rateReviews }) {
  if (rateReviews) {
    const account = { id: value.accountId ?? 'bank', visibility: 'private', currency: 'USD', owner_user_id: 'reader', household_id: 'home' };
    const tracked = { ...value, accountId: account.id, plan: { anchor_date: '2025-01-22', ...value.plan,
      account_id: account.id, amount_cents: value.estimatedAmountCents } };
    const event = { bill: tracked, date: DUE, nominalDate: DUE, status: 'expected', amountCents: value.estimatedAmountCents };
    return subscriptionReviewAgenda([tracked], annual ? [event] : [], TODAY, complete, undefined, reviewed, {
      scope: { userId: 'reader', householdId: 'home' }, accounts: [account], rates: [...rateReviews.values()], ledger: [],
    });
  }
  const next = ended ? undefined : { date: DUE, nominalDate: '2027-01-21', status: 'expected', bill: value, amountCents: value.estimatedAmountCents };
  const priceChange = complete ? subscriptionPriceChange(value) : undefined;
  const priceReviewed = Boolean(priceChange && reviewed.has(priceChange.key));
  const row = { bill: value, next, ended, overlap, unambiguousUpcoming: ended ? 0 : 3,
    priceChange, priceReviewed, reasons: complete ? ended ? ['later-charge'] : overlap ? ['possible-overlap']
      : [...(priceChange && !priceReviewed ? ['price-change'] : []), ...(annual ? ['annual-renewal'] : [])] : [] };
  return {
    rows: [row], review: row.reasons.length ? [row] : [], upcoming: next ? [next] : [], possibleDuplicates: [],
    through: '2027-12-21', possiblePayments: 0, totals: complete && next ? [
      { currency: 'USD', amountCents: value.estimatedAmountCents, hasOverlap: overlap },
    ] : [],
  };
}

function reviewer({ initialExpanded, entry, compact = false } = {}) {
  const source = new URL('../apps/mintea/components/SubscriptionReview.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const state = [];
  const log = [];
  const focusRequests = [];
  const reviewed = new Set();
  const dismissed = new Set();
  let position = 0;
  const node = (type, props) => ({ type, props });
  const components = Object.fromEntries(['Button', 'Card', 'DecorativeIcon', 'Field', 'IconBadge', 'IconButton', 'Money', 'SegmentedControl'].map((name) => [name, name]));
  const dependencies = {
    react: {
      useState(initial) {
        const slot = position++;
        if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
        return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
      },
      useEffect() {}, useId: () => 'subscription-renewals', useMemo(compute) { return compute(); }, useRef(current) { return { current }; },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@mintea/core': { ANNUAL_RENEWAL_REVIEW_DAYS, SUBSCRIPTION_REVIEW_DAYS, addBillDays, canRecordBillCancellation, estimatedAnnualSubscriptionCost,
      formatCompactDate, formatExactMoney, formatFullDate, formatMoney, formatMonthLabel, formatShortDate, subscriptionCalendarMonths },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/useInlineFocus': { useInlineFocus: () => ({
      target: (_key, ref) => (node) => { if (ref) ref.current = node; }, request: (key) => focusRequests.push(key),
    }) },
    './RecurringBills': { BILL_CADENCE_LABELS: { annual: 'Annual', monthly: 'Monthly', weekly: 'Weekly', once: 'One time' }, canOpenBillSavings: (item) => !item.plan.cancellation_effective_date,
      useCompactBillRows: () => compact,
      BillScheduleRows: 'BillScheduleRows' },
    './Switch': { Switch: 'Switch' },
    './DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    './SubscriptionTimeline': { SubscriptionTimeline: 'SubscriptionTimeline' },
    './SubscriptionSavingsDialog': { SubscriptionSavingsDialog: 'SubscriptionSavingsDialog' },
    './subscriptionSavingsComparison': { subscriptionSavingsOptions },
    './ui': components,
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(dependencies, name), name);
    return dependencies[name];
  }, exports);
  return {
    log, focusRequests,
    render({ value = bill(), complete = true, ended = false, overlap = false, annual = true, savings = {}, firstVisit = false, spending,
      duplicates = [], extra = [], savedAgenda, paymentReview, ambiguousRenewalReview, initialAmbiguousRenewal, renewalTrigger, postedPaymentFocus } = {}) {
      position = 0;
      const elements = [];
      function visit(element) {
        if (Array.isArray(element)) return element.forEach(visit);
        if (!element?.props) return;
        elements.push(element);
        visit(element.props.children);
        if (element.type === 'Field') visit(element.props.accessory);
      }
      const current = savedAgenda ? { ...savedAgenda } : firstVisit ? {
        rows: [], review: [], upcoming: [], through: '2027-12-21', totals: [],
      } : agenda(value, { complete, ended, overlap, annual, reviewed, rateReviews: savings.rateReviews });
      current.possibleDuplicates = duplicates;
      for (const item of extra) current.rows.push(...agenda(item, { complete, reviewed,
        ended: Boolean(item.plan.cancellation_effective_date && item.plan.cancellation_effective_date <= TODAY) }).rows);
      if (spending || postedPaymentFocus) visit(exports.SubscriptionSpendingReview({
        history: spending, busy: false, onOpenPayment: ({ paymentId }) => log.push(['charge', paymentId]), paymentReview,
        paymentFocus: postedPaymentFocus,
        onReviewRate: (id) => log.push(['rate', id]), ambiguousRenewalReview, initialAmbiguousRenewal, renewalTrigger,
      }));
      else visit(exports.SubscriptionReview({
        agenda: current, today: TODAY, busy: false,
        queue: subscriptionReviewQueue(current, complete && savings.savingsFocused && savings.savingsReady ? savings.savingsScope : undefined, dismissed),
        onDismissDuplicate: (key) => dismissed.add(key), onRestoreDuplicates: () => dismissed.clear(),
        completeHistory: complete, initialExpanded, entry, canRestoreAnnual: false,
        onReviewAnnual: (item, event) => log.push(['annual', item.id, event.nominalDate]),
        onUseAmount: (item, amount) => log.push(['amount', item.plan.updated_at, amount]),
        onShowRenewalDate: (item, date) => log.push(['calendar', item.id, date]),
        onOpenPayment: (id) => log.push(['charge', id]),
        onRecordCancellation: (item) => log.push(['review cancellation', item.id, item.plan.updated_at]),
        onUndoCancellation: (item) => log.push(['clear', item.id]),
        onKeepPrice: (key) => { reviewed.add(key); log.push(['keep', key]); },
        onRestorePrices: () => { reviewed.clear(); log.push(['restore']); },
        ...savings,
      }));
      return {
        find(type, label) { return elements.find((element) => element.type === type &&
          (label === undefined || element.props.label === label || element.props.accessibilityLabel === label))?.props; },
        all(type) { return elements.filter((element) => element.type === type).map(({ props }) => props); },
        text: elements.flatMap(({ props }) => [props.label, ...[props.children].flat(Infinity)]
          .filter((part) => typeof part === 'string')).join(' ').replace(/\s+/g, ' ').trim(),
      };
    },
  };
}

test('a due confirmed rate reopens from the subscription Review list even without a changed amount', () => {
  const ui = reviewer();
  const value = { ...bill(), possiblePriceChange: undefined };
  const rate = { bill_id: value.id, current: true, plan_revision: 'first', payment_id: null, first_charge_on: TODAY };
  const input = { value, annual: false, savings: { rateReviews: new Map([[value.id, rate]]),
    onReviewRate: (id) => ui.log.push(['rate', id]) } };
  assert.match(ui.render(input).text, /Check the first charge at your confirmed rate/);
  ui.render(input).find('Pressable').onPress();
  ui.render(input).find('Button', 'Review confirmed rate').onPress();
  assert.deepEqual(ui.log, [['rate', value.id]]);
});

function mismatchedRate(billId) {
  return { bill_id: billId, current: true, plan_revision: 'first', first_charge_on: TODAY,
    baseline_cents: 1200, confirmed_cents: 900, payment_id: 'posted-twelve', payment_date: TODAY, payment_cents: 1200,
    evidence_needs_review: false };
}

function reviewedPrice() {
  const account = { id: 'bank', visibility: 'private', currency: 'USD', owner_user_id: 'reader', household_id: 'home' };
  const value = { ...bill({ amount: 1200, changed: 900 }), cadence: 'monthly', accountId: account.id };
  value.plan = { ...value.plan, name: value.name, cadence: value.cadence, amount_cents: 1200, account_id: account.id, anchor_date: '2026-11-20' };
  const debit = { ...value.possiblePriceChange, updatedAt: 'first-revision', currency: 'USD', accountId: account.id };
  const rate = { ...mismatchedRate(value.id), cadence: value.cadence, currency: 'USD', first_charge_on: debit.date,
    payment_id: debit.id, payment_date: debit.date, payment_cents: debit.amountCents, payment_revision: debit.updatedAt };
  const due = { date: TODAY, nominalDate: TODAY, status: 'expected', amountCents: 1200, bill: value,
    hasPossibleMatch: true, possiblePayments: [value.possiblePriceChange] };
  const evid = { scope: { userId: 'reader', householdId: 'home' }, accounts: [account], ledger: [debit], rates: [rate] };
  const read = (evidence = evid, event = due) =>
    subscriptionReviewAgenda([value], [event], TODAY, true, undefined, undefined, evidence);
  return { value, rate, debit, due, evid, read };
}

test('a reviewed first charge explains the difference once and leaves the schedule and dates intact', () => {
  const { value, rate, due, read } = reviewedPrice();
  const savedAgenda = read();
  assert.equal(savedAgenda.review.length, 0);
  assert.deepEqual(savedAgenda.upcoming, [due]);
  assert.equal(savedAgenda.totals[0].amountCents, 1200);
  const ui = reviewer({ initialExpanded: value.id });
  const page = ui.render({ savedAgenda, savings: { rateReviews: new Map([[value.id, rate]]), onReviewRate: () => {} } });
  assert.equal(page.find('SegmentedControl').options[0].label, 'Review · 0');
  assert.match(page.text, /First charge reviewed at \$9\.00/);
  assert.match(page.text, /schedule stays at \$12\.00/);
  assert.doesNotMatch(page.text, /Possible charge of|Review a changed amount|If the amount repeats|less per charge/);
  assert.equal(page.find('Button', 'Review new amount'), undefined);
  assert.ok(page.find('Button', 'Review confirmed rate'));
  assert.ok(page.find('Button', 'Edit schedule'));
});

test('the review queue distinguishes an unrelated merchant from an exact second charge', () => {
  const { debit, evid, read } = reviewedPrice();
  const first = { ...debit, payee: 'music', normalizedName: 'annual music', description: 'Card autopay' };
  const other = { ...first, id: 'other-debit', payee: 'cinema', normalizedName: 'cinema' };
  const matched = read({ ...evid, ledger: [first, other] });
  assert.equal(matched.rows[0].reviewedRatePayment.id, first.id);
  assert.equal(matched.review.length, 0);
  const duplicate = read({ ...evid, ledger: [first, { ...other, normalizedName: first.normalizedName }] });
  assert.equal(duplicate.rows[0].reviewedRatePayment, undefined);
  assert.equal(duplicate.review.length, 1);
});

test('only the reviewed debit suppresses a suggestion and a mismatch stays in the shared review count', () => {
  const { rate, debit, due, evid, read } = reviewedPrice();
  for (const patch of [
    { rates: [] }, { rates: [{ ...rate, payment_id: 'other' }] }, { rates: [{ ...rate, plan_revision: 'old' }] },
    { rates: [{ ...rate, payment_revision: 'old' }] }, { rates: [{ ...rate, evidence_needs_review: true }] },
    { rates: [{ ...rate, first_charge_on: '2026-12-01' }] }, { rates: [{ ...rate, current: false }] },
    { paymentRevisions: new Map([[debit.id, 'edited']]) }, { ledger: [{ ...debit, providerTransfer: true }] },
    { ledger: [debit, { ...debit, id: 'duplicate' }] }, { ledger: [] }, { accounts: [] },
    { scope: { ...evid.scope, userId: 'other' } }, { scope: { ...evid.scope, householdId: 'other' } },
  ]) {
    const changed = read({ ...evid, ...patch });
    assert.deepEqual(changed.review[0].reasons, ['price-change']);
    assert.equal(changed.rows[0].reviewedRatePayment, undefined);
  }
  const unrelated = read(evid, { ...due, possiblePayments: [{ ...debit, id: 'other' }] });
  assert.deepEqual(unrelated.review[0].reasons, ['possible-payment']);
  const mismatch = read({ ...evid, rates: [{ ...rate, confirmed_cents: 880 }] });
  assert.deepEqual(mismatch.review[0].reasons, ['rate-mismatch']);
  assert.equal(mismatch.rows[0].reviewedRatePayment, undefined);
  assert.equal(subscriptionReviewQueue(mismatch, evid.scope).count, 1);
});

test('a first charge equal to the old price stays in Review until the confirmed amount is reviewed or the rate is removed', () => {
  const ui = reviewer();
  const value = { ...bill({ amount: 1200, changed: 1200 }), name: 'Monthly music', cadence: 'monthly' };
  value.plan = { ...value.plan, cadence: 'monthly' };
  const rateReviews = new Map([[value.id, mismatchedRate(value.id)]]);
  const input = { value, annual: false, savings: { rateReviews, onReviewRate: (id) => ui.log.push(['rate', id]) } };
  const mismatch = /Posted charge differs from the confirmed rate/;
  const page = ui.render(input);
  assert.equal(page.find('SegmentedControl').value, 'review');
  assert.equal(page.find('SegmentedControl').options[0].label, 'Review · 1');
  assert.match(page.text, mismatch);
  assert.doesNotMatch(page.text, /Check the first charge at your confirmed rate/);
  page.find('Pressable').onPress();
  const opened = ui.render(input);
  assert.equal(opened.find('Button', 'Review new amount'), undefined);
  opened.find('Button', 'Review confirmed rate').onPress();
  assert.deepEqual(ui.log, [['rate', value.id]]);

  rateReviews.set(value.id, { ...mismatchedRate(value.id), payment_id: 'posted-nine', payment_cents: 900 });
  const matched = ui.render(input);
  assert.doesNotMatch(matched.text, mismatch);
  assert.equal(matched.find('SegmentedControl').options[0].label, 'Review · 0');
  assert.ok(matched.find('Button', 'Review confirmed rate'));
  rateReviews.set(value.id, mismatchedRate(value.id));
  assert.match(ui.render(input).text, mismatch);
  rateReviews.delete(value.id);
  const removed = ui.render(input);
  assert.equal(removed.find('SegmentedControl').options[0].label, 'Review · 0');
  assert.equal(removed.find('Button', 'Review confirmed rate'), undefined);
});

test('a mismatched charge queues only against its current schedule and verified posted evidence', () => {
  const ui = reviewer();
  const value = { ...bill(), possiblePriceChange: undefined };
  const rate = mismatchedRate(value.id);
  const rateReviews = new Map();
  const input = { value, annual: false, savings: { rateReviews } };
  for (const change of [{ current: false }, { plan_revision: 'prior' }, { bill_id: 'other' }, { evidence_needs_review: true },
    { payment_date: null }, { payment_date: DUE }, { payment_cents: null }]) {
    rateReviews.set(value.id, { ...rate, ...change });
    const result = ui.render(input);
    assert.doesNotMatch(result.text, /Posted charge differs from the confirmed rate/);
    assert.equal(result.find('SegmentedControl').options[0].label, 'Review · 0');
  }
  rateReviews.set(value.id, { ...rate, payment_id: null, payment_date: null, payment_cents: null, evidence_needs_review: true });
  assert.match(ui.render(input).text, /Check the first charge at your confirmed rate/);
});

test('a mismatched charge counts its schedule once alongside renewal and duplicate reviews', () => {
  const ui = reviewer();
  const value = { ...bill(), name: 'Music', accountId: 'bank', possiblePriceChange: undefined };
  const other = { ...value, id: 'other', accountName: 'Card', accountId: 'card', plan: { ...value.plan, id: 'other' } };
  const duplicates = [{ key: 'music', name: 'Music', currency: 'USD', schedules: [value, other].map((bill, index) => ({
    bill, latest: { id: `payment-${index}`, amountCents: 1200, date: TODAY },
  })) }];
  const savings = { savingsScope: { userId: 'reader', householdId: 'home' }, savingsReady: true, savingsFocused: true,
    rateReviews: new Map([[value.id, mismatchedRate(value.id)]]) };
  for (const annual of [false, true]) {
    const input = { value, annual, extra: [other], duplicates, savings };
    const page = ui.render(input);
    assert.equal(page.find('SegmentedControl').options[0].label, 'Review · 2');
    assert.equal(page.text.match(/Posted charge differs from the confirmed rate/g)?.length, 1);
  }
  const input = { value, annual: false, extra: [other], duplicates, savings };
  ui.render(input).find('Button', 'Dismiss for this session').onPress();
  const afterDismissal = ui.render(input);
  assert.equal(afterDismissal.find('SegmentedControl').options[0].label, 'Review · 1');
  assert.match(afterDismissal.text, /Posted charge differs from the confirmed rate/);
});

test('posted spending opens by month, labels incomplete evidence and links to the verified charge', () => {
  const view = reviewer();
  const charges = [{ id: 'posted-1', date: '2026-02-04', amountCents: 900 }];
  const spending = { incomplete: true, ambiguous: true, months: [
    { month: '2026-03', currencies: [{ currency: 'CAD', amountCents: 1500n, subscriptions: [
      { id: 'news', name: 'News', ended: false, amountCents: 1500n, payments: [{ id: 'posted-2', date: '2026-03-04', amountCents: 1500 }] },
    ] }] },
    { month: '2026-02', currencies: [{ currency: 'USD', amountCents: 900n, subscriptions: [
      { id: 'music', name: 'Music', ended: true, amountCents: 900n, payments: charges },
    ] }] },
  ] };
  let page = view.render({ spending });
  assert.doesNotMatch(page.text, /Mar 2026|News/);
  page.find('Pressable').onPress();
  page = view.render({ spending });
  assert.match(page.text, /totals may be incomplete.*conflicting subscription links.*Mar 2026.*CAD.*News/);
  page.find('Button', 'Earlier month').onPress();
  page = view.render({ spending });
  assert.match(page.text, /Feb 2026.*USD.*Music · Ended/);
  page.find('Pressable', 'Show posted payments for Music').onPress();
  page = view.render({ spending });
  page.find('Pressable', 'Open Music payment, February 4, 2026 · $9.00 USD').onPress();
  assert.deepEqual(view.log, [['charge', 'posted-1']]);
});

test('posted spending labels a first charge at the confirmed rate and opens an unverified rate for review', () => {
  const view = reviewer();
  const spending = { incomplete: false, ambiguous: false, rateReviewsToCheck: [{ billId: 'music', name: 'Music' }], months: [
    { month: '2026-03', currencies: [{ currency: 'USD', amountCents: 901n, subscriptions: [
      { id: 'video', name: 'Video', ended: false, amountCents: 901n, payments: [
        { id: 'first-charge', date: '2026-03-04', amountCents: 901, firstChargeAtConfirmedRate: true },
      ] },
    ] }] },
  ] };
  view.render({ spending }).find('Pressable').onPress();
  const displayed = view.render({ spending });
  displayed.find('Button', 'Review confirmed rate for Music').onPress();
  displayed.find('Pressable', 'Show posted payments for Video').onPress();
  view.render({ spending }).find('Pressable', 'Open Video payment, March 4, 2026 · $9.01 USD · First charge at confirmed rate').onPress();
  assert.deepEqual(view.log, [['rate', 'music'], ['charge', 'first-charge']]);
});

test('posted payment details reopen for the same month and subscription after the panel remounts', () => {
  const month = (value, subscriptions) => ({ month: value, currencies: [{ currency: 'USD', amountCents: 901n, subscriptions }] });
  const subscription = { id: 'audio', name: 'Dew Audio', ended: false, amountCents: 901n, payments: [
    { id: 'first-charge', date: '2026-11-29', amountCents: 901, firstChargeAtConfirmedRate: true },
  ] };
  const newer = { ...subscription, id: 'coffee', name: 'Coffee', payments: [] };
  const spending = { incomplete: false, ambiguous: false, months: [month('2026-11', [subscription])] };
  const visited = reviewer();
  visited.render({ spending }).find('Pressable').onPress();
  visited.render({ spending }).find('Pressable', 'Show posted payments for Dew Audio').onPress();
  const actionLabel = 'Open Dew Audio payment, November 29, 2026 · $9.01 USD · First charge at confirmed rate';
  visited.render({ spending }).find('Pressable', actionLabel).onPress();
  assert.deepEqual(visited.log, [['charge', 'first-charge']]);

  const updated = { ...spending, months: [month('2026-12', [newer]), ...spending.months] };
  assert.match(visited.render({ spending: updated }).text, /Nov 2026.*Dew Audio/);
  const postedPaymentFocus = { month: '2026-11', billId: 'audio', paymentId: 'first-charge',
    section: { current: null }, row: { current: null }, action: { current: null } };
  const remounted = reviewer();
  assert.equal(remounted.render({ postedPaymentFocus }).text, '');
  const restored = remounted.render({ spending: updated, postedPaymentFocus });
  assert.match(restored.text, /Nov 2026.*Dew Audio/);
  assert.doesNotMatch(restored.text, /Coffee/);
  assert.equal(restored.find('Pressable', 'Hide posted payments for Dew Audio').ref, postedPaymentFocus.row);
  assert.equal(restored.find('Pressable', actionLabel).ref, postedPaymentFocus.action);
  const otherPayment = { ...subscription.payments[0], id: 'different-charge' };
  const missing = { ...spending, months: [month('2026-11', [{ ...subscription, payments: [otherPayment] }])] };
  const changed = remounted.render({ spending: missing, postedPaymentFocus });
  assert.equal(changed.find('Pressable', 'Hide posted payments for Dew Audio').ref, postedPaymentFocus.row);
  assert.equal(changed.find('Pressable', actionLabel).ref, undefined);
});

test('posted spending offers a separate review for detected renewals before they are confirmed', () => {
  const view = reviewer();
  const subscription = bill();
  const renewal = { bill: subscription, nominalDate: '2026-12-27', date: '2026-12-27',
    amountCents: 2500, status: 'expected', reviewableDetectedPayment: { id: 'renewal', date: TODAY, amountCents: 2500 } };
  const spending = { incomplete: false, ambiguous: false, months: [] };
  const paymentReview = {
    dates: new Map([[subscription.id, [renewal, { ...renewal, paymentId: 'confirmed', reviewedPaymentMatch: {} }]]]),
    open: (event) => view.log.push(['review', event.reviewableDetectedPayment.id]),
  };
  const collapsed = view.render({ spending, paymentReview });
  assert.match(collapsed.text, /Posted subscription spending.*1 payment to review/);
  assert.doesNotMatch(collapsed.text, /Confirm a posted payment/);
  collapsed.find('Pressable').onPress();
  let page = view.render({ spending, paymentReview });
  assert.match(page.text, /1 payment to review.*No verified posted subscription payments/);
  assert.doesNotMatch(page.text, /\$25\.00/);
  page.find('Pressable', '1 payment to review')?.onPress();
  page = view.render({ spending, paymentReview });
  page.find('Button', 'Review Annual music · $25.00 USD · Posted December 21, 2026 · Due December 27, 2026').onPress();
  assert.deepEqual(view.log, [['review', 'renewal']]);
});

test('posted spending keeps ambiguous renewals in a compact inspection list separate from confirmation', () => {
  const view = reviewer();
  const spending = { incomplete: false, ambiguous: false, months: [] };
  const events = ['2026-12-15', '2026-11-15', '2026-10-15', '2026-09-15'].map((date) => ({
    bill: bill(), date, nominalDate: date.replace('-15', '-12'), hasAmbiguousDetectedPayments: true,
  }));
  const ambiguousRenewalReview = { events, open: (event) => view.log.push(['inspect', event.date, event.nominalDate]) };
  const collapsed = view.render({ spending, ambiguousRenewalReview });
  assert.match(collapsed.text, /4 renewals with possible matches/);
  assert.doesNotMatch(collapsed.text, /Annual music/);
  collapsed.find('Pressable').onPress();
  let page = view.render({ spending, ambiguousRenewalReview });
  const toggle = page.find('Pressable', '4 renewals with possible matches');
  assert.equal(toggle.accessibilityState.expanded, false);
  toggle.onPress();
  page = view.render({ spending, ambiguousRenewalReview });
  assert.equal(page.find('Pressable', '4 renewals with possible matches')['aria-controls'], 'subscription-renewals');
  assert.match(page.text, /Verified totals exclude these possible matches/);
  assert.doesNotMatch(page.text, /September 15|Confirm a posted payment/);
  page.find('Button', 'Show more renewals').onPress();
  page = view.render({ spending, ambiguousRenewalReview });
  page.find('Pressable', 'View possible matches for Annual music · Due September 15, 2026 · Originally due September 12, 2026').onPress();
  assert.deepEqual(view.log, [['inspect', '2026-09-15', '2026-09-12']]);
  assert.deepEqual(view.focusRequests, ['annual/2026-09-12']);
  assert.doesNotMatch(view.render({ spending }).text, /possible matches|Annual music/);

  const renewalTrigger = { current: null };
  const returning = reviewer().render({ spending, ambiguousRenewalReview, renewalTrigger,
    initialAmbiguousRenewal: { billId: 'annual', date: '2026-09-15', nominalDate: '2026-09-12' } });
  const restored = returning.find('Pressable', 'View possible matches for Annual music · Due September 15, 2026 · Originally due September 12, 2026');
  const control = {};
  restored.ref(control);
  assert.equal(renewalTrigger.current, control);
});

test('the public cancellation guide remains in the subscription list when nothing is tracked', () => {
  const cancellationGuide = { type: 'Button', props: { label: 'Open cancellation guide' } };
  for (const firstVisit of [true, false]) {
    const view = reviewer({ entry: 'cancel' }).render({ firstVisit, savings: { cancellationGuide, savingsReady: true } });
    assert.ok(view.find('Button', 'Open cancellation guide'));
    if (firstVisit) assert.ok(view.find('Button', 'Manage existing bills'));
  }
});

test('the saved estimate rolls from today and shows a future schedule start beyond the window only with current evidence', () => {
  const plan = { ...bill().plan, name: 'Music', amount_cents: 999, cadence: 'weekly', anchor_date: '2027-01-01',
    source_payment_id: null, evidence_ids: [] };
  const saved = (draft, overrides = []) => {
    const workspace = buildRecurringWorkspace({ plans: [draft], overrides, ledger: [], accounts: [], detected: [], today: TODAY });
    return subscriptionReviewAgenda(workspace.bills, workspace.events, TODAY, true);
  };
  const preview = previewBillSchedule(plan, TODAY);
  assert.deepEqual([preview.start, preview.end, preview.amountCents], ['2027-01-01', '2027-12-31', 52_947]);
  const current = saved(plan);
  assert.deepEqual(current.totals, [{ currency: 'USD', amountCents: 50_949, hasOverlap: false }]);
  const ui = reviewer();
  const savings = { savingsFocused: true, savingsReady: true };
  assert.match(reviewer({ compact: true }).render({ savedAgenda: current, savings }).text,
    /Dec 21, 2026 – Dec 20, 2027/);
  assert.match(ui.render({ savedAgenda: current, savings }).text,
    /Next 12 months.*December 21, 2026 – December 20, 2027.*\$509\.49/);

  const atBoundary = saved({ ...plan, cadence: 'annual', anchor_date: current.through });
  assert.deepEqual(atBoundary.totals, []);
  assert.equal(atBoundary.rows[0].next.date, current.through);
  const boundaryUi = reviewer({ initialExpanded: plan.id, compact: true });
  const boundary = boundaryUi.render({ savedAgenda: atBoundary, savings });
  assert.match(boundary.text, /No scheduled charges.*Due Dec 21, 2027 · Outside the next 12 months/);
  assert.match(boundary.text, /Flag the next unpaid charge when it’s due within 14 days/);
  boundary.find('Button', 'View due date on calendar').onPress();
  assert.deepEqual(boundaryUi.log, [['calendar', plan.id, current.through]]);

  const far = { ...plan, cadence: 'monthly', anchor_date: '2028-01-01' };
  const future = saved(far);
  assert.equal(future.rows[0].next, undefined);
  assert.deepEqual(future.totals, []);
  assert.match(ui.render({ savedAgenda: future, savings }).text,
    /No scheduled charges.*Schedule starts January 1, 2028.*Outside the next 12 months/);
  for (const props of [{ complete: false }, { savings: { ...savings, savingsReady: false } },
    { savings: { ...savings, savingsFocused: false } }]) {
    assert.doesNotMatch(ui.render({ savedAgenda: future, savings, ...props }).text, /Schedule starts/);
  }

  const override = { bill_id: far.id, nominal_date: far.anchor_date, status: 'expected', moved_date: null };
  for (const adjusted of [
    saved({ ...far, cancellation_effective_date: '2027-12-31' }),
    saved(far, [{ ...override, status: 'skipped' }]),
    saved(far, [{ ...override, status: 'paid' }]),
    saved(far, [{ ...override, moved_date: '2028-01-15' }]),
  ]) assert.doesNotMatch(ui.render({ savedAgenda: adjusted, savings }).text, /Schedule starts/);
  const moved = saved(far, [{ ...override, moved_date: '2027-12-01' }]);
  assert.match(ui.render({ savedAgenda: moved, savings }).text, /Due Dec 1/);
  assert.doesNotMatch(ui.render({ savedAgenda: moved, savings }).text, /Schedule starts/);
});

test('Next due orders displayed future start dates and puts unavailable dates last', () => {
  const original = { ...bill().plan, amount_cents: 1000, cadence: 'monthly', source_payment_id: null, evidence_ids: [] };
  const plans = [
    { ...original, id: 'next', name: 'Upcoming video', anchor_date: '2027-01-02' },
    { ...original, id: 'far-later', name: 'Alpha news', anchor_date: '2028-06-04' },
    { ...original, id: 'far-earlier', name: 'Zebra fitness', anchor_date: '2028-01-04' },
    { ...original, id: 'unknown', name: 'Aardvark radio', anchor_date: '2028-01-03' },
  ];
  const overrides = [{ bill_id: 'unknown', nominal_date: '2028-01-03', moved_date: null, status: 'skipped' }];
  const workspace = buildRecurringWorkspace({ plans, overrides, ledger: [], accounts: [], detected: [], today: TODAY });
  const view = reviewer({ entry: 'subscriptions', compact: true });
  const savings = { savingsFocused: true, savingsReady: true };
  const ready = subscriptionReviewAgenda(workspace.bills, workspace.events, TODAY, true);
  const page = view.render({ savedAgenda: ready, savings });
  assert.match(page.text, /Upcoming video.*Zebra fitness.*Schedule starts Jan 4, 2028.*Alpha news.*Schedule starts Jun 4, 2028.*Aardvark radio/);
  assert.equal(page.all('SegmentedControl').find(({ options }) => options.some(({ label }) => label === 'Next due')).value, 'due');

  const partial = subscriptionReviewAgenda(workspace.bills, workspace.events, TODAY, false);
  const checking = view.render({ savedAgenda: partial, complete: false, savings });
  assert.match(checking.text, /Upcoming video.*Aardvark radio.*Alpha news.*Zebra fitness/);
  assert.doesNotMatch(checking.text, /Schedule starts/);
});

test('a first visit surfaces payment evidence, while tracked subscriptions keep estimates collapsed', () => {
  const first = reviewer();
  const existing = reviewer();
  const repeating = { id: 'source', name: 'Gym', estimatedAmountCents: 2999 };
  const logs = [];
  const savings = { savingsFocused: true, savingsReady: true,
    estimates: { bills: [repeating], actions: {}, onTrackSubscription: (item) => logs.push(item) } };
  const page = first.render({ firstVisit: true, savings });
  assert.doesNotMatch(page.text, /No subscriptions tracked|Add subscription/);
  assert.equal(page.find('Pressable').accessibilityLabel, 'Review 1 repeating payment');
  assert.equal(page.find('Pressable')['aria-expanded'], true);
  assert.deepEqual(page.find('BillScheduleRows').bills, [repeating]);
  assert.equal(existing.render({ savings }).find('BillScheduleRows'), undefined);
  assert.deepEqual(logs, []);
  page.find('BillScheduleRows').onTrackSubscription(repeating);
  assert.deepEqual(logs, [repeating]);
  const tracked = existing.render({ savings });
  assert.match(tracked.text, /\$120\.00/);
  tracked.find('Pressable').onPress();
  assert.deepEqual(existing.render({ savings }).find('BillScheduleRows').bills, [repeating]);
  assert.equal(existing.render({ savings, complete: false }).find('BillScheduleRows'), undefined);
  assert.equal(existing.render({ savings: { ...savings, savingsFocused: false } }).find('BillScheduleRows'), undefined);
  assert.equal(existing.render({ savings: { ...savings, savingsReady: false } }).find('BillScheduleRows'), undefined);
  assert.match(first.render({ firstVisit: true, savings: { ...savings, estimates: undefined } }).text, /No subscriptions tracked/);
});

test('unverified subscription history keeps saved plans accessible without empty or aggregate claims', () => {
  const ui = reviewer();
  const verified = ui.render();
  assert.equal(verified.find('SegmentedControl').value, 'review');
  const checking = ui.render({ complete: false });
  assert.match(checking.text, /Saved subscriptions.*Annual music.*Scheduled/);
  assert.doesNotMatch(checking.text, /Next 12 months|No subscriptions|Refresh payment history/);
  assert.deepEqual(checking.find('SegmentedControl').options,
    [{ value: 'active', label: 'Active' }, { value: 'ended', label: 'Ended' }]);
  assert.equal(checking.find('SegmentedControl').value, 'active');
  checking.find('SegmentedControl').onChange('ended');
  assert.doesNotMatch(ui.render({ complete: false }).text, /No subscriptions have ended/);
  const firstVisit = reviewer().render({ complete: false, firstVisit: true });
  assert.doesNotMatch(firstVisit.text, /No subscriptions/);
  assert.ok(firstVisit.find('Button', 'Manage existing bills'));
});

test('compact subscription rows keep the due amount and date together below the schedule name', () => {
  for (const compact of [true, false]) {
    const page = reviewer({ compact }).render();
    const row = page.find('Pressable');
    const [title, trailingAmount] = row.children;
    const amount = compact ? title.props.children.at(-1) : trailingAmount;
    assert.equal(amount.props.children[0].props.cents, 12000);
    assert.match(amount.props.children[1].props.children.join(''), /Due Jan 22/);
    assert.match(amount.props.className, compact ? /flex-wrap/ : /items-end/);
    assert.equal(row.accessibilityState.expanded, false);
  }
});

test('saved subscriptions can be searched by name or account on compact screens', () => {
  const gym = { ...bill(), id: 'gym', name: 'Gym', accountName: 'Rewards Card' };
  const archive = { ...bill({ ended: true }), id: 'archive', name: 'Old music' };
  const ui = reviewer({ compact: true, entry: 'subscriptions' });
  const input = { extra: [gym, archive] };
  let page = ui.render(input);
  const search = () => page.find('Field', 'Search subscriptions');
  assert.equal(search().role, 'searchbox');
  search().onChangeText('  ＭUSIC  ');
  page = ui.render(input);
  assert.match(page.text, /1 match.*Annual music/);
  assert.doesNotMatch(page.text, /Gym|Old music/);
  page.find('SegmentedControl').onChange('ended');
  page = ui.render(input);
  assert.match(page.text, /1 match.*Old music/);
  assert.doesNotMatch(page.text, /Annual music/);
  page.find('SegmentedControl').onChange('active');
  page = ui.render(input);
  search().onChangeText('rewards');
  page = ui.render(input);
  assert.match(page.text, /1 match.*Gym/);
  search().onChangeText('unknown');
  page = ui.render({ ...input, complete: false });
  assert.match(page.text, /No matching subscriptions/);
  assert.doesNotMatch(page.text, /No active subscriptions|Next 12 months|Annual music|Gym/);
  let focused = false;
  search().ref.current = { focus() { focused = true; } };
  page.find('IconButton', 'Clear subscription search').onPress();
  assert.equal(focused, true);
  assert.match(ui.render(input).text, /Annual music.*Gym/);
});

test('highest charge sorts saved schedules within each currency and retains the due-date ordering as an option', () => {
  const first = { ...bill({ amount: 1000 }), name: 'Music' };
  const usd = { ...bill({ amount: 8000 }), id: 'usd', name: 'TV' };
  const cad = { ...bill({ amount: 400 }), id: 'cad', name: 'Mobile', currency: 'CAD' };
  const largerCad = { ...bill({ amount: 3000 }), id: 'cad-plus', name: 'Network', currency: 'CAD' };
  const ui = reviewer({ entry: 'subscriptions' });
  const input = { value: first, extra: [usd, cad, largerCad] };
  let page = ui.render(input);
  assert.match(page.text, /Music.*TV.*Mobile.*Network/);
  const sort = () => page.all('SegmentedControl').find(({ options }) => options.some(({ label }) => label === 'Highest charge'));
  assert.equal(sort().value, 'due');
  sort().onChange('amount');
  page = ui.render(input);
  assert.deepEqual(page.all('Text').filter(({ accessibilityRole, 'aria-level': level }) => accessibilityRole === 'header' && level === 3)
    .map(({ children }) => children), ['CAD', 'USD']);
  assert.match(page.text, /CAD.*Network.*Mobile.*USD.*TV.*Music/);
  page.find('Pressable').onPress();
  page = ui.render(input);
  page.find('Button', 'View due date on calendar').onPress();
  assert.deepEqual(ui.log, [['calendar', 'cad-plus', DUE]]);
  page.find('Field', 'Search subscriptions').onChangeText('tv');
  page = ui.render(input);
  assert.match(page.text, /1 match.*TV/);
  assert.doesNotMatch(page.text, /Network|Mobile|Music/);
  page.find('IconButton', 'Clear subscription search').onPress();
  page = ui.render(input);
  sort().onChange('due');
  assert.match(ui.render(input).text, /Music.*TV.*Mobile.*Network/);
});

test('annual cost compares billing cadences within each currency on the compact saved list', () => {
  function recorded(id, name, cadence, amount, currency = 'USD', cutoff = null) {
    const original = bill({ amount });
    return { ...original, id, name, cadence, currency, possiblePriceChange: undefined,
      plan: { ...original.plan, id, cadence, currency, cancellation_effective_date: cutoff } };
  }
  const annual = recorded('annual', 'Annual music', 'annual', 14999);
  const weekly = recorded('weekly', 'Weekly fitness', 'weekly', 299);
  const monthly = recorded('monthly', 'Monthly video', 'monthly', 1299);
  const cad = recorded('cad', 'Canadian news', 'monthly', 499, 'CAD');
  const once = recorded('once', 'One-off setup', 'once', 100000);
  const ending = recorded('ending', 'Ending streaming', 'weekly', 100000, 'USD', '2027-03-05');
  const ended = recorded('ended', 'Old subscription', 'annual', 99999, 'USD', TODAY);
  const input = { value: annual, extra: [weekly, monthly, cad, once, ending, ended], annual: false };
  const ui = reviewer({ compact: true, entry: 'subscriptions' });
  let page = ui.render(input);
  const sort = () => page.all('SegmentedControl').find(({ options }) => options.some(({ label }) => label === 'Annual cost'));
  assert.equal(page.all('View').find(({ accessibilityLabel }) => accessibilityLabel === 'Sort subscriptions').role, 'group');
  assert.equal(sort().value, 'due');
  assert.doesNotMatch(page.text, /estimated per year/);
  sort().onChange('annual');
  page = ui.render(input);
  assert.match(page.text, /assume a full year at the same price/);
  assert.deepEqual(page.all('Text').filter(({ accessibilityRole, 'aria-level': level }) => accessibilityRole === 'header' && level === 3)
    .map(({ children }) => children), ['CAD', 'USD']);
  assert.match(page.text, /Canadian news.*CA\$59\.88 CAD estimated per year 12 charges of CA\$4\.99.*USD.*Monthly video.*\$155\.88 USD estimated per year 12 charges of \$12\.99.*Weekly fitness.*\$155\.48 USD estimated per year 52 charges of \$2\.99.*Annual music.*\$149\.99 USD estimated per year 1 charge of \$149\.99/);
  for (const compact of [true, false]) {
    const list = reviewer({ compact, entry: 'subscriptions' });
    list.render(input).all('SegmentedControl').find(({ options }) => options.some(({ value }) => value === 'annual')).onChange('annual');
    const sorted = list.render(input);
    assert.deepEqual(sorted.all('Text').filter(({ children, className }) =>
      typeof children === 'string' && / (USD|CAD)$/.test(children) && /font-semibold/.test(className))
      .map(({ children }) => children), ['CA$59.88 CAD', '$155.88 USD', '$155.48 USD', '$149.99 USD']);
    assert.match(sorted.text, /Weekly fitness Weekly .*Checking.*52 charges of \$2\.99 Due Jan 22/);
    assert.deepEqual(sorted.all('Money').map(({ cents }) => cents), [once.estimatedAmountCents, ending.estimatedAmountCents]);
  }
  assert.match(page.text, /Annual music.*One-off setup.*No annual estimate.*Ending streaming.*No annual estimate/);
  assert.doesNotMatch(page.text, /Old subscription/);

  page.find('Field', 'Search subscriptions').onChangeText('fitness');
  page = ui.render({ ...input, complete: false });
  assert.match(page.text, /1 match.*Weekly fitness.*\$155\.48 USD estimated per year/);
  assert.doesNotMatch(page.text, /Canadian news|Monthly video/);
  page.find('IconButton', 'Clear subscription search').onPress();
  page = ui.render(input);
  page.find('SegmentedControl').onChange('ended');
  page = ui.render(input);
  assert.match(page.text, /Old subscription/);
  assert.doesNotMatch(page.text, /estimated per year|No annual estimate|Annual cost/);
  assert.equal(sort(), undefined);
});

test('annual estimates preserve exact cents and exclude nonrecurring or inactive plans', () => {
  const { plan } = bill();
  for (const [cadence, charges] of [['weekly', 52], ['biweekly', 26], ['monthly', 12], ['quarterly', 4], ['annual', 1]]) {
    assert.deepEqual(estimatedAnnualSubscriptionCost({ plan, cadence, estimatedAmountCents: 399 }),
      { charges, amountCents: 399n * BigInt(charges) });
  }
  assert.deepEqual(estimatedAnnualSubscriptionCost({ plan, cadence: 'weekly', estimatedAmountCents: Number.MAX_SAFE_INTEGER }),
    { charges: 52, amountCents: 468374361246531532n });

  const recurring = { plan, cadence: 'monthly', estimatedAmountCents: 399 };
  for (const fields of [
    { cadence: 'once' }, { estimatedAmountCents: 0 }, { estimatedAmountCents: Number.MAX_SAFE_INTEGER + 1 },
    { plan: null }, { plan: { ...plan, state: 'ignored' } }, { plan: { ...plan, cancellation_effective_date: '2027-03-05' } },
  ]) assert.equal(estimatedAnnualSubscriptionCost({ ...recurring, ...fields }), null);
});

test('expanded subscription charge buttons identify their exact opener and restore the same authorized Review row', () => {
  for (const compact of [true, false]) {
    const value = bill();
    const checking = { id: 'checking' };
    value.plan.account_id = checking.id;
    value.payments = [{ id: 'latest', date: '2026-12-19', amountCents: 12000 }];
    value.possibleUnusualCharge = { id: 'unusual', date: '2026-12-18', amountCents: 20000, scheduledAmountCents: 12000 };
    const ui = reviewer({ compact });
    const openings = [];
    const input = { value, savings: { accounts: [checking], onOpenSubscriptionCharge: (target) => { openings.push(target); return true; } } };
    ui.render(input).find('Pressable').onPress();
    const details = ui.render(input);
    details.find('Button', 'Open charge').onPress();
    details.find('Button', 'Open unusually high charge').onPress();
    const latest = details.all('Button').find(({ label }) => label.startsWith('Latest matched charge'));
    latest.onPress();
    assert.deepEqual(openings.map(({ source, paymentId }) => [source, paymentId]), [
      ['priceChange', 'payment'], ['unusualCharge', 'unusual'], ['latestPayment', 'latest'],
    ]);
    const target = { billId: value.id, accountId: checking.id, paymentId: 'payment', source: 'priceChange',
      filter: 'review', search: '', sort: 'due' };
    assert.deepEqual(openings[0], target);

    const focus = { ...target, action: { current: null }, row: { current: null } };
    const remounted = reviewer({ compact });
    const returning = { ...input, savings: { ...input.savings, subscriptionChargeFocus: focus } };
    assert.equal(remounted.render({ ...returning, complete: false }).find('Button', 'Open charge'), undefined);
    const restored = remounted.render({ ...returning, value: { ...value, possiblePriceChange: { ...value.possiblePriceChange, amountCents: 14000 } } });
    assert.equal(restored.find('SegmentedControl').value, 'review');
    assert.equal(restored.find('Pressable')['aria-expanded'], true);
    assert.equal(restored.find('Button', 'Open charge').ref, focus.action);
    assert.equal(restored.find('Button', 'Open unusually high charge').ref, undefined);
    const disclosure = {};
    restored.find('Pressable').ref(disclosure);
    assert.equal(focus.row.current, disclosure);

    const changed = remounted.render({ ...returning, value: { ...value, possiblePriceChange: { ...value.possiblePriceChange, id: 'different' } } });
    assert.equal(changed.find('Button', 'Open charge').ref, undefined);
    changed.find('Pressable').ref(disclosure);
    assert.equal(focus.row.current, disclosure);

    focus.row.current = null;
    const inaccessible = remounted.render({ ...returning, savings: { ...returning.savings, accounts: [] } });
    assert.equal(inaccessible.find('Pressable')['aria-expanded'], false);
    assert.equal(inaccessible.find('Button', 'Open charge'), undefined);
    inaccessible.find('Pressable').ref(disclosure);
    assert.equal(focus.row.current, null);
  }
});

test('subscription charge return preserves active search and sort and distinguishes shared and same-day charges', () => {
  const checking = { id: 'checking' };
  const active = bill();
  active.plan.account_id = checking.id;
  const shared = { id: 'shared', date: '2026-12-19', amountCents: 12000 };
  const activeAgenda = agenda(active, { complete: true, overlap: true, reviewed: new Set() });
  activeAgenda.rows[0].sharedPayment = shared;
  const extra = { ...active, id: 'video', name: 'Video', plan: { ...active.plan, id: 'video' } };
  activeAgenda.rows.push(...agenda(extra, { complete: true, reviewed: new Set() }).rows);
  const openings = [];
  const settings = { accounts: [checking], onOpenSubscriptionCharge: (target) => { openings.push(target); return true; } };
  const activeUi = reviewer();
  const activeInput = { savedAgenda: activeAgenda, savings: settings };
  activeUi.render(activeInput).find('SegmentedControl').onChange('active');
  activeUi.render(activeInput).find('Field', 'Search subscriptions').onChangeText('music');
  activeUi.render(activeInput).all('SegmentedControl')[1].onChange('amount');
  activeUi.render(activeInput).find('Pressable').onPress();
  activeUi.render(activeInput).find('Button', 'Open shared payment').onPress();
  assert.deepEqual(openings[0], { billId: active.id, accountId: checking.id, paymentId: shared.id, source: 'sharedPayment',
    filter: 'active', search: 'music', sort: 'amount' });
  const activeFocus = { ...openings[0], action: { current: null }, row: { current: null } };
  const activeRestored = reviewer().render({ ...activeInput, savings: { ...settings, subscriptionChargeFocus: activeFocus } });
  assert.equal(activeRestored.find('Field', 'Search subscriptions').value, 'music');
  assert.equal(activeRestored.all('SegmentedControl')[1].value, 'amount');
  assert.equal(activeRestored.find('Button', 'Open shared payment').ref, activeFocus.action);
  assert.doesNotMatch(activeRestored.text, /Video/);

  const ended = bill({ ended: true });
  ended.plan.account_id = checking.id;
  const first = { id: 'first', date: TODAY, amountCents: 1200 };
  const second = { ...first, id: 'second' };
  ended.possibleChargesAfterCancellation = { count: 2, payments: [first, second] };
  const endedInput = { value: ended, ended: true, savings: settings };
  const endedUi = reviewer();
  endedUi.render(endedInput).find('SegmentedControl').onChange('ended');
  endedUi.render(endedInput).find('Pressable').onPress();
  const actions = (view) => view.all('Button').filter(({ label }) => label.startsWith('Open $12.00 charge from'));
  actions(endedUi.render(endedInput))[1].onPress();
  assert.deepEqual(openings[1], { billId: ended.id, accountId: checking.id, paymentId: second.id, source: 'laterCharges',
    filter: 'ended', search: '', sort: 'due' });
  const endedFocus = { ...openings[1], action: { current: null }, row: { current: null } };
  const endedRestored = reviewer().render({ ...endedInput, savings: { ...settings, subscriptionChargeFocus: endedFocus } });
  assert.deepEqual(actions(endedRestored).map(({ ref }) => ref), [undefined, endedFocus.action]);
});

test('a changed schedule requires confirming the currently displayed charge and opens the exact renewal day', () => {
  const ui = reviewer();
  assert.match(ui.render().text, /\$120\.00.*Check a possible price increase.*Annual renewal ahead/);
  ui.render().find('Pressable').onPress();
  assert.match(ui.render().text, /moved from Jan 21/);
  assert.match(ui.render().text, /\$19\.99 more per charge.*3 scheduled dates.*\$59\.97 more over the next 12 months/);
  ui.render().find('Button', 'Open charge').onPress();
  ui.render().find('Button', 'Review new amount').onPress();
  assert.ok(ui.render().find('Button', 'Confirm new scheduled amount'));
  assert.deepEqual(ui.log, [['charge', 'payment']]);
  const refreshed = { value: bill({ revision: 'second', changed: 14999 }) };
  assert.equal(ui.render(refreshed).find('Button', 'Confirm new scheduled amount'), undefined);
  ui.render(refreshed).find('Button', 'Review new amount').onPress();
  ui.render(refreshed).find('Button', 'Confirm new scheduled amount').onPress();
  ui.render(refreshed).find('Button', 'View due date on calendar').onPress();
  assert.deepEqual(ui.log, [['charge', 'payment'], ['amount', 'second', 14999], ['calendar', 'annual', DUE]]);
});

test('incomplete or overlapping data withholds the total and does not offer an uncertain amount adoption', () => {
  const uncertain = reviewer();
  const partial = { complete: false };
  assert.match(uncertain.render(partial).text, /Saved subscriptions/);
  assert.doesNotMatch(uncertain.render(partial).text, /Next 12 months|\$120\.00/);
  uncertain.render(partial).find('Pressable').onPress();
  assert.equal(uncertain.render(partial).find('Button', 'Review new amount'), undefined);
  const overlap = reviewer({ initialExpanded: 'annual' });
  assert.match(overlap.render({ overlap: true }).text, /Review overlap.*Check overlapping schedules/);
  assert.ok(overlap.render({ overlap: true }).find('Button', 'Open charge'));
  assert.equal(overlap.render({ overlap: true }).find('Button', 'Review new amount'), undefined);
  assert.equal(overlap.render({ overlap: true }).find('Button', 'Keep scheduled amount'), undefined);
  assert.doesNotMatch(overlap.render({ overlap: true }).text, /more per charge/);
});

test('keeping an unchanged subscription amount removes only that charge review and can be undone', () => {
  const ui = reviewer();
  const input = { annual: false };
  ui.render(input).find('Pressable').onPress();
  ui.render(input).find('Button', 'Keep scheduled amount').onPress();
  assert.match(ui.render(input).text, /No subscriptions need review/);
  assert.match(ui.render(input).text, /\$120\.00/);
  assert.deepEqual(ui.log.map(([action]) => action), ['keep']);
  ui.render(input).find('Button', 'Restore reviewed amount changes').onPress();
  assert.match(ui.render(input).text, /Check a possible price increase/);
  assert.deepEqual(ui.log.map(([action]) => action), ['keep', 'restore']);
});

test('cancellation browsing puts the Active schedules ahead of summaries even when other charges need review', () => {
  const standard = reviewer().render();
  assert.equal(standard.find('SegmentedControl').value, 'review');
  assert.match(standard.text, /Next 12 months.*Review subscriptions.*Annual music/);
  const ui = reviewer({ entry: 'cancel' });
  const active = ui.render();
  assert.equal(active.find('SegmentedControl').value, 'active');
  assert.match(active.text, /Active subscriptions.*Open a subscription for cancellation options.*Annual music.*Next 12 months/);
  active.find('Pressable').onPress();
  const opened = ui.render();
  assert.equal(opened.find('Button', 'Cancellation options').variant, 'secondary');
  assert.match(opened.text, /Annual music.*Cancellation options.*Next scheduled payment/);
  assert.equal(opened.text.match(/Cancellation options/g)?.length, 1);
  active.find('SegmentedControl').onChange('review');
  const review = ui.render();
  assert.equal(review.find('SegmentedControl').value, 'review');
  assert.doesNotMatch(review.text, /Open a subscription for cancellation options/);
});

test('the shortcut heading targets both the empty setup and the active list and clears when removed', () => {
  for (const firstVisit of [false, true]) {
    const headingRef = { current: null };
    const ui = reviewer({ entry: 'cancel' });
    const page = ui.render({ firstVisit, savings: { headingRef, savingsFocused: true, savingsReady: true } });
    const title = page.find('Text');
    assert.equal(title.accessibilityRole, 'header');
    assert.equal(title.tabIndex, -1);
    assert.equal(title.children, firstVisit ? 'No subscriptions tracked' : 'Active subscriptions');
    const heading = {};
    title.ref(heading);
    assert.equal(headingRef.current, heading);
    title.ref(null);
    assert.equal(headingRef.current, null);
  }
});

test('the subscription list shortcut starts with saved schedules and keeps cancellation guidance contextual', () => {
  for (const [options, label, filter] of [
    [{}, 'Active subscriptions', 'active'],
    [{ ended: true, value: bill({ ended: true }) }, 'Ended subscriptions', 'ended'],
    [{ firstVisit: true }, 'No subscriptions tracked', undefined],
  ]) {
    const headingRef = { current: null };
    const ui = reviewer({ entry: 'subscriptions' });
    const page = ui.render({ ...options, savings: { headingRef, savingsReady: true, savingsFocused: true } });
    const title = page.find('Text');
    assert.equal(title.children, label);
    assert.equal(title.accessibilityRole, 'header');
    assert.equal(title['aria-level'], 2);
    assert.equal(title.tabIndex, -1);
    assert.equal(page.find('SegmentedControl')?.value, filter);
    title.ref('heading');
    assert.equal(headingRef.current, 'heading');
    assert.doesNotMatch(page.text, /Open a subscription for cancellation options/);
  }
});

test('the cancellation entry shows the empty state before estimated payments', () => {
  const estimate = { id: 'source', name: 'Gym', nextDate: '2026-12-20' };
  const estimates = { bills: [estimate], actions: {}, onTrackSubscription() {}, onCancelEstimate() {} };
  const cancellation = reviewer({ entry: 'cancel' });
  const empty = cancellation.render({ firstVisit: true, savings: { savingsFocused: true, savingsReady: true, estimates } });
  assert.match(empty.text, /No subscriptions tracked.*Manage existing bills.*1 repeating payment/);
  assert.match(empty.text, /Open a repeating payment below to review cancellation steps/);
  assert.doesNotMatch(empty.text, /Open a subscription for cancellation options/);
  assert.equal(empty.find('Pressable').accessibilityLabel, 'Review 1 repeating payment. 1 renewal has no confirmed payment.');
  assert.deepEqual(empty.find('BillScheduleRows').bills, [estimate]);
  assert.equal(empty.find('BillScheduleRows').today, TODAY);
  assert.equal(empty.find('BillScheduleRows').onCancelEstimate, estimates.onCancelEstimate);
  const ended = cancellation.render({ ended: true, value: bill({ ended: true }) });
  assert.match(ended.text, /No active subscriptions.*Next 12 months/);
  assert.equal(ended.find('SegmentedControl').value, 'active');
  const ending = cancellation.render({ value: bill({ ended: true }) });
  assert.doesNotMatch(ending.text, /Open a subscription for cancellation options/);
});

test('an ended subscription shows dated charge evidence and requires confirmation before clearing the record', () => {
  const ui = reviewer({ initialExpanded: 'annual' });
  const input = { value: { ...bill({ ended: true }),
    possibleChargesAfterCancellation: { payments: [
      { id: 'later-payment', amountCents: 13999, date: TODAY },
      { id: 'earlier-payment', amountCents: 12999, date: '2026-11-21' },
    ], count: 2 } }, ended: true };
  assert.equal(ui.render(input).find('SegmentedControl').value, 'ended');
  assert.equal(ui.render(input).find('Button', 'View due date on calendar'), undefined);
  assert.match(ui.render(input).text, /Possible charges after cancellation.*\$139\.99 charge from December 21, 2026.*\$129\.99 charge from November 21, 2026.*Checking/);
  assert.doesNotMatch(ui.render({ ...input, complete: false }).text, /Open \$139/);
  ui.render(input).find('Button', 'Review recorded cancellation').onPress();
  ui.render(input).find('Button', 'Open $139.99 charge from December 21, 2026').onPress();
  ui.render(input).find('Button', 'Open $129.99 charge from November 21, 2026').onPress();
  ui.render(input).find('Button', 'Clear cancellation record').onPress();
  const reviewed = [['review cancellation', 'annual', 'first'], ['charge', 'later-payment'], ['charge', 'earlier-payment']];
  assert.deepEqual(ui.log, reviewed);
  assert.match(ui.render(input).text, /resume projecting charges/);
  const refreshed = { ...input, value: { ...input.value, plan: { ...input.value.plan, updated_at: 'changed' } } };
  assert.equal(ui.render(refreshed).find('Button', 'Confirm clear record'), undefined);
  ui.render(refreshed).find('Button', 'Clear cancellation record').onPress();
  ui.render(refreshed).find('Button', 'Confirm clear record').onPress();
  assert.deepEqual(ui.log, [...reviewed, ['clear', 'annual']]);
});

test('same-date and same-amount post-cancellation charges can each be opened', () => {
  const ui = reviewer({ initialExpanded: 'annual' });
  const value = { ...bill({ ended: true }), possibleChargesAfterCancellation: { count: 2, payments: [
    { id: 'first', amountCents: 1500, date: TODAY }, { id: 'second', amountCents: 1500, date: TODAY },
  ] } };
  const page = ui.render({ value, ended: true });
  assert.match(page.text, /Possible charges after cancellation/);
  for (const position of [1, 2]) {
    page.find('Button', `Open $15.00 charge from December 21, 2026 (${position} of 2)`).onPress();
  }
  assert.deepEqual(ui.log, [['charge', 'first'], ['charge', 'second']]);
});

test('an unusually high charge links to the posting without offering to adopt it', () => {
  const ui = reviewer({ initialExpanded: 'annual' });
  const value = { ...bill(), possiblePriceChange: undefined, possibleUnusualCharge: {
    id: 'unusual', amountCents: 25000, date: TODAY, scheduledAmountCents: 12000,
  } };
  const savedAgenda = subscriptionReviewAgenda([value], [], TODAY, true);
  const page = ui.render({ savedAgenda });
  assert.match(page.text, /Unusually high charge.*\$250\.00.*scheduled amount is \$120\.00/);
  assert.equal(page.find('Button', 'Review new amount'), undefined);
  assert.equal(page.find('Button', 'Confirm new scheduled amount'), undefined);
  page.find('Button', 'Open unusually high charge').onPress();
  assert.deepEqual(ui.log, [['charge', 'unusual']]);
  const partial = subscriptionReviewAgenda([value], [], TODAY, false);
  assert.doesNotMatch(ui.render({ savedAgenda: partial, complete: false }).text, /unusually high charge/i);
});

test('completing the session review uses the original renewal identity and never writes a charge', () => {
  const ui = reviewer();
  ui.render().find('Pressable').onPress();
  ui.render().find('Button', 'Review complete for this session').onPress();
  assert.deepEqual(ui.log, [['annual', 'annual', '2027-01-21']]);
  assert.equal(ui.render().find('Button', 'Review complete for this session'), undefined);
});

test('the private comparison opens only with eligible subscriptions and withholds the model during refresh', () => {
  const savings = { savingsScope: { userId: 'reader', householdId: 'home' }, savingsReady: true, savingsFocused: true };
  const ui = reviewer();
  assert.equal(ui.render({ savings, complete: false }).find('Button', 'Compare potential savings'), undefined);
  assert.equal(ui.render({ savings, overlap: true }).find('Button', 'Compare potential savings'), undefined);
  ui.render({ savings }).find('Button', 'Compare potential savings').onPress();
  const compare = ui.render({ savings }).find('SubscriptionSavingsDialog');
  assert.equal(compare.ready, true);
  assert.equal(compare.options[0].cents, 12000n);
  const refreshing = ui.render({ savings: { ...savings, savingsReady: false }, complete: false }).find('SubscriptionSavingsDialog');
  assert.equal(refreshing.ready, false);
  assert.deepEqual(refreshing.options, []);
  compare.close();
  assert.equal(ui.render({ savings }).find('SubscriptionSavingsDialog'), undefined);
  assert.deepEqual(ui.log, []);
});

test('possible duplicates display posted evidence and open the chosen schedule only within the verified scope', () => {
  const ui = reviewer();
  const checking = { ...bill(), name: 'Stream Plus', accountId: 'bank' };
  const card = { ...checking, id: 'monthly', cadence: 'monthly', accountName: 'Card', accountId: 'credit' };
  const duplicates = [{ key: 'one', name: 'Stream Plus', currency: 'USD', schedules: [
    { bill: checking, latest: { amountCents: 12000, date: '2026-11-05' } },
    { bill: card, latest: { amountCents: 1100, date: '2026-12-09' } },
  ] }];
  const savings = { savingsScope: { userId: 'reader', householdId: 'home' }, savingsReady: true, savingsFocused: true,
    accounts: [{ id: 'credit', mask: '1234' }] };
  const input = { value: checking, extra: [card], duplicates, savings };
  const page = ui.render(input);
  assert.equal(page.find('SegmentedControl').options[0].label, 'Review · 2', 'a renewal with two subscriptions still counts two schedules');
  assert.match(page.text, /Possible duplicate subscriptions.*Stream Plus · USD.*Last paid \$120\.00 on November 5, 2026.*Card · ••1234 · Monthly.*Last paid \$11\.00 on December 9, 2026/);
  page.find('Pressable', 'Review Stream Plus on Card ending in 1234, Monthly, last paid $11.00 on December 9, 2026').onPress();
  let opened = ui.render(input);
  assert.equal(opened.find('SegmentedControl').value, 'active');
  assert.match(opened.text, /Monthly · Card.*Next scheduled payment/);
  assert.deepEqual(ui.focusRequests, ['schedule:monthly']);
  assert.deepEqual(ui.log, []);
  opened.find('Field', 'Search subscriptions').onChangeText('something else');
  ui.render(input).find('SegmentedControl').onChange('review');
  const withSearch = ui.render(input);
  assert.equal(withSearch.find('Field', 'Search subscriptions'), undefined);
  withSearch.find('Pressable', 'Review Stream Plus on Card ending in 1234, Monthly, last paid $11.00 on December 9, 2026').onPress();
  opened = ui.render(input);
  assert.equal(opened.find('Field', 'Search subscriptions').value, '');
  assert.match(opened.text, /Monthly · Card.*Next scheduled payment/);
  assert.deepEqual(ui.focusRequests, ['schedule:monthly', 'schedule:monthly']);
  opened.find('SegmentedControl').onChange('review');
  for (const refresh of [{ complete: false }, { savings: { ...savings, savingsReady: false } },
    { savings: { ...savings, savingsFocused: false } },
    { savings: { ...savings, savingsScope: { userId: 'someone-else', householdId: 'home' } } }]) {
    assert.doesNotMatch(ui.render({ ...input, ...refresh }).text, /Possible duplicate subscriptions/);
  }
});

test('dismissed duplicates keep their scheduled charges and refresh when a payment or plan changes', () => {
  const ui = reviewer();
  const first = { ...bill({ changed: 12000 }), name: 'Music', accountId: 'bank' };
  const second = { ...first, id: 'two', accountName: 'Card', accountId: 'card' };
  const schedules = [first, second].map((bill, index) => ({ bill,
    latest: { id: 'payment-' + index, amountCents: 12000, date: '2026-11-05' } }));
  const duplicates = [{ key: 'music', name: 'Music', currency: 'USD', schedules }];
  const savings = { savingsScope: { userId: 'reader', householdId: 'home' }, savingsReady: true, savingsFocused: true };
  const input = { value: first, extra: [second], annual: false, duplicates, savings };
  const firstView = ui.render(input);
  assert.equal(firstView.find('SegmentedControl').value, 'review');
  assert.equal(firstView.find('SegmentedControl').options[0].label, 'Review · 2');
  assert.doesNotMatch(firstView.text, /No subscriptions need review/);
  firstView.find('Button', 'Dismiss for this session').onPress();
  const kept = ui.render(input);
  assert.doesNotMatch(kept.text, /Possible duplicate subscriptions/);
  assert.equal(kept.find('SegmentedControl').options[0].label, 'Review · 0');
  assert.match(kept.text, /All charges still count/);
  assert.deepEqual(ui.focusRequests, ['restore-duplicates']);
  assert.doesNotMatch(ui.render({ ...input, complete: false }).text, /Restore duplicate checks/);
  assert.doesNotMatch(ui.render({ ...input, savings: { ...savings, savingsReady: false } }).text, /Restore duplicate checks/);
  for (const patch of [{ latest: { ...schedules[1].latest, id: 'new-payment' } },
    { bill: { ...second, plan: { ...second.plan, updated_at: 'other' } } }]) {
    const changed = [{ ...duplicates[0], schedules: [schedules[0], { ...schedules[1], ...patch }] }];
    const next = ui.render({ ...input, duplicates: changed });
    assert.match(next.text, /Possible duplicate subscriptions/);
    assert.doesNotMatch(next.text, /Restore duplicate checks/);
  }
  kept.find('Button', 'Restore duplicate checks').onPress();
  assert.match(ui.render(input).text, /Possible duplicate subscriptions/);
  assert.deepEqual(ui.focusRequests, ['restore-duplicates', 'heading']);
  assert.deepEqual(ui.log, []);
});
