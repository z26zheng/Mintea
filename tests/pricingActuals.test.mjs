import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkPricingRollout, evaluatePricingActuals } from '../scripts/pricing-actuals.mjs';
import { reconcilePaidTerms } from '../scripts/pricing/actuals-terms.mjs';
import { checkEconomics, reviewExample, scenarioId } from '../scripts/pricing/decision.mjs';
import { connectOffers, connectPilot, connectPilotCode, example } from '../scripts/pricing/households.mjs';

const day = new Date('2027-01-07T01:00:00Z');
const twoLoginPlan = 'connect-us-499-4999-2-logins-2-calls';
const pilotPlan = 'connect-us-499-4999-2-logins-1-call';
const plan = 'connect-us-499-4999-3-logins-2-calls';
const comparisonPlan = 'connect-us-449-4999-2-logins-1-call-comparison-v1';
const secondsPerDay = 86400;
const noService = Object.freeze({ households: 0, grossCents: 0, terms: [] });

function daysInMonth(period) {
  const [year, month] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function term(days, serviceSeconds) {
  return { termSeconds: days * secondsPerDay, serviceSeconds };
}

function paidTerm(cadence, startsAt, endsAt, source = 'stripe') {
  return { source, cadence, chargeCents: cadence === 'monthly' ? 499 : 4999, startsAt, endsAt };
}

function withCadence(month, name = 'monthly', terms) {
  const days = daysInMonth(month.period);
  const serviceSeconds = month.payingHouseholds * days * secondsPerDay;
  return {
    ...month,
    revenueByCadence: {
      monthly: noService,
      annual: noService,
      [name]: { households: month.payingHouseholds, grossCents: month.grossCents,
        terms: terms ?? (serviceSeconds ? [term(name === 'annual' ? 365 : days, serviceSeconds)] : []) },
    },
  };
}

const november = withCadence({
  period: '2026-11', plan, reconciledOn: '2026-12-06', households: 10000, payingHouseholds: 1000,
  grossCents: 499000, storeFeesCents: 125000, lossesCents: 7500, providerCents: 100000,
  acquisitionCents: 12500, serviceCents: 25000, overheadCents: 99260,
});
const december = withCadence({ ...november, period: '2026-12', reconciledOn: '2027-01-07', payingHouseholds: 1100 });
const score = (...months) => evaluatePricingActuals({ source: 'reconciled', plan, months }, day);

test('orders the two latest UTC months and keeps recognized profit separate from cash', () => {
  const cash = { receivedCents: 800000, paidCents: 920000 };
  const result = score({ ...december, cash }, november);
  assert.equal(result.actualsPass, true);
  assert.deepEqual(result.expectedPeriods, ['2026-11', '2026-12']);
  assert.deepEqual(result.months.map(month => month.period), result.expectedPeriods);
  assert.equal(result.months[0].adoptionPct, '10.00');
  assert.equal(result.months[0].paidServicePct, '10.00');
  assert.equal(result.months[0].totalCostCents, 369260);
  assert.equal(result.months[0].operatingResultCents, 129740);
  assert.equal(result.months[0].operatingMarginPct, '26.00');
  assert.equal(result.months[0].netCashMovementCents, null);
  assert.equal(result.months[1].adoptionPct, '11.00');
  assert.equal(result.months[1].netCashMovementCents, -120000);
  assert.equal(result.months[1].operatingResultCents, 129740);
});

test('each month must reach the exact margin independently', () => {
  const edge = { ...november, overheadCents: 129200 };
  const exact = score(edge, december);
  assert.equal(exact.actualsPass, true);
  assert.equal(exact.months[0].operatingMarginPct, '20.00');
  const short = score({ ...edge, overheadCents: edge.overheadCents + 1 }, december);
  assert.equal(short.actualsPass, false);
  assert.deepEqual(short.blockers, ['month_1_below_margin']);
  assert.equal(short.months[0].operatingMarginPct, '19.99');
  assert.deepEqual(score(november, { ...december, overheadCents: 500000 }).blockers, ['month_2_below_margin']);
});

test('zero gross cannot pass, including with positive cash receipts', () => {
  const noSales = score(withCadence({
    ...november, grossCents: 0, payingHouseholds: 0,
    cash: { receivedCents: 123456, paidCents: 0 },
  }), december);
  assert.equal(noSales.actualsPass, false);
  assert.deepEqual(noSales.blockers, ['month_1_zero_paying_households', 'month_1_zero_gross']);
  assert.equal(noSales.months[0].operatingMarginPct, null);
});

test('requires both latest closed months and a reconciliation after each closed', () => {
  const october = withCadence({ ...november, period: '2026-10' });
  const january = { ...december, period: '2027-01' };
  assert.deepEqual(score(november).blockers, ['two_months_required']);
  assert.deepEqual(score(november, november).blockers, ['duplicate_periods']);
  assert.deepEqual(score(october, november).blockers, ['latest_closed_periods_required']);
  assert.deepEqual(score(october, december).blockers, ['latest_closed_periods_required']);
  assert.deepEqual(score(december, january).blockers, ['latest_closed_periods_required', 'month_2_unreconciled']);
  for (const reconciledOn of [null, '2026-11-30', '2027-01-08']) {
    assert.deepEqual(score({ ...november, reconciledOn }, december).blockers, ['month_1_unreconciled']);
  }
  const boundary = evaluatePricingActuals({ source: 'reconciled', plan, months: [] }, new Date('2027-01-01T00:00:00Z'));
  assert.deepEqual(boundary.expectedPeriods, ['2026-11', '2026-12']);
});

test('each closed month must attest to the selected rollout offer', () => {
  const twoLoginMonths = [november, december].map(month => ({ ...month, plan: twoLoginPlan }));
  const scoreTwoLogins = (...months) => evaluatePricingActuals({
    source: 'reconciled', plan: twoLoginPlan, months,
  }, day);
  assert.equal(score(november, december).actualsPass, true);
  const twoLoginReport = scoreTwoLogins(...twoLoginMonths);
  assert.equal(twoLoginReport.actualsPass, true);
  assert.equal(twoLoginReport.plan, twoLoginPlan);
  assert.deepEqual(twoLoginReport.months.map(month => month.plan), [twoLoginPlan, twoLoginPlan]);
  assert.deepEqual(score(twoLoginMonths[0], december).blockers, ['month_1_plan_mismatch']);
  assert.deepEqual(scoreTwoLogins(twoLoginMonths[0], december).blockers, ['month_2_plan_mismatch']);
  assert.deepEqual(score(...twoLoginMonths).blockers, ['month_1_plan_mismatch', 'month_2_plan_mismatch']);
  assert.deepEqual(score({ ...november, plan: null }, december).blockers, ['month_1_plan_unconfirmed']);
  for (const unsupported of ['connect-us-499-4999', 'connect-us-499-4999-3-logins-3-calls', 'connect-us-599-5999-3-logins-2-calls']) {
    assert.throws(() => score({ ...november, plan: unsupported }, december), /supported US Connect plan/);
    assert.throws(() => evaluatePricingActuals({ source: 'reconciled', plan: unsupported, months: [november, december] }, day),
      /supported US Connect plan/);
  }
});

test('requires all cost totals and rejects malformed numbers or dates', () => {
  const { providerCents, ...noProviderTotal } = november;
  const { revenueByCadence, ...oldMonth } = november;
  for (const invalid of [
    noProviderTotal, oldMonth, { ...november, period: '2026-00' }, { ...november, reconciledOn: '2026-11-31' },
    { ...november, grossCents: -1 }, { ...november, grossCents: '500000' },
    { ...november, lossesCents: 1.1 }, { ...november, providerCents: Number.MAX_SAFE_INTEGER },
    { ...november, households: 0 }, { ...november, payingHouseholds: 10001 },
    { ...november, cash: { receivedCents: 1 } }, { ...november, cash: null },
    { ...november, providerCents: -100 }, { ...november, creditsCents: -100 },
    { ...november, creditsCents: null }, { ...november, creditsCents: 100.5 },
    { ...november, revenueByCadence: null }, { ...november, revenueByCadence: [revenueByCadence.monthly] },
    ...[{ terms: {} }, { terms: [term(30, -1)] }, { terms: [term(30, 0)] },
      { terms: [term(30, 1.5)] }, { terms: [term(30, Number.MAX_SAFE_INTEGER + 1)] },
      { terms: [term(30, 1), term(30, 2)] }, { terms: [term(0, 1)] },
      { terms: [{ ...term(30, 1), PRIVATE: true }] }, { terms: [null] },
      { households: '1000' }, { grossCents: 1_000_000_000_001 }, { expectedAnnual: 100 }].map(change => ({
      ...november, revenueByCadence: { ...revenueByCadence, monthly: { ...revenueByCadence.monthly, ...change } },
    })),
  ]) assert.throws(() => score(invalid, december));
  for (const key of ['storeFeesCents', 'providerCents', 'serviceCents', 'overheadCents']) {
    assert.deepEqual(score({ ...november, [key]: 0 }, december).blockers, ['month_1_missing_core_cost']);
  }
  const incomplete = score({ ...november, providerCents: null }, december);
  assert.deepEqual(incomplete.blockers, ['month_1_missing_totals']);
  assert.equal(incomplete.months[0].operatingMarginPct, null);
  for (const key of ['households', 'terms', 'grossCents']) {
    const incompleteCadence = score({ ...november, revenueByCadence: { ...revenueByCadence, annual: {
      ...revenueByCadence.annual, [key]: null,
    } } }, december);
    assert.deepEqual(incompleteCadence.blockers, ['month_1_missing_totals']);
    assert.equal(incompleteCadence.months[0].operatingMarginPct, null);
  }
});

test('reports documented credits separately from the margin needed to expand', () => {
  const result = score({ ...november, overheadCents: 129201, creditsCents: 49900 }, december);
  assert.deepEqual(result.blockers, ['month_1_below_margin']);
  assert.equal(result.months[0].operatingMarginPct, '29.99');
  assert.equal(result.months[0].marginBeforeCreditsPct, '19.99');
  assert.equal(result.months[0].operatingResultCents, 149699);
  assert.equal(score({ ...november, lossesCents: 0, acquisitionCents: 0, creditsCents: 100 }, december).actualsPass, true);
});

test('bounds recognized revenue by service time and price for each cadence', () => {
  const onePayer = {
    ...november, households: 1, payingHouseholds: 1, storeFeesCents: 1, lossesCents: 0,
    providerCents: 1, acquisitionCents: 0, serviceCents: 1, overheadCents: 1,
  };
  const february = { ...onePayer, period: '2027-02', reconciledOn: '2027-03-05', grossCents: 499 };
  const march = { ...onePayer, period: '2027-03', reconciledOn: '2027-04-05', grossCents: 546 };
  const aprilReview = (...months) => evaluatePricingActuals({
    source: 'reconciled', plan, months,
  }, new Date('2027-04-05T01:00:00Z'));
  const closedFebruary = withCadence(february);
  const annual = month => withCadence(month, 'annual');
  const marchMonthly = (grossCents, terms) => withCadence({ ...march, grossCents }, 'monthly', terms);
  // The term from February 28 ends on March 28, then a 31-day term starts.
  const marchTerms = [term(28, 27 * secondsPerDay), term(31, 4 * secondsPerDay)];
  assert.equal(aprilReview(closedFebruary, marchMonthly(546, marchTerms)).actualsPass, true);
  // February 28 at 23:59:59 UTC−12 is March 1 at 11:59:59 UTC. A 28-day
  // term starting then earns its entire $4.99 in March.
  assert.equal(aprilReview(closedFebruary, marchMonthly(499, [term(28, 28 * secondsPerDay)])).actualsPass, true);
  assert.deepEqual(aprilReview(closedFebruary, marchMonthly(546, [term(28, 31 * secondsPerDay)])).blockers,
    ['month_2_invalid_cadence_term']);
  for (const extra of [1, 6 * 3600]) {
    assert.deepEqual(aprilReview(closedFebruary, marchMonthly(499, [term(28, 28 * secondsPerDay + extra)])).blockers,
      ['month_2_invalid_cadence_term']);
  }
  const oneTerm = 28 * secondsPerDay;
  const mixedClocks = [
    { termSeconds: oneTerm - 3600, serviceSeconds: (oneTerm - 3600) / 2 },
    { termSeconds: oneTerm + 3600, serviceSeconds: (oneTerm + 3600) / 2 },
  ];
  assert.equal(aprilReview(closedFebruary, marchMonthly(499, mixedClocks)).actualsPass, true);
  mixedClocks[1].serviceSeconds += 1;
  assert.deepEqual(aprilReview(closedFebruary, marchMonthly(499, mixedClocks)).blockers,
    ['month_2_invalid_cadence_term']);
  const partial = [term(28, 10 * 3600)];
  assert.equal(aprilReview(closedFebruary, marchMonthly(8, partial)).actualsPass, true);
  assert.deepEqual(aprilReview(closedFebruary, marchMonthly(9, partial)).blockers,
    ['month_2_gross_above_plan_ceiling']);
  const threePaying = { ...march, households: 3, payingHouseholds: 3, grossCents: 24 };
  const theirTerms = [term(28, 30 * 3600)];
  // Three individually rounded eight-cent subtotals can exceed aggregate rounding.
  assert.equal(aprilReview(closedFebruary, withCadence(threePaying, 'monthly', theirTerms)).actualsPass, true);
  assert.deepEqual(aprilReview(closedFebruary, withCadence({ ...threePaying, grossCents: 26 }, 'monthly', theirTerms)).blockers,
    ['month_2_gross_above_plan_ceiling']);
  const roundedOnce = [term(28, 15 * 3600), term(31, 15 * 3600)];
  assert.equal(aprilReview(closedFebruary, marchMonthly(22, roundedOnce)).actualsPass, true);
  assert.deepEqual(aprilReview(closedFebruary, marchMonthly(23, roundedOnce)).blockers,
    ['month_2_gross_above_plan_ceiling']);
  const cash = { receivedCents: 4999, paidCents: 4 };
  assert.equal(aprilReview(closedFebruary, annual({ ...march, cash, grossCents: 425 })).actualsPass, true);
  assert.deepEqual(aprilReview(closedFebruary, annual({ ...march, cash, grossCents: 426 })).blockers,
    ['month_2_gross_above_plan_ceiling']);
  assert.deepEqual(aprilReview(closedFebruary, annual({ ...march, cash, grossCents: 4999 })).blockers,
    ['month_2_gross_above_plan_ceiling']);
  assert.deepEqual(aprilReview(withCadence({ ...february, grossCents: 500 }), marchMonthly(547, marchTerms)).blockers, [
    'month_1_gross_above_plan_ceiling', 'month_2_gross_above_plan_ceiling',
  ]);
});

test('allows leap-year renewals, restored billing anchors and daylight changes', () => {
  const now = new Date('2028-04-05T01:00:00Z');
  const aprilReview = (...months) => evaluatePricingActuals({ source: 'reconciled', plan, months }, now);
  const small = {
    ...november, households: 1, payingHouseholds: 1, storeFeesCents: 1, lossesCents: 0, providerCents: 1,
    acquisitionCents: 0, serviceCents: 1, overheadCents: 1,
  };
  const february = { ...small, period: '2028-02', reconciledOn: '2028-03-05', grossCents: 397 };
  const march = { ...small, period: '2028-03', reconciledOn: '2028-04-05', grossCents: 425 };
  // March 1, 2027 to March 1, 2028 earns February's 29 days at the 366-day rate.
  const leapTerm = [term(366, 29 * secondsPerDay)];
  assert.equal(aprilReview(withCadence(february, 'annual', leapTerm), withCadence(march, 'annual')).actualsPass, true);
  assert.deepEqual(aprilReview(withCadence({ ...february, grossCents: 398 }, 'annual', leapTerm), withCadence(march, 'annual')).blockers,
    ['month_1_gross_above_plan_ceiling']);
  // A March renewal and a prior April renewal can have different lengths.
  const annualMix = [term(365, 31 * secondsPerDay), term(366, 31 * secondsPerDay)];
  const twoAnnual = { ...march, households: 2, payingHouseholds: 2, grossCents: 849 };
  assert.equal(aprilReview(withCadence(february, 'annual', leapTerm), withCadence(twoAnnual, 'annual', annualMix)).actualsPass, true);
  assert.deepEqual(aprilReview(withCadence(february, 'annual', leapTerm),
    withCadence({ ...twoAnnual, grossCents: 850 }, 'annual', annualMix)).blockers, ['month_2_gross_above_plan_ceiling']);
  // An original 31st anchor renews on February 29, then resumes on March 31.
  const restored = [term(31, 30 * secondsPerDay), term(30, secondsPerDay)];
  const daylight = [{ termSeconds: 31 * secondsPerDay - 3600, serviceSeconds: 30 * secondsPerDay },
    term(30, secondsPerDay)];
  const monthlyFebruary = withCadence({ ...february, grossCents: 499 });
  assert.equal(aprilReview(monthlyFebruary, withCadence({ ...march, grossCents: 500 }, 'monthly', restored)).actualsPass, true);
  assert.equal(aprilReview(monthlyFebruary, withCadence({ ...march, grossCents: 501 }, 'monthly', daylight)).actualsPass, true);
});

test('provider evidence derives exact closed-month accrual for verified 33- and 368-day terms', () => {
  const annual = paidTerm('annual', '2026-11-01T00:00:00Z', '2027-11-04T00:00:00Z', 'apple');
  const first = paidTerm('monthly', '2026-11-01T00:00:00.125Z', '2026-12-04T00:00:00Z', 'google');
  const second = paidTerm('monthly', '2026-12-04T00:00:00Z', '2027-01-06T00:00:00Z', 'google');
  const month = (base, monthlyGross, annualGross, monthlyTerms) => ({
    ...closedMonth(base, { selected: connectPilotCode, paying: 2, annual: 1, fixedCents: 10, paidCents: 10 }),
    grossCents: monthlyGross + annualGross,
    revenueByCadence: {
      monthly: { households: 1, grossCents: monthlyGross, terms: null },
      annual: { households: 1, grossCents: annualGross, terms: null },
    },
    termEvidence: { version: 1, groups: [
      { households: 1, terms: monthlyTerms },
      { households: 1, terms: [annual] },
    ] },
  });
  const input = { source: 'reconciled', plan: connectPilotCode,
    months: [month(november, 454, 408, [first]), month(december, 468, 421, [first, second])] };
  const report = evaluatePricingActuals(input, day);
  assert.deepEqual(report.blockers, []);
  assert.deepEqual(report.months[0].revenueByCadence.monthly.terms, [{
    termSeconds: 33 * secondsPerDay - 0.125, serviceSeconds: 30 * secondsPerDay - 0.125,
  }]);
  assert.deepEqual(report.months[1].revenueByCadence.annual.terms, [term(368, 31 * secondsPerDay)]);
  assert.doesNotMatch(JSON.stringify(report), /termEvidence|startsAt|endsAt|2026-11-01T00:00:00\.125Z/);

  const calendar = structuredClone(input);
  calendar.months[0].revenueByCadence.annual.terms = [term(366, 30 * secondsPerDay)];
  assert.deepEqual(evaluatePricingActuals(calendar, day).blockers, ['month_1_term_evidence_mismatch']);
  const inflated = structuredClone(input);
  inflated.months[0].revenueByCadence.monthly.grossCents++;
  inflated.months[0].grossCents++;
  assert.deepEqual(evaluatePricingActuals(inflated, day).blockers, ['month_1_term_evidence_mismatch']);

  const overlap = structuredClone(input);
  overlap.months[0].termEvidence.groups[0].terms.push(annual);
  assert.throws(() => evaluatePricingActuals(overlap, day), /anonymous paid-term evidence/);
  const extended = structuredClone(input);
  extended.months[0].termEvidence.groups[0].terms[0].endsAt = '2026-12-04T00:00:00.126Z';
  assert.throws(() => evaluatePricingActuals(extended, day), /anonymous paid-term evidence/);
  const unpaidGrace = structuredClone(input);
  unpaidGrace.months[1].termEvidence.groups[0].terms[0].service = [{
    startsAt: first.startsAt, endsAt: '2026-12-05T00:00:00Z',
  }];
  assert.throws(() => evaluatePricingActuals(unpaidGrace, day), /anonymous paid-term evidence/);
  const malformed = structuredClone(input);
  malformed.months[0].termEvidence.groups[0].terms[0].source = 'PRIVATE_RECORD';
  const rejected = cli('--report', JSON.stringify(malformed));
  assert.equal(rejected.status, 2);
  assert.equal(rejected.stdout, '');
  assert.doesNotMatch(rejected.stderr, /PRIVATE_RECORD|2026-11-01T00:00:00\.125Z/);
});

test('paid-term coverage distinguishes midnight starts, contiguous renewals, expiries and reactivation', () => {
  const previous = paidTerm('monthly', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z');
  const current = paidTerm('monthly', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z', 'apple');
  const next = paidTerm('monthly', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');
  const resumed = { ...current, service: [
    { startsAt: current.startsAt, endsAt: '2026-11-15T12:00:00Z' },
    { startsAt: '2026-11-15T12:00:00.001Z', endsAt: '2026-11-20T12:00:00Z' },
    { startsAt: '2026-11-20T12:00:00.001Z', endsAt: current.endsAt },
  ] };
  const evidence = { version: 2, groups: [
    { households: 10, terms: [current] },
    { households: 20, terms: [previous, current] },
    { households: 30, terms: [previous] },
    { households: 40, terms: [previous, resumed] },
  ] };
  const prices = { monthly: 499n, annual: 4999n };
  const proof = reconcilePaidTerms(evidence, '2026-11', prices);
  assert.deepEqual(proof.paidCoverage, { openingHouseholds: 90, closingHouseholds: 70, starts: 50 });
  assert.equal(proof.payingHouseholds, 70);
  assert.equal(proof.cadences.monthly.households, 70);
  assert.equal(proof.cadences.monthly.grossCents, 70 * 499);
  // An earlier cutoff cannot prove service immediately before opening.
  const expired = { ...previous, service: [{ startsAt: previous.startsAt, endsAt: '2026-10-31T23:59:59.999Z' }] };
  for (const irrelevant of [expired, next]) {
    assert.throws(() => reconcilePaidTerms({ version: 2, groups: [{ households: 1, terms: [irrelevant] }] },
      '2026-11', prices), /anonymous paid-term evidence/);
  }
});

test('reconciles cadence cents to total gross and bounds combined service for plan switches', () => {
  const mixed = {
    ...november, payingHouseholds: 1, grossCents: 487,
    storeFeesCents: 1, providerCents: 1, serviceCents: 1, overheadCents: 1, lossesCents: 0, acquisitionCents: 0,
    revenueByCadence: {
      monthly: { households: 1, grossCents: 425, terms: [term(30, 25.5 * secondsPerDay)] },
      annual: { households: 1, grossCents: 62, terms: [term(365, 4.5 * secondsPerDay)] },
    },
  };
  assert.equal(score(mixed, december).actualsPass, true);
  assert.deepEqual(score({ ...mixed, grossCents: 488 }, december).blockers, ['month_1_gross_cadence_mismatch']);
  const annual = mixed.revenueByCadence.annual;
  for (const change of [{ terms: [term(365, 4.5 * secondsPerDay + 1)] }, { households: 2 }, { terms: [] }]) {
    const over = { ...mixed, revenueByCadence: { ...mixed.revenueByCadence, annual: { ...annual, ...change } } };
    assert.deepEqual(score(over, december).blockers, ['month_1_inconsistent_cadence_service']);
  }
  assert.deepEqual(score({ ...mixed, payingHouseholds: 3 }, december).blockers, ['month_1_inconsistent_cadence_service']);
  const noTimeToSwitch = { ...mixed, payingHouseholds: 2, revenueByCadence: {
    monthly: { ...mixed.revenueByCadence.monthly, terms: [term(30, 30 * secondsPerDay)] },
    annual: { ...annual, households: 2 },
  } };
  assert.deepEqual(score(noTimeToSwitch, december).blockers, ['month_1_inconsistent_cadence_service']);
  const allMonthly = withCadence(mixed);
  const allGrossAssignedMonthly = { ...mixed, revenueByCadence: { ...mixed.revenueByCadence,
    monthly: { ...mixed.revenueByCadence.monthly, grossCents: 487 }, annual: { ...annual, grossCents: 0 },
  } };
  assert.equal(score(allMonthly, december).actualsPass, true);
  assert.deepEqual(score(allGrossAssignedMonthly, december).blockers, ['month_1_gross_above_plan_ceiling']);
});

test('preserves second-level bounds when sums exceed safe Number integers', () => {
  const households = 4_000_000_000;
  const serviceSeconds = households * 15 * secondsPerDay;
  const monthly = { households, terms: [term(30, serviceSeconds)], grossCents: 249000 };
  const annual = { households, terms: [term(365, serviceSeconds)], grossCents: 250000 };
  const mixed = { ...november, households, payingHouseholds: households, revenueByCadence: {
    monthly, annual,
  } };
  assert.equal(score(mixed, december).actualsPass, true);
  assert.deepEqual(score({ ...mixed, revenueByCadence: {
    monthly, annual: { ...annual, terms: [term(365, serviceSeconds + 1)] },
  } }, december).blockers, ['month_1_inconsistent_cadence_service']);
});

const script = fileURLToPath(new URL('../scripts/pricing-actuals.mjs', import.meta.url));
const cli = (mode, input) => spawnSync(process.execPath, [script, mode], { input, encoding: 'utf8' });

function forecast(changes = {}, now = day) {
  const scenario = { ...example, ...connectOffers[0].terms, paying: 2300, reserveBudgetUsd: 30000, ...changes };
  const evidence = Object.fromEntries(Object.keys(reviewExample).map(key => [key, now.toISOString().slice(0, 10)]));
  evidence.reviewedScenario = scenarioId(scenario);
  return { scenario, evidence };
}

// Fully reconciled fictional pilot with an established paid cohort. Tests
// that model enrollment supply the starts and costs for that period.
function closedMonth({ period, reconciledOn }, { selected = pilotPlan, paying = 100, households = paying * 10,
  annual = 0, monthlyPriceCents = 499, fee = 24, losses = 3, loginCents = 40, missingSeconds = 0, fixedCents = 2000,
  freeCents = 4 * (households - paying), paidCents = 15 * paying } = {}) {
  const monthSeconds = daysInMonth(period) * secondsPerDay;
  const monthly = paying - annual;
  const monthlySeconds = monthly * monthSeconds - missingSeconds;
  const annualSeconds = annual * monthSeconds;
  const monthlyGross = Math.round(monthlyPriceCents * monthlySeconds / monthSeconds);
  const annualGross = Math.floor(4999 * annualSeconds / (365 * secondsPerDay));
  const grossCents = monthlyGross + annualGross;
  const billedLogins = 2 * paying;
  const billedCalls = Math.floor(paying / 2);
  const bankCents = loginCents * billedLogins + 8 * billedCalls;
  const storeFeesCents = Math.floor(fee * grossCents / 100);
  const lossesCents = Math.floor(losses * grossCents / 100);
  const serviceCents = freeCents + paidCents;
  return {
    period, reconciledOn, households, payingHouseholds: paying, paidStarts: 0, plan: selected,
    providerCents: bankCents, providerUsage: { billedLogins, billedCalls, bankCents },
    acquisitionCents: 0, serviceCents, serviceByCohort: { freeCents, paidCents },
    overheadCents: fixedCents, grossCents, storeFeesCents, lossesCents,
    cash: { receivedCents: grossCents - storeFeesCents - lossesCents, paidCents: bankCents + serviceCents + fixedCents },
    revenueByCadence: {
      monthly: monthly ? { households: monthly, grossCents: monthlyGross,
        terms: [term(daysInMonth(period), monthlySeconds)] } : noService,
      annual: annual ? { households: annual, grossCents: annualGross, terms: [term(365, annualSeconds)] } : noService,
    },
  };
}

const pilotScenario = { includedItems: 2, monthlyBillableItemsCap: 2, paying: 1000, includedCalls: 1,
  monthlyBillableCallsCap: 1, reserveBudgetUsd: 9970 };
const actualPair = (one = {}, two = one) => ({ source: 'reconciled', plan: one.selected ?? pilotPlan,
  months: [closedMonth(november, one), closedMonth(december, two)] });

test('the comparison offer uses its exact $4.49 monthly and $49.99 annual ceilings', () => {
  const comparison = actualPair({ selected: comparisonPlan, monthlyPriceCents: 449 },
    { selected: comparisonPlan, monthlyPriceCents: 449, annual: 100 });
  const report = evaluatePricingActuals(comparison, day);
  assert.equal(report.actualsPass, true);
  assert.equal(report.months[0].grossCents, 44900);
  assert.equal(report.months[1].grossCents, 42457);

  const aboveMonthly = structuredClone(comparison);
  aboveMonthly.months[0].grossCents = aboveMonthly.months[0].revenueByCadence.monthly.grossCents = 44901;
  assert.deepEqual(evaluatePricingActuals(aboveMonthly, day).blockers, ['month_1_gross_above_plan_ceiling']);
  // At $49.99 for 365 days, 31 days round up to $4.25 per household.
  const annualCeiling = structuredClone(comparison);
  annualCeiling.months[1].grossCents = annualCeiling.months[1].revenueByCadence.annual.grossCents = 42500;
  assert.equal(evaluatePricingActuals(annualCeiling, day).actualsPass, true);
  annualCeiling.months[1].grossCents = annualCeiling.months[1].revenueByCadence.annual.grossCents = 42501;
  assert.deepEqual(evaluatePricingActuals(annualCeiling, day).blockers, ['month_2_gross_above_plan_ceiling']);
  const standardMonthlyPrice = actualPair({ selected: comparisonPlan });
  assert.deepEqual(evaluatePricingActuals(standardMonthlyPrice, day).blockers,
    ['month_1_gross_above_plan_ceiling', 'month_2_gross_above_plan_ceiling']);
});

test('each closed month uses its own confirmed offer and missing or unknown terms hold', () => {
  const mixed = actualPair({ selected: comparisonPlan, monthlyPriceCents: 449 }, { selected: pilotPlan });
  assert.deepEqual(evaluatePricingActuals(mixed, day).blockers, ['month_2_plan_mismatch']);

  const unconfirmed = actualPair({ selected: comparisonPlan, monthlyPriceCents: 449 }, { selected: pilotPlan });
  unconfirmed.months[1].plan = null;
  assert.deepEqual(evaluatePricingActuals(unconfirmed, day).blockers, ['month_2_plan_unconfirmed']);
  assert.deepEqual(evaluatePricingActuals({ ...unconfirmed, plan: null }, day).blockers,
    ['plan_unconfirmed', 'month_2_plan_unconfirmed']);
  const unknownPlan = 'connect-us-449-4999-2-logins-1-call-comparison-v2';
  assert.throws(() => evaluatePricingActuals({ ...mixed, plan: unknownPlan }, day), /supported US Connect plan/);
  mixed.months[1].plan = unknownPlan;
  assert.throws(() => evaluatePricingActuals(mixed, day), /supported US Connect plan/);
  delete mixed.months[1].plan;
  assert.throws(() => evaluatePricingActuals(mixed, day), /monthly fields/);
});

test('comparison terms can pass closed-month analysis but always hold expansion', () => {
  const actuals = actualPair({ selected: comparisonPlan, monthlyPriceCents: 449 });
  const matching = forecast({ ...pilotScenario, monthlyUsd: 4.49 });
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  assert.equal(checkEconomics(matching.scenario, matching.evidence, day).economicsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: matching, actuals }, day), {
    rolloutPass: false, blockers: ['comparison_offer_analysis_only'],
  });
  const illustration = { ...actuals, source: 'illustration' };
  assert.deepEqual(evaluatePricingActuals(illustration, day).blockers, ['illustrative_data']);
  assert.deepEqual(checkPricingRollout({ forecast: matching, actuals: illustration }, day).blockers,
    ['actuals_illustrative_data', 'comparison_offer_analysis_only']);
  for (const changedTerms of [
    { monthlyUsd: 4.99 }, { annualUsd: 50 }, { includedItems: 1 }, { monthlyBillableItemsCap: 3 },
    { includedCalls: 0 }, { monthlyBillableCallsCap: 2 },
  ]) {
    const mismatched = forecast({ ...pilotScenario, monthlyUsd: 4.49, ...changedTerms });
    const result = checkPricingRollout({ forecast: mismatched, actuals }, day);
    assert.equal(result.rolloutPass, false);
    assert.ok(result.blockers.includes('forecast_plan_mismatch'));
    assert.ok(result.blockers.includes('comparison_offer_analysis_only'));
  }
  const unconfirmed = { ...actuals, plan: null };
  assert.ok(checkPricingRollout({ forecast: matching, actuals: unconfirmed }, day).blockers.includes('actuals_plan_unconfirmed'));
});

function annualPilotMonth(period, reconciledOn, payingHouseholds, grossCents = 10 * 4999) {
  return withCadence({
    period, reconciledOn, plan: twoLoginPlan, households: 1000, payingHouseholds, grossCents,
    storeFeesCents: 10000, lossesCents: 0, providerCents: 9000, acquisitionCents: 0, serviceCents: 5000, overheadCents: 15000,
  }, 'annual');
}

test('annual prepayments below the old monthly ceiling cannot pass a rollout below the margin target', () => {
  const now = new Date('2026-12-27T16:52:51Z');
  const actuals = { source: 'reconciled', plan: twoLoginPlan, months: [
    annualPilotMonth('2026-10', '2026-11-02', 100), annualPilotMonth('2026-11', '2026-12-02', 100),
  ] };
  const reviewed = forecast({ paying: 1000, includedItems: 2, monthlyBillableItemsCap: 2, itemUsd: 0.38, reserveBudgetUsd: 10210 }, now);
  const overreported = evaluatePricingActuals(actuals, now);
  assert.deepEqual(overreported.months.map(month => month.marginBeforeCreditsPct), ['21.98', '21.98']);
  assert.deepEqual(overreported.blockers, ['month_1_gross_above_plan_ceiling', 'month_2_gross_above_plan_ceiling']);
  assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals }, now), { rolloutPass: false, blockers: [
    'actuals_month_1_gross_above_plan_ceiling', 'actuals_month_2_gross_above_plan_ceiling',
  ] });
  actuals.months = actuals.months.map(({ period, reconciledOn }, index) =>
    annualPilotMonth(period, reconciledOn, 100, [42457, 41088][index]));
  const recognized = evaluatePricingActuals(actuals, now);
  assert.deepEqual(recognized.months.map(month => month.marginBeforeCreditsPct), ['8.14', '5.08']);
  assert.deepEqual(recognized.blockers, ['month_1_below_margin', 'month_2_below_margin']);
});

test('overstated monthly revenue cannot turn two under-margin months into a passing rollout', () => {
  const now = new Date('2026-12-27T16:52:51Z');
  const monthlyPilotMonth = (period, reconciledOn, grossCents, termDays) => withCadence({
    ...november, period, reconciledOn, plan: twoLoginPlan, grossCents,
    lossesCents: 12000, acquisitionCents: 28000, serviceCents: 60000, overheadCents: 100000,
  }, 'monthly', [term(termDays, 1000 * daysInMonth(period) * secondsPerDay)]);
  const run = (october, novemberMonth) => checkPricingRollout({
    forecast: forecast({ paying: 1000, includedItems: 2, monthlyBillableItemsCap: 2, itemUsd: 0.38, reserveBudgetUsd: 10210 }, now),
    actuals: { source: 'reconciled', plan: twoLoginPlan, months: [october, novemberMonth] },
  }, now);
  assert.deepEqual(run(
    monthlyPilotMonth('2026-10', '2026-11-02', 499000, 31),
    monthlyPilotMonth('2026-11', '2026-12-02', 499000, 30),
  ), { rolloutPass: false, blockers: ['actuals_month_1_below_margin', 'actuals_month_2_below_margin'] });
  assert.deepEqual(run(
    monthlyPilotMonth('2026-10', '2026-11-02', 553000, 31),
    monthlyPilotMonth('2026-11', '2026-12-02', 535000, 30),
  ), { rolloutPass: false, blockers: ['actuals_month_1_gross_above_plan_ceiling', 'actuals_month_2_gross_above_plan_ceiling'] });
  assert.deepEqual(run(
    monthlyPilotMonth('2026-10', '2026-11-02', 553000, 28),
    monthlyPilotMonth('2026-11', '2026-12-02', 535000, 28),
  ), { rolloutPass: false, blockers: ['actuals_month_1_invalid_cadence_term', 'actuals_month_2_invalid_cadence_term'] });
});

test('a 28-day February term cannot earn 29 full UTC days in March', () => {
  const now = new Date('2027-04-12T00:00:00Z');
  const month = (period, reconciledOn, grossCents, serviceDays, overheadCents) => withCadence({
    period, reconciledOn, plan: pilotPlan, households: 1, payingHouseholds: 1, paidStarts: 0,
    grossCents, storeFeesCents: 50, lossesCents: 7, providerCents: 40,
    acquisitionCents: 0, serviceCents: 15, overheadCents,
    providerUsage: { billedLogins: 1, billedCalls: 0, bankCents: 40 },
    cash: { receivedCents: grossCents - 57, paidCents: 55 + overheadCents },
  }, 'monthly', [term(28, serviceDays * secondsPerDay)]);
  const february = month('2027-02', '2027-03-05', 499, 28, 280);
  const reviewed = forecast({ ...pilotScenario, households: 100, paying: 100, fixedUsd: 3, annualPct: 0,
    iosFeePct: 15, reserveBudgetUsd: 1000 }, now);
  const run = (grossCents, serviceDays) => checkPricingRollout({
    forecast: reviewed, actuals: { source: 'reconciled', plan: pilotPlan,
      months: [february, month('2027-03', '2027-04-05', grossCents, serviceDays, 300)] },
  }, now);

  // The extra revenue would lift the reported margin past 20% on $4.12 of expenses.
  assert.deepEqual(run(516, 29), { rolloutPass: false, blockers: ['actuals_month_2_invalid_cadence_term'] });
  assert.deepEqual(run(499, 28), { rolloutPass: false, blockers: ['actuals_month_2_below_margin'] });
});

test('overlapping term windows share one service allowance per household', () => {
  const now = new Date('2027-03-07T01:00:00Z');
  const january = {
    ...november, period: '2027-01', reconciledOn: '2027-02-02', households: 2, payingHouseholds: 1,
    storeFeesCents: 15, providerCents: 15, serviceCents: 20, overheadCents: 10, lossesCents: 0, acquisitionCents: 0,
    serviceByCohort: { freeCents: 0, paidCents: 20 },
    providerUsage: { billedLogins: 1, billedCalls: 0, bankCents: 15 }, paidStarts: 0,
    cash: { receivedCents: 499, paidCents: 60 },
  };
  const february = withCadence({ ...january, period: '2027-02', reconciledOn: '2027-03-02', grossCents: 499 });
  const reviewed = forecast({ paidServiceUsd: 0.2 }, now);
  const run = (changes, terms) => checkPricingRollout({
    forecast: reviewed,
    actuals: { source: 'reconciled', plan, months: [withCadence({ ...january, ...changes }, 'monthly', terms), february] },
  }, now);

  // The 28-day and 29-day terms share the final two days and 14 hours of
  // the UTC month, starting at January 30 midnight UTC+14. Five reported days
  // falsely put the month above the operating margin threshold.
  assert.deepEqual(run({ grossCents: 87 }, [term(28, 2 * secondsPerDay), term(29, 3 * secondsPerDay)]),
    { rolloutPass: false, blockers: ['actuals_month_1_invalid_cadence_term'] });
  assert.deepEqual(run({ grossCents: 36 }, [term(28, secondsPerDay), term(29, secondsPerDay)]),
    { rolloutPass: false, blockers: ['actuals_month_1_below_margin'] });

  const clockVariant = { termSeconds: 28 * secondsPerDay + 3600, serviceSeconds: 1.5 * secondsPerDay };
  const oneCentService = { serviceCents: 1, serviceByCohort: { freeCents: 0, paidCents: 1 } };
  assert.deepEqual(run({ grossCents: 54, ...oneCentService }, [term(28, 1.5 * secondsPerDay), clockVariant]),
    { rolloutPass: false, blockers: ['actuals_month_1_invalid_cadence_term'] });

  // A January 31 midnight renewal in UTC+14 contributes 38 UTC hours.
  const atUtcBoundary = 38 * 3600;
  assert.deepEqual(run({ grossCents: 29 }, [term(28, atUtcBoundary)]),
    { rolloutPass: false, blockers: ['actuals_month_1_below_margin'] });
  assert.deepEqual(run({ grossCents: 29 }, [term(28, atUtcBoundary + 1)]),
    { rolloutPass: false, blockers: ['actuals_month_1_invalid_cadence_term', 'actuals_month_1_below_margin'] });

  // A December 31 term can serve January 1–30 before a January 31 renewal.
  assert.deepEqual(run({ grossCents: 500 }, [term(31, 30 * secondsPerDay), term(28, secondsPerDay)]),
    { rolloutPass: true, blockers: [] });
  // Two households can each receive service during the same UTC seconds,
  // but four paid days do not demonstrate two full subscribers.
  assert.deepEqual(run({ grossCents: 69, households: 3, payingHouseholds: 2, ...oneCentService },
    [term(28, 1.5 * secondsPerDay), term(29, 2.5 * secondsPerDay)]), {
    rolloutPass: false, blockers: ['observed_month_1_base_margin', 'observed_month_1_stress_margin'],
  });
});

test('expansion checks every reviewed price and allowance against the reconciled cohort', () => {
  const actuals = { source: 'reconciled', plan, months: [november, december] };
  const two = forecast({ paying: 1000, includedItems: 2, monthlyBillableItemsCap: 2, itemUsd: 0.38, reserveBudgetUsd: 10210 });
  assert.equal(checkEconomics(two.scenario, two.evidence, day).economicsPass, true);
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: two, actuals }, day),
    { rolloutPass: false, blockers: ['forecast_plan_mismatch'] });
  assert.deepEqual(checkPricingRollout({ forecast: two, actuals: actualPair({ selected: twoLoginPlan, loginCents: 38 }) },
    day), { rolloutPass: true, blockers: [] });
  assert.deepEqual(checkPricingRollout({ forecast: forecast({ itemUsd: 0.25 }),
    actuals: actualPair({ selected: plan, loginCents: 25 }) }, day), { rolloutPass: true, blockers: [] });
  for (const change of [
    { monthlyUsd: 5 }, { annualUsd: 50 }, { includedItems: 2 }, { monthlyBillableItemsCap: 4 },
    { includedCalls: 1 }, { monthlyBillableCallsCap: 3 },
  ]) {
    const decision = checkPricingRollout({ forecast: forecast(change), actuals }, day);
    assert.equal(decision.rolloutPass, false);
    assert.ok(decision.blockers.includes('forecast_plan_mismatch'));
  }
  const edited = forecast();
  edited.scenario.reserveBudgetUsd = 0;
  const stale = checkPricingRollout({ forecast: edited, actuals: { ...actuals, months: [november] } }, day);
  assert.equal(stale.rolloutPass, false);
  assert.deepEqual(stale.blockers, ['forecast_reviewedScenario', 'forecast_launch_reserve', 'actuals_two_months_required']);
});

test('a profitable pilot and a separately profitable forecast cannot assume higher conversion', () => {
  const reviewed = forecast();
  const actuals = actualPair({ selected: plan }, { selected: plan, households: 1000, paying: 110 });
  actuals.months[1].paidStarts = 10;
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  assert.equal(checkEconomics(reviewed.scenario, reviewed.evidence, day).economicsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals }, day),
    { rolloutPass: false, blockers: ['observed_month_1_stress_margin', 'observed_month_2_stress_margin'] });
  const threshold = (paying, missingSeconds = 0) => closedMonth(november,
    { selected: plan, households: 10000, paying, missingSeconds });
  const decision = (a, b) => checkPricingRollout({ forecast: reviewed, actuals: { ...actuals, months: [a, b] } }, day);
  const passingDecember = closedMonth(december, { selected: plan, households: 10000, paying: 1763 });
  passingDecember.paidStarts = 1;
  assert.deepEqual(decision(threshold(1762), passingDecember).blockers, ['observed_month_1_stress_margin']);
  assert.deepEqual(decision(threshold(1763), passingDecember), { rolloutPass: true, blockers: [] });
  // Divide November's full expense by the short-month contribution per
  // second at 5% margin. Both paid-service shares display as 17.62%.
  const secondsNeeded = 4569132854;
  const missing = 1763 * 30 * secondsPerDay - secondsNeeded;
  for (const delta of [0, 1]) {
    const first = threshold(1763, missing + delta);
    assert.equal(score(first, passingDecember).months[0].paidServicePct, '17.62');
    assert.deepEqual(decision(first, passingDecember).blockers, delta ? ['observed_month_1_stress_margin'] : []);
  }
});

test('one live request has its own offer, two-month evidence and billing ceiling', () => {
  const pilot = forecast({ includedItems: 2, monthlyBillableItemsCap: 2, paying: 1000, includedCalls: 1,
    monthlyBillableCallsCap: 1, reserveBudgetUsd: 9970 });
  const actuals = actualPair();
  assert.deepEqual(checkPricingRollout({ forecast: pilot, actuals }, day), { rolloutPass: true, blockers: [] });
  assert.deepEqual(checkPricingRollout({ forecast: forecast(), actuals }, day).blockers, ['forecast_plan_mismatch']);
  actuals.months[1].plan = twoLoginPlan;
  assert.deepEqual(checkPricingRollout({ forecast: pilot, actuals }, day).blockers, ['actuals_month_2_plan_mismatch']);
});

test('profitable months still have to fit existing funded household and sales capacity', () => {
  const reviewed = forecast(pilotScenario);
  const over = actualPair({ paying: 3000, households: 10000 }, { paying: 1000, households: 10001 });
  assert.equal(evaluatePricingActuals(over, day).actualsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals: over }, day), {
    rolloutPass: false, blockers: ['observed_month_1_capacity_exceeded', 'observed_month_2_capacity_exceeded'],
  });
  assert.equal(checkPricingRollout({ forecast: reviewed, actuals: actualPair({ paying: 1000 }) }, day).rolloutPass, true);
});

test('each observed store commission and deduction rate floors the reviewed projections independently', () => {
  const optimistic = forecast({ ...pilotScenario, iosMonthlyPct: 0, iosAnnualPct: 0 });
  const run = (actuals, reviewed = optimistic) => {
    assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
    assert.equal(checkEconomics(reviewed.scenario, reviewed.evidence, day).economicsPass, true);
    return checkPricingRollout({ forecast: reviewed, actuals }, day);
  };
  const expensive = { annual: 70, fee: 30 };
  const ordinary = { annual: 70, fee: 15 };
  assert.deepEqual(run(actualPair(expensive, ordinary)), {
    rolloutPass: false, blockers: ['observed_month_1_base_margin'],
  });
  assert.deepEqual(run(actualPair(ordinary, { annual: 70, fee: 15, losses: 5 })).blockers,
    ['observed_month_2_stress_margin']);
  assert.deepEqual(run(actualPair(ordinary)), { rolloutPass: true, blockers: [] });
  // A lower observed loss rate cannot offset a higher observed store fee.
  assert.deepEqual(run(actualPair({ ...expensive, losses: 0 }, ordinary)).blockers, ['observed_month_1_base_margin']);
  // Nor can a lower observed commission rescue lower-than-forecast adoption.
  assert.deepEqual(run(actualPair({ ...ordinary, households: 1100 }, ordinary)).blockers,
    ['observed_month_1_stress_margin']);
});

test('a forecast with more monthly buyers or higher recognized yield cannot overrule observed receipts', () => {
  const reviewed = forecast({ ...pilotScenario, annualPct: 0 });
  const monthly = { fee: 26 };
  const actuals = actualPair({ ...monthly, annual: 100 }, { ...monthly, annual: 100 });
  assert.equal(checkEconomics(reviewed.scenario, reviewed.evidence, day).economicsPass, true);
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals }, day).blockers,
    ['observed_month_1_base_margin', 'observed_month_2_base_margin']);
  const discounted = actualPair();
  Object.assign(discounted.months[1], { grossCents: 39000, storeFeesCents: 9360, lossesCents: 1170 });
  discounted.months[1].revenueByCadence.monthly.grossCents = 39000;
  assert.equal(evaluatePricingActuals(discounted, day).actualsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals: discounted }, day).blockers,
    ['observed_month_2_base_margin', 'observed_month_2_stress_margin']);
});

test('a discount hidden by two 31-day months carries into the 28-day downside case', () => {
  const now = new Date('2027-09-07T00:00:00Z');
  const actuals = { source: 'reconciled', plan: pilotPlan,
    months: ['2027-07', '2027-08'].map(period => {
      const month = closedMonth({ period, reconciledOn: '2027-09-05' }, { annual: 100 });
      month.grossCents = month.revenueByCadence.annual.grossCents = Math.round(4499 * 31 * 100 / 365);
      month.storeFeesCents = Math.floor(month.grossCents * 0.15);
      month.lossesCents = Math.floor(month.grossCents * 0.03);
      return month;
    }) };
  const reviewed = forecast({ ...pilotScenario, iosAnnualPct: 0, iosMonthlyPct: 0 }, now);
  assert.equal(evaluatePricingActuals(actuals, now).actualsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals }, now).blockers,
    ['observed_month_1_stress_margin', 'observed_month_2_stress_margin']);
});

test('reconciles acquisition spend against attributable paid starts rather than renewals', () => {
  const run = (paidStarts, acquisitionCents = 6000) => {
    const actuals = actualPair({ annual: 70 });
    actuals.priorPayingHouseholds = Number.isInteger(paidStarts) && paidStarts <= 100 ? 100 - paidStarts : 100;
    Object.assign(actuals.months[0], { acquisitionCents, paidStarts });
    assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
    return checkPricingRollout({ forecast: forecast(pilotScenario), actuals }, day);
  };
  assert.deepEqual(run(3).blockers, ['observed_month_1_acquisition_cost']);
  assert.deepEqual(run(null).blockers, ['observed_month_1_missing_paid_starts']);
  assert.deepEqual(run(0).blockers, ['observed_month_1_acquisition_cost']);
  assert.deepEqual(run(15, 6001).blockers, ['observed_month_1_acquisition_cost']);
  assert.equal(run(15).rolloutPass, true);
  assert.equal(run(0, 0).rolloutPass, true);
  for (const value of [-1, 101, '3', 2.5]) assert.throws(() => run(value), /paid starts/);
});

function acquisitionForecast(changes = {}) {
  return forecast({ ...pilotScenario, iosFeePct: 15, androidFeePct: 15, fixedUsd: 100,
    acquisitionUsd: 2.50, reserveBudgetUsd: 10000, ...changes });
}

function acquisitionMonth(period, paidStarts, { paying = 1000, annual = 0, missingSeconds = 0 } = {}) {
  const month = closedMonth(period, { paying, annual, missingSeconds, households: 10000, fee: 15, losses: 0,
    fixedCents: 5000, freeCents: 0, paidCents: paying * 10 });
  const bankCents = paying * 40;
  return { ...month, paidStarts, acquisitionCents: 250 * paidStarts,
    providerCents: bankCents, providerUsage: { billedLogins: paying, billedCalls: 0, bankCents } };
}

function acquisitionRollout(months, changes, priorPayingHouseholds) {
  const actuals = { source: 'reconciled', plan: pilotPlan, months, priorPayingHouseholds };
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  return checkPricingRollout({ forecast: acquisitionForecast(changes), actuals }, day);
}

test('the combined check budgets replacement starts even at an unchanged paid headcount', () => {
  const earlier = acquisitionMonth(november, 1000);
  const later = acquisitionMonth(december, 1000);
  const reviewed = acquisitionForecast();
  const estimated = checkEconomics(reviewed.scenario, reviewed.evidence, day);
  assert.equal(estimated.economicsPass, true);
  assert.equal(estimated.base.acquisitionUsd, 125);
  assert.equal(estimated.base.launchReserveUsd, 6970);
  // Each book records $2,500 in acquisition and still clears 20%.
  const actuals = { source: 'reconciled', plan: pilotPlan, months: [earlier, later] };
  assert.deepEqual(evaluatePricingActuals(actuals, day).months.map(month => month.operatingMarginPct), ['23.87', '23.87']);
  assert.deepEqual(acquisitionRollout([earlier, later], {}, 0).blockers, [
    'observed_month_2_acquisition_reserve', 'observed_month_2_base_margin', 'observed_month_2_stress_margin',
  ]);
  assert.deepEqual(acquisitionRollout([earlier, later], { reserveBudgetUsd: 11969.99 }, 0).blockers, [
    'observed_month_2_acquisition_reserve', 'observed_month_2_base_margin', 'observed_month_2_stress_margin',
  ]);
  assert.deepEqual(acquisitionRollout([earlier, later], { reserveBudgetUsd: 11970 }, 0).blockers,
    ['observed_month_2_base_margin', 'observed_month_2_stress_margin']);
});

test('an established cohort must fund replacements in the first closed month too', () => {
  const first = acquisitionMonth(november, 1000);
  const second = acquisitionMonth(december, 0);
  const run = prior => acquisitionRollout([second, first], { reserveBudgetUsd: 6970 }, prior);
  for (const omitted of [null, undefined]) {
    assert.deepEqual(run(omitted).blockers, ['observed_month_1_missing_prior_paying']);
  }
  assert.deepEqual(run(1000).blockers, [
    'observed_month_1_acquisition_reserve', 'observed_month_1_base_margin', 'observed_month_1_stress_margin',
  ]);
  assert.deepEqual(run(0), { rolloutPass: true, blockers: [] });
  for (const bad of [-1, '1000', 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => run(bad), /previous paid household count/);
  }
  const inconsistent = [acquisitionMonth(november, 0, { paying: 999 }), acquisitionMonth(december, 0)];
  assert.deepEqual(acquisitionRollout(inconsistent, {}, 998).blockers,
    ['observed_month_1_starts_below_growth', 'observed_month_2_starts_below_growth']);
});

test('net paid growth and a month without starts leave the modeled acquisition floors in place', () => {
  const initial = acquisitionMonth(november, 600, { paying: 600 });
  const growth = acquisitionMonth(december, 400);
  assert.deepEqual(acquisitionRollout([initial, growth], { reserveBudgetUsd: 6970 }, 0), { rolloutPass: true, blockers: [] });
  const stable = [acquisitionMonth(november, 0), acquisitionMonth(december, 0)];
  assert.deepEqual(acquisitionRollout(stable, { reserveBudgetUsd: 6970 }), { rolloutPass: true, blockers: [] });
});

test('reserve counts annual paid time and rounds cumulative replacement starts once', () => {
  const earlier = acquisitionMonth(november, 0, { annual: 750 });
  const full = acquisitionMonth(december, 1, { annual: 750 });
  const partial = acquisitionMonth(december, 1, { annual: 750, missingSeconds: 1 });
  // At full time the two future months need two replacement starts. A
  // shortfall of one paid second rounds the cumulative count up to three.
  assert.equal(acquisitionRollout([earlier, full], { reserveBudgetUsd: 6975 }).rolloutPass, true);
  assert.deepEqual(acquisitionRollout([earlier, partial], { reserveBudgetUsd: 6975 }).blockers,
    ['observed_month_2_acquisition_reserve']);
  assert.equal(acquisitionRollout([earlier, partial], { reserveBudgetUsd: 6977.50 }).rolloutPass, true);
  assert.deepEqual(acquisitionRollout([earlier, partial], { additionalPaidStarts: 4, reserveBudgetUsd: 6980 }).blockers,
    ['observed_month_2_acquisition_reserve']);
  assert.equal(acquisitionRollout([earlier, partial], { additionalPaidStarts: 4, reserveBudgetUsd: 6987.50 }).rolloutPass, true);
});

test('the higher of observed and planned replacements is funded alongside other committed starts', () => {
  const first = acquisitionMonth(november, 0);
  const plan = { monthlyReplacementPct: 8, additionalPaidStarts: 20, reserveBudgetUsd: 7420 };
  for (const starts of [0, 50, 80]) {
    assert.deepEqual(acquisitionRollout([first, acquisitionMonth(december, starts)], plan),
      { rolloutPass: true, blockers: [] });
  }
  const higher = [first, acquisitionMonth(december, 100)];
  // 200 observed replacements still need the 20 other starts at $2.50 apiece.
  assert.deepEqual(acquisitionRollout(higher, { ...plan, reserveBudgetUsd: 7470 }).blockers,
    ['observed_month_2_acquisition_reserve']);
  assert.deepEqual(acquisitionRollout(higher, { ...plan, reserveBudgetUsd: 7519.99 }).blockers,
    ['observed_month_2_acquisition_reserve']);
  assert.equal(acquisitionRollout(higher, { ...plan, reserveBudgetUsd: 7520 }).rolloutPass, true);
  assert.ok(acquisitionRollout([first, acquisitionMonth(december, 0)], { ...plan, reserveBudgetUsd: 7419.99 })
    .blockers.includes('forecast_launch_reserve'));
});

test('partial service earns less revenue while the projected cost of each replacement stays whole', () => {
  const earlier = acquisitionMonth(november, 0);
  const full = acquisitionMonth(december, 400);
  const partial = acquisitionMonth(december, 400, { missingSeconds: 1000 * 6 * secondsPerDay });
  assert.equal(acquisitionRollout([earlier, full]).rolloutPass, true);
  assert.deepEqual(acquisitionRollout([earlier, partial]).blockers,
    ['observed_month_2_base_margin', 'observed_month_2_stress_margin']);
});

test('a later month without paid time cannot support an acquisition comparison', () => {
  const later = acquisitionMonth(december, 1);
  later.grossCents = 0;
  later.revenueByCadence.monthly = { households: later.payingHouseholds, grossCents: 0, terms: [] };
  const actuals = { source: 'reconciled', plan: pilotPlan, months: [acquisitionMonth(november, 0), later] };
  assert.deepEqual(checkPricingRollout({ forecast: acquisitionForecast(), actuals }, day).blockers,
    ['actuals_month_2_inconsistent_cadence_service', 'actuals_month_2_zero_gross']);
});

function annualCashActuals(earlierCash, laterCash) {
  return { source: 'reconciled', plan: pilotPlan, months: [
    { ...acquisitionMonth(november, 0, { annual: 1000 }), cash: earlierCash },
    { ...acquisitionMonth(december, 0, { annual: 1000 }), cash: laterCash },
  ] };
}

test('expansion requires reconciled cash totals for both months while margin reporting accepts missing cash', () => {
  const actuals = annualCashActuals({ receivedCents: 0, paidCents: 0 }, { receivedCents: 0, paidCents: null });
  delete actuals.months[0].cash;
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  assert.deepEqual(evaluatePricingActuals(actuals, day).months.map(month => month.netCashMovementCents), [null, null]);
  const reviewed = acquisitionForecast();
  const run = () => checkPricingRollout({ forecast: reviewed, actuals }, day);
  assert.deepEqual(run().blockers, ['observed_month_1_missing_cash_totals', 'observed_month_2_missing_cash_totals']);
  actuals.months[0].cash = { receivedCents: 0, paidCents: 0 };
  assert.deepEqual(run().blockers, ['observed_month_2_missing_cash_totals']);
  actuals.months[1].cash.paidCents = 0;
  assert.deepEqual(run(), { rolloutPass: true, blockers: [] });
});

test('two individually funded months can draw more than the reserve together', () => {
  const draw = { receivedCents: 0, paidCents: 400000 };
  const actuals = annualCashActuals(draw, draw);
  const run = reserveBudgetUsd => checkPricingRollout({ forecast: acquisitionForecast({ reserveBudgetUsd }), actuals }, day);
  assert.ok(evaluatePricingActuals(actuals, day).months.every(month => Number(month.operatingMarginPct) > 70));
  for (const reserve of [6970, 7999.99, 7999.9999]) {
    assert.deepEqual(run(reserve).blockers, ['observed_cash_draw_exceeds_reserve']);
  }
  assert.deepEqual(run(8000), { rolloutPass: true, blockers: [] });
});

test('a payout in either month cannot mask an unfunded draw in the other month', () => {
  const payout = { receivedCents: 1200000, paidCents: 0 };
  for (const payoutMonth of [0, 1]) {
    const actualsFor = paidCents => {
      const draw = { receivedCents: 0, paidCents };
      return payoutMonth === 0 ? annualCashActuals(payout, draw) : annualCashActuals(draw, payout);
    };
    const reviewed = acquisitionForecast({ reserveBudgetUsd: 6970 });
    assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals: actualsFor(697000) }, day),
      { rolloutPass: true, blockers: [] });
    const actuals = actualsFor(697001);
    actuals.months[1 - payoutMonth].creditsCents = 400000;
    assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
    assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals }, day).blockers,
      ['observed_cash_draw_exceeds_reserve']);
  }
});

test('a late payout cannot offset early bills, and adjacent days share a cash reserve', () => {
  const firstCash = { receivedCents: 800000, paidCents: 800000 };
  const empty = { receivedCents: 0, paidCents: 0 };
  const paid = day => ({ day, receivedCents: 0, paidCents: 400000 });
  const received = day => ({ day, receivedCents: 800000, paidCents: 0 });
  const run = (one, two = empty, reserveBudgetUsd = 6970) => {
    const actuals = annualCashActuals(one, two);
    const report = evaluatePricingActuals(actuals, day);
    assert.equal(report.actualsPass, true);
    const check = checkPricingRollout({ forecast: acquisitionForecast({ reserveBudgetUsd }), actuals }, day);
    return [report.peakCashDrawCents, check.blockers];
  };
  const over = [800000, ['observed_cash_draw_exceeds_reserve']];
  assert.deepEqual(run(firstCash), over);
  assert.deepEqual(run({ ...firstCash, daily: [paid(1), paid(2), received(30)] }), over);
  assert.deepEqual(run({ ...firstCash, daily: [{ day: 1, ...firstCash }] }), over);
  assert.deepEqual(run({ ...firstCash, daily: [paid(1), received(2), paid(3)] }), [400000, []]);
  const boundary = { receivedCents: 800000, paidCents: 400000 };
  const early = { ...boundary, daily: [received(1), paid(30)] };
  const later = { ...boundary, daily: [paid(1), received(31)] };
  assert.deepEqual(run(early, later), over);
  assert.deepEqual(run(early, later, 7999.9999), over);
  assert.deepEqual(run(early, later, 8000), [800000, []]);
  // Unknown timing must cover an outflow after one month's receipts and
  // a second payment before the next month's receipts.
  assert.deepEqual(run(boundary, boundary), over);
  assert.deepEqual(run({ ...boundary, daily: [{ day: 30, ...boundary }] }, later), over);
  assert.equal(evaluatePricingActuals({ source: 'reconciled', plan, months: [november] }, day).peakCashDrawCents, null);
});

test('cash schedules must reconcile, stay inside the UTC month, and contain only dated daily totals', () => {
  const row = { day: 1, receivedCents: 5, paidCents: 2 };
  const next = { ...row, day: 30 };
  const cash = { receivedCents: 10, paidCents: 4 };
  const run = daily => score({ ...november, cash: { ...cash, daily } }, december);
  assert.equal(run([row, next]).actualsPass, true);
  for (const daily of [{}, [], [row], [row, row], [next, row], [null], [row, { ...next, PRIVATE: 1 }],
    ...[0, -1, 1.5, 31, '30'].map(day => [row, { ...next, day }]),
    ...[null, -1, 1.1, '2', 1000000000001].map(paidCents => [row, { ...next, paidCents }])]) {
    assert.throws(() => run(daily), /cash totals/);
  }
});

test('one lost second in a ten-payer pilot is not a lost household-month', () => {
  const reviewed = forecast({ ...pilotScenario, households: 100, paying: 10, fixedUsd: 6, reserveBudgetUsd: 99.70 });
  for (const missingSeconds of [0, 1, 120]) {
    const actuals = actualPair({ paying: 10, fixedCents: 600, annual: 7, missingSeconds });
    assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
    assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals }, day), { rolloutPass: true, blockers: [] });
  }
});

test('reconciles observed invoices, provider use and service costs without exposing private amounts', () => {
  const run = (mutate, changes = {}) => {
    const actuals = actualPair();
    mutate(actuals.months[0]);
    assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
    return checkPricingRollout({ forecast: forecast({ ...pilotScenario, ...changes }), actuals }, day);
  };
  for (const [change, code, adjust] of [
    [m => { delete m.providerUsage; }, 'missing_provider_usage'],
    [m => { m.providerUsage.bankCents = null; }, 'missing_provider_usage'],
    [m => { m.providerUsage.billedLogins = 201; }, 'provider_volume'],
    [m => { m.providerUsage.billedCalls = 51; }, 'provider_volume'],
    [m => { m.providerUsage.bankCents = m.providerCents = 12400; }, 'provider_cost'],
    [m => { m.providerCents++; }, 'provider_cost'],
    [m => { m.overheadCents++; }, 'operating_cost', { fixedUsd: 20 }],
  ]) {
    assert.deepEqual(run(change, adjust), { rolloutPass: false, blockers: ['observed_month_1_' + code] });
  }
  const highCost = actualPair({ loginCents: 60 });
  assert.deepEqual(checkPricingRollout({ forecast: forecast(pilotScenario), actuals: highCost }, day).blockers,
    ['observed_month_1_provider_cost', 'observed_month_2_provider_cost']);
  const bankMinimum = m => { m.providerUsage.bankCents = m.providerCents = 9000; };
  assert.equal(run(bankMinimum, { minimumUsd: 90 }).rolloutPass, true);
  assert.deepEqual(run(m => { m.providerUsage.bankCents = m.providerCents = 9001; },
    { minimumUsd: 90 }).blockers, ['observed_month_1_provider_cost']);
  for (const invalid of [null, {}, { bankCents: 9001 }, { billedLogins: -1 }, { billedCalls: 0.5 }, { PRIVATE: 1 }]) {
    const actuals = actualPair();
    const first = actuals.months[0];
    first.providerUsage = invalid && Object.keys(invalid).length ? { ...first.providerUsage, ...invalid } : invalid;
    assert.throws(() => evaluatePricingActuals(actuals, day), /whole billed login/);
  }
});

test('a reconciled combined service total cannot hide free-tier losses at a lower paid share', () => {
  const reviewed = forecast({ ...pilotScenario, households: 500, paying: 50, annualPct: 100, iosAnnualPct: 0,
    iosFeePct: 15, fixedUsd: 6, freeServiceUsd: 0.01, paidServiceUsd: 1.19, reserveBudgetUsd: 600 });
  const actuals = actualPair({ households: 100, paying: 50, annual: 50, fee: 15, fixedCents: 600,
    freeCents: 2750, paidCents: 3250 });
  for (const month of actuals.months) {
    assert.equal(month.serviceCents, 6000);
    month.cash = { receivedCents: 0, paidCents: 10800 };
  }
  const report = evaluatePricingActuals(actuals, day);
  assert.equal(report.actualsPass, true);
  assert.deepEqual(report.months.map(month => month.marginBeforeCreditsPct), ['29.43', '31.12']);
  const estimated = checkEconomics(reviewed.scenario, reviewed.evidence, day);
  assert.equal(estimated.economicsPass, true);
  assert.equal(estimated.base.profitUsd.toFixed(2), '48.80');
  assert.equal(estimated.base.breakEvenPaying, 10);
  assert.equal(estimated.base.launchReserveUsd, 542);
  assert.deepEqual(checkPricingRollout({ forecast: reviewed, actuals }, day), {
    rolloutPass: false, blockers: ['observed_month_1_free_service_cost', 'observed_month_2_free_service_cost'],
  });
  const corrected = forecast({ ...reviewed.scenario, freeServiceUsd: 0.55, paidServiceUsd: 0.65 });
  const repriced = checkEconomics(corrected.scenario, corrected.evidence, day);
  assert.equal(repriced.economicsPass, false);
  assert.equal(repriced.base.profitUsd.toFixed(2), '-167.20');
  assert.equal(repriced.stress.profitUsd.toFixed(2), '-189.89');
  assert.equal(repriced.base.breakEvenPaying, 124);
  assert.equal(repriced.base.launchReserveUsd, 1190);
});

test('standalone books remain readable while expansion requires reconciled service allocations', () => {
  const run = change => {
    const actuals = actualPair();
    change(actuals.months[0]);
    const report = evaluatePricingActuals(actuals, day);
    assert.equal(report.actualsPass, true);
    assert.equal(report.months[0].serviceCents, 5100);
    assert.equal(report.months[0].totalCostCents, evaluatePricingActuals(actualPair(), day).months[0].totalCostCents);
    return checkPricingRollout({ forecast: forecast(pilotScenario), actuals }, day).blockers;
  };
  assert.deepEqual(run(month => { delete month.serviceByCohort; }), ['observed_month_1_missing_service_cohort_costs']);
  for (const key of ['freeCents', 'paidCents']) {
    assert.deepEqual(run(month => { month.serviceByCohort[key] = null; }),
      ['observed_month_1_missing_service_cohort_costs']);
  }
  assert.deepEqual(run(month => { month.serviceByCohort.freeCents--; }), ['observed_month_1_unallocated_service_cost']);
  for (const invalid of [null, [], {}, { freeCents: 3600 }, { freeCents: -1, paidCents: 1500 },
    { freeCents: 3600.5, paidCents: 1500 }, { freeCents: '3600', paidCents: 1500 },
    { freeCents: 3600, paidCents: 1500, PRIVATE: true }]) {
    assert.throws(() => run(month => { month.serviceByCohort = invalid; }), /free and paid service costs/);
  }
  assert.throws(() => run(month => { month.serviceByCohort.freeCents++; }), /cannot exceed the monthly service total/);
  assert.throws(() => run(month => { month.serviceByCohort = { freeCents: 5101, paidCents: null }; }),
    /cannot exceed the monthly service total/);
});

test('a zero allocation for an empty cohort is valid but cannot verify a newly planned free cohort', () => {
  const actuals = actualPair({ households: 100, paying: 100, fee: 15, fixedCents: 600 });
  const reviewed = forecast({ ...pilotScenario, households: 100, paying: 100, fixedUsd: 6, reserveBudgetUsd: 1000 });
  const run = () => checkPricingRollout({ forecast: reviewed, actuals }, day).blockers;
  assert.deepEqual(run(), []);
  const growing = forecast({ ...reviewed.scenario, households: 500 });
  assert.deepEqual(checkPricingRollout({ forecast: growing, actuals }, day).blockers,
    ['observed_month_1_missing_free_service_cohort', 'observed_month_2_missing_free_service_cohort']);
  const first = actuals.months[0];
  first.serviceByCohort.freeCents = null;
  assert.deepEqual(run(), ['observed_month_1_missing_service_cohort_costs']);
  first.serviceByCohort = { freeCents: 1, paidCents: 1499 };
  assert.throws(run, /confirmed empty cohort/);
  const noPaying = actualPair();
  noPaying.months[0].payingHouseholds = 0;
  assert.throws(() => evaluatePricingActuals(noPaying, day), /confirmed empty cohort/);
});

test('cohort rates must cover whole cents exactly before they can be scaled', () => {
  const run = (freeCents, paidCents, rates = {}) => checkPricingRollout({
    forecast: forecast({ ...pilotScenario, households: 100, paying: 10, fixedUsd: 6, reserveBudgetUsd: 150,
      freeServiceUsd: 0.0401, paidServiceUsd: 0.1501, ...rates }),
    actuals: actualPair({ households: 20, paying: 10, fixedCents: 600, freeCents, paidCents },
      { households: 20, paying: 10, fixedCents: 600, freeCents: 40, paidCents: 150 }),
  }, day).blockers;
  // Modeled totals are 40.1 and 150.1 cents at the actual household counts.
  assert.deepEqual(run(40, 150), []);
  assert.deepEqual(run(41, 150), ['observed_month_1_free_service_cost']);
  assert.deepEqual(run(40, 151), ['observed_month_1_paid_service_cost']);
  assert.deepEqual(run(41, 151, { freeServiceUsd: 0.041, paidServiceUsd: 0.151 }), []);
});

test('partial months pay full bank costs even when planned sales are below observed headcount', () => {
  const pilot = forecast({ includedItems: 2, monthlyBillableItemsCap: 2, paying: 1000, includedCalls: 1,
    monthlyBillableCallsCap: 1, reserveBudgetUsd: 9970 });
  const actuals = actualPair({ paying: 200, households: 1000, missingSeconds: 200 * 15 * secondsPerDay,
    fee: 15, losses: 0 }, {});
  const report = evaluatePricingActuals(actuals, day);
  assert.equal(report.actualsPass, true);
  assert.equal(report.months[0].adoptionPct, '20.00');
  assert.equal(report.months[0].paidServicePct, '10.00');
  assert.deepEqual(checkPricingRollout({ forecast: pilot, actuals }, day).blockers,
    ['observed_month_1_base_margin', 'observed_month_1_stress_margin']);
  // Charging a partial month to every observed payer costs more than
  // serving only those who earned the equivalent of full monthly revenue.
  actuals.months[0] = closedMonth(november, { paying: 1000, missingSeconds: 35 * 30 * secondsPerDay });
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: pilot, actuals }, day).blockers, ['observed_month_1_stress_margin']);
});

test('the combined CLI requires original private inputs and only prints the decision and fixed codes', () => {
  const today = new Date();
  const actuals = JSON.parse(cli('--example').stdout);
  actuals.plan = plan;
  actuals.source = 'reconciled';
  actuals.months = actuals.months.map(({ period }) =>
    closedMonth({ period, reconciledOn: today.toISOString().slice(0, 10) }, { selected: plan, loginCents: 25 }));
  const input = { forecast: forecast({ itemUsd: 0.25 }, today), actuals };
  const result = cli('--check-rollout', JSON.stringify(input));
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { rolloutPass: true, blockers: [] });
  const costs = actuals.months[0].serviceByCohort;
  costs.freeCents++;
  costs.paidCents--;
  const overRate = cli('--check-rollout', JSON.stringify(input));
  assert.equal(overRate.status, 1);
  assert.deepEqual(JSON.parse(overRate.stdout), { rolloutPass: false, blockers: ['observed_month_1_free_service_cost'] });
  costs.freeCents--;
  costs.paidCents++;
  costs.freeCents = 'PRIVATE_COST';
  const invalidCost = cli('--check-rollout', JSON.stringify(input));
  assert.equal(invalidCost.status, 2);
  assert.equal(invalidCost.stdout, '');
  assert.doesNotMatch(invalidCost.stderr, /PRIVATE_COST/);
  costs.freeCents = actuals.months[0].serviceCents - costs.paidCents;
  actuals.months[0].plan = twoLoginPlan;
  const mismatch = cli('--check-rollout', JSON.stringify(input));
  assert.equal(mismatch.status, 1);
  assert.deepEqual(JSON.parse(mismatch.stdout), { rolloutPass: false, blockers: ['actuals_month_1_plan_mismatch'] });
  for (const invalid of [{ ...input, forecast: { economicsPass: true } }, { ...input, PRIVATE: true },
    { ...input, actuals: { actualsPass: true } }, { ...input, forecast: { ...input.forecast, PRIVATE: true } }]) {
    const rejected = cli('--check-rollout', JSON.stringify(invalid));
    assert.equal(rejected.status, 2);
    assert.doesNotMatch(rejected.stdout + rejected.stderr, /PRIVATE/);
  }
});

test('both CLI checks hold on annual prepayments and reject the old input form', () => {
  const now = new Date();
  const actuals = JSON.parse(cli('--example').stdout);
  const today = now.toISOString().slice(0, 10);
  actuals.plan = twoLoginPlan;
  actuals.source = 'reconciled';
  // Even for February, 101 monthly payers would allow more than $499.90.
  actuals.months = actuals.months.map(({ period }) => annualPilotMonth(period, today, 101));
  const reviewed = forecast({ paying: 1000, includedItems: 2, monthlyBillableItemsCap: 2, itemUsd: 0.38, reserveBudgetUsd: 10210 }, now);
  const checks = [
    { mode: '--check', payload: actuals, decision: 'actualsPass', prefix: '' },
    { mode: '--check-rollout', payload: { forecast: reviewed, actuals }, decision: 'rolloutPass', prefix: 'actuals_' },
  ];
  for (const { mode, payload, decision, prefix } of checks) {
    const result = cli(mode, JSON.stringify(payload));
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout), { [decision]: false, blockers: [
      prefix + 'month_1_gross_above_plan_ceiling', prefix + 'month_2_gross_above_plan_ceiling',
    ] });
  }
  for (const month of actuals.months) {
    const annual = month.revenueByCadence.annual;
    annual.serviceSeconds = annual.terms[0].serviceSeconds;
    delete annual.terms;
  }
  for (const { mode, payload } of checks) {
    const result = cli(mode, JSON.stringify(payload));
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
  }
});

test('CLI refuses its example and limits check output to a decision and blocker codes', () => {
  const printed = cli('--example');
  assert.equal(printed.status, 0);
  const held = cli('--check', printed.stdout);
  assert.equal(held.status, 1);
  assert.deepEqual(JSON.parse(held.stdout), {
    actualsPass: false, blockers: ['illustrative_data', 'plan_unconfirmed',
      'month_1_unreconciled', 'month_1_plan_unconfirmed', 'month_1_missing_totals',
      'month_2_unreconciled', 'month_2_plan_unconfirmed', 'month_2_missing_totals'],
  });
  const starter = JSON.parse(printed.stdout);
  for (const month of starter.months) {
    const blank = { households: null, grossCents: null, terms: null };
    assert.deepEqual(month.revenueByCadence, { monthly: blank, annual: blank });
    assert.deepEqual(month.serviceByCohort, { freeCents: null, paidCents: null });
    assert.deepEqual(month.cash, { receivedCents: null, paidCents: null, daily: null });
    assert.equal(starter.priorPayingHouseholds, null);
  }
  starter.source = 'reconciled';
  const today = new Date().toISOString().slice(0, 10);
  for (const month of starter.months) month.reconciledOn = today;
  const changedLabels = cli('--check', JSON.stringify(starter));
  assert.equal(changedLabels.status, 1);
  assert.deepEqual(JSON.parse(changedLabels.stdout), {
    actualsPass: false, blockers: ['plan_unconfirmed',
      'month_1_plan_unconfirmed', 'month_1_missing_totals', 'month_2_plan_unconfirmed', 'month_2_missing_totals'],
  });
  const privateData = {
    source: 'reconciled', plan,
    months: starter.months.map(({ period }) => withCadence({ ...december, period, reconciledOn: today })),
  };
  const checked = cli('--check', JSON.stringify(privateData));
  assert.equal(checked.status, 0);
  assert.deepEqual(JSON.parse(checked.stdout), { actualsPass: true, blockers: [] });
  const report = cli('--report', JSON.stringify(privateData));
  assert.equal(report.status, 0);
  assert.equal(JSON.parse(report.stdout).months[1].operatingMarginPct, '26.00');
  for (const malformed of ['{"PRIVATE', 'PRIVATE'.repeat(3000), JSON.stringify({ ...privateData, PRIVATE: true }),
    JSON.stringify({ ...privateData, plan: 'PRIVATE' })]) {
    const result = cli('--check', malformed);
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE/);
  }
});

test('the delivered-check cohort needs the opening reserve and two billed attempts even if no one retries', () => {
  const selected = 'connect-us-499-4999-2-logins-1-check-v1';
  const actuals = actualPair({ selected, loginCents: 9 });
  const proposed = forecast({ ...pilotScenario, itemUsd: 0.09, monthlyBillableCallsCap: 2,
    reserveBudgetUsd: 20000, unsettledItemCap: 2000 });
  const check = () => checkPricingRollout({ forecast: proposed, actuals }, day);
  assert.ok(check().blockers.includes('forecast_opening_assumptions_unverified'));
  proposed.opening = { minimumPaidServiceDays: 28, otherUnsettledItems: 0 };
  proposed.evidence.reviewedScenario = scenarioId(proposed.scenario, proposed.opening);
  assert.deepEqual(check().blockers, ['actuals_month_1_term_evidence_required', 'actuals_month_2_term_evidence_required']);
  for (const month of actuals.months) {
    const start = new Date(month.period + '-01T00:00:00Z');
    const end = new Date(start);
    end.setUTCMonth(end.getUTCMonth() + 1);
    month.termEvidence = { version: 1, groups: [{
      households: month.payingHouseholds, terms: [paidTerm('monthly', start.toISOString(), end.toISOString())],
    }] };
  }
  assert.deepEqual(check().blockers, ['actuals_month_1_paid_coverage_required', 'actuals_month_2_paid_coverage_required']);
  for (const month of actuals.months) {
    const [group] = month.termEvidence.groups;
    const previousStart = new Date(group.terms[0].startsAt);
    previousStart.setUTCMonth(previousStart.getUTCMonth() - 1);
    group.terms.unshift(paidTerm('monthly', previousStart.toISOString(), group.terms[0].startsAt));
    month.termEvidence.version = 2;
  }
  assert.deepEqual(check().blockers, ['actuals_prior_closing_paying_required']);
  actuals.priorClosingPayingHouseholds = actuals.months[0].payingHouseholds;
  assert.deepEqual(check(), { rolloutPass: true, blockers: [] });
  actuals.priorClosingPayingHouseholds--;
  assert.deepEqual(check().blockers, ['actuals_month_1_opening_paying_mismatch']);
  actuals.priorClosingPayingHouseholds++;
  actuals.months[1].paidStarts = 1;
  assert.deepEqual(check().blockers, ['actuals_month_2_paid_starts_mismatch']);
  actuals.months[1].termEvidence.groups[0].terms.shift();
  actuals.months[1].paidStarts = actuals.months[1].payingHouseholds;
  assert.deepEqual(check().blockers, ['actuals_month_2_opening_paying_mismatch']);
  actuals.months[1].termEvidence.groups[0].terms.unshift(actuals.months[0].termEvidence.groups[0].terms[1]);
  actuals.months[1].paidStarts = 0;
  proposed.scenario.monthlyBillableCallsCap = 1;
  proposed.evidence.reviewedScenario = scenarioId(proposed.scenario, proposed.opening);
  assert.ok(check().blockers.includes('forecast_plan_mismatch'));
});

test('an intramonth replacement cohort increases observed Connect acquisition reserve', () => {
  const oct1 = '2026-10-01T00:00:00Z';
  const oct16 = '2026-10-16T00:00:00Z';
  const nov1 = '2026-11-01T00:00:00Z';
  const nov16 = '2026-11-16T00:00:00Z';
  const dec1 = '2026-12-01T00:00:00Z';
  const dec16 = '2026-12-16T00:00:00Z';
  const jan1 = '2027-01-01T00:00:00Z';
  const jan16 = '2027-01-16T00:00:00Z';
  const group = (households, dates) => ({ households,
    terms: dates.slice(1).map((end, index) => paidTerm('monthly', dates[index], end)) });
  const month = (period, reconciledOn, groups, paidStarts) => {
    const termEvidence = { version: 2, groups };
    const proof = reconcilePaidTerms(termEvidence, period, { monthly: 499n, annual: 4999n });
    const { payingHouseholds } = proof;
    const grossCents = proof.cadences.monthly.grossCents;
    return { period, plan: connectPilotCode, reconciledOn, households: 10000, payingHouseholds, paidStarts,
      grossCents, storeFeesCents: Math.round(grossCents / 10), lossesCents: 0, providerCents: payingHouseholds * 9,
      acquisitionCents: paidStarts * 250, serviceCents: payingHouseholds * 10, overheadCents: 5000,
      providerUsage: { billedLogins: payingHouseholds, billedCalls: 0, bankCents: payingHouseholds * 9 },
      serviceByCohort: { freeCents: 0, paidCents: payingHouseholds * 10 },
      cash: { receivedCents: grossCents, paidCents: payingHouseholds * 19 + 5000 + paidStarts * 250 },
      termEvidence, revenueByCadence: proof.cadences };
  };
  const older = month('2026-11', '2026-12-03', [group(600, [oct1, nov1, dec1]), group(200, [oct16, nov16, dec16])], 0);
  const newer = month('2026-12', '2027-01-03', [group(600, [nov1, dec1, jan1]), group(200, [nov16, dec16]),
    group(200, [dec16, jan16])], 200);
  const actuals = { source: 'reconciled', plan: connectPilotCode, priorClosingPayingHouseholds: 800, months: [newer, older] };
  const observations = evaluatePricingActuals(actuals, day);
  assert.deepEqual(observations.months.map(month => [month.payingHouseholds, month.paidCoverage]), [
    [800, { openingHouseholds: 800, closingHouseholds: 800, starts: 0 }],
    [1000, { openingHouseholds: 800, closingHouseholds: 800, starts: 200 }],
  ]);
  const opening = { minimumPaidServiceDays: 28, otherUnsettledItems: 0 };
  const review = (reserveBudgetUsd, input = actuals) => {
    const proposed = forecast({ ...example, ...connectPilot, annualPct: 0, iosFeePct: 15, unsettledItemCap: 2000,
      itemUsd: 0.09, fixedUsd: 100, acquisitionUsd: 2.5, reserveBudgetUsd }, day);
    proposed.opening = opening;
    proposed.evidence.reviewedScenario = scenarioId(proposed.scenario, opening);
    return checkPricingRollout({ forecast: proposed, actuals: input }, day);
  };
  assert.deepEqual(review(5890).blockers, ['observed_month_2_acquisition_reserve']);
  assert.deepEqual(review(7139.99).blockers, ['observed_month_2_acquisition_reserve']);
  assert.deepEqual(review(7140), { rolloutPass: true, blockers: [] });

  const growth = month('2026-12', '2027-01-03', [group(600, [nov1, dec1, jan1]), group(200, [nov16, dec16, jan16]),
    group(200, [dec16, jan16])], 200);
  assert.deepEqual(review(5890, { ...actuals, months: [older, growth] }), { rolloutPass: true, blockers: [] });
});
