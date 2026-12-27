import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkEconomics, reviewExample, scenarioId } from '../scripts/pricing/decision.mjs';
import { evaluate, example, proposal } from '../scripts/pricing/households.mjs';

const day = new Date('2026-12-27T16:52:51Z');
const reviews = Object.fromEntries(Object.keys(reviewExample).map(k => [k, '2026-12-27']));
const viable = { ...example, paying: 2000, reserveBudgetUsd: 11000 };
function cli(mode, input) {
  return spawnSync(process.execPath, ['scripts/pricing.mjs', mode], {
    input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8',
  });
}

test('the proposal discounts annual billing, covers the household and conserves the monthly ledger', () => {
  const { base, full, freeBank, noSales, annualSavingUsd, conversionPct } = evaluate(example);
  assert.equal(annualSavingUsd, 14.89);
  assert.equal(conversionPct, 10);
  assert.equal(base.grossUsd.toFixed(2), '4121.42');
  assert.equal(base.storeUsd, 989.14);
  assert.equal(base.reserveUsd.toFixed(2), '123.64');
  assert.equal(base.itemUsd, 800);
  assert.equal(base.callUsd, 40);
  assert.equal(base.minimumTopUpUsd, 0);
  assert.equal(base.acquisitionUsd, 200);
  assert.equal(base.profitUsd.toFixed(2), '858.63');
  assert.equal(base.meetsTarget, true);
  assert.equal(base.breakEvenPaying, 539);
  assert.equal(base.targetPaying, 967);
  assert.equal(full.bankUsd, 1360);
  assert.equal(full.coversCosts, false);
  assert.equal(full.profitUsd.toFixed(2), '-158.06');
  assert.equal(freeBank.bankUsd - base.bankUsd, 3600);
  assert.equal(noSales.profitUsd, -1000);
  assert.equal(noSales.marginPct, null);
  assert.equal(noSales.meetsTarget, false);
  for (const s of [base, full, freeBank, noSales]) {
    const costs = s.storeUsd + s.reserveUsd + s.bankUsd + s.freeServiceUsd +
      s.paidServiceUsd + s.acquisitionUsd + s.fixedUsd;
    assert.ok(Math.abs(s.profitUsd - (s.grossUsd - costs)) < 1e-9);
  }
});

test('one bank login covers multiple accounts and monthly commitments offset usage once', () => {
  const higher = evaluate({ ...example, legacyItems: 25, minimumUsd: 900, otherProviderUsd: 50 });
  assert.equal(higher.base.bankUsd, 900);
  assert.equal(higher.base.minimumTopUpUsd, 50);
  assert.equal(higher.base.itemUsd, 810);
  assert.equal(higher.full.bankUsd, 1370);
  assert.equal(higher.full.minimumTopUpUsd, 0);
  assert.equal(higher.noSales.bankUsd, 900);
  assert.equal(higher.noSales.profitUsd, -1950);
  assert.equal(higher.base.additionalItemsAtTarget, null);
  const funded = evaluate({ ...example, minimumUsd: 860 });
  assert.equal(funded.base.additionalItemsAtTarget, 85);
  assert.equal(funded.base.bankHeadroomUsd.toFixed(2), '14.35');
  assert.equal(evaluate({ ...example, legacyItems: 85 }).base.meetsTarget, true);
  assert.equal(evaluate({ ...example, legacyItems: 86 }).base.meetsTarget, false);
});

test('thresholds find the first whole payer across a minimum, zero fees, or a fully unprofitable cohort', () => {
  const cases = [
    { annualPct: 100, iosAnnualPct: 100 }, { annualPct: 0, iosMonthlyPct: 0 },
    { minimumUsd: 900, paidServiceUsd: 0.5555 }, { minimumUsd: 900, legacyItems: 740 },
    { itemUsd: 1000 }, { freeServiceUsd: 0, fixedUsd: 0, itemUsd: 100 },
    { minimumMarginPct: 99.99, callUsd: 0.0001 }, { freeServiceUsd: 10, minimumUsd: 14 },
    { minimumUsd: 0, itemUsd: 0, callUsd: 0 }, { monthlyUsd: 3, annualUsd: 49, annualPct: 0 },
  ];
  for (const patch of cases) {
    const s = { ...example, households: 50, paying: 10, fixedUsd: 10, ...patch };
    const candidates = Array.from({ length: 51 }, (_, paying) => evaluate({ ...s, paying }));
    for (const name of ['base', 'full', 'freeBank']) {
      const start = candidates[10][name];
      const first = key => {
        const index = candidates.findIndex(v => v[name][key]);
        return index === -1 ? null : index;
      };
      assert.equal(start.breakEvenPaying, first('coversCosts'));
      assert.equal(start.targetPaying, first('meetsTarget'));
    }
  }
});

test('an exact margin meets its target but a fractional fee over the boundary fails', () => {
  const x = { ...example, households: 3, paying: 3, retainedMonths: 3, acquisitionUsd: 1,
    annualUsd: 120, annualPct: 100, iosFeePct: 20, androidFeePct: 20, lossesPct: 0,
    avgItems: 0, avgCalls: 0, paidServiceUsd: 0, fixedUsd: 17 };
  assert.equal(evaluate(x).base.marginPct, 20);
  assert.equal(evaluate(x).base.meetsTarget, true);
  assert.equal(evaluate({ ...x, fixedUsd: 17.0001 }).base.meetsTarget, false);
  assert.equal(evaluate(x).base.targetPaying, 3);
});

test('invalid input never becomes a zero price, infinite margin or negative free cohort', () => {
  for (const patch of [
    { paying: example.households + 1 }, { paying: 1.2 }, { households: 0 }, { annualPct: 101 },
    { monthlyUsd: '' }, { fixedUsd: -2 }, { annualUsd: 1.011 }, { itemUsd: null },
    { itemUsd: 0.000001 }, { retainedMonths: 0 }, { lossesPct: 80 }, { callUsd: NaN },
    { avgCalls: 2.01 }, { avgItems: 3.1 }, { legacyItems: Number.POSITIVE_INFINITY },
    { injection: '</script>' }, { monthlyUsd: undefined }, { iosPct: 5.101 },
  ]) assert.throws(() => evaluate({ ...example, ...patch }));
  assert.throws(() => evaluate([]));
});

test('unit economics is an operator check requiring both cost scenarios and dated evidence', () => {
  const score = (changes, dates = reviews) => {
    const s = { ...viable, ...changes };
    return checkEconomics(s, { ...dates, reviewedScenario: scenarioId(s) }, day);
  };
  assert.equal(score({}).economicsPass, true);
  assert.deepEqual(score({ paying: 1000 }).blockers, ['full_allowance_loss']);
  assert.deepEqual(score({ reserveBudgetUsd: 10999.99 }).blockers, ['launch_reserve']);
  assert.ok(score({ paying: 0 }).blockers.includes('base_margin'));
  assert.ok(score({ minimumMarginPct: proposal.minimumMarginPct - 0.01 }).blockers.includes('base_margin'));
  for (const prices of [{ monthlyUsd: 7 }, { annualUsd: 60 }, { monthlyUsd: 3.5 }]) {
    assert.ok(score(prices).blockers.includes('competitive_price_or_annual_discount'));
  }
  for (const zero of [{ itemUsd: 0 }, { callUsd: 0 }, { paidServiceUsd: 0 }, { fixedUsd: 0 }]) {
    assert.equal(score(zero).economicsPass, false);
  }
  for (const field of Object.keys(reviewExample).filter(k => k !== 'reviewedScenario')) {
    for (const missing of [null, '2026-11-26', '2026-12-28', '2026-11-31', 'ok', true]) {
      assert.deepEqual(score({}, { ...reviews, [field]: missing }).blockers, [field]);
    }
  }
  assert.equal(score({}, { ...reviews, ratesReviewedOn: '2026-11-27' }).economicsPass, true);
  assert.throws(() => score({}, { ...reviews, label: 'private' }));
  const changed = checkEconomics({ ...viable, monthlyUsd: 5 }, { ...reviews, reviewedScenario: scenarioId(viable) }, day);
  assert.deepEqual(changed.blockers, ['reviewedScenario']);
  assert.equal(scenarioId(viable), scenarioId(Object.fromEntries(Object.entries(viable).reverse())));
});

test('store mix is conditional on plan cadence and fees follow the actual revenue', () => {
  const s = { ...viable, avgItems: 3, avgCalls: 2, fixedUsd: 628.60 };
  assert.equal(evaluate(s).base.meetsTarget, true);
  // The same share overall uses iOS, but all monthly buyers pay its higher fee.
  const split = evaluate({ ...s, iosMonthlyPct: 100, iosAnnualPct: 42.86 });
  assert.equal(split.base.meetsTarget, false);
  assert.equal(split.base.marginPct.toFixed(2), '19.46');
  assert.equal(evaluate({ ...s, iosMonthlyPct: 0, iosAnnualPct: 100 }).base.storeUsd.toFixed(2), '2023.75');
  assert.equal(split.slow.profitUsd, evaluate({ ...s, paying: 1000 }).full.profitUsd);
  assert.equal(evaluate({ ...s, extraCalls: 100 }).base.bankUsd - evaluate(s).base.bankUsd, 8);
  assert.equal(evaluate({ ...s, extraCalls: 100 }).base.launchReserveUsd, 3 * (400 + 628.60 + 8) + 8000);
});

test('CLI keeps unknown keys, malformed values and private dates out of output', () => {
  const sample = cli('--example');
  assert.equal(sample.status, 0);
  const check = cli('--check', sample.stdout);
  assert.equal(check.status, 1);
  assert.equal(JSON.parse(check.stdout).economicsPass, false);
  const today = new Date().toISOString().slice(0, 10);
  const reviewed = { scenario: viable, evidence: Object.fromEntries(Object.keys(reviews).map(k => [k, today])) };
  reviewed.evidence.reviewedScenario = cli('--id', reviewed).stdout.trim();
  const valid = cli('--check', reviewed);
  assert.equal(valid.status, 0);
  assert.ok(!valid.stdout.includes(today));
  assert.deepEqual(JSON.parse(valid.stdout), { economicsPass: true, blockers: [] });
  assert.equal(JSON.parse(cli('--report', reviewed).stdout).base.launchReserveUsd, 11000);
  for (const input of [
    '{"PRIVATE', 'PRIVATE'.repeat(3000),
    { ...reviewed, scenario: { ...viable, private: 'PRIVATE' } },
    { ...reviewed, evidence: { PRIVATE: today } },
  ]) {
    const invalid = cli('--check', input);
    assert.equal(invalid.status, 2);
    assert.doesNotMatch(invalid.stderr + invalid.stdout, /PRIVATE/);
  }
  assert.equal(cli('--other').status, 2);
});

test('calculator runs offline with the same validated numeric model and no embedded evidence', () => {
  const built = cli('--html-input', { scenario: viable, evidence: reviews });
  assert.equal(built.status, 0);
  const html = built.stdout;
  const code = html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const digest = createHash('sha256').update(code).digest('base64');
  assert.ok(html.includes("default-src 'none'; script-src 'sha256-" + digest + "'"));
  assert.doesNotMatch(html, /2026-12-27|ratesReviewedOn|fetch\(|localStorage|sessionStorage|XMLHttpRequest|<script src/);
  assert.match(html, /const isCustom = true/);
  assert.equal((html.match(/<script\b/g) ?? []).length, 1);
  assert.equal(cli('--html-input', { scenario: { ...viable, paying: '</script>' }, evidence: {} }).status, 2);
  assert.equal(cli('--html').status, 0);
});
