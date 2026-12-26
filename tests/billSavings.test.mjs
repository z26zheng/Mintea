import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { buildRecurringWorkspace } from '../packages/core/src/domain/recurring.ts';

const library = new URL('../packages/core/src/domain/billSavings.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === library && specifier.startsWith('.') ? specifier + '.ts' : specifier, context);
} });
const { billIntroductionEnd, billOfferPriceTarget, canCompareBill, compareBillCosts, isRecentBillComparisonCharge,
  MAX_BILL_SAVINGS_CENTS, trackedBillComparisonDates } = await import(library);
hooks.deregister();

function costs(overrides = {}) {
  return compareBillCosts({
    start: '2027-01-31', current: { cents: 2_000, cadence: 'monthly' },
    offer: { cents: 1_500, cadence: 'monthly' }, feeCents: 0, ...overrides,
  });
}

test('the first year includes introductory and regular charges plus the fee, measured in exact cents', () => {
  const result = costs({
    offer: { cents: 2_501, cadence: 'monthly' },
    introduction: { cents: 999, months: 3 },
    feeCents: 500,
  });
  assert.deepEqual(result, {
    start: '2027-01-31', end: '2028-01-30',
    currentCents: 24_000, currentCharges: 12,
    transitionCharges: 0, transitionCents: 0,
    offerCents: 26_006, introductoryCharges: 3, regularCharges: 9, introductionEnd: '2027-04-30',
    savingsCents: -2_006, breakEven: { kind: 'outside-window' },
  });
});

test('break-even includes the fee paid with the first invoice and the precise month-end catch-up date', () => {
  const result = costs({
    current: { cents: 8_000, cadence: 'monthly' }, offer: { cents: 6_000, cadence: 'monthly' }, feeCents: 7_000,
  });
  assert.equal(result.currentCents, 96_000);
  assert.equal(result.offerCents, 79_000);
  assert.deepEqual(result.breakEven, { kind: 'reached', date: '2027-04-30' });
});

test('an earlier offer does not invent a charge for the current plan', () => {
  const result = costs({
    start: '2027-01-01', current: { cents: 6_000, cadence: 'monthly', firstChargeOn: '2027-01-15' },
    offer: { cents: 6_000, cadence: 'monthly', firstChargeOn: '2027-01-01' },
  });
  assert.equal(result.end, '2027-12-31');
  assert.equal(result.currentCents, 72_000);
  assert.equal(result.offerCents, 72_000);
  assert.equal(result.transitionCharges, 0);
  assert.equal(result.savingsCents, 0);
  assert.deepEqual(result.breakEven, { kind: 'reached', date: '2027-12-15' });
});

test('a delayed offer uses confirmed transition charges for both the comparison and the target', () => {
  const terms = {
    start: '2027-01-01', current: { cents: 10_000, cadence: 'monthly' },
    offer: { cents: 10_000, cadence: 'monthly', firstChargeOn: '2027-07-01' }, feeCents: 0,
  };
  assert.equal(compareBillCosts(terms), null);
  assert.equal(billOfferPriceTarget(terms), null);
  const kept = { ...terms, transition: 'kept' };
  const keptCosts = compareBillCosts(kept);
  assert.equal(keptCosts.transitionCharges, 6);
  assert.equal(keptCosts.transitionCents, 60_000);
  assert.equal(keptCosts.offerCents, 120_000);
  assert.equal(keptCosts.savingsCents, 0);
  assert.deepEqual(keptCosts.breakEven, { kind: 'never-behind' });
  const keptTarget = billOfferPriceTarget(kept);
  assert.equal(keptTarget.fixedCosts, 60_000);
  assert.equal(keptTarget.maximumCents, 10_000);

  const waived = { ...terms, transition: 'waived' };
  const waivedCosts = compareBillCosts(waived);
  assert.equal(waivedCosts.transitionCharges, 0);
  assert.equal(waivedCosts.offerCents, 60_000);
  assert.equal(waivedCosts.savingsCents, 60_000);
  assert.equal(billOfferPriceTarget(waived).maximumCents, 20_000);

  const overlap = { ...kept, feeCents: 10_000 };
  assert.equal(compareBillCosts(overlap).savingsCents, -10_000);
  assert.equal(billOfferPriceTarget(overlap).maximumCents, 8_333);
  assert.equal(billOfferPriceTarget(overlap).matchesExactly, false);
});

test('the first offer charge anchors both the fee and the promotional cutoff', () => {
  const terms = {
    start: '2027-01-01', current: { cents: 10_000, cadence: 'monthly' },
    offer: { cents: 6_075, cadence: 'monthly', firstChargeOn: '2027-03-15' },
    feeCents: 32_000, introduction: { cents: 0, months: 1 }, transition: 'kept',
  };
  const result = costs(terms);
  assert.equal(result.currentCents, 120_000);
  assert.equal(result.offerCents, 116_675);
  assert.equal(result.transitionCharges, 3);
  assert.equal(result.introductionEnd, '2027-04-15');
  assert.equal(result.introductoryCharges, 1);
  assert.equal(result.regularCharges, 9);
  assert.deepEqual(result.breakEven, { kind: 'reached', date: '2027-12-01' });
  assert.equal(billOfferPriceTarget(terms).maximumCents, 6_444);
});

test('a clipped first charge keeps the current plan’s saved month-end timing in the comparison', () => {
  const result = compareBillCosts({
    start: '2027-02-28', current: { cents: 1000, cadence: 'monthly', monthAnchorDay: 31 },
    offer: { cents: 900, cadence: 'monthly' }, feeCents: 100,
  });
  assert.equal(result.currentCharges, 12);
  assert.deepEqual(result.breakEven, { kind: 'reached', date: '2027-11-30' });
});

const settled = { posted: new Set(), uncertain: new Set() };
const mark = (nominal_date, moved_date, status = 'expected') => ({ nominal_date, moved_date, status });

test('a moved charge keeps both that charge and the next nominal charge in the current year', () => {
  const plan = { id: 'fixture-bill', name: 'Test bill', state: 'tracked', classification: 'subscription', currency: 'USD',
    amount_cents: 10_000, account_id: null, source_payment_id: null, evidence_ids: [],
    cadence: 'monthly', anchor_date: '2027-01-31', month_anchor_day: null };
  const start = '2027-04-03';
  const overrides = [{ ...mark('2027-03-31', start), bill_id: plan.id, ignored_payment_ids: [] }];
  const { tracked: [bill], events } = buildRecurringWorkspace({
    today: '2027-03-15', plans: [plan], overrides, detected: [], accounts: [], ledger: [],
  });
  assert.equal(bill.nextTrackedDue, start);
  assert.equal(events.some(({ date }) => date === '2028-03-31'), false);
  const currentDates = trackedBillComparisonDates(plan, overrides, settled, start, bill.nextTrackedDue);
  assert.deepEqual(currentDates, [
    '2027-04-03', '2027-04-30', '2027-05-31', '2027-06-30', '2027-07-31', '2027-08-31', '2027-09-30',
    '2027-10-31', '2027-11-30', '2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31',
  ]);
  const terms = {
    start, current: { cents: 10_000, cadence: 'monthly' }, currentDates, offer: { cadence: 'monthly' }, feeCents: 0,
  };
  assert.equal(compareBillCosts({ ...terms, offer: { ...terms.offer, cents: 10_500 } }).savingsCents, 4_000);
  assert.equal(billOfferPriceTarget(terms).maximumCents, 10_833);
});

test('a legacy month-end schedule returns to its anchor after a clipped first date', () => {
  const plan = { cadence: 'monthly', anchor_date: '2027-01-31', month_anchor_day: null };
  const start = '2027-02-28';
  const dates = trackedBillComparisonDates(plan, [], settled, start, start);
  assert.equal(dates.length, 12);
  assert.deepEqual(dates.slice(0, 3), [start, '2027-03-31', '2027-04-30']);
});

test('a weekly comparison preserves later moves and removes skipped, paid and matched dates', () => {
  const plan = { cadence: 'weekly', anchor_date: '2027-04-02', month_anchor_day: null };
  const start = '2027-04-05';
  const marks = [
    mark('2027-04-02', start),
    mark('2027-04-16', null, 'skipped'),
    mark('2027-04-23', null, 'paid'),
    mark('2027-05-07', '2027-05-08'),
  ];
  const paymentDates = { ...settled, posted: new Set(['2027-04-30']) };
  const dates = trackedBillComparisonDates(plan, marks, paymentDates, start, start);
  assert.deepEqual(dates.slice(0, 4), [start, '2027-04-09', '2027-05-08', '2027-05-14']);
  assert.equal(trackedBillComparisonDates(plan, marks, paymentDates, start, '2027-04-06'), null);
  assert.equal(trackedBillComparisonDates(plan, marks, { ...paymentDates, uncertain: new Set(['2027-04-09']) }, start, start), null);

  const terms = { start, current: { cents: 1_001, cadence: 'weekly' }, currentDates: dates,
    offer: { cents: 1_500, cadence: 'biweekly', firstChargeOn: '2027-05-08' }, feeCents: 401, transition: 'kept' };
  const comparison = compareBillCosts(terms);
  assert.equal(comparison.transitionCharges, 2);
  assert.equal(comparison.transitionCents, 2_002);
  const target = billOfferPriceTarget(terms);
  assert.equal(target.fixedCosts, 2_403);
  assert.equal(target.maximumCents, 1_985);
  assert.equal(target.matchesExactly, false);
});

test('an annual charge moved past a clipped February date preserves the next leap-day renewal', () => {
  const start = '2027-03-05';
  const plan = { cadence: 'annual', anchor_date: '2024-02-29', month_anchor_day: null };
  assert.deepEqual(trackedBillComparisonDates(plan, [mark('2027-02-28', start)], settled, start, start),
    [start, '2028-02-29']);
});

test('break-even reflects the first lasting catch-up across mixed cadences', () => {
  const result = costs({
    start: '2027-01-01', current: { cents: 10_000, cadence: 'monthly' }, offer: { cents: 25_000, cadence: 'quarterly' },
  });
  assert.equal(result.savingsCents, 20_000);
  assert.deepEqual(result.breakEven, { kind: 'reached', date: '2027-08-01' });
  assert.equal(result.regularCharges, 4);
});

test('an explicit cutoff is exclusive and free introductory charges are supported', () => {
  const result = costs({ introduction: { cents: 0, endsBefore: '2027-02-28' } });
  assert.equal(result.introductoryCharges, 1);
  assert.equal(result.regularCharges, 11);
  assert.equal(result.offerCents, 16_500);
  assert.deepEqual(result.breakEven, { kind: 'never-behind' });
  assert.equal(billIntroductionEnd('2028-01-31', { cents: 0, months: 1 }), '2028-02-29');
  assert.equal(billIntroductionEnd('2028-02-29', { cents: 0, months: 1 }), '2028-03-29');
});

test('weekly, biweekly and annual prices use actual charge counts in the shared date window', () => {
  const weekly = costs({ start: '2027-01-01', current: { cents: 399, cadence: 'weekly' }, offer: { cents: 500, cadence: 'biweekly' } });
  assert.equal(weekly.currentCharges, 53);
  assert.equal(weekly.regularCharges, 27);
  assert.equal(weekly.savingsCents, 53 * 399 - 27 * 500);
  const annual = costs({
    start: '2028-02-29', offer: { cents: 30_000, cadence: 'annual' }, introduction: { cents: 20_000, months: 18 },
  });
  assert.equal(annual.end, '2029-02-27');
  assert.equal(annual.introductoryCharges, 1);
  assert.equal(annual.regularCharges, 0);
  assert.equal(annual.savingsCents, 4_000);
});

test('comparison rejects unsupported dates, amounts, frequencies and promotions', () => {
  for (const overrides of [
    { start: '2027-02-29' }, { start: '9999-01-01' }, { start: '1899-12-31' },
    { feeCents: -1 }, { feeCents: 1.5 }, { feeCents: Infinity }, { feeCents: MAX_BILL_SAVINGS_CENTS + 1 },
    { current: { cents: -1, cadence: 'monthly' } }, { offer: { cents: 25, cadence: 'once' } },
    { current: { cents: 100, cadence: 'monthly', firstChargeOn: '2027-02-29' } },
    { current: { cents: 100, cadence: 'monthly', firstChargeOn: '2027-01-30' } },
    { offer: { cents: 100, cadence: 'monthly', firstChargeOn: '2028-01-31' } },
    { introduction: { cents: 0, months: 0 } }, { introduction: { cents: 0, months: 1.5 } },
    { introduction: { cents: 0, months: Number.MAX_SAFE_INTEGER } },
    { introduction: { cents: 0, endsBefore: '2027-01-31' } }, { introduction: { cents: 0, endsBefore: '2027-04-31' } },
  ]) {
    assert.equal(costs(overrides), null);
  }
  const large = costs({
    current: { cents: MAX_BILL_SAVINGS_CENTS, cadence: 'weekly' },
    offer: { cents: MAX_BILL_SAVINGS_CENTS, cadence: 'weekly' }, feeCents: MAX_BILL_SAVINGS_CENTS,
  });
  assert.equal(large.savingsCents, -MAX_BILL_SAVINGS_CENTS);
  assert.ok(Number.isSafeInteger(large.offerCents));
  const endOfCalendar = costs({ start: '9998-12-31', offer: { cents: 399, cadence: 'weekly' } });
  assert.equal(endOfCalendar.end, '9999-12-30');
  assert.equal(endOfCalendar.regularCharges, 53);
});

test('only active charged recurring schedules can open a comparison', () => {
  const tracked = { state: 'tracked', card_account_id: null, cancellation_effective_date: null, amount_cents: 1_221,
    cadence: 'monthly', currency: 'USD' };
  assert.equal(canCompareBill(tracked), true);
  assert.equal(canCompareBill({ ...tracked, currency: 'CAD' }), true);
  for (const overrides of [
    { state: 'hidden' }, { state: 'dismissed' }, { cancellation_effective_date: '2028-01-01' },
    { card_account_id: 'card' }, { cadence: 'once' }, { currency: 'invalid' }, { amount_cents: -1 },
  ]) {
    assert.equal(canCompareBill({ ...tracked, ...overrides }), false);
  }
  assert.equal(canCompareBill(null), false);
});

test('the first-year maximum uses offer cadence, introductory charges and fees, rounded down to a cent', () => {
  const terms = {
    start: '2027-01-31', current: { cents: 3_001, cadence: 'monthly' },
    offer: { cadence: 'quarterly' }, introduction: { cents: 1_000, endsBefore: '2027-07-30' }, feeCents: 1_001,
  };
  const target = billOfferPriceTarget(terms);
  assert.deepEqual(target, {
    kind: 'price', currentCents: 36_012, fixedCosts: 3_001, transitionCents: 0, regularCharges: 2,
    start: '2027-01-31', end: '2028-01-30', maximumCents: 16_505, matchesExactly: false,
  });
  assert.equal(compareBillCosts({ ...terms, offer: { ...terms.offer, cents: target.maximumCents } }).savingsCents, 1);
  assert.equal(compareBillCosts({ ...terms, offer: { ...terms.offer, cents: target.maximumCents + 1 } }).savingsCents, -1);
  const exact = billOfferPriceTarget({ ...terms, feeCents: 1_002 });
  assert.equal(exact.maximumCents, 16_505);
  assert.equal(exact.matchesExactly, true);
});

test('the first-year target handles promotions covering all charges and costs exceeding the current plan', () => {
  const annual = { start: '2027-01-01', current: { cents: 2_500, cadence: 'annual' }, offer: { cadence: 'annual' },
    introduction: { cents: 2_000, endsBefore: '2027-01-02' }, feeCents: 100 };
  assert.equal(billOfferPriceTarget(annual).kind, 'no-regular-charges');
  const expensive = billOfferPriceTarget({ ...annual, feeCents: 501 });
  assert.equal(expensive.kind, 'fixed-costs-too-high');
  assert.equal(expensive.excessCents, 1);
  const zero = billOfferPriceTarget({ ...annual, introduction: undefined, feeCents: 2_500 });
  assert.equal(zero.maximumCents, 0);
  assert.equal(zero.matchesExactly, true);
  assert.equal(billOfferPriceTarget({ ...annual, offer: { cadence: 'once' } }), null);
  assert.equal(billOfferPriceTarget({ ...annual, introduction: { cents: 1, endsBefore: annual.start } }), null);
});

test('only recent settled dates within the tracked cadence can seed the current price', () => {
  const recent = (date, cadence, amountCents = 600) => isRecentBillComparisonCharge({ date, amountCents }, cadence, '2028-03-31');
  assert.equal(recent('2028-02-29', 'monthly'), true);
  assert.equal(recent('2028-02-28', 'monthly'), false);
  assert.equal(recent('2028-03-17', 'biweekly'), true);
  assert.equal(recent('2028-03-17', 'weekly'), false);
  assert.equal(recent('2027-03-31', 'annual'), true);
  assert.equal(recent('2028-04-01', 'annual'), false);
  assert.equal(recent('2028-02-30', 'annual'), false);
  assert.equal(recent('2028-03-31', 'monthly', 2.5), false);
});
