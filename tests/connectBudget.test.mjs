import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkConnectBudget, connectBudgetExample, connectBudgetSnapshotSql, connectBudgetSql } from '../scripts/pricing/connect-budget.mjs';
import { reviewExample, scenarioId } from '../scripts/pricing/decision.mjs';
import { operatingExample, projectOperations } from '../scripts/pricing/operations.mjs';
import { fixtureOperations } from './support/pricingOperations.mjs';
import { connectPilot, connectionCapacity, example } from '../scripts/pricing/households.mjs';
import { randomUUID } from 'node:crypto';
import { reviewFixtureConnectRenewal } from '../scripts/local-ledger-connect-opening.mjs';
import { home, otherHome, outsider, owner, rows, scenario as withDatabase } from './support/household.mjs';

const now = new Date('2027-01-02T18:00:00Z');
const backendRelease = '20261228060000@' + 'b'.repeat(40);
const iso = date => date.toISOString().split('.')[0] + 'Z';
const asDay = date => date.toISOString().slice(0, 10);
const asOf = 60000;
const dayMs = 86400000;
const monthNumber = stamp => 12 * stamp.getUTCFullYear() + stamp.getUTCMonth();

function launch(at = now) {
  const windowStart = new Date(at.getTime() - dayMs);
  const windowEnd = new Date(at.getTime() + 29 * dayMs);
  const openingUtcBuckets = monthNumber(new Date(windowEnd.getTime() - 1)) - monthNumber(windowStart) + 1;
  const scenario = { ...example, ...connectPilot, households: 3, paying: 1, unsettledItemCap: 2,
    iosFeePct: 15, itemUsd: 0.05, callUsd: 0.01, fixedUsd: 0.10, paidServiceUsd: 0.10, extraSupportUsd: 0.02,
    acquisitionUsd: 0.05, reserveBudgetUsd: 100, extraCalls: 2 * (openingUtcBuckets - 1) };
  const opening = { minimumPaidServiceDays: 28, otherUnsettledItems: 0 };
  const day = asDay(at);
  const evidence = Object.fromEntries(Object.keys(reviewExample).map(key => [key, day]));
  evidence.reviewedScenario = scenarioId(scenario, opening);
  return {
    scenario, opening, evidence, operations: fixtureOperations(), expectedRelease: backendRelease,
    plan: {
      checkoutLimit: 1, otherMonthlyUsd: 0, otherUnpaidUsd: 0, additionalHouseholds: 0, providerExistingItems: 0, providerUnresolvedItems: 0,
      providerNewItemCapacity: 4, otherProjectBalanceCalls: 0, otherServiceBalanceCalls: 0,
      salesThrough: iso(new Date(at.getTime() + dayMs / 2)), lateApprovalReserveUsd: 1, billableUtcBuckets: openingUtcBuckets,
      feesPct: { appleMonthly: 15, appleAnnual: 15, googleMonthly: 15, googleAnnual: 15, stripeMonthly: 11, stripeAnnual: 6 },
    },
    approval: { kind: 'approved-private-evidence', approvedOn: day,
      sources: Object.fromEntries(Object.keys(connectBudgetExample.approval.sources).map(key => [key, 'fixture-' + key])) },
    snapshot: {
      schema: 3, snapshotUtc: iso(new Date(at.getTime() - asOf)),
      state: {
        backendRelease, checkoutLimit: null, hasBudgetReview: false, issued: 0, checkouts: 0, subscriptions: 0,
        balanceAttempts: 0, enabledSalesPolicies: 0, readyHouseholds: 1,
        coverageThrough: iso(new Date(at.getTime() + 730 * dayMs)), coverageFingerprint: 'f'.repeat(64),
        openingProviderThrough: iso(windowEnd), openingUtcBuckets,
        households: 2, familySeparationSlots: 1, legacyItems: 0, unresolvedItems: 0,
        pilotEnabled: true, pilotSpent: 0, pilotReceipts: 0, pilotLimit: 4, legacyDispatchHeadroom: 0,
        paidReservedDispatches: 4, balanceEnabled: false, balanceHouseholdLimit: 2, balanceServiceLimit: 2,
        balanceUsage: [[0, 0], [0, 0], [0, 0]],
      },
    },
  };
}

function marketLaunch({ checkoutLimit = 1500, monthlyReplacementPct = 10, payoutLagMonths = 2 } = {}) {
  const input = launch();
  Object.assign(input.scenario, {
    households: 10000, paying: 1500, monthlyReplacementPct, payoutLagMonths, unsettledItemCap: 2 * checkoutLimit,
    itemUsd: 0.25, callUsd: 0.08, fixedUsd: 600, extraSupportUsd: 0.25, acquisitionUsd: 4,
    reserveBudgetUsd: 100000, lossesPct: 4, worstLossesPct: 4,
  });
  Object.assign(input.plan, { checkoutLimit, providerNewItemCapacity: 4 * checkoutLimit, lateApprovalReserveUsd: 5500 });
  Object.assign(input.snapshot.state, {
    households: 10000, familySeparationSlots: 0, readyHouseholds: checkoutLimit,
    pilotLimit: 4 * checkoutLimit, paidReservedDispatches: 4 * checkoutLimit,
    balanceServiceLimit: 2 * checkoutLimit,
  });
  input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
  return input;
}

const run = (mode, input, id) => spawnSync(process.execPath, ['scripts/pricing.mjs', mode, ...(id ? [id] : [])],
  { encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input) });

test('the initial checkout budget requires a separate approved fingerprint for the entire plan', () => {
  const input = launch();
  const result = checkConnectBudget(input, now);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.pass, true);
  assert.match(result.id, /^[a-f0-9]{64}$/);
  assert.equal(checkConnectBudget(Object.fromEntries(Object.entries(input).reverse()), now).id, result.id);
  assert.deepEqual(connectBudgetSql(input, undefined, now).blockers, ['approval_fingerprint_mismatch']);
  assert.deepEqual(connectBudgetSql({ ...input, plan: { ...input.plan, providerNewItemCapacity: 5 } }, result.id, now).blockers,
    ['approval_fingerprint_mismatch']);
  const { sql } = connectBudgetSql(input, result.id, now);
  assert.match(sql, new RegExp("reviewed_model = '" + result.id + "'"));
  assert.doesNotMatch(sql, /fixture-approval|update mintea_billing\.policy|update mintea_plaid|\bcommit\b/i);
  assert.match(sql, /rollback;\n$/);
  assert.deepEqual(checkConnectBudget({ ...input, snapshot: { ...input.snapshot, schema: 2 } }, now).blockers,
    ['missing_or_invalid_launch_inputs']);
});

test('a healthy opening does not cover a losing run-off after the initial sales window', () => {
  const initial = marketLaunch();
  assert.equal(connectionCapacity(initial.scenario, initial.opening).allNewMeetsMargins, true);
  const review = checkConnectBudget(initial, now);
  assert.deepEqual(review.runoff, { months: 12, monthlyAttritionPct: 10, paying: 423 });
  assert.deepEqual(review.blockers, ['unfunded_monthly_runoff', 'unfunded_annual_runoff']);

  const unusedAuthorizations = checkConnectBudget(marketLaunch({ checkoutLimit: 1700 }), now);
  assert.deepEqual(unusedAuthorizations.runoff, review.runoff);
  assert.ok(unusedAuthorizations.blockers.includes('unfunded_annual_runoff'));
});

test('run-off can pass and follows a payout lag longer than the sold annual horizon', () => {
  const viable = checkConnectBudget(marketLaunch({ monthlyReplacementPct: 2 }), now);
  assert.deepEqual(viable.runoff, { months: 12, monthlyAttritionPct: 2, paying: 1177 });
  assert.deepEqual(viable.blockers, []);
  assert.equal(viable.pass, true);

  const longer = checkConnectBudget(marketLaunch({ monthlyReplacementPct: 2, payoutLagMonths: 18 }), now);
  assert.deepEqual(longer.runoff, { months: 18, monthlyAttritionPct: 2, paying: 1042 });
});

test('fresh private inputs cannot bypass approved contract, usage and funding evidence', () => {
  assert.equal(checkConnectBudget(connectBudgetExample, now).pass, false);
  for (const [change, blocker] of [
    [input => { input.operations = null; }, 'invalid_operating_budget'],
    [input => { input.operations.seats = 2; }, 'underfunded_operations'],
    [input => { input.operations.setupDueUsd = 1; }, 'underfunded_operations'],
    [input => { input.plan.otherUnpaidUsd = 0.01; }, 'underfunded_operations'],
    [input => { input.plan.otherMonthlyUsd = 0.01; }, 'underfunded_operations'],
    [input => { input.operations.invocations = 0; }, 'unverified_operating_costs'],
    [input => { input.approval.sources.loadTest = null; }, 'unapproved_launch_evidence'],
    [input => { input.approval.kind = 'hypothetical'; }, 'unapproved_launch_evidence'],
    [input => { input.approval.sources.rates = null; }, 'unapproved_launch_evidence'],
    [input => { input.approval.approvedOn = '2027-01-03'; }, 'unapproved_launch_evidence'],
    [input => { input.evidence.fundingReviewedOn = '2026-10-25'; }, 'fundingReviewedOn'],
    [input => { input.evidence.inventoryReconciledOn = '2027-01-03'; }, 'unapproved_launch_evidence'],
    [input => { input.snapshot.snapshotUtc = '2027-01-02T17:45:00Z'; }, 'stale_launch_snapshot'],
    [input => { input.snapshot.snapshotUtc = '2027-01-02T18:01:00Z'; }, 'stale_launch_snapshot'],
    [input => { input.expectedRelease = input.snapshot.state.backendRelease = '20261228050000@' + 'b'.repeat(40); }, 'unverified_backend_release'],
    [input => { input.snapshot.state.backendRelease = '20261228033000@' + 'b'.repeat(40); }, 'unverified_backend_release'],
    [input => { input.plan.feesPct.stripeMonthly = 80; }, 'unfunded_monthly_cohort'],
    [input => { input.plan.feesPct.googleAnnual = 80; }, 'unfunded_annual_cohort'],
  ]) {
    const input = launch();
    change(input);
    const result = checkConnectBudget(input, now);
    assert.ok(result.blockers.includes(blocker), JSON.stringify(result));
  }
});

test('paused work, paid commitments, and outstanding service capacity are counted separately', () => {
  for (const [change, blocker] of [
    [input => { input.snapshot.state.issued = 1; }, 'existing_checkout_budget_or_commitments'],
    [input => { input.snapshot.state.hasBudgetReview = true; }, 'existing_checkout_budget_or_commitments'],
    [input => { input.snapshot.state.checkoutLimit = 1; }, 'existing_checkout_budget_or_commitments'],
    [input => { input.snapshot.state.checkouts = 1; }, 'existing_checkout_budget_or_commitments'],
    [input => { input.snapshot.state.enabledSalesPolicies = 1; }, 'existing_checkout_budget_or_commitments'],
    [input => { input.snapshot.state.subscriptions = 1; }, 'existing_checkout_budget_or_commitments'],
    [input => { input.snapshot.state.coverageThrough = '2027-12-28T06:00:00Z'; }, 'unfunded_paid_coverage'],
    [input => { input.plan.salesThrough = '2027-01-02T19:00:00Z'; }, 'unfunded_paid_coverage'],
    [input => { input.plan.salesThrough = '2027-02-03T00:00:00Z'; }, 'unfunded_paid_coverage'],
    [input => { input.snapshot.state.openingProviderThrough = null; }, 'unfunded_provider_opening_window'],
    [input => { input.plan.additionalHouseholds = 1; }, 'uncovered_household_cohort'],
    [input => { Object.assign(input.snapshot.state, { readyHouseholds: 0, openingUtcBuckets: 0 }); }, 'unfunded_paid_coverage'],
    [input => { input.snapshot.state.paidReservedDispatches = 5; }, 'unfunded_provider_dispatches'],
    [input => { input.snapshot.state.legacyDispatchHeadroom = 1; }, 'unfunded_provider_dispatches'],
    [input => { input.snapshot.state.pilotSpent = 1; }, 'unfunded_provider_dispatches'],
    [input => { input.plan.providerExistingItems = 1; }, 'uncovered_item_exposure'],
    [input => { input.snapshot.state.unresolvedItems = 1; }, 'uncovered_item_exposure'],
    [input => { input.snapshot.state.balanceUsage[0] = [1, 0]; }, 'unfunded_balance_attempts'],
    [input => { input.snapshot.state.balanceUsage[0] = [1, 1]; }, 'unfunded_balance_attempts'],
    [input => { input.plan.billableUtcBuckets = 2; }, 'unfunded_balance_attempts'],
    [input => { input.plan.otherProjectBalanceCalls = 1; }, 'unfunded_balance_attempts'],
    [input => { input.snapshot.state.balanceServiceLimit = 3; }, 'unfunded_balance_attempts'],
  ]) {
    const input = launch();
    change(input);
    const result = checkConnectBudget(input, now);
    assert.ok(result.blockers.includes(blocker), JSON.stringify(result));
  }
});

test('a short provider period must clear the opening test at the earned days that can actually be sold', () => {
  const input = launch();
  input.plan.salesThrough = '2027-01-02T23:00:00Z';
  Object.assign(input.snapshot.state, { openingProviderThrough: '2027-01-07T00:00:00Z', openingUtcBuckets: 2 });
  input.plan.billableUtcBuckets = 2;
  input.scenario.extraCalls = 2;
  input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
  assert.ok(checkConnectBudget(input, now).blockers.includes('unfunded_provider_opening_window'));

  input.opening.minimumPaidServiceDays = 4;
  input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
  assert.ok(checkConnectBudget(input, now).blockers.includes('opening_margin'));

  input.scenario.itemUsd = 0.01;
  input.scenario.callUsd = 0.005;
  input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
  assert.equal(checkConnectBudget(input, now).pass, true);
  input.snapshot.state.openingProviderThrough = '2027-01-06T22:59:59Z';
  assert.ok(checkConnectBudget(input, now).blockers.includes('unfunded_provider_opening_window'));
});

test('the operating budget includes potentially syncing legacy logins at the paid cap', () => {
  const input = marketLaunch({ checkoutLimit: 1000, monthlyReplacementPct: 0 });
  Object.assign(input.scenario, { paying: 1000, itemUsd: 0.05, legacyItems: 5000 });
  input.snapshot.state.legacyItems = 5000;
  input.operations = operatingExample;
  const includeOperationsAt = checkoutLimit => {
    const { busy } = projectOperations(input.operations, { ...input.scenario, checkoutLimit });
    Object.assign(input.scenario, { fixedUsd: busy.fixedUsd, otherProviderUsd: busy.receiptUsd, pendingCostsUsd: busy.pendingCostsUsd });
    input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
  };
  includeOperationsAt(1000);
  assert.deepEqual(checkConnectBudget(input, now).blockers, ['underfunded_operations']);
  includeOperationsAt(6000);
  assert.equal(checkConnectBudget(input, now).pass, true);
  input.snapshot.state.legacyItems++;
  assert.deepEqual(checkConnectBudget(input, now).blockers, ['uncovered_item_exposure']);
});

test('late native approvals need a distinct provision from the same verified cash total', () => {
  const input = launch();
  const { lateApprovalReserveRequiredUsd } = checkConnectBudget(input, now);
  assert.ok(lateApprovalReserveRequiredUsd > 0);
  input.plan.lateApprovalReserveUsd = lateApprovalReserveRequiredUsd - 0.01;
  assert.ok(checkConnectBudget(input, now).blockers.includes('unfunded_late_approval_reserve'));
  input.plan.lateApprovalReserveUsd = lateApprovalReserveRequiredUsd;
  assert.equal(checkConnectBudget(input, now).pass, true);

  const openingCost = connectionCapacity(input.scenario, input.opening).allNewReserveUsd;
  input.scenario.reserveBudgetUsd = Math.ceil(openingCost * 100) / 100;
  input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
  assert.ok(connectionCapacity(input.scenario, input.opening).allNewReserveCovered);
  assert.ok(checkConnectBudget(input, now).blockers.includes('unfunded_launch_after_late_reserve'));
});

test('the latest permitted purchase is funded through the longest annual billing period', () => {
  for (const when of [now, new Date('2028-02-29T09:00:00Z')]) {
    const review = launch(when);
    const required = Date.parse(review.plan.salesThrough) + 368 * dayMs;
    review.snapshot.state.coverageThrough = iso(new Date(required - 1000));
    assert.ok(checkConnectBudget(review, when).blockers.includes('unfunded_paid_coverage'));
    review.snapshot.state.coverageThrough = iso(new Date(required));
    assert.equal(checkConnectBudget(review, when).pass, true);
  }
});

test('the offline CLI only emits review SQL on an exact approved plan', () => {
  const review = launch(new Date());
  review.snapshot.snapshotUtc = iso(new Date());
  assert.equal(run('--example-connect-budget').status, 0);
  assert.match(run('--sql-connect-snapshot').stdout, /^begin read only;/);
  const report = run('--report-connect-budget', review);
  assert.equal(report.status, 0, report.stderr);
  assert.deepEqual(JSON.parse(report.stdout), {
    pass: true, blockers: [], lateApprovalReserveRequiredUsd: checkConnectBudget(review, new Date()).lateApprovalReserveRequiredUsd,
    runoff: { months: 12, monthlyAttritionPct: 0, paying: 1 },
  });
  const failed = run('--report-connect-budget', { ...review, approval: null });
  assert.equal(failed.status, 1);
  assert.ok(JSON.parse(failed.stdout).blockers.includes('unapproved_launch_evidence'));
  assert.doesNotMatch(failed.stdout, /fixture-|snapshotUtc|approvedOn|providerNewItemCapacity|[a-f0-9]{64}/);
  const invalid = run('--report-connect-budget', { ...review, badField: 'PRIVATE' });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.doesNotMatch(invalid.stderr, /PRIVATE/);
  const model = run('--id-connect-budget', review);
  assert.equal(model.status, 0, model.stderr);
  const wrong = run('--sql-connect-budget', review, '0'.repeat(64));
  assert.equal(wrong.status, 1);
  assert.equal(wrong.stdout, '');
  const right = run('--sql-connect-budget', review, model.stdout.trim());
  assert.equal(right.status, 0, right.stderr);
  assert.match(right.stdout, /do \$connect_budget\$/);
  assert.match(right.stdout, /rollback;\n$/);
});

test('the owner review transaction runs on the schema and rejects changed commitments', async () => {
  await withDatabase(async db => {
    const [contract, revision] = backendRelease.split('@');
    await db.query("update mintea_deploy.backend set contract = $1, revision = $2 where singleton", [contract, revision]);
    await db.query("update public.households set plaid_environment = 'production' where id = $1", [home]);
    await db.query(`update mintea_plaid_pilot.policy set enabled = true, reader_id = $1, household_id = $2,
      lifetime_limit = 4, household_lifetime_limit = 4 where singleton`, [owner, home]);
    await db.query(`insert into mintea_billing.policy (household_id, funded_through)
      values ($1, date_trunc('second', clock_timestamp()) + interval '2 years')`, [home]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [home]);
    await db.exec('update mintea_plaid_balance.policy set household_monthly_limit = 2, service_monthly_limit = 2 where singleton');

    // Probe real provider windows independently of the machine's date and zone.
    for (const [starts, ends, buckets] of [
      ['2024-01-02', '2024-02-01T00:00:00Z', 1],
      ['2024-01-02', '2024-02-01T00:00:00.000001Z', 2],
      ['2024-01-31', '2024-03-01T00:00:00.000001Z', 3],
    ]) {
      const reviewTime = starts + 'T01:00:00Z';
      const readAt = connectBudgetSnapshotSql().replace('begin read only;\n', '').replace(/rollback;\n$/, '')
        .replaceAll('statement_timestamp()', `'${reviewTime}'::timestamptz`);
      await db.exec("begin; set local time zone 'America/Los_Angeles';");
      try {
        await db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
          values ($1, $2, $3, 0)`, [home, starts + 'T00:00:00Z', ends]);
        await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
        const [{ connect_budget_snapshot: snapshot }] = (await db.exec(readAt)).flatMap(result => result.rows);
        assert.equal(snapshot.state.openingUtcBuckets, buckets);

        const at = new Date(reviewTime);
        const input = { ...launch(at), snapshot };
        const review = (billableUtcBuckets, extraCalls) => {
          input.plan.billableUtcBuckets = billableUtcBuckets;
          input.scenario.extraCalls = extraCalls;
          input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
          return checkConnectBudget(input, at);
        };
        assert.deepEqual(review(1, 0).blockers, buckets === 1 ? [] : ['unfunded_opening_utc_buckets']);
        if (buckets > 1) assert.deepEqual(review(buckets, 0).blockers, ['unfunded_balance_attempts']);
        assert.equal(review(buckets, 2 * (buckets - 1)).pass, true);

        if (buckets === 3) {
          await db.query("update public.households set plaid_environment = 'production' where id = $1", [otherHome]);
          await db.query(`insert into mintea_billing.policy (household_id, funded_through)
            select $1, funded_through from mintea_billing.policy where household_id = $2`, [otherHome, home]);
          await db.query('insert into mintea_connect.policy (household_id) values ($1)', [otherHome]);
          await db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
            values ($1, '2024-01-10T00:00:00Z', '2024-02-09T00:00:00Z', 0)`, [otherHome]);
          await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [otherHome]);
          const [{ connect_budget_snapshot: { state } }] = (await db.exec(readAt)).flatMap(result => result.rows);
          assert.equal(state.readyHouseholds, 2);
          assert.equal(state.openingProviderThrough, '2024-02-09T00:00:00Z');
          assert.equal(state.openingUtcBuckets, 3);
        }
      } finally {
        await db.exec('rollback');
      }
    }

    await db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values ($1, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', 0)`, [home]);
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [home]);
    const snapshotResults = await db.exec(connectBudgetSnapshotSql());
    const [{ connect_budget_snapshot: snapshot }] = snapshotResults.flatMap(result => result.rows);
    const at = new Date();
    const input = { ...launch(at), snapshot };
    input.plan.billableUtcBuckets = snapshot.state.openingUtcBuckets;
    input.scenario.extraCalls = 2 * (snapshot.state.openingUtcBuckets - 1);
    input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
    const { pass, blockers, id } = checkConnectBudget(input, at);
    assert.ok(pass, JSON.stringify(blockers));
    const { sql } = connectBudgetSql(input, id, at);
    await db.exec(sql);
    assert.deepEqual(await rows(db, 'select issued, checkout_limit from mintea_billing.budget'), [{ issued: 0, checkout_limit: null }]);
    await db.exec("update mintea_billing.policy set funded_through = funded_through + interval '0.1 second'");
    await assert.rejects(db.exec(sql), /Connect budget state changed after review/);
    await db.exec('rollback');
    await db.exec("update mintea_billing.policy set funded_through = funded_through - interval '0.1 second'");
    await db.exec('update mintea_plaid_balance.policy set service_monthly_limit = 3 where singleton');
    await assert.rejects(db.exec(sql), /Connect budget state changed after review/);
    await db.exec('rollback');
    await db.exec('set role service_role');
    await assert.rejects(db.exec(sql), /permission denied/);
    await db.exec('rollback');
    await db.exec('reset role');

    await db.exec('update mintea_plaid_balance.policy set service_monthly_limit = 2 where singleton');
    await db.exec(sql.replace(/rollback;\n$/, 'commit;\n'));
    assert.deepEqual(await rows(db, 'select household_id, reviewed_model from mintea_billing.opening_windows'),
      [{ household_id: home, reviewed_model: id }]);
    await db.query("update public.households set plaid_environment = 'production' where id = $1", [otherHome]);
    await db.query(`insert into mintea_billing.policy (household_id, funded_through)
      values ($1, clock_timestamp() + interval '2 years')`, [otherHome]);
    await db.query('insert into mintea_connect.policy (household_id) values ($1)', [otherHome]);
    await db.query(`insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      select $1, starts_at, ends_at, carried_slots from mintea_connect.provider_windows where household_id = $2`, [otherHome, home]);
    assert.deepEqual(await rows(db, `select mintea_billing.opening_is_funded($1) as approved,
      mintea_billing.opening_is_funded($2) as added_after_review`, [home, otherHome]),
    [{ approved: true, added_after_review: false }]);

    const originalFunding = (await rows(db,
      'select funded_through from mintea_billing.policy where household_id = $1', [home]))[0].funded_through;
    for (const [seconds, approved] of [[-1, false], [0, true]]) {
      await db.query(`update mintea_billing.policy set funded_through = $2::timestamptz
        + 368 * interval '24 hours' + $3::integer * interval '1 second' where household_id = $1`,
      [home, input.plan.salesThrough, seconds]);
      assert.deepEqual(await rows(db, 'select mintea_billing.opening_is_funded($1) as approved', [home]), [{ approved }]);
    }
    await db.query('update mintea_billing.policy set funded_through = $2 where household_id = $1', [home, originalFunding]);

    const session = randomUUID();
    await db.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal1')", [session, owner]);
    await db.query('update mintea_billing.policy set checkout_enabled = true where household_id = $1', [home]);
    await db.exec(`update mintea_plaid_balance.policy set enabled = true where singleton;
      select public.confirm_connect_plaid_retirement_monitor(public.sweep_connect_plaid_retirement());
      select public.connect_closure_work('acknowledge', null);
      ${reviewFixtureConnectRenewal}`);
    const beginCheckout = () => rows(db, "select * from public.begin_connect_checkout($1, $2, $3, 'aal1', 'apple', 'annual', $4)",
      [owner, home, session, id]);
    await db.exec(`update mintea_billing.budget set reviewed_checkout_through = clock_timestamp() + interval '59 minutes'`);
    assert.deepEqual(await rows(db, 'select mintea_billing.opening_is_funded($1) as resume_funded', [home]),
      [{ resume_funded: true }]);
    assert.deepEqual(await beginCheckout(), []);
    await db.query('update mintea_billing.budget set reviewed_checkout_through = $1::timestamptz', [input.plan.salesThrough]);
    await db.query("update mintea_billing.opening_windows set ends_at = ends_at + interval '1 second' where household_id = $1", [home]);
    assert.deepEqual(await beginCheckout(), []);
    await db.query("update mintea_billing.opening_windows set ends_at = ends_at - interval '1 second' where household_id = $1", [home]);
    const [checkout] = await beginCheckout();
    assert.ok(checkout.checkout_id);
    assert.ok(Date.parse(checkout.expires_at) <= Date.parse(input.plan.salesThrough));

    // In a full provider window, checkout and the capture need the same
    // usable saved service. A carried unsupported Item still costs money.
    await db.query('update mintea_connect.policy set enabled = true where household_id = $1', [otherHome]);
    await db.query('update mintea_connect.provider_windows set carried_slots = 2 where household_id = $1', [otherHome]);
    const item = randomUUID();
    await db.query(`insert into public.plaid_items (id, household_id, owner_user_id, plaid_item_id,
      plaid_environment, status, setup_pending) values ($1,$2,$3,'fixture-paid-bank','production','good',false)`,
    [item, otherHome, outsider]);
    const assertReady = async ready => {
      const [decision] = await rows(db, 'select mintea_connect.paid_checkout_available($1) as ready', [otherHome]);
      assert.equal(decision.ready, ready);
      const result = (await db.exec(connectBudgetSnapshotSql())).flatMap(statement => statement.rows);
      assert.equal(result[0].connect_budget_snapshot.state.readyHouseholds, ready ? 2 : 1);
    };
    await assertReady(false);
    await db.query(`insert into public.accounts (household_id, owner_user_id, plaid_item_id, plaid_account_id,
      name, type, is_manual, visibility, is_asset, current_balance_cents, currency)
      values ($1,$2,$3,'fixture-linked-account','Fixture bank','depository',false,'private',true,100,'USD')`,
    [otherHome, outsider, item]);
    await assertReady(false);
    await db.query("insert into public.plaid_item_secrets (item_id, access_token) values ($1, 'fixture-bank-token')", [item]);
    await db.query("update public.plaid_items set status = 'error', error_code = 'ITEM_NOT_SUPPORTED' where id = $1", [item]);
    await assertReady(false);
    await db.query("update public.plaid_items set status = 'good', error_code = null, setup_pending = true where id = $1", [item]);
    await assertReady(false);
    await db.query("update public.plaid_items set setup_pending = false, consent_expires_at = clock_timestamp() - interval '1 second' where id = $1", [item]);
    await assertReady(false);
    await db.query("update public.plaid_items set consent_expires_at = clock_timestamp() + interval '1 hour' where id = $1", [item]);
    await assertReady(true);
  });
});
