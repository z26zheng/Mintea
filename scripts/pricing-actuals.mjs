#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { checkEconomics } from './pricing/decision.mjs';

const minimumMarginPct = 20n;
const maxCents = 1_000_000_000_000;
// These codes identify fixed offers. Changes to the simulator's defaults
// must not change the meaning of previously collected evidence.
const monthlyPriceCents = 499n;
const annualPriceCents = 4999n;
const secondsPerDay = 86_400n;
const cadenceTerms = {
  monthly: { priceCents: monthlyPriceCents, shortestTermSeconds: 28n * secondsPerDay },
  annual: { priceCents: annualPriceCents, shortestTermSeconds: 365n * secondsPerDay },
};
const cadenceNames = Object.keys(cadenceTerms);
const cadenceFields = ['households', 'serviceSeconds', 'grossCents'];
const plans = new Map([2, 3].map(logins => [
  'connect-us-' + monthlyPriceCents + '-' + annualPriceCents + '-' + logins + '-logins-2-calls',
  { monthlyUsd: Number(monthlyPriceCents) / 100, annualUsd: Number(annualPriceCents) / 100,
    includedItems: logins, monthlyBillableItemsCap: logins, includedCalls: 2, monthlyBillableCallsCap: 2 },
]));
const costs = [
  'storeFeesCents', 'lossesCents', 'providerCents', 'acquisitionCents', 'serviceCents', 'overheadCents',
];
const coreCosts = ['storeFeesCents', 'providerCents', 'serviceCents', 'overheadCents'];
const totals = ['households', 'payingHouseholds', 'grossCents', ...costs];
const required = ['period', 'plan', 'reconciledOn', 'revenueByCadence', ...totals];
const cashFields = ['receivedCents', 'paidCents'];
const usage = 'Use --example or provide private JSON on standard input with --report, --check or --check-rollout.';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, keys, optional = []) => record(value) &&
  keys.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => keys.includes(key) || optional.includes(key));
const count = value => Number.isSafeInteger(value) && value >= 0;
const cents = value => count(value) && value <= maxCents;
const validPlan = value => value === null || plans.has(value);

function utcMonth(now, prior) {
  const start = new Date(now);
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - prior);
  return start.toISOString().slice(0, 7);
}

function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
}

function checkMonthShape(month) {
  if (!hasFields(month, required, ['creditsCents', 'cash'])) throw new Error('Use the monthly fields in the example.');
  if (!validPlan(month.plan)) throw new Error('Use a supported US Connect plan code or null for each month.');
  if (typeof month.period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month.period)) {
    throw new Error('Use YYYY-MM for each UTC month.');
  }
  if (month.reconciledOn !== null && !calendarDate(month.reconciledOn)) {
    throw new Error('Use a valid UTC reconciliation date or null.');
  }
  const { households, payingHouseholds } = month;
  if ((households !== null && (!count(households) || households === 0)) ||
      (payingHouseholds !== null && (!count(payingHouseholds) || (households !== null && payingHouseholds > households)))) {
    throw new Error('Use a positive total household count and a paying count within that total, or null while preparing.');
  }
  if (['grossCents', ...costs].some(key => month[key] !== null && !cents(month[key]))) {
    throw new Error('Use nonnegative whole USD cents for revenue and each cost, or null while preparing.');
  }
  if (!hasFields(month.revenueByCadence, cadenceNames) || cadenceNames.some(name => {
    const cadence = month.revenueByCadence[name];
    return !hasFields(cadence, cadenceFields) ||
      (cadence.households !== null && !count(cadence.households)) ||
      (cadence.serviceSeconds !== null && !count(cadence.serviceSeconds)) ||
      (cadence.grossCents !== null && !cents(cadence.grossCents));
  })) {
    throw new Error('Provide the monthly and annual household counts, service seconds and recognized cents, or null totals while preparing.');
  }
  if (Object.hasOwn(month, 'creditsCents') && !cents(month.creditsCents)) {
    throw new Error('Use nonnegative whole USD cents for credits, or omit the field.');
  }
  if (Object.hasOwn(month, 'cash') && (!hasFields(month.cash, cashFields) ||
      !cashFields.every(key => cents(month.cash[key])))) {
    throw new Error('Supply both cash fields in nonnegative whole USD cents, or omit cash.');
  }
}

// Display percentages rounded down to 0.01 percentage points. Test the
// margin using the integer amounts so display precision cannot pass a month.
function percent(numerator, denominator) {
  if (denominator === 0n) return null;
  const scaled = numerator * 10000n;
  const rounded = scaled / denominator - (scaled < 0n && scaled % denominator !== 0n ? 1n : 0n);
  const absolute = rounded < 0n ? -rounded : rounded;
  return (rounded < 0n ? '-' : '') + absolute / 100n + '.' + String(absolute % 100n).padStart(2, '0');
}

function grossCeiling({ households, serviceSeconds, priceCents, shortestTermSeconds }, monthSeconds) {
  if (households === 0n) return 0n;
  const roundUp = seconds => (priceCents * seconds + shortestTermSeconds - 1n) / shortestTermSeconds;
  // Each household's cadence subtotal may round up by less than one cent.
  // Also enforce the largest possible whole-month subtotal per household.
  const byService = roundUp(serviceSeconds) + households - 1n;
  const byHousehold = households * roundUp(monthSeconds);
  return byService < byHousehold ? byService : byHousehold;
}

function checkRecognizedRevenue(month, prefix, blockers) {
  const lastDay = new Date(month.period + '-01T00:00:00Z');
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  const monthSeconds = BigInt(lastDay.getUTCDate()) * secondsPerDay;
  const paying = BigInt(month.payingHouseholds);
  const cadences = cadenceNames.map(name => {
    const { households, serviceSeconds, grossCents } = month.revenueByCadence[name];
    return {
      ...cadenceTerms[name],
      households: BigInt(households), serviceSeconds: BigInt(serviceSeconds), grossCents: BigInt(grossCents),
    };
  });
  const [monthly, annual] = cadences;
  if (monthly.grossCents + annual.grossCents !== BigInt(month.grossCents)) {
    blockers.push(prefix + '_gross_cadence_mismatch');
  }
  if (monthly.households + annual.households < paying || monthly.serviceSeconds + annual.serviceSeconds > paying * monthSeconds ||
      cadences.some(({ households, serviceSeconds }) => households > paying ||
        serviceSeconds < households || serviceSeconds > households * monthSeconds)) {
    blockers.push(prefix + '_inconsistent_cadence_service');
    return;
  }
  if (cadences.some(cadence => cadence.grossCents > grossCeiling(cadence, monthSeconds))) {
    blockers.push(prefix + '_gross_above_plan_ceiling');
  }
}

function summarizeMonth(month, position, rolloutPlan, today, blockers) {
  const prefix = 'month_' + position;
  if (!month.reconciledOn || month.reconciledOn.slice(0, 7) <= month.period || month.reconciledOn > today) {
    blockers.push(prefix + '_unreconciled');
  }
  if (month.plan === null) blockers.push(prefix + '_plan_unconfirmed');
  else if (rolloutPlan !== null && month.plan !== rolloutPlan) blockers.push(prefix + '_plan_mismatch');
  const netCashMovementCents = month.cash ? month.cash.receivedCents - month.cash.paidCents : null;
  if (totals.some(key => month[key] === null) ||
      cadenceNames.some(name => cadenceFields.some(key => month.revenueByCadence[name][key] === null))) {
    blockers.push(prefix + '_missing_totals');
    return {
      ...month, adoptionPct: null, totalCostCents: null, operatingResultCents: null,
      operatingMarginPct: null, marginBeforeCreditsPct: null, netCashMovementCents,
    };
  }
  if (month.payingHouseholds === 0) blockers.push(prefix + '_zero_paying_households');
  if (coreCosts.some(key => month[key] === 0)) blockers.push(prefix + '_missing_core_cost');
  checkRecognizedRevenue(month, prefix, blockers);
  const costBeforeCredits = costs.reduce((sum, key) => sum + BigInt(month[key]), 0n);
  const totalCosts = costBeforeCredits - BigInt(month.creditsCents ?? 0);
  const gross = BigInt(month.grossCents);
  const operatingResult = gross - totalCosts;
  const resultBeforeCredits = gross - costBeforeCredits;
  if (gross === 0n) blockers.push(prefix + '_zero_gross');
  else if (resultBeforeCredits * 100n < gross * minimumMarginPct) blockers.push(prefix + '_below_margin');
  return {
    ...month,
    adoptionPct: percent(BigInt(month.payingHouseholds), BigInt(month.households)),
    totalCostCents: Number(totalCosts),
    operatingResultCents: Number(operatingResult),
    operatingMarginPct: percent(operatingResult, gross),
    marginBeforeCreditsPct: percent(resultBeforeCredits, gross),
    netCashMovementCents,
  };
}

export function evaluatePricingActuals(input, now = new Date()) {
  if (!hasFields(input, ['source', 'plan', 'months']) || !['illustration', 'reconciled'].includes(input.source) ||
      !Array.isArray(input.months) || input.months.length > 2) {
    throw new Error('Use the example format with up to two months.');
  }
  if (!validPlan(input.plan)) throw new Error('Use a supported US Connect plan code or null for the rollout.');
  const expectedPeriods = [utcMonth(now, 2), utcMonth(now, 1)];
  const today = now.toISOString().slice(0, 10);
  for (const month of input.months) checkMonthShape(month);
  const ordered = [...input.months].sort((a, b) => a.period.localeCompare(b.period));
  const blockers = [];
  if (input.source === 'illustration') blockers.push('illustrative_data');
  if (input.plan === null) blockers.push('plan_unconfirmed');
  if (ordered.length !== 2) blockers.push('two_months_required');
  else if (ordered[0].period === ordered[1].period) blockers.push('duplicate_periods');
  else if (ordered.some((month, index) => month.period !== expectedPeriods[index])) blockers.push('latest_closed_periods_required');
  const months = ordered.map((month, index) => summarizeMonth(month, index + 1, input.plan, today, blockers));
  return { actualsPass: blockers.length === 0, blockers, plan: input.plan,
    minimumMarginPct: Number(minimumMarginPct), expectedPeriods, months };
}

// Re-evaluate the original inputs together. Neither two passing reports nor
// a plan name supplied alongside a forecast establishes matching terms.
export function checkPricingRollout(input, now = new Date()) {
  if (!hasFields(input, ['forecast', 'actuals']) || !hasFields(input.forecast, ['scenario', 'evidence'])) {
    throw new Error('Provide the original forecast and actuals inputs together.');
  }
  const { scenario, evidence } = input.forecast;
  const forecast = checkEconomics(scenario, evidence, now);
  const actuals = evaluatePricingActuals(input.actuals, now);
  const blockers = [...forecast.blockers.map(code => 'forecast_' + code), ...actuals.blockers.map(code => 'actuals_' + code)];
  const terms = plans.get(actuals.plan);
  if (terms && !Object.entries(terms).every(([key, value]) => scenario[key] === value)) {
    blockers.push('forecast_plan_mismatch');
  }
  return { rolloutPass: blockers.length === 0, blockers };
}

function example(now = new Date()) {
  return {
    source: 'illustration',
    plan: null,
    months: [2, 1].map(prior => ({
      period: utcMonth(now, prior), plan: null, reconciledOn: null,
      ...Object.fromEntries(totals.map(key => [key, null])),
      revenueByCadence: Object.fromEntries(cadenceNames.map(name => [name,
        Object.fromEntries(cadenceFields.map(key => [key, null])),
      ])),
    })),
  };
}

async function privateInput() {
  if (process.stdin.isTTY) throw new Error(usage);
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.byteLength;
    if (size > 16384) throw new Error('The input exceeds the 16 KiB limit.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Use valid JSON in the example format.');
  }
}

async function main() {
  const [mode] = process.argv.slice(2);
  if (process.argv.length !== 3 || !['--example', '--report', '--check', '--check-rollout'].includes(mode)) throw new Error(usage);
  if (mode === '--example') {
    console.log(JSON.stringify(example(), null, 2));
    return;
  }
  const input = await privateInput();
  if (mode === '--check-rollout') {
    const review = checkPricingRollout(input);
    console.log(JSON.stringify(review, null, 2));
    process.exitCode = review.rolloutPass ? 0 : 1;
    return;
  }
  const result = evaluatePricingActuals(input);
  const { actualsPass, blockers } = result;
  console.log(JSON.stringify(mode === '--check' ? { actualsPass, blockers } : result, null, 2));
  process.exitCode = actualsPass ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
