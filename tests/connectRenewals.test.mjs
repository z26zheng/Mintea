import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkConnectRenewals, connectRenewalExample, connectRenewalSnapshotSql } from '../scripts/pricing/connect-renewals.mjs';
import { home, otherHome, owner, outsider, scenario } from './support/household.mjs';

const now = new Date('2026-12-27T18:00:00Z');
const release = '20261228060000@' + 'b'.repeat(40);
const stamp = time => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');
const day = 86_400_000;

function input(at = now) {
  const when = offset => stamp(at.getTime() + offset * day);
  return {
    expectedRelease: release,
    snapshot: {
      schema: 1, backendRelease: release, snapshotUtc: when(0),
      commitments: 1, openSubscriptions: 1, stripeOpenSubscriptions: 1, unresolvedCheckouts: 0,
      potentialNewCheckouts: 0, lateNativeExposure: 0, uncertainProviderCommitments: 0, unreviewedDepartures: 0,
      salesEnabledHouseholds: 0, providerItemExposure: 1, unreviewedRetirements: 0,
      missingFunding: 0, missingProviderWindow: 0, fundingSlackSeconds: 10 * day / 1000,
      soldThrough: when(7), nextPossibleCharge: when(7), nextProviderWindowClose: when(25), serviceThrough: when(40),
    },
    evidence: {
      reviewedAt: when(0), reference: 'fictional-approved-review', operatorLeadDays: 5, providerCommittedThrough: when(45),
      providerItemsBudgeted: 1, commitmentsBudgeted: 1, cashBudgetThrough: when(45), cashAvailableCents: 15000,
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

test('unresolved native approvals have their own allocation and an unverified expiry still holds review', () => {
  const review = input();
  Object.assign(review.snapshot, { commitments: 2, unresolvedCheckouts: 1, lateNativeExposure: 1 });
  review.evidence.commitmentsBudgeted = 2;
  assert.ok(checkConnectRenewals(review, now).blockers.includes('unfunded_late_native_approvals'));
  review.evidence.lateNativeReservedCents = 10000;
  assert.ok(checkConnectRenewals(review, now).blockers.includes('unfunded_renewal_cash'));
  review.evidence.cashAvailableCents += 10000;
  const funded = checkConnectRenewals(review, now);
  assert.equal(funded.pass, true);
  assert.equal(funded.requiredLateNativeCashCents, '10000');
  assert.equal(funded.requiredCashCents, '25000');
  review.snapshot.uncertainProviderCommitments = 1;
  assert.ok(checkConnectRenewals(review, now).blockers.includes('unreconciled_provider_billing'));
});

test('the private review CLI holds on incomplete and expired inputs', () => {
  const run = (option, value) => spawnSync(process.execPath, ['scripts/pricing.mjs', option],
    { encoding: 'utf8', input: JSON.stringify(value) });
  assert.equal(run('--example-connect-renewals').status, 0);
  assert.match(run('--sql-connect-renewals').stdout, /^begin read only;/);
  assert.equal(run('--check-connect-renewals', connectRenewalExample).status, 1);
  assert.equal(run('--check-connect-renewals', input(new Date())).status, 0);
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
        select s.id, s.household_id, m.membership_token, 'apple', 'annual',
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
    assert.equal(snapshot.salesEnabledHouseholds, 0);
    assert.equal(snapshot.commitments, 2);
    assert.equal(snapshot.openSubscriptions, 1);
    assert.equal(snapshot.unresolvedCheckouts, 1);
    assert.equal(snapshot.lateNativeExposure, 1);
    assert.equal(snapshot.uncertainProviderCommitments, 1);
    assert.ok(Date.parse(snapshot.soldThrough) - Date.parse(snapshot.snapshotUtc) >= 3 * day - 1000);
    assert.ok(Date.parse(snapshot.serviceThrough) - Date.parse(snapshot.snapshotUtc) >= 736 * day - 1000);
    assert.equal(snapshot.missingProviderWindow, 0);

    await db.exec(`update mintea_billing.budget set checkout_limit = 3, issued = 2, reviewed_model = repeat('a', 64),
      reviewed_at = statement_timestamp(), reviewed_checkout_through = statement_timestamp() + interval '5 days',
      reviewed_opening_service_days = 4 where singleton;
      update mintea_billing.policy set checkout_enabled = true;
      insert into mintea_billing.opening_windows (household_id, reviewed_model, starts_at, ends_at)
        select household_id, repeat('a', 64), starts_at, ends_at from mintea_connect.provider_windows;`);
    const offered = await snapshotFromDb();
    assert.equal(offered.salesEnabledHouseholds, 2);
    assert.equal(offered.potentialNewCheckouts, 1);
    assert.equal(offered.commitments, 3);
    assert.equal(offered.lateNativeExposure, 2);
    assert.ok(Date.parse(offered.serviceThrough) - Date.parse(offered.snapshotUtc) >= 741 * day);

    await db.query('update mintea_connect.policy set enabled = false where household_id = $1', [home]);
    assert.equal((await snapshotFromDb()).missingProviderWindow, 2);
    await db.exec('set role authenticated');
    await assert.rejects(db.exec(sql), /permission denied/);
    await db.exec('rollback; reset role');
  });
});
