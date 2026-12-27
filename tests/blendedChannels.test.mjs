import assert from 'node:assert/strict';
import test from 'node:test';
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
