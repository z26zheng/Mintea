import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { evaluate, example, validateScenario } from '../scripts/pricing/households.mjs';
import { compareProviderCosts, providerComparisonExample } from '../scripts/pricing/provider-comparison.mjs';

const assumptions = changes => ({
  ...providerComparisonExample, secondMinimumUsd: 0, additionalOtherProviderUsd: 0, ...changes,
});
const compare = (plan, alternate) => compareProviderCosts(validateScenario({ ...example, ...plan }), assumptions(alternate));

test('independent bank minimums and incremental nonbank costs affect the same operating revenue', () => {
  const plan = { ...example, minimumUsd: 1000, otherProviderUsd: 55 };
  const { expected, stress } = compare(plan, {
    secondItemUsd: 0.25, secondCallUsd: 0.10, secondMinimumUsd: 400, secondItemPct: 50,
    secondCallPct: 20, additionalOtherProviderUsd: 15,
  });
  assert.equal(expected.primaryOnly.totalUsd, 1055);
  assert.equal(expected.split.primary.itemUsageUsd, 400);
  assert.equal(expected.split.primary.callUsageUsd, 32);
  assert.equal(expected.split.primary.minimumTopUpUsd, 568);
  assert.equal(expected.split.second.itemUsageUsd, 250);
  assert.equal(expected.split.second.callUsageUsd, 10);
  assert.equal(expected.split.second.minimumTopUpUsd, 140);
  assert.equal(expected.split.bankUsd, 1400);
  assert.equal(expected.split.nonbankUsd, 70);
  assert.equal(expected.split.totalUsd, 1470);
  assert.equal(expected.split.operatingProfitDeltaUsd, -415);
  const booked = evaluate(plan);
  for (const [period, result] of [[expected, booked.base], [stress, booked.stress]]) {
    assert.ok(Math.abs(period.grossRevenueUsd - result.grossUsd) < 1e-10);
    assert.equal(period.primaryOnly.bankUsd, result.bankUsd);
    assert.ok(Math.abs(period.split.operatingMarginDeltaPctPoints -
      100 * period.split.operatingProfitDeltaUsd / result.grossUsd) < 1e-10);
  }
});

test('explicit transfers keep total usage intact and parallel bank logins add their own cost', () => {
  const plan = { paying: 10, legacyItems: 5, unsettledItemCap: 4, extraCalls: 3 };
  const defaults = compare(plan, { secondItemPct: 40, secondCallPct: 40 }).expected;
  assert.equal(defaults.allSecond.primary.items, 9);
  assert.equal(defaults.allSecond.primary.calls, 3);
  const { expected } = compare(plan, {
    secondItemUsd: 0.36, secondCallUsd: 0.12, secondItemPct: 40, secondCallPct: 40,
    secondLegacyItems: 2, secondUnsettledItems: 1, secondExtraCalls: 1, parallelSecondItems: 3,
  });
  assert.deepEqual([expected.primaryOnly.primary.items, expected.primaryOnly.primary.calls], [29, 8]);
  assert.deepEqual([expected.split.primary.items, expected.split.second.items], [18, 14]);
  assert.deepEqual([expected.split.primary.calls, expected.split.second.calls], [5, 3]);
  assert.equal(expected.split.parallelSecondItems, 3);
  assert.equal(expected.split.parallelSecondItemUsageUsd, 1.08);
});

test('whole routing extremes include the costlier allocation for either type of activity', () => {
  const { stress } = compare({ paying: 10, itemUsd: 2, callUsd: 1 }, {
    secondItemUsd: 0.10, secondCallUsd: 3, secondItemPct: 50, secondCallPct: 50,
  });
  assert.equal(stress.allPrimary.totalUsd, 50);
  assert.equal(stress.allSecond.totalUsd, 32);
  assert.equal(stress.worstRouting.route, 'primaryItemsSecondCalls');
  assert.equal(stress.worstRouting.totalUsd, 70);
  assert.equal(stress.worstRouting.second.callsWithoutItems, true);
  assert.equal(stress.worstRouting.operatingProfitDeltaUsd, -20);
  // When the whole second route is more expensive, the same check selects it.
  const costly = compare({ paying: 10, itemUsd: 2, callUsd: 1 }, {
    secondItemUsd: 3, secondCallUsd: 3, secondItemPct: 50, secondCallPct: 50,
  }).stress;
  assert.equal(costly.worstRouting.route, 'allSecond');
  assert.equal(costly.worstRouting.operatingProfitDeltaUsd, -40);
});

test('fractional split tests both neighboring allocations without increasing total activity', () => {
  const plan = { paying: 1, avgItems: 1, avgCalls: 0, itemUsd: 0.30, minimumUsd: 0.50 };
  const alternate = { secondItemUsd: 0.80, secondMinimumUsd: 0.50, secondItemPct: 50, secondCallPct: 0 };
  const whole = compare(plan, alternate).expected.split;
  assert.deepEqual([whole.primary.items, whole.second.items], [0, 1]);
  assert.equal(whole.bankUsd, 1.30);
  const fractional = compare({ ...plan, avgItems: 0.75 }, alternate).expected.split;
  assert.deepEqual([fractional.primary.items, fractional.second.items], [0, 0.75]);
  assert.equal(fractional.bankUsd, 1.10);
  const separateFloors = compare(plan, {
    ...alternate, secondMinimumUsd: 0, secondItemMinimumUsd: 0.50, secondCallMinimumUsd: 0.25,
  }).expected.split;
  assert.equal(separateFloors.second.totalUsd, 1.05);
});

test('unknown rates hold affected volumes while zero sales can still owe provider costs', () => {
  assert.deepEqual(compare({}, { secondItemUsd: null, secondCallUsd: null, secondItemPct: 0, secondCallPct: 0 }), {
    reason: 'missing_rates', missingFields: ['secondItemUsd', 'secondCallUsd'],
  });
  assert.deepEqual(compare({ itemUsd: 0 }, {}), { reason: 'missing_rates', missingFields: ['itemUsd'] });
  assert.equal(compare({}, { secondItemUsd: 0, secondCallUsd: 0 }).expected.split.second.itemUsageUsd, 0);
  const noSales = compare({ paying: 0, legacyItems: 5, minimumUsd: 12, otherProviderUsd: 10 }, {
    secondItemUsd: null, secondCallUsd: null, secondMinimumUsd: 20, additionalOtherProviderUsd: 8,
  }).stress;
  assert.equal(noSales.primaryOnly.totalUsd, 22);
  assert.equal(noSales.split.totalUsd, 50);
  assert.equal(noSales.split.operatingProfitDeltaUsd, -28);
  assert.equal(noSales.split.operatingMarginDeltaPctPoints, null);
  assert.deepEqual(compare({ paying: 0, legacyItems: 5 }, { secondLegacyItems: 1, secondItemUsd: null }), {
    reason: 'missing_rates', missingFields: ['secondItemUsd'],
  });
});

test('rejects unsupported fields, imprecise amounts and transfers above the original counts', () => {
  for (const changes of [
    { PRIVATE: 'fixture' }, { secondItemUsd: 0.12345 }, { secondCallUsd: Infinity }, { secondItemPct: -1 },
    { secondCallPct: 100.01 }, { secondUnsettledItems: 1 }, { secondExtraCalls: 1 }, { secondLegacyItems: 1 },
    { parallelSecondItems: 0.5 }, { secondMinimumUsd: 140, secondItemMinimumUsd: 1 },
  ]) {
    assert.throws(() => compare({}, changes), error => !error.message.includes('PRIVATE'));
  }
});

test('the comparison runs unchanged as a self-contained inline calculator module', () => {
  const source = readFileSync(new URL('../scripts/pricing/provider-comparison.mjs', import.meta.url), 'utf8');
  const sandbox = { plan: example };
  const report = runInNewContext(source.replace(/^export /gm, '') + '\nJSON.stringify(compareProviderCosts(plan));', sandbox);
  assert.deepEqual(JSON.parse(report), compareProviderCosts(example));
});

test('provider CLI models two commitments and never includes arbitrary input or authorizes rollout', () => {
  const run = (flag, input) => spawnSync(process.execPath, ['scripts/pricing.mjs', flag],
    { encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input) });
  const sample = run('--example-providers');
  assert.equal(sample.status, 0);
  const input = JSON.parse(sample.stdout);
  const report = run('--report-providers', input);
  assert.equal(report.status, 0, report.stderr);
  const output = JSON.parse(report.stdout);
  assert.deepEqual(output, { researchOnly: true, ...compareProviderCosts(example) });
  assert.equal(output.expected.primaryOnly.totalUsd, 840);
  assert.equal(output.expected.split.totalUsd, 821);
  assert.equal(output.stress.worstRouting.totalUsd, 1045);
  const held = run('--report-providers', { ...input, providers: { ...input.providers, secondCallUsd: null } });
  assert.equal(held.status, 1);
  assert.equal(JSON.parse(held.stdout).reason, 'missing_rates');
  for (const bad of [{ ...input, unrelated: 'private-value' },
    { ...input, providers: { ...input.providers, credentials: 'private-value' } }]) {
    const invalid = run('--report-providers', bad);
    assert.equal(invalid.status, 2);
    assert.doesNotMatch(invalid.stdout + invalid.stderr, /private-value/);
  }
});
