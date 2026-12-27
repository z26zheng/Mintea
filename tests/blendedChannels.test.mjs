import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  blendedChannelExample, compareBlendedChannels, compareWebChannel, evaluate, example, webCostExample,
} from '../scripts/pricing/households.mjs';

const atShares = (monthlyWebPct, annualWebPct) => ({ ...blendedChannelExample, monthlyWebPct, annualWebPct });

test('the blended launch weights annual and monthly buyers separately and bills the service once', () => {
  const plan = { ...example, itemMinimumUsd: 900, callMinimumUsd: 50, extraBankInvoices: 1 };
  const options = {
    ...atShares(80, 20),
    webCosts: { ...webCostExample, perPayerUsd: 0.50, setupUsd: 200, monthlyOverheadUsd: 100, salesTaxPct: 8 },
  };
  const { blended, channels, expectedWebSharePct } = compareBlendedChannels(plan, options);
  assert.equal(expectedWebSharePct, 38);
  assert.deepEqual(channels.map(({ channel, cadence, paying }) => [channel, cadence, paying]), [
    ['apple', 'monthly', 36], ['play', 'monthly', 24], ['web', 'monthly', 240],
    ['apple', 'annual', 336], ['play', 'annual', 224], ['web', 'annual', 140],
  ]);
  assert.equal(channels.reduce((sum, row) => sum + row.paying, 0), 1000);
  assert.equal(channels.reduce((sum, row) => sum + row.grossUsd, 0).toFixed(4), '4234.7500');
  assert.equal(channels.reduce((sum, row) => sum + row.feesUsd, 0).toFixed(4), '783.4940');
  assert.equal(blended.grossUsd, 4234.75);
  assert.equal(blended.storeUsd, 783.494);
  assert.equal(blended.freeServiceUsd, 360);
  assert.equal(blended.paidServiceUsd, 340);
  assert.equal(blended.fixedUsd, 700);
  assert.equal(blended.bankUsd, 950);
  assert.equal(blended.minimumTopUpUsd, 110);
  assert.equal(blended.providerAdvancesUsd, 980);
  assert.equal(blended.launchReserveUsd, 12320);
  assert.equal(blended.stressLaunchReserveUsd, 12950);
});

test('zero subscriptions preserve the bank bill, cash commitments and future margin threshold', () => {
  const plan = {
    ...example, paying: 0, reserveBudgetUsd: 3700, legacyItems: 100, unsettledItemCap: 25, extraCalls: 20,
    extraBankInvoices: 1, pendingCostsUsd: 20,
  };
  const options = { ...blendedChannelExample, webCosts: { ...webCostExample, monthlyOverheadUsd: 100, setupUsd: 200 } };
  const report = compareBlendedChannels(plan, options);
  const { store, blended, noSales } = report;
  assert.equal(store.launchReserveUsd, 3226.40);
  assert.equal(blended.grossUsd, 0);
  assert.equal(blended.profitUsd, -1151.60);
  assert.equal(blended.marginPct, null);
  assert.equal(blended.stressMarginPct, null);
  assert.equal(blended.marginPaying, 846);
  assert.equal(blended.meetsMargins, false);
  assert.equal(blended.preservesStoreProfit, null);
  assert.equal(report.parity, null);
  assert.equal(noSales.bankUsd, 51.60);
  assert.equal(noSales.noSalesCostUsd, 1151.60);
  assert.equal(noSales.launchReserveUsd, 3726.40);
  assert.equal(noSales.shortfallUsd, 26.40);
  assert.equal(blended.stressLaunchReserveUsd, noSales.launchReserveUsd);
  assert.equal(blended.stressShortfallUsd, noSales.shortfallUsd);
  assert.deepEqual(report.funding, { requiredUsd: 3726.40, shortfallUsd: 26.40, covered: false });
  assert.deepEqual(report.downside.noWebSales.funding, report.funding);
  assert.ok(report.channels.every(row => !row.paying && !row.grossUsd && !row.feesUsd));
});

test('store profit parity rounds inward and holds committed web overhead in every share scenario', () => {
  const options = { ...blendedChannelExample, webCosts: { ...webCostExample, monthlyOverheadUsd: 250 } };
  const { store, blended, parity } = compareBlendedChannels(example, options);
  assert.equal(store.profitUsd.toFixed(2), '1071.55');
  assert.equal(blended.profitUsd.toFixed(2), '997.41');
  assert.equal(blended.preservesStoreProfit, false);
  assert.deepEqual(parity, {
    sameShare: { minimumPct: 71.08, maximumPct: 100 },
    monthlyShare: null,
    annualShare: { minimumPct: 75.49, maximumPct: 100 },
  });
  const at = (monthly, annual) => compareBlendedChannels(example, {
    ...options, monthlyWebPct: monthly, annualWebPct: annual,
  }).blended;
  assert.equal(at(71.07, 71.07).preservesStoreProfit, false);
  assert.equal(at(71.08, 71.08).preservesStoreProfit, true);
  assert.equal(at(50, 75.48).preservesStoreProfit, false);
  assert.equal(at(50, 75.49).preservesStoreProfit, true);
  assert.equal(at(0, 0).stressProfitUsd.toFixed(2), '-11.30');
});

test('an upper web-share bound identifies when more web buyers erode store profit', () => {
  const plan = { ...example, iosFeePct: 15 };
  const report = compareBlendedChannels(plan, blendedChannelExample);
  assert.deepEqual(report.parity.monthlyShare, { minimumPct: 0, maximumPct: 19.26 });
  assert.deepEqual(report.parity.sameShare, { minimumPct: 0, maximumPct: 0 });
  assert.equal(report.parity.annualShare, null);
  assert.equal(compareBlendedChannels(plan, atShares(19.26, 50)).blended.preservesStoreProfit, true);
  assert.equal(compareBlendedChannels(plan, atShares(19.27, 50)).blended.preservesStoreProfit, false);
});

test('the worst operating cadence and the costliest cash cadence can differ', () => {
  const options = {
    ...atShares(80, 20),
    webCosts: { ...webCostExample, perPayerUsd: 0.50, setupUsd: 200, monthlyOverheadUsd: 100, salesTaxPct: 8 },
  };
  const at = (paying, reserveBudgetUsd) => compareBlendedChannels({ ...example, paying, reserveBudgetUsd }, options).blended;
  const fundedForMix = at(1000, 11669.99);
  assert.equal(fundedForMix.stressCadence, 'annual');
  assert.equal(fundedForMix.stressProfitUsd.toFixed(2), '158.60');
  assert.equal(fundedForMix.marginPaying, 1027);
  assert.equal(at(1026, 0).meetsMargins, false);
  assert.equal(at(1027, 0).meetsMargins, true);
  assert.equal(fundedForMix.reserveCovered, true);
  assert.equal(fundedForMix.launchReserveUsd, 11040);
  assert.equal(fundedForMix.stressLaunchReserveUsd, 11670);
  assert.equal(fundedForMix.stressReserveCovered, false);
  assert.equal(fundedForMix.stressShortfallUsd, 0.01);
  assert.equal(at(1000, 11670).stressReserveCovered, true);
});

test('pure endpoints match the existing channel forecasts when incremental costs are zero', () => {
  for (const changes of [
    {}, { annualPct: 33.33, iosMonthlyPct: 37.07, iosAnnualPct: 73.19 },
    { minimumUsd: 2500, otherProviderUsd: 10, minimumMarginPct: 23.45 },
  ]) {
    const plan = { ...example, ...changes };
    const store = evaluate(plan);
    const web = compareWebChannel(plan).rows[1];
    const actualStore = compareBlendedChannels(plan, atShares(0, 0)).blended;
    const actualWeb = compareBlendedChannels(plan, atShares(100, 100)).blended;
    assert.equal(actualStore.profitUsd, store.base.profitUsd);
    assert.equal(actualStore.stressProfitUsd, store.stress.profitUsd);
    assert.equal(actualStore.launchReserveUsd, store.base.launchReserveUsd);
    for (const key of ['profitUsd', 'grossUsd', 'stressProfitUsd', 'launchReserveUsd', 'marginPaying', 'meetsMargins']) {
      assert.equal(actualWeb[key], web[key], key);
    }
  }
});

test('blended inputs require finite percentages, valid offers and known costs', () => {
  for (const invalid of [
    null, {}, { ...blendedChannelExample, monthlyWebPct: -1 }, { ...blendedChannelExample, annualWebPct: 100.01 },
    { ...blendedChannelExample, monthlyWebPct: 30.001 }, { ...blendedChannelExample, webMonthlyUsd: 4.491 },
    { ...blendedChannelExample, webCosts: { ...webCostExample, setupUsd: 0.001 } },
    { ...blendedChannelExample, privateField: 'not a pricing input' },
  ]) assert.throws(() => compareBlendedChannels(example, invalid));
  assert.deepEqual(compareBlendedChannels({ ...example, itemUsd: 0 }), { reason: 'missing_costs' });
  for (const invalid of [{ webMonthlyUsd: 0.49 }, { webAnnualUsd: 60 }, { webMonthlyUsd: 3.5 }]) {
    assert.deepEqual(compareBlendedChannels(example, { ...blendedChannelExample, ...invalid }), { reason: 'unsupported_price' });
  }
});

test('a tiny web share can still incur service costs for one web household', () => {
  const options = { ...atShares(0.01, 0.01), webCosts: { ...webCostExample, perPayerUsd: 0.01 } };
  const plan = { ...example, paying: 1 };
  const { blended } = compareBlendedChannels(plan, options);
  assert.equal(blended.stressLaunchReserveUsd, 3007);
  assert.equal(blended.stressFundingUsd, 3007);
  const almost = compareBlendedChannels({ ...plan, reserveBudgetUsd: 3006.9999 }, options).blended;
  assert.equal(almost.stressFundingGapUsd, 0.0001);
  assert.equal(almost.stressReserveCovered, false);
  const covered = compareBlendedChannels({ ...plan, reserveBudgetUsd: blended.stressFundingUsd }, options).blended;
  assert.equal(covered.stressFundingGapUsd, 0);
  assert.equal(covered.stressReserveCovered, true);
});

test('mixed earnings keep exact route shares and cash funds whole web households', () => {
  const plan = { ...example, paying: 1001, reserveBudgetUsd: 10727.72 };
  const options = { ...blendedChannelExample, webCosts: { ...webCostExample, perPayerUsd: 0.50 } };
  const mixed = compareBlendedChannels(plan, options);
  assert.equal(mixed.blended.paidServiceUsd, 400.40); // Earnings allocate 500.5 web households.
  assert.equal(mixed.blended.fullUsageCostUsd, 2241.49); // Cash funds 501.
  assert.equal(mixed.blended.stressFundingUsd, 10728.47);
  assert.equal(mixed.blended.stressFundingGapUsd, 0.75);
  // Every household can choose web. The highest web bill covers another
  // 500 households at $0.50 each for three months beyond the assumed mix.
  assert.deepEqual(mixed.funding, { requiredUsd: 11478.47, shortfallUsd: 750.75, covered: false });
  const limited = compareBlendedChannels({ ...plan, reserveBudgetUsd: 10728.47 }, options);
  assert.equal(limited.blended.stressReserveCovered, true);
  assert.deepEqual(limited.funding, { requiredUsd: 11478.47, shortfallUsd: 750, covered: false });
  const funded = compareBlendedChannels({ ...plan, reserveBudgetUsd: 11478.47 }, options);
  assert.deepEqual(funded.funding, { requiredUsd: 11478.47, shortfallUsd: 0, covered: true });

  const byCadence = compareBlendedChannels(plan, { ...options, monthlyWebPct: 80, annualWebPct: 20 });
  assert.equal(byCadence.blended.paidServiceUsd, 340.34);
  assert.equal(byCadence.blended.launchReserveUsd, 10548.47); // Combined share funds 381 web households.
  assert.equal(byCadence.blended.stressFundingUsd, 11178.47); // All monthly funds 801 web households.
  assert.equal(byCadence.funding.requiredUsd, 11478.47); // Unrestricted web sales can still reach all 1,001.
});

test('the private research CLI handles no sales, holds incomplete costs and rejects unexpected fields without echo', () => {
  const cli = (mode, input) => spawnSync(process.execPath, ['scripts/pricing.mjs', mode], {
    input: JSON.stringify(input), encoding: 'utf8',
  });
  const template = JSON.parse(cli('--example-mix', {}).stdout);
  assert.deepEqual(template, { scenario: example, channels: blendedChannelExample });
  const zero = { ...template, scenario: { ...example, paying: 0 } };
  const report = cli('--report-mix', zero);
  assert.equal(report.status, 0);
  const data = JSON.parse(report.stdout);
  assert.equal(data.researchOnly, true);
  assert.equal(data.assumedRates.cardPct, 2.9);
  assert.equal(data.blended.profitUsd, -1000);
  assert.equal(data.noSales.launchReserveUsd, 3000);
  assert.deepEqual(data.funding, { requiredUsd: 3000, shortfallUsd: 3000, covered: false });
  assert.equal(data.parity, null);
  assert.ok(!Object.hasOwn(data, 'economicsPass'));
  assert.equal(cli('--check', template).status, 2);
  assert.equal(cli('--check-free', template).status, 2);
  const incomplete = cli('--report-mix', { ...template, scenario: { ...example, fixedUsd: 0 } });
  assert.equal(incomplete.status, 1);
  assert.equal(JSON.parse(incomplete.stdout).reason, 'missing_costs');
  for (const input of [
    { ...template, private: 'PRIVATE' },
    { ...template, channels: { ...blendedChannelExample, extra: 'PRIVATE' } },
    { ...template, channels: { ...blendedChannelExample, webCosts: { ...webCostExample, value: 'PRIVATE' } } },
    { ...template, channels: null },
  ]) {
    const response = cli('--report-mix', input);
    assert.equal(response.status, 2);
    assert.equal(response.stdout, '');
    assert.doesNotMatch(response.stderr, /PRIVATE/);
  }
});

test('slower demand and lost web adoption test the same committed business without reducing launch funding', () => {
  const options = { ...blendedChannelExample, webCosts: { ...webCostExample, monthlyOverheadUsd: 250 } };
  const plan = { ...example, reserveBudgetUsd: 10719.99 };
  const result = compareBlendedChannels(plan, options);
  const { halfAdoption, noWebSales, halfAdoptionNoWebSales } = result.downside;
  assert.equal(result.blended.stressProfitUsd.toFixed(2), '294.18');
  assert.equal(halfAdoption.paying, 500);
  assert.equal(halfAdoption.profitUsd.toFixed(2), '-126.29');
  assert.equal(halfAdoption.stressProfitUsd.toFixed(2), '-477.91');
  assert.equal(halfAdoption.meetsMargins, false);
  assert.equal(noWebSales.paying, 1000);
  assert.equal(noWebSales.profitUsd.toFixed(2), '821.55');
  assert.equal(noWebSales.stressProfitUsd.toFixed(2), '-11.30');
  assert.equal(halfAdoptionNoWebSales.stressProfitUsd.toFixed(2), '-630.65');
  assert.equal(result.blended.stressFundingUsd, 10720);
  assert.equal(result.blended.stressReserveCovered, false);
  assert.equal(result.blended.stressFundingGapUsd, 0.01);
  assert.deepEqual(result.funding, { requiredUsd: 10720, shortfallUsd: 0.01, covered: false });
  assert.equal(compareBlendedChannels({ ...plan, payoutLagMonths: 4 }, options).blended.stressFundingUsd, 12960);
});

test('each demand case rechecks the two billing periods with one set of minimums and legacy obligations', () => {
  const options = { ...atShares(77.21, 19.23), webMonthlyUsd: 4, webAnnualUsd: 47,
    webCosts: { ...webCostExample, monthlyOverheadUsd: 150, perPayerUsd: 2 } };
  for (const paying of [0, 1, 501, 1001]) {
    const plan = { ...example, paying, legacyItems: 11, unsettledItemCap: 17, extraCalls: 33, minimumUsd: 500 };
    const result = compareBlendedChannels(plan, options);
    const half = Math.floor(paying / 2);
    for (const [row, count, web] of [
      [result.downside.halfAdoption, half, options],
      [result.downside.noWebSales, paying, { ...options, monthlyWebPct: 0, annualWebPct: 0 }],
      [result.downside.halfAdoptionNoWebSales, half, { ...options, monthlyWebPct: 0, annualWebPct: 0 }],
    ]) {
      const standalone = compareBlendedChannels({ ...plan, paying: count }, web).blended;
      assert.equal(row.paying, count);
      for (const key of ['profitUsd', 'stressProfitUsd', 'meetsMargins']) assert.equal(row[key], standalone[key]);
      assert.equal(row.stressCadence, count ? standalone.stressCadence : null);
      if (row === result.downside.noWebSales) {
        assert.deepEqual(row.funding, { requiredUsd: standalone.stressFundingUsd,
          shortfallUsd: standalone.stressFundingGapUsd, covered: standalone.stressReserveCovered });
      } else {
        assert.equal(Object.hasOwn(row, 'funding'), false);
      }
    }
  }
});

test('first web charge fees use full annual tickets and are separate from recognized expense and cash advances', () => {
  const mixed = (plan, costs = {}, shares = {}) => compareBlendedChannels(plan, {
    ...blendedChannelExample, ...shares, webCosts: { ...webCostExample, ...costs },
  });
  const initial = mixed(example);
  assert.deepEqual(initial.firstWebFeesUsd, { expected: 832.50, allMonthly: 255, allAnnual: 1080 });
  const taxed = mixed(example, { salesTaxPct: 10 });
  assert.deepEqual(taxed.firstWebFeesUsd, { expected: 897, allMonthly: 260, allAnnual: 1170 });
  const debited = mixed(example, { salesTaxPct: 10, setupUsd: 1170 });
  assert.equal(debited.blended.profitUsd, taxed.blended.profitUsd);
  assert.equal(debited.blended.launchReserveUsd - taxed.blended.launchReserveUsd, 1170);
  assert.equal(debited.store.launchReserveUsd, taxed.store.launchReserveUsd);
  assert.deepEqual(mixed({ ...example, paying: 0 }).firstWebFeesUsd, { expected: 0, allMonthly: 0, allAnnual: 0 });
  assert.deepEqual(mixed({ ...example, paying: 1 }, {}, { monthlyWebPct: 0.01, annualWebPct: 0.01 }).firstWebFeesUsd,
    { expected: 0.01, allMonthly: 0.01, allAnnual: 0.01 });
});
