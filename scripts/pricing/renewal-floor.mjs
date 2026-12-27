import { connectPilot, matchesConnectPilot, validateOpening, validateScenario } from './households.mjs';
import { projectOperations } from './operations.mjs';

const max = (left, right) => left > right ? left : right;
const min = (left, right) => left < right ? left : right;
const ceil = (amount, divisor) => (amount + divisor - 1n) / divisor;
const count = value => Number.isSafeInteger(value) && value >= 0;
const units = dollars => BigInt(Math.round(dollars * 10000));

function safeCents(cents) {
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('The renewal cash floor exceeds the supported budget.');
  return Number(cents);
}

function invoiceMonths(snapshotUtc, runwayThroughMs) {
  const start = new Date(snapshotUtc);
  const last = new Date(runwayThroughMs - 1);
  if (typeof snapshotUtc !== 'string' || !Number.isFinite(start.getTime()) ||
      start.toISOString().replace('.000Z', 'Z') !== snapshotUtc ||
      !Number.isSafeInteger(runwayThroughMs) || runwayThroughMs <= start.getTime() || !Number.isFinite(last.getTime())) {
    throw new Error('Use an exclusive UTC renewal runway end after the snapshot.');
  }
  // Include the month containing the final millisecond of the runway. An
  // end at the first instant of a month does not start another invoice.
  return (last.getUTCFullYear() - start.getUTCFullYear()) * 12 + last.getUTCMonth() - start.getUTCMonth() + 1;
}

function bankBill(scenario, itemAmount, callAmount) {
  return max(units(scenario.minimumUsd), max(units(scenario.itemMinimumUsd), itemAmount) +
    max(units(scenario.callMinimumUsd), callAmount));
}

// The caller authenticates the initial budget and verifies daily snapshot
// evidence. This prices the remaining obligation using those approved rates.
export function renewalFloor(initialBudget, snapshot, runwayThroughMs) {
  const { scenario, opening, plan, operations } = initialBudget;
  validateScenario(scenario);
  validateOpening(opening);
  if (!matchesConnectPilot(scenario) || !scenario.itemUsd || !scenario.callUsd ||
      !scenario.fixedUsd || !scenario.freeServiceUsd || !scenario.paidServiceUsd ||
      !count(opening?.otherUnsettledItems) || ![1, 2, 3].includes(plan?.billableUtcBuckets) ||
      ![plan.providerExistingItems, plan.providerUnresolvedItems, plan.otherProjectBalanceCalls].every(count) ||
      !Number.isFinite(plan.otherMonthlyUsd) || plan.otherMonthlyUsd < 0 || plan.otherMonthlyUsd > 1e9 ||
      Number(plan.otherMonthlyUsd.toFixed(4)) !== plan.otherMonthlyUsd) {
    throw new Error('Supply the reviewed recurring Connect rates and provider limits.');
  }

  const months = invoiceMonths(snapshot.snapshotUtc, runwayThroughMs);
  const { commitments, unresolvedCheckouts, potentialNewCheckouts, lateNativeExposure, providerItemExposure,
    providerLinkHolds, balanceAttemptsPerUtcMonth, unreviewedDepartures, unreviewedRetirements,
    nativeAuthorizations = 0, stripeAuthorizations = 0 } = snapshot;
  if (![commitments, unresolvedCheckouts, potentialNewCheckouts, lateNativeExposure, providerItemExposure,
    providerLinkHolds, balanceAttemptsPerUtcMonth, unreviewedDepartures, unreviewedRetirements,
    nativeAuthorizations, stripeAuthorizations].every(count) || lateNativeExposure > commitments) {
    throw new Error('Supply the reconciled renewal commitments and provider exposure.');
  }
  // An authorized payment with no verified term can already be listed as
  // an unresolved checkout. The authorization counts can also include terms
  // that are still awaiting confirmation, which need the same opening budget.
  const awaiting = max(BigInt(unresolvedCheckouts), BigInt(nativeAuthorizations) + BigInt(stripeAuthorizations));
  const checkoutExposure = awaiting + BigInt(potentialNewCheckouts);
  if (checkoutExposure > BigInt(commitments)) throw new Error('Supply the reconciled renewal commitments and provider exposure.');
  if (!(commitments || providerItemExposure || providerLinkHolds || balanceAttemptsPerUtcMonth ||
      unreviewedDepartures || unreviewedRetirements)) {
    return { ordinaryServiceCents: 0, lateNativePerCheckoutCents: 0, months: 0 };
  }

  const households = BigInt(scenario.households);
  // A snapshot has the last service end but no per-household expiry curve.
  // Keep every active or potential household at full use through that end.
  const paid = min(households, BigInt(commitments));
  const possibleNew = min(paid, checkoutExposure);
  const itemsPerHousehold = BigInt(scenario.monthlyBillableItemsCap);
  const callsPerHousehold = BigInt(scenario.monthlyBillableCallsCap);
  const buckets = BigInt(plan.billableUtcBuckets);
  const liveQuotaCalls = buckets * (BigInt(balanceAttemptsPerUtcMonth) + BigInt(plan.otherProjectBalanceCalls));
  const bookedItems = BigInt(providerItemExposure) + BigInt(providerLinkHolds) +
    BigInt(plan.providerExistingItems) + BigInt(plan.providerUnresolvedItems);
  const reviewedOutsideItems = BigInt(scenario.legacyItems) + BigInt(opening.otherUnsettledItems);
  const coveredItems = paid * itemsPerHousehold;
  // The approved and measured inventories can include the same billable
  // Items. Use the larger ceiling; reserve new connections alongside the
  // observed inventory, since those checkouts may yet create more Items.
  const items = paid > 0n ? max(coveredItems + reviewedOutsideItems,
    bookedItems + possibleNew * itemsPerHousehold) : bookedItems;
  const calls = max(paid * callsPerHousehold + BigInt(scenario.extraCalls), liveQuotaCalls);
  const itemRate = units(scenario.itemUsd);
  const callRate = units(scenario.callUsd);
  const itemAmount = items * itemRate;
  const callAmount = calls * callRate;
  const bank = bankBill(scenario, itemAmount, callAmount);

  let sharedService = 0n;
  let annualTopUpCents = 0n;
  if (paid > 0n) {
    // A paid checkout cap excludes older bank households. Reprice combined
    // workloads without duplicating any reviewed fixed or receipt expense.
    const outsideItems = max(reviewedOutsideItems, bookedItems - (paid - possibleNew) * itemsPerHousehold);
    const bankHouseholds = min(households, paid + outsideItems);
    const { busy } = projectOperations(operations, { households: scenario.households, paying: Number(paid),
      checkoutLimit: Number(bankHouseholds), payoutLagMonths: 3 });
    const fixed = max(units(scenario.fixedUsd), units(busy.fixedUsd));
    const other = max(units(scenario.otherProviderUsd), units(plan.otherMonthlyUsd) + units(busy.receiptUsd));
    const direct = (households - paid) * units(scenario.freeServiceUsd) +
      paid * (units(scenario.paidServiceUsd) + units(scenario.extraSupportUsd));
    sharedService = fixed + other + direct;
    const annualCents = ceil(units(operations.appleAnnualUsd) + units(operations.domainAnnualUsd), 100n);
    annualTopUpCents = max(0n, annualCents * ceil(BigInt(months), 12n) -
      BigInt(months) * ceil(annualCents, 12n));
  }

  // Wind-down with provider exposure alone keeps bank bills rolling. The
  // separate Free budget continues to fund shared service. Acquisition,
  // first-payout advances, prior debts and retirement fees stay outside this
  // recurring floor. Price one possible duplicate Item invoice as paid
  // households open connections. The monthly minimum can absorb this usage.
  // Late native checkouts have a separate earmark for the same increment.
  const ordinaryOpenings = paid - min(paid, BigInt(lateNativeExposure));
  const withOpenings = bankBill(scenario, itemAmount + ordinaryOpenings * itemsPerHousehold * itemRate, callAmount);
  const openingTopUpCents = ceil(withOpenings + sharedService, 100n) - ceil(bank + sharedService, 100n);
  const lateCalls = max(callsPerHousehold, buckets * BigInt(connectPilot.monthlyBillableCallsCap));
  const separateOpeningCents = lateNativeExposure ? ceil(itemsPerHousehold * itemRate + lateCalls * callRate, 100n) : 0n;
  return {
    ordinaryServiceCents: safeCents(BigInt(months) * ceil(bank + sharedService, 100n) + annualTopUpCents + openingTopUpCents),
    lateNativePerCheckoutCents: safeCents(separateOpeningCents),
    months,
  };
}
