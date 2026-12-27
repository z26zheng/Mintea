import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluatePricingActuals } from '../scripts/pricing-actuals.mjs';

const day = new Date('2027-01-07T01:00:00Z');
const twoLoginPlan = 'connect-us-499-4999-2-logins-2-calls';
const plan = 'connect-us-499-4999-3-logins-2-calls';
const november = {
  period: '2026-11', plan, reconciledOn: '2026-12-06', households: 10000, payingHouseholds: 1000,
  grossCents: 500000, storeFeesCents: 125000, lossesCents: 7500, providerCents: 100000,
  acquisitionCents: 12500, serviceCents: 25000, overheadCents: 100000,
};
const december = { ...november, period: '2026-12', reconciledOn: '2027-01-07', payingHouseholds: 1100 };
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
  const noSales = score({
    ...november, grossCents: 0, payingHouseholds: 0,
    cash: { receivedCents: 123456, paidCents: 0 },
  }, december);
  assert.equal(noSales.actualsPass, false);
  assert.deepEqual(noSales.blockers, ['month_1_zero_paying_households', 'month_1_zero_gross']);
  assert.equal(noSales.months[0].operatingMarginPct, null);
});

test('requires both latest closed months and a reconciliation after each closed', () => {
  const october = { ...november, period: '2026-10' };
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
  for (const invalid of [
    noProviderTotal, { ...november, period: '2026-00' }, { ...november, reconciledOn: '2026-11-31' },
    { ...november, grossCents: -1 }, { ...november, grossCents: '500000' },
    { ...november, lossesCents: 1.1 }, { ...november, providerCents: Number.MAX_SAFE_INTEGER },
    { ...november, households: 0 }, { ...november, payingHouseholds: 10001 },
    { ...november, cash: { receivedCents: 1 } }, { ...november, cash: null },
    { ...november, providerCents: -100 }, { ...november, creditsCents: -100 },
    { ...november, creditsCents: null }, { ...november, creditsCents: 100.5 },
  ]) assert.throws(() => score(invalid, december));
  for (const key of ['storeFeesCents', 'providerCents', 'serviceCents', 'overheadCents']) {
    assert.deepEqual(score({ ...november, [key]: 0 }, december).blockers, ['month_1_missing_core_cost']);
  }
  const incomplete = score({ ...november, providerCents: null }, december);
  assert.deepEqual(incomplete.blockers, ['month_1_missing_totals']);
  assert.equal(incomplete.months[0].operatingMarginPct, null);
});

test('reports documented credits separately from the margin needed to expand', () => {
  const result = score({ ...november, overheadCents: 130001, creditsCents: 50000 }, december);
  assert.deepEqual(result.blockers, ['month_1_below_margin']);
  assert.equal(result.months[0].operatingMarginPct, '29.99');
  assert.equal(result.months[0].marginBeforeCreditsPct, '19.99');
  assert.equal(result.months[0].operatingResultCents, 149999);
  assert.equal(score({ ...november, lossesCents: 0, acquisitionCents: 0, creditsCents: 100 }, december).actualsPass, true);
});

test('bounds US Connect revenue per payer while allowing 31-day and partial months', () => {
  assert.deepEqual(score({ ...november, payingHouseholds: 1 }, december).blockers, ['month_1_gross_above_plan_ceiling']);

  const onePayer = {
    ...november, households: 1, payingHouseholds: 1, storeFeesCents: 1, lossesCents: 0,
    providerCents: 1, acquisitionCents: 0, serviceCents: 1, overheadCents: 1,
  };
  const february = { ...onePayer, period: '2027-02', reconciledOn: '2027-03-05', grossCents: 499 };
  const march = { ...onePayer, period: '2027-03', reconciledOn: '2027-04-05', grossCents: 553 };
  const aprilReview = (...months) => evaluatePricingActuals({
    source: 'reconciled', plan, months,
  }, new Date('2027-04-05T01:00:00Z'));
  assert.equal(aprilReview(february, march).actualsPass, true);
  assert.equal(aprilReview(february, { ...march, grossCents: 5 }).actualsPass, true);
  const annual = { cash: { receivedCents: 4999, paidCents: 4 } };
  assert.equal(aprilReview(february, { ...march, ...annual, grossCents: 425 }).actualsPass, true);
  assert.deepEqual(aprilReview(february, { ...march, ...annual, grossCents: 4999 }).blockers, ['month_2_gross_above_plan_ceiling']);
  assert.deepEqual(aprilReview({ ...february, grossCents: 500 }, { ...march, grossCents: 554 }).blockers, [
    'month_1_gross_above_plan_ceiling', 'month_2_gross_above_plan_ceiling',
  ]);
});

const script = fileURLToPath(new URL('../scripts/pricing-actuals.mjs', import.meta.url));
const cli = (mode, input) => spawnSync(process.execPath, [script, mode], { input, encoding: 'utf8' });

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
    months: starter.months.map(({ period }) => ({ ...december, period, reconciledOn: today })),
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
