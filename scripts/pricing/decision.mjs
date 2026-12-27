import { createHash } from 'node:crypto';
import { evaluate, evaluateFreeLaunch, budgetIssues, costIssues, annualPriceWindow, monthlyPriceWindow, compareMonthlyPrice,
  bankRateCeilings, affordableLoginLimit, pilotAllowance,
  cohortSensitivity, connectionCapacity, openingCostIssues, replacementCapacity,
  matchesConnectPilot, validateOpening, validateScenario, validateFreeScenario } from './households.mjs';

// Deliberately separate the economic decision from store or provider access.
// Dates describe private evidence reviewed by an operator. No contract,
// payment record, customer identifier or approval token belongs in this file.
export const reviewExample = Object.freeze({
  ratesReviewedOn: null, inventoryReconciledOn: null, overheadReviewedOn: null,
  cohortMeasuredOn: null, competitorPricesReviewedOn: null, limitsTestedOn: null, fundingReviewedOn: null,
  supportStressReviewedOn: null, connectionExposureReviewedOn: null, acquisitionReviewedOn: null,
  reviewedScenario: null,
});

export const freeReviewExample = Object.freeze({
  ratesReviewedOn: null, inventoryReconciledOn: null, overheadReviewedOn: null,
  limitsTestedOn: null, fundingReviewedOn: null, reviewedScenario: null,
});

// Bind the operator's review to the exact scenario, independent of JSON key
// order. This change detector does not authenticate or authorize the reviewer.
function idFor(input, model) {
  const ordered = Object.keys(input).sort().map(key => [key, input[key]]);
  return createHash('sha256').update(JSON.stringify([model, ordered])).digest('hex');
}

export function scenarioId(input, opening) {
  const scenario = validateScenario(input);
  const { minimumPaidServiceDays, otherUnsettledItems } = validateOpening(opening);
  return minimumPaidServiceDays === null && otherUnsettledItems === null ? idFor(scenario, 'household-plan-11') :
    idFor({ ...scenario, minimumPaidServiceDays, otherUnsettledItems }, 'household-plan-opening-2');
}

export function freeScenarioId(input) {
  return idFor(validateFreeScenario(input), 'free-household-launch-3');
}

function recent(value, today) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value) return false;
  const days = (Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - stamp) / 86400000;
  return days >= 0 && days <= 30;
}

function reviewIssues(evidence, template, id, now) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) ||
      Object.keys(evidence).some(k => !Object.hasOwn(template, k))) {
    throw new Error('Supply only the fields in the private review example.');
  }
  const blockers = [];
  for (const key of Object.keys(template).filter(k => k !== 'reviewedScenario')) {
    if (!Object.hasOwn(evidence, key) || !recent(evidence[key], now)) blockers.push(key);
  }
  if (!Object.hasOwn(evidence, 'reviewedScenario') || evidence.reviewedScenario !== id) {
    blockers.push('reviewedScenario');
  }
  return blockers;
}

export function checkEconomics(input, evidence, now = new Date(), opening) {
  const result = evaluate(input);
  const blockers = [...reviewIssues(evidence, reviewExample, scenarioId(input, opening), now), ...budgetIssues(input, result)];
  const capacity = connectionCapacity(input, opening);
  const openingBlockers = [...new Set([...blockers, ...openingCostIssues(input, capacity)])];
  return { economicsPass: blockers.length === 0, blockers,
    openingCostPass: openingBlockers.length === 0, openingBlockers, annualPriceWindow: annualPriceWindow(input),
    monthlyPriceWindow: monthlyPriceWindow(input), monthlyComparison: compareMonthlyPrice(input),
    bankRateCeilings: bankRateCeilings(input), affordableLoginLimit: affordableLoginLimit(input),
    pilotAllowance: pilotAllowance(input), cohortSensitivity: cohortSensitivity(input), connectionCapacity: capacity,
    replacementCapacity: replacementCapacity(input),
    ...(costIssues(input).length ? {} : result) };
}

// A passing research scenario cannot be reused for the shipped bundle.
// This financial screen never enables provider work or checkout.
export function checkConnectPilot(input, evidence, now = new Date(), opening) {
  const result = checkEconomics(input, evidence, now, opening);
  const blockers = [...result.openingBlockers];
  if (!matchesConnectPilot(input)) blockers.push('connect_offer_or_attempt_budget');
  return { connectCostPass: blockers.length === 0, blockers };
}

export function checkFreeLaunch(input, evidence, now = new Date()) {
  const { blockers: fundingIssues, ...result } = evaluateFreeLaunch(input);
  const blockers = [...reviewIssues(evidence, freeReviewExample, freeScenarioId(input), now), ...fundingIssues];
  return { freeLaunchPass: blockers.length === 0, blockers, ...result };
}
