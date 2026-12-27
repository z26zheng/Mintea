import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { checkConnectBudget } from './connect-budget.mjs';
import { renewalFloor } from './renewal-floor.mjs';

const dayMs = 86_400_000;
const releasePattern = /^([0-9]{14})@(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const counts = ['householdExposure', 'providerUtcBuckets', 'commitments', 'openSubscriptions', 'stripeOpenSubscriptions', 'unresolvedCheckouts',
  'potentialNewCheckouts', 'lateNativeExposure', 'uncertainProviderCommitments', 'unreviewedDepartures',
  'salesEnabledHouseholds', 'providerItemExposure', 'unreviewedRetirements', 'missingFunding', 'missingProviderWindow',
  'providerLinkHolds', 'balanceAttemptsPerUtcMonth', 'nativeAuthorizations', 'stripeAuthorizations', 'overdueAuthorizations'];
const flags = ['providerDispatchFunded', 'balanceFunded'];
const dates = ['soldThrough', 'nextCoverageEnd', 'nextPossibleCharge', 'nextProviderWindowClose', 'serviceThrough'];
const evidenceFields = ['reviewedAt', 'reference', 'operatorLeadDays', 'billableUtcBuckets', 'providerCommittedThrough',
  'reviewedNativeAuthorizations', 'reviewedStripeAuthorizations',
  'providerItemsBudgeted', 'balanceAttemptsBudgetedPerUtcMonth', 'commitmentsBudgeted', 'cashBudgetThrough', 'cashAvailableCents',
  'ordinaryServiceCents', 'unpaidAndRetirementCents', 'lateNativePerCheckoutCents', 'lateNativeReservedCents'];

export const connectRenewalExample = Object.freeze({
  expectedRelease: null,
  initialBudget: null,
  snapshot: null,
  evidence: Object.freeze(Object.fromEntries(evidenceFields.map(field => [field, null]))),
});

function exact(record, fields) {
  return record !== null && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));
}

function utc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().replace('.000Z', 'Z') === value ? time : NaN;
}

const timestamp = value => new Date(value).toISOString().replace('.000Z', 'Z');
const count = value => Number.isSafeInteger(value) && value >= 0;
const dateOrNull = value => value === null || Number.isFinite(utc(value));

function validSnapshot(snapshot) {
  const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  return exact(snapshot, ['schema', 'backendRelease', 'snapshotUtc', 'budgetModel', 'holdScope', 'reviewScope',
    'fundingSlackSeconds', ...counts, ...flags, ...dates]) &&
    snapshot.schema === 5 && Number.isFinite(utc(snapshot.snapshotUtc)) &&
    digest(snapshot.reviewScope) && digest(snapshot.holdScope) &&
    (snapshot.budgetModel === null || digest(snapshot.budgetModel)) &&
    counts.every(field => count(snapshot[field])) && dates.every(field => dateOrNull(snapshot[field])) &&
    flags.every(field => typeof snapshot[field] === 'boolean') &&
    (snapshot.fundingSlackSeconds === null || Number.isSafeInteger(snapshot.fundingSlackSeconds)) &&
    snapshot.openSubscriptions + snapshot.unresolvedCheckouts + snapshot.potentialNewCheckouts <= snapshot.commitments &&
    snapshot.stripeOpenSubscriptions <= snapshot.openSubscriptions && snapshot.lateNativeExposure <= snapshot.commitments &&
    snapshot.nativeAuthorizations + snapshot.stripeAuthorizations <= snapshot.commitments &&
    snapshot.nativeAuthorizations + snapshot.stripeAuthorizations >= snapshot.unresolvedCheckouts &&
    snapshot.overdueAuthorizations <= snapshot.nativeAuthorizations + snapshot.stripeAuthorizations &&
    snapshot.lateNativeExposure >= snapshot.nativeAuthorizations + snapshot.potentialNewCheckouts &&
    ((snapshot.soldThrough === null && snapshot.nextCoverageEnd === null) ||
      utc(snapshot.nextCoverageEnd) <= utc(snapshot.soldThrough));
}

function validEvidence(evidence) {
  return exact(evidence, evidenceFields) && Number.isFinite(utc(evidence.reviewedAt)) &&
    typeof evidence.reference === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{2,79}$/.test(evidence.reference) &&
    [1, 2, 3].includes(evidence.billableUtcBuckets) &&
    count(evidence.operatorLeadDays) && evidence.operatorLeadDays > 0 && evidence.operatorLeadDays <= 365 &&
    ['providerCommittedThrough', 'cashBudgetThrough'].every(field => dateOrNull(evidence[field])) &&
    ['reviewedNativeAuthorizations', 'reviewedStripeAuthorizations',
      'providerItemsBudgeted', 'balanceAttemptsBudgetedPerUtcMonth', 'commitmentsBudgeted', 'cashAvailableCents', 'ordinaryServiceCents',
      'unpaidAndRetirementCents', 'lateNativePerCheckoutCents', 'lateNativeReservedCents'].every(field => count(evidence[field]));
}

// Reproduce the original private approval at the time it was signed. Current
// funding and the live deployment are checked independently on every review.
// The renewal snapshot contains only its digest, never supplier prices.
function approvedFloor(input, runwayThrough, hasExposure) {
  const { initialBudget: budget, snapshot } = input;
  if (!hasExposure) return { ordinaryServiceCents: 0, lateNativePerCheckoutCents: 0, months: 0 };
  if (!snapshot.budgetModel || !budget) return null;
  const at = Math.max(utc(budget.snapshot?.snapshotUtc), utc(budget.approval?.approvedOn + 'T00:00:00Z'));
  if (!(at <= utc(snapshot.snapshotUtc))) return null;
  try {
    const review = checkConnectBudget(budget, new Date(at), snapshot.budgetModel);
    if (!review.pass || review.id !== snapshot.budgetModel || snapshot.commitments > budget.plan.checkoutLimit) return null;
    // Reprice a larger Free population and any longer provider cycle.
    // Higher observed usage can raise the floor, never lower a signed rate.
    const floor = renewalFloor({
      ...budget,
      scenario: { ...budget.scenario, households: Math.max(budget.scenario.households, snapshot.householdExposure) },
      plan: { ...budget.plan, billableUtcBuckets: Math.max(
        budget.plan.billableUtcBuckets, snapshot.providerUtcBuckets, input.evidence.billableUtcBuckets,
      ) },
    }, snapshot, runwayThrough);
    // The initial approval earmarks a full opening window for delayed
    // native decisions. Retain the proportional share for remaining holds
    // and future places, rounding only the portfolio total up to cents.
    const cap = BigInt(budget.plan.checkoutLimit);
    const reserve = BigInt(Math.round(budget.plan.lateApprovalReserveUsd * 100));
    const opening = (reserve * BigInt(snapshot.lateNativeExposure) + cap - 1n) / cap;
    return { ...floor, approvedLateReserveCents: opening };
  } catch {
    return null;
  }
}

export function checkConnectRenewals(input, now = new Date()) {
  const { expectedRelease, snapshot, evidence } = input ?? {};
  if (!exact(input, Object.keys(connectRenewalExample)) || !validSnapshot(snapshot) || !validEvidence(evidence)) {
    return { pass: false, blockers: ['missing_or_invalid_renewal_inputs'] };
  }

  const blockers = [];
  const checkedAt = utc(snapshot.snapshotUtc);
  const age = now.getTime() - checkedAt;
  if (!(age >= 0 && age < 15 * 60_000) || snapshot.snapshotUtc.slice(0, 7) !== now.toISOString().slice(0, 7)) {
    blockers.push('stale_renewal_snapshot');
  }
  const release = typeof expectedRelease === 'string' && releasePattern.exec(expectedRelease);
  if (!release || release[1] < '20261228060000' || expectedRelease !== snapshot.backendRelease) {
    blockers.push('unverified_backend_release');
  }
  const evidenceAge = now.getTime() - utc(evidence.reviewedAt);
  if (!(evidenceAge >= 0 && evidenceAge < dayMs)) blockers.push('stale_private_renewal_evidence');

  const leadMs = evidence.operatorLeadDays * dayMs;
  const hasExposure = snapshot.commitments > 0 || snapshot.providerItemExposure > 0 ||
    snapshot.unreviewedDepartures > 0 || snapshot.unreviewedRetirements > 0 ||
    snapshot.providerLinkHolds > 0 || snapshot.balanceAttemptsPerUtcMonth > 0;
  const serviceThrough = utc(snapshot.serviceThrough);
  const runwayThrough = Math.max(checkedAt, Number.isFinite(serviceThrough) ? serviceThrough : checkedAt) + leadMs;
  if (snapshot.commitments && (!(serviceThrough >= checkedAt) ||
      [snapshot.soldThrough, snapshot.nextPossibleCharge].some(value => value !== null && utc(value) > serviceThrough) ||
      snapshot.missingFunding ||
      snapshot.fundingSlackSeconds === null || snapshot.fundingSlackSeconds < leadMs / 1000)) {
    blockers.push('unfunded_household_commitments');
  }
  if (snapshot.uncertainProviderCommitments || snapshot.unreviewedDepartures) blockers.push('unreconciled_provider_billing');
  if (evidence.reviewedNativeAuthorizations !== snapshot.nativeAuthorizations ||
      evidence.reviewedStripeAuthorizations !== snapshot.stripeAuthorizations) {
    blockers.push('unreviewed_checkout_authorizations');
  }
  if (snapshot.unreviewedRetirements) blockers.push('unreconciled_provider_retirements');
  if (snapshot.missingProviderWindow) blockers.push('missing_provider_window');
  if ((snapshot.commitments || snapshot.providerLinkHolds) && !snapshot.providerDispatchFunded) {
    blockers.push('unfunded_provider_dispatches');
  }
  if ((snapshot.commitments && !snapshot.balanceFunded) ||
      evidence.balanceAttemptsBudgetedPerUtcMonth < snapshot.balanceAttemptsPerUtcMonth) {
    blockers.push('unfunded_balance_attempts');
  }

  if (snapshot.providerUtcBuckets > evidence.billableUtcBuckets ||
      (snapshot.commitments > 0 && !snapshot.providerUtcBuckets)) {
    blockers.push('unreviewed_quota_periods');
  }
  const cutoff = utc(snapshot.nextProviderWindowClose);
  if (cutoff <= checkedAt + leadMs) blockers.push('provider_window_rollover_due');

  if (hasExposure && (!(utc(evidence.providerCommittedThrough) >= runwayThrough) ||
      evidence.providerItemsBudgeted < snapshot.providerItemExposure + snapshot.providerLinkHolds)) {
    blockers.push('unfunded_provider_runway');
  }

  const floor = approvedFloor(input, runwayThrough, hasExposure);
  if (!floor) blockers.push('missing_or_changed_approved_costs');
  const serviceFloor = floor?.ordinaryServiceCents ?? 0;
  const lateFloor = floor?.lateNativePerCheckoutCents ?? 0;
  if (evidence.ordinaryServiceCents < serviceFloor) blockers.push('underfunded_renewal_service');
  const incrementalLate = BigInt(snapshot.lateNativeExposure) *
    BigInt(Math.max(lateFloor, evidence.lateNativePerCheckoutCents));
  const approvedLate = floor?.approvedLateReserveCents ?? 0n;
  const lateCash = approvedLate > incrementalLate ? approvedLate : incrementalLate;
  const allocatedLateCash = BigInt(evidence.lateNativeReservedCents);
  if (snapshot.lateNativeExposure && (!evidence.lateNativePerCheckoutCents ||
      evidence.lateNativePerCheckoutCents < lateFloor || allocatedLateCash < lateCash)) {
    blockers.push('unfunded_late_native_approvals');
  }
  const ordinaryCash = BigInt(Math.max(serviceFloor, evidence.ordinaryServiceCents)) + BigInt(evidence.unpaidAndRetirementCents);
  const cash = ordinaryCash + (lateCash > allocatedLateCash ? lateCash : allocatedLateCash);
  if (hasExposure && (!(utc(evidence.cashBudgetThrough) >= runwayThrough) ||
      evidence.commitmentsBudgeted < snapshot.commitments ||
      (snapshot.commitments ? !evidence.ordinaryServiceCents : ordinaryCash === 0n))) {
    blockers.push('incomplete_cash_runway_review');
  }
  if (cash > BigInt(evidence.cashAvailableCents)) blockers.push('unfunded_renewal_cash');

  const nextDecision = Math.min(...[snapshot.nextPossibleCharge, snapshot.nextCoverageEnd, snapshot.nextProviderWindowClose]
    .filter(value => value !== null).map(utc)) - leadMs;
  // No enrollment decision can be made from a review of a paused cohort.
  const canReviewSales = !blockers.length && snapshot.salesEnabledHouseholds > 0 &&
    (snapshot.potentialNewCheckouts > 0 || snapshot.nativeAuthorizations > 0 || snapshot.stripeAuthorizations > 0);
  const reviewDeadline = Math.min(checkedAt + dayMs, utc(evidence.reviewedAt) + dayMs,
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    Number.isFinite(cutoff) ? cutoff - leadMs : Infinity);
  const signedFields = Object.keys(input.snapshot).sort().map(key => [key, input.snapshot[key]]);
  const reviewId = canReviewSales && reviewDeadline > now.getTime() ? createHash('sha256')
    .update(JSON.stringify(['connect-sales-review-v2', expectedRelease, signedFields,
      evidenceFields.map(key => [key, evidence[key]])])).digest('hex') : null;
  return {
    pass: blockers.length === 0, blockers, reviewId,
    salesReviewValidUntil: reviewId ? timestamp(reviewDeadline) : null,
    salesPolicyEnabledHouseholds: snapshot.salesEnabledHouseholds,
    obligations: snapshot.commitments,
    nativeAuthorizations: snapshot.nativeAuthorizations,
    stripeAuthorizations: snapshot.stripeAuthorizations,
    overdueAuthorizations: snapshot.overdueAuthorizations,
    liveProviderLinkHolds: snapshot.providerLinkHolds,
    balanceAttemptsPerUtcMonth: snapshot.balanceAttemptsPerUtcMonth,
    soldThrough: snapshot.soldThrough,
    nextCoverageEnd: snapshot.nextCoverageEnd,
    nextPossibleCharge: snapshot.nextPossibleCharge,
    nextProviderWindowClose: snapshot.nextProviderWindowClose,
    nextCheckBy: Number.isFinite(nextDecision) ? timestamp(Math.max(checkedAt, nextDecision)) : null,
    requiredRunwayThrough: hasExposure ? timestamp(runwayThrough) : null,
    minimumServiceCents: floor?.ordinaryServiceCents ?? null,
    minimumLateNativePerCheckoutCents: floor?.lateNativePerCheckoutCents ?? null,
    invoiceMonths: floor?.months ?? null,
    requiredCashCents: floor ? cash.toString() : null,
    requiredLateNativeCashCents: floor ? lateCash.toString() : null,
  };
}

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

function snapshotQuery() {
  const inventory = read('../bank-cost-reconciliation.sql').split('\n-- begin inventory query\n')[1]
    ?.split('\n-- end inventory query\n')[0];
  if (!inventory?.endsWith(';')) throw new Error('Could not prepare the Connect inventory query.');
  return 'with inventory as (\n' + inventory.slice(0, -1) + '\n),\n' + read('./connect-renewals.sql');
}

const limits = "set local search_path = pg_catalog;\nset local row_security = off;\nset local statement_timeout = '30s';\n";
export function connectRenewalSnapshotSql() {
  return 'begin read only;\n' + limits + snapshotQuery() + 'rollback;\n';
}

// Operator-only. Supply the exact passing review digest separately, then
// rehearse the aggregate recheck inside a transaction that rolls back.
export function connectRenewalReviewSql(input, approvedId, now = new Date()) {
  const result = checkConnectRenewals(input, now);
  if (!result.pass) return { pass: false, blockers: result.blockers };
  if (!result.reviewId || !result.salesReviewValidUntil || result.reviewId !== approvedId) {
    return { pass: false, blockers: ['missing_or_changed_sales_review'] };
  }
  const { snapshot } = input;
  const expires = Math.min(utc(snapshot.snapshotUtc) + 15 * 60_000, utc(result.salesReviewValidUntil));
  const observed = snapshotQuery().trim().slice(0, -1)
    .replaceAll('statement_timestamp()', `'${snapshot.snapshotUtc}'::timestamptz`);
  const sql = `-- Confirm the reviewed renewal obligations in the intended project.
-- This transaction does not set any enrollment flag. Rehearse with rollback.
begin;
${limits}lock table mintea_billing.monitor in share row exclusive mode nowait;
lock table mintea_billing.checkouts in share row exclusive mode nowait;
lock table mintea_deploy.backend, mintea_billing.budget, mintea_billing.policy, mintea_billing.opening_windows,
  mintea_billing.subjects, mintea_billing.subscriptions, mintea_billing.departures,
  mintea_connect.policy, mintea_connect.provider_windows, mintea_connect.link_starts, mintea_connect.retirements,
  mintea_connect_balance.attempts, mintea_connect_retirement.jobs, mintea_plaid_pilot.policy, mintea_plaid_pilot.receipts,
  mintea_plaid_balance.policy, mintea_plaid_balance.service_usage, mintea_plaid_balance.household_usage,
  mintea_plaid_escrow.removed_items, public.plaid_items, public.plaid_disconnect_receipts, public.plaid_exchange_requests,
  public.households, public.household_members, public.account_deletion_requests, public.profiles, public.accounts
  in share mode nowait;
do $funding$
declare
  actual jsonb;
  carried bigint;
begin
  if clock_timestamp() < '${snapshot.snapshotUtc}'::timestamptz
    or clock_timestamp() >= '${timestamp(expires)}'::timestamptz then
    raise exception 'The renewal review expired';
  end if;
  select connect_renewal_snapshot into strict actual from (
${observed}
  ) reviewed;
  if actual is distinct from $snapshot$${JSON.stringify(snapshot)}$snapshot$::jsonb
    or clock_timestamp() >= '${timestamp(expires)}'::timestamptz then
    raise exception 'Connect obligations changed after review';
  end if;
  update mintea_billing.monitor set
    renewal_review = '${result.reviewId}', renewal_scope = '${snapshot.reviewScope}',
    renewal_as_of = '${snapshot.snapshotUtc}'::timestamptz,
    renewal_expires_at = '${result.salesReviewValidUntil}'::timestamptz
    where singleton and (renewal_as_of is null or renewal_as_of < '${snapshot.snapshotUtc}'::timestamptz);
  if not found then raise exception 'The current renewal review is newer or already recorded'; end if;
  -- Refresh only the exact open authorizations rechecked under lock above.
  -- A new digest never settles a purchase or refunds an issued place.
  update mintea_billing.checkouts c set funding_review = '${result.reviewId}'
    where c.released_at is null and c.resolved_at is null and mintea_billing.carryable_checkout(c);
  get diagnostics carried = row_count;
  if carried <> ${snapshot.nativeAuthorizations + snapshot.stripeAuthorizations}
    or clock_timestamp() >= '${timestamp(expires)}'::timestamptz then
    raise exception 'Connect authorizations changed after review';
  end if;
end;
$funding$;
rollback;
`;
  return { pass: true, sql };
}
