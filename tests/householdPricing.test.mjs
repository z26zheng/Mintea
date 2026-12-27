import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { checkEconomics, checkFreeLaunch, freeReviewExample, freeScenarioId, reviewExample, scenarioId } from '../scripts/pricing/decision.mjs';
import { affordableLoginLimit, annualPriceWindow, monthlyPriceWindow, compareMonthlyPrice, monthlyComparisonOffer,
  bankRateCeilings, compareSmallerPlan, evaluate, pilotAllowance,
  cohortSensitivity, replacementCapacity, connectOffers, evaluateFreeBankCapacity, evaluateFreeLaunch,
  blendedChannelExample, channelDownsideExample, compareChannelDownside, connectPilot, connectionCapacity,
  example as pilotExample, freeBankLimitsExample, freeExample,
  proposal, stressPolicy } from '../scripts/pricing/households.mjs';

// Exercise the higher-risk, three-login offer throughout the original
// comparison suite, including its downgrade to the recommended pilot.
const example = Object.freeze({ ...pilotExample, ...connectOffers[0].terms });
const day = new Date('2026-12-27T16:52:51Z');
const reviews = Object.fromEntries(Object.keys(reviewExample).map(k => [k, '2026-12-27']));
const viable = { ...example, paying: 2300, reserveBudgetUsd: 22343 };
function cli(mode, input) {
  return spawnSync(process.execPath, ['scripts/pricing.mjs', mode], {
    input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8',
  });
}

test('the three-login comparison discounts annual billing and conserves the monthly ledger', () => {
  const { base, full, stress, freeBank, noSales, annualSavingUsd, conversionPct } = evaluate(example);
  assert.equal(annualSavingUsd, 9.89);
  assert.equal(conversionPct, 10);
  assert.equal(base.grossUsd.toFixed(2), '4413.08');
  assert.equal(base.storeUsd, 1059.14);
  assert.equal(base.reserveUsd.toFixed(2), '132.39');
  assert.equal(base.itemUsd, 800);
  assert.equal(base.callUsd, 40);
  assert.equal(base.minimumTopUpUsd, 0);
  assert.equal(base.acquisitionUsd, 200);
  assert.equal(base.profitUsd.toFixed(2), '1071.55');
  assert.equal(base.meetsTarget, true);
  assert.equal(base.breakEvenPaying, 483);
  assert.equal(base.targetPaying, 842);
  assert.equal(full.bankUsd, 1360);
  assert.equal(full.coversCosts, true);
  assert.equal(full.profitUsd.toFixed(2), '121.11');
  assert.equal(stress.profitUsd.toFixed(2), '-241.30');
  assert.equal(stress.meetsTarget, false);
  assert.equal(stress.targetPaying, 1763);
  assert.equal(evaluate({ ...example, monthlyBillableItemsCap: 4 }).full.profitUsd.toFixed(2), '-278.89');
  assert.equal(freeBank.bankUsd - base.bankUsd, 3600);
  assert.equal(noSales.profitUsd, -1000);
  assert.equal(noSales.marginPct, null);
  assert.equal(noSales.meetsTarget, false);
  for (const s of [base, full, stress, freeBank, noSales]) {
    const costs = s.storeUsd + s.reserveUsd + s.bankUsd + s.freeServiceUsd +
      s.paidServiceUsd + s.acquisitionUsd + s.fixedUsd;
    assert.ok(Math.abs(s.profitUsd - (s.grossUsd - costs)) < 1e-9);
  }
});

test('a short month still pays a full bank bill and takes the more costly deduction rate', () => {
  const plan = { ...example, includedItems: 2, monthlyBillableItemsCap: 2, paying: 848, reserveBudgetUsd: 12000 };
  const { full, stress } = evaluate(plan);
  assert.ok(full.profitUsd > 0);
  assert.ok(Math.abs(stress.grossUsd - 848 * 49.99 * 672 / 8785) < 1e-9);
  assert.equal(stress.profitUsd.toFixed(2), '-17.42');
  assert.equal(stress.targetPaying, 1034);
  assert.equal(stress.bankUsd, full.bankUsd);
  assert.equal(checkEconomics(plan, { ...reviews, reviewedScenario: scenarioId(plan) }, day).economicsPass, false);
  const monthly = evaluate({ ...plan, annualUsd: 59.87 });
  assert.ok(Math.abs(monthly.stress.grossUsd - 848 * 4.99 * 672 / 745) < 1e-9);
  const blended = { ...plan, paying: 1500, annualPct: 20, lossesPct: 5.94, reserveBudgetUsd: 20000 };
  const higher = { ...blended, worstLossesPct: 20 };
  assert.equal(evaluate(blended).stress.meetsTarget, true);
  assert.deepEqual(evaluate(higher).base, evaluate(blended).base);
  assert.equal(evaluate(higher).stress.meetsTarget, false);
  assert.equal(evaluate(higher).stress.reserveUsd, evaluate(higher).stress.grossUsd * 0.2);
  assert.notEqual(scenarioId(blended), scenarioId(higher));
  assert.throws(() => evaluate({ ...plan, worstLossesPct: 70 }), /below 100%/);
  assert.throws(() => evaluate({ ...plan, worstLossesPct: -1 }), /worstLossesPct/);
  const { worstLossesPct, ...old } = plan;
  assert.throws(() => evaluate(old), /pricing example/);
});

test('Connect stress uses the longest verified native billing terms', () => {
  const plan = { ...pilotExample, ...connectPilot, lossesPct: 4, worstLossesPct: 4, extraSupportUsd: 0.25 };
  const { stress } = evaluate(plan);
  assert.ok(Math.abs(stress.grossUsd - 1000 * 49.99 * 28 / 368) < 1e-9);
  assert.equal(stress.profitUsd.toFixed(2), '-142.97');
  assert.equal(stress.targetPaying, 1500);
  assert.equal(evaluate({ ...plan, paying: 1499 }).stress.meetsTarget, false);
  assert.equal(evaluate({ ...plan, paying: 1500 }).stress.meetsTarget, true);
  const monthlyLimited = evaluate({ ...plan, annualUsd: 59.50 });
  assert.ok(Math.abs(monthlyLimited.stress.grossUsd - 1000 * 4.99 * 28 / 33) < 1e-9);
  const opening = connectionCapacity(plan, { minimumPaidServiceDays: 28, otherUnsettledItems: 0 });
  assert.equal(opening.allNewStressProfitUsd.toFixed(2), '-942.97');
  assert.equal(opening.allNewReserveUsd, 13360);
  const priorReview = createHash('sha256').update(JSON.stringify([
    'household-plan-11', Object.keys(plan).sort().map(key => [key, plan[key]]),
  ])).digest('hex');
  assert.ok(checkEconomics(plan, { ...reviews, reviewedScenario: priorReview }, day).blockers.includes('reviewedScenario'));
});

test('mixed cash funding covers an unrestricted move to web and rounds each card charge conservatively', () => {
  const plan = { ...pilotExample, ...connectPilot, reserveBudgetUsd: 12960, lossesPct: 4, worstLossesPct: 4,
    extraSupportUsd: 0.25 };
  const options = { ...blendedChannelExample, webMonthlyUsd: 4.99, webAnnualUsd: 49.99 };
  const assumptions = { ...channelDownsideExample, webAcquisitionUsd: 8, webRetainedMonths: 12 };
  const result = compareChannelDownside(plan, options, assumptions);
  assert.equal(result.blended.stressFundingUsd, 12960);
  assert.equal(result.downside.noWebSales.funding.requiredUsd, 10960);
  assert.equal(result.downside.allWebSales.funding.requiredUsd, 14960);
  assert.deepEqual(result.funding, { requiredUsd: 14960, shortfallUsd: 2000, covered: false });
  assert.deepEqual(result.firstWebFeesUsd, { expected: 900.5, allMonthly: 260, allAnnual: 1175 });
});

test('cash covers separately rounded replacements at every whole-household sales mix', () => {
  const plan = { ...pilotExample, ...connectPilot, monthlyReplacementPct: 5 };
  const assumptions = { ...channelDownsideExample, webAcquisitionUsd: 4.0001 };
  const compare = reserveBudgetUsd => compareChannelDownside({ ...plan, reserveBudgetUsd }, blendedChannelExample, assumptions);
  const endpointBudget = compare(10610.11);
  assert.equal(endpointBudget.downside.noWebSales.funding.covered, true);
  assert.equal(endpointBudget.downside.allWebSales.funding.covered, true);
  assert.equal(endpointBudget.blended.stressReserveCovered, true);
  // With 999 web customers and one store customer, the two channels need
  // 100 and one replacement starts. Either single-channel mix needs 100.
  assert.deepEqual(endpointBudget.funding, { requiredUsd: 10614.1099, shortfallUsd: 3.9999, covered: false });
  assert.equal(compare(10614.1098).funding.shortfallUsd, 0.0001);
  assert.equal(compare(10614.1099).funding.covered, true);
});

test('monthly prices keep an annual discount and both margins at exact cent boundaries', () => {
  const held = { ...pilotExample, unsettledItemCap: 118 };
  assert.deepEqual(monthlyPriceWindow(held),
    { minimumUsd: 4.24, maximumUsd: 6.99, minimumMarginPct: 20, stressMarginPct: 5 });
  assert.equal(monthlyPriceWindow(pilotExample).minimumUsd, 4.17);
  assert.deepEqual(monthlyPriceWindow({ ...held, unsettledItemCap: 119 }), { reason: 'stress_margin' });
  assert.deepEqual(monthlyPriceWindow({ ...held, minimumMarginPct: 0 }), monthlyPriceWindow(held));
  assert.deepEqual(checkEconomics(held, {}, day).monthlyPriceWindow, monthlyPriceWindow(held));
  for (const [patch, reason] of [
    [{ paying: 0 }, 'no_subscribers'], [{ itemUsd: 0 }, 'missing_costs'],
    [{ annualUsd: 60 }, 'annual_ceiling'], [{ minimumMarginPct: 99 }, 'base_margin'],
  ]) assert.deepEqual(monthlyPriceWindow({ ...held, ...patch }), { reason });

  // Verify every price independently, including high monthly store fees
  // and annual prices exactly divisible by twelve.
  for (const patch of [
    {}, { unsettledItemCap: 118 }, { annualPct: 100, annualUsd: 54 }, { annualPct: 0, paying: 2500, minimumUsd: 3500 },
    { annualPct: 60, iosMonthlyPct: 100, iosAnnualPct: 0, iosFeePct: 65, androidFeePct: 0.01,
      minimumMarginPct: 70, itemUsd: 0.001, acquisitionUsd: 0, fixedUsd: 175, paidServiceUsd: 0.01, freeServiceUsd: 0.003 },
  ]) {
    const input = { ...pilotExample, ...patch };
    const range = monthlyPriceWindow(input);
    for (let cents = 1; cents <= 700; cents++) {
      const monthlyUsd = cents / 100;
      const result = evaluate({ ...input, monthlyUsd });
      const acceptable = monthlyUsd < 7 && result.annualSavingUsd > 0 && result.base.meetsTarget && result.stress.meetsTarget;
      assert.equal(range.minimumUsd <= monthlyUsd && monthlyUsd <= range.maximumUsd, acceptable);
    }
  }
});

test('the comparison funds the additional sales needed to keep profit after a monthly discount', () => {
  const input = { ...pilotExample, unsettledItemCap: 118, reserveBudgetUsd: 10111.6 };
  const alt = compareMonthlyPrice(input);
  assert.deepEqual(checkEconomics(input, {}, day).monthlyComparison, alt);
  assert.equal(alt.monthlyUsd, 4.49);
  assert.equal(alt.annualUsd, input.annualUsd);
  assert.equal(alt.marginPaying, 1000);
  assert.equal(alt.parityPaying, 1056);
  assert.equal(alt.meetsMargins, true);
  assert.equal(alt.preservesProfit, false);
  assert.equal(alt.profitChangeUsd, -109.5);
  assert.equal(alt.parityReserveUsd, 10501.92);
  assert.equal(alt.parityReserveCovered, false);
  assert.equal(alt.parityShortfallUsd, 390.32);
  const original = evaluate(input);
  for (const paying of [1055, 1056]) {
    const at = evaluate({ ...input, ...monthlyComparisonOffer.terms, paying });
    assert.equal(at.base.profitUsd >= original.base.profitUsd, paying === 1056);
  }
  assert.equal(compareMonthlyPrice({ ...input, reserveBudgetUsd: 10501.9199 }).parityReserveCovered, false);
  assert.equal(compareMonthlyPrice({ ...input, reserveBudgetUsd: 10501.92 }).parityReserveCovered, true);
  assert.equal(compareMonthlyPrice({ ...input, annualPct: 100 }).profitChangeUsd, 0);
  assert.equal(compareMonthlyPrice({ ...input, annualPct: 100 }).parityPaying, 1000);
  assert.ok(!connectOffers.some(o => o.code === monthlyComparisonOffer.code));
  assert.equal(pilotAllowance({ ...input, ...monthlyComparisonOffer.terms }).reason, 'unsupported_offer');
});

test('a lower monthly price cannot borrow cheaper assumptions or invent demand', () => {
  const locked = { ...pilotExample, households: 1000, minimumUsd: 3500, extraBankInvoices: 1 };
  const result = compareMonthlyPrice(locked);
  assert.equal(result.parityPaying, null);
  assert.equal(result.parityReserveUsd, null);
  assert.equal(result.parityReserveCovered, null);
  assert.equal(result.parityShortfallUsd, null);
  assert.equal(result.launchReserveUsd, evaluate(locked).base.launchReserveUsd);
  for (const [patch, reason] of [
    [{ fixedUsd: 0 }, 'missing_costs'], [{ paying: 0 }, 'no_subscribers'],
    [{ monthlyUsd: 4.49 }, 'no_discount'], [{ annualUsd: 53.88 }, 'price_limits'],
  ]) assert.deepEqual(compareMonthlyPrice({ ...pilotExample, ...patch }), { reason });
  assert.throws(() => compareMonthlyPrice(pilotExample, 4.491), /monthlyUsd/);
});

test('annual price guidance keeps a genuine discount and tests both margins at whole cents', () => {
  assert.deepEqual(annualPriceWindow(example), { reason: 'stress_margin' });
  assert.deepEqual(annualPriceWindow({ ...example, includedItems: 2, monthlyBillableItemsCap: 2 }),
    { minimumUsd: 50.68, maximumUsd: 59.87, minimumMarginPct: 20, stressMarginPct: 5 });
  assert.deepEqual(annualPriceWindow({ ...example, minimumMarginPct: 0 }), annualPriceWindow(example));
  assert.deepEqual(checkEconomics(example, {}, day).annualPriceWindow, annualPriceWindow(example));
  for (const [patch, reason] of [
    [{ itemUsd: 0 }, 'missing_costs'], [{ paidServiceUsd: 0 }, 'missing_costs'],
    [{ paying: 0 }, 'no_subscribers'], [{ monthlyUsd: 7 }, 'monthly_ceiling'],
    [{ paying: 400 }, 'stress_margin'], [{ minimumMarginPct: 40, itemUsd: 0.38 }, 'base_margin'],
  ]) assert.deepEqual(annualPriceWindow({ ...example, ...patch }), { reason });

  // Check every cent independently. Include a rare case where an annual
  // subscriber's high platform fees put an upper limit on the target margin.
  for (const patch of [
    { itemUsd: 0.38 }, { annualPct: 0, itemUsd: 0.35 }, { paying: 2000, minimumUsd: 3000, monthlyUsd: 6.25 },
    { monthlyUsd: 5.99, minimumMarginPct: 70, iosMonthlyPct: 0, iosAnnualPct: 100, iosFeePct: 65,
      annualPct: 40, androidFeePct: 0.01, itemUsd: 0.001, fixedUsd: 175, acquisitionUsd: 0,
      paidServiceUsd: 0.01, freeServiceUsd: 0.003 },
  ]) {
    const input = { ...example, ...patch };
    const range = annualPriceWindow(input);
    assert.equal(range.reason, undefined);
    for (let cents = 1; cents <= 6000; cents++) {
      const annualUsd = cents / 100;
      const result = evaluate({ ...input, annualUsd });
      const acceptable = annualUsd < 60 && result.annualSavingUsd > 0 && result.base.meetsTarget && result.stress.meetsTarget;
      assert.equal(range.minimumUsd <= annualUsd && annualUsd <= range.maximumUsd, acceptable);
    }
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
  assert.equal(higher.base.additionalItemsAtTarget, 322);
  const funded = evaluate({ ...example, minimumUsd: 860 });
  assert.equal(funded.base.additionalItemsAtTarget, 472);
  assert.equal(funded.base.bankHeadroomUsd.toFixed(2), '168.93');
  assert.equal(evaluate({ ...example, legacyItems: 472 }).base.meetsTarget, true);
  assert.equal(evaluate({ ...example, legacyItems: 473 }).base.meetsTarget, false);
});

test('same-month replacements raise paid stress costs and thresholds above the simultaneous connection allowance', () => {
  const input = { ...example, itemUsd: 0.20, monthlyBillableItemsCap: 4 };
  const withoutReplacements = evaluate({ ...input, monthlyBillableItemsCap: input.includedItems });
  const withReplacements = evaluate(input);
  assert.equal(withReplacements.full.itemUsd - withoutReplacements.full.itemUsd, 200);
  assert.equal(withReplacements.slow.itemUsd - withoutReplacements.slow.itemUsd, 100);
  assert.equal(withReplacements.full.perPaidBankUsd, 0.96);
  assert.equal(withReplacements.full.breakEvenPaying, 658);
  assert.equal(withoutReplacements.full.breakEvenPaying, 582);
  assert.equal(withReplacements.full.targetPaying, 1454);
  assert.equal(withoutReplacements.full.targetPaying, 1127);
  for (const mode of ['base', 'noSales', 'freeBank']) {
    // Replacements increase required cash even before usage rises.
    assert.equal(withReplacements[mode].profitUsd, withoutReplacements[mode].profitUsd);
    assert.equal(withReplacements[mode].bankUsd, withoutReplacements[mode].bankUsd);
  }
  assert.equal(withReplacements.base.launchReserveUsd - withoutReplacements.base.launchReserveUsd, 600);

  const higherAverage = evaluate({ ...input, avgItems: 3.25 });
  assert.equal(higherAverage.base.itemUsd, 650);
  assert.equal(higherAverage.freeBank.itemUsd, 2450);
  assert.deepEqual(higherAverage.full, withReplacements.full);
  assert.equal(evaluate({ ...input, avgItems: input.monthlyBillableItemsCap }).base.itemUsd, withReplacements.full.itemUsd);
});

test('thresholds find the first whole payer across a minimum, zero fees, or a fully unprofitable cohort', () => {
  const cases = [
    { annualPct: 100, iosAnnualPct: 100 }, { annualPct: 0, iosMonthlyPct: 0 },
    { minimumUsd: 900, paidServiceUsd: 0.5555 }, { minimumUsd: 900, legacyItems: 740 },
    { itemUsd: 1000 }, { freeServiceUsd: 0, fixedUsd: 0, itemUsd: 100 },
    { minimumMarginPct: 99.99, callUsd: 0.0001 }, { freeServiceUsd: 10, minimumUsd: 14 },
    { monthlyBillableItemsCap: 6, avgItems: 4.25, minimumUsd: 12 },
    { itemMinimumUsd: 20, callMinimumUsd: 6 }, { itemMinimumUsd: 15 }, { callMinimumUsd: 30 },
    { minimumUsd: 0, itemUsd: 0, callUsd: 0 }, { monthlyUsd: 3, annualUsd: 49, annualPct: 0 },
  ];
  for (const patch of cases) {
    const s = { ...example, households: 50, paying: 10, fixedUsd: 10, ...patch };
    const candidates = Array.from({ length: 51 }, (_, paying) => evaluate({ ...s, paying }));
    for (const name of ['base', 'full', 'stress', 'freeBank']) {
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

test('the billed call ceiling accounts for overlapping quota months and ambiguous dispatches', () => {
  const overlap = { ...example, monthlyBillableCallsCap: 4 };
  const expected = evaluate(example);
  const double = evaluate(overlap);
  assert.equal(double.full.bankUsd - expected.full.bankUsd, 160);
  assert.equal(double.slow.bankUsd - expected.slow.bankUsd, 80);
  assert.equal(double.stress.bankUsd, double.full.bankUsd);
  assert.equal(double.base.profitUsd, expected.base.profitUsd);
  assert.equal(double.base.launchReserveUsd - expected.base.launchReserveUsd, 480);
  assert.equal(double.full.coversCosts, false);
  assert.equal(annualPriceWindow(overlap).reason, 'stress_margin');
  assert.equal(annualPriceWindow({ ...overlap, includedItems: 2, monthlyBillableItemsCap: 2 }).minimumUsd, 54.05);
  assert.notEqual(scenarioId(example), scenarioId(overlap));
  const { monthlyBillableCallsCap, ...old } = overlap;
  assert.throws(() => evaluate(old), /Enter monthlyBillableCallsCap/);
  const noCalls = { ...example, includedCalls: 0, monthlyBillableCallsCap: 0, avgCalls: 0, callUsd: 0 };
  assert.equal(bankRateCeilings(noCalls).callUsd, null);
  assert.equal(bankRateCeilings({ ...noCalls, monthlyBillableCallsCap: 1 }).reason, 'missing_costs');
});

test('product minimums never subsidize an unrelated billable unit', () => {
  const shared = evaluate({ ...example, minimumUsd: 1750 });
  const separate = evaluate({ ...example, itemMinimumUsd: 1750 });
  assert.equal(shared.full.bankUsd, 1750);
  assert.equal(separate.full.bankUsd, 1910);
  assert.equal(separate.full.minimumTopUpUsd, 550);
  assert.equal(separate.base.bankUsd, 1790);
  const fixed = evaluate({ ...example, itemMinimumUsd: 810, callMinimumUsd: 50 });
  assert.equal(fixed.base.bankUsd, 860);
  assert.equal(fixed.base.additionalItemsAtTarget, 447);
  assert.equal(fixed.noSales.bankUsd, 860);
  assert.equal(fixed.base.noSalesCostUsd, 1860);
  assert.equal(fixed.base.launchReserveUsd, 11410);
  const free = evaluateFreeLaunch({ ...freeExample, itemMinimumUsd: 5, callMinimumUsd: 2, monthlyCallCap: 100 });
  assert.equal(free.bankUsd, 13);
  assert.equal(free.minimumTopUpUsd, 5);
  assert.throws(() => evaluateFreeLaunch({ ...freeExample, minimumUsd: 5, callMinimumUsd: 2 }), /shared provider minimum/);
});

test('bank rate limits hold the other quote fixed and round down at the first failing ten-thousandth', () => {
  const fits = input => {
    const result = evaluate({ ...input, minimumMarginPct: Math.max(input.minimumMarginPct, proposal.minimumMarginPct) });
    return result.base.meetsTarget && result.stress.meetsTarget;
  };
  assert.deepEqual(bankRateCeilings(example), { itemUsd: 0.2558, callUsd: null, sponsoredItems: 0 });
  assert.deepEqual(bankRateCeilings({ ...example, includedItems: 2, monthlyBillableItemsCap: 2 }),
    { itemUsd: 0.3837, callUsd: 0.0637, sponsoredItems: 0 });
  assert.deepEqual(bankRateCeilings({ ...example, minimumMarginPct: 0 }), bankRateCeilings(example));
  assert.deepEqual(bankRateCeilings({ ...example, itemUsd: 0 }), { reason: 'missing_costs' });
  assert.deepEqual(bankRateCeilings({ ...example, paying: 0 }), { reason: 'no_subscribers' });
  for (const patch of [{}, { iosFeePct: 15 }, { paying: 2300 }, { callMinimumUsd: 250 },
    { itemMinimumUsd: 800, callMinimumUsd: 150 }, { minimumUsd: 5000 },
    { paying: 2000, minimumMarginPct: 36, extraCalls: 1000, legacyItems: 10, avgItems: 2.7 }]) {
    const input = { ...example, ...patch };
    const limits = bankRateCeilings(input);
    for (const key of ['itemUsd', 'callUsd']) {
      if (limits[key] !== null) assert.equal(fits({ ...input, [key]: limits[key] }), true);
      assert.equal(fits({ ...input, [key]: Number(((limits[key] ?? 0) + 0.0001).toFixed(4)) }), false);
    }
    if (limits.sponsoredItems > 0) {
      const extended = { ...input, legacyItems: input.legacyItems + limits.sponsoredItems };
      assert.equal(fits(extended), true);
      assert.equal(fits({ ...extended, legacyItems: extended.legacyItems + 1 }), false);
    }
  }
});

test('a short paid lifetime is never extended and setup liabilities reduce the available reserve', () => {
  for (const retainedMonths of [1, 6, 12, 24]) {
    const plan = { ...viable, retainedMonths };
    const { stress } = evaluate(plan);
    assert.equal(stress.acquisitionUsd, plan.paying * plan.acquisitionUsd / Math.min(retainedMonths, 12));
    assert.equal(stress.meetsTarget, stress.marginPct >= stressPolicy.marginPct);
  }
  const withSetup = { ...viable, pendingCostsUsd: 0.0001 };
  const result = checkEconomics(withSetup, { ...reviews, reviewedScenario: scenarioId(withSetup) }, day);
  assert.deepEqual(result.blockers, ['launch_reserve']);
  assert.equal(result.base.launchReserveUsd, 22343.0001);
  assert.equal(result.base.shortfallUsd, 0.0001);
  assert.equal(result.base.profitUsd, evaluate(viable).base.profitUsd);
  assert.deepEqual(result.bankRateCeilings, bankRateCeilings(viable));
});

test('pilot suggestion tries fewer live requests without removing measured costs or earlier commitments', () => {
  const offer = pilotAllowance(example);
  assert.deepEqual([offer.includedItems, offer.monthlyBillableItemsCap, offer.includedCalls, offer.monthlyBillableCallsCap],
    [2, 2, 1, 1]);
  assert.equal(offer.stressProfitUsd.toFixed(2), '238.70');
  assert.equal(offer.launchReserveUsd, 9970);
  const pilot = { ...example, includedItems: 2, monthlyBillableItemsCap: 2, includedCalls: 1, monthlyBillableCallsCap: 1 };
  assert.equal(evaluate(pilot).stress.targetPaying, 955);
  assert.equal(annualPriceWindow(pilot).minimumUsd, 48.99);
  assert.deepEqual(checkEconomics(example, {}, day).pilotAllowance, offer);
  for (const patch of [{ avgItems: 2.1 }, { avgCalls: 1.01 }, { monthlyBillableCallsCap: 4 },
    { monthlyBillableItemsCap: 4 }, { annualUsd: 49 }, { minimumUsd: 1300 }, { legacyItems: 200 },
    { worstLossesPct: 7 }, { paying: 954 }]) {
    assert.equal(pilotAllowance({ ...example, ...patch }).includedCalls, undefined);
  }
  const lessExpensive = { ...example, itemUsd: 0.38 };
  assert.equal(pilotAllowance(lessExpensive).code, 'connect-us-499-4999-2-logins-2-calls');
  assert.equal(pilotAllowance(viable).code, 'connect-us-499-4999-3-logins-2-calls');
  assert.equal(pilotAllowance({ ...pilot, itemUsd: 0.1 }).code, offer.code);
});

test('only supported pilot offers are recommended, even with low observed usage', () => {
  const low = { ...example, avgItems: 1 };
  assert.equal(affordableLoginLimit(low).includedItems, 1);
  assert.equal(pilotAllowance(low).code, 'connect-us-499-4999-2-logins-1-call');
  for (const change of [{ avgCalls: 1.001 }, { itemUsd: 0.45 }, { extraCalls: 1000 }]) {
    assert.deepEqual(pilotAllowance({ ...low, ...change }), { reason: 'stress_margin' });
  }
  for (const change of [
    { annualUsd: 49 }, { includedItems: 1, monthlyBillableItemsCap: 1 },
    { monthlyBillableItemsCap: 4 }, { monthlyBillableCallsCap: 3 },
    { includedCalls: 1, monthlyBillableCallsCap: 1 },
  ]) assert.deepEqual(pilotAllowance({ ...low, ...change }), { reason: 'unsupported_offer' });
  assert.deepEqual(pilotAllowance({ ...low, itemUsd: 0 }), { reason: 'missing_costs' });
  assert.deepEqual(pilotAllowance({ ...low, paying: 0 }), { reason: 'no_subscribers' });
  assert.deepEqual(pilotAllowance({ ...low, paying: 1 }), { reason: 'base_margin' });
  assert.throws(() => pilotAllowance({ ...low, itemUsd: -1 }), /itemUsd/);
});

test('additional heavy-use support reduces stress profit and increases cash needed before payouts', () => {
  const ordinary = { ...example, includedItems: 2, monthlyBillableItemsCap: 2,
    includedCalls: 1, monthlyBillableCallsCap: 1, reserveBudgetUsd: 9970 };
  const heavy = { ...ordinary, extraSupportUsd: 0.25 };
  const before = evaluate(ordinary);
  const { base, full, stress } = evaluate(heavy);
  assert.equal(base.profitUsd, before.base.profitUsd);
  assert.equal(stress.profitUsd.toFixed(2), '-11.30');
  assert.equal(full.paidServiceUsd, 400);
  assert.equal(stress.targetPaying, 1254);
  assert.equal(base.launchReserveUsd, 10720);
  assert.equal(base.shortfallUsd, 750);
  assert.equal(bankRateCeilings(heavy).itemUsd, 0.2987);
  assert.equal(checkEconomics(heavy, { ...reviews, reviewedScenario: scenarioId(ordinary) }, day).economicsPass, false);
  const result = checkEconomics(ordinary, { ...reviews, supportStressReviewedOn: null,
    reviewedScenario: scenarioId(ordinary) }, day);
  assert.deepEqual(result.blockers, ['supportStressReviewedOn']);
  assert.throws(() => evaluate({ ...ordinary, extraSupportUsd: -1 }), /extraSupportUsd/);
});

test('one-time paid starts need cash before the first payout even at constant paid capacity', () => {
  const pilot = { ...example, includedItems: 2, monthlyBillableItemsCap: 2, includedCalls: 1,
    monthlyBillableCallsCap: 1, reserveBudgetUsd: 9970, additionalPaidStarts: 160 };
  const { base, stress } = evaluate(pilot);
  assert.equal(base.launchReserveUsd, 10610);
  assert.equal(base.shortfallUsd, 640);
  assert.equal(base.launchAcquisitionUsd, 4640);
  assert.equal(base.profitUsd, evaluate(example).base.profitUsd);
  assert.equal(stress.launchReserveUsd, base.launchReserveUsd);
  const overlap = evaluate({ ...pilot, legacyItems: 160 });
  assert.equal(overlap.stress.bankUsd - stress.bankUsd, 64);
  assert.equal(overlap.base.launchReserveUsd, 10802);
  for (const invalid of [-1, 0.5, Infinity]) {
    assert.throws(() => evaluate({ ...pilot, additionalPaidStarts: invalid }), /additionalPaidStarts/);
  }
});

test('paying to replace a constant subscriber base can turn profit into a loss', () => {
  const plan = { ...pilotExample, monthlyReplacementPct: 40, reserveBudgetUsd: 15000 };
  const report = checkEconomics(plan, { ...reviews, reviewedScenario: scenarioId(plan) }, day);
  assert.equal(report.economicsPass, false);
  assert.deepEqual(report.blockers, ['base_margin', 'full_allowance_loss']);
  assert.equal(report.base.profitUsd.toFixed(2), '-328.45');
  assert.equal(report.stress.profitUsd.toFixed(2), '-1027.96');
  assert.equal(report.base.acquisitionUsd, 1600);
  assert.equal(report.stress.acquisitionUsd, 1600);
  assert.equal(report.base.fundedAdditionalStarts, 800);
  assert.equal(report.base.launchReserveUsd, 13170);
  assert.equal(report.base.reserveCovered, true);
  assert.equal(report.monthlyComparison.parityPaying, null);
  assert.equal(report.pilotAllowance.reason, 'base_margin');
  assert.deepEqual(report.replacementCapacity, { marginLimitPct: 9.52, fundedLimitPct: 9.52 });
  const { monthlyReplacementPct, ...previous } = plan;
  assert.throws(() => evaluate(previous), /Enter monthlyReplacementPct/);
  for (const invalid of [-1, 0.001, 100.01, null, Infinity]) {
    assert.throws(() => evaluate({ ...plan, monthlyReplacementPct: invalid }), /monthlyReplacementPct/);
  }
});

test('acquisition uses the larger monthly cost and budgets whole starts over the reserve window', () => {
  const pilot = { ...pilotExample, monthlyReplacementPct: 8, reserveBudgetUsd: 10610 };
  const { base, stress } = evaluate(pilot);
  assert.equal(base.profitUsd.toFixed(2), '951.55');
  assert.equal(stress.profitUsd.toFixed(2), '238.70');
  assert.equal(base.acquisitionUsd, 320);
  assert.equal(stress.acquisitionUsd, 4000 / 12);
  assert.equal(base.launchReserveUsd, 10610);
  assert.equal(base.launchAcquisitionUsd, 4640);
  assert.equal(stress.launchReserveUsd, base.launchReserveUsd);
  assert.equal(evaluate({ ...pilot, paying: 101, payoutLagMonths: 5 }).base.fundedAdditionalStarts, 33);
  assert.equal(evaluate({ ...pilot, paying: 0 }).base.fundedAdditionalStarts, 0);
  assert.equal(evaluate({ ...pilot, retainedMonths: 5 }).base.acquisitionUsd, 800);
  assert.equal(compareMonthlyPrice(pilot).parityPaying, 1060);
  assert.equal(checkEconomics(pilot, { ...reviews, reviewedScenario: scenarioId(pilot) }, day).economicsPass, true);
  assert.deepEqual(checkEconomics(pilot, { ...reviews, reviewedScenario: scenarioId({ ...pilot, monthlyReplacementPct: 0 }) },
    day).blockers, ['reviewedScenario']);
});

test('cash forecasts preserve independent starts when the replacement rate or paid count rises', () => {
  const pilot = { ...pilotExample, monthlyReplacementPct: 8, reserveBudgetUsd: 10734 };
  const withOtherStarts = { ...pilot, additionalPaidStarts: 20 };
  const { base, stress } = evaluate(withOtherStarts);
  assert.equal(base.fundedAdditionalStarts, 180);
  assert.equal(base.launchReserveUsd, 10690);
  assert.equal(stress.launchReserveUsd, base.launchReserveUsd);
  assert.equal(base.profitUsd, evaluate(pilot).base.profitUsd);
  assert.deepEqual(replacementCapacity(withOtherStarts), { marginLimitPct: 9.52, fundedLimitPct: 8.55 });
  assert.equal(evaluate({ ...withOtherStarts, monthlyReplacementPct: 8.55 }).base.launchReserveUsd, 10734);
  assert.equal(evaluate({ ...withOtherStarts, monthlyReplacementPct: 8.56 }).base.reserveCovered, false);
  assert.equal(evaluate({ ...withOtherStarts, monthlyReplacementPct: 9.52 }).base.launchReserveUsd, 10814);

  const comparison = compareMonthlyPrice(pilot);
  const comparisonWithOtherStarts = compareMonthlyPrice(withOtherStarts);
  assert.equal(comparisonWithOtherStarts.parityPaying, comparison.parityPaying);
  assert.equal(comparisonWithOtherStarts.parityReserveUsd, comparison.parityReserveUsd + 80);
});

test('replacement limits use exact cost and funding thresholds before rounding', () => {
  const funded = { ...pilotExample, reserveBudgetUsd: 10502 };
  assert.deepEqual(replacementCapacity(funded), { marginLimitPct: 9.52, fundedLimitPct: 6.65 });
  assert.equal(evaluate({ ...funded, monthlyReplacementPct: 9.52 }).stress.meetsTarget, true);
  assert.equal(evaluate({ ...funded, monthlyReplacementPct: 9.53 }).stress.meetsTarget, false);
  assert.equal(evaluate({ ...funded, monthlyReplacementPct: 6.65 }).base.reserveCovered, true);
  assert.equal(evaluate({ ...funded, monthlyReplacementPct: 6.66 }).base.reserveCovered, false);
  assert.equal(replacementCapacity({ ...funded, reserveBudgetUsd: 9970 }).fundedLimitPct, 0);
  assert.equal(replacementCapacity({ ...funded, reserveBudgetUsd: 9969.9999 }).fundedLimitPct, null);
  assert.deepEqual(replacementCapacity({ ...funded, acquisitionUsd: 0 }), { marginLimitPct: 100, fundedLimitPct: 100 });
  assert.deepEqual(replacementCapacity(example), { marginLimitPct: null, fundedLimitPct: null });
  assert.deepEqual(replacementCapacity({ ...funded, paying: 0 }), { reason: 'no_subscribers' });
  assert.deepEqual(replacementCapacity({ ...funded, itemUsd: 0 }), { reason: 'missing_costs' });
});

test('holding the price keeps replacement room, measured usage and live calls intact', () => {
  assert.equal(affordableLoginLimit(example).reason, 'stress_margin');
  const affordable = affordableLoginLimit({ ...example, itemUsd: 0.38 });
  assert.equal(affordable.includedItems, 2);
  assert.equal(affordable.monthlyBillableItemsCap, 2);
  assert.equal(affordable.stressProfitUsd.toFixed(2), '198.70');
  assert.equal(affordable.launchReserveUsd, 10090);
  assert.equal(affordableLoginLimit({ ...example, avgItems: 2.01 }).reason, 'stress_margin');
  assert.equal(affordableLoginLimit({ ...example, paying: 0 }).reason, 'no_subscribers');
  assert.equal(affordableLoginLimit({ ...example, paying: 100 }).reason, 'base_margin');
  assert.equal(affordableLoginLimit({ ...example, fixedUsd: 0 }).reason, 'missing_costs');
  assert.equal(affordableLoginLimit(viable).includedItems, 3);
  for (const extra of [0, 1, 2, 4]) {
    for (const paying of [500, 1000, 2000, 5000]) {
      const bundle = { ...example, paying, includedItems: 8, monthlyBillableItemsCap: 8 + extra };
      const limit = affordableLoginLimit(bundle);
      const options = [];
      for (let size = 1; size <= 8; size++) {
        if (size + extra < bundle.avgItems) continue;
        const run = evaluate({ ...bundle, includedItems: size, monthlyBillableItemsCap: size + extra });
        if (run.base.meetsTarget && run.stress.meetsTarget) options.push(size);
      }
      assert.equal(limit.includedItems, options.at(-1));
      if (limit.includedItems) assert.equal(limit.monthlyBillableItemsCap - limit.includedItems, extra);
    }
  }
});

test('the offline Connect calculator and CLI share the public launch example without evidence or storage', () => {
  const input = JSON.parse(cli('--example-connect').stdout);
  const built = cli('--html-connect');
  assert.equal(built.status, 0);
  const code = built.stdout.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const digest = createHash('sha256').update(code).digest('base64');
  assert.ok(built.stdout.includes("default-src 'none'; script-src 'sha256-" + digest + "'"));
  assert.ok(code.includes('const initial = ' + JSON.stringify(input.scenario) + ';'));
  assert.ok(code.includes('const initialOpening = ' + JSON.stringify(input.opening) + ';'));
  assert.match(code, /const isCustom = false/);
  assert.equal(input.scenario.monthlyBillableCallsCap, 2);
  assert.equal(input.scenario.includedCalls, 1);
  assert.equal(evaluate(input.scenario).base.profitUsd.toFixed(2), '560.36');
  assert.doesNotMatch(built.stdout, /ratesReviewedOn|fetch\(|localStorage|sessionStorage|XMLHttpRequest|<script src/);
});

test('the original comparison template keeps the one-request bank allowance', () => {
  const input = JSON.parse(cli('--example').stdout);
  assert.deepEqual(input.scenario, pilotExample);
  assert.equal(pilotAllowance(input.scenario).code, 'connect-us-499-4999-2-logins-1-call');
  assert.ok(cli('--html').stdout.includes('const initial = ' + JSON.stringify(input.scenario) + ';'));
  const cohort = cohortSensitivity(pilotExample);
  assert.deepEqual(cohort.map(r => [r.households, r.paying, r.maximumFixedUsd, r.launchReserveUsd, r.meetsMargins]), [
    [100, 10, 6.47, 1881.7, false], [1000, 100, 64.75, 2617, false],
    [5000, 500, 323.75, 5885, false], [10000, 1000, 647.5, 9970, true],
  ]);
  assert.equal(cohort[0].profitUsd.toFixed(2), '-583.28');
  assert.equal(cohort[0].stressProfitUsd.toFixed(2), '-591.61');
  assert.equal(cohort[2].profitUsd.toFixed(2), '235.78');
  assert.equal(cohort[2].stressProfitUsd.toFixed(2), '-180.65');
  assert.deepEqual(checkEconomics(pilotExample, {}, day).cohortSensitivity, cohort);
  for (const row of cohort) {
    const atLimit = { ...pilotExample, households: row.households, paying: row.paying, fixedUsd: row.maximumFixedUsd };
    const passes = s => evaluate(s).base.meetsTarget && evaluate(s).stress.meetsTarget;
    assert.equal(passes(atLimit), true);
    assert.equal(passes({ ...atLimit, fixedUsd: Number((atLimit.fixedUsd + 0.01).toFixed(2)) }), false);
  }
});

test('cohort examples floor demand, preserve commitments and keep funding separate from margin', () => {
  const plan = { ...pilotExample, households: 250, paying: 22, extraSupportUsd: 0.1, additionalPaidStarts: 20,
    reserveBudgetUsd: 3000, legacyItems: 65, minimumUsd: 100, extraBankInvoices: 1, pendingCostsUsd: 11 };
  const rows = cohortSensitivity(plan);
  assert.deepEqual(rows.map(r => [r.households, r.paying]), [[100, 8], [250, 22], [1000, 88], [5000, 440], [10000, 880]]);
  assert.equal(rows[0].reserveCovered, true);
  assert.equal(rows[0].meetsMargins, false);
  assert.equal(rows[0].maximumFixedUsd, null);
  for (const row of rows) {
    const run = evaluate({ ...plan, households: row.households, paying: row.paying });
    assert.equal(row.profitUsd, run.base.profitUsd);
    assert.equal(row.stressProfitUsd, run.stress.profitUsd);
    assert.equal(row.launchReserveUsd, run.base.launchReserveUsd);
  }
  assert.deepEqual(cohortSensitivity({ ...pilotExample, fixedUsd: 0 }), []);
  assert.ok(cohortSensitivity({ ...pilotExample, paying: 0 }).every(r => r.maximumFixedUsd === null));
});

test('a smaller offer separates the release margin floor from expected profit parity', () => {
  const at = (paying, avgItems = 2) => compareSmallerPlan({ ...example, itemUsd: 0.35 }, { includedItems: 2, paying, avgItems });
  const margin = at(937);
  assert.equal(margin.marginPaying, 937);
  assert.equal(margin.parityPaying, 1000);
  assert.equal(margin.meetsMargins, true);
  assert.equal(margin.preservesProfit, false);
  assert.equal(margin.profitUsd.toFixed(2), '1034.74');
  assert.equal(margin.profitChangeUsd.toFixed(2), '-136.81');
  assert.equal(margin.stressProfitUsd.toFixed(2), '179.41');
  assert.equal(margin.launchReserveUsd, 9474.67);
  assert.equal(at(936).meetsMargins, false);
  assert.equal(at(999).preservesProfit, false);
  assert.equal(at(1000).profitChangeUsd, 0);
  assert.equal(at(1000).preservesProfit, true);

  const lowerUse = at(969, 1.8);
  assert.equal(lowerUse.marginPaying, 937);
  assert.equal(lowerUse.parityPaying, 969);
  assert.equal(lowerUse.preservesProfit, true);
  assert.equal(at(968, 1.8).preservesProfit, false);
  const higherMargin = compareSmallerPlan({ ...example, minimumMarginPct: 26 }, { includedItems: 2, paying: 1000, avgItems: 2 });
  assert.equal(higherMargin.marginPaying, 1083);
  assert.equal(higherMargin.parityPaying, 1083);
  assert.equal(higherMargin.meetsMargins, false);
  assert.equal(higherMargin.preservesProfit, true);
  assert.equal(compareSmallerPlan({ ...example, minimumMarginPct: 0 }, { includedItems: 2, paying: 848, avgItems: 2 }).marginPaying, 1034);
});

test('comparing an offer preserves replacements, provider window, commitments and reserve terms', () => {
  const input = { ...example, monthlyBillableItemsCap: 4, monthlyBillableCallsCap: 4, itemUsd: 0.2,
    itemMinimumUsd: 10, callMinimumUsd: 12, pendingCostsUsd: 25 };
  const overrides = { includedItems: 2, paying: 850, avgItems: 2.25 };
  const smaller = { ...input, ...overrides, monthlyBillableItemsCap: 3 };
  const outcome = compareSmallerPlan(input, overrides);
  const { base, stress } = evaluate(smaller);
  assert.equal(outcome.monthlyBillableItemsCap, smaller.monthlyBillableItemsCap);
  assert.equal(outcome.marginPaying, 993);
  assert.equal(outcome.parityPaying, 1021);
  assert.equal(outcome.profitUsd, base.profitUsd);
  assert.equal(outcome.stressProfitUsd, stress.profitUsd);
  assert.equal(outcome.stressMarginPct, stress.marginPct);
  assert.equal(outcome.launchReserveUsd, base.launchReserveUsd);
  assert.equal(compareSmallerPlan(input, { ...overrides, paying: 1020 }).preservesProfit, false);
  assert.equal(compareSmallerPlan(input, { ...overrides, paying: 1021 }).preservesProfit, true);
  assert.throws(() => compareSmallerPlan(input, { ...overrides, avgItems: 3.0001 }), /Average billed logins/);
});

test('smaller offer thresholds handle no sales, provider minimums and unreachable parity', () => {
  const overrides = { includedItems: 2, paying: 0, avgItems: 0 };
  const noSales = compareSmallerPlan({ ...example, paying: 0 }, overrides);
  assert.equal(noSales.marginPaying, 1034);
  assert.equal(noSales.parityPaying, 1034);
  assert.equal(noSales.stressMarginPct, null);
  assert.equal(noSales.meetsMargins, false);
  assert.equal(noSales.preservesProfit, true);

  const possible = { ...example, households: 1000, paying: 1000, avgItems: 1.8 };
  const noParity = compareSmallerPlan(possible, { ...overrides, paying: 1000, avgItems: 2 });
  assert.equal(noParity.marginPaying, 662);
  assert.equal(noParity.parityPaying, null);
  assert.equal(noParity.meetsMargins, true);
  assert.equal(noParity.preservesProfit, false);

  const expensive = { ...example, households: 10, paying: 10, minimumUsd: 10, itemUsd: 4 };
  const at = paying => compareSmallerPlan(expensive, { ...overrides, paying, avgItems: 1 });
  assert.ok(at(3).profitUsd > at(0).profitUsd && at(3).profitUsd > at(10).profitUsd);
  assert.equal(at(3).marginPaying, null);
  assert.equal(at(3).parityPaying, null);
  assert.equal(at(3).preservesProfit, true);
});

test('smaller offer profit parity is exact even when the displayed profits coincide', () => {
  const input = { ...example, households: 100, paying: 1, avgItems: 0, itemUsd: 0.0001, fixedUsd: 1e9 };
  const outcome = compareSmallerPlan(input, { includedItems: 2, paying: 1, avgItems: 0.0001 });
  assert.equal(outcome.profitUsd, evaluate(input).base.profitUsd);
  assert.equal(outcome.profitChangeUsd, -0.00000001);
  assert.equal(outcome.preservesProfit, false);
});

test('smaller plan comparison requires complete valid overrides and costs', () => {
  const overrides = { includedItems: 2, paying: 1000, avgItems: 2 };
  for (const field of Object.keys(overrides)) {
    const missing = { ...overrides };
    delete missing[field];
    assert.throws(() => compareSmallerPlan(example, missing));
  }
  for (const patch of [
    { includedItems: 3 }, { includedItems: 4 }, { includedItems: 0 }, { includedItems: 1.5 }, { includedItems: '2' },
    { paying: -1 }, { paying: 0.5 }, { paying: 10001 }, { avgItems: 2.0001 }, { avgItems: 1.23456 },
    { avgItems: null }, { avgItems: Infinity }, { monthlyBillableItemsCap: 2 },
  ]) assert.throws(() => compareSmallerPlan(example, { ...overrides, ...patch }));
  for (const unknownCost of [{ itemUsd: 0 }, { callUsd: 0 }, { fixedUsd: 0 }, { iosFeePct: 0 }]) {
    assert.deepEqual(compareSmallerPlan({ ...example, ...unknownCost }, overrides), { reason: 'missing_costs' });
  }
});

test('cash covers active customers before the stores pay, even if conversion is slow or payout delayed', () => {
  const atTarget = { ...example, paying: 1763, reserveBudgetUsd: 8132 };
  const check = s => checkEconomics(s, { ...reviews, reviewedScenario: scenarioId(s) }, day);
  const held = check(atTarget);
  assert.equal(held.stress.meetsTarget, true);
  assert.equal(held.slow.profitUsd.toFixed(2), '-331.58');
  assert.equal(held.base.noSalesCostUsd, 1000);
  assert.equal(held.base.fullUsageCostUsd, 3591.61);
  assert.equal(held.base.reserveMonths, 3);
  assert.equal(held.base.launchReserveUsd, 17826.83);
  assert.deepEqual(held.blockers, ['launch_reserve']);
  assert.equal(check({ ...atTarget, reserveBudgetUsd: 17826.83 }).economicsPass, true);
  const delayed = check({ ...atTarget, payoutLagMonths: 5, reserveBudgetUsd: 17826.83 });
  assert.deepEqual(delayed.blockers, ['launch_reserve']);
  assert.equal(delayed.base.reserveMonths, 5);
  assert.equal(delayed.base.shortfallUsd, 7183.22);
  // When free service is unusually expensive it can still be the larger cash case.
  const prepaid = evaluate({ ...example, freeServiceUsd: 2, minimumUsd: 2000, payoutLagMonths: 0 });
  assert.equal(prepaid.base.launchReserveUsd, 3 * (20000 + 600 + 2000) + 4000);
  for (const key of ['iosFeePct', 'androidFeePct']) {
    const partial = check({ ...viable, [key]: 0 });
    assert.ok(partial.blockers.includes('missing_store_fee'));
    assert.equal(partial.annualPriceWindow.reason, 'missing_costs');
    assert.equal(partial.bankRateCeilings.reason, 'missing_costs');
    assert.equal(partial.affordableLoginLimit.reason, 'missing_costs');
    assert.equal(Object.hasOwn(partial, 'base'), false);
  }
  for (const payoutLagMonths of [-1, 0.5, 25, null]) assert.throws(() => evaluate({ ...viable, payoutLagMonths }));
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
    { avgCalls: 2.01 }, { avgItems: 4.0001 }, { legacyItems: Number.POSITIVE_INFINITY },
    { monthlyBillableItemsCap: 2 }, { monthlyBillableItemsCap: 4.5 }, { monthlyBillableItemsCap: null },
    { monthlyBillableItemsCap: 1001 }, { monthlyBillableCallsCap: 1 }, { monthlyBillableCallsCap: 5.5 },
    { monthlyBillableCallsCap: null }, { minimumUsd: 0.01, callMinimumUsd: 0.01 },
    { minimumUsd: 1, itemMinimumUsd: 1 }, { pendingCostsUsd: -0.1 },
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
  assert.deepEqual(score({ paying: 1000 }).blockers, ['stress_margin']);
  assert.deepEqual(score({ paying: 1000, monthlyBillableItemsCap: 4 }).blockers, ['full_allowance_loss']);
  assert.deepEqual(score({ reserveBudgetUsd: 22342.99 }).blockers, ['launch_reserve']);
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
  const earlier = { ...viable, monthlyBillableItemsCap: viable.includedItems + 1 };
  assert.deepEqual(checkEconomics(viable, { ...reviews, reviewedScenario: scenarioId(earlier) }, day).blockers, ['reviewedScenario']);
  assert.equal(scenarioId(viable), scenarioId(Object.fromEntries(Object.entries(viable).reverse())));
});

test('store mix is conditional on plan cadence and fees follow the actual revenue', () => {
  const s = { ...viable, annualUsd: 44.99, paying: 2000, avgItems: 3, avgCalls: 2, fixedUsd: 628.60 };
  assert.equal(evaluate(s).base.meetsTarget, true);
  // The same share overall uses iOS, but all monthly buyers pay its higher fee.
  const split = evaluate({ ...s, iosMonthlyPct: 100, iosAnnualPct: 42.86 });
  assert.equal(split.base.meetsTarget, false);
  assert.equal(split.base.marginPct.toFixed(2), '19.46');
  assert.equal(evaluate({ ...s, iosMonthlyPct: 0, iosAnnualPct: 100 }).base.storeUsd.toFixed(2), '2023.75');
  assert.equal(split.slow.profitUsd, evaluate({ ...s, paying: 1000 }).stress.profitUsd);
  assert.equal(evaluate({ ...s, extraCalls: 100 }).base.bankUsd - evaluate(s).base.bankUsd, 8);
  assert.equal(evaluate({ ...s, extraCalls: 100 }).base.launchReserveUsd, 19929.8);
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
  assert.equal(JSON.parse(cli('--report', reviewed).stdout).base.launchReserveUsd, 22343);
  const previousScenario = { ...viable };
  delete previousScenario.monthlyBillableItemsCap;
  const previous = cli('--check', { ...reviewed, scenario: previousScenario });
  assert.equal(previous.status, 2);
  assert.match(previous.stderr, /Enter monthlyBillableItemsCap.*including replacements/);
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

test('a CRLF checkout generates the same executable offline calculator and inline integrity policy', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mintea-pricing-crlf-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, 'pricing'));
  for (const file of ['pricing.mjs', 'pricing/decision.mjs', 'pricing/households.mjs', 'pricing/operations.mjs', 'pricing/provider-comparison.mjs', 'pricing/calculator.html', 'pricing/calculator.js']) {
    const source = readFileSync(new URL('../scripts/' + file, import.meta.url), 'utf8');
    writeFileSync(join(root, file), source.replace(/\r?\n/g, '\r\n'));
  }
  const rendered = spawnSync(process.execPath, [join(root, 'pricing.mjs'), '--html'], { encoding: 'utf8' });
  assert.equal(rendered.status, 0);
  assert.ok(!rendered.stdout.includes('\r'));
  const script = rendered.stdout.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const digest = createHash('sha256').update(script).digest('base64');
  assert.ok(rendered.stdout.includes("script-src 'sha256-" + digest + "'"));
  assert.equal(rendered.stdout, cli('--html').stdout);
});

const fundedFree = {
  ...freeExample, households: 100, legacyItems: 2, pendingItems: 1, newItemsCap: 3,
  monthlyCallCap: 10, minimumUsd: 4, otherProviderUsd: 2, fixedUsd: 10,
  pendingCostsUsd: 7.1234, reserveBudgetUsd: 67.1234,
};
const freeEvidence = (scenario, reviewedOn = '2026-12-27') => ({
  ...Object.fromEntries(Object.keys(freeReviewExample).map(key => [key, reviewedOn])),
  reviewedScenario: freeScenarioId(scenario),
});

test('free launch reserves fund legacy, pending, and maximum new provider usage plus unpaid costs', () => {
  const score = scenario => checkFreeLaunch(scenario, freeEvidence(scenario), day);
  const exact = score(fundedFree);
  assert.equal(exact.billableItems, 6);
  assert.equal(exact.itemUsd, 2.4);
  assert.equal(exact.callUsd, 0.8);
  assert.equal(exact.minimumTopUpUsd, 0.8);
  assert.equal(exact.monthlyCostUsd, 20);
  assert.equal(exact.launchReserveUsd, 67.1234);
  assert.equal(exact.fundedMonths, 3);
  assert.equal(exact.maxFundedHouseholds, 100);
  assert.equal(exact.freeLaunchPass, true);
  const short = score({ ...fundedFree, reserveBudgetUsd: 67.1233 });
  assert.equal(short.fundedMonths, 2);
  assert.equal(short.shortfallUsd, 0.0001);
  assert.equal(short.maxFundedHouseholds, 99);
  assert.deepEqual(short.blockers, ['free_launch_reserve']);
  assert.equal(score({ ...fundedFree, pendingCostsUsd: 70 }).fundedMonths, 0);

  const overMinimum = score({ ...fundedFree, newItemsCap: 6 });
  assert.equal(overMinimum.bankUsd, 4.4);
  assert.equal(overMinimum.launchReserveUsd, 68.3234);
  assert.equal(overMinimum.freeLaunchPass, false);
  const manualOnly = { ...freeExample, itemUsd: 0, callUsd: 0, reserveBudgetUsd: 3000 };
  assert.equal(score(manualOnly).freeLaunchPass, true);
  const unknownPendingRate = score({ ...manualOnly, pendingItems: 1 });
  assert.deepEqual(unknownPendingRate.blockers, ['missing_unit_cost']);
  assert.equal(unknownPendingRate.fundedMonths, null);
  assert.equal(unknownPendingRate.reserveCovered, null);
  assert.equal(unknownPendingRate.maxFundedHouseholds, null);
  assert.deepEqual(score({ ...manualOnly, monthlyCallCap: 1 }).blockers, ['missing_unit_cost']);
  assert.ok(score({ ...fundedFree, fixedUsd: 0 }).blockers.includes('missing_operating_cost'));
  assert.ok(score({ ...fundedFree, freeServiceUsd: 0 }).blockers.includes('missing_operating_cost'));
  for (const patch of [{ monthlyUsd: 4.99 }, { pendingItems: null }, { newItemsCap: 1.5 }, { monthlyCallCap: -1 },
    { pendingCostsUsd: 0.00001 }, { fixedUsd: undefined }]) {
    assert.throws(() => evaluateFreeLaunch({ ...fundedFree, ...patch }));
  }
});

test('invoice timing funds the maximum bill without reducing earned profit twice', () => {
  const free = { ...fundedFree, extraBankInvoices: 1, otherProviderAdvanceUsd: 20 };
  const projected = evaluateFreeLaunch(free);
  assert.equal(projected.providerAdvancesUsd, 24);
  assert.equal(projected.monthlyCostUsd, 20);
  assert.equal(projected.fundedMonths, 1);
  assert.equal(projected.launchReserveUsd, 91.1234);
  assert.equal(projected.shortfallUsd, 24);
  assert.equal(projected.maxFundedHouseholds, 0);
  assert.equal(projected.reserveCoversFixedObligations, false);
  const exact = evaluateFreeLaunch({ ...free, reserveBudgetUsd: 91.1234 });
  assert.equal(exact.fundedMonths, 3);
  assert.equal(exact.maxFundedHouseholds, 100);
  assert.notEqual(freeScenarioId(free), freeScenarioId(fundedFree));
  const paid = { ...example, extraBankInvoices: 1, otherProviderAdvanceUsd: 20 };
  const ordinary = evaluate(example).base;
  const timed = evaluate(paid).base;
  assert.equal(timed.profitUsd, ordinary.profitUsd);
  assert.equal(timed.providerAdvancesUsd, 1380);
  assert.equal(timed.launchReserveUsd, 12790);
  assert.equal(compareSmallerPlan(paid, { includedItems: 2, paying: 1000, avgItems: 2 }).launchReserveUsd, 11190);
  assert.equal(evaluate({ ...paid, minimumUsd: 1500, extraBankInvoices: 2 }).base.providerAdvancesUsd, 3020);
  assert.equal(evaluate({ ...paid, freeServiceUsd: 3 }).base.providerAdvancesUsd, 1380);
  assert.notEqual(scenarioId(paid), scenarioId(example));
  for (const patch of [{ extraBankInvoices: 0.5 }, { extraBankInvoices: -1 }, { otherProviderAdvanceUsd: -0.1 },
    { otherProviderAdvanceUsd: 0.00001 }, { extraBankInvoices: null }]) {
    assert.throws(() => evaluate({ ...paid, ...patch }));
    assert.throws(() => evaluateFreeLaunch({ ...free, ...patch }));
  }
});

test('free launch capacity rounds down at the modeled precision and distinguishes missing costs from a short reserve', () => {
  const plan = { ...freeExample, households: 2, fixedUsd: 0.0001, freeServiceUsd: 0.0001, pendingCostsUsd: 0.0002 };
  for (const [reserveBudgetUsd, householdCount, coversFixed] of [
    [0.0004, 0, false], [0.0005, 0, true], [0.0007, 0, true], [0.0008, 1, true], [0.001, 1, true],
    [0.0011, 2, true], [1_000_000_000, 3_333_333_333_331, true],
  ]) {
    const result = evaluateFreeLaunch({ ...plan, reserveBudgetUsd });
    assert.equal(result.maxFundedHouseholds, householdCount);
    assert.equal(result.reserveCoversFixedObligations, coversFixed);
  }
  const unknown = evaluateFreeLaunch({ ...plan, reserveBudgetUsd: 100, freeServiceUsd: 0 });
  assert.equal(unknown.maxFundedHouseholds, null);
  assert.equal(unknown.reserveCoversFixedObligations, null);
  assert.deepEqual(unknown.blockers, ['missing_operating_cost']);
});

test('free bank capacity funds the fixed cohort at an exact cash boundary', () => {
  const plan = {
    ...fundedFree, newItemsCap: 99, extraBankInvoices: 1, otherProviderAdvanceUsd: 20, reserveBudgetUsd: 92.7234,
  };
  const limits = { remainingItemCapacity: 4, dispatchUnitsCap: 5 };
  const result = evaluateFreeBankCapacity(plan, limits);
  assert.equal(result.households, 100);
  assert.equal(result.enteredNewItemsCap, 99);
  assert.equal(result.baseline.launchReserveUsd, 91.1234);
  assert.deepEqual(result.financial, { newItemsCap: 6, monthlyCostUsd: 20.4, launchReserveUsd: 92.7234 });
  assert.deepEqual(result.withinEnteredLimits,
    { newItemsCap: 4, monthlyCostUsd: 20, launchReserveUsd: 91.1234, dispatchUnitsAboveCap: 1, maxFreshPairs: 2 });
  for (const [dispatchUnitsCap, pairs] of [[0, 0], [1, 0], [2, 1], [3, 1], [5, 2], [8, 3]]) {
    assert.equal(evaluateFreeBankCapacity(plan, { remainingItemCapacity: 9, dispatchUnitsCap })
      .withinEnteredLimits.maxFreshPairs, pairs);
  }
  assert.equal(evaluateFreeLaunch(plan).reserveCovered, false);
  assert.equal(evaluateFreeLaunch({ ...plan, newItemsCap: 7 }).reserveCovered, false);
  assert.equal(evaluateFreeBankCapacity({ ...plan, reserveBudgetUsd: 92.7233 }).financial.newItemsCap, 5);
  assert.equal(evaluateFreeBankCapacity(plan, { ...limits, dispatchUnitsCap: 0 }).withinEnteredLimits.newItemsCap, 0);
  assert.equal(evaluateFreeBankCapacity(plan, { ...limits, remainingItemCapacity: 0 }).withinEnteredLimits.newItemsCap, 0);
  assert.equal(evaluateFreeBankCapacity(plan, { ...limits, dispatchUnitsCap: 2 }).withinEnteredLimits.newItemsCap, 2);
  assert.equal(evaluateFreeBankCapacity(plan, { remainingItemCapacity: 9, dispatchUnitsCap: 8 }).withinEnteredLimits.newItemsCap, 6);
  assert.equal(evaluateFreeBankCapacity(plan, { ...limits, dispatchUnitsCap: null }).withinEnteredLimits, null);

  const separateMinimums = {
    ...plan, minimumUsd: 0, itemMinimumUsd: 5, callMinimumUsd: 2, reserveBudgetUsd: 103.1234,
  };
  assert.deepEqual(evaluateFreeBankCapacity(separateMinimums).financial,
    { newItemsCap: 9, monthlyCostUsd: 23, launchReserveUsd: 103.1234 });
  assert.equal(evaluateFreeLaunch({ ...separateMinimums, newItemsCap: 10 }).shortfallUsd, 0.8);
});

test('free bank capacity distinguishes zero additional Items, a short baseline and missing prices', () => {
  const plan = { ...freeExample, households: 1, fixedUsd: 0.0001, freeServiceUsd: 0.0001, itemUsd: 0.0001,
    reserveBudgetUsd: 0.0006 };
  assert.deepEqual(evaluateFreeBankCapacity(plan).financial,
    { newItemsCap: 0, monthlyCostUsd: 0.0002, launchReserveUsd: 0.0006 });
  assert.equal(evaluateFreeBankCapacity({ ...plan, reserveBudgetUsd: 1e9 }).financial.newItemsCap, 1e9);
  const short = evaluateFreeBankCapacity({ ...plan, reserveBudgetUsd: 0.0005 });
  assert.equal(short.financial, null);
  assert.equal(short.baseline.shortfallUsd, 0.0001);
  assert.deepEqual(short.blockers, ['free_launch_reserve']);
  const unpriced = evaluateFreeBankCapacity({ ...plan, itemUsd: 0 });
  assert.equal(unpriced.financial, null);
  assert.equal(unpriced.baseline.reserveCovered, true);
  assert.deepEqual(unpriced.blockers, ['missing_item_rate']);
  for (const patch of [{ pendingItems: 1, itemUsd: 0 }, { monthlyCallCap: 1, callUsd: 0 }]) {
    const missing = evaluateFreeBankCapacity({ ...plan, ...patch });
    assert.equal(missing.financial, null);
    assert.equal(missing.baseline.reserveCovered, null);
    assert.deepEqual(missing.blockers, ['missing_unit_cost']);
  }
  assert.deepEqual(evaluateFreeBankCapacity({ ...plan, freeServiceUsd: 0 }).blockers, ['missing_operating_cost']);
  for (const value of [-1, 0.5, '0', 1e9 + 1]) {
    assert.throws(() => evaluateFreeBankCapacity(plan, { ...freeBankLimitsExample, dispatchUnitsCap: value }),
      /whole number/);
  }
});

test('free bank capacity has a private report and no rollout pass field', () => {
  const sample = JSON.parse(cli('--example-free-bank-capacity').stdout);
  assert.deepEqual(sample, { scenario: freeExample, limits: freeBankLimitsExample });
  const short = cli('--report-free-bank-capacity', sample);
  assert.equal(short.status, 1);
  assert.equal(JSON.parse(short.stdout).financial, null);
  const funded = cli('--report-free-bank-capacity', { ...sample, scenario: fundedFree });
  assert.equal(funded.status, 0);
  const report = JSON.parse(funded.stdout);
  assert.equal(report.researchOnly, true);
  assert.equal(report.financial.newItemsCap, 5);
  assert.equal(report.withinEnteredLimits, null);
  assert.equal(Object.hasOwn(report, 'freeLaunchPass'), false);
  assert.equal(Object.hasOwn(report, 'freeRolloutPass'), false);
  assert.equal(cli('--report-free-bank-capacity', { ...sample, limits: { ...sample.limits, extra: 5 } }).status, 2);
});

test('free launch uses its own fresh evidence and holds when the reviewed numbers change', () => {
  const evidence = freeEvidence(fundedFree, '2026-11-27');
  assert.equal(checkFreeLaunch(fundedFree, evidence, day).freeLaunchPass, true);
  for (const key of Object.keys(freeReviewExample).filter(key => key !== 'reviewedScenario')) {
    assert.deepEqual(checkFreeLaunch(fundedFree, { ...evidence, [key]: '2026-11-26' }, day).blockers, [key]);
    assert.deepEqual(checkFreeLaunch(fundedFree, { ...evidence, [key]: '2026-12-28' }, day).blockers, [key]);
  }
  const changed = { ...fundedFree, pendingItems: 2 };
  assert.deepEqual(checkFreeLaunch(changed, evidence, day).blockers, ['reviewedScenario']);
  assert.equal(freeScenarioId(fundedFree), freeScenarioId(Object.fromEntries(Object.entries(fundedFree).reverse())));
  assert.throws(() => checkFreeLaunch(fundedFree, { ...evidence, competitorPricesReviewedOn: '2026-12-27' }, day));
  assert.throws(() => checkEconomics(fundedFree, evidence, day));
});

test('free launch CLI needs no prices, shows the reserve privately, and rejects a paid scenario', () => {
  const sample = JSON.parse(cli('--example-free').stdout);
  assert.deepEqual(sample, { scenario: freeExample, evidence: freeReviewExample });
  const today = new Date().toISOString().slice(0, 10);
  const input = { scenario: fundedFree, evidence: freeEvidence(fundedFree, today) };
  assert.equal(cli('--id-free', input).stdout.trim(), input.evidence.reviewedScenario);
  const green = cli('--check-free', input);
  assert.equal(green.status, 0);
  assert.deepEqual(JSON.parse(green.stdout), { freeLaunchPass: true, blockers: [] });
  const report = JSON.parse(cli('--report-free', input).stdout);
  assert.equal(report.launchReserveUsd, 67.1234);
  assert.equal(report.maxFundedHouseholds, 100);
  const underfunded = { ...fundedFree, reserveBudgetUsd: 67.1233 };
  assert.equal(cli('--check-free', { scenario: underfunded, evidence: freeEvidence(underfunded, today) }).status, 1);
  const incompleteScenario = { ...fundedFree, freeServiceUsd: 0, itemUsd: 0, reserveBudgetUsd: 0 };
  const incomplete = { scenario: incompleteScenario, evidence: freeEvidence(incompleteScenario, today) };
  const expectedHold = { freeLaunchPass: false, blockers: ['missing_operating_cost', 'missing_unit_cost'] };
  const incompleteCheck = cli('--check-free', incomplete);
  assert.equal(incompleteCheck.status, 1);
  assert.deepEqual(JSON.parse(incompleteCheck.stdout), expectedHold);
  const incompleteReport = cli('--report-free', incomplete);
  assert.equal(incompleteReport.status, 1);
  assert.deepEqual(JSON.parse(incompleteReport.stdout), {
    ...expectedHold, billableItems: 6, monthlyCallCap: 10, reserveCovered: null, fundedMonths: null,
    maxFundedHouseholds: null, reserveCoversFixedObligations: null,
  });
  assert.equal(cli('--check-free', { scenario: example, evidence: reviews }).status, 2);
  assert.equal(cli('--check-free', { ...input, evidence: { label: 'PRIVATE' } }).status, 2);
});

test('the calculator preserves exact gate meaning in its displays and highlights invalid assumptions', () => {
  const html = cli('--html-input', { scenario: example, evidence: {} }).stdout;
  assert.match(html, /<a href="#webChannelTitle" id="webChannelLink">Web pricing<\/a>/);
  assert.match(html, /<h2 id="webChannelTitle" tabindex="-1">Could web subscriptions cost less\?<\/h2>/);
  for (const id of ['webMonthlyOverhead', 'webPerPayer', 'webSetupCost']) {
    assert.match(html, new RegExp('<label for="' + id + '">'));
    assert.match(html, new RegExp('<input id="' + id + '" type="number" min="0" max="1000000000" step="0\\.01"'));
  }
  const code = html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const fields = [];
  class Element {
    attributes = new Map();
    handlers = new Map();
    children = [];
    style = {};
    clientWidth = 700;
    focus() { this.focused = true; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren() { this.children = []; }
    addEventListener(name, handler) { this.handlers.set(name, handler); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
  }
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const document = {
    getElementById: get, createElementNS: () => new Element(),
    createElement(tag) {
      const node = new Element();
      if (tag === 'input') fields.push(node);
      return node;
    },
  };
  // The inline module has no imports. Run its declarations in a DOM fixture
  // without opening a browser or evaluating HTML outside the calculator.
  const window = new Element();
  runInNewContext(code.replace(/^export /gm, ''), { document, window });
  const field = key => fields.find(node => node.id === key);
  const set = (key, value) => {
    field(key).value = value;
    field(key).handlers.get('input')();
  };
  const fullUse = () => get('scenarios').children.find(row => row.children[0].textContent === 'Full paid usage');
  const stressPoints = () => get('curve').children.find(el => el.getAttribute('class') === 'stress').getAttribute('points');
  assert.equal(get('offer32').getAttribute('aria-pressed'), 'true');
  get('offer21').onclick();
  assert.equal(get('offer21').getAttribute('aria-pressed'), 'true');
  assert.equal(get('packLink').hidden, false);
  assert.equal(get('packResults').hidden, false);
  assert.match(get('packVerdict').textContent, /loses \$0.0667/);
  assert.equal(get('packRows').children[3].children[2].textContent, '−$0.4667');
  assert.equal(get('packRows').children[5].children[1].textContent, '$1.56');
  const originalPackProfit = get('profit').textContent;
  assert.equal(get('providerResults').hidden, true);
  assert.match(get('providerError').textContent, /missing bank rates/);
  set('secondItemUsd', 0.34);
  set('secondCallUsd', 0.10);
  set('secondItemPct', 40);
  set('secondCallPct', 40);
  set('secondMinimumUsd', 140);
  set('additionalOtherProviderUsd', 25);
  assert.equal(get('providerResults').hidden, false);
  assert.equal(get('providerRows').children.length, 6);
  assert.equal(get('profit').textContent, originalPackProfit);
  set('secondItemMinimumUsd', 10);
  assert.equal(get('providerResults').hidden, true);
  assert.equal(field('secondItemMinimumUsd').getAttribute('aria-invalid'), 'true');
  get('resetProvider').handlers.get('click')();
  assert.equal(get('providerResults').hidden, true);
  set('checksPerPack', 0);
  assert.equal(get('packResults').hidden, true);
  assert.equal(field('checksPerPack').getAttribute('aria-invalid'), 'true');
  assert.match(get('packError').textContent, /Checks per pack/);
  set('checksPerPack', 10);
  set('packUsd', 1.99);
  assert.match(get('packVerdict').textContent, /leaves \$0.2033/);
  assert.equal(get('profit').textContent, originalPackProfit);
  get('resetPack').handlers.get('click')();
  assert.equal(get('packError').textContent, '');
  assert.match(get('packVerdict').textContent, /loses \$0.0667/);
  const webMetric = (index, label) => get('webOffers').children
    .find(line => line.children[0].textContent === label).children[index + 1];
  const setWebCost = (id, value) => {
    get(id).value = value;
    get(id).handlers.get('input')();
  };
  assert.equal(get('mixLink').hidden, false);
  assert.equal(get('mixResults').hidden, false);
  assert.match(get('mixVerdict').textContent, /\$175\.86 more.*Both margin targets.*unfunded/);
  assert.equal(get('mixProfit').textContent, '$1,247.41');
  assert.equal(get('mixStress').textContent, '$544.18');
  assert.equal(get('mixReserve').textContent, '$9,970.00');
  assert.equal(get('mixNoSales').textContent, '$1,000.00');
  assert.match(get('mixTarget').textContent, /734 of 10,000/);
  assert.equal(get('mixRows').children.length, 6);
  assert.deepEqual(get('mixLegend').children.map(part => part.textContent), ['Apple 30.00%', 'Play 20.00%', 'Web 50.00%']);
  setWebCost('webMonthlyOverhead', 100);
  assert.match(get('mixVerdict').textContent, /\$75\.86 more/);
  assert.equal(field('remainingIosMonthlyPct').placeholder, '60');
  set('remainingIosMonthlyPct', 100);
  set('remainingIosAnnualPct', 100);
  assert.match(get('mixVerdict').textContent, /\$56\.53 less/);
  assert.match(get('mixConditions').textContent, /remaining Apple share fixed/);
  assert.deepEqual(get('mixLegend').children.map(part => part.textContent), ['Apple 50.00%', 'Play 0.00%', 'Web 50.00%']);
  assert.equal(get('profit').textContent, '$1,071.55');
  set('remainingIosMonthlyPct', 0);
  assert.match(get('mixConditions').textContent, /needs a different audience/);
  assert.equal(get('mixVerdict').className, 'note hold');
  get('resetChannelCosts').handlers.get('click')();
  assert.equal(field('remainingIosMonthlyPct').value, '');
  assert.equal(get('mixConditions').textContent, '');
  set('webLossesPct', 8);
  assert.match(get('mixVerdict').textContent, /\$23\.42 less/);
  set('webLossesPct', '');
  set('webAcquisitionUsd', 10);
  set('webMonthlyReplacementPct', 20);
  assert.equal(get('mixReserve').textContent, '$20,270.00');
  assert.equal(get('mixProfit').textContent, '$247.41');
  for (const [key, invalid] of [['webRetainedMonths', 0], ['webRetainedMonths', 1.5],
    ['webMonthlyReplacementPct', -1], ['webAcquisitionUsd', 1.00111], ['webWorstLossesPct', 100.01]]) {
    set(key, invalid);
    assert.equal(get('mixResults').hidden, true);
    assert.equal(field(key).getAttribute('aria-invalid'), 'true');
    assert.equal(field(key).getAttribute('aria-describedby'), 'mixError');
    set(key, '');
    assert.equal(get('mixResults').hidden, false);
    assert.equal(field(key).getAttribute('aria-invalid'), null);
  }
  set('monthlyReplacementPct', 5);
  set('webAcquisitionUsd', 4.0001);
  assert.match(get('mixCash').textContent, /still to fund for the most expensive sales mix/);
  set('webAcquisitionUsd', '');
  set('monthlyReplacementPct', 0);
  set('paying', 1001);
  setWebCost('webMonthlyOverhead', 0);
  setWebCost('webPerPayer', 0.50);
  set('reserveBudgetUsd', 10727.72);
  assert.equal(get('mixReserve').textContent, '$11,478.47');
  assert.equal(get('mixCash').textContent, '$750.75 still to fund if everyone pays on the web.');
  set('reserveBudgetUsd', 11478.47);
  assert.match(get('mixVerdict').textContent, /Cash target covered/);
  assert.match(get('mixCash').textContent, /Covers every mix of store and web sales/);
  set('paying', 1000);
  setWebCost('webPerPayer', 0);
  setWebCost('webMonthlyOverhead', 100);
  set('fixedUsd', 20);
  set('acquisitionUsd', 10);
  set('webAcquisitionUsd', 1);
  set('reserveBudgetUsd', 10030);
  assert.equal(get('mixReserve').textContent, '$14,530.00');
  assert.equal(get('mixCash').textContent, '$4,500.00 still to fund if everyone pays through stores.');
  assert.equal(get('mixVerdict').className, 'note hold');
  assert.match(get('mixVerdict').textContent, /Both margin targets.*Cash target unfunded/);
  assert.equal(get('mixDownsideRows').children[1].children[0].children[1].textContent, '$14,530.00 cash needed');
  set('reserveBudgetUsd', 14530);
  assert.equal(get('mixVerdict').className, 'note hold');
  assert.match(get('mixVerdict').textContent, /modeled mix.*downside case falls short.*Cash target covered/);
  set('reserveBudgetUsd', 0);
  set('fixedUsd', 600);
  set('acquisitionUsd', 4);
  set('webLossesPct', 65);
  get('resetMix').handlers.get('click')();
  assert.equal(field('webLossesPct').value, '');
  assert.match(get('mixVerdict').textContent, /\$75\.86 more/);
  setWebCost('webMonthlyOverhead', 250);
  assert.equal(get('mixProfit').textContent, '$997.41');
  assert.equal(get('mixDownside').hidden, false);
  assert.deepEqual(get('mixDownsideRows').children.map(row => row.children[1].textContent),
    ['-$477.91', '-$11.30', '-$630.65', '$599.66', '-$325.17']);
  assert.match(get('mixFirstFees').textContent, /\$832\.50.*\$255\.00.*\$1,080\.00/);
  assert.equal(get('mixReserve').textContent, '$10,720.00');
  assert.match(get('mixVerdict').textContent, /\$74\.14 less/);
  assert.match(get('mixThreshold').textContent, /at least 71\.08%/);
  setWebCost('monthlyWebPct', 71.07);
  setWebCost('annualWebPct', 71.07);
  assert.match(get('mixVerdict').textContent, /less monthly profit/);
  setWebCost('monthlyWebPct', 71.08);
  setWebCost('annualWebPct', 71.08);
  assert.match(get('mixVerdict').textContent, /more monthly profit/);
  assert.equal(get('mixNoSales').textContent, '$1,250.00');
  assert.equal(get('profit').textContent, '$1,071.55');
  for (const [key, invalid] of [['monthlyWebPct', 100.01], ['annualWebPct', ''], ['webAnnualUsd', 60],
    ['webMonthlyUsd', 0.49], ['webMonthlyUsd', 3], ['webAnnualUsd', 45.012]]) {
    setWebCost(key, invalid);
    assert.equal(get('mixResults').hidden, true);
    assert.equal(get(key).getAttribute('aria-invalid'), 'true');
    assert.equal(get(key).getAttribute('aria-describedby'), 'mixError');
    assert.equal(get('webComparisonResults').hidden, false);
    get('resetMix').handlers.get('click')();
    assert.equal(get('webMonthlyOverhead').value, 250);
    assert.equal(get('mixProfit').textContent, '$997.41');
    assert.equal(get('mixResults').hidden, false);
  }
  setWebCost('webMonthlyOverhead', '');
  assert.equal(get('mixResults').hidden, true);
  assert.match(get('mixError').textContent, /web costs/);
  setWebCost('webMonthlyOverhead', '0');
  assert.equal(get('webChannelLink').hidden, false);
  assert.equal(get('webComparisonResults').hidden, false);
  assert.equal(get('webMonthlyOverhead').value, '0');
  assert.equal(get('webSetupCost').value, '0');
  assert.match(get('webBaseline').textContent, /1,000 paying households.*\$1,071\.55.*\$1,059\.14/);
  const headers = get('webTitles').children;
  assert.deepEqual(headers.map(cell => cell.textContent), ['Web price', '$4.99/mo', '$4.49/mo', '$3.99/mo']);
  assert.equal(headers[2].children[0].textContent, '$44.99/yr');
  assert.equal(headers[2].getAttribute('scope'), 'col');
  assert.equal(headers[2].className, 'match');
  assert.match(get('webDecision').textContent, /\$4\.49 monthly or \$44\.99/);
  assert.match(get('webCash').textContent, /1,000 web subscriptions.*\$9,970\.00.*No funding/);
  assert.equal(webMetric(1, 'Expected monthly profit').textContent, '$1,423.27');
  assert.equal(webMetric(1, 'Worst 28-day profit').textContent, '$849.66');
  assert.equal(webMetric(1, 'Monthly web fees').textContent, '$279.00');
  assert.equal(webMetric(1, 'Fee per charge').textContent, '$0.51 monthly');
  assert.equal(webMetric(1, 'Fee per charge').children[0].textContent, '$2.16 yearly');
  assert.equal(webMetric(1, 'Payers for both margins').textContent, '614');
  assert.equal(webMetric(1, 'Payers to also match app profit').textContent, '855');
  assert.equal(webMetric(1, 'Cash at that payer count').textContent, '$8,959.35');
  assert.equal(webMetric(2, 'Payers to also match app profit').textContent, '1,026');

  // The lower comparison count cannot cover cash needed for the entered cohort.
  set('reserveBudgetUsd', 9000);
  assert.equal(webMetric(1, 'Cash at that payer count').children[0].textContent, 'Covered by entered cash');
  assert.match(get('webCash').textContent, /\$970\.00 still to fund/);
  set('reserveBudgetUsd', 0);
  setWebCost('webPerPayer', 0.5);
  assert.equal(webMetric(2, 'Payers to also match app profit').textContent, '1,364');
  assert.match(get('webDecision').textContent, /None of the lower/);
  setWebCost('webPerPayer', 0);
  setWebCost('webSalesTax', 8);
  assert.equal(webMetric(1, 'Monthly web fees').textContent, '$290.75');
  assert.equal(webMetric(1, 'Payers to also match app profit').textContent, '860');
  setWebCost('webSalesTax', 100.01);
  assert.equal(get('webSalesTax').getAttribute('aria-invalid'), 'true');
  assert.equal(get('webComparisonResults').hidden, true);
  setWebCost('webSalesTax', 0);

  const appReserve = get('reserve').textContent;
  setWebCost('webSetupCost', 40.50);
  assert.equal(webMetric(1, 'Expected monthly profit').textContent, '$1,423.27');
  assert.equal(webMetric(1, 'Cash at that payer count').textContent, '$8,999.85');
  setWebCost('webMonthlyOverhead', 25.75);
  assert.equal(webMetric(1, 'Expected monthly profit').textContent, '$1,397.52');
  assert.equal(webMetric(1, 'Cash at that payer count').textContent, '$9,153.77');
  assert.equal(get('profit').textContent, '$1,071.55');
  assert.equal(get('reserve').textContent, appReserve);
  assert.equal(field('monthlyUsd').value, 4.99);
  assert.equal(field('annualUsd').value, 49.99);
  assert.equal(field('monthlyBillableItemsCap').value, 2);

  for (const value of ['', -1, 0.001, 1000000000.01]) {
    setWebCost('webMonthlyOverhead', value);
    assert.equal(get('webMonthlyOverhead').getAttribute('aria-invalid'), 'true');
    assert.equal(get('webMonthlyOverhead').getAttribute('aria-describedby'), 'webComparisonError');
    assert.match(get('webComparisonError').textContent, /whole cents/);
    assert.equal(get('webComparisonResults').hidden, true);
    assert.equal(get('webOffers').children.length, 0);
    assert.equal(get('results').hidden, false);
  }
  setWebCost('webMonthlyOverhead', 1000000000);
  assert.equal(get('webMonthlyOverhead').getAttribute('aria-invalid'), null);
  assert.equal(get('webComparisonResults').hidden, false);
  assert.equal(webMetric(1, 'Payers for both margins').textContent, 'Out of reach');
  assert.equal(webMetric(1, 'Cash at that payer count').textContent, 'Unavailable');
  setWebCost('webPerPayer', 4);
  setWebCost('webSalesTax', 10);
  get('reset').handlers.get('click')();
  assert.equal(get('webPerPayer').value, '0');
  assert.equal(get('webSalesTax').value, '0');
  assert.equal(get('webMonthlyOverhead').value, '0');
  assert.equal(get('webSetupCost').value, '0');
  assert.equal(get('webComparisonError').textContent, '');
  get('offer21').onclick();
  assert.equal(webMetric(1, 'Cash at that payer count').textContent, '$8,959.35');
  assert.equal(get('offer21').children[1].textContent, '$238.70');
  assert.equal(get('offer22').children[1].textContent, '$158.70');
  assert.equal(get('offerCheck').children[1].textContent, '$145.07');
  get('offerCheck').onclick();
  assert.equal(get('offerCheck').getAttribute('aria-pressed'), 'true');
  assert.match(get('review').textContent, /Connect pilot/);
  get('offer21').onclick();
  assert.equal(get('offer32').children[1].textContent, '-$241.30');
  assert.match(get('firstHundred').textContent, /10 paying.*\$6\.47.*\$480\.13/);
  assert.equal(get('sizes').children.length, 4);
  assert.match(get('offerDetail').textContent, /Both margin targets met.*\$9,970.00/);
  assert.equal(get('replacementMargin').textContent, '9.52%');
  assert.equal(get('replacementCash').textContent, 'No fit, even at zero');
  set('reserveBudgetUsd', 10610);
  set('monthlyReplacementPct', 8);
  assert.equal(get('profit').textContent, '$951.55');
  assert.equal(get('replacementCash').textContent, '8.00%');
  assert.match(get('replacementSummary').textContent, /8.00%.*\$320.00.*\$333.33.*160 replacement starts and 0 other starts/);
  set('reserveBudgetUsd', 10734);
  set('additionalPaidStarts', 20);
  assert.equal(get('replacementCash').textContent, '8.55%');
  assert.match(get('replacementSummary').textContent, /160 replacement starts and 20 other starts/);
  assert.match(get('reserve').textContent, /\$10,690\.00/);
  set('monthlyReplacementPct', 40);
  assert.equal(get('profit').textContent, '-$328.45');
  assert.equal(get('replacementMargin').className, 'down');
  set('monthlyReplacementPct', 100.01);
  assert.match(get('error').textContent, /Payers replaced/);
  assert.equal(get('freeResults').hidden, false);
  set('monthlyReplacementPct', 0);
  set('additionalPaidStarts', 0);
  set('reserveBudgetUsd', 0);
  set('extraSupportUsd', 0.25);
  assert.equal(get('offer21').children[1].textContent, '-$11.30');
  assert.match(get('offerDetail').textContent, /fall short.*\$10,720.00/);
  get('offer22').onclick();
  set('avgCalls', 1.5);
  assert.equal(get('offer21').disabled, true);
  assert.equal(get('offer21').onclick, null);
  get('offer32').onclick();
  assert.equal(field('extraSupportUsd').value, 0.25);
  assert.equal(field('avgCalls').value, 1.5);
  set('monthlyBillableItemsCap', 4);
  assert.equal(get('bundles').hidden, true);
  get('reset').handlers.get('click')();
  assert.match(get('freeFunding').textContent, /\$3,000.00 still to fund/);
  assert.match(get('freeCapacity').textContent, /even before serving households/);
  assert.match(get('freeBankFinancial').textContent, /\$3,000.00 still to fund with zero new logins/);
  set('reserveBudgetUsd', 3000);
  assert.match(get('freeCapacity').textContent, /up to 10,000 households in total for three months/);
  assert.match(get('freeBankFinancial').textContent, /0 extra possible billed logins for 10,000 households/);
  set('reserveBudgetUsd', 3060);
  assert.match(get('freeBankFinancial').textContent, /50 extra possible billed logins.*\$1,020.00 per month.*\$3,060.00/);
  assert.match(get('freeBankWithinLimits').textContent, /Enter both/);
  setWebCost('freeRemainingItemCapacity', 20);
  setWebCost('freeDispatchUnitsCap', 25);
  assert.match(get('freeBankWithinLimits').textContent, /20 extra possible billed logins.*\$1,008.00 per month.*\$3,024.00/);
  assert.match(get('freeBankWithinLimits').textContent, /at most 10 new connections/);
  assert.match(get('freeBankWithinLimits').textContent, /dispatch allowance exceeds that cap by 5/);
  setWebCost('freeDispatchUnitsCap', 0);
  assert.match(get('freeBankWithinLimits').textContent, /0 extra possible billed logins/);
  setWebCost('freeDispatchUnitsCap', -1);
  assert.equal(get('freeBankCapacityResults').hidden, true);
  assert.equal(get('freeDispatchUnitsCap').getAttribute('aria-invalid'), 'true');
  assert.match(get('freeBankCapacityError').textContent, /remaining lifetime dispatch allowance/);
  assert.equal(get('freeResults').hidden, false);
  get('reset').handlers.get('click')();
  assert.equal(get('freeDispatchUnitsCap').value, '');
  assert.equal(get('freeRemainingItemCapacity').value, '');
  assert.equal(get('freeBankCapacityResults').hidden, false);
  set('reserveBudgetUsd', 3000);
  set('freeServiceUsd', 0);
  assert.equal(get('freeMonthly').textContent, 'Monthly costs are incomplete');
  assert.equal(get('freeRunway').textContent, '');
  assert.equal(get('freeFunding').textContent, 'Enter fixed overhead and the cost of serving a free household.');
  assert.equal(get('freeCapacity').textContent, '');
  assert.doesNotMatch(get('freeSpend').textContent, /\$/);
  set('freeServiceUsd', freeExample.freeServiceUsd);
  set('newItemsCap', 1);
  set('itemUsd', 0);
  assert.equal(get('freeMonthly').textContent, 'Monthly costs are incomplete');
  assert.equal(get('freeFunding').textContent, 'Enter rates for every billable login and call.');
  assert.doesNotMatch(get('freeSpend').textContent, /\$/);
  get('reset').handlers.get('click')();
  assert.match(get('allowance').textContent, /Test 2 logins and one live balance request.*\$238.70.*6.24%/);
  set('avgItems', 1);
  assert.equal(get('trial').textContent, 'Model 2 logins and 1 live request');
  set('monthlyBillableCallsCap', 3);
  assert.match(get('allowance').textContent, /Custom scenario/);
  assert.equal(get('trial').hidden, true);
  assert.equal(get('trial').onclick, null);
  get('reset').handlers.get('click')();
  const demandRow = name => get('demandRows').children.find(row => row.children[0].textContent === name).children
    .map(cell => cell.textContent);
  assert.equal(get('marginFloor').textContent, '1,034');
  assert.equal(get('parityFloor').textContent, '1,034');
  assert.deepEqual(demandRow('Launch reserve'), ['Launch reserve', '$11,410.00', '$10,210.00']);
  assert.deepEqual(demandRow('Heavy-use profit'), ['Heavy-use profit', '-$241.30', '$158.70']);
  assert.match(get('profitDifference').textContent, /unchanged/);
  assert.match(get('demandDecision').textContent, /falls short/);
  set('itemUsd', 0.35);
  assert.match(get('allowance').textContent, /Test 2 logins instead/);
  set('alternative-paying', 937);
  assert.match(get('profitDifference').textContent, /falls by \$136.81/);
  assert.match(get('demandDecision').textContent, /meets both margins, but earns less/);
  assert.deepEqual(demandRow('Monthly profit'), ['Monthly profit', '$1,171.55', '$1,034.74']);
  set('alternative-avgItems', 1.8);
  window.handlers.get('resize')();
  assert.equal(get('parityFloor').textContent, '969');
  assert.equal(field('alternative-paying').value, 937);
  assert.match(get('parityChange').textContent, /31 fewer payers/);
  set('alternative-paying', 969);
  assert.match(get('demandDecision').textContent, /keeps at least the current profit/);
  set('itemUsd', 0.40);
  set('alternative-includedItems', 1);
  assert.equal(get('alternativeResults').hidden, true);
  assert.match(get('alternativeError').textContent, /Average billed logins/);
  assert.equal(field('alternative-avgItems').getAttribute('aria-invalid'), 'true');
  assert.equal(field('avgItems').getAttribute('aria-invalid'), null);
  assert.equal(field('avgItems').value, 2);
  assert.equal(field('paying').value, 1000);
  assert.equal(get('profit').textContent, '$1,071.55');
  assert.equal(get('results').hidden, false);
  set('monthlyBillableItemsCap', 4);
  assert.equal(get('alternativeResults').hidden, false);
  assert.equal(field('alternative-avgItems').getAttribute('aria-invalid'), null);
  assert.deepEqual(demandRow('Billing ceiling'), ['Billing ceiling', '4', '2']);
  set('alternative-paying', 10001);
  assert.match(get('alternativeError').textContent, /cannot exceed all households/);
  set('alternative-paying', '');
  assert.match(get('alternativeError').textContent, /Expected paying households/);
  get('resetAlternative').handlers.get('click')();
  assert.equal(get('alternativeResults').hidden, false);
  assert.equal(field('monthlyBillableItemsCap').value, 4);
  assert.equal(field('alternative-paying').value, 1000);
  assert.equal(get('marginFloor').textContent, '1,763');
  set('includedItems', 1);
  assert.equal(get('alternatives').hidden, true);
  assert.equal(get('oneLogin').hidden, false);
  set('includedItems', 3);
  set('households', 1000);
  set('avgItems', 1.8);
  set('monthlyBillableItemsCap', 3);
  set('alternative-avgItems', 2);
  assert.equal(get('alternatives').hidden, false);
  assert.equal(get('parityFloor').textContent, 'Out of reach');
  assert.equal(get('marginFloor').textContent, '662');
  set('itemUsd', 100);
  assert.equal(get('marginFloor').textContent, 'Out of reach');
  set('paying', 0);
  assert.equal(field('alternative-paying').value, 0);
  assert.match(get('demandDecision').textContent, /falls short/);
  get('reset').handlers.get('click')();
  assert.equal(field('alternative-avgItems').value, 2);
  assert.equal(get('trial').hidden, false);
  get('trial').onclick();
  assert.equal(field('includedItems').value, 2);
  assert.equal(field('monthlyBillableItemsCap').value, 2);
  assert.equal(field('includedCalls').value, 1);
  assert.equal(field('monthlyBillableCallsCap').value, 1);
  assert.equal(get('annualBand').textContent, '$48.99 to $59.87');
  assert.equal(get('monthlyBand').textContent, '$4.17 to $6.99');
  assert.equal(get('discountResults').hidden, false);
  assert.equal(get('discountProfit').textContent, '$962.05');
  assert.equal(get('discountDifference').textContent, '$109.50 less each month');
  assert.equal(get('discountFloor').textContent, '955');
  assert.equal(get('discountParity').textContent, '1,056');
  assert.equal(get('discountCash').textContent, '$10,360.32');
  assert.equal(get('discountFunding').textContent, 'No funding entered.');
  assert.match(get('discountDemand').textContent, /56 more/);
  assert.match(get('requiredPaying').textContent, /955 of 10,000 households need to pay/);
  assert.match(get('reserve').textContent, /\$9,970.00/);
  assert.equal(get('allowance').focused, true);
  assert.equal(get('trial').hidden, true);
  assert.equal(field('alternative-includedItems').value, 1);
  assert.equal(field('alternative-avgItems').value, 1);
  assert.match(get('allowance').textContent, /full login allowance meets both margins/);
  get('reset').handlers.get('click')();
  assert.match(get('reserve').textContent, /\$11,410.00.*3 months.*\$1,000.00.*\$2,470.00/);
  set('extraBankInvoices', 1);
  set('otherProviderAdvanceUsd', 20);
  assert.match(get('reserve').textContent, /\$12,790.00.*\$1,380.00 in extra provider payments/);
  assert.match(get('freeSpend').textContent, /\$3,020.00/);
  assert.match(get('freeRunway').textContent, /\$20.00 in extra provider payments/);
  get('reset').handlers.get('click')();
  set('payoutLagMonths', 4);
  assert.match(get('reserve').textContent, /\$13,880.00.*4 months/);
  get('reset').handlers.get('click')();
  assert.match(get('annualWindow').textContent, /No discounted annual price/);
  assert.match(get('requiredPaying').textContent, /1,763 of 10,000 households need to pay \(17.63%\)/);
  assert.match(get('curveInfo').textContent, /breaks even at 1,319/);
  assert.match(get('stressSummary').textContent, /28-day month.*12 paid months.*-\$241\.30.*5% target/);
  assert.equal(get('itemCeiling').textContent, '$0.2558');
  assert.equal(get('callCeiling').textContent, 'No rate fits');
  assert.match(get('sponsorship').textContent, /No additional free bank logins/);
  assert.equal(get('comparisons').children.length, 5);
  set('iosFeePct', 0);
  assert.equal(get('results').hidden, true);
  assert.equal(get('demandLink').hidden, true);
  assert.equal(get('offersLink').hidden, true);
  assert.equal(get('priceLink').hidden, true);
  assert.equal(get('webChannelLink').hidden, true);
  assert.equal(get('mixLink').hidden, true);
  assert.equal(get('mixResults').hidden, true);
  assert.equal(get('webComparisonResults').hidden, true);
  assert.equal(get('connectionLink').hidden, true);
  assert.equal(get('modelConnectionCap').onclick, null);
  assert.equal(get('scaleLink').hidden, true);
  assert.equal(get('ratesLink').hidden, true);
  assert.equal(get('costsLink').hidden, true);
  assert.equal(get('freeResults').hidden, false);
  assert.match(get('error').textContent, /positive costs for iOS fee/);
  assert.equal(field('iosFeePct').getAttribute('aria-invalid'), 'true');
  set('iosFeePct', 15);
  assert.equal(get('results').hidden, false);
  assert.equal(get('demandLink').hidden, false);
  assert.equal(get('callCeiling').textContent, '$0.1505');
  assert.match(get('sponsorship').textContent, /352 extra bank logins/);
  assert.equal(get('comparisons').children.length, 4);
  set('paying', 0);
  assert.match(get('annualWindow').textContent, /Enter a paid household count/);
  assert.equal(get('webComparisonResults').hidden, true);
  assert.match(get('webComparisonStatus').textContent, /Enter a paying household count/);
  assert.equal(get('mixResults').hidden, false);
  assert.equal(get('mixChart').hidden, true);
  assert.equal(get('mixDownside').hidden, true);
  assert.equal(get('mixDownsideRows').children.length, 0);
  assert.equal(get('mixFirstFees').textContent, '');
  assert.match(get('mixVerdict').textContent, /No subscriptions.*Fixed costs/);
  assert.match(get('mixThreshold').textContent, /Enter a paying household count/);
  assert.doesNotMatch(get('mixMargin').textContent, /NaN|Infinity/);
  assert.equal(get('mixRanges').children.length, 0);
  setWebCost('annualWebPct', 12.34);
  get('reset').handlers.get('click')();
  assert.equal(get('annualWebPct').value, '50');
  assert.equal(field('includedItems').value, 3);
  assert.equal(field('monthlyBillableItemsCap').value, 3);
  assert.equal(field('monthlyBillableItemsCap').step, '1');
  set('monthlyBillableItemsCap', 4);
  assert.match(fullUse().children[2].textContent, /4 billed bank logins per paying household per month/);
  const replacementCurve = stressPoints();
  set('monthlyBillableItemsCap', 3);
  assert.notEqual(stressPoints(), replacementCurve);
  assert.match(fullUse().children[2].textContent, /3 billed bank logins per paying household per month/);
  set('avgItems', 3.25);
  assert.match(get('error').textContent, /Average billed logins cannot exceed the monthly billed login ceiling/);
  assert.equal(field('monthlyBillableItemsCap').getAttribute('aria-invalid'), 'true');
  assert.equal(get('freeResults').hidden, false);
  get('reset').handlers.get('click')();
  set('fixedUsd', 788.9342);
  assert.ok(evaluate({ ...example, fixedUsd: 788.9342 }).base.marginPct < 20);
  assert.equal(get('margin').textContent, '<20.00%');
  assert.equal(get('result').textContent, 'Below the margin requirement');
  set('monthlyBillableItemsCap', 4);
  set('fixedUsd', 321.109);
  assert.equal(fullUse().children[1].textContent, '−<$0.01');
  assert.equal(get('result').textContent, 'A loss at full use');
  set('paying', 10001);
  assert.match(get('error').textContent, /Paying households cannot exceed all households/);
  assert.equal(field('paying').getAttribute('aria-invalid'), 'true');
  assert.equal(get('freeResults').hidden, false);
  set('monthlyUsd', '');
  assert.match(get('error').textContent, /Monthly price/);
  assert.equal(get('freeResults').hidden, false);
  set('pendingItems', 1);
  assert.match(get('freeSpend').textContent, /^1 billable bank login /);
  get('reset').handlers.get('click')();
  assert.equal(field('paying').getAttribute('aria-invalid'), null);
  assert.equal(get('profit').textContent, '$1,071.55');
  get('offer21').onclick();
  assert.equal(field('unsettledItemCap').value, 0);
  assert.equal(field('unsettledItemCap').min, '0');
  assert.equal(field('unsettledItemCap').step, '1');
  assert.equal(get('connectionMarginLimit').textContent, '118');
  assert.equal(get('connectionFundedLimit').textContent, 'No fit, even at zero');
  assert.match(get('connectionCohort').textContent, /all 1,000 paying households.*2,000 extra possible billed logins/);
  assert.equal(get('connectionStress').textContent, '-$561.30 · -14.68%');
  assert.match(get('openingSummary').textContent, /Hold.*everyone connects.*-\$561\.30/);
  assert.equal(get('openingMinimum').textContent, '4,041 of 10,000');
  assert.match(get('openingMinimumCash').textContent, /8,082.*\$40,864\.17.*More cash needed/);
  assert.equal(get('connectionCash').textContent, '$12,370.00');
  assert.equal(get('connectionRate').textContent, '$0.2118');
  assert.equal(get('connectionLateRow').hidden, true);
  assert.equal(get('connectionMargins').textContent, 'At least one margin falls short.');
  set('reserveBudgetUsd', 9970);
  assert.equal(get('connectionFundedLimit').textContent, '0');
  set('reserveBudgetUsd', 10111.6);
  assert.equal(get('connectionFundedLimit').textContent, '118');
  assert.equal(get('discountFunding').textContent, '$248.72 still to fund');
  set('reserveBudgetUsd', 12370);
  assert.equal(get('connectionCashStatus').textContent, 'Covered by entered cash.');
  set('pendingCostsUsd', 0.0001);
  assert.equal(get('connectionCash').textContent, '$12,370.0001');
  assert.equal(get('connectionCashStatus').textContent, 'More cash is needed.');
  assert.equal(get('discountCash').textContent, '$10,360.3201');
  assert.match(get('reserve').textContent, /\$9,970\.0001/);
  assert.match(get('offerDetail').textContent, /\$9,970\.0001/);
  assert.match(get('freeSpend').textContent, /\$3,000\.0001/);
  assert.match(get('connectionCurrent').textContent, /including canceled plans/);
  set('reserveBudgetUsd', 12370.0001);
  assert.equal(get('connectionCashStatus').textContent, 'Covered by entered cash.');
  set('pendingCostsUsd', 0);
  set('reserveBudgetUsd', 12370);
  set('legacyItems', 2);
  set('pendingItems', 1);
  const assumptions = fields.filter(node => !node.id.startsWith('alternative-') && node.id !== 'unsettledItemCap');
  const valuesBeforeModeling = assumptions.map(node => node.value);
  assert.equal(get('modelConnectionCap').textContent, 'Model 2,000 extra possible billed logins');
  get('modelConnectionCap').onclick();
  assert.equal(field('unsettledItemCap').value, 2000);
  assert.deepEqual(assumptions.map(node => node.value), valuesBeforeModeling);
  assert.equal(get('connectionCurrent').focused, true);
  assert.match(get('connectionCurrent').textContent, /current forecast models 2,000 extra possible billed logins/);
  assert.equal(get('modelConnectionCap').hidden, true);
  set('unsettledItemCap', 2500);
  assert.match(get('connectionCohort').textContent, /2,500.*keep the larger cap already entered/);
  assert.equal(get('modelConnectionCap').hidden, true);
  set('unsettledItemCap', 0.5);
  assert.equal(field('unsettledItemCap').getAttribute('aria-invalid'), 'true');
  assert.match(get('error').textContent, /Extra possible billed logins/);
  assert.equal(get('freeResults').hidden, false);
  get('reset').handlers.get('click')();
  set('paying', 0);
  assert.match(get('connectionUnavailable').textContent, /Enter a paying household count/);
  assert.match(get('openingSummary').textContent, /Enter a paying household count/);
  set('paying', 1000);
  get('offer21').onclick();
  set('itemUsd', 0.2118);
  assert.match(get('openingSummary').textContent, /needs \$10,111\.60/);
  set('reserveBudgetUsd', 10111.60);
  assert.match(get('openingSummary').textContent, /Allow for 2,000 extra possible billed logins/);
  get('modelConnectionCap').onclick();
  assert.match(get('openingSummary').textContent, /Modeled costs covered/);
  get('openingServiceDays').value = 14;
  get('openingServiceDays').handlers.get('input')();
  assert.match(get('openingSummary').textContent, /Hold.*14-day/);
  get('openingOtherItems').value = 3000;
  get('openingOtherItems').handlers.get('input')();
  assert.match(get('connectionCohort').textContent, /3,000.*other attempts.*14 days.*5,000/);
  assert.equal(get('modelConnectionCap').textContent, 'Model 5,000 extra possible billed logins');
  get('openingOtherItems').value = -1;
  get('openingOtherItems').handlers.get('input')();
  assert.equal(get('openingOtherItems').getAttribute('aria-invalid'), 'true');
  assert.equal(get('connectionResults').hidden, true);
  assert.equal(get('results').hidden, false);
  get('openingServiceDays').value = '';
  get('openingOtherItems').value = '';
  get('openingOtherItems').handlers.get('input')();
  set('fixedUsd', 20000);
  assert.equal(get('openingMinimum').textContent, 'Out of reach');
  assert.match(get('openingSummary').textContent, /Hold/);
  assert.equal(get('modelConnectionCap').hidden, true);

  get('reset').handlers.get('click')();
  get('offerCheck').onclick();
  set('lossesPct', 4);
  set('worstLossesPct', 4);
  set('extraSupportUsd', 0.25);
  assert.equal(get('connectionLateRow').hidden, false);
  assert.equal(get('connectionTotalRow').hidden, false);
  assert.equal(get('connectionCash').textContent, '$13,360.00');
  assert.equal(get('connectionLate').textContent, '$3,453.34');
  assert.equal(get('connectionTotal').textContent, '$16,813.34');
  assert.match(get('offerCheck').children[3].textContent, /Bank bill \$960\.00 · Connect/);
  assert.match(get('offer22').children[3].textContent, /Bank bill \$960\.00 · Calendar comparison/);
  assert.equal(get('closedSales').hidden, false);
  assert.match(get('closedSalesEstimate').textContent, /1,000 of 1,000 payers remain after 12 months/);
  set('monthlyReplacementPct', 10);
  assert.match(get('closedSalesEstimate').textContent, /282 of 1,000 payers remain after 12 months/);
  assert.match(get('closedSalesProfit').textContent, /at least one margin falls short/i);
  assert.equal(get('closedSalesProfit').className, 'down');
  set('monthlyReplacementPct', 0);
  assert.match(get('connectionTotalNote').textContent, /1,000 checkouts/);
  assert.match(get('connectionTotalStatus').textContent, /\$16,813\.34 still to fund/);
  set('iosFeePct', 15);
  set('itemUsd', 0.10);
  set('unsettledItemCap', 2000);
  set('reserveBudgetUsd', 12013.3399);
  assert.match(get('openingSummary').textContent, /Hold.*late approvals.*\$12,013\.34/);
  assert.equal(get('openingSummary').className, 'warn');
  assert.equal(get('connectionTotalStatus').textContent, '$0.0001 still to fund.');
  set('reserveBudgetUsd', 12013.34);
  assert.match(get('connectionTotalStatus').textContent, /Both cash amounts are covered/);
  assert.match(get('openingSummary').textContent, /Enter service days/);
  set('monthlyBillableCallsCap', 4);
  assert.equal(get('connectionTotalRow').hidden, false);
  assert.equal(get('openingSummary').className, 'warn');
  get('reset').handlers.get('click')();
  assert.equal(get('connectionTotalRow').hidden, true);
  assert.equal(get('connectionTotalNote').hidden, true);
  assert.equal(get('closedSales').hidden, true);
  set('monthlyUsd', -1);
  assert.equal(get('retentionLink').hidden, true);
});
