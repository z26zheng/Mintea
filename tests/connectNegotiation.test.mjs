import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConnectBudget } from '../scripts/pricing/connect-budget.mjs';
import { checkConnectRenewals } from '../scripts/pricing/connect-renewals.mjs';
import { scenarioId } from '../scripts/pricing/decision.mjs';
import { connectionCapacity, evaluate } from '../scripts/pricing/households.mjs';
import { applyOperations, operatingExample } from '../scripts/pricing/operations.mjs';
import { fixtureConnectBudget } from './support/connectBudget.mjs';

const now = new Date('2027-01-02T18:00:00Z');
const households = 10_000;
const paying = 1_500;
const billedAttempts = 2 * paying;
// The three-bucket window starts in December and stays open into February.
const openingCutoffs = ['2027-01-31T18:00:00Z', '2027-02-02T00:00:00Z', '2027-02-01T03:00:00Z'];

// Fictional negotiation inputs. The extra attempt allowance covers whole
// UTC quota months and each new login can produce one additional Item charge.
function targetBudget({
  annualPct = 70, earnedDays = 28, monthlyReplacementPct = 0, acquisitionUsd = 4,
  buckets = 1, extraCalls = (buckets - 1) * billedAttempts,
  reserveBudgetUsd = 20_402.48, lateApprovalReserveUsd = 3_947.06,
} = {}) {
  const input = fixtureConnectBudget();
  input.operations = operatingExample;
  input.scenario = applyOperations({ ...input.scenario, households, paying, annualPct,
    iosFeePct: 15, androidFeePct: 15, itemUsd: 0.20, callUsd: 0.08, lossesPct: 4, worstLossesPct: 4,
    acquisitionUsd, extraSupportUsd: 0.25, paidServiceUsd: 0.15, unsettledItemCap: 2 * paying,
    monthlyReplacementPct, extraCalls, reserveBudgetUsd,
  }, input.operations);
  input.opening.minimumPaidServiceDays = earnedDays;
  Object.assign(input.plan, { checkoutLimit: paying, providerNewItemCapacity: 4 * paying,
    billableUtcBuckets: buckets, lateApprovalReserveUsd });
  Object.assign(input.snapshot.state, {
    households, familySeparationSlots: 0, readyHouseholds: paying,
    pilotLimit: 4 * paying, paidReservedDispatches: 4 * paying, balanceServiceLimit: billedAttempts,
    openingUtcBuckets: buckets, openingProviderThrough: openingCutoffs[buckets - 1],
  });
  input.evidence.reviewedScenario = scenarioId(input.scenario, input.opening);
  return input;
}

const review = options => checkConnectBudget(targetBudget(options), now);

test('the negotiating target covers the itemized busy bill, both cadences and the 28-day opening', () => {
  for (const [annualPct, baseProfit] of [[0, '2870.79'], [70, '2169.84'], [100, '1869.43']]) {
    const input = targetBudget({ annualPct });
    const { base, stress } = evaluate(input.scenario);
    const opening = connectionCapacity(input.scenario, input.opening);
    assert.equal((input.scenario.fixedUsd + input.scenario.otherProviderUsd).toFixed(2), '1067.06');
    assert.equal(base.profitUsd.toFixed(2), baseProfit);
    assert.equal(stress.profitUsd.toFixed(2), '674.30');
    assert.equal(opening.allNewStressMarginPct.toFixed(2), '11.82');
    assert.deepEqual(checkConnectBudget(input, now).blockers, []);
  }
});

test('the opening meets its margin at 26 earned days and falls short at 25', () => {
  assert.equal(review({ earnedDays: 26 }).pass, true);
  assert.deepEqual(review({ earnedDays: 25 }).blockers, ['opening_margin']);
});

test('at full operating costs, the no-replacement runway holds at 1% attrition and fails at 2%', () => {
  const viable = review({ monthlyReplacementPct: 1, reserveBudgetUsd: 20_522.48 });
  assert.equal(viable.runoff.paying, 1329);
  assert.equal(viable.pass, true);
  const depleted = review({ monthlyReplacementPct: 2, reserveBudgetUsd: 20_642.48 });
  assert.equal(depleted.runoff.paying, 1177);
  assert.deepEqual(depleted.blockers, ['unfunded_monthly_runoff', 'unfunded_annual_runoff']);
});

test('two UTC buckets need 3,000 extra attempts and a higher reserve, and three buckets fail the stress margin', () => {
  for (const [buckets, required, late] of [[1, 20_402.48, 3_947.06], [2, 21_362.48, 4_187.06]]) {
    const options = { buckets, reserveBudgetUsd: required, lateApprovalReserveUsd: late };
    const funded = review(options);
    assert.equal(funded.lateApprovalReserveRequiredUsd, late);
    assert.equal(funded.pass, true);
    assert.deepEqual(review({ ...options, reserveBudgetUsd: Number((required - 0.0001).toFixed(4)) }).blockers,
      ['unfunded_launch_after_late_reserve', 'unfunded_monthly_cohort', 'unfunded_annual_cohort']);
  }
  assert.deepEqual(review({ buckets: 2, extraCalls: 2_999, reserveBudgetUsd: 21_362.48, lateApprovalReserveUsd: 4_187.06 }).blockers,
    ['unfunded_balance_attempts']);
  assert.deepEqual(review({ buckets: 3, reserveBudgetUsd: 22_322.48, lateApprovalReserveUsd: 4_427.06 }).blockers,
    ['stress_margin', 'opening_margin']);
});

test('at $10 acquisition per household, the opening loses money even with cash funded', () => {
  const input = targetBudget({ acquisitionUsd: 10, reserveBudgetUsd: 30_152.48, lateApprovalReserveUsd: 4_697.06 });
  const opening = connectionCapacity(input.scenario, input.opening);
  const late = connectionCapacity(input.scenario, { ...input.opening, minimumPaidServiceDays: 0 });
  assert.equal(opening.allNewStressProfitUsd.toFixed(2), '-75.70');
  assert.equal((opening.allNewReserveUsd + late.allNewStressLossFundingUsd).toFixed(2), '30152.48');
  assert.deepEqual(checkConnectBudget(input, now).blockers, ['stress_margin', 'opening_margin']);
});

test('the three-month opening reserve cannot replace the longer obligation through renewal', () => {
  const initialBudget = targetBudget();
  const budgetModel = checkConnectBudget(initialBudget, now).id;
  const when = days => new Date(now.getTime() + days * 86400000).toISOString().replace('.000Z', 'Z');
  const review = {
    expectedRelease: initialBudget.expectedRelease, initialBudget,
    snapshot: {
      schema: 5, backendRelease: initialBudget.expectedRelease, snapshotUtc: when(0), budgetModel,
      reviewScope: 'e'.repeat(64), holdScope: 'd'.repeat(64), householdExposure: households, providerUtcBuckets: 1,
      commitments: paying, openSubscriptions: 0, stripeOpenSubscriptions: 0, unresolvedCheckouts: 0,
      potentialNewCheckouts: paying, lateNativeExposure: paying, uncertainProviderCommitments: 0,
      nativeAuthorizations: 0, stripeAuthorizations: 0, overdueAuthorizations: 0,
      unreviewedDepartures: 0, unreviewedRetirements: 0, salesEnabledHouseholds: paying, providerItemExposure: 0,
      missingFunding: 0, missingProviderWindow: 0, fundingSlackSeconds: 864000, providerLinkHolds: 0,
      providerDispatchFunded: true, balanceFunded: true, balanceAttemptsPerUtcMonth: billedAttempts,
      soldThrough: null, nextCoverageEnd: null, nextPossibleCharge: when(0), nextProviderWindowClose: when(29),
      serviceThrough: when(1 + 2 * 368),
    },
    evidence: {
      reviewedAt: when(0), reference: 'fictional-cash-review', operatorLeadDays: 5, billableUtcBuckets: 1,
      providerCommittedThrough: when(742), cashBudgetThrough: when(742), providerItemsBudgeted: 0,
      reviewedNativeAuthorizations: 0, reviewedStripeAuthorizations: 0,
      commitmentsBudgeted: paying, balanceAttemptsBudgetedPerUtcMonth: billedAttempts,
      cashAvailableCents: 2_040_248, ordinaryServiceCents: 1_645_542,
      unpaidAndRetirementCents: 0, lateNativePerCheckoutCents: 56, lateNativeReservedCents: 394_706,
    },
  };
  const short = checkConnectRenewals(review, now);
  assert.equal(short.invoiceMonths, 25);
  assert.equal(short.minimumServiceCents, 7_128_550);
  assert.equal(short.minimumLateNativePerCheckoutCents, 56);
  assert.equal(short.requiredLateNativeCashCents, '394706');
  assert.equal(short.requiredCashCents, '7523256');
  assert.deepEqual(short.blockers, ['underfunded_renewal_service', 'unfunded_renewal_cash']);
  assert.equal(short.reviewId, null);
  review.evidence.ordinaryServiceCents = short.minimumServiceCents;
  review.evidence.cashAvailableCents = Number(short.requiredCashCents);
  assert.ok(checkConnectRenewals(review, now).reviewId);
  // If all acquisition and the Play signup are still due, exclude those
  // dollars from the funds available to cover service.
  review.evidence.unpaidAndRetirementCents = 602_500;
  const due = checkConnectRenewals(review, now);
  assert.equal(due.requiredCashCents, '8125756');
  assert.deepEqual(due.blockers, ['unfunded_renewal_cash']);
});
