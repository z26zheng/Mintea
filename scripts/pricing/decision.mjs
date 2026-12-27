import { createHash } from 'node:crypto';
import { evaluate, budgetIssues, validateScenario } from './households.mjs';

// Deliberately separate the economic decision from store or provider access.
// Dates describe private evidence reviewed by an operator. No contract,
// payment record, customer identifier or approval token belongs in this file.
export const reviewExample = Object.freeze({
  ratesReviewedOn: null, inventoryReconciledOn: null, overheadReviewedOn: null,
  cohortMeasuredOn: null, competitorPricesReviewedOn: null, limitsTestedOn: null,
  reviewedScenario: null,
});

// Bind the operator's review to the exact scenario, independent of JSON key
// order. This change detector does not authenticate or authorize the reviewer.
export function scenarioId(input) {
  validateScenario(input);
  const ordered = Object.keys(input).sort().map(key => [key, input[key]]);
  return createHash('sha256').update(JSON.stringify(['household-plan-1', ordered])).digest('hex');
}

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
    throw new Error('Supply only the fields in the private review example.');
  }
  const blockers = [];
  for (const key of Object.keys(reviewExample).filter(k => k !== 'reviewedScenario')) {
    if (!Object.hasOwn(evidence, key) || !recent(evidence[key], now)) blockers.push(key);
  }
  if (!Object.hasOwn(evidence, 'reviewedScenario') || evidence.reviewedScenario !== scenarioId(input)) {
    blockers.push('reviewedScenario');
  }
  blockers.push(...budgetIssues(input, result));
  return { economicsPass: blockers.length === 0, blockers, ...result };
}
