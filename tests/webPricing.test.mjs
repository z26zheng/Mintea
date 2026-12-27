import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkEconomics } from '../scripts/pricing/decision.mjs';
import { compareWebChannel, connectOffers, evaluate, example, webCostExample, webRates } from '../scripts/pricing/households.mjs';

const cli = (mode, input) => spawnSync(process.execPath, ['scripts/pricing.mjs', mode], {
  input: JSON.stringify(input), encoding: 'utf8',
});

test('independent web research preserves store economics and shows three complete US options', () => {
  const baseline = evaluate(example);
  const { currentProfitUsd, currentFeesUsd, rows } = compareWebChannel(example);
  assert.equal(currentProfitUsd, baseline.base.profitUsd);
  assert.equal(currentFeesUsd, 1059.14);
  assert.deepEqual(rows.map(row => [
    row.monthlyUsd, row.annualUsd, row.monthlyFeeUsd, row.annualFeeUsd,
    row.feesUsd.toFixed(2), row.profitUsd.toFixed(2), row.stressProfitUsd.toFixed(2),
    row.marginPaying, row.parityPaying, row.parityCashUsd, row.preservesProfit,
  ]), [
    [4.99, 49.99, 0.52, 2.35, '293.08', '1837.61', '1206.12', 512, 731, 8095.07, true],
    [4.49, 44.99, 0.51, 2.16, '279.00', '1423.27', '849.66', 614, 855, 8959.35, true],
    [3.99, 39.99, 0.47, 1.94, '254.17', '1019.69', '495.49', 762, 1026, 10151.22, false],
  ]);
  assert.equal(rows[0].grossUsd, baseline.base.grossUsd);
  for (const row of rows) {
    assert.ok(row.meetsMargins);
    assert.equal(row.launchReserveUsd, 9970);
    assert.equal(row.reserveCovered, false);
    assert.equal(row.stressCadence, 'annual');
    assert.equal(row.parityCashUsd, row.parityShortfallUsd);
  }
  assert.equal(rows[2].profitChangeUsd, -51.86);
  assert.deepEqual(evaluate(example), baseline);
  assert.equal(checkEconomics(example, {}).economicsPass, false);
  assert.equal(connectOffers.some(({ terms }) => terms.monthlyUsd < 4.99), false);
});

test('the fixed card fee applies once to a whole annual charge and once to each monthly charge', () => {
  const annual = compareWebChannel({ ...example, annualPct: 100 }).rows[1];
  const monthly = compareWebChannel({ ...example, annualPct: 0 }).rows[1];
  assert.equal(annual.feesUsd, 180);
  assert.equal(monthly.feesUsd, 510);
  assert.equal(annual.stressProfitUsd, monthly.stressProfitUsd);
  // A $4.49 domestic card costs 14 cents plus 30, with 4 cents for
  // subscription billing and 3 for tax software, each rounded up.
  assert.equal(monthly.monthlyFeeUsd, 0.51);
  assert.equal(annual.annualFeeUsd, 2.16);
  // The highest per-payment fee is not necessarily the worst service
  // yield. A narrow annual discount can leave monthly service as the floor.
  const near = compareWebChannel({ ...example, monthlyUsd: 5, annualUsd: 59.88 }).rows[0];
  assert.equal(near.stressCadence, 'monthly');
  assert.equal(near.stressProfitUsd.toFixed(2), '1582.38');
});

test('web overhead and setup have distinct effects on margins, cash and the exact profit crossover', () => {
  const compare = (monthlyOverheadUsd, setupUsd = 0) =>
    compareWebChannel(example, { ...webCostExample, monthlyOverheadUsd, setupUsd }).rows[1];
  const equal = compare(351.72);
  const lower = compare(351.73);
  assert.equal(equal.preservesProfit, true);
  assert.equal(lower.preservesProfit, false);
  assert.equal(equal.parityPaying, 1000);
  assert.equal(lower.parityPaying, 1001);
  assert.equal(compare(351.72, 75).profitUsd, equal.profitUsd);
  assert.equal(compare(351.72, 75).parityCashUsd, 11100.16);
  const webCosts = { ...webCostExample, monthlyOverheadUsd: 100, setupUsd: 200 };
  const plan = { ...example, monthlyReplacementPct: 8, additionalPaidStarts: 20, reserveBudgetUsd: 10362.26 };
  const option = compareWebChannel(plan, webCosts).rows[1];
  assert.equal(option.launchReserveUsd, 11190);
  assert.equal(option.parityCashUsd, 10362.27);
  assert.equal(option.parityShortfallUsd, 0.01);
  assert.equal(compareWebChannel({ ...plan, reserveBudgetUsd: 10362.27 }, webCosts).rows[1].parityShortfallUsd, 0);
  assert.equal(compareWebChannel({ ...plan, reserveBudgetUsd: 11190 }, webCosts).rows[1].reserveCovered, true);
});

test('per-household costs grow with web enrollment, including in reserve and payer thresholds', () => {
  const costs = { ...webCostExample, perPayerUsd: 0.50 };
  const result = compareWebChannel(example, costs);
  const low = result.rows[2];
  assert.equal(result.lowestDiscountMatchingProfit, null);
  assert.equal(low.launchReserveUsd, 11470);
  assert.equal(low.shortfallUsd, 11470);
  assert.equal(low.parityPaying, 1364);
  assert.equal(low.parityCashUsd, 14553.08);
  assert.equal(low.meetsMargins, false);
  assert.equal(low.stressProfitUsd.toFixed(2), '-4.51');
  const at = paying => compareWebChannel({ ...example, paying }, costs).rows[2];
  assert.ok(at(1364).profitUsd > result.currentProfitUsd);
  assert.ok(at(1363).profitUsd < result.currentProfitUsd);
});

test('a tax on top of the price increases fee exposure without adding revenue or funding cash', () => {
  const original = compareWebChannel(example);
  const taxed = compareWebChannel(example, { ...webCostExample, salesTaxPct: 8 });
  const row = taxed.rows[1];
  assert.equal(row.monthlyFeeUsd, 0.52);
  assert.equal(row.annualFeeUsd, 2.31);
  assert.equal(row.feesUsd, 290.75);
  assert.equal(row.grossUsd, original.rows[1].grossUsd);
  assert.equal(row.launchReserveUsd, original.rows[1].launchReserveUsd);
  assert.equal(row.profitUsd.toFixed(2), '1411.52');
  assert.equal(row.parityPaying, 860);
  for (const salesTaxPct of [-1, 0.001, 100.01, '8']) {
    assert.throws(() => compareWebChannel(example, { ...webCostExample, salesTaxPct }));
  }
});

test('a web discount must lower both ticket prices, clear both margins and match app profit', () => {
  const discount = (delta, costs) => compareWebChannel({ ...example, ...delta }, costs).lowestDiscountMatchingProfit;
  assert.deepEqual(discount({}), { monthlyUsd: 4.49, annualUsd: 44.99 });
  assert.deepEqual(discount({ iosFeePct: 40 }), { monthlyUsd: 3.99, annualUsd: 39.99 });
  assert.equal(discount({ iosFeePct: 15 }), null);
  assert.equal(discount({ monthlyUsd: 3.99, annualUsd: 44.99 }), null);
  assert.equal(discount({ minimumMarginPct: 90 }), null);
  assert.equal(discount({}, { ...webCostExample, monthlyOverheadUsd: 351.73 }), null);
  assert.equal(compareWebChannel({ ...example, monthlyUsd: 4.49, annualUsd: 44.99 }).rows.length, 2);
  assert.equal(compareWebChannel({ ...example, monthlyUsd: 0.49, annualUsd: 5 }).reason, 'unsupported_price');
  assert.equal(compareWebChannel({ ...example, monthlyUsd: 1, annualUsd: 0.49 }).reason, 'unsupported_price');
  assert.equal(compareWebChannel({ ...example, monthlyUsd: 0.50, annualUsd: 5 }).rows.length, 3);
});

test('each web payer floor holds at its reported count and breaks one payer below it', () => {
  for (const change of [{}, { monthlyReplacementPct: 10 }, { minimumUsd: 1000, minimumMarginPct: 25 },
    { itemMinimumUsd: 915, callMinimumUsd: 35, extraSupportUsd: 0.12, unsettledItemCap: 100 },
    { ...connectOffers[0].terms, annualPct: 25, worstLossesPct: 8.5 }, { iosFeePct: 15, annualPct: 90 }]) {
    const plan = { ...example, ...change };
    const webCosts = { ...webCostExample, monthlyOverheadUsd: 102.75, setupUsd: 210, perPayerUsd: 0.05, salesTaxPct: 8.4 };
    const { rows, currentProfitUsd } = compareWebChannel(plan, webCosts);
    for (const [index, row] of rows.entries()) {
      const at = paying => compareWebChannel({ ...plan, paying }, webCosts).rows[index];
      if (row.marginPaying === null) {
        assert.equal(at(plan.households).meetsMargins, false);
        assert.equal(row.parityPaying, null);
        continue;
      }
      assert.equal(at(row.marginPaying).meetsMargins, true);
      assert.equal(at(row.marginPaying - 1).meetsMargins, false);
      if (row.parityPaying !== null) {
        const actual = at(row.parityPaying);
        const below = at(row.parityPaying - 1);
        assert.ok(actual.meetsMargins && actual.profitUsd >= currentProfitUsd);
        assert.ok(!below.meetsMargins || below.profitUsd < currentProfitUsd);
        assert.equal(actual.launchReserveUsd, row.parityCashUsd);
      }
    }
  }
});

test('an independent web comparison never promises a viable cohort or a lower cost', () => {
  const noRoom = compareWebChannel({ ...example, households: 100, paying: 10 });
  assert.ok(noRoom.rows.every(row => !row.meetsMargins && row.marginPaying === null &&
    row.parityPaying === null && row.parityCashUsd === null && row.parityShortfallUsd === null));
  const lowerFee = compareWebChannel({ ...example, iosFeePct: 15 }).rows[1];
  assert.equal(lowerFee.preservesProfit, false);
  assert.ok(lowerFee.profitChangeUsd < -45);
  assert.deepEqual(compareWebChannel({ ...example, paying: 0 }), { reason: 'no_subscribers' });
  assert.deepEqual(compareWebChannel({ ...example, itemUsd: 0 }), { reason: 'missing_costs' });
  for (const values of [{ annualUsd: 60 }, { monthlyUsd: 7 }, { monthlyUsd: 4, annualUsd: 48 }]) {
    assert.deepEqual(compareWebChannel({ ...example, ...values }), { reason: 'unsupported_price' });
  }
  for (const values of [null, {}, { ...webCostExample, setupUsd: -1 },
    { ...webCostExample, monthlyOverheadUsd: 2.001 }, { ...webCostExample, name: 'private' }]) {
    assert.throws(() => compareWebChannel(example, values));
  }
});

test('the web report is research only, rejects unknown fields, and cannot approve a store rollout', () => {
  const web = JSON.parse(cli('--example-web', {}).stdout);
  assert.deepEqual(web, { scenario: example, webCosts: webCostExample });
  const report = cli('--report-web', web);
  assert.equal(report.status, 0);
  const data = JSON.parse(report.stdout);
  assert.deepEqual(data, { researchOnly: true, assumedRates: webRates, ...compareWebChannel(example) });
  assert.equal(cli('--check', web).status, 2);
  const held = cli('--report-web', { ...web, scenario: { ...example, fixedUsd: 0 } });
  assert.equal(held.status, 1);
  assert.deepEqual(JSON.parse(held.stdout).reason, 'missing_costs');
  for (const invalid of [{ ...web, secret: 'PRIVATE' }, { ...web, webCosts: { ...webCostExample, secret: 'PRIVATE' } },
    { ...web, webCosts: null }]) {
    const result = cli('--report-web', invalid);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /PRIVATE/);
  }
});
