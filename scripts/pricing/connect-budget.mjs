import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { checkConnectPilot, reviewExample } from './decision.mjs';
import { operatingCoverage, operatingVersion } from './operations.mjs';
import { budgetIssues, connectPilotCode, connectionCapacity, evaluate, openingCostIssues,
  runoffAssumptions, validateOpening, validateScenario } from './households.mjs';

const maxSnapshotAge = 15 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
const checkoutMs = 60 * 60 * 1000;
const snapshotSchema = 3;
const minimumRelease = '20261228060000';
const digestPattern = /^[a-f0-9]{64}$/;
const releasePattern = /^([0-9]{14})@(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sourcePattern = /^[A-Za-z][A-Za-z0-9_.-]{2,79}$/;

const feeFields = ['appleMonthly', 'appleAnnual', 'googleMonthly', 'googleAnnual', 'stripeMonthly', 'stripeAnnual'];
const countFields = ['checkoutLimit', 'additionalHouseholds', 'providerExistingItems', 'providerUnresolvedItems',
  'providerNewItemCapacity', 'otherProjectBalanceCalls', 'otherServiceBalanceCalls'];
const sourceFields = ['approval', 'rates', 'inventory', 'cohorts', 'funding', 'limits', 'coverage', 'operations', 'loadTest'];
const stateCounts = ['issued', 'checkouts', 'subscriptions', 'balanceAttempts', 'enabledSalesPolicies',
  'readyHouseholds', 'households', 'familySeparationSlots', 'legacyItems', 'unresolvedItems',
  'pilotSpent', 'pilotReceipts', 'legacyDispatchHeadroom', 'paidReservedDispatches'];
const stateCaps = ['checkoutLimit', 'pilotLimit', 'balanceHouseholdLimit', 'balanceServiceLimit'];
const stateFlags = ['hasBudgetReview', 'pilotEnabled', 'balanceEnabled'];

const blank = fields => Object.fromEntries(fields.map(field => [field, null]));
export const connectBudgetExample = Object.freeze({
  scenario: null, opening: null, operations: null, evidence: reviewExample, snapshot: null, expectedRelease: null,
  plan: { ...blank(countFields), otherMonthlyUsd: null, otherUnpaidUsd: null, salesThrough: null, lateApprovalReserveUsd: null, billableUtcBuckets: null, feesPct: blank(feeFields) },
  approval: { kind: null, approvedOn: null, sources: blank(sourceFields) },
});

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, fields) => record(value) && Object.keys(value).length === fields.length &&
  fields.every(key => Object.hasOwn(value, key));
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e9;
const cap = value => Number.isInteger(value) && value > 0 && value <= 2147483647;
const matching = (pattern, value) => typeof value === 'string' && pattern.exec(value)?.[0] === value;

function utcStamp(value, dateOnly = false) {
  const pattern = dateOnly ? /^\d{4}-\d\d-\d\d$/ : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
  if (!matching(pattern, value)) return NaN;
  const ms = Date.parse(dateOnly ? value + 'T00:00:00Z' : value);
  if (!Number.isFinite(ms)) return NaN;
  const iso = new Date(ms).toISOString();
  return (dateOnly ? iso.slice(0, 10) : iso.replace('.000Z', 'Z')) === value ? ms : NaN;
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!record(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
}

function reviewId(input) {
  return createHash('sha256').update(JSON.stringify(['mintea-initial-connect-budget-v6', operatingVersion, connectPilotCode, sorted(input)])).digest('hex');
}

function validSnapshot(snapshot) {
  return hasFields(snapshot, ['schema', 'snapshotUtc', 'state']) && snapshot.schema === snapshotSchema &&
    Number.isFinite(utcStamp(snapshot.snapshotUtc)) &&
    hasFields(snapshot.state, ['backendRelease', 'coverageThrough', 'openingProviderThrough', 'coverageFingerprint',
      'openingUtcBuckets', 'balanceUsage', ...stateCounts, ...stateCaps, ...stateFlags]) &&
    (snapshot.state.backendRelease === null || typeof snapshot.state.backendRelease === 'string') &&
    matching(digestPattern, snapshot.state.coverageFingerprint) &&
    (snapshot.state.coverageThrough === null || Number.isFinite(utcStamp(snapshot.state.coverageThrough))) &&
    (snapshot.state.openingProviderThrough === null || Number.isFinite(utcStamp(snapshot.state.openingProviderThrough))) &&
    stateCaps.every(key => snapshot.state[key] === null || cap(snapshot.state[key])) &&
    stateCounts.every(key => count(snapshot.state[key])) &&
    stateFlags.every(key => typeof snapshot.state[key] === 'boolean') &&
    (snapshot.state.readyHouseholds ? [1, 2, 3].includes(snapshot.state.openingUtcBuckets) : snapshot.state.openingUtcBuckets === 0) &&
    Array.isArray(snapshot.state.balanceUsage) && snapshot.state.balanceUsage.length === 3 &&
    snapshot.state.balanceUsage.every(row => Array.isArray(row) && row.length === 2 && row.every(count));
}

function planValid(plan) {
  const lateReserve = plan?.lateApprovalReserveUsd;
  return hasFields(plan, Object.keys(connectBudgetExample.plan)) &&
    countFields.every(key => count(plan[key])) && cap(plan.checkoutLimit) &&
    [plan.otherMonthlyUsd, plan.otherUnpaidUsd].every(value =>
      Number.isFinite(value) && value >= 0 && value <= 1e9 && Number(value.toFixed(4)) === value) &&
    Number.isFinite(utcStamp(plan.salesThrough)) && [1, 2, 3].includes(plan.billableUtcBuckets) &&
    Number.isFinite(lateReserve) && lateReserve >= 0 && lateReserve <= 1e9 &&
    Number(lateReserve.toFixed(2)) === lateReserve &&
    hasFields(plan.feesPct, feeFields) && feeFields.every(key =>
      Number.isFinite(plan.feesPct[key]) && plan.feesPct[key] >= 0 && plan.feesPct[key] < 100 &&
      Number(plan.feesPct[key].toFixed(2)) === plan.feesPct[key]);
}

function approved(approval, now, evidence, snapshot) {
  if (!hasFields(approval, ['kind', 'approvedOn', 'sources']) || approval.kind !== 'approved-private-evidence' ||
      !hasFields(approval.sources, sourceFields) || !sourceFields.every(key => matching(sourcePattern, approval.sources[key]))) return false;
  const reviewed = utcStamp(approval.approvedOn, true);
  const today = utcStamp(now.toISOString().slice(0, 10), true);
  return reviewed <= today && reviewed >= today - 30 * dayMs &&
    reviewed >= utcStamp(snapshot.snapshotUtc.slice(0, 10), true) &&
    Object.keys(reviewExample).filter(key => key !== 'reviewedScenario')
      .every(key => utcStamp(evidence[key], true) <= reviewed);
}

function effectiveReviewStamp(approval, evidence) {
  return Math.min(...[approval.approvedOn, ...Object.keys(reviewExample)
    .filter(key => key !== 'reviewedScenario').map(key => evidence[key])].map(day => utcStamp(day, true)));
}

function commitmentIssues({ scenario, opening, plan, approval, evidence, snapshot: { state } }, now) {
  const issues = [];
  if (state.checkoutLimit !== null || state.hasBudgetReview ||
      [state.issued, state.checkouts, state.subscriptions, state.balanceAttempts, state.enabledSalesPolicies].some(Boolean)) {
    issues.push('existing_checkout_budget_or_commitments');
  }
  if (scenario.paying > plan.checkoutLimit || plan.checkoutLimit > scenario.households ||
      state.households + state.familySeparationSlots + plan.additionalHouseholds > scenario.households) {
    issues.push('uncovered_household_cohort');
  }
  const salesThrough = utcStamp(plan.salesThrough);
  const effectiveReview = effectiveReviewStamp(approval ?? {}, evidence);
  // The last eligible lease must end by salesThrough. Allow the longest
  // verified annual term from that instant, regardless of leap year or DST.
  const coverageThrough = salesThrough + 368 * dayMs;
  if (!(salesThrough > now.getTime() + checkoutMs && salesThrough <= effectiveReview + 30 * dayMs) ||
      !(utcStamp(state.coverageThrough) >= coverageThrough) ||
      state.readyHouseholds < plan.checkoutLimit) {
    issues.push('unfunded_paid_coverage');
  }
  if (opening.minimumPaidServiceDays === null ||
      !(salesThrough + opening.minimumPaidServiceDays * dayMs <= utcStamp(state.openingProviderThrough))) {
    issues.push('unfunded_provider_opening_window');
  }
  const paidOpeningDispatches = 2 * scenario.monthlyBillableItemsCap * plan.checkoutLimit;
  const dispatchHeadroom = state.pilotLimit === null ? 0 : state.pilotLimit - state.pilotSpent;
  const allocated = Math.max(state.paidReservedDispatches, paidOpeningDispatches) + state.legacyDispatchHeadroom;
  if (state.pilotEnabled !== true || state.pilotSpent !== state.pilotReceipts || dispatchHeadroom < allocated ||
      dispatchHeadroom + plan.providerUnresolvedItems > plan.providerNewItemCapacity) {
    issues.push('unfunded_provider_dispatches');
  }
  if (state.legacyItems + plan.providerExistingItems > scenario.legacyItems ||
      state.unresolvedItems + plan.providerUnresolvedItems + Math.max(0, dispatchHeadroom - paidOpeningDispatches) > opening.otherUnsettledItems ||
      opening.otherUnsettledItems + scenario.monthlyBillableItemsCap * plan.checkoutLimit > scenario.unsettledItemCap) {
    issues.push('uncovered_item_exposure');
  }
  const balanceLimit = state.balanceServiceLimit ?? 0;
  const [currentUsage] = state.balanceUsage;
  const paidAttempts = 2 * plan.checkoutLimit;
  const nonPaid = Math.max(currentUsage[0], plan.otherServiceBalanceCalls);
  if (plan.billableUtcBuckets < state.openingUtcBuckets) issues.push('unfunded_opening_utc_buckets');
  // A provider period can include already-used prior UTC buckets. Budget the
  // larger of recorded usage and the cap in every potentially billed bucket.
  const maxUsage = Math.max(balanceLimit, ...state.balanceUsage.map(([reserved]) => reserved));
  if (state.balanceHouseholdLimit < 2 || balanceLimit < state.balanceHouseholdLimit ||
      balanceLimit < paidAttempts + nonPaid || state.balanceUsage.some(([reserved, households]) => reserved !== households) ||
      plan.billableUtcBuckets * (maxUsage + plan.otherProjectBalanceCalls) >
        scenario.monthlyBillableCallsCap * plan.checkoutLimit + scenario.extraCalls) {
    issues.push('unfunded_balance_attempts');
  }
  return issues;
}

function cohortIssues({ scenario, opening, plan }, runoff) {
  const blockers = [];
  // A global checkout limit cannot enforce a channel or cadence share.
  // Check both end-point mixes at their greatest approved channel fees.
  for (const cadence of ['Monthly', 'Annual']) {
    const fullFee = Math.max(...['apple', 'google', 'stripe'].map(channel => plan.feesPct[channel + cadence]));
    if (fullFee + Math.max(scenario.lossesPct, scenario.worstLossesPct) >= 100) {
      blockers.push('unfunded_' + cadence.toLowerCase() + '_cohort');
      continue;
    }
    const atExpectedDemand = { ...scenario, annualPct: cadence === 'Annual' ? 100 : 0,
      iosFeePct: fullFee, androidFeePct: fullFee };
    const atCap = { ...atExpectedDemand, paying: plan.checkoutLimit };
    if (budgetIssues(atExpectedDemand, evaluate(atExpectedDemand)).length ||
        openingCostIssues(atExpectedDemand, connectionCapacity(atExpectedDemand, opening)).length ||
        budgetIssues(atCap, evaluate(atCap)).length ||
        openingCostIssues(atCap, connectionCapacity(atCap, opening)).length) {
      blockers.push('unfunded_' + cadence.toLowerCase() + '_cohort');
    }
    if (runoff.paying < scenario.paying) {
      // Test the depleted monthly cohort against each cadence's economics.
      // Annual terms can earn through expiry even when sales are paused.
      const atRunoff = evaluate({ ...atExpectedDemand, paying: runoff.paying });
      if (!atRunoff.base.meetsTarget || !atRunoff.full.coversCosts || !atRunoff.stress.meetsTarget) {
        blockers.push('unfunded_' + cadence.toLowerCase() + '_runoff');
      }
    }
  }
  return blockers;
}

export function checkConnectBudget(input, now = new Date(), approvedId) {
  if (!hasFields(input, Object.keys(connectBudgetExample))) throw new Error('Invalid initial Connect budget input.');
  if (!planValid(input.plan) || !validSnapshot(input.snapshot) || !input.scenario || !input.opening) {
    return { pass: false, blockers: ['missing_or_invalid_launch_inputs'] };
  }
  validateScenario(input.scenario);
  validateOpening(input.opening);
  const { scenario, opening, evidence, snapshot, expectedRelease, approval } = input;
  const runoff = runoffAssumptions(scenario);
  const blockers = [];
  const age = now.getTime() - utcStamp(snapshot.snapshotUtc);
  if (!(age >= 0 && age < maxSnapshotAge) || now.toISOString().slice(0, 7) !== snapshot.snapshotUtc.slice(0, 7)) {
    blockers.push('stale_launch_snapshot');
  }
  if (!matching(releasePattern, expectedRelease) || expectedRelease.slice(0, 14) < minimumRelease ||
      snapshot.state.backendRelease !== expectedRelease) blockers.push('unverified_backend_release');
  const cost = checkConnectPilot(scenario, evidence, now, opening);
  // Existing Items can keep syncing during commissioning. Budget one
  // household's traffic per legacy Item until verified overlap is known.
  const bankHouseholds = Math.min(scenario.households, input.plan.checkoutLimit + scenario.legacyItems);
  blockers.push(...cost.blockers, ...operatingCoverage(input.operations, scenario, bankHouseholds,
    input.plan.otherMonthlyUsd, input.plan.otherUnpaidUsd));
  if (!approved(approval, now, evidence, snapshot)) blockers.push('unapproved_launch_evidence');
  blockers.push(...commitmentIssues(input, now));
  let lateApprovalReserveRequiredUsd;
  if (cost.connectCostPass && input.plan.checkoutLimit <= scenario.households) {
    const lateOpening = connectionCapacity({ ...scenario, paying: input.plan.checkoutLimit },
      { ...opening, minimumPaidServiceDays: 0 });
    lateApprovalReserveRequiredUsd = lateOpening.allNewStressLossFundingUsd;
    const lateReserve = input.plan.lateApprovalReserveUsd;
    if (lateReserve < lateApprovalReserveRequiredUsd) blockers.push('unfunded_late_approval_reserve');
    // The provision is part of one verified cash total. Only the residual
    // cash can fund the ordinary opening and its expected payout lag.
    if (lateReserve > scenario.reserveBudgetUsd) {
      blockers.push('unfunded_launch_after_late_reserve');
    } else {
      const available = { ...scenario, reserveBudgetUsd: Number((scenario.reserveBudgetUsd - lateReserve).toFixed(4)) };
      if (!connectionCapacity(available, opening).allNewReserveCovered) blockers.push('unfunded_launch_after_late_reserve');
      blockers.push(...cohortIssues({ ...input, scenario: available }, runoff));
    }
  }
  const id = reviewId(input);
  if (approvedId !== undefined && (!matching(digestPattern, approvedId) || approvedId !== id)) {
    blockers.push('approval_fingerprint_mismatch');
  }
  return { pass: blockers.length === 0, blockers, id, lateApprovalReserveRequiredUsd, runoff };
}

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

function stateQuery() {
  const inventory = read('../bank-cost-reconciliation.sql').split('\n-- begin inventory query\n')[1]
    ?.split('\n-- end inventory query\n')[0];
  if (!inventory?.endsWith(';')) throw new Error('Could not prepare the Connect inventory query.');
  return 'with inventory as (\n' + inventory.slice(0, -1) + '\n),\n' + read('./connect-budget-snapshot.sql');
}

function operatorTransaction(mode) {
  return 'begin' + mode + ';\nset local search_path = pg_catalog;\nset local row_security = off;\n' +
    "set local statement_timeout = '30s';\n";
}

export function connectBudgetSnapshotSql() {
  return operatorTransaction(' read only') + stateQuery() + `select jsonb_build_object(
  'schema', ${snapshotSchema}, 'snapshotUtc', to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'state', state
) as connect_budget_snapshot from rollout_state;
rollback;
`;
}

export function connectBudgetSql(input, approvedId, now = new Date()) {
  const result = checkConnectBudget(input, now, approvedId ?? null);
  if (!result.pass) return { ...result, id: undefined };
  const { snapshot, plan, opening, approval, evidence } = input;
  // The deployed freshness check measures from the oldest effective review
  // date, so it cannot outlive a source approval included in this budget.
  const earliestReview = effectiveReviewStamp(approval, evidence);
  const reviewedAt = new Date(earliestReview).toISOString();
  const expiresAt = new Date(Math.min(utcStamp(snapshot.snapshotUtc) + maxSnapshotAge,
    earliestReview + 30 * dayMs, utcStamp(plan.salesThrough) - checkoutMs)).toISOString();
  if (Date.parse(expiresAt) <= now.getTime()) return { pass: false, blockers: ['launch_review_expires'] };

  // All values entering SQL are validated numeric/UTC fields, a digest, or
  // aggregate JSON with constrained text values. No evidence refs or rates.
  const sql = `-- Initial Connect budget review. Verify the project in the owner SQL console.
-- Match the approved model to MINTEA_CONNECT_COST_MODEL in a separate release step.
-- The final rollback is intentional.
` + operatorTransaction('') + `lock table mintea_billing.budget in share row exclusive mode nowait;
lock table mintea_billing.opening_windows in share row exclusive mode nowait;
lock table mintea_deploy.backend, mintea_billing.policy, mintea_billing.checkouts, mintea_billing.subscriptions,
  mintea_connect.policy, mintea_connect.provider_windows, mintea_connect.link_starts, mintea_connect.retirements,
  mintea_connect_balance.attempts, mintea_plaid_pilot.policy, mintea_plaid_pilot.receipts,
  mintea_plaid_balance.policy, mintea_plaid_balance.service_usage, mintea_plaid_balance.household_usage,
  mintea_plaid_escrow.removed_items, public.plaid_items, public.plaid_item_secrets, public.plaid_disconnect_receipts,
  public.plaid_exchange_requests,
  public.households, public.household_members, public.account_deletion_requests, public.profiles, public.accounts
  in share mode nowait;
do $connect_budget$
declare
  observed jsonb;
begin
  if clock_timestamp() < '${snapshot.snapshotUtc}'::timestamptz
    or clock_timestamp() >= '${expiresAt}'::timestamptz
    or date_trunc('month', clock_timestamp() at time zone 'UTC') <>
      date_trunc('month', '${snapshot.snapshotUtc}'::timestamptz at time zone 'UTC') then
    raise exception 'The Connect budget review has expired';
  end if;
${stateQuery()}
  select state into strict observed from rollout_state;
  if observed is distinct from $reviewed_state$${JSON.stringify(sorted(snapshot.state))}$reviewed_state$::jsonb
    or clock_timestamp() >= '${expiresAt}'::timestamptz then
    raise exception 'Connect budget state changed after review';
  end if;
  update mintea_billing.budget set checkout_limit = ${plan.checkoutLimit},
    reviewed_model = '${result.id}', reviewed_at = '${reviewedAt}'::timestamptz,
    reviewed_checkout_through = '${plan.salesThrough}'::timestamptz,
    reviewed_opening_service_days = ${opening.minimumPaidServiceDays}
    where singleton and issued = 0 and checkout_limit is null and reviewed_model is null and reviewed_at is null;
  if not found then raise exception 'The initial Connect budget no longer applies'; end if;
${stateQuery()}
  insert into mintea_billing.opening_windows (household_id, reviewed_model, starts_at, ends_at)
    select household_id, '${result.id}', starts_at, ends_at from ready_households;
end;
$connect_budget$;
rollback;
`;
  return { pass: true, id: result.id, sql };
}
