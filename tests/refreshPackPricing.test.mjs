import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { compareRefreshPack, example, refreshPackExample, connectOffers, matchesOffer } from '../scripts/pricing/households.mjs';

const cli = (flag, input) => spawnSync(process.execPath, ['scripts/pricing.mjs', flag],
  { encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input) });

test('every check is redeemed and every attempt funded without adding any revenue to the main plan', () => {
  const before = JSON.stringify(example);
  const result = compareRefreshPack(example);
  assert.equal(result.netUsd, 0.6633);
  assert.equal(result.loginsUsd, 0.8);
  for (const [row, attempts, bank, beforeSupport, after, remaining] of [
    [result.selected, 6, 0.48, 0.2633, -0.0667, 73], [result.all, 11, 0.88, -0.1367, -0.4667, 113],
  ]) {
    assert.equal(row.billedAttempts, attempts);
    assert.equal(row.bankUsd, bank);
    assert.equal(row.beforeRetriesAndSupportUsd, beforeSupport);
    assert.equal(row.contributionUsd, after);
    assert.equal(row.packsToCoverLogins, null);
    assert.equal(row.redemptionCostUsd, remaining);
  }
  assert.equal(JSON.stringify(example), before);
  assert.equal(connectOffers.some(({ terms }) => matchesOffer(refreshPackExample, terms)), false);
});

test('price floors round upward with the highest commission, loss rate and applicable margin', () => {
  for (const input of [example, { ...example, androidFeePct: 35, worstLossesPct: 10, minimumMarginPct: 25 },
    { ...example, iosFeePct: 15, minimumMarginPct: 1, lossesPct: 8 }]) {
    const report = compareRefreshPack(input);
    assert.equal(report.commissionPct, Math.max(30, input.androidFeePct));
    assert.equal(report.lossesPct, Math.max(input.lossesPct, input.worstLossesPct));
    assert.equal(report.targetPct, Math.max(20, input.minimumMarginPct));
    for (const route of ['selected', 'all']) {
      const at = (amount, cents) => compareRefreshPack(input, {
        ...refreshPackExample, packUsd: (Math.round(amount * 100) + cents) / 100,
      })[route];
      const { breakEvenUsd, targetPriceUsd } = report[route];
      assert.ok(at(breakEvenUsd, 0).contributionUsd >= 0);
      assert.ok(at(breakEvenUsd, -1).contributionUsd < 0);
      assert.equal(at(targetPriceUsd, 0).meetsTarget, true);
      assert.equal(at(targetPriceUsd, -1).meetsTarget, false);
    }
  }
  const price = compareRefreshPack(example).selected;
  assert.equal(price.breakEvenUsd, 1.09);
  assert.equal(price.targetPriceUsd, 1.56);
  assert.equal(compareRefreshPack({ ...example, minimumMarginPct: 67 }).selected.targetPriceUsd, null);
});

test('zero new sales can still leave pack costs, including multi-bank checks', () => {
  const simple = { ...refreshPackExample, supportPerPackUsd: 0, extraAttemptsPerPack: 0 };
  const result = compareRefreshPack({ ...example, paying: 0 }, simple);
  assert.equal(result.selected.packsToCoverLogins, 4);
  assert.equal(result.selected.redemptionCostUsd, 40);
  assert.equal(result.all.packsToCoverLogins, null);
  assert.equal(compareRefreshPack(example, { ...simple, outstandingPacks: 0 }).selected.redemptionCostUsd, 0);
  const single = compareRefreshPack({ ...example, includedItems: 1, avgItems: 1 });
  assert.deepEqual(single.selected, single.all);
  const larger = compareRefreshPack(example, { ...refreshPackExample, packUsd: 1.99, checksPerPack: 10 });
  assert.equal(larger.selected.contributionUsd, 0.2033);
  assert.equal(larger.selected.meetsTarget, false);
  assert.equal(larger.all.contributionUsd, -0.5967);
});

test('unknown rates, invalid service scope and bad pack inputs cannot masquerade as free calls', () => {
  const noCalls = { ...example, includedCalls: 0, monthlyBillableCallsCap: 0, avgCalls: 0, callUsd: 0 };
  assert.deepEqual(compareRefreshPack(noCalls), { reason: 'missing_costs' });
  assert.deepEqual(compareRefreshPack(example, { ...refreshPackExample, packFeePct: 0 }), { reason: 'missing_costs' });
  for (const change of [{ checksPerPack: 0 }, { extraAttemptsPerPack: 1.5 }, { outstandingPacks: -1 },
    { supportPerPackUsd: 0.00001 }, { packUsd: 0 }, { packUsd: 0.999 }, { packFeePct: 97 },
    { account: 'unexpected' }]) assert.throws(() => compareRefreshPack(example, { ...refreshPackExample, ...change }));
  assert.throws(() => compareRefreshPack({ ...example, includedItems: 3 }));
});

test('reports are private, accept losses, and never approve billing or echo unknown fields', () => {
  const template = JSON.parse(cli('--example-refresh-pack').stdout);
  const result = cli('--report-refresh-pack', template);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { researchOnly: true, ...compareRefreshPack(example) });
  const unavailable = cli('--report-refresh-pack', { ...template, scenario: { ...example, callUsd: 0 } });
  assert.equal(unavailable.status, 1);
  assert.deepEqual(JSON.parse(unavailable.stdout), { researchOnly: true, reason: 'missing_costs' });
  for (const bad of [{ ...template, extra: 'private-test' }, { ...template, pack: { ...template.pack, packUsd: 'private-test' } }]) {
    const invalid = cli('--report-refresh-pack', bad);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, '');
    assert.doesNotMatch(invalid.stderr, /private-test/);
  }
});
