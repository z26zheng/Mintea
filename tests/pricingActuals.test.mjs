import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkPricingRollout, evaluatePricingActuals } from '../scripts/pricing-actuals.mjs';
import { checkEconomics, reviewExample, scenarioId } from '../scripts/pricing/decision.mjs';
import { example } from '../scripts/pricing/households.mjs';

const day = new Date('2027-01-07T01:00:00Z');
const twoLoginPlan = 'connect-us-499-4999-2-logins-2-calls';
const plan = 'connect-us-499-4999-3-logins-2-calls';
const secondsPerDay = 86400;
const noService = Object.freeze({ households: 0, serviceSeconds: 0, grossCents: 0 });

function daysInMonth(period) {
  const [year, month] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function withCadence(month, name = 'monthly', serviceSeconds = month.payingHouseholds * daysInMonth(month.period) * secondsPerDay) {
  return {
    ...month,
    revenueByCadence: {
      monthly: noService,
      annual: noService,
      [name]: { households: month.payingHouseholds, serviceSeconds, grossCents: month.grossCents },
    },
  };
}

const november = withCadence({
  period: '2026-11', plan, reconciledOn: '2026-12-06', households: 10000, payingHouseholds: 1000,
  grossCents: 500000, storeFeesCents: 125000, lossesCents: 7500, providerCents: 100000,
  acquisitionCents: 12500, serviceCents: 25000, overheadCents: 100000,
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
  assert.equal(result.months[0].totalCostCents, 370000);
  assert.equal(result.months[0].operatingResultCents, 130000);
  assert.equal(result.months[0].operatingMarginPct, '26.00');
  assert.equal(result.months[0].netCashMovementCents, null);
  assert.equal(result.months[1].adoptionPct, '11.00');
  assert.equal(result.months[1].netCashMovementCents, -120000);
  assert.equal(result.months[1].operatingResultCents, 130000);
});

test('each month must reach the exact margin independently', () => {
  const edge = { ...november, overheadCents: 130000 };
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
    ...[{ serviceSeconds: -1 }, { serviceSeconds: 1.5 }, { serviceSeconds: Number.MAX_SAFE_INTEGER + 1 },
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
  for (const key of ['households', 'serviceSeconds', 'grossCents']) {
    const incompleteCadence = score({ ...november, revenueByCadence: { ...revenueByCadence, annual: {
      ...revenueByCadence.annual, [key]: null,
    } } }, december);
    assert.deepEqual(incompleteCadence.blockers, ['month_1_missing_totals']);
    assert.equal(incompleteCadence.months[0].operatingMarginPct, null);
  }
});

test('reports documented credits separately from the margin needed to expand', () => {
  const result = score({ ...november, overheadCents: 130001, creditsCents: 50000 }, december);
  assert.deepEqual(result.blockers, ['month_1_below_margin']);
  assert.equal(result.months[0].operatingMarginPct, '29.99');
  assert.equal(result.months[0].marginBeforeCreditsPct, '19.99');
  assert.equal(result.months[0].operatingResultCents, 149999);
  assert.equal(score({ ...november, lossesCents: 0, acquisitionCents: 0, creditsCents: 100 }, december).actualsPass, true);
});

test('bounds recognized revenue by service time and price for each cadence', () => {
  const onePayer = {
    ...november, households: 1, payingHouseholds: 1, storeFeesCents: 1, lossesCents: 0,
    providerCents: 1, acquisitionCents: 0, serviceCents: 1, overheadCents: 1,
  };
  const february = { ...onePayer, period: '2027-02', reconciledOn: '2027-03-05', grossCents: 499 };
  const march = { ...onePayer, period: '2027-03', reconciledOn: '2027-04-05', grossCents: 553 };
  const aprilReview = (...months) => evaluatePricingActuals({
    source: 'reconciled', plan, months,
  }, new Date('2027-04-05T01:00:00Z'));
  const monthly = month => withCadence(month);
  const annual = month => withCadence(month, 'annual');
  assert.equal(aprilReview(monthly(february), monthly(march)).actualsPass, true);
  const partial = withCadence({ ...march, grossCents: 8 }, 'monthly', 10 * 3600);
  assert.equal(aprilReview(monthly(february), partial).actualsPass, true);
  assert.deepEqual(aprilReview(monthly(february), withCadence({ ...march, grossCents: 9 }, 'monthly', 10 * 3600)).blockers,
    ['month_2_gross_above_plan_ceiling']);
  const threePaying = { ...march, households: 3, payingHouseholds: 3, grossCents: 24 };
  const theirService = 30 * 3600;
  // Three individually rounded eight-cent subtotals can exceed aggregate rounding.
  assert.equal(aprilReview(monthly(february), withCadence(threePaying, 'monthly', theirService)).actualsPass, true);
  assert.deepEqual(aprilReview(monthly(february), withCadence({ ...threePaying, grossCents: 26 }, 'monthly', theirService)).blockers,
    ['month_2_gross_above_plan_ceiling']);
  const cash = { receivedCents: 4999, paidCents: 4 };
  assert.equal(aprilReview(monthly(february), annual({ ...march, cash, grossCents: 425 })).actualsPass, true);
  assert.deepEqual(aprilReview(monthly(february), annual({ ...march, cash, grossCents: 426 })).blockers,
    ['month_2_gross_above_plan_ceiling']);
  assert.deepEqual(aprilReview(monthly(february), annual({ ...march, cash, grossCents: 4999 })).blockers,
    ['month_2_gross_above_plan_ceiling']);
  assert.deepEqual(aprilReview(monthly({ ...february, grossCents: 500 }), monthly({ ...march, grossCents: 554 })).blockers, [
    'month_1_gross_above_plan_ceiling', 'month_2_gross_above_plan_ceiling',
  ]);
});

test('reconciles cadence cents to total gross and bounds combined service for plan switches', () => {
  const mixed = {
    ...november, payingHouseholds: 1, grossCents: 517,
    storeFeesCents: 1, providerCents: 1, serviceCents: 1, overheadCents: 1, lossesCents: 0, acquisitionCents: 0,
    revenueByCadence: {
      monthly: { households: 1, serviceSeconds: 25.5 * secondsPerDay, grossCents: 455 },
      annual: { households: 1, serviceSeconds: 4.5 * secondsPerDay, grossCents: 62 },
    },
  };
  assert.equal(score(mixed, december).actualsPass, true);
  assert.deepEqual(score({ ...mixed, grossCents: 518 }, december).blockers, ['month_1_gross_cadence_mismatch']);
  const annual = mixed.revenueByCadence.annual;
  for (const change of [{ serviceSeconds: annual.serviceSeconds + 1 }, { households: 2 }, { serviceSeconds: 0 }]) {
    const over = { ...mixed, revenueByCadence: { ...mixed.revenueByCadence, annual: { ...annual, ...change } } };
    assert.deepEqual(score(over, december).blockers, ['month_1_inconsistent_cadence_service']);
  }
  assert.deepEqual(score({ ...mixed, payingHouseholds: 3 }, december).blockers, ['month_1_inconsistent_cadence_service']);
  const allMonthly = withCadence(mixed);
  const allGrossAssignedMonthly = { ...mixed, revenueByCadence: { ...mixed.revenueByCadence,
    monthly: { ...mixed.revenueByCadence.monthly, grossCents: 517 }, annual: { ...annual, grossCents: 0 },
  } };
  assert.equal(score(allMonthly, december).actualsPass, true);
  assert.deepEqual(score(allGrossAssignedMonthly, december).blockers, ['month_1_gross_above_plan_ceiling']);
});

test('preserves second-level bounds when sums exceed safe Number integers', () => {
  const households = 4_000_000_000;
  const serviceSeconds = households * 15 * secondsPerDay;
  const cadence = { households, serviceSeconds, grossCents: 250000 };
  const mixed = { ...november, households, payingHouseholds: households, revenueByCadence: {
    monthly: cadence, annual: cadence,
  } };
  assert.equal(score(mixed, december).actualsPass, true);
  assert.deepEqual(score({ ...mixed, revenueByCadence: {
    monthly: cadence, annual: { ...cadence, serviceSeconds: serviceSeconds + 1 },
  } }, december).blockers, ['month_1_inconsistent_cadence_service']);
});

const script = fileURLToPath(new URL('../scripts/pricing-actuals.mjs', import.meta.url));
const cli = (mode, input) => spawnSync(process.execPath, [script, mode], { input, encoding: 'utf8' });

function forecast(changes = {}, now = day) {
  const scenario = { ...example, paying: 2300, reserveBudgetUsd: 30000, ...changes };
  const evidence = Object.fromEntries(Object.keys(reviewExample).map(key => [key, now.toISOString().slice(0, 10)]));
  evidence.reviewedScenario = scenarioId(scenario);
  return { scenario, evidence };
}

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
  const reviewed = forecast({ paying: 1000, includedItems: 2, monthlyBillableItemsCap: 2, reserveBudgetUsd: 10210 }, now);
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

test('expansion checks every reviewed price and allowance against the reconciled cohort', () => {
  const actuals = { source: 'reconciled', plan, months: [november, december] };
  const two = forecast({ paying: 1000, includedItems: 2, monthlyBillableItemsCap: 2, reserveBudgetUsd: 10210 });
  assert.equal(checkEconomics(two.scenario, two.evidence, day).economicsPass, true);
  assert.equal(evaluatePricingActuals(actuals, day).actualsPass, true);
  assert.deepEqual(checkPricingRollout({ forecast: two, actuals }, day),
    { rolloutPass: false, blockers: ['forecast_plan_mismatch'] });
  assert.deepEqual(checkPricingRollout({ forecast: two, actuals: {
    ...actuals, plan: twoLoginPlan, months: actuals.months.map(month => ({ ...month, plan: twoLoginPlan })),
  } }, day), { rolloutPass: true, blockers: [] });
  assert.deepEqual(checkPricingRollout({ forecast: forecast(), actuals }, day), { rolloutPass: true, blockers: [] });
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

test('the combined CLI requires original private inputs and only prints the decision and fixed codes', () => {
  const today = new Date();
  const actuals = JSON.parse(cli('--example').stdout);
  actuals.plan = plan;
  actuals.source = 'reconciled';
  actuals.months = actuals.months.map(({ period }) => withCadence({ ...december, period, reconciledOn: today.toISOString().slice(0, 10) }));
  const input = { forecast: forecast({}, today), actuals };
  const result = cli('--check-rollout', JSON.stringify(input));
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { rolloutPass: true, blockers: [] });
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
  const reviewed = forecast({ paying: 1000, includedItems: 2, monthlyBillableItemsCap: 2, reserveBudgetUsd: 10210 }, now);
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
  for (const month of actuals.months) delete month.revenueByCadence;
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
    const blank = { households: null, serviceSeconds: null, grossCents: null };
    assert.deepEqual(month.revenueByCadence, { monthly: blank, annual: blank });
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
