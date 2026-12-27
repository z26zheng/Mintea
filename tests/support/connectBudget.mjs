import { connectBudgetExample } from '../../scripts/pricing/connect-budget.mjs';
import { reviewExample, scenarioId } from '../../scripts/pricing/decision.mjs';
import { connectPilot, example } from '../../scripts/pricing/households.mjs';
import { fixtureOperations } from './pricingOperations.mjs';

const backendRelease = '20261228060000@' + 'b'.repeat(40);
const iso = date => date.toISOString().split('.')[0] + 'Z';
const dayMs = 86400000;
const monthNumber = stamp => 12 * stamp.getUTCFullYear() + stamp.getUTCMonth();

export function fixtureConnectBudget(at = new Date('2027-01-02T18:00:00Z')) {
  const windowStart = new Date(at.getTime() - dayMs);
  const windowEnd = new Date(at.getTime() + 29 * dayMs);
  const openingUtcBuckets = monthNumber(new Date(windowEnd.getTime() - 1)) - monthNumber(windowStart) + 1;
  const scenario = { ...example, ...connectPilot, households: 3, paying: 1, unsettledItemCap: 2,
    iosFeePct: 15, itemUsd: 0.05, callUsd: 0.01, fixedUsd: 0.10, paidServiceUsd: 0.10, extraSupportUsd: 0.02,
    acquisitionUsd: 0.05, reserveBudgetUsd: 100, extraCalls: 2 * (openingUtcBuckets - 1) };
  const opening = { minimumPaidServiceDays: 28, otherUnsettledItems: 0 };
  const day = at.toISOString().slice(0, 10);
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
      schema: 3, snapshotUtc: iso(new Date(at.getTime() - 60_000)),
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
