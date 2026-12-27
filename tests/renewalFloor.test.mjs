import assert from 'node:assert/strict';
import test from 'node:test';
import { connectPilot, example } from '../scripts/pricing/households.mjs';
import { operatingExample, projectOperations } from '../scripts/pricing/operations.mjs';
import { renewalFloor } from '../scripts/pricing/renewal-floor.mjs';

const initial = {
  scenario: { ...example, ...connectPilot, households: 10, paying: 2, fixedUsd: 1000,
    itemUsd: 0.40, callUsd: 0.08, freeServiceUsd: 1, paidServiceUsd: 2, extraSupportUsd: 1,
    legacyItems: 2, extraCalls: 1, otherProviderUsd: 50 },
  opening: { minimumPaidServiceDays: 28, otherUnsettledItems: 1 },
  plan: { billableUtcBuckets: 2, providerExistingItems: 1, providerUnresolvedItems: 0,
    otherProjectBalanceCalls: 1, otherMonthlyUsd: 30 },
  operations: { ...operatingExample, domainAnnualUsd: 21 },
};
const snapshot = {
  snapshotUtc: '2026-12-27T18:00:00Z', commitments: 3, unresolvedCheckouts: 1, potentialNewCheckouts: 1,
  lateNativeExposure: 2, providerItemExposure: 4, providerLinkHolds: 1, balanceAttemptsPerUtcMonth: 9,
  unreviewedDepartures: 0, unreviewedRetirements: 0,
};
const january = Date.parse('2027-01-01T00:00:00Z');
const february = Date.parse('2027-02-01T00:00:00Z');

test('prices partial invoice months, active and potential obligations, and overlapping call quotas', () => {
  // Each touched month funds $1,050 shared, $16 direct service, and $5.60
  // for ten Items and twenty calls. Monthly share covers $10 of annual fees.
  // The one checkout outside the late-native allowance can add $0.80 once.
  assert.deepEqual(renewalFloor(initial, snapshot, january), {
    ordinaryServiceCents: 118240, lateNativePerCheckoutCents: 112, months: 1,
  });
  assert.deepEqual(renewalFloor(initial, snapshot, january + 1), {
    ordinaryServiceCents: 224400, lateNativePerCheckoutCents: 112, months: 2,
  });
  assert.deepEqual(renewalFloor(initial, snapshot, february + 1), {
    ordinaryServiceCents: 330560, lateNativePerCheckoutCents: 112, months: 3,
  });
});

test('charges the higher inventory or usage ceiling without adding overlapping counts', () => {
  const lowerInventory = { ...snapshot, providerItemExposure: 0 };
  const ordinary = renewalFloor(initial, snapshot, january);
  const lower = renewalFloor(initial, lowerInventory, january);
  // Actual inventory plus new checkouts binds at ten Items. The approved
  // inventory and commitments keep a floor of nine with smaller inventory.
  assert.equal(ordinary.ordinaryServiceCents - lower.ordinaryServiceCents, 40);

  const higherCallBudget = { ...initial, scenario: { ...initial.scenario, monthlyBillableCallsCap: 12 } };
  const higher = renewalFloor(higherCallBudget, snapshot, january);
  assert.equal(higher.ordinaryServiceCents - ordinary.ordinaryServiceCents, 136);
  assert.equal(higher.lateNativePerCheckoutCents, 176);
});

test('prices held authorizations and a duplicate initial Item charge for confirmed terms', () => {
  const baseline = renewalFloor(initial, snapshot, january);
  const covered = renewalFloor(initial, { ...snapshot, nativeAuthorizations: 1 }, january);
  assert.deepEqual(covered, baseline);

  const additionalHold = { ...snapshot, nativeAuthorizations: 1, stripeAuthorizations: 1 };
  assert.equal(renewalFloor(initial, additionalHold, january).ordinaryServiceCents - baseline.ordinaryServiceCents, 80);

  for (const end of [january, february + 1]) {
    const late = renewalFloor(initial, snapshot, end);
    const confirmed = renewalFloor(initial, { ...snapshot, lateNativeExposure: 0 }, end);
    // Moving two late approvals into ordinary service funds one extra Item
    // charge per possible login once, independently of the runway length.
    assert.equal(confirmed.ordinaryServiceCents - late.ordinaryServiceCents, 160);
    assert.equal(confirmed.lateNativePerCheckoutCents, 0);
  }
});

test('keeps monthly minimums and late incremental costs separate', () => {
  const shared = { ...initial, scenario: { ...initial.scenario, minimumUsd: 10 } };
  const separate = { ...initial, scenario: { ...initial.scenario, itemMinimumUsd: 8, callMinimumUsd: 3 } };
  assert.deepEqual(renewalFloor(shared, snapshot, february + 1), {
    ordinaryServiceCents: 331800, lateNativePerCheckoutCents: 112, months: 3,
  });
  assert.deepEqual(renewalFloor(separate, snapshot, february + 1), {
    ordinaryServiceCents: 332100, lateNativePerCheckoutCents: 112, months: 3,
  });
});

test('does not bring forward acquisition, initial setup, extra invoices, or the initial late cash pledge', () => {
  const startup = { ...initial, scenario: { ...initial.scenario, acquisitionUsd: 999, additionalPaidStarts: 17,
    monthlyReplacementPct: 25, pendingCostsUsd: 782, extraBankInvoices: 5, otherProviderAdvanceUsd: 825,
    unsettledItemCap: 200, reserveBudgetUsd: 100000 },
  plan: { ...initial.plan, lateApprovalReserveUsd: 500, otherUnpaidUsd: 161 },
  operations: { ...initial.operations, playDueUsd: 25, setupDueUsd: 632 } };
  assert.deepEqual(renewalFloor(startup, snapshot, january), renewalFloor(initial, snapshot, january));
});

test('provider-only wind-down funds remaining bank bills without an active Connect service floor', () => {
  const windingDown = { ...snapshot, commitments: 0, unresolvedCheckouts: 0, potentialNewCheckouts: 0, lateNativeExposure: 0 };
  assert.deepEqual(renewalFloor(initial, windingDown, january + 1), {
    ordinaryServiceCents: 800, lateNativePerCheckoutCents: 0, months: 2,
  });
  const settled = { ...windingDown, providerItemExposure: 0, providerLinkHolds: 0, balanceAttemptsPerUtcMonth: 0 };
  assert.deepEqual(renewalFloor(initial, settled, january), {
    ordinaryServiceCents: 0, lateNativePerCheckoutCents: 0, months: 0,
  });
});

test('reprices remaining legacy bank traffic above the signed checkout-only infrastructure budget', () => {
  const cap = { households: 10000, paying: 1000, checkoutLimit: 1000, payoutLagMonths: 3 };
  const { busy } = projectOperations(operatingExample, cap);
  const before = { ...initial, operations: operatingExample, opening: { ...initial.opening, otherUnsettledItems: 0 },
    plan: { ...initial.plan, providerExistingItems: 0, otherMonthlyUsd: 0 }, scenario: { ...example, ...connectPilot,
      fixedUsd: busy.fixedUsd, otherProviderUsd: busy.receiptUsd } };
  const after = { ...before, scenario: { ...before.scenario, legacyItems: 5000 } };
  const review = { ...snapshot, commitments: 1000, unresolvedCheckouts: 0, potentialNewCheckouts: 0, lateNativeExposure: 0,
    providerItemExposure: 2000, providerLinkHolds: 0, balanceAttemptsPerUtcMonth: 2000 };
  const quote = renewalFloor(before, review, january);
  const repriced = renewalFloor(after, review, january);
  // $2,000 for additional Items and $25.68 for shared operating usage.
  assert.equal(repriced.ordinaryServiceCents - quote.ordinaryServiceCents, 202568);
});

test('rejects unpriceable or malformed inputs and unsafe cash totals', () => {
  for (const end of [Date.parse(snapshot.snapshotUtc), NaN, Infinity, 9e15]) {
    assert.throws(() => renewalFloor(initial, snapshot, end), /exclusive UTC/);
  }
  assert.throws(() => renewalFloor(initial, { ...snapshot, lateNativeExposure: 4 }, january), /reconciled renewal/);
  assert.throws(() => renewalFloor(initial, { ...snapshot, nativeAuthorizations: 2, stripeAuthorizations: 1 }, january),
    /reconciled renewal/);
  assert.throws(() => renewalFloor({ ...initial, plan: { ...initial.plan, billableUtcBuckets: 0 } }, snapshot, january),
    /reviewed recurring Connect/);
  const size = { ...initial, scenario: { ...initial.scenario, fixedUsd: 1e9 } };
  assert.throws(() => renewalFloor(size, snapshot, Date.UTC(80000, 0, 1)), /exceeds the supported budget/);
});
