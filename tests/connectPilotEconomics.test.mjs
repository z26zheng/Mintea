import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { example, evaluate, connectionCapacity, bankRateCeilings, connectPilot, pilotAllowance, connectPilotCode } from '../scripts/pricing/households.mjs';
import { checkConnectPilot, scenarioId, reviewExample } from '../scripts/pricing/decision.mjs';

const plan = { ...example, ...connectPilot, lossesPct: 4, worstLossesPct: 4, extraSupportUsd: 0.25 };
const days = { minimumPaidServiceDays: 28, otherUnsettledItems: 0 };
const run = (flag, input) => spawnSync(process.execPath, ['scripts/pricing.mjs', flag],
  { encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input) });

test('Connect research funds two possible attempts for one success and reproduces downside sensitivities', () => {
  const sample = JSON.parse(run('--example-connect').stdout);
  // Retain the old flat-overhead sensitivities below as a control. The
  // published Connect worksheet now budgets the full operating envelope.
  assert.deepEqual(sample.scenario, { ...plan, fixedUsd: 1062.42, otherProviderUsd: 4.64, pendingCostsUsd: 114.24 });
  const projected = evaluate(sample.scenario);
  assert.equal(projected.base.profitUsd.toFixed(2), '560.36');
  assert.equal(projected.stress.profitUsd.toFixed(2), '-610.03');
  assert.equal(projected.stress.targetPaying, 2200);
  assert.equal(plan.includedCalls, 1);
  assert.equal(plan.monthlyBillableCallsCap, 2);
  assert.equal(run('--check-connect', sample).status, 1);
  for (const [changes, profit, downside, minimum, opening] of [
    [{}, '1027.42', '-142.97', 1500, '-942.97'],
    [{ iosFeePct: 15 }, '1424.60', '427.57', 809, '-372.43'],
    [{ itemUsd: 0.30, callUsd: 0.10 }, '1217.42', '17.03', 1210, '-582.97'],
    [{ itemUsd: 0.30, callUsd: 0.10, iosFeePct: 15 }, '1614.60', '587.57', 716, '-12.43'],
    [{ monthlyUsd: 5.99, annualUsd: 59.99 }, '1663.42', '359.21', 885, '-440.79'],
  ]) {
    const input = { ...plan, ...changes };
    const { base, stress } = evaluate(input);
    assert.equal(base.profitUsd.toFixed(2), profit);
    assert.equal(stress.profitUsd.toFixed(2), downside);
    assert.equal(Math.max(base.targetPaying, stress.targetPaying), minimum);
    assert.equal(connectionCapacity(input, days).allNewStressProfitUsd.toFixed(2), opening);
  }
  assert.equal(bankRateCeilings(plan).itemUsd, 0.2334);
  assert.equal(connectionCapacity(plan, days).allNewRateCeilingUsd, 0.1167);
  assert.equal(evaluate(plan).base.launchReserveUsd, 10960);
});

test('a reviewed, funded scenario only passes the Connect check for the actual offer with sufficient attempts', () => {
  const day = new Date().toISOString().slice(0, 10);
  const input = { ...plan, itemUsd: 0.09, reserveBudgetUsd: 20000, unsettledItemCap: 2000 };
  const evidence = scenario => ({ ...Object.fromEntries(Object.keys(reviewExample).map(key => [key, day])),
    reviewedScenario: scenarioId(scenario, days) });
  const result = run('--check-connect', { scenario: input, opening: days, evidence: evidence(input) });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { connectCostPass: true, blockers: [] });
  for (const change of [{ monthlyBillableCallsCap: 1 }, { includedCalls: 2 }, { annualUsd: 49.98 },
    { includedItems: 1 }, { monthlyUsd: 5.99 }, { minimumMarginPct: 19 }]) {
    const altered = { ...input, ...change };
    const checked = checkConnectPilot(altered, evidence(altered), new Date(), days);
    assert.equal(checked.connectCostPass, false);
    assert.ok(checked.blockers.includes('connect_offer_or_attempt_budget'));
  }
  assert.ok(checkConnectPilot({ ...input, callUsd: 0.10 }, evidence(input), new Date(), days).blockers.includes('reviewedScenario'));
  assert.ok(checkConnectPilot(input, evidence(input), new Date(), { ...days, minimumPaidServiceDays: 1 })
    .blockers.includes('opening_margin'));
});

test('neither the full opening nor the calculator can forget a funded retry', () => {
  for (const monthlyBillableCallsCap of [2, 3, 4]) {
    const input = { ...plan, minimumMarginPct: 30, monthlyBillableCallsCap, avgCalls: 0, itemUsd: 0.05, iosFeePct: 15, reserveBudgetUsd: 20000 };
    const selected = pilotAllowance(input);
    assert.equal(selected.code, connectPilotCode);
    assert.equal(selected.includedCalls, 1);
    assert.equal(selected.monthlyBillableCallsCap, monthlyBillableCallsCap);
    assert.equal(selected.stressProfitUsd, evaluate(input).stress.profitUsd);
    const light = connectionCapacity(input, days);
    const all = connectionCapacity({ ...input, avgCalls: monthlyBillableCallsCap }, days);
    assert.ok(light.allNewMinimum);
    assert.deepEqual(light.allNewMinimum, all.allNewMinimum);
    assert.equal(light.allNewRateCeilingUsd, all.allNewRateCeilingUsd);
    assert.equal(light.allNewBaseProfitUsd, all.allNewBaseProfitUsd);
    assert.equal(light.allNewBaseProfitUsd, evaluate({ ...input, avgCalls: monthlyBillableCallsCap,
      unsettledItemCap: light.allNewCap }).base.profitUsd);
  }
  const borderline = { ...plan, itemUsd: 0.25 };
  assert.equal(pilotAllowance({ ...borderline, monthlyBillableCallsCap: 1 }).includedCalls, 1);
  assert.deepEqual(pilotAllowance(borderline), { reason: 'stress_margin' });
});

test('review evidence from the average-call opening cannot endorse a full-attempt opening', () => {
  const input = { ...plan, itemUsd: 0.09, reserveBudgetUsd: 20000, unsettledItemCap: 2000 };
  const combined = { ...input, ...days };
  const ordered = Object.keys(combined).sort().map(key => [key, combined[key]]);
  const old = createHash('sha256').update(JSON.stringify(['household-plan-opening-1', ordered])).digest('hex');
  const day = new Date().toISOString().slice(0, 10);
  const evidence = { ...Object.fromEntries(Object.keys(reviewExample).map(key => [key, day])), reviewedScenario: old };
  assert.notEqual(old, scenarioId(input, days));
  for (const mode of ['--check-connect', '--check-opening']) {
    const result = run(mode, { scenario: input, opening: days, evidence });
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stdout).blockers, ['reviewedScenario']);
  }
});
