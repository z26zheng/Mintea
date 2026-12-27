import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  blendedChannelExample, channelDownsideExample, compareBlendedChannels, compareChannelDownside, compareWebChannel,
  example, webCostExample,
} from '../scripts/pricing/households.mjs';

const acquisition = { ...example, acquisitionUsd: 2 };
const mix = { ...blendedChannelExample, webCosts: { ...webCostExample, monthlyOverheadUsd: 100 } };
const overrides = changes => ({ ...channelDownsideExample, ...changes });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);

test('the channel downside defaults reproduce the existing forecast and cash model', () => {
  const { assumptions, migrationFeasible, constraints, ...result } = compareChannelDownside(example, mix);
  assert.deepEqual(result, compareBlendedChannels(example, mix));
  assert.equal(assumptions.webAcquisitionUsd, example.acquisitionUsd);
  assert.equal(assumptions.remainingIosAnnualPct, example.iosAnnualPct);
  assert.deepEqual(migrationFeasible, { monthly: true, annual: true });
  assert.equal(constraints.parityHoldsRemainingStoreMixFixed, true);
});

test('moving Play buyers to web can erase a gain while the original store-only cohort remains fixed', () => {
  const base = compareBlendedChannels(example, mix);
  const change = compareChannelDownside(example, mix, overrides({ remainingIosMonthlyPct: 100, remainingIosAnnualPct: 100 }));
  assert.deepEqual(change.store, base.store);
  assert.equal(base.blended.profitChangeUsd.toFixed(2), '75.86');
  assert.equal(change.blended.profitChangeUsd.toFixed(2), '-56.53');
  assert.equal(change.blended.profitUsd, 1015.02);
  assert.equal(change.blended.preservesStoreProfit, false);
  assert.deepEqual(change.migrationFeasible, { monthly: true, annual: true });
  assert.deepEqual(change.downside.noWebSales, base.downside.noWebSales);
  assert.deepEqual(change.downside.halfAdoptionNoWebSales, base.downside.halfAdoptionNoWebSales);
  const lessMigration = { ...mix, monthlyWebPct: 39.99, annualWebPct: 40 };
  const { migrationFeasible } = compareChannelDownside(example, lessMigration, change.assumptions);
  assert.deepEqual(migrationFeasible, { monthly: false, annual: true });
  const noMonthly = compareChannelDownside({ ...example, annualPct: 100 }, lessMigration, change.assumptions);
  assert.equal(noMonthly.migrationFeasible.monthly, null);
});

test('web loss rates apply to web revenue only and use their own heavy-use ceiling', () => {
  const base = compareBlendedChannels(example, mix);
  const result = compareChannelDownside(example, mix, overrides({ webLossesPct: 8, webWorstLossesPct: 12 }));
  const webGross = 150 * 4.49 + 350 * 44.99 / 12;
  near(base.blended.profitUsd - result.blended.profitUsd, webGross * 0.05);
  near(result.blended.reserveUsd - base.blended.reserveUsd, webGross * 0.05);
  assert.equal(result.blended.profitChangeUsd.toFixed(2), '-23.42');
  assert.equal(base.blended.stressCadence, 'annual');
  assert.equal(result.blended.stressCadence, 'annual');
  near(base.blended.stressProfitUsd - result.blended.stressProfitUsd, 500 * 44.99 * 672 / 8785 * 0.09);
  assert.equal(result.blended.stressFundingUsd, base.blended.stressFundingUsd);
  assert.deepEqual(result.store, base.store);
});

test('separate acquisition profiles fund initial buyers and channel-specific replacements once', () => {
  const changes = overrides({ webAcquisitionUsd: 10, webMonthlyReplacementPct: 20, webRetainedMonths: 15 });
  const result = compareChannelDownside(acquisition, mix, changes);
  assert.equal(result.blended.acquisitionUsd, 1050); // $50 amortized in stores and $1,000 for web replacements.
  assert.equal(result.blended.fundedAdditionalStarts, 200);
  assert.equal(result.blended.launchAcquisitionUsd, 8000); // $6,000 initial and $2,000 replacements.
  assert.equal(result.blended.stressFundingUsd, 14270);
  assert.equal(result.store.launchAcquisitionUsd, 2000);
  const withOtherStarts = compareChannelDownside({ ...acquisition, additionalPaidStarts: 2 }, mix, changes);
  assert.equal(withOtherStarts.blended.launchAcquisitionUsd, 8020);
  assert.equal(withOtherStarts.blended.fundedAdditionalStarts, 202);
  assert.equal(withOtherStarts.blended.profitUsd, result.blended.profitUsd);
  assert.equal(compareChannelDownside({ ...acquisition, reserveBudgetUsd: 14269.9999 }, mix, changes).blended.stressReserveCovered, false);
  assert.equal(compareChannelDownside({ ...acquisition, reserveBudgetUsd: 14270 }, mix, changes).blended.stressReserveCovered, true);
});

test('cash tests both adjacent whole-household allocations of fractional shares', () => {
  const plan = { ...acquisition, paying: 3 };
  const changes = overrides({ webAcquisitionUsd: 10, webMonthlyReplacementPct: 20 });
  const result = compareChannelDownside(plan, mix, changes);
  assert.equal(result.blended.launchAcquisitionUsd, 32); // One initial store buyer, two web, one web replacement.
  assert.equal(result.blended.fundedAdditionalStarts, 1);
  const costlyStore = compareChannelDownside({ ...plan, acquisitionUsd: 10 }, mix, overrides({ webAcquisitionUsd: 2 }));
  assert.equal(costlyStore.blended.launchAcquisitionUsd, 22); // Two initial store buyers, one web.
  const zero = compareChannelDownside({ ...plan, paying: 0 }, mix, changes);
  assert.equal(zero.blended.launchAcquisitionUsd, 0);
  assert.equal(zero.blended.acquisitionUsd, 0);
  assert.equal(zero.blended.marginPct, null);
});

test('launch cash pairs each whole-household allocation with its own service and acquisition costs', () => {
  const plan = { ...example, paying: 3, acquisitionUsd: 10 };
  const withWebService = perPayerUsd => ({ ...mix, webCosts: { ...webCostExample, perPayerUsd } });
  const changes = overrides({ webAcquisitionUsd: 1 });
  const storeCostsMore = compareChannelDownside(plan, withWebService(2), changes);
  assert.equal(storeCostsMore.blended.launchAcquisitionUsd, 21); // One web buyer and two store buyers.
  assert.equal(storeCostsMore.blended.fullUsageCostUsd, 1004.97);
  assert.equal(storeCostsMore.blended.launchReserveUsd, 3035.91);
  assert.equal(storeCostsMore.funding.requiredUsd, 3038.91); // Full all-store case still wins.

  const webCostsMore = compareChannelDownside(plan, withWebService(4), changes);
  assert.equal(webCostsMore.blended.launchAcquisitionUsd, 12); // Two web buyers and one store buyer.
  assert.equal(webCostsMore.blended.fullUsageCostUsd, 1010.97);
  assert.equal(webCostsMore.blended.launchReserveUsd, 3044.91);
  // All three households can pay online, adding one more service charge
  // each month and saving $9 in acquisition versus the proposed mix.
  assert.equal(webCostsMore.funding.requiredUsd, 3047.91);
  assert.deepEqual(webCostsMore.funding, webCostsMore.downside.allWebSales.funding);

  const churn = compareChannelDownside({ ...plan, acquisitionUsd: 2, monthlyReplacementPct: 10 },
    withWebService(4), overrides({ webMonthlyReplacementPct: 30 }));
  assert.equal(churn.blended.fundedAdditionalStarts, 3); // Two web replacements and one in stores.
  assert.equal(churn.blended.launchAcquisitionUsd, 12);
  assert.equal(churn.blended.launchReserveUsd, 3044.91);
  // Three web households plus ceil(3 × 2 × 30%) replacements cost $10.
  assert.equal(churn.funding.requiredUsd, 3054.91);
  assert.deepEqual(churn.funding, churn.downside.allWebSales.funding);
});

test('the funding target keeps full-capacity store acquisition and committed web costs', () => {
  const plan = { ...example, acquisitionUsd: 10, fixedUsd: 20, reserveBudgetUsd: 10030 };
  const changes = overrides({ webAcquisitionUsd: 1 });
  const report = compareChannelDownside(plan, mix, changes);
  assert.equal(report.blended.stressFundingUsd, 10030);
  assert.equal(report.blended.stressReserveCovered, true);
  assert.equal(report.blended.meetsMargins, true);
  assert.equal(report.downside.noWebSales.meetsMargins, true);
  assert.deepEqual(report.downside.noWebSales.funding, { requiredUsd: 14530, shortfallUsd: 4500, covered: false });
  assert.deepEqual(report.funding, report.downside.noWebSales.funding);

  const funded = reserveBudgetUsd => compareChannelDownside({ ...plan, reserveBudgetUsd }, mix, changes).funding;
  assert.deepEqual(funded(14529.9999), { requiredUsd: 14530, shortfallUsd: 0.0001, covered: false });
  assert.deepEqual(funded(14530), { requiredUsd: 14530, shortfallUsd: 0, covered: true });

  const response = spawnSync(process.execPath, ['scripts/pricing.mjs', '--report-channel-downside'], {
    input: JSON.stringify({ scenario: plan, channels: mix, assumptions: changes }), encoding: 'utf8',
  });
  assert.equal(response.status, 0);
  assert.deepEqual(JSON.parse(response.stdout).funding, report.funding);
});

test('store profit parity stays affine when route-specific cash rounds in whole-household steps', () => {
  const plan = { ...acquisition, paying: 1001, monthlyReplacementPct: 1.23 };
  const profile = overrides({ webAcquisitionUsd: 4.8791, webMonthlyReplacementPct: 4.56, webRetainedMonths: 27 });
  const at = share => compareChannelDownside(plan, { ...mix, monthlyWebPct: share, annualWebPct: share }, profile);
  const zero = at(0).blended.profitChangeUsd;
  const full = at(100).blended.profitChangeUsd;
  near(at(37.27).blended.profitChangeUsd, zero + (full - zero) * 0.3727);
  assert.deepEqual(at(50).parity.sameShare, { minimumPct: 43.58, maximumPct: 100 });
  assert.equal(at(43.57).blended.preservesStoreProfit, false);
  assert.equal(at(43.58).blended.preservesStoreProfit, true);
  assert.equal(at(50).blended.launchAcquisitionUsd, at(50.01).blended.launchAcquisitionUsd);
  assert.ok(at(50.05).blended.launchAcquisitionUsd > at(50).blended.launchAcquisitionUsd);
});

test('a pure web candidate agrees with the existing web model using the web profile', () => {
  const current = { ...acquisition, paying: 1001, additionalPaidStarts: 11 };
  const profile = { webAcquisitionUsd: 13.6543, webMonthlyReplacementPct: 9.89, webRetainedMonths: 17,
    webLossesPct: 2.34, webWorstLossesPct: 7.65 };
  const allWeb = { ...mix, monthlyWebPct: 100, annualWebPct: 100 };
  const { blended } = compareChannelDownside(current, allWeb, overrides(profile));
  const reference = compareWebChannel({
    ...current, acquisitionUsd: profile.webAcquisitionUsd, monthlyReplacementPct: profile.webMonthlyReplacementPct,
    retainedMonths: profile.webRetainedMonths, lossesPct: profile.webLossesPct, worstLossesPct: profile.webWorstLossesPct,
  }, mix.webCosts).rows[1];
  near(blended.profitUsd, reference.profitUsd);
  near(blended.stressProfitUsd, reference.stressProfitUsd);
  near(blended.launchReserveUsd, reference.launchReserveUsd);
  assert.equal(blended.marginPaying, reference.marginPaying);
});

test('the private channel downside report validates explicit overrides without opening launch gates', () => {
  const cli = (mode, input) => spawnSync(process.execPath, ['scripts/pricing.mjs', mode], {
    input: JSON.stringify(input), encoding: 'utf8',
  });
  const sample = JSON.parse(cli('--example-channel-downside', {}).stdout);
  assert.deepEqual(sample, { scenario: example, channels: blendedChannelExample, assumptions: channelDownsideExample });
  const report = cli('--report-channel-downside', sample);
  assert.equal(report.status, 0);
  const result = JSON.parse(report.stdout);
  assert.equal(result.researchOnly, true);
  assert.equal(result.assumptions.webMonthlyReplacementPct, 0);
  assert.equal(Object.hasOwn(result, 'economicsPass'), false);
  assert.equal(cli('--check', sample).status, 2);
  assert.equal(cli('--report-mix', sample).status, 2);
  const incomplete = cli('--report-channel-downside', { ...sample, scenario: { ...example, fixedUsd: 0 } });
  assert.equal(incomplete.status, 1);
  assert.deepEqual(JSON.parse(incomplete.stdout).reason, 'missing_costs');
  for (const assumptions of [
    null, { ...sample.assumptions, unexpected: 'PRIVATE' }, overrides({ remainingIosMonthlyPct: 100.01 }),
    overrides({ webRetainedMonths: 0 }), overrides({ webMonthlyReplacementPct: 'PRIVATE' }),
    overrides({ webWorstLossesPct: 1.001 }), overrides({ webAcquisitionUsd: 0.00001 }),
  ]) {
    const invalid = cli('--report-channel-downside', { ...sample, assumptions });
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, '');
    assert.doesNotMatch(invalid.stderr, /PRIVATE/);
  }
});
