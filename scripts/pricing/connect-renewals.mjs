import { readFileSync } from 'node:fs';

const dayMs = 86_400_000;
const releasePattern = /^([0-9]{14})@(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const counts = ['commitments', 'openSubscriptions', 'stripeOpenSubscriptions', 'unresolvedCheckouts',
  'potentialNewCheckouts', 'lateNativeExposure', 'uncertainProviderCommitments', 'unreviewedDepartures',
  'salesEnabledHouseholds', 'providerItemExposure', 'unreviewedRetirements', 'missingFunding', 'missingProviderWindow',
  'providerLinkHolds', 'balanceAttemptsPerUtcMonth'];
const flags = ['providerDispatchFunded', 'balanceFunded'];
const dates = ['soldThrough', 'nextCoverageEnd', 'nextPossibleCharge', 'nextProviderWindowClose', 'serviceThrough'];
const evidenceFields = ['reviewedAt', 'reference', 'operatorLeadDays', 'providerCommittedThrough',
  'providerItemsBudgeted', 'balanceAttemptsBudgetedPerUtcMonth', 'commitmentsBudgeted', 'cashBudgetThrough', 'cashAvailableCents',
  'ordinaryServiceCents', 'unpaidAndRetirementCents', 'lateNativePerCheckoutCents', 'lateNativeReservedCents'];

export const connectRenewalExample = Object.freeze({
  expectedRelease: null,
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
  return exact(snapshot, ['schema', 'backendRelease', 'snapshotUtc', 'fundingSlackSeconds', ...counts, ...flags, ...dates]) &&
    snapshot.schema === 3 && Number.isFinite(utc(snapshot.snapshotUtc)) &&
    counts.every(field => count(snapshot[field])) && dates.every(field => dateOrNull(snapshot[field])) &&
    flags.every(field => typeof snapshot[field] === 'boolean') &&
    (snapshot.fundingSlackSeconds === null || Number.isSafeInteger(snapshot.fundingSlackSeconds)) &&
    snapshot.openSubscriptions + snapshot.unresolvedCheckouts + snapshot.potentialNewCheckouts <= snapshot.commitments &&
    snapshot.stripeOpenSubscriptions <= snapshot.openSubscriptions && snapshot.lateNativeExposure <= snapshot.commitments &&
    ((snapshot.soldThrough === null && snapshot.nextCoverageEnd === null) ||
      utc(snapshot.nextCoverageEnd) <= utc(snapshot.soldThrough));
}

function validEvidence(evidence) {
  return exact(evidence, evidenceFields) && Number.isFinite(utc(evidence.reviewedAt)) &&
    typeof evidence.reference === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{2,79}$/.test(evidence.reference) &&
    count(evidence.operatorLeadDays) && evidence.operatorLeadDays > 0 && evidence.operatorLeadDays <= 365 &&
    ['providerCommittedThrough', 'cashBudgetThrough'].every(field => dateOrNull(evidence[field])) &&
    ['providerItemsBudgeted', 'balanceAttemptsBudgetedPerUtcMonth', 'commitmentsBudgeted', 'cashAvailableCents', 'ordinaryServiceCents',
      'unpaidAndRetirementCents', 'lateNativePerCheckoutCents', 'lateNativeReservedCents'].every(field => count(evidence[field]));
}

export function checkConnectRenewals(input, now = new Date()) {
  const { expectedRelease, snapshot, evidence } = input ?? {};
  if (!exact(input, Object.keys(connectRenewalExample)) || !validSnapshot(snapshot) || !validEvidence(evidence)) {
    return { pass: false, blockers: ['missing_or_invalid_renewal_inputs'] };
  }

  const blockers = [];
  const checkedAt = utc(snapshot.snapshotUtc);
  const age = now.getTime() - checkedAt;
  if (!(age >= 0 && age < 15 * 60_000)) blockers.push('stale_renewal_snapshot');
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
  if (snapshot.unreviewedRetirements) blockers.push('unreconciled_provider_retirements');
  if (snapshot.missingProviderWindow) blockers.push('missing_provider_window');
  if ((snapshot.commitments || snapshot.providerLinkHolds) && !snapshot.providerDispatchFunded) {
    blockers.push('unfunded_provider_dispatches');
  }
  if ((snapshot.commitments && !snapshot.balanceFunded) ||
      evidence.balanceAttemptsBudgetedPerUtcMonth < snapshot.balanceAttemptsPerUtcMonth) {
    blockers.push('unfunded_balance_attempts');
  }

  const cutoff = utc(snapshot.nextProviderWindowClose);
  if (cutoff <= checkedAt + leadMs) blockers.push('provider_window_rollover_due');

  if (hasExposure && (!(utc(evidence.providerCommittedThrough) >= runwayThrough) ||
      evidence.providerItemsBudgeted < snapshot.providerItemExposure + snapshot.providerLinkHolds)) {
    blockers.push('unfunded_provider_runway');
  }

  const lateCash = BigInt(snapshot.lateNativeExposure) * BigInt(evidence.lateNativePerCheckoutCents);
  const allocatedLateCash = BigInt(evidence.lateNativeReservedCents);
  if (snapshot.lateNativeExposure && (!evidence.lateNativePerCheckoutCents ||
      allocatedLateCash < lateCash)) blockers.push('unfunded_late_native_approvals');
  const ordinaryCash = BigInt(evidence.ordinaryServiceCents) + BigInt(evidence.unpaidAndRetirementCents);
  const cash = ordinaryCash + (lateCash > allocatedLateCash ? lateCash : allocatedLateCash);
  if (hasExposure && (!(utc(evidence.cashBudgetThrough) >= runwayThrough) ||
      evidence.commitmentsBudgeted < snapshot.commitments ||
      (snapshot.commitments ? !evidence.ordinaryServiceCents : ordinaryCash === 0n))) {
    blockers.push('incomplete_cash_runway_review');
  }
  if (cash > BigInt(evidence.cashAvailableCents)) blockers.push('unfunded_renewal_cash');

  const nextDecision = Math.min(...[snapshot.nextPossibleCharge, snapshot.nextCoverageEnd, snapshot.nextProviderWindowClose]
    .filter(value => value !== null).map(utc)) - leadMs;
  return {
    pass: blockers.length === 0, blockers,
    salesPolicyEnabledHouseholds: snapshot.salesEnabledHouseholds,
    obligations: snapshot.commitments,
    liveProviderLinkHolds: snapshot.providerLinkHolds,
    balanceAttemptsPerUtcMonth: snapshot.balanceAttemptsPerUtcMonth,
    soldThrough: snapshot.soldThrough,
    nextCoverageEnd: snapshot.nextCoverageEnd,
    nextPossibleCharge: snapshot.nextPossibleCharge,
    nextProviderWindowClose: snapshot.nextProviderWindowClose,
    nextCheckBy: Number.isFinite(nextDecision) ? timestamp(Math.max(checkedAt, nextDecision)) : null,
    requiredRunwayThrough: hasExposure ? timestamp(runwayThrough) : null,
    requiredCashCents: cash.toString(),
    requiredLateNativeCashCents: lateCash.toString(),
  };
}

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

export function connectRenewalSnapshotSql() {
  const inventory = read('../bank-cost-reconciliation.sql').split('\n-- begin inventory query\n')[1]
    ?.split('\n-- end inventory query\n')[0];
  if (!inventory?.endsWith(';')) throw new Error('Could not prepare the Connect inventory query.');
  return 'begin read only;\nset local search_path = pg_catalog;\nset local row_security = off;\n' +
    "set local statement_timeout = '30s';\n" + 'with inventory as (\n' + inventory.slice(0, -1) + '\n),\n' +
    read('./connect-renewals.sql') + 'rollback;\n';
}
