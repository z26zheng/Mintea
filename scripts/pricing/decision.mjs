import { evaluate, proposal } from './households.mjs';

// Deliberately separate the economic decision from store or provider access.
// Dates describe private evidence reviewed by an operator. No contract,
// payment record, customer identifier or approval token belongs in this file.
export const reviewExample = Object.freeze({
  ratesReviewedOn: null, inventoryReconciledOn: null, overheadReviewedOn: null,
  cohortMeasuredOn: null, competitorPricesReviewedOn: null, limitsTestedOn: null,
});

function recent(value, today) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value) return false;
  const days = (Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - stamp) / 86400000;
  return days >= 0 && days <= 30;
}

export function checkEconomics(input, evidence, now = new Date()) {
  const result = evaluate(input);
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
      Object.keys(evidence).some(k => !Object.hasOwn(reviewExample, k))) {
    throw new Error('Use only the six private review dates from the pricing example.');
  }
  const blockers = [];
  for (const key of Object.keys(reviewExample)) {
    if (!Object.hasOwn(evidence, key) || !recent(evidence[key], now)) blockers.push(key);
  }
  if (input.monthlyUsd >= 7 || input.annualUsd >= 60 || result.annualSavingUsd <= 0) {
    blockers.push('competitive_price_or_annual_discount');
  }
  if (!input.itemUsd || (!input.callUsd && input.includedCalls > 0)) blockers.push('missing_unit_cost');
  if (!input.fixedUsd || !input.freeServiceUsd || !input.paidServiceUsd) blockers.push('missing_operating_cost');
  if (input.minimumMarginPct < proposal.minimumMarginPct || !result.base.meetsTarget) blockers.push('base_margin');
  if (!result.full.coversCosts) blockers.push('full_allowance_loss');
  return { economicsPass: blockers.length === 0, blockers, ...result };
}
