import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluatePricingActuals } from '../scripts/pricing-actuals.mjs';

const day = new Date('2027-01-07T01:00:00Z');
const november = {
  period: '2026-11', reconciledOn: '2026-12-06', households: 10000, payingHouseholds: 1000,
  grossCents: 500000, storeFeesCents: 125000, lossesCents: 7500, providerCents: 100000,
  acquisitionCents: 12500, serviceCents: 25000, overheadCents: 100000,
};
const december = { ...november, period: '2026-12', reconciledOn: '2027-01-07', payingHouseholds: 1100 };
const score = (...months) => evaluatePricingActuals({ source: 'reconciled', months }, day);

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
  const edge = { ...november, grossCents: 1000000, overheadCents: 530000 };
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
  const boundary = evaluatePricingActuals({ source: 'reconciled', months: [] }, new Date('2027-01-01T00:00:00Z'));
  assert.deepEqual(boundary.expectedPeriods, ['2026-11', '2026-12']);
});

test('requires all cost totals and rejects malformed numbers or dates', () => {
  const { providerCents, ...noProviderTotal } = november;
  for (const invalid of [
    noProviderTotal, { ...november, period: '2026-00' }, { ...november, reconciledOn: '2026-11-31' },
    { ...november, grossCents: -1 }, { ...november, grossCents: '500000' },
    { ...november, lossesCents: 1.1 }, { ...november, providerCents: Number.MAX_SAFE_INTEGER },
    { ...november, households: 0 }, { ...november, payingHouseholds: 10001 },
    { ...november, cash: { receivedCents: 1 } }, { ...november, cash: null },
  ]) assert.throws(() => score(invalid, december));
  const credit = score({ ...november, providerCents: -100 }, december);
  assert.equal(credit.months[0].operatingResultCents, 230100);
});

const script = fileURLToPath(new URL('../scripts/pricing-actuals.mjs', import.meta.url));
const cli = (mode, input) => spawnSync(process.execPath, [script, mode], { input, encoding: 'utf8' });

test('CLI refuses its example and limits check output to a decision and blocker codes', () => {
  const printed = cli('--example');
  assert.equal(printed.status, 0);
  const held = cli('--check', printed.stdout);
  assert.equal(held.status, 1);
  assert.deepEqual(JSON.parse(held.stdout), {
    actualsPass: false, blockers: ['illustrative_data', 'month_1_unreconciled', 'month_2_unreconciled'],
  });
  const privateData = JSON.parse(printed.stdout);
  privateData.source = 'reconciled';
  for (const month of privateData.months) month.reconciledOn = new Date().toISOString().slice(0, 10);
  const checked = cli('--check', JSON.stringify(privateData));
  assert.equal(checked.status, 0);
  assert.deepEqual(JSON.parse(checked.stdout), { actualsPass: true, blockers: [] });
  const report = cli('--report', JSON.stringify(privateData));
  assert.equal(report.status, 0);
  assert.equal(JSON.parse(report.stdout).months[1].operatingMarginPct, '26.00');
  for (const malformed of ['{"PRIVATE', 'PRIVATE'.repeat(3000), JSON.stringify({ ...privateData, PRIVATE: true })]) {
    const result = cli('--check', malformed);
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stderr + result.stdout, /PRIVATE/);
  }
});
