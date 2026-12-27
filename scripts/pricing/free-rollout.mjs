import { readFileSync } from 'node:fs';
import { release } from '../verify-production-readiness.mjs';
import { checkFreeLaunch } from './decision.mjs';

const snapshotMaxAgeMs = 15 * 60 * 1000;
const fullRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const snapshotCounts = [
  'production_saved_items', 'production_detached_items', 'production_unidentified_exchanges',
  'unattributed_removal_fences', 'households',
];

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
    read('./free-rollout-snapshot.sql') + end;
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, fields) => record(value) &&
  Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const count = value => Number.isSafeInteger(value) && value >= 0;
const money = value => Number.isFinite(value) && value >= 0 && value <= 1e9 && Number(value.toFixed(4)) === value;
const dollarUnits = value => Math.round(value * 10000);
const total = (...counts) => counts.reduce((sum, value) => sum + BigInt(value), 0n);

function utcStamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().replace('.000Z', 'Z') !== value) return NaN;
  return parsed;
}

function monthlyCeiling(value) {
  if (!hasFields(value, ['enabled_service_cap', 'service_reserved', 'household_reserved']) ||
      !Object.values(value).every(count) || value.service_reserved !== value.household_reserved) return null;
  // Lowering or pausing a cap cannot erase reservations already made.
  return Math.max(value.service_reserved, value.enabled_service_cap);
}

function exposureIssues(scenario, { expectedRevision, snapshot, providerBudget, pilotReconciliation }, now) {
  if (snapshot == null) return ['missing_exposure_snapshot'];
  if (!hasFields(snapshot, ['snapshot_schema', 'snapshot_utc', 'month_utc', 'backend_release', 'monthly', 'plaid_pilot', ...snapshotCounts]) ||
      snapshot.snapshot_schema !== 1 || !snapshotCounts.every(key => count(snapshot[key]))) {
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
  if (snapshot.households > scenario.households) blockers.push('household_exposure');
  if (total(snapshot.production_saved_items, snapshot.production_detached_items) > BigInt(scenario.legacyItems)) {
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
    if (total(snapshot.production_unidentified_exchanges, snapshot.unattributed_removal_fences, unaccounted) >
        BigInt(scenario.pendingItems)) {
      blockers.push('pending_item_exposure');
    }
    if (pilot.enabled_remaining > scenario.newItemsCap) blockers.push('pilot_lifetime_exposure');
  }

  const usage = snapshot.monthly;
  if (!hasFields(usage, ['plaid_balance', 'rentcast'])) {
    blockers.push('inconsistent_monthly_policy');
    return blockers;
  }
  const balanceCap = monthlyCeiling(usage.plaid_balance);
  const propertyCap = monthlyCeiling(usage.rentcast);
  if (balanceCap === null) blockers.push('inconsistent_balance_policy');
  else if (balanceCap > scenario.monthlyCallCap) blockers.push('balance_exposure');
  if (propertyCap === null) blockers.push('inconsistent_rentcast_policy');
  const budgetFields = ['rentCastMonthlyRequestCap', 'rentCastMonthlyCostUsd', 'otherMonthlyCostUsd'];
  const includesFreeQuota = record(providerBudget) && Object.hasOwn(providerBudget, 'confirmedFreeRentCastRequests');
  if (!hasFields(providerBudget, includesFreeQuota ? [...budgetFields, 'confirmedFreeRentCastRequests'] : budgetFields) ||
      (includesFreeQuota && !count(providerBudget.confirmedFreeRentCastRequests)) ||
      !count(providerBudget.rentCastMonthlyRequestCap) || !money(providerBudget.rentCastMonthlyCostUsd) ||
      !money(providerBudget.otherMonthlyCostUsd)) {
    blockers.push('missing_other_provider_budget');
  } else {
    if (propertyCap !== null && propertyCap > providerBudget.rentCastMonthlyRequestCap) blockers.push('rentcast_exposure');
    // A positive request limit is a cost exposure even when no invoice has
    // arrived. Zero dollars needs enough independently confirmed free calls.
    if (!providerBudget.rentCastMonthlyCostUsd &&
        providerBudget.rentCastMonthlyRequestCap > (providerBudget.confirmedFreeRentCastRequests ?? 0)) {
      blockers.push('unpriced_rentcast_requests');
    }
    const commitments = dollarUnits(providerBudget.rentCastMonthlyCostUsd) + dollarUnits(providerBudget.otherMonthlyCostUsd);
    if (commitments > dollarUnits(scenario.otherProviderUsd)) blockers.push('other_provider_funding');
  }
  return blockers;
}

export function checkFreeRollout(input, now = new Date()) {
  if (!record(input) || Object.keys(input).some(key =>
    !['plan', 'expectedRevision', 'snapshot', 'providerBudget', 'pilotReconciliation'].includes(key)) ||
      !hasFields(input.plan, ['scenario', 'evidence'])) {
    throw new Error('Provide the private free rollout inputs.');
  }
  const { scenario, evidence } = input.plan;
  const model = checkFreeLaunch(scenario, evidence, now);
  const blockers = [...model.blockers, ...exposureIssues(scenario, input, now)];
  return { freeRolloutPass: blockers.length === 0, blockers };
}
