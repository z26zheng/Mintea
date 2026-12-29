import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  connectionCapacity, evaluate, example, observedCostIssues,
} from '../scripts/pricing/households.mjs';
import { checkEconomics, reviewExample, scenarioId } from '../scripts/pricing/decision.mjs';

const funded = { ...example, reserveBudgetUsd: 10111.60 };

test('a profitable paid plan may be unable to afford all simultaneous bank connections', () => {
  const cap = connectionCapacity(funded);
  assert.equal(cap.unsettledItemCap, 0);
  assert.equal(cap.marginLimit, 118);
  assert.equal(cap.fundedLimit, 118);
  assert.equal(cap.allNewCap, 2000);
  assert.equal(cap.allNewStressProfitUsd.toFixed(2), '-561.30');
  assert.equal(cap.allNewStressMarginPct.toFixed(2), '-14.68');
  assert.equal(cap.allNewMeetsMargins, false);
  assert.equal(cap.allNewStressMeetsTarget, false);
  assert.equal(cap.allNewReserveCovered, false);
  assert.equal(cap.allNewReserveUsd, 12370);
  assert.equal(cap.allNewRateCeilingUsd, 0.2118);

  const admitted = evaluate({ ...funded, unsettledItemCap: cap.marginLimit });
  assert.equal(admitted.stress.meetsTarget, true);
  assert.equal(admitted.stress.profitUsd.toFixed(2), '191.50');
  assert.equal(admitted.base.launchReserveUsd, 10111.6);
  assert.equal(admitted.base.reserveCovered, true);
  const denied = evaluate({ ...funded, unsettledItemCap: cap.marginLimit + 1 });
  assert.equal(denied.stress.marginPct.toFixed(2), '5.00');
  assert.equal(denied.stress.meetsTarget, false);
  assert.equal(denied.base.reserveCovered, false);
  assert.equal(connectionCapacity({ ...funded, reserveBudgetUsd: 10111.5999 }).fundedLimit, 117);
  assert.equal(connectionCapacity({ ...funded, reserveBudgetUsd: 9970 }).fundedLimit, 0);
  assert.equal(connectionCapacity({ ...funded, reserveBudgetUsd: 9969.9999 }).fundedLimit, null);
  assert.equal(connectionCapacity({ ...funded, reserveBudgetUsd: 12370 }).allNewReserveCovered, true);
  assert.equal(connectionCapacity({ ...funded, itemUsd: 0.2118 }).allNewMeetsMargins, true);
  assert.equal(connectionCapacity({ ...funded, itemUsd: 0.2119 }).allNewMeetsMargins, false);
});

test('price the total hold through zero sales, invoice minimums, cash advances and partial adoption', () => {
  for (const patch of [
    {}, { paying: 0 }, { paying: 25 }, { annualPct: 100, extraBankInvoices: 1 },
    { minimumUsd: 870 }, { itemMinimumUsd: 790, callMinimumUsd: 100 },
    { otherProviderAdvanceUsd: 1200, payoutLagMonths: 6 }, { monthlyBillableItemsCap: 4 },
  ]) {
    const input = { ...funded, legacyItems: 3, unsettledItemCap: 37, ...patch };
    const equivalent = { ...input, legacyItems: 40, unsettledItemCap: 0 };
    assert.deepEqual(evaluate(input), evaluate(equivalent));
  }
  const oversized = { ...funded, legacyItems: 15, unsettledItemCap: 2500, extraBankInvoices: 2 };
  const reported = connectionCapacity(oversized);
  assert.equal(reported.allNewCap, 2500);
  assert.equal(reported.allNewReserveUsd, evaluate(oversized).base.launchReserveUsd);
  assert.equal(reported.allNewStressProfitUsd, evaluate(oversized).stress.profitUsd);
  assert.equal(reported.marginLimit, 103);
});

test('the highest affordable total respects both margins and all cash constraints', () => {
  for (const patch of [
    { minimumUsd: 899 }, { itemMinimumUsd: 801, callMinimumUsd: 70 },
    { extraBankInvoices: 2, reserveBudgetUsd: 11907 }, { minimumMarginPct: 24 },
    { legacyItems: 120 }, { minimumMarginPct: 1 }, { paying: 10000, reserveBudgetUsd: 160000 },
    { fixedUsd: 1200 }, { extraSupportUsd: 0.25 }, { avgItems: 1.7, extraCalls: 14 },
  ]) {
    const scenario = { ...funded, ...patch };
    const capacity = connectionCapacity(scenario);
    for (const [bound, cash] of [[capacity.marginLimit, false], [capacity.fundedLimit, true]]) {
      const fits = unsettledItemCap => {
        const result = evaluate({ ...scenario, minimumMarginPct: Math.max(scenario.minimumMarginPct, 20), unsettledItemCap });
        return result.base.meetsTarget && result.stress.meetsTarget && (!cash || result.base.reserveCovered);
      };
      if (bound !== null) assert.equal(fits(bound), true);
      assert.equal(fits(bound === null ? 0 : bound + 1), false);
    }
  }
});

test('private review binds the cap to current evidence and never discounts a reconciled invoice', () => {
  const now = new Date('2026-12-27T00:00:00Z');
  const evidence = Object.fromEntries(Object.keys(reviewExample).map(key => [key, '2026-12-27']));
  const plan = { ...funded, unsettledItemCap: 1 };
  evidence.reviewedScenario = scenarioId(funded);
  assert.deepEqual(checkEconomics(plan, evidence, now).blockers, ['reviewedScenario']);
  evidence.reviewedScenario = scenarioId(plan);
  const report = checkEconomics(plan, evidence, now);
  assert.equal(report.economicsPass, true);
  assert.deepEqual(report.connectionCapacity, connectionCapacity(plan));
  delete evidence.connectionExposureReviewedOn;
  assert.deepEqual(checkEconomics(plan, evidence, now).blockers, ['connectionExposureReviewedOn']);
  const month = {
    households: 10000, payingHouseholds: 1000, acquisitionCents: 0, paidStarts: 0, serviceCents: 1, overheadCents: 1,
    serviceByCohort: { freeCents: 0, paidCents: 1 },
    providerCents: 80040, providerUsage: { billedLogins: 2001, billedCalls: 0, bankCents: 80040 },
  };
  assert.deepEqual(observedCostIssues(plan, month), ['provider_volume']);
  assert.deepEqual(observedCostIssues({ ...plan, legacyItems: 1 }, month), []);
});

test('uncertain bank exposure needs a whole, explicitly reviewed service ceiling', () => {
  const old = { ...funded };
  delete old.unsettledItemCap;
  assert.throws(() => connectionCapacity(old), /unsettledItemCap/);
  for (const unsettledItemCap of [-1, 0.1, null, Infinity, '1', 100000000001]) {
    assert.throws(() => connectionCapacity({ ...example, unsettledItemCap }), /unsettledItemCap/);
  }
  assert.deepEqual(connectionCapacity({ ...funded, paying: 0 }), { reason: 'no_subscribers' });
  assert.deepEqual(connectionCapacity({ ...funded, itemUsd: 0 }), { reason: 'missing_costs' });
});

test('the first funded month has to cover every new bank even as the paying share changes', () => {
  const cap = connectionCapacity(funded);
  assert.deepEqual(cap.allNewMinimum, {
    paying: 4041, unsettledItemCap: 8082, launchReserveUsd: 40864.17, reserveCovered: false,
  });
  for (const patch of [
    {}, { reserveBudgetUsd: 40864.17 }, { itemMinimumUsd: 2200, callMinimumUsd: 200 },
    { unsettledItemCap: 5000, itemUsd: 0.22 }, { avgItems: 0.5, avgCalls: 0.1, legacyItems: 110 },
    { monthlyBillableItemsCap: 3, minimumUsd: 300 }, { itemUsd: 0.2118, extraBankInvoices: 1 },
    { minimumMarginPct: 45 }, { households: 100, paying: 60 }, { monthlyReplacementPct: 8 },
    { paying: 1, households: 100000000, monthlyBillableItemsCap: 1000, itemUsd: 0.0001 },
  ]) {
    const input = { ...funded, ...patch };
    const minimum = connectionCapacity(input).allNewMinimum;
    const at = paying => connectionCapacity({ ...input, paying });
    if (!minimum) {
      assert.equal(at(input.households).allNewMeetsMargins, false);
      continue;
    }
    const checked = at(minimum.paying);
    assert.equal(checked.allNewMeetsMargins, true);
    assert.notEqual(at(minimum.paying - 1).allNewMeetsMargins, true);
    assert.equal(minimum.launchReserveUsd, checked.allNewReserveUsd);
    assert.equal(minimum.reserveCovered, checked.allNewReserveCovered);
    assert.equal(minimum.unsettledItemCap, Math.max(input.unsettledItemCap, minimum.paying * input.monthlyBillableItemsCap));
  }
});

test('an ordinary pass cannot clear a simultaneous opening with underfunded or unreviewed charges', () => {
  const day = new Date().toISOString().slice(0, 10);
  const input = (scenario, opening = { minimumPaidServiceDays: 28, otherUnsettledItems: 0 }) => ({ scenario, opening, evidence: {
    ...Object.fromEntries(Object.keys(reviewExample).map(key => [key, day])), reviewedScenario: scenarioId(scenario, opening),
  } });
  const check = (review, expected, status = 1) => {
    const result = spawnSync(process.execPath, ['scripts/pricing.mjs', '--check-opening'], {
      input: JSON.stringify(review), encoding: 'utf8',
    });
    assert.equal(result.status, status, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { openingCostPass: status === 0, blockers: expected });
  };
  const reviewed = input(funded);
  assert.equal(checkEconomics(funded, reviewed.evidence, new Date(), reviewed.opening).economicsPass, true);
  check(reviewed, ['opening_exceeds_reviewed_cap', 'opening_margin', 'opening_reserve']);
  check(input({ ...funded, reserveBudgetUsd: 12370 }), ['opening_exceeds_reviewed_cap', 'opening_margin']);
  const negotiated = { ...funded, itemUsd: 0.2118 };
  check(input(negotiated), ['opening_exceeds_reviewed_cap']);
  const covered = { ...negotiated, unsettledItemCap: 2000 };
  check({ ...input(negotiated), scenario: covered }, ['reviewedScenario']);
  check(input(covered), [], 0);
  check(input({ ...covered, monthlyUsd: 4.98 }), ['unreviewed_offer']);
  check(input({ ...covered, reserveBudgetUsd: 10111.5999 }), ['launch_reserve', 'opening_reserve']);
  const missing = input(covered);
  missing.evidence.connectionExposureReviewedOn = null;
  check(missing, ['connectionExposureReviewedOn']);
});

test('a late annual opening earns less without losing any Item, call or cash obligation', () => {
  const plan = { ...funded, annualPct: 100, itemUsd: 0.20, unsettledItemCap: 2000, reserveBudgetUsd: 20000 };
  const at = minimumPaidServiceDays => connectionCapacity(plan, { minimumPaidServiceDays, otherUnsettledItems: 0 });
  const full = at(28);
  const late = at(14);
  assert.equal(full.allNewMeetsMargins, true);
  assert.equal(full.allNewStressProfitUsd.toFixed(2), '238.70');
  assert.equal(late.allNewMeetsMargins, false);
  assert.equal(late.allNewStressProfitUsd.toFixed(2), '-1042.31');
  assert.equal(late.allNewBaseProfitUsd.toFixed(2), '-669.47');
  assert.equal(late.allNewReserveUsd, full.allNewReserveUsd);
  assert.equal(late.allNewRateCeilingUsd, null);
  assert.equal(at(0).allNewStressMarginPct, null);
  assert.equal(at(0).allNewMeetsMargins, false);
  assert.equal(at(0).allNewMinimum, null);
  // Everyone starts by the billed cap even if ordinary paid use averages a single login.
  const lightUse = { ...plan, avgItems: 1 };
  assert.equal(connectionCapacity(lightUse, { minimumPaidServiceDays: 14, otherUnsettledItems: 0 }).allNewBaseProfitUsd,
    late.allNewBaseProfitUsd);
});

test('the opening CLI requires both inputs, combines earlier holds and binds the evidence', () => {
  const day = new Date().toISOString().slice(0, 10);
  const scenario = { ...funded, annualPct: 100, itemUsd: 0.16, unsettledItemCap: 3000, reserveBudgetUsd: 10000 };
  const input = opening => ({ scenario, opening, evidence: {
    ...Object.fromEntries(Object.keys(reviewExample).map(key => [key, day])), reviewedScenario: scenarioId(scenario, opening),
  } });
  const run = (review, mode = '--check-opening') =>
    spawnSync(process.execPath, ['scripts/pricing.mjs', mode], { input: JSON.stringify(review), encoding: 'utf8' });
  const decide = (review, blockers) => {
    const result = run(review);
    assert.equal(result.status, blockers.length ? 1 : 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { openingCostPass: blockers.length === 0, blockers });
  };
  assert.equal(run(input(undefined), '--check').status, 0);
  decide(input(undefined), ['opening_assumptions_unverified']);
  decide(input({ minimumPaidServiceDays: 28, otherUnsettledItems: null }), ['opening_assumptions_unverified']);
  const full = { minimumPaidServiceDays: 28, otherUnsettledItems: 0 };
  const verified = input(full);
  decide(verified, []);
  assert.equal(run(verified, '--id').stdout.trim(), verified.evidence.reviewedScenario);
  assert.ok(run(verified, '--html-input').stdout.includes('const initialOpening = ' + JSON.stringify(full) + ';'));
  decide(input({ ...full, minimumPaidServiceDays: 14 }), ['opening_margin']);
  decide(input({ ...full, minimumPaidServiceDays: 0 }), ['opening_margin']);

  const carry = { ...full, otherUnsettledItems: 3000 };
  const result = connectionCapacity(scenario, carry);
  assert.equal(result.openingRequiredItemCap, 5000);
  assert.equal(result.allNewCap, 5000);
  assert.equal(result.allNewStressProfitUsd.toFixed(2), '-81.30');
  assert.equal(result.allNewReserveUsd, 10930);
  decide(input(carry), ['opening_exceeds_reviewed_cap', 'opening_margin', 'opening_reserve']);
  decide({ ...verified, opening: carry },
    ['reviewedScenario', 'opening_exceeds_reviewed_cap', 'opening_margin', 'opening_reserve']);
  for (const opening of [null, { minimumPaidServiceDays: 28 },
    { ...full, minimumPaidServiceDays: 29 }, { ...full, minimumPaidServiceDays: 1.5 },
    { ...full, otherUnsettledItems: -1 }, { ...full, otherUnsettledItems: 0.5 },
    { ...full, otherUnsettledItems: 'PRIVATE' }, { ...full, PRIVATE: 'account' }]) {
    const result = run({ ...verified, opening });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /PRIVATE/);
  }
});
