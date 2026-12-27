import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkConnectRenewals, connectRenewalExample, connectRenewalReviewSql, connectRenewalSnapshotSql } from '../scripts/pricing/connect-renewals.mjs';
import { home, otherHome, owner, outsider, scenario } from './support/household.mjs';
import { fixtureConnectBudget } from './support/connectBudget.mjs';
import { checkConnectBudget } from '../scripts/pricing/connect-budget.mjs';
import { scenarioId } from '../scripts/pricing/decision.mjs';

const now = new Date('2026-12-27T18:00:00Z');
const release = '20261228060000@' + 'b'.repeat(40);
const stamp = time => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
const day = 86_400_000;

function initialApproval(limit = 1) {
  const at = new Date('2026-01-02T18:00:00Z');
  const initialBudget = fixtureConnectBudget(at);
  Object.assign(initialBudget.plan, {
    checkoutLimit: limit, providerNewItemCapacity: 4 * limit, lateApprovalReserveUsd: 10,
  });
  Object.assign(initialBudget.snapshot.state, {
    readyHouseholds: limit, balanceServiceLimit: 2 * limit, pilotLimit: 4 * limit, paidReservedDispatches: 4 * limit,
  });
  initialBudget.scenario.unsettledItemCap = 2 * limit;
  initialBudget.scenario.extraCalls = 2 * limit * (initialBudget.plan.billableUtcBuckets - 1);
  initialBudget.evidence.reviewedScenario = scenarioId(initialBudget.scenario, initialBudget.opening);
  const result = checkConnectBudget(initialBudget, at);
  assert.deepEqual(result.blockers, []);
  return { initialBudget, model: result.id };
}

const { initialBudget, model } = initialApproval(2);

function input(at = now) {
  const when = offset => stamp(at.getTime() + offset * day);
  return {
    expectedRelease: release, initialBudget: structuredClone(initialBudget),
    snapshot: {
      schema: 5, backendRelease: release, snapshotUtc: when(0), reviewScope: 'e'.repeat(64),
      budgetModel: model, holdScope: 'c'.repeat(64), householdExposure: 3, providerUtcBuckets: 1,
      nativeAuthorizations: 0, stripeAuthorizations: 0, overdueAuthorizations: 0,
      commitments: 1, openSubscriptions: 1, stripeOpenSubscriptions: 1, unresolvedCheckouts: 0,
      potentialNewCheckouts: 0, lateNativeExposure: 0, uncertainProviderCommitments: 0, unreviewedDepartures: 0,
      salesEnabledHouseholds: 0, providerItemExposure: 1, unreviewedRetirements: 0,
      missingFunding: 0, missingProviderWindow: 0, fundingSlackSeconds: 10 * day / 1000,
      providerLinkHolds: 0, providerDispatchFunded: true, balanceFunded: true, balanceAttemptsPerUtcMonth: 2,
      soldThrough: when(7), nextCoverageEnd: when(7), nextPossibleCharge: when(7),
      nextProviderWindowClose: when(25), serviceThrough: when(40),
    },
    evidence: {
      reviewedAt: when(0), reference: 'fictional-approved-review', billableUtcBuckets: 1, operatorLeadDays: 5, providerCommittedThrough: when(45),
      providerItemsBudgeted: 1, commitmentsBudgeted: 1, cashBudgetThrough: when(45), cashAvailableCents: 15000,
      reviewedNativeAuthorizations: 0, reviewedStripeAuthorizations: 0, balanceAttemptsBudgetedPerUtcMonth: 2,
      ordinaryServiceCents: 12000, unpaidAndRetirementCents: 3000, lateNativePerCheckoutCents: 10000,
      lateNativeReservedCents: 0,
    },
  };
}

test('a paused sales policy still needs runway for the entire possible renewal and operator lead time', () => {
  const review = input();
  const decision = checkConnectRenewals(review, now);
  assert.equal(decision.pass, true);
  assert.equal(decision.salesPolicyEnabledHouseholds, 0);
  assert.equal(decision.soldThrough, '2027-01-03T18:00:00Z');
  assert.equal(decision.requiredRunwayThrough, '2027-02-10T18:00:00Z');
  assert.equal(decision.nextCheckBy, '2026-12-29T18:00:00Z');

  for (const [change, blocker] of [
    [value => { value.snapshot.fundingSlackSeconds = 5 * day / 1000 - 1; }, 'unfunded_household_commitments'],
    [value => { value.evidence.providerCommittedThrough = value.snapshot.soldThrough; }, 'unfunded_provider_runway'],
    [value => { value.evidence.cashBudgetThrough = value.snapshot.soldThrough; }, 'incomplete_cash_runway_review'],
    [value => { value.snapshot.nextProviderWindowClose = value.snapshot.snapshotUtc; }, 'provider_window_rollover_due'],
    [value => { value.snapshot.missingProviderWindow = 1; }, 'missing_provider_window'],
    [value => { value.snapshot.providerDispatchFunded = false; }, 'unfunded_provider_dispatches'],
    [value => { value.snapshot.providerLinkHolds = 1; }, 'unfunded_provider_runway'],
    [value => { value.snapshot.balanceFunded = false; }, 'unfunded_balance_attempts'],
    [value => { value.snapshot.balanceAttemptsPerUtcMonth = 3; }, 'unfunded_balance_attempts'],
    [value => { value.snapshot.unreviewedDepartures = 1; }, 'unreconciled_provider_billing'],
    [value => { value.snapshot.unreviewedRetirements = 1; }, 'unreconciled_provider_retirements'],
    [value => { value.snapshot.providerItemExposure += 1; }, 'unfunded_provider_runway'],
    [value => { value.snapshot.backendRelease = null; }, 'unverified_backend_release'],
    [value => { value.evidence.reviewedAt = '2026-12-26T18:00:00Z'; }, 'stale_private_renewal_evidence'],
  ]) {
    const changed = input();
    change(changed);
    assert.ok(checkConnectRenewals(changed, now).blockers.includes(blocker));
  }
});

test('native holds need explicit review and separate cash even after lease expiry', () => {
  const review = input();
  Object.assign(review.snapshot, { commitments: 2, unresolvedCheckouts: 1, lateNativeExposure: 1,
    nativeAuthorizations: 1, overdueAuthorizations: 1 });
  review.evidence.commitmentsBudgeted = 2;
  assert.ok(checkConnectRenewals(review, now).blockers.includes('unreviewed_checkout_authorizations'));
  review.evidence.reviewedNativeAuthorizations = 1;
  const short = checkConnectRenewals(review, now);
  assert.ok(short.blockers.includes('unfunded_late_native_approvals'));
  assert.ok(short.blockers.includes('unfunded_renewal_cash'));
  assert.equal(short.requiredCashCents, '25000');
  review.evidence.cashAvailableCents += 10000;
  assert.deepEqual(checkConnectRenewals(review, now).blockers, ['unfunded_late_native_approvals']);
  review.evidence.lateNativeReservedCents = 10000;
  const funded = checkConnectRenewals(review, now);
  assert.equal(funded.pass, true);
  assert.equal(funded.requiredLateNativeCashCents, '10000');
  assert.equal(funded.requiredCashCents, '25000');
  review.snapshot.uncertainProviderCommitments = 1;
  assert.ok(checkConnectRenewals(review, now).blockers.includes('unreconciled_provider_billing'));
});

test('an earlier paid coverage expiry sets the review date even when a later renewal determines the cash horizon', () => {
  const review = input();
  Object.assign(review.snapshot, {
    commitments: 2, nextCoverageEnd: stamp(now.getTime() + 2 * day),
  });
  review.evidence.commitmentsBudgeted = 2;
  const decision = checkConnectRenewals(review, now);
  assert.equal(decision.pass, true);
  assert.equal(decision.nextCheckBy, stamp(now));
  assert.equal(decision.requiredRunwayThrough, '2027-02-10T18:00:00Z');

  Object.assign(review.snapshot, { openSubscriptions: 0, stripeOpenSubscriptions: 0, nextPossibleCharge: null,
    serviceThrough: review.snapshot.soldThrough });
  const windingDown = checkConnectRenewals(review, now);
  assert.equal(windingDown.pass, true);
  assert.equal(windingDown.nextCheckBy, stamp(now));
  assert.equal(windingDown.requiredRunwayThrough, stamp(now.getTime() + 12 * day));
});

test('ongoing bank bills stay separate from prior invoices after paid coverage ends', () => {
  const review = input();
  Object.assign(review.snapshot, {
    commitments: 0, openSubscriptions: 0, stripeOpenSubscriptions: 0, soldThrough: null,
    nextCoverageEnd: null, nextPossibleCharge: null, nextProviderWindowClose: null,
    serviceThrough: null, fundingSlackSeconds: null,
  });
  Object.assign(review.evidence, { commitmentsBudgeted: 0, ordinaryServiceCents: 0, cashAvailableCents: 3000 });
  const short = checkConnectRenewals(review, now);
  assert.ok(short.blockers.includes('underfunded_renewal_service'));
  assert.ok(short.blockers.includes('unfunded_renewal_cash'));
  assert.ok(short.minimumServiceCents > 0);
  review.evidence.ordinaryServiceCents = short.minimumServiceCents;
  review.evidence.cashAvailableCents += short.minimumServiceCents;
  const funded = checkConnectRenewals(review, now);
  assert.equal(funded.pass, true);
  assert.equal(funded.requiredCashCents, String(3000 + short.minimumServiceCents));
  assert.equal(funded.requiredRunwayThrough, stamp(now.getTime() + 5 * day));
});

test('a private sign-off cannot replace the approved operating and service cash floor', () => {
  const plan = input();
  Object.assign(plan.snapshot, {
    commitments: 2, potentialNewCheckouts: 1, lateNativeExposure: 1, salesEnabledHouseholds: 1,
    balanceAttemptsPerUtcMonth: 4,
  });
  Object.assign(plan.evidence, { commitmentsBudgeted: 2, balanceAttemptsBudgetedPerUtcMonth: 4,
    ordinaryServiceCents: 1, cashAvailableCents: 1,
    unpaidAndRetirementCents: 0, lateNativePerCheckoutCents: 1, lateNativeReservedCents: 1 });
  const result = checkConnectRenewals(plan, now);
  assert.equal(result.reviewId, null);
  assert.ok(result.blockers.includes('underfunded_renewal_service'));
  assert.ok(result.blockers.includes('unfunded_late_native_approvals'));
  assert.ok(result.blockers.includes('unfunded_renewal_cash'));
  assert.ok(result.minimumServiceCents > 1);
  assert.ok(result.minimumLateNativePerCheckoutCents > 1);
  assert.equal(result.invoiceMonths, 3);
  assert.equal(result.requiredLateNativeCashCents, '500', 'one of two places retains half of the opening provision');
  Object.assign(plan.evidence, {
    ordinaryServiceCents: result.minimumServiceCents,
    lateNativePerCheckoutCents: result.minimumLateNativePerCheckoutCents,
    lateNativeReservedCents: Number(result.requiredLateNativeCashCents),
    cashAvailableCents: Number(result.requiredCashCents),
  });
  const funded = checkConnectRenewals(plan, now);
  assert.deepEqual(funded.blockers, []);
  assert.ok(funded.reviewId);
  const increased = structuredClone(plan);
  increased.snapshot.providerUtcBuckets = 2;
  const wider = checkConnectRenewals(increased, now);
  assert.ok(wider.blockers.includes('unreviewed_quota_periods'));
  assert.ok(wider.minimumServiceCents > result.minimumServiceCents);
  increased.evidence.billableUtcBuckets = 2;
  increased.snapshot.householdExposure = 10000;
  const growth = checkConnectRenewals(increased, now);
  assert.ok(!growth.blockers.includes('unreviewed_quota_periods'));
  assert.ok(growth.blockers.includes('underfunded_renewal_service'));
  assert.ok(growth.minimumServiceCents > wider.minimumServiceCents);
  for (const change of [
    p => { p.initialBudget = null; },
    p => { p.initialBudget.operations.workHours++; },
    p => { p.initialBudget.scenario.itemUsd = 0; },
    p => { p.snapshot.budgetModel = 'a'.repeat(64); },
    p => { p.snapshot.commitments = 3; },
  ]) {
    const changed = structuredClone(plan);
    change(changed);
    const decision = checkConnectRenewals(changed, now);
    assert.ok(decision.blockers.includes('missing_or_changed_approved_costs'));
    assert.equal(decision.requiredCashCents, null);
    assert.equal(decision.reviewId, null);
  }
});

test('the private review CLI holds on incomplete and expired inputs', () => {
  const run = (option, value) => spawnSync(process.execPath, ['scripts/pricing.mjs', option],
    { encoding: 'utf8', input: JSON.stringify(value) });
  assert.equal(run('--example-connect-renewals').status, 0);
  assert.match(run('--sql-connect-renewals').stdout, /^begin read only;/);
  assert.equal(run('--check-connect-renewals', connectRenewalExample).status, 1);
  assert.equal(run('--check-connect-renewals', input(new Date())).status, 0);
  const priorShape = input(new Date());
  priorShape.snapshot.schema = 3;
  assert.match(run('--check-connect-renewals', priorShape).stdout, /missing_or_invalid_renewal_inputs/);
  const stale = input(new Date(Date.now() - 15 * 60_000 - 1000));
  assert.match(run('--check-connect-renewals', stale).stdout, /stale_renewal_snapshot/);
});

test('the database snapshot keeps paused active terms, grace, and uncertain native checkouts in the aggregate', async () => {
  await scenario(async db => {
    const [contract, revision] = release.split('@');
    await db.query('update mintea_deploy.backend set contract = $1, revision = $2 where singleton', [contract, revision]);
    await db.exec(`update public.households set plaid_environment = 'production';
      insert into mintea_billing.policy (household_id, funded_through)
        select id, clock_timestamp() + interval '800 days' from public.households;
      insert into mintea_connect.policy (household_id) select id from public.households;
      insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
        select id, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', 0
        from public.households;
      update mintea_connect.policy set enabled = true;
    `);
    await db.query(`
      with subjects as (
        insert into mintea_billing.subjects (payer_id, household_id) values ($1,$2), ($3,$4) returning *
      ), checkouts as (
        insert into mintea_billing.checkouts (subject_id, household_id, membership_token, source, cadence,
          created_at, expires_at, resolved_at)
        select s.id, s.household_id, m.membership_token, 'stripe', 'monthly',
          clock_timestamp() - interval '24 days', clock_timestamp() - interval '23 days',
          clock_timestamp() - interval '24 days'
        from subjects s join public.household_members m on m.user_id = s.payer_id where s.payer_id = $1
        returning *
      ), native_checkout as (
        insert into mintea_billing.checkouts
          (subject_id, household_id, membership_token, source, cadence, created_at, expires_at)
        select s.id, s.household_id, m.membership_token, 'apple', 'monthly',
          clock_timestamp() - interval '2 hours', clock_timestamp() - interval '1 hour'
        from subjects s join public.household_members m on m.user_id = s.payer_id where s.payer_id = $3
      )
      insert into mintea_billing.subscriptions (source, environment, lineage_digest, subject_id, checkout_id,
        cadence, status, verified_at, paid_through, grace_through)
      select 'stripe','production',sha256(convert_to('fictional-stripe','UTF8')), c.subject_id, c.id,
        'monthly','past_due',statement_timestamp(),clock_timestamp() - interval '1 day',clock_timestamp() + interval '3 days'
      from checkouts c
    `, [owner, home, outsider, otherHome]);
    const sql = connectRenewalSnapshotSql();
    const snapshotFromDb = async () => (await db.exec(sql)).flatMap(result => result.rows)[0].connect_renewal_snapshot;
    const snapshot = await snapshotFromDb();
    assert.equal(snapshot.backendRelease, release);
    assert.equal(snapshot.householdExposure, 3);
    assert.ok(snapshot.providerUtcBuckets >= 1 && snapshot.providerUtcBuckets <= 3);
    assert.equal(snapshot.salesEnabledHouseholds, 0);
    assert.equal(snapshot.commitments, 2);
    assert.equal(snapshot.openSubscriptions, 1);
    assert.equal(snapshot.unresolvedCheckouts, 1);
    assert.equal(snapshot.lateNativeExposure, 1);
    assert.equal(snapshot.uncertainProviderCommitments, 0);
    assert.equal(snapshot.nativeAuthorizations, 1);
    assert.equal(snapshot.overdueAuthorizations, 1);
    assert.equal(snapshot.stripeAuthorizations, 0);
    assert.ok(Date.parse(snapshot.soldThrough) - Date.parse(snapshot.snapshotUtc) >= 3 * day - 1000);
    assert.equal(Date.parse(snapshot.serviceThrough) - Date.parse(snapshot.snapshotUtc), 402 * day);
    assert.equal(snapshot.missingProviderWindow, 0);

    await db.exec(`
      insert into mintea_billing.subscriptions (source, environment, lineage_digest, subject_id, checkout_id,
        cadence, status, verified_at)
      select 'apple','production',sha256(convert_to('fictional-apple','UTF8')), c.subject_id, c.id,
        'monthly','pending',statement_timestamp() from mintea_billing.checkouts c where c.source = 'apple';
    `);
    const pending = await snapshotFromDb();
    assert.equal(pending.lateNativeExposure, 1);
    assert.equal(pending.unresolvedCheckouts, 0);
    assert.equal(pending.uncertainProviderCommitments, 0);
    assert.equal(pending.nativeAuthorizations, 1);
    assert.equal(pending.overdueAuthorizations, 1);
    assert.equal(Date.parse(pending.serviceThrough) - Date.parse(pending.snapshotUtc), 402 * day);

    await db.exec(`update mintea_billing.checkouts set expires_at = statement_timestamp() + interval '1 hour'
      where source = 'apple';`);
    const pendingBeforeExpiry = await snapshotFromDb();
    assert.equal(pendingBeforeExpiry.uncertainProviderCommitments, 0);
    assert.ok(Date.parse(pendingBeforeExpiry.serviceThrough) - Date.parse(pendingBeforeExpiry.snapshotUtc)
      >= 401 * day + 3_500_000);

    await db.exec(`update mintea_billing.subscriptions set status = 'lapsed' where source = 'apple';
      update mintea_billing.checkouts set expires_at = statement_timestamp() - interval '1 hour',
        resolved_at = statement_timestamp() where source = 'apple';`);
    const lapsedBeforeApproval = await snapshotFromDb();
    assert.equal(lapsedBeforeApproval.lateNativeExposure, 1);
    assert.equal(lapsedBeforeApproval.uncertainProviderCommitments, 1);
    assert.ok(Date.parse(lapsedBeforeApproval.serviceThrough) - Date.parse(lapsedBeforeApproval.snapshotUtc) >= 401 * day);

    await db.exec(`update mintea_billing.subscriptions set status = 'active',
      paid_through = statement_timestamp() + interval '23 days',
      store_period_end = statement_timestamp() + interval '23 days' where source = 'apple';`);
    const approvedMonthly = await snapshotFromDb();
    assert.equal(approvedMonthly.lateNativeExposure, 0);
    assert.equal(approvedMonthly.uncertainProviderCommitments, 0);
    assert.ok(Date.parse(approvedMonthly.soldThrough) - Date.parse(approvedMonthly.nextCoverageEnd) >= 20 * day - 1000);
    assert.equal(Date.parse(approvedMonthly.serviceThrough) - Date.parse(approvedMonthly.soldThrough), 368 * day);

    await db.exec(`update mintea_billing.subscriptions set status = 'refunded', paid_through = null where source = 'apple';`);
    const unresolvedRefund = await snapshotFromDb();
    assert.equal(unresolvedRefund.lateNativeExposure, 0);
    assert.equal(unresolvedRefund.uncertainProviderCommitments, 1);
    assert.equal(unresolvedRefund.serviceThrough, approvedMonthly.serviceThrough);

    await db.exec(`update mintea_billing.subscriptions set provider_closed = true where source = 'apple';`);
    const settledRefund = await snapshotFromDb();
    assert.equal(settledRefund.commitments, 1);
    assert.equal(settledRefund.uncertainProviderCommitments, 0);
    assert.equal(Date.parse(settledRefund.serviceThrough) - Date.parse(settledRefund.soldThrough), 33 * day);

    // A store can close the old lineage before it reports the scheduled replacement.
    // Remove the Stripe term from this snapshot to see the exact native charge boundary.
    await db.exec(`update mintea_billing.subscriptions set status = 'lapsed', provider_closed = true,
      paid_through = null, grace_through = null where source = 'stripe';
      update mintea_billing.subscriptions set status = 'lapsed', store_next_cadence = 'annual',
        store_service_end = store_period_end + interval '2 days' where source = 'apple';`);
    const held = await snapshotFromDb();
    assert.equal(held.commitments, 1);
    assert.equal(held.openSubscriptions, 1);
    assert.equal(held.uncertainProviderCommitments, 1);
    assert.equal(held.lateNativeExposure, 0);
    assert.equal(held.soldThrough, null);
    assert.ok(Math.abs(Date.parse(held.nextPossibleCharge) - Date.parse(approvedMonthly.soldThrough)) <= 1000);
    assert.equal(Date.parse(held.serviceThrough) - Date.parse(approvedMonthly.soldThrough), 370 * day);

    await db.exec(`update mintea_billing.subscriptions set store_period_end = statement_timestamp() - interval '2 days',
      store_service_end = statement_timestamp() - interval '2 days' where source = 'apple';`);
    const expiredChange = await snapshotFromDb();
    assert.equal(expiredChange.commitments, 1);
    assert.equal(expiredChange.openSubscriptions, 1);
    assert.equal(expiredChange.nextPossibleCharge, expiredChange.snapshotUtc);
    assert.equal(expiredChange.uncertainProviderCommitments, 1);
    assert.equal(Date.parse(expiredChange.serviceThrough) - Date.parse(expiredChange.snapshotUtc), 368 * day);
    await db.exec(`select mintea_billing.resolve_reviewed_store_transition(checkout_id, 'annual',
        store_period_end, repeat('f', 64)) from mintea_billing.subscriptions where source = 'apple';`);
    assert.equal((await snapshotFromDb()).commitments, 0);
    await db.exec(`update mintea_billing.subscriptions set status = 'past_due', provider_closed = false,
      paid_through = statement_timestamp() - interval '1 day',
      grace_through = statement_timestamp() + interval '3 days' where source = 'stripe';`);

    await db.exec(`update mintea_billing.budget set checkout_limit = 3, issued = 2, reviewed_model = repeat('a', 64),
      reviewed_at = statement_timestamp(), reviewed_checkout_through = statement_timestamp() + interval '5 days',
      reviewed_opening_service_days = 4 where singleton;
      update mintea_billing.policy set checkout_enabled = true;
      insert into mintea_billing.opening_windows (household_id, reviewed_model, starts_at, ends_at)
        select household_id, repeat('a', 64), starts_at, ends_at from mintea_connect.provider_windows;`);
    const offered = await snapshotFromDb();
    assert.equal(offered.salesEnabledHouseholds, 2);
    assert.equal(offered.potentialNewCheckouts, 1);
    assert.equal(offered.commitments, 2);
    assert.equal(offered.lateNativeExposure, 1);
    assert.ok(Date.parse(offered.serviceThrough) - Date.parse(offered.snapshotUtc) >= 741 * day);

    await db.query('update mintea_connect.policy set enabled = false where household_id = $1', [home]);
    assert.equal((await snapshotFromDb()).missingProviderWindow, 2);
    await db.exec('set role authenticated');
    await assert.rejects(db.exec(sql), /permission denied/);
    await db.exec('rollback; reset role');
  });
});

test('renewal runway funds global Link holds and remaining balance attempts without excluding carried seats', async () => {
  await scenario(async db => {
    await db.exec("update public.households set plaid_environment = 'production'");
    await db.query(`
      insert into mintea_billing.policy (household_id, funded_through)
        values ($1, statement_timestamp() + interval '2 years');
    `, [home]);
    await db.exec(`insert into mintea_connect.policy (household_id) select id from public.households;
      insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
        select id, statement_timestamp() - interval '1 day', statement_timestamp() + interval '29 days', 0
        from public.households;
      update mintea_connect.policy set enabled = true;
      update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 2;`);
    await db.query(`update mintea_plaid_pilot.policy set reader_id = $1, household_id = $2, enabled = true,
      lifetime_limit = 1, household_lifetime_limit = 1, spent = 1`, [outsider, otherHome]);
    await db.query("insert into mintea_plaid_pilot.receipts (household_id, action) values ($1, 'exchange')", [home]);
    await db.query(`
      with subject as (
        insert into mintea_billing.subjects (payer_id, household_id) values ($1, $2) returning id
      ), checkout as (
        insert into mintea_billing.checkouts (subject_id, household_id, membership_token, source, cadence,
          created_at, expires_at, resolved_at)
        select subject.id, $2, m.membership_token, 'stripe', 'monthly',
          statement_timestamp() - interval '1 day', statement_timestamp() - interval '23 hours',
          statement_timestamp() - interval '1 day'
        from subject join public.household_members m on m.user_id = $1
        returning id, subject_id
      )
      insert into mintea_billing.subscriptions (source, environment, lineage_digest, subject_id, checkout_id,
        cadence, status, verified_at, paid_through)
      select 'stripe', 'production', sha256(convert_to('fixture-paid-renewal', 'UTF8')), subject_id, id,
        'monthly', 'active', statement_timestamp(), statement_timestamp() + interval '29 days' from checkout
    `, [owner, home]);

    const snapshot = async () => (await db.exec(connectRenewalSnapshotSql())).flatMap(result => result.rows)[0].connect_renewal_snapshot;
    const unfunded = await snapshot();
    assert.equal(unfunded.missingProviderWindow, 0);
    assert.equal(unfunded.providerDispatchFunded, false);
    assert.equal(unfunded.balanceFunded, true);
    await db.query("update mintea_connect.provider_windows set carried_slots = 2 where household_id = $1", [home]);
    await db.query(`insert into public.plaid_items (household_id, owner_user_id, plaid_environment, plaid_item_id)
      values ($1, $2, 'production', 'fixture-one'), ($1, $2, 'production', 'fixture-two')`, [home, owner]);
    assert.equal((await snapshot()).providerDispatchFunded, true);

    const legacySession = randomUUID();
    await db.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal1')", [legacySession, outsider]);
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 3, household_lifetime_limit = 2');
    const claim = await db.query("select admitted from public.claim_plaid_live_link_v3($1,$2,$3,'aal1',true)",
      [outsider, otherHome, legacySession]);
    assert.equal(claim.rows[0].admitted, true);
    const withHold = await snapshot();
    assert.equal(withHold.providerLinkHolds, 1);
    assert.equal(withHold.providerDispatchFunded, true);
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 2, household_lifetime_limit = 2');
    assert.equal((await snapshot()).providerDispatchFunded, false);
    await db.exec('update mintea_plaid_pilot.policy set lifetime_limit = 3, household_lifetime_limit = 1');
    assert.equal((await snapshot()).providerDispatchFunded, false);

    await db.exec(`insert into mintea_plaid_balance.service_usage values
      (mintea_connect_balance.month_start(statement_timestamp()), 1);`);
    await db.query(`insert into mintea_plaid_balance.household_usage values
      (mintea_connect_balance.month_start(statement_timestamp()), $1, 1)`, [otherHome]);
    assert.equal((await snapshot()).balanceFunded, false);
    await db.exec('update mintea_plaid_balance.policy set service_monthly_limit = 3');
    assert.equal((await snapshot()).balanceFunded, true);
    await db.query(`insert into mintea_plaid_balance.household_usage values
      (mintea_connect_balance.month_start(statement_timestamp()), $1, 1)`, [home]);
    await db.exec('update mintea_plaid_balance.service_usage set requests = 2');
    assert.equal((await snapshot()).balanceFunded, false);
    await db.query(`insert into mintea_connect_balance.attempts
      (household_id, request_id, user_id, membership_token, session_id, month_start, attempt_number, started_at, expires_at)
      select $1, gen_random_uuid(), $2, m.membership_token, gen_random_uuid(),
        mintea_connect_balance.month_start(statement_timestamp()), 1, statement_timestamp(),
        statement_timestamp() + interval '60 seconds' from public.household_members m where m.user_id = $2
    `, [home, owner]);
    const used = await snapshot();
    assert.equal(used.balanceFunded, true);
    assert.equal(used.balanceAttemptsPerUtcMonth, 3);
    await db.exec('update mintea_plaid_balance.service_usage set requests = 3');
    assert.equal((await snapshot()).balanceFunded, false);
  });
});

test('only a fresh review with enabled capacity can be prepared for the exact release', () => {
  const paused = input();
  assert.equal(checkConnectRenewals(paused, now).reviewId, null);
  assert.equal(connectRenewalReviewSql(paused, null, now).pass, false);
  const opening = input();
  Object.assign(opening.snapshot, {
    openSubscriptions: 0, stripeOpenSubscriptions: 0, salesEnabledHouseholds: 1, potentialNewCheckouts: 1,
    lateNativeExposure: 1, soldThrough: null, nextCoverageEnd: null,
  });
  opening.evidence.lateNativeReservedCents = 10000;
  opening.evidence.cashAvailableCents += 10000;
  const pass = checkConnectRenewals(opening, now);
  assert.match(pass.reviewId, /^[a-f0-9]{64}$/);
  assert.equal(pass.salesReviewValidUntil, '2026-12-28T18:00:00Z');
  const changed = structuredClone(opening);
  changed.evidence.cashAvailableCents++;
  assert.deepEqual(connectRenewalReviewSql(changed, pass.reviewId, now).blockers, ['missing_or_changed_sales_review']);
  changed.evidence.reviewedAt = '2026-12-26T18:01:00Z';
  assert.equal(checkConnectRenewals(changed, now).salesReviewValidUntil, '2026-12-27T18:01:00Z');
  const sql = connectRenewalReviewSql(opening, pass.reviewId, now).sql;
  assert.match(sql, /update mintea_billing.monitor set/);
  assert.match(sql, /rollback;\n$/);
  assert.doesNotMatch(sql, /fictional-approved-review|cashAvailableCents|lateNativeReservedCents|\bcommit\b|update mintea_billing.policy/i);
  const nearMonth = new Date('2026-12-31T23:59:00Z');
  const next = input(nearMonth);
  Object.assign(next.snapshot, { openSubscriptions: 0, stripeOpenSubscriptions: 0,
    salesEnabledHouseholds: 1, unresolvedCheckouts: 1, stripeAuthorizations: 1 });
  next.evidence.reviewedStripeAuthorizations = 1;
  assert.equal(checkConnectRenewals(next, nearMonth).salesReviewValidUntil, '2027-01-01T00:00:00Z');
  assert.ok(checkConnectRenewals(next, new Date('2027-01-01T00:00:01Z')).blockers.includes('stale_renewal_snapshot'));
});

test('the owner can confirm a reviewed sales cohort without disclosing funding or changing customer access', async () => {
  await scenario(async db => {
    const [contract, revision] = release.split('@');
    await db.query('update mintea_deploy.backend set contract = $1, revision = $2 where singleton', [contract, revision]);
    await db.query("update public.households set plaid_environment = 'production' where id in ($1, $2)", [home, otherHome]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 4, household_lifetime_limit = 4 where singleton`, [owner, home]);
    await db.query(`insert into mintea_billing.policy (household_id, funded_through)
      values ($1, clock_timestamp() + interval '810 days')`, [home]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    await db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values ($1, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', 0)`, [home]);
    await db.exec(`update mintea_connect.policy set enabled = true;
      update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 2;
      update mintea_billing.budget set reviewed_model = repeat('a',64), reviewed_at = statement_timestamp(),
        checkout_limit = 1, reviewed_checkout_through = statement_timestamp() + interval '5 days',
        reviewed_opening_service_days = 4;
      insert into mintea_billing.opening_windows (household_id, reviewed_model, starts_at, ends_at)
        select household_id, repeat('a',64), starts_at, ends_at from mintea_connect.provider_windows;
      update mintea_billing.policy set checkout_enabled = true;`);
    const approved = initialApproval();
    await db.query('update mintea_billing.budget set reviewed_model = $1', [approved.model]);
    await db.query('update mintea_billing.opening_windows set reviewed_model = $1', [approved.model]);
    const [snapshot] = (await db.exec(connectRenewalSnapshotSql())).flatMap(result => result.rows);
    const instant = new Date();
    const plan = input(instant);
    plan.initialBudget = approved.initialBudget;
    plan.snapshot = snapshot.connect_renewal_snapshot;
    plan.evidence.billableUtcBuckets = plan.snapshot.providerUtcBuckets;
    Object.assign(plan.evidence, {
      commitmentsBudgeted: 1, lateNativeReservedCents: 10000, cashAvailableCents: 25000,
      providerCommittedThrough: stamp(instant.getTime() + 800 * day),
      cashBudgetThrough: stamp(instant.getTime() + 800 * day),
    });
    const ready = async () => (await db.query('select mintea_billing.renewal_sales_ready() as ready')).rows[0].ready;
    const session = randomUUID();
    await db.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal1')", [session, owner]);
    await db.exec(`select public.confirm_connect_plaid_retirement_monitor(public.sweep_connect_plaid_retirement());
      select public.connect_closure_work('acknowledge', null)`);
    const checkout = async (model = approved.model) => (await db.query(
      "select * from public.begin_connect_checkout($1, $2, $3, 'aal1', 'apple', 'annual', $4)",
      [owner, home, session, model],
    )).rows;
    assert.equal(await ready(), false);
    assert.deepEqual(await checkout(), []);
    const check = checkConnectRenewals(plan, instant);
    assert.deepEqual(check.blockers, []);
    assert.ok(check.reviewId);
    const output = spawnSync(process.execPath, ['scripts/pricing.mjs', '--sql-review-connect-renewals', check.reviewId],
      { input: JSON.stringify(plan), encoding: 'utf8' });
    assert.equal(output.status, 0, output.stderr);
    const sql = output.stdout;
    assert.ok(!sql.includes(home) && !sql.includes(owner) && !sql.includes(plan.evidence.reference));
    await db.exec(sql);
    assert.equal(await ready(), false);
    await db.exec('set role service_role');
    await assert.rejects(db.exec(sql), /permission denied/);
    await db.exec('rollback; reset role');
    await db.exec('update mintea_plaid_balance.policy set service_monthly_limit = 3');
    await assert.rejects(db.exec(sql), /changed after review/);
    await db.exec('rollback; update mintea_plaid_balance.policy set service_monthly_limit = 2');
    await db.exec(sql.replace(/rollback;\n$/, 'commit;\n'));
    assert.equal(await ready(), true);
    await db.exec('set role authenticated');
    await assert.rejects(checkout(), /permission denied/);
    await db.exec('reset role');
    await db.exec('set role service_role');
    assert.deepEqual(await checkout('b'.repeat(64)), []);
    await db.exec('reset role');
    const originalScope = (await db.query('select mintea_billing.renewal_review_scope() as scope')).rows[0].scope;
    await db.query(`
      with subject as (
        insert into mintea_billing.subjects (payer_id, household_id) values ($1,$2) returning id
      )
      insert into mintea_billing.checkouts (subject_id, household_id, membership_token, source, cadence, created_at, expires_at)
      select subject.id, $2, m.membership_token, 'apple', 'annual',
        statement_timestamp() - interval '2 hours', statement_timestamp() - interval '1 hour'
      from subject join public.household_members m on m.user_id = $1
    `, [outsider, otherHome]);
    assert.equal((await db.query('select mintea_billing.renewal_review_scope() as scope')).rows[0].scope, originalScope);
    assert.equal(await ready(), false);
    assert.equal((await db.query('select mintea_billing.closure_sales_ready() as ready')).rows[0].ready, true);
    assert.deepEqual(await checkout(), []);
    await db.query("update mintea_billing.checkouts set released_at = statement_timestamp() where household_id = $1", [otherHome]);
    assert.equal(await ready(), true);
    await assert.rejects(db.exec(sql), /newer or already recorded/);
    await db.exec('rollback');
    await db.exec('update mintea_plaid_balance.policy set service_monthly_limit = 3');
    assert.equal(await ready(), false);
    assert.deepEqual(await checkout(), []);
    await db.exec('update mintea_plaid_balance.policy set service_monthly_limit = 2');
    assert.equal(await ready(), true);
    await db.exec('update mintea_billing.policy set checkout_enabled = false');
    assert.equal(await ready(), false);
    assert.deepEqual(await checkout(), []);
    await db.exec('update mintea_billing.policy set checkout_enabled = true');
    assert.equal(await ready(), true);
    await db.exec(`update mintea_billing.monitor set renewal_as_of = statement_timestamp() - interval '2 hours',
      renewal_expires_at = statement_timestamp() - interval '1 hour'`);
    assert.equal(await ready(), false);
    assert.deepEqual(await checkout(), []);
    assert.equal((await db.query('select issued from mintea_billing.budget')).rows[0].issued, 0);
    assert.equal((await db.query('select count(*)::integer as holds from mintea_billing.checkouts where released_at is null')).rows[0].holds, 0);
    await db.exec(`update mintea_billing.monitor set renewal_as_of = statement_timestamp(),
      renewal_expires_at = statement_timestamp() + interval '1 hour'`);
    await db.exec('set role service_role');
    const [grant] = await checkout();
    assert.ok(grant.checkout_id);
    await db.exec('reset role');
    assert.equal((await db.query('select issued from mintea_billing.budget')).rows[0].issued, 1);
  });
});

for (const source of ['apple', 'google', 'stripe']) {
  test(source + ' checkout stays reserved across a review without suspending unrelated households', async () => {
    await scenario(async db => {
      const [contract, revision] = release.split('@');
      await db.query('update mintea_deploy.backend set contract = $1, revision = $2 where singleton', [contract, revision]);
      await db.exec("update public.households set plaid_environment = 'production'");
      await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
        lifetime_limit = 8, household_lifetime_limit = 8 where singleton`, [owner, home]);
      await db.query(`update mintea_billing.budget set checkout_limit = 2, reviewed_model = $1,
        reviewed_at = statement_timestamp(), reviewed_checkout_through = statement_timestamp() + interval '5 days',
        reviewed_opening_service_days = 4 where singleton`, [model]);
      await db.exec(`insert into mintea_billing.policy (household_id, funded_through)
          select id, clock_timestamp() + interval '810 days' from public.households;
        insert into mintea_connect.policy (household_id) select id from public.households;
        insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
          select id, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', 0 from public.households;
        update mintea_connect.policy set enabled = true;
        update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 4;
        insert into mintea_billing.opening_windows (household_id, reviewed_model, starts_at, ends_at)
          select household_id, reviewed_model, starts_at, ends_at from mintea_connect.provider_windows
          cross join mintea_billing.budget where singleton;
        update mintea_billing.policy set checkout_enabled = true;
        select public.confirm_connect_plaid_retirement_monitor(public.sweep_connect_plaid_retirement());
        select public.connect_closure_work('acknowledge', null);
        update mintea_billing.monitor set renewal_review = repeat('a',64),
          renewal_scope = mintea_billing.renewal_review_scope(), renewal_as_of = statement_timestamp() - interval '1 hour',
          renewal_expires_at = statement_timestamp() + interval '1 hour';`);
      const first = [owner, home, randomUUID()];
      const second = [outsider, otherHome, randomUUID()];
      for (const [buyer, , session] of [first, second]) {
        await db.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal1')", [session, buyer]);
      }
      const buy = async (who, channel = source) => (await db.query(
        "select * from public.begin_connect_checkout($1, $2, $3, 'aal1', $4, 'monthly', $5)",
        [...who, channel, model],
      )).rows;
      const held = async () => (await db.query(`select count(*)::integer as n from mintea_billing.checkouts
        where released_at is null and resolved_at is null`)).rows[0].n;
      const outstanding = async () => (await db.query(
        "select public.connect_closure_work('check', null)->>'unsettled' as n")).rows[0].n;
      const ready = async () => (await db.query(`select mintea_billing.renewal_sales_ready() and
        mintea_billing.closure_sales_ready() as ready`)).rows[0].ready;
      const [grant] = await buy(first);
      assert.ok(grant.checkout_id);
      // No session after a Stripe timeout, no transaction after dismissing
      // Apple's sheet, or an explicit Google payment-pending notification.
      await db.exec(`update mintea_billing.checkouts set created_at = created_at - interval '27 hours',
        expires_at = expires_at - interval '27 hours'`);
      if (source === 'google') {
        await db.exec(`insert into mintea_billing.subscriptions (source, environment, lineage_digest, subject_id,
            checkout_id, cadence, status, verified_at)
          select source, 'production', sha256(convert_to('fictional-pending','UTF8')), subject_id, id, cadence,
            'pending', statement_timestamp() - interval '1 hour' from mintea_billing.checkouts`);
      }
      assert.equal(await ready(), true);
      assert.equal(await outstanding(), '0');
      assert.deepEqual(await buy(first, source === 'stripe' ? 'apple' : 'stripe'), []);
      assert.equal(await held(), 1);

      await db.exec(`update mintea_billing.monitor set renewal_as_of = statement_timestamp() - interval '25 hours',
        renewal_expires_at = statement_timestamp() - interval '1 hour'`);
      assert.equal(await ready(), false);
      assert.equal(await outstanding(), '1');
      assert.deepEqual(await buy(second), []);
      const plan = input(new Date());
      plan.snapshot = (await db.exec(connectRenewalSnapshotSql())).flatMap(r => r.rows)[0].connect_renewal_snapshot;
      const instant = new Date();
      plan.evidence.billableUtcBuckets = plan.snapshot.providerUtcBuckets;
      const isWeb = source === 'stripe';
      assert.equal(plan.snapshot.commitments, 2);
      assert.equal(plan.snapshot.unresolvedCheckouts, source === 'google' ? 0 : 1);
      assert.equal(plan.snapshot.overdueAuthorizations, 1);
      assert.equal(plan.snapshot.lateNativeExposure, isWeb ? 1 : 2);
      assert.equal(plan.snapshot.nativeAuthorizations, isWeb ? 0 : 1);
      assert.equal(plan.snapshot.stripeAuthorizations, isWeb ? 1 : 0);
      Object.assign(plan.evidence, {
        commitmentsBudgeted: 2, lateNativeReservedCents: 20000, cashAvailableCents: 35000,
        balanceAttemptsBudgetedPerUtcMonth: 4,
        providerCommittedThrough: stamp(instant.getTime() + 800 * day),
        cashBudgetThrough: stamp(instant.getTime() + 800 * day),
      });
      assert.deepEqual(checkConnectRenewals(plan, instant).blockers, ['unreviewed_checkout_authorizations']);
      plan.evidence[isWeb ? 'reviewedStripeAuthorizations' : 'reviewedNativeAuthorizations'] = 1;
      const decision = checkConnectRenewals(plan, instant);
      assert.deepEqual(decision.blockers, []);
      const result = connectRenewalReviewSql(plan, decision.reviewId, instant);
      assert.equal(result.pass, true);
      assert.ok(!result.sql.includes(grant.checkout_id) && !result.sql.includes(home) &&
        !result.sql.includes('itemUsd') && !result.sql.includes('fixture-approval'));
      const commit = result.sql.replace(/rollback;\n$/, 'commit;\n');
      // A different authorization at the same counts needs a fresh approval.
      await db.exec("update mintea_billing.checkouts set created_at = created_at + interval '1 second'");
      await assert.rejects(db.exec(commit), /changed after review/);
      await db.exec("rollback; update mintea_billing.checkouts set created_at = created_at - interval '1 second'");
      await db.exec(result.sql);
      assert.equal(await ready(), false);
      await db.exec(commit);
      assert.equal(await ready(), true);
      assert.equal(await outstanding(), '0');
      assert.deepEqual(await buy(first), []);
      assert.ok((await buy(second, isWeb ? 'apple' : 'stripe'))[0].checkout_id);
      assert.equal(await held(), 2);
      assert.equal((await db.query('select issued from mintea_billing.budget')).rows[0].issued, 2);
      if (source === 'google') {
        await db.exec("update mintea_billing.subscriptions set status = 'revoked'");
        assert.equal(await ready(), false);
        assert.equal(await outstanding(), '1');
      }
    });
  });
}
