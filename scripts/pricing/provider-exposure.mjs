// A dated provider review fills gaps that a database snapshot cannot observe.
// No account references, provider identifiers or customer data belong here.
export const providerBudgetExample = Object.freeze({
  inventoryReviewedOn: null,
  additionalBillableItems: null, removedBillableItems: null, additionalPendingItems: null,
  remainingItemCapacity: null, plannedPilotUnits: null, otherBankCallsCovered: null,
  balanceUtcMonths: null, additionalBalanceCalls: null,
  rentCastUtcMonths: null, rentCastMonthlyRequestCap: null, rentCastIncludedRequests: null,
  rentCastMonthlyFeeUsd: null, rentCastExtraRequestUsd: null,
  extraBankInvoices: null, extraRentCastInvoices: null, otherAdvanceUsd: null,
  otherMonthlyCostUsd: null, outstandingCostsUsd: null,
});

const count = value => Number.isSafeInteger(value) && value >= 0;
export const providerAmount = value => Number.isFinite(value) && value >= 0 && value <= 1e9 && Number(value.toFixed(4)) === value;
const units = value => BigInt(Math.round(value * 10000));
const bucketCount = value => [1, 2, 3].includes(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = Object.keys(providerBudgetExample);

export function validProviderBudget(budget) {
  return record(budget) && Object.keys(budget).length === keys.length && keys.every(key => {
    if (!Object.hasOwn(budget, key)) return false;
    const value = budget[key];
    if (key === 'inventoryReviewedOn') return typeof value === 'string';
    if (key === 'otherBankCallsCovered') return typeof value === 'boolean';
    if (key.endsWith('UtcMonths')) return bucketCount(value);
    return key.endsWith('Usd') ? providerAmount(value) : count(value);
  });
}

// One invoice can intersect a previous UTC month, the current one and a
// future one. Check the largest possible consecutive window. A pause never
// releases a reservation, and a lower cap affects only future dispatches.
export function providerWindow(usage, months) {
  if (!record(usage) || Object.keys(usage).length !== 4 || !count(usage.enabled_service_cap) ||
      !Array.isArray(usage.previous) || usage.previous.length !== 2) return null;
  const rows = [usage, ...usage.previous];
  if (rows.some((row, index) => !record(row) || (index > 0 && Object.keys(row).length !== 2) ||
      !count(row.service_reserved) || row.service_reserved !== row.household_reserved)) return null;

  const cap = BigInt(usage.enabled_service_cap);
  let window = BigInt(Math.max(usage.service_reserved, usage.enabled_service_cap)) + cap * BigInt(months - 1);
  let worst = window;
  for (let index = 1; index < months; index++) {
    window += BigInt(rows[index].service_reserved) - cap;
    if (window > worst) worst = window;
  }
  return worst;
}

export function providerIssues(scenario, budget, now, receipts) {
  const blockers = [];
  if (budget.inventoryReviewedOn !== now.toISOString().slice(0, 10)) blockers.push('stale_provider_inventory');
  if (!budget.otherBankCallsCovered) blockers.push('unbounded_bank_calls');
  if (budget.plannedPilotUnits > budget.remainingItemCapacity) blockers.push('provider_item_capacity');
  if (budget.plannedPilotUnits > scenario.newItemsCap) blockers.push('planned_pilot_exposure');
  if (units(budget.outstandingCostsUsd) > units(scenario.pendingCostsUsd)) blockers.push('outstanding_provider_costs');

  // Price the entire funded provider-month cap, even when the application
  // is currently paused. Round the private quote up to a supported unit.
  const extra = BigInt(Math.max(0, budget.rentCastMonthlyRequestCap - budget.rentCastIncludedRequests));
  const rate = units(budget.rentCastExtraRequestUsd);
  if (extra > 0n && rate === 0n) blockers.push('unpriced_rentcast_requests');
  const property = units(budget.rentCastMonthlyFeeUsd) + extra * rate;
  const commitments = property + units(budget.otherMonthlyCostUsd) + units(receipts?.monthlyCostUsd ?? 0);
  if (commitments > units(scenario.otherProviderUsd)) blockers.push('other_provider_funding');
  if (budget.extraBankInvoices > scenario.extraBankInvoices) blockers.push('bank_invoice_timing');
  if (property * BigInt(budget.extraRentCastInvoices) + units(budget.otherAdvanceUsd) + units(receipts?.extraPaymentsUsd ?? 0) >
      units(scenario.otherProviderAdvanceUsd)) blockers.push('other_provider_timing');
  return blockers;
}
