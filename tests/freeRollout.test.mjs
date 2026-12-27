import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { release } from '../scripts/verify-production-readiness.mjs';
import { freeReviewExample, freeScenarioId } from '../scripts/pricing/decision.mjs';
import { checkFreeRollout } from '../scripts/pricing/free-rollout.mjs';
import { freeExample } from '../scripts/pricing/households.mjs';

const now = new Date('2026-12-27T16:52:51Z');
const scenario = {
  ...freeExample, households: 31, legacyItems: 43, pendingItems: 17, newItemsCap: 123,
  monthlyCallCap: 55, otherProviderUsd: 78.9101, reserveBudgetUsd: 2305.1234,
};

function inputFor(date = now, plan = scenario) {
  const stamp = date.toISOString().replace(/\.\d+Z$/, 'Z');
  const revision = 'a'.repeat(40);
  return {
    plan: {
      scenario: plan,
      evidence: {
        ...Object.fromEntries(Object.keys(freeReviewExample).map(key => [key, stamp.slice(0, 10)])),
        reviewedScenario: freeScenarioId(plan),
      },
    },
    expectedRevision: revision,
    providerBudget: { rentCastMonthlyRequestCap: 56, rentCastMonthlyCostUsd: 70, otherMonthlyCostUsd: 8.9101 },
    snapshot: {
      snapshot_schema: 1, snapshot_utc: stamp, month_utc: stamp.slice(0, 7),
      backend_release: release + '@' + revision,
      households: 31, production_saved_items: 28, production_detached_items: 15,
      production_unidentified_exchanges: 12, unattributed_removal_fences: 2,
      plaid_pilot: { spent: 3, receipt_count: 3, enabled_remaining: 123 },
      monthly: {
        plaid_balance: { enabled_service_cap: 55, service_reserved: 54, household_reserved: 54 },
        rentcast: { enabled_service_cap: 56, service_reserved: 54, household_reserved: 54 },
      },
    },
  };
}

test('checks every exposure separately at the funded bounds in the same free scenario', () => {
  const gate = inputFor();
  const score = input => checkFreeRollout(input, now);
  assert.deepEqual(score(gate), { freeRolloutPass: true, blockers: [] });
  const checks = [
    [{ households: 32 }, 'household_exposure'],
    [{ production_detached_items: 16 }, 'production_item_exposure'],
    [{ production_unidentified_exchanges: 13 }, 'pending_item_exposure'],
    [{ unattributed_removal_fences: 3 }, 'pending_item_exposure'],
    [{ plaid_pilot: { ...gate.snapshot.plaid_pilot, enabled_remaining: 124 } }, 'pilot_lifetime_exposure'],
  ];
  for (const [change, blocker] of checks) {
    assert.deepEqual(score({ ...gate, snapshot: { ...gate.snapshot, ...change } }), { freeRolloutPass: false, blockers: [blocker] });
  }
  assert.deepEqual(score({ ...gate, providerBudget: { ...gate.providerBudget, otherMonthlyCostUsd: 8.9102 } }).blockers,
    ['other_provider_funding']);
  assert.deepEqual(score(inputFor(now, { ...scenario, reserveBudgetUsd: 0 })).blockers, ['free_launch_reserve']);
});

test('pausing or lowering the caps preserves prior usage and checks counter consistency', () => {
  const gate = inputFor();
  const score = (plaid_balance, rentcast, plaid_pilot = gate.snapshot.plaid_pilot) => checkFreeRollout({
    ...gate, snapshot: { ...gate.snapshot, plaid_pilot, monthly: { plaid_balance, rentcast } },
  }, now).blockers;
  const retained = { enabled_service_cap: 0, service_reserved: 57, household_reserved: 57 };
  assert.deepEqual(score(retained, retained), ['balance_exposure', 'rentcast_exposure']);
  const empty = { enabled_service_cap: 0, service_reserved: 0, household_reserved: 0 };
  assert.deepEqual(score({ ...empty, enabled_service_cap: 56 }, { ...empty, enabled_service_cap: 57 }),
    ['balance_exposure', 'rentcast_exposure']);
  assert.deepEqual(score({ ...empty, service_reserved: 1 }, null), ['inconsistent_balance_policy', 'inconsistent_rentcast_policy']);
  assert.deepEqual(score(empty, empty, { spent: 4, receipt_count: 3, enabled_remaining: 0 }), ['inconsistent_pilot_policy']);
  assert.deepEqual(score(empty, empty, { spent: 4, receipt_count: 4, enabled_remaining: 0 }), ['pending_item_exposure']);
});

test('zero-price estimates require a verified free provider allowance covering the whole budget', () => {
  const gate = inputFor();
  const score = override => checkFreeRollout({
    ...gate, providerBudget: { ...gate.providerBudget, rentCastMonthlyCostUsd: 0, ...override },
  }, now).blockers;
  assert.deepEqual(score({}), ['unpriced_rentcast_requests']);
  assert.deepEqual(score({ confirmedFreeRentCastRequests: 55 }), ['unpriced_rentcast_requests']);
  assert.deepEqual(score({ confirmedFreeRentCastRequests: 56 }), []);
  assert.deepEqual(score({ confirmedFreeRentCastRequests: -1 }), ['missing_other_provider_budget']);
  assert.deepEqual(score({ confirmedFreeRentCastRequests: null }), ['missing_other_provider_budget']);
  assert.deepEqual(score({ rentCastMonthlyCostUsd: 0.0001 }), []);
  gate.snapshot.monthly.rentcast = { enabled_service_cap: 0, service_reserved: 0, household_reserved: 0 };
  assert.deepEqual(score({ rentCastMonthlyRequestCap: 0 }), []);
});

test('subtracts pilot units privately accounted for in this same snapshot', () => {
  const gate = inputFor();
  gate.snapshot.plaid_pilot = { spent: 5, receipt_count: 5, enabled_remaining: 0 };
  assert.deepEqual(checkFreeRollout(gate, now).blockers, ['pending_item_exposure']);
  const review = { snapshotUtc: gate.snapshot.snapshot_utc, spent: 5, accountedUnits: 2 };
  assert.equal(checkFreeRollout({ ...gate, pilotReconciliation: review }, now).freeRolloutPass, true);
  for (const patch of [{ spent: 4 }, { accountedUnits: 6 }, { snapshotUtc: '2026-12-27T16:52:49Z' }]) {
    const result = checkFreeRollout({ ...gate, pilotReconciliation: { ...review, ...patch } }, now);
    assert.deepEqual(result.blockers, ['invalid_pilot_reconciliation', 'pending_item_exposure']);
  }
});

test('holds for absent, invalid, stale, future and cross-month evidence or a different release', () => {
  const gate = inputFor();
  assert.deepEqual(checkFreeRollout({ ...gate, snapshot: undefined }, now).blockers, ['missing_exposure_snapshot']);
  assert.deepEqual(checkFreeRollout({ ...gate, providerBudget: undefined }, now).blockers, ['missing_other_provider_budget']);
  const checks = [
    [{ production_saved_items: -1 }, 'invalid_exposure_snapshot'],
    [{ snapshot_utc: '2026-12-27T16:37:50Z' }, 'stale_exposure_snapshot'],
    [{ snapshot_utc: '2026-12-27T16:52:52Z' }, 'stale_exposure_snapshot'],
    [{ snapshot_utc: '2026-11-31T16:52:51Z' }, 'stale_exposure_snapshot'],
    [{ backend_release: release }, 'unverified_backend_release'],
    [{ backend_release: release + '@' + 'b'.repeat(40) }, 'unverified_backend_release'],
    [{ backend_release: '20261227100000@' + gate.expectedRevision }, 'unverified_backend_release'],
  ];
  for (const [change, blocker] of checks) {
    assert.deepEqual(checkFreeRollout({ ...gate, snapshot: { ...gate.snapshot, ...change } }, now).blockers, [blocker]);
  }
  assert.deepEqual(checkFreeRollout(inputFor(new Date('2026-12-31T23:59:59Z')), new Date('2027-01-01T00:00:01Z')).blockers,
    ['stale_exposure_snapshot']);
});

test('rollout CLI prints just the decision and fixed blocker names', () => {
  const gate = inputFor(new Date());
  const run = input => spawnSync(process.execPath, ['scripts/pricing.mjs', '--check-free-rollout'], {
    input: JSON.stringify(input), encoding: 'utf8',
  });
  assert.equal(run(gate).status, 0);
  const hold = run({ ...gate, expectedRevision: 'PRIVATE' });
  assert.equal(hold.status, 1);
  assert.deepEqual(JSON.parse(hold.stdout), { freeRolloutPass: false, blockers: ['unverified_backend_release'] });
  const invalid = run({ ...gate, PRIVATE: 'secret' });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.doesNotMatch(invalid.stderr, /PRIVATE|secret/);
});
