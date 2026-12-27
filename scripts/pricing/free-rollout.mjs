import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { release } from '../verify-production-readiness.mjs';
import { migrationDigest } from '../release/migration-digest.mjs';
import { registrationBudgetGuard } from '../release/registration-budget.mjs';
import { receiptBudgetGuard } from '../release/receipt-budget.mjs';
import { checkFreeLaunch } from './decision.mjs';
import { freeOperatingLimit, operatingCoverage, operatingVersion, projectOperations } from './operations.mjs';
import { maxUploadBytes } from '../receipt-capacity.mjs';
import { validProviderBudget, providerAmount, providerIssues, providerWindow } from './provider-exposure.mjs';

const snapshotMaxAgeMs = 15 * 60 * 1000;
const fullRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const snapshotCounts = [
  'production_saved_items', 'production_detached_items', 'production_unidentified_exchanges',
  'unattributed_removal_fences', 'households', 'family_separation_slots',
];
const capacityBlockers = new Set(['free_launch_reserve', 'household_exposure', 'unfunded_enrollment', 'unreviewed_registrations']);

// The inventory reads the live database allowance. Keep planned increases
// and commitments outside that allowance in the separate operator review.
export const enrollmentExample = Object.freeze({
  snapshotUtc: null, mode: null, remainingRegistrations: null, pendingHouseholds: null,
});

// These totals apply to the same private snapshot. Keep already reserved
// files out of outsideLedgerBytes, even if the object upload is pending.
export const receiptBudgetExample = Object.freeze({
  snapshotUtc: null, plannedRemainingBytes: null, outsideLedgerBytes: null, storageBudgetBytes: null,
  monthlyEgressBytes: null, monthlyEgressBudgetBytes: null, billableCopiesPerRead: null, repeatReadsCovered: null,
  monthlyCostUsd: null, extraPaymentsUsd: null,
});

export function freeRolloutSnapshotSql() {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const inventorySql = read('../bank-cost-reconciliation.sql');
  const startMarker = '\n-- begin inventory query\n';
  const endMarker = '\n-- end inventory query\n';
  const [begin, body, ...extra] = inventorySql.split(startMarker);
  const [inventory, end, ...more] = (body ?? '').split(endMarker);
  if (end === undefined || extra.length || more.length || !inventory.endsWith(';')) {
    throw new Error('Could not prepare the inventory query.');
  }
  return begin + '\nwith inventory as (\n' + inventory.slice(0, -1) + '\n),\n' +
    'registration_guard as (select (' + registrationBudgetGuard(migrationDigest) + ') as verified),\n' +
    'receipt_guard as (select (' + receiptBudgetGuard(migrationDigest) + ') as verified),\n' +
    read('./free-rollout-snapshot.sql') + end;
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, fields) => record(value) &&
  Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const count = value => Number.isSafeInteger(value) && value >= 0;
const total = (...counts) => counts.reduce((sum, value) => sum + BigInt(value), 0n);
const liveRegistrationSlots = policy => Math.max(0, policy.lifetime_limit - policy.used);

function utcStamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().replace('.000Z', 'Z') !== value) return NaN;
  return parsed;
}

function householdIssues(limit, snapshot, enrollment) {
  const existing = total(snapshot.households, snapshot.family_separation_slots);
  const funded = BigInt(limit);
  const blockers = existing > funded ? ['household_exposure'] : [];
  const policy = snapshot.registration;
  const verified = hasFields(policy, ['verified', 'activated', 'lifetime_limit', 'used']) &&
    policy.verified === true && policy.activated === true && count(policy.lifetime_limit) && count(policy.used);
  if (!verified) blockers.push('unverified_registration_policy');
  if (!hasFields(enrollment, Object.keys(enrollmentExample)) ||
      enrollment.snapshotUtc !== snapshot.snapshot_utc || !count(enrollment.pendingHouseholds) ||
      !count(enrollment.remainingRegistrations) ||
      !['paused', 'limited'].includes(enrollment.mode) ||
      (enrollment.mode === 'paused' && enrollment.remainingRegistrations !== 0)) {
    blockers.push('unverified_enrollment_limit');
  } else {
    // An operator may budget for a planned increase while the database
    // stays paused. A worksheet must never understate actual headroom.
    const remaining = verified ? liveRegistrationSlots(policy) : 0;
    if (remaining > enrollment.remainingRegistrations) blockers.push('unreviewed_registrations');
    const exposure = Math.max(remaining, enrollment.remainingRegistrations);
    if (existing <= funded && existing + total(enrollment.pendingHouseholds, exposure) > funded) {
      blockers.push('unfunded_enrollment');
    }
  }
  return blockers;
}

function rolloutCapacity(scenario, model, snapshot, enrollment) {
  // The reviewed service tier is valid only to this household count.
  // More cash alone does not demonstrate capacity above that limit.
  const { reserveCoversFixedObligations } = model;
  const maxFundedHouseholds = Math.min(model.maxFundedHouseholds, scenario.households);
  const { households: existingHouseholds, family_separation_slots: familySeparationSlots } = snapshot;
  const { pendingHouseholds, remainingRegistrations: plannedRemainingRegistrations } = enrollment;
  const liveRemainingRegistrations = liveRegistrationSlots(snapshot.registration);
  const obligations = total(existingHouseholds, familySeparationSlots, pendingHouseholds);
  const remainingAt = ceiling => BigInt(ceiling) > obligations ? Number(BigInt(ceiling) - obligations) : 0;
  const cashFundedRemainingRegistrations = remainingAt(maxFundedHouseholds);
  const remainingRegistrationsWithinPlan = remainingAt(Math.min(maxFundedHouseholds, scenario.households));
  return {
    maxFundedHouseholds, reviewedHouseholdLimit: scenario.households,
    existingHouseholds, familySeparationSlots, pendingHouseholds, reserveCoversFixedObligations,
    existingObligationsCovered: reserveCoversFixedObligations && obligations <= BigInt(maxFundedHouseholds),
    liveRemainingRegistrations, plannedRemainingRegistrations,
    cashFundedRemainingRegistrations, remainingRegistrationsWithinPlan,
    additionalRegistrationSlots: Math.max(0, remainingRegistrationsWithinPlan -
      Math.max(liveRemainingRegistrations, plannedRemainingRegistrations)),
    liveSlotsToCut: Math.max(0, liveRemainingRegistrations - remainingRegistrationsWithinPlan),
    plannedSlotsToCut: Math.max(0, plannedRemainingRegistrations - remainingRegistrationsWithinPlan),
  };
}

function receiptIssues(snapshot, budget) {
  const policy = snapshot.receipts;
  const blockers = [];
  const verified = hasFields(policy, ['verified', 'activated', 'lifetime_limit_bytes', 'used_bytes', 'recorded_bytes', 'largest_bytes']) &&
    policy.verified === true && policy.activated === true && count(policy.lifetime_limit_bytes) &&
    count(policy.used_bytes) && count(policy.recorded_bytes) && count(policy.largest_bytes) &&
    policy.largest_bytes <= Math.min(policy.recorded_bytes, maxUploadBytes) &&
    (policy.largest_bytes === 0) === (policy.recorded_bytes === 0);
  if (!verified) blockers.push('unverified_receipt_policy');
  if (!hasFields(budget, Object.keys(receiptBudgetExample)) || budget.snapshotUtc !== snapshot.snapshot_utc ||
      ![budget.plannedRemainingBytes, budget.outsideLedgerBytes, budget.storageBudgetBytes,
        budget.monthlyEgressBytes, budget.monthlyEgressBudgetBytes].every(count) ||
      !count(budget.billableCopiesPerRead) || budget.billableCopiesPerRead === 0 ||
      typeof budget.repeatReadsCovered !== 'boolean' || !providerAmount(budget.monthlyCostUsd) ||
      !providerAmount(budget.extraPaymentsUsd)) {
    return { blockers: [...blockers, 'missing_receipt_budget'] };
  }
  if (!budget.repeatReadsCovered) blockers.push('unbounded_receipt_reads');
  // Lifetime usage includes deleted files and abandoned reservations. Only
  // remaining allowance can create future objects. The ledger separately
  // covers every current file, including those predating activation.
  const remaining = verified ? Math.max(0, policy.lifetime_limit_bytes - policy.used_bytes) : 0;
  if (remaining > budget.plannedRemainingBytes) blockers.push('unreviewed_receipt_uploads');
  const planned = Math.max(remaining, budget.plannedRemainingBytes);
  const files = total(verified ? policy.recorded_bytes : 0, planned);
  if (files + BigInt(budget.outsideLedgerBytes) > BigInt(budget.storageBudgetBytes)) {
    blockers.push('receipt_storage_exposure');
  }
  // Even a low average read rate must cover one download of the largest
  // existing or permitted file across all billable transfer legs.
  const largest = Math.max(verified ? policy.largest_bytes : 0, Math.min(maxUploadBytes, planned));
  const minimumRead = BigInt(largest) * BigInt(budget.billableCopiesPerRead);
  if (budget.monthlyEgressBytes > budget.monthlyEgressBudgetBytes ||
      BigInt(budget.monthlyEgressBytes) < minimumRead) blockers.push('receipt_egress_exposure');
  return { blockers, costs: budget };
}

function exposureIssues(scenario, { expectedRevision, snapshot, providerBudget, pilotReconciliation, enrollment, receiptBudget }, now) {
  if (snapshot == null) return ['missing_exposure_snapshot'];
  if (!hasFields(snapshot, ['snapshot_schema', 'snapshot_utc', 'month_utc', 'backend_release', 'monthly', 'plaid_pilot',
    'registration', 'receipts', ...snapshotCounts]) ||
      snapshot.snapshot_schema !== 5 || !snapshotCounts.every(key => count(snapshot[key]))) {
    return ['invalid_exposure_snapshot'];
  }
  const blockers = [];
  const stamp = utcStamp(snapshot.snapshot_utc);
  const age = now.getTime() - stamp;
  if (!(age >= 0 && age <= snapshotMaxAgeMs) || snapshot.month_utc !== snapshot.snapshot_utc.slice(0, 7) ||
      snapshot.month_utc !== now.toISOString().slice(0, 7)) {
    blockers.push('stale_exposure_snapshot');
  }
  if (typeof expectedRevision !== 'string' || !fullRevision.test(expectedRevision) ||
      snapshot.backend_release !== `${release}@${expectedRevision}`) {
    blockers.push('unverified_backend_release');
  }
  blockers.push(...householdIssues(scenario.households, snapshot, enrollment));
  const receipts = receiptIssues(snapshot, receiptBudget);
  blockers.push(...receipts.blockers);
  if (!validProviderBudget(providerBudget)) return [...blockers, 'missing_provider_budget'];
  blockers.push(...providerIssues(scenario, providerBudget, now, receipts.costs));
  if (total(snapshot.production_saved_items, snapshot.production_detached_items,
    providerBudget.additionalBillableItems, providerBudget.removedBillableItems) > BigInt(scenario.legacyItems)) {
    blockers.push('production_item_exposure');
  }

  const pilot = snapshot.plaid_pilot;
  if (!hasFields(pilot, ['spent', 'receipt_count', 'enabled_remaining']) ||
      !Object.values(pilot).every(count) || pilot.spent !== pilot.receipt_count) {
    blockers.push('inconsistent_pilot_policy');
  } else {
    let unaccounted = pilot.spent;
    if (pilotReconciliation != null) {
      const review = pilotReconciliation;
      if (hasFields(review, ['snapshotUtc', 'spent', 'accountedUnits']) && review.snapshotUtc === snapshot.snapshot_utc &&
          review.spent === pilot.spent && count(review.accountedUnits) && review.accountedUnits <= pilot.spent) {
        unaccounted -= review.accountedUnits;
      } else {
        blockers.push('invalid_pilot_reconciliation');
      }
    }
    if (total(snapshot.production_unidentified_exchanges, snapshot.unattributed_removal_fences, unaccounted,
      providerBudget.additionalPendingItems) >
        BigInt(scenario.pendingItems)) {
      blockers.push('pending_item_exposure');
    }
    if (pilot.enabled_remaining > scenario.newItemsCap) blockers.push('pilot_lifetime_exposure');
    if (pilot.enabled_remaining > providerBudget.plannedPilotUnits) blockers.push('unreviewed_pilot_units');
  }

  const usage = snapshot.monthly;
  if (!hasFields(usage, ['plaid_balance', 'rentcast'])) {
    blockers.push('inconsistent_monthly_policy');
    return blockers;
  }
  const balanceCap = providerWindow(usage.plaid_balance, providerBudget.balanceUtcMonths);
  const propertyCap = providerWindow(usage.rentcast, providerBudget.rentCastUtcMonths);
  if (balanceCap === null) blockers.push('inconsistent_balance_policy');
  else {
    // The free client has no explicit live balance purchase or request.
    if (usage.plaid_balance.enabled_service_cap > 0) blockers.push('live_balance_policy_enabled');
    if (balanceCap + BigInt(providerBudget.additionalBalanceCalls) > BigInt(scenario.monthlyCallCap)) {
      blockers.push('balance_exposure');
    }
  }
  if (propertyCap === null) blockers.push('inconsistent_rentcast_policy');
  else if (propertyCap > BigInt(providerBudget.rentCastMonthlyRequestCap)) blockers.push('rentcast_exposure');
  return blockers;
}

// Detect edits after an operator reviews the private provider evidence and
// snapshot together. Like the plan ID, this is not an authentication token.
export function freeRolloutId(input) {
  if (!record(input) || Object.keys(input).some(key =>
    !['plan', 'expectedRevision', 'snapshot', 'providerBudget', 'enrollment', 'receiptBudget', 'operations', 'pilotReconciliation', 'reviewedRollout'].includes(key)) ||
      !hasFields(input.plan, ['scenario', 'evidence'])) {
    throw new Error('Provide the private free rollout inputs.');
  }
  const { reviewedRollout, ...evidence } = input;
  const ordered = JSON.stringify(['free-rollout-7', operatingVersion, evidence], (_key, value) =>
    record(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
  return createHash('sha256').update(ordered).digest('hex');
}

export function checkFreeRollout(input, now = new Date(), { includeCapacity = false } = {}) {
  const reviewed = freeRolloutId(input) === input.reviewedRollout;
  const { scenario, evidence } = input.plan;
  const model = checkFreeLaunch(scenario, evidence, now);
  const blockers = [...model.blockers, ...exposureIssues(scenario, input, now)];
  const funded = { ...scenario, paying: 0, payoutLagMonths: 3 };
  const checkoutLimit = freeOperatingLimit(scenario);
  const operations = operatingCoverage(input.operations, funded, checkoutLimit);
  blockers.push(...operations);
  if (!operations.includes('invalid_operating_budget')) {
    const { busy } = projectOperations(input.operations, { ...funded, checkoutLimit });
    // Reserve receipts once through providerIssues, and ensure that the
    // separately entered receipt and invoice amounts can cover the meters.
    if (providerAmount(input.receiptBudget?.monthlyCostUsd) && input.receiptBudget.monthlyCostUsd < busy.receiptUsd) {
      blockers.push('underfunded_receipt_usage');
    }
    const due = input.providerBudget?.outstandingCostsUsd;
    if (providerAmount(due) && busy.pendingCostsUsd > 0 &&
        Math.round(due * 10000) + Math.round(busy.pendingCostsUsd * 10000) > Math.round(scenario.pendingCostsUsd * 10000)) {
      if (!blockers.includes('underfunded_operations')) blockers.push('underfunded_operations');
    }
  }
  if (!reviewed) blockers.push('reviewedRollout');
  const result = { freeRolloutPass: blockers.length === 0, blockers };
  if (!includeCapacity) return result;
  // Sizing diagnostics help correct funding and enrollment holds. Withhold
  // them when any evidence or other spending limit has not been verified.
  const capacity = blockers.every(blocker => capacityBlockers.has(blocker))
    ? rolloutCapacity(scenario, model, input.snapshot, input.enrollment) : null;
  return { ...result, capacity };
}
