import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { release } from '../scripts/verify-production-readiness.mjs';
import { freeReviewExample, freeScenarioId } from '../scripts/pricing/decision.mjs';
import { checkFreeRollout, enrollmentExample, freeRolloutId, receiptBudgetExample } from '../scripts/pricing/free-rollout.mjs';
import { providerBudgetExample } from '../scripts/pricing/provider-exposure.mjs';
import { fixtureOperations } from './support/pricingOperations.mjs';
import { freeExample } from '../scripts/pricing/households.mjs';

const now = new Date('2026-12-27T16:52:51Z');
const scenario = {
  ...freeExample, households: 31, legacyItems: 43, pendingItems: 17, newItemsCap: 123,
  monthlyCallCap: 55, otherProviderUsd: 78.9101, reserveBudgetUsd: 2305.1234,
};

const reserved = count => ({ service_reserved: count, household_reserved: count });
const usage = (cap, current, last = 0, earlier = 0) => ({
  enabled_service_cap: cap, ...reserved(current), previous: [reserved(last), reserved(earlier)],
});
const review = input => ({ ...input, reviewedRollout: freeRolloutId(input) });
const checked = (input, date = now) => checkFreeRollout(review(input), date);
const reported = (input, date = now) => checkFreeRollout(review(input), date, { includeCapacity: true });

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
    operations: fixtureOperations(),
    enrollment: { snapshotUtc: stamp, mode: 'paused', remainingRegistrations: 0, pendingHouseholds: 0 },
    receiptBudget: {
      snapshotUtc: stamp, plannedRemainingBytes: 300, outsideLedgerBytes: 10, storageBudgetBytes: 800,
      monthlyEgressBytes: 950, monthlyEgressBudgetBytes: 950, billableCopiesPerRead: 2, repeatReadsCovered: true,
      monthlyCostUsd: 0, extraPaymentsUsd: 0,
    },
    providerBudget: {
      inventoryReviewedOn: stamp.slice(0, 10),
      additionalBillableItems: 0, removedBillableItems: 0, additionalPendingItems: 0,
      remainingItemCapacity: 123, plannedPilotUnits: 123, otherBankCallsCovered: true,
      balanceUtcMonths: 1, additionalBalanceCalls: 1,
      rentCastUtcMonths: 1, rentCastMonthlyRequestCap: 56, rentCastIncludedRequests: 6,
      rentCastMonthlyFeeUsd: 20, rentCastExtraRequestUsd: 1,
      extraBankInvoices: 0, extraRentCastInvoices: 0, otherAdvanceUsd: 0,
      otherMonthlyCostUsd: 8.9101, outstandingCostsUsd: 0,
    },
    snapshot: {
      snapshot_schema: 5, snapshot_utc: stamp, month_utc: stamp.slice(0, 7),
      registration: { verified: true, activated: true, lifetime_limit: 0, used: 0 },
      receipts: { verified: true, activated: true, lifetime_limit_bytes: 1300, used_bytes: 1000, recorded_bytes: 490,
        largest_bytes: 250 },
      backend_release: release + '@' + revision,
      households: 31, family_separation_slots: 0, production_saved_items: 28, production_detached_items: 15,
      production_unidentified_exchanges: 12, unattributed_removal_fences: 2,
      plaid_pilot: { spent: 3, receipt_count: 3, enabled_remaining: 123 },
      monthly: {
        plaid_balance: usage(0, 54),
        rentcast: usage(56, 54),
      },
    },
  };
}

test('a public Free rollout binds operating usage, actual receipt funding and existing unpaid invoices', () => {
  const input = inputFor();
  const original = review(input);
  assert.equal(checked(input).freeRolloutPass, true);
  assert.ok(checked({ ...input, operations: null }).blockers.includes('invalid_operating_budget'));
  assert.ok(checkFreeRollout({ ...original,
    operations: { ...input.operations, publicLoads: 2 } }, now).blockers.includes('reviewedRollout'));
  assert.ok(checked({ ...input, operations: { ...input.operations, otherFixedUsd: 600 } })
    .blockers.includes('underfunded_operations'));
  const receipts = { ...input.operations, receiptMb: 4000 };
  assert.ok(checked({ ...input, operations: receipts }).blockers.includes('underfunded_receipt_usage'));
  const pending = inputFor(now, { ...scenario, pendingCostsUsd: 5 });
  pending.operations.setupDueUsd = 4;
  pending.providerBudget.outstandingCostsUsd = 1;
  assert.equal(checked(pending).freeRolloutPass, true);
  pending.providerBudget.outstandingCostsUsd = 1.0001;
  assert.deepEqual(checked(pending).blockers, ['underfunded_operations']);
});

test('checks every exposure separately at the funded bounds in the same free scenario', () => {
  const gate = inputFor();
  const score = input => checked(input);
  assert.deepEqual(score(gate), { freeRolloutPass: true, blockers: [] });
  const checks = [
    [{ households: 32 }, 'household_exposure'],
    [{ production_detached_items: 16 }, 'production_item_exposure'],
    [{ production_unidentified_exchanges: 13 }, 'pending_item_exposure'],
    [{ unattributed_removal_fences: 3 }, 'pending_item_exposure'],
  ];
  for (const [change, blocker] of checks) {
    assert.deepEqual(score({ ...gate, snapshot: { ...gate.snapshot, ...change } }), { freeRolloutPass: false, blockers: [blocker] });
  }
  const exceeded = { ...gate.snapshot.plaid_pilot, enabled_remaining: 124 };
  assert.deepEqual(score({ ...gate, snapshot: { ...gate.snapshot, plaid_pilot: exceeded } }).blockers,
    ['pilot_lifetime_exposure', 'unreviewed_pilot_units']);
  assert.deepEqual(score({ ...gate, providerBudget: { ...gate.providerBudget, otherMonthlyCostUsd: 8.9102 } }).blockers,
    ['other_provider_funding']);
  assert.deepEqual(score(inputFor(now, { ...scenario, reserveBudgetUsd: 0 })).blockers, ['free_launch_reserve']);
  assert.deepEqual(score(inputFor(now, { ...scenario, freeServiceUsd: 0, itemUsd: 0, reserveBudgetUsd: 0 })), {
    freeRolloutPass: false, blockers: ['missing_operating_cost', 'missing_unit_cost'],
  });
});

test('a funded free launch covers family separation, outstanding commitments and the entire verified signup allowance', () => {
  const gate = inputFor();
  const limited = { ...gate.enrollment, mode: 'limited', remainingRegistrations: 3, pendingHouseholds: 1 };
  const snapshot = { ...gate.snapshot, households: 25, family_separation_slots: 2 };
  const score = (enrollment, inventory = snapshot) => checked({ ...gate, snapshot: inventory, enrollment }).blockers;
  assert.deepEqual(score(limited), []);
  assert.deepEqual(score({ ...limited, remainingRegistrations: 4 }), ['unfunded_enrollment']);
  assert.deepEqual(score({ ...limited, pendingHouseholds: 2 }), ['unfunded_enrollment']);
  assert.deepEqual(score({ ...gate.enrollment, pendingHouseholds: 1 }, gate.snapshot), ['unfunded_enrollment']);
  assert.deepEqual(score(gate.enrollment, { ...gate.snapshot, family_separation_slots: 1 }), ['household_exposure']);
  assert.deepEqual(score(limited, { ...snapshot, family_separation_slots: -1 }), ['invalid_exposure_snapshot']);
  for (const change of [{ mode: 'open' }, { mode: 'paused' }, { snapshotUtc: '2026-12-27T16:50:00Z' },
    { remainingRegistrations: -1 }, { pendingHouseholds: 0.5 }, { pendingHouseholds: null }]) {
    assert.deepEqual(score({ ...limited, ...change }), ['unverified_enrollment_limit']);
  }
  assert.deepEqual(score(undefined), ['unverified_enrollment_limit']);
  assert.deepEqual(score({ ...limited, remainingRegistrations: Number.MAX_SAFE_INTEGER }), ['unfunded_enrollment']);
  const approved = review({ ...gate, enrollment: limited, snapshot });
  assert.deepEqual(checkFreeRollout({ ...approved, enrollment: gate.enrollment }, now).blockers, ['reviewedRollout']);
});

test('verified registration headroom and outstanding commitments cannot be hidden by a smaller worksheet', () => {
  const gate = inputFor();
  const snapshot = { ...gate.snapshot, households: 25, family_separation_slots: 2 };
  const policy = { verified: true, activated: true, lifetime_limit: 23, used: 20 };
  const limited = { ...gate.enrollment, mode: 'limited', remainingRegistrations: 3, pendingHouseholds: 1 };
  const score = (registration, enrollment = limited) =>
    checked({ ...gate, snapshot: { ...snapshot, registration }, enrollment }).blockers;
  assert.deepEqual(score(policy), []);
  assert.deepEqual(score(policy, gate.enrollment), ['unreviewed_registrations']);
  assert.deepEqual(score({ ...policy, lifetime_limit: 24 }), ['unreviewed_registrations', 'unfunded_enrollment']);
  // A lowered limit keeps historical use. A larger, pre-funded plan is
  // allowed while the database stays paused for a capacity review.
  assert.deepEqual(score({ ...policy, lifetime_limit: 0 }, gate.enrollment), []);
  assert.deepEqual(score({ ...policy, lifetime_limit: 0 }), []);
  const admitted = { ...snapshot, households: 26, registration: { ...policy, used: 21 } };
  assert.deepEqual(checked({ ...gate, snapshot: admitted,
    enrollment: { ...limited, remainingRegistrations: 2 } }).blockers, []);
  assert.deepEqual(checked({ ...gate, snapshot: admitted, enrollment: limited }).blockers, ['unfunded_enrollment']);
  for (const change of [{ activated: false, lifetime_limit: null, used: 0 }, { verified: false },
    { lifetime_limit: null }, { lifetime_limit: 20.1 }, { used: -1 }, { used: '20' }, { extra: 3 }]) {
    assert.deepEqual(score({ ...policy, ...change }), ['unverified_registration_policy']);
  }
  assert.deepEqual(score(null), ['unverified_registration_policy']);
});

test('private rollout capacity accounts for Family splits, outside commitments and the larger signup allowance', () => {
  const gate = inputFor();
  const snapshot = { ...gate.snapshot, households: 25, family_separation_slots: 2,
    registration: { ...gate.snapshot.registration, lifetime_limit: 21, used: 20 } };
  const enrollment = { ...gate.enrollment, mode: 'limited', remainingRegistrations: 2, pendingHouseholds: 1 };
  const report = reported({ ...gate, snapshot, enrollment });
  assert.deepEqual(report, { freeRolloutPass: true, blockers: [], capacity: {
    maxFundedHouseholds: 31, reviewedHouseholdLimit: 31,
    existingHouseholds: 25, familySeparationSlots: 2, pendingHouseholds: 1,
    reserveCoversFixedObligations: true, existingObligationsCovered: true,
    liveRemainingRegistrations: 1, plannedRemainingRegistrations: 2,
    cashFundedRemainingRegistrations: 3, remainingRegistrationsWithinPlan: 3,
    additionalRegistrationSlots: 1, liveSlotsToCut: 0, plannedSlotsToCut: 0,
  } });

  snapshot.registration.lifetime_limit = 23;
  const liveAhead = reported({ ...gate, snapshot, enrollment });
  assert.deepEqual(liveAhead.blockers, ['unreviewed_registrations']);
  assert.equal(liveAhead.capacity.liveRemainingRegistrations, 3);
  assert.equal(liveAhead.capacity.additionalRegistrationSlots, 0);

  snapshot.registration.lifetime_limit = 0;
  const paused = reported({ ...gate, snapshot, enrollment });
  assert.equal(paused.freeRolloutPass, true);
  assert.equal(paused.capacity.liveRemainingRegistrations, 0);
  assert.equal(paused.capacity.additionalRegistrationSlots, 1);
});

test('private rollout capacity shows reductions for an underfunded plan and separates existing obligations', () => {
  const gate = inputFor(now, { ...scenario, reserveBudgetUsd: 2273.0103 });
  const snapshot = { ...gate.snapshot, households: 25, family_separation_slots: 2,
    registration: { ...gate.snapshot.registration, lifetime_limit: 23, used: 20 } };
  const enrollment = { ...gate.enrollment, mode: 'limited', remainingRegistrations: 4, pendingHouseholds: 1 };
  const report = reported({ ...gate, snapshot, enrollment });
  assert.deepEqual(report.blockers, ['free_launch_reserve', 'unfunded_enrollment']);
  assert.equal(report.capacity.maxFundedHouseholds, 29);
  assert.equal(report.capacity.existingObligationsCovered, true);
  assert.equal(report.capacity.remainingRegistrationsWithinPlan, 1);
  assert.equal(report.capacity.additionalRegistrationSlots, 0);
  assert.equal(report.capacity.liveSlotsToCut, 2);
  assert.equal(report.capacity.plannedSlotsToCut, 3);

  const commitments = reported({ ...gate, snapshot, enrollment: { ...enrollment, pendingHouseholds: 3 } });
  assert.equal(commitments.capacity.existingObligationsCovered, false);
  assert.equal(commitments.capacity.cashFundedRemainingRegistrations, 0);
  assert.equal(commitments.capacity.liveSlotsToCut, 3);
  assert.equal(commitments.capacity.plannedSlotsToCut, 4);

  const noCash = reported(inputFor(now, { ...scenario, reserveBudgetUsd: 0 }));
  assert.equal(noCash.capacity.reserveCoversFixedObligations, false);
  assert.equal(noCash.capacity.existingObligationsCovered, false);
});

test('private rollout capacity requires fresh verified evidence and a reviewed digest', () => {
  const gate = inputFor();
  const reviewed = review(gate);
  for (const [input, blocker, date = now] of [
    [gate, 'reviewedRollout'],
    [reviewed, 'stale_exposure_snapshot', new Date('2026-12-27T17:07:52Z')],
    [review({ ...gate, snapshot: { ...gate.snapshot, households: -1 } }), 'invalid_exposure_snapshot'],
    [review({ ...gate, snapshot: null }), 'missing_exposure_snapshot'],
    [review({ ...gate, snapshot: { ...gate.snapshot, registration: null } }), 'unverified_registration_policy'],
    [review({ ...gate, receiptBudget: { ...gate.receiptBudget, repeatReadsCovered: false } }), 'unbounded_receipt_reads'],
    [review(inputFor(now, { ...scenario, freeServiceUsd: 0 })), 'missing_operating_cost'],
  ]) {
    assert.deepEqual(checkFreeRollout(input, date, { includeCapacity: true }), {
      freeRolloutPass: false, blockers: [blocker], capacity: null,
    });
  }
});

test('receipt funding covers retained files and future uploads without charging spent lifetime bytes twice', () => {
  const gate = inputFor();
  const score = (patch, limits) => checked({
    ...gate, snapshot: { ...gate.snapshot, receipts: { ...gate.snapshot.receipts, ...limits } },
    receiptBudget: { ...gate.receiptBudget, ...patch },
  }).blockers;
  assert.deepEqual(score({}), []);
  assert.deepEqual(score({ plannedRemainingBytes: 299 }), ['unreviewed_receipt_uploads']);
  assert.deepEqual(score({ plannedRemainingBytes: 301 }), ['receipt_storage_exposure']);
  assert.deepEqual(score({ outsideLedgerBytes: 11 }), ['receipt_storage_exposure']);
  assert.deepEqual(score({ storageBudgetBytes: 799 }), ['receipt_storage_exposure']);
  assert.deepEqual(score({}, { recorded_bytes: 491 }), ['receipt_storage_exposure']);
  assert.deepEqual(score({}, { lifetime_limit_bytes: 1301 }), ['unreviewed_receipt_uploads', 'receipt_storage_exposure']);
  // A committed reservation adds a row and consumes the same number of bytes.
  assert.deepEqual(score({ plannedRemainingBytes: 270 }, { used_bytes: 1030, recorded_bytes: 520 }), []);
  const paused = { lifetime_limit_bytes: 0 };
  assert.deepEqual(score({}, paused), []);
  assert.deepEqual(score({ plannedRemainingBytes: 0, storageBudgetBytes: 500 }, paused), []);
  assert.deepEqual(score({ plannedRemainingBytes: 0, storageBudgetBytes: 499 }, paused), ['receipt_storage_exposure']);
  // Pre-activation files can exceed lifetime usage. They still occupy storage.
  assert.deepEqual(score({ plannedRemainingBytes: 0 }, { ...paused, used_bytes: 0 }), []);
  const max = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(score({ storageBudgetBytes: max, outsideLedgerBytes: max - 789 }), ['receipt_storage_exposure']);
  assert.deepEqual(score({ storageBudgetBytes: max, outsideLedgerBytes: max - 790 }), []);
});

test('receipt access needs its own download budget and recurring and advance cash even with uploads paused', () => {
  const gate = inputFor();
  gate.snapshot.receipts.lifetime_limit_bytes = 0;
  gate.receiptBudget.plannedRemainingBytes = 0;
  const score = (patch, changes) => checked({
    ...gate, receiptBudget: { ...gate.receiptBudget, ...patch },
    providerBudget: { ...gate.providerBudget, ...changes },
  }).blockers;
  assert.deepEqual(score({ monthlyEgressBytes: 951 }), ['receipt_egress_exposure']);
  assert.deepEqual(score({ monthlyEgressBytes: 0 }), ['receipt_egress_exposure']);
  assert.deepEqual(score({ monthlyEgressBytes: 499 }), ['receipt_egress_exposure']);
  assert.deepEqual(score({ monthlyEgressBytes: 500 }), []);
  assert.deepEqual(score({ monthlyEgressBytes: 500, plannedRemainingBytes: 251 }), ['receipt_egress_exposure']);
  const space = { plannedRemainingBytes: 22_000_000, storageBudgetBytes: 23_000_000, monthlyEgressBudgetBytes: 11_000_000 };
  assert.deepEqual(score({ ...space, monthlyEgressBytes: 10_485_760 }), []);
  assert.deepEqual(score({ ...space, monthlyEgressBytes: 10_485_759 }), ['receipt_egress_exposure']);
  assert.deepEqual(score({ repeatReadsCovered: false }), ['unbounded_receipt_reads']);
  assert.deepEqual(score({ monthlyCostUsd: 0.0001 }), ['other_provider_funding']);
  assert.deepEqual(score({ monthlyCostUsd: 1.0101 }, { otherMonthlyCostUsd: 7.9 }), []);
  assert.deepEqual(score({ extraPaymentsUsd: 0.0001 }), ['other_provider_timing']);
  gate.snapshot.receipts.recorded_bytes = 0;
  gate.snapshot.receipts.largest_bytes = 0;
  assert.deepEqual(score({ monthlyEgressBytes: 0, monthlyEgressBudgetBytes: 0 }), []);
  assert.deepEqual(score({ monthlyEgressBytes: 0, plannedRemainingBytes: 1 }), ['receipt_egress_exposure']);
});

test('receipt verification rejects unrestricted uploads, stale or incomplete evidence and unreviewed edits', () => {
  const gate = inputFor();
  for (const patch of [{ activated: false }, { verified: false }, { recorded_bytes: null }, { used_bytes: -1 },
    { largest_bytes: -1 }, { largest_bytes: 0 }, { largest_bytes: 491 }, { recorded_bytes: 6_000_000, largest_bytes: 5_242_881 },
    { lifetime_limit_bytes: null }, { used_bytes: Number.MAX_SAFE_INTEGER + 1 }, { lifetime_limit_bytes: 1.5 }, { other: 1 }]) {
    assert.deepEqual(checked({ ...gate, snapshot: { ...gate.snapshot, receipts: { ...gate.snapshot.receipts, ...patch } } }).blockers,
      ['unverified_receipt_policy']);
  }
  assert.deepEqual(checked({ ...gate, snapshot: { ...gate.snapshot, receipts: null } }).blockers, ['unverified_receipt_policy']);
  for (const patch of [{ snapshotUtc: '2026-12-27T16:52:50Z' }, { plannedRemainingBytes: 3.14 }, { outsideLedgerBytes: null },
    { storageBudgetBytes: -1 }, { monthlyEgressBudgetBytes: '950' }, { monthlyEgressBytes: null }, { monthlyCostUsd: 0.00001 },
    { extraPaymentsUsd: -5 }, { billableCopiesPerRead: 0 }, { repeatReadsCovered: 1 }, { unrelated: 0 }]) {
    assert.deepEqual(checked({ ...gate, receiptBudget: { ...gate.receiptBudget, ...patch } }).blockers, ['missing_receipt_budget']);
  }
  assert.deepEqual(checked({ ...gate, receiptBudget: undefined }).blockers, ['missing_receipt_budget']);
  assert.deepEqual(checkFreeRollout({ ...review(gate),
    receiptBudget: { ...gate.receiptBudget, storageBudgetBytes: 801 } }, now).blockers, ['reviewedRollout']);
});

test('pausing or lowering the caps preserves prior usage and checks counter consistency', () => {
  const gate = inputFor();
  const score = (plaid_balance, rentcast, plaid_pilot = gate.snapshot.plaid_pilot) => checked({
    ...gate, snapshot: { ...gate.snapshot, plaid_pilot, monthly: { plaid_balance, rentcast } },
  }, now).blockers;
  const retained = usage(0, 57);
  assert.deepEqual(score(retained, retained), ['balance_exposure', 'rentcast_exposure']);
  const empty = usage(0, 0);
  assert.deepEqual(score({ ...empty, enabled_service_cap: 56 }, { ...empty, enabled_service_cap: 57 }),
    ['live_balance_policy_enabled', 'balance_exposure', 'rentcast_exposure']);
  assert.deepEqual(score({ ...empty, service_reserved: 1 }, null), ['inconsistent_balance_policy', 'inconsistent_rentcast_policy']);
  assert.deepEqual(score(empty, empty, { spent: 4, receipt_count: 3, enabled_remaining: 0 }), ['inconsistent_pilot_policy']);
  assert.deepEqual(score(empty, empty, { spent: 4, receipt_count: 4, enabled_remaining: 0 }), ['pending_item_exposure']);
});

test('estimate fees cover all requests outside the confirmed quota, even when the policy is paused', () => {
  const gate = inputFor();
  const score = override => checked({
    ...gate, providerBudget: { ...gate.providerBudget, rentCastMonthlyFeeUsd: 0, rentCastExtraRequestUsd: 0, ...override },
  }, now).blockers;
  assert.deepEqual(score({}), ['unpriced_rentcast_requests']);
  assert.deepEqual(score({ rentCastIncludedRequests: 55 }), ['unpriced_rentcast_requests']);
  assert.deepEqual(score({ rentCastIncludedRequests: 56 }), []);
  assert.deepEqual(score({ rentCastIncludedRequests: -1 }), ['missing_provider_budget']);
  assert.deepEqual(score({ rentCastIncludedRequests: null }), ['missing_provider_budget']);
  assert.deepEqual(score({ rentCastMonthlyFeeUsd: 0.0001 }), ['unpriced_rentcast_requests']);
  assert.deepEqual(score({ rentCastExtraRequestUsd: 1.4 }), []);
  assert.deepEqual(score({ rentCastExtraRequestUsd: 1.4001 }), ['other_provider_funding']);
  gate.snapshot.monthly.rentcast = usage(0, 0);
  assert.deepEqual(score({ rentCastMonthlyRequestCap: 0 }), []);
  assert.deepEqual(score({ rentCastMonthlyRequestCap: 0, rentCastMonthlyFeeUsd: 70.0001 }), ['other_provider_funding']);
});

test('free launch covers four upfront invoices across three calendar months without inflating monthly expense', () => {
  const date = new Date('2026-08-01T00:00:00Z');
  const score = patch => {
    const input = inputFor(date, { ...freeExample, households: 100, freeServiceUsd: 0.005, fixedUsd: 0.5,
      otherProviderUsd: 20, reserveBudgetUsd: 63, ...patch });
    Object.assign(input.snapshot, {
      production_saved_items: 0, production_detached_items: 0, production_unidentified_exchanges: 0,
      unattributed_removal_fences: 0, plaid_pilot: { spent: 0, receipt_count: 0, enabled_remaining: 0 },
      monthly: { plaid_balance: usage(0, 0), rentcast: usage(0, 0) },
    });
    Object.assign(input.providerBudget, { plannedPilotUnits: 0, additionalBalanceCalls: 0, rentCastUtcMonths: 3,
      rentCastMonthlyRequestCap: 0, otherMonthlyCostUsd: 0, extraRentCastInvoices: 1 });
    return checked(input, date).blockers;
  };
  // The provider bills on Aug 1, Aug 31, Sep 30 and Oct 30.
  assert.deepEqual(score({}), ['other_provider_timing']);
  assert.deepEqual(score({ otherProviderAdvanceUsd: 19.9999, reserveBudgetUsd: 83 }), ['other_provider_timing']);
  assert.deepEqual(score({ otherProviderAdvanceUsd: 20 }), ['free_launch_reserve']);
  assert.deepEqual(score({ otherProviderAdvanceUsd: 20, reserveBudgetUsd: 83 }), []);
  const input = inputFor();
  const scoreWithTiming = patch => checked({ ...input, providerBudget: { ...input.providerBudget, ...patch } }).blockers;
  assert.deepEqual(scoreWithTiming({ extraBankInvoices: 1 }), ['bank_invoice_timing']);
  assert.deepEqual(scoreWithTiming({ otherAdvanceUsd: 0.0001 }), ['other_provider_timing']);
  assert.deepEqual(scoreWithTiming({ extraBankInvoices: null }), ['missing_provider_budget']);
  assert.deepEqual(scoreWithTiming({ extraRentCastInvoices: 0.1 }), ['missing_provider_budget']);
  assert.deepEqual(scoreWithTiming({ otherAdvanceUsd: -1 }), ['missing_provider_budget']);
});

test('subtracts pilot units privately accounted for in this same snapshot', () => {
  const gate = inputFor();
  gate.snapshot.plaid_pilot = { spent: 5, receipt_count: 5, enabled_remaining: 0 };
  assert.deepEqual(checked(gate).blockers, ['pending_item_exposure']);
  const review = { snapshotUtc: gate.snapshot.snapshot_utc, spent: 5, accountedUnits: 2 };
  assert.equal(checked({ ...gate, pilotReconciliation: review }).freeRolloutPass, true);
  for (const patch of [{ spent: 4 }, { accountedUnits: 6 }, { snapshotUtc: '2026-12-27T16:52:49Z' }]) {
    const result = checked({ ...gate, pilotReconciliation: { ...review, ...patch } });
    assert.deepEqual(result.blockers, ['invalid_pilot_reconciliation', 'pending_item_exposure']);
  }
});

test('holds for absent, invalid, stale, future and cross-month evidence or a different release', () => {
  const gate = inputFor();
  assert.deepEqual(checked({ ...gate, snapshot: undefined }).blockers, ['missing_exposure_snapshot']);
  assert.deepEqual(checked({ ...gate, providerBudget: undefined }).blockers, ['missing_provider_budget']);
  const checks = [
    [{ snapshot_schema: 1 }, 'invalid_exposure_snapshot'],
    [{ snapshot_schema: 2 }, 'invalid_exposure_snapshot'],
    [{ snapshot_schema: 3 }, 'invalid_exposure_snapshot'],
    [{ snapshot_schema: 4 }, 'invalid_exposure_snapshot'],
    [{ production_saved_items: -1 }, 'invalid_exposure_snapshot'],
    [{ snapshot_utc: '2026-12-27T16:37:50Z' }, 'stale_exposure_snapshot'],
    [{ snapshot_utc: '2026-12-27T16:52:52Z' }, 'stale_exposure_snapshot'],
    [{ snapshot_utc: '2026-11-31T16:52:51Z' }, 'stale_exposure_snapshot'],
    [{ backend_release: release }, 'unverified_backend_release'],
    [{ backend_release: release + '@' + 'b'.repeat(40) }, 'unverified_backend_release'],
    [{ backend_release: '20261227100000@' + gate.expectedRevision }, 'unverified_backend_release'],
  ];
  for (const [change, blocker] of checks) {
    const snapshot = { ...gate.snapshot, ...change };
    assert.deepEqual(checked({ ...gate, snapshot, enrollment: { ...gate.enrollment, snapshotUtc: snapshot.snapshot_utc },
      receiptBudget: { ...gate.receiptBudget, snapshotUtc: snapshot.snapshot_utc } }).blockers, [blocker]);
  }
  assert.deepEqual(checked(inputFor(new Date('2026-12-31T23:59:59Z')), new Date('2027-01-01T00:00:01Z')).blockers,
    ['stale_exposure_snapshot', 'stale_provider_inventory']);
});

test('provider review includes removed, third-party and uncertain connections and the next pilot allowance', () => {
  const gate = inputFor();
  const score = changes => checked({ ...gate, providerBudget: { ...gate.providerBudget, ...changes } }).blockers;
  assert.deepEqual(score({ removedBillableItems: 1 }), ['production_item_exposure']);
  assert.deepEqual(score({ additionalBillableItems: 1 }), ['production_item_exposure']);
  assert.deepEqual(score({ additionalPendingItems: 1 }), ['pending_item_exposure']);
  assert.deepEqual(score({ additionalBalanceCalls: 2 }), ['balance_exposure']);
  assert.deepEqual(score({ outstandingCostsUsd: 0.0001 }), ['outstanding_provider_costs']);
  assert.deepEqual(score({ remainingItemCapacity: 122 }), ['provider_item_capacity']);
  assert.deepEqual(score({ otherBankCallsCovered: false }), ['unbounded_bank_calls']);
  assert.deepEqual(score({ plannedPilotUnits: 122 }), ['unreviewed_pilot_units']);
  assert.deepEqual(score({ inventoryReviewedOn: '2026-12-26' }), ['stale_provider_inventory']);
  assert.deepEqual(score({ inventoryReviewedOn: '2026-12-28' }), ['stale_provider_inventory']);
  assert.deepEqual(score({ additionalPendingItems: undefined }), ['missing_provider_budget']);
  assert.deepEqual(score({ rentCastUtcMonths: 0 }), ['missing_provider_budget']);
  assert.deepEqual(score({ balanceUtcMonths: 4 }), ['missing_provider_budget']);
  gate.snapshot.plaid_pilot.enabled_remaining = 0;
  assert.deepEqual(score({ plannedPilotUnits: 124, remainingItemCapacity: 124 }), ['planned_pilot_exposure']);
  assert.deepEqual(score({ plannedPilotUnits: 2, remainingItemCapacity: 1 }), ['provider_item_capacity']);
  assert.deepEqual(score({ plannedPilotUnits: 0, remainingItemCapacity: 0 }), []);
});

test('provider windows include past reservations, future resets and lowered limits without double counting', () => {
  const gate = inputFor();
  const score = (months, balance, rentcast) => checked({
    ...gate, providerBudget: { ...gate.providerBudget, balanceUtcMonths: months, rentCastUtcMonths: months },
    snapshot: { ...gate.snapshot, monthly: { plaid_balance: balance, rentcast } },
  }).blockers;
  const both = ['balance_exposure', 'rentcast_exposure'];
  assert.deepEqual(score(1, usage(0, 54, 500), usage(56, 40, 500)), []);
  assert.deepEqual(score(2, usage(0, 53, 1), usage(28, 5, 28)), []);
  assert.deepEqual(score(2, usage(0, 53, 2), usage(28, 5, 29)), both);
  assert.deepEqual(score(2, usage(0, 54), usage(29, 5)), ['rentcast_exposure']);
  assert.deepEqual(score(2, usage(0, 54), usage(20, 37)), ['rentcast_exposure']);
  assert.deepEqual(score(3, usage(0, 51, 1, 2), usage(15, 10, 25, 16)), []);
  assert.deepEqual(score(3, usage(0, 51, 1, 3), usage(15, 10, 25, 17)), both);
  assert.deepEqual(score(3, usage(0, 0), usage(15, 10, 27, 0)), ['rentcast_exposure']);
  const mismatched = usage(0, 0);
  mismatched.previous[1].household_reserved++;
  assert.deepEqual(score(3, mismatched, { ...usage(0, 0), previous: [] }),
    ['inconsistent_balance_policy', 'inconsistent_rentcast_policy']);
  assert.deepEqual(score(1, usage(1, 0), usage(0, 0)), ['live_balance_policy_enabled']);
});

test('review binds the funding evidence, provider terms, reconciliation and exact snapshot regardless of field order', () => {
  const gate = review(inputFor());
  const changed = input => checkFreeRollout(input, now).blockers;
  assert.deepEqual(changed(inputFor()), ['reviewedRollout']);
  assert.deepEqual(changed({ ...gate, providerBudget: Object.fromEntries(Object.entries(gate.providerBudget).reverse()) }), []);
  assert.deepEqual(changed({ ...gate, providerBudget: { ...gate.providerBudget, remainingItemCapacity: 125 } }), ['reviewedRollout']);
  assert.deepEqual(changed({ ...gate, snapshot: { ...gate.snapshot, households: 30 } }), ['reviewedRollout']);
  assert.deepEqual(changed({ ...gate, pilotReconciliation: {
    snapshotUtc: gate.snapshot.snapshot_utc, spent: 3, accountedUnits: 1,
  } }), ['reviewedRollout']);
  const plan = structuredClone(gate.plan);
  plan.evidence.limitsTestedOn = '2026-12-26';
  assert.deepEqual(changed({ ...gate, plan }), ['reviewedRollout']);
});

test('rollout CLI prints just the decision and fixed blocker names', () => {
  const gate = inputFor(new Date());
  const cli = (command, input) => spawnSync(process.execPath, ['scripts/pricing.mjs', command], {
    input: JSON.stringify(input), encoding: 'utf8',
  });
  const template = cli('--example-provider-budget');
  assert.equal(template.status, 0);
  assert.deepEqual(JSON.parse(template.stdout), providerBudgetExample);
  assert.ok(Object.values(providerBudgetExample).every(value => value === null));
  assert.deepEqual(Object.keys(providerBudgetExample).sort(), Object.keys(gate.providerBudget).sort());
  const enrollment = cli('--example-enrollment');
  assert.equal(enrollment.status, 0);
  assert.deepEqual(JSON.parse(enrollment.stdout), enrollmentExample);
  assert.ok(Object.values(enrollmentExample).every(value => value === null));
  assert.deepEqual(Object.keys(enrollmentExample).sort(), Object.keys(gate.enrollment).sort());
  const receipts = cli('--example-receipt-budget');
  assert.equal(receipts.status, 0);
  assert.deepEqual(JSON.parse(receipts.stdout), receiptBudgetExample);
  assert.ok(Object.values(receiptBudgetExample).every(value => value === null));
  assert.deepEqual(Object.keys(receiptBudgetExample).sort(), Object.keys(gate.receiptBudget).sort());
  const id = cli('--id-free-rollout', gate);
  assert.equal(id.status, 0);
  assert.equal(id.stdout.trim(), freeRolloutId(gate));
  const check = cli('--check-free-rollout', review(gate));
  assert.equal(check.status, 0);
  assert.deepEqual(JSON.parse(check.stdout), { freeRolloutPass: true, blockers: [] });
  const report = cli('--report-free-rollout', review(gate));
  assert.equal(report.status, 0);
  assert.equal(JSON.parse(report.stdout).capacity.maxFundedHouseholds, 31);
  assert.doesNotMatch(report.stdout, new RegExp(gate.expectedRevision));
  const unreviewed = cli('--report-free-rollout', gate);
  assert.equal(unreviewed.status, 1);
  assert.deepEqual(JSON.parse(unreviewed.stdout), { freeRolloutPass: false, blockers: ['reviewedRollout'], capacity: null });
  const hold = cli('--check-free-rollout', review({ ...gate, expectedRevision: 'PRIVATE' }));
  assert.equal(hold.status, 1);
  assert.deepEqual(JSON.parse(hold.stdout), { freeRolloutPass: false, blockers: ['unverified_backend_release'] });
  for (const mode of ['--check-free-rollout', '--report-free-rollout']) {
    const invalid = cli(mode, { ...gate, PRIVATE: 'secret' });
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, '');
    assert.doesNotMatch(invalid.stderr, /PRIVATE|secret/);
  }
});
