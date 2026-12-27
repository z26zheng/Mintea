#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { reconcilePaidTerms, serviceMilliseconds } from './pricing/actuals-terms.mjs';
import { checkEconomics } from './pricing/decision.mjs';
import {
  connectOffers, connectPilot, connectPilotCode, matchesConnectPilot, monthlyComparisonOffer, coversObservedAcquisitionReserve, matchesOffer, observedCostIssues, observedMarginIssues,
} from './pricing/households.mjs';

const minimumMarginPct = 20n;
const maxCents = 1_000_000_000_000;
const secondsPerDay = 86_400;
const secondsPerHour = 3_600;
const maxHoursAheadOfUtc = 14;
const maxHoursBehindUtc = 12;
const cadenceMonths = { monthly: 1, annual: 12 };
const cadenceNames = Object.keys(cadenceMonths);
const cadenceFields = ['households', 'grossCents', 'terms'];
const termFields = ['termSeconds', 'serviceSeconds'];
// Plan codes identify fixed terms. An analysis-only offer stays outside the
// proposal and is ineligible for the combined rollout check.
const plans = new Map(connectOffers.map(({ code, terms }) => [code, terms]));
const comparisonPlan = monthlyComparisonOffer.code;
plans.set(comparisonPlan, monthlyComparisonOffer.terms);
plans.set(connectPilotCode, connectPilot);
const costs = [
  'storeFeesCents', 'lossesCents', 'providerCents', 'acquisitionCents', 'serviceCents', 'overheadCents',
];
const coreCosts = ['storeFeesCents', 'providerCents', 'serviceCents', 'overheadCents'];
const totals = ['households', 'payingHouseholds', 'grossCents', ...costs];
const required = ['period', 'plan', 'reconciledOn', 'revenueByCadence', ...totals];
const cashFields = ['receivedCents', 'paidCents'];
const cashDayFields = ['day', ...cashFields];
const providerFields = ['billedLogins', 'billedCalls', 'bankCents'];
const serviceCohortFields = ['freeCents', 'paidCents'];
const usage = 'Use --example or provide private JSON on standard input with --report, --check or --check-rollout.';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasFields = (value, keys, optional = []) => record(value) &&
  keys.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => keys.includes(key) || optional.includes(key));
const count = value => Number.isSafeInteger(value) && value >= 0;
const positiveCount = value => count(value) && value > 0;
const cents = value => count(value) && value <= maxCents;
const validPlan = value => value === null || plans.has(value);

function cadencePriceCents(offer, cadence) {
  return BigInt(Math.round(offer[cadence + 'Usd'] * 100));
}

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

function validTerms(terms, providerEvidence) {
  const positiveTime = value => positiveCount(value) ||
    (providerEvidence && typeof value === 'number' && value > 0 &&
      Number.isSafeInteger(Math.round(value * 1000)) && Math.round(value * 1000) / 1000 === value);
  return Array.isArray(terms) && terms.every(term => hasFields(term, termFields) &&
    positiveTime(term.termSeconds) && positiveTime(term.serviceSeconds)) &&
    new Set(terms.map(term => term.termSeconds)).size === terms.length;
}

function validCash(cash, period) {
  if (!hasFields(cash, cashFields, ['daily']) ||
      !cashFields.every(key => cash[key] === null || cents(cash[key]))) return false;
  if (cash.daily == null) return true;
  const days = Number(secondsInMonth(period)) / secondsPerDay;
  if (!Array.isArray(cash.daily) || cash.daily.length > days) return false;
  let last = 0;
  const totals = { receivedCents: 0, paidCents: 0 };
  for (const row of cash.daily) {
    if (!hasFields(row, cashDayFields) || !positiveCount(row.day) || row.day <= last || row.day > days ||
        !cashFields.every(key => cents(row[key]))) return false;
    last = row.day;
    for (const key of cashFields) totals[key] += row[key];
  }
  return cashFields.every(key => cash[key] === totals[key]);
}

function checkMonthShape(month) {
  if (!hasFields(month, required, ['creditsCents', 'cash', 'providerUsage', 'paidStarts', 'serviceByCohort', 'termEvidence'])) {
    throw new Error('Use the monthly fields in the example.');
  }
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
  if (Object.hasOwn(month, 'paidStarts') && month.paidStarts !== null && (!count(month.paidStarts) ||
      (payingHouseholds !== null && month.paidStarts > payingHouseholds))) {
    throw new Error('Enter a count of paid starts within the paying household count, or null while preparing.');
  }
  if (['grossCents', ...costs].some(key => month[key] !== null && !cents(month[key]))) {
    throw new Error('Use nonnegative whole USD cents for revenue and each cost, or null while preparing.');
  }
  if (Object.hasOwn(month, 'serviceByCohort')) {
    const service = month.serviceByCohort;
    if (!hasFields(service, serviceCohortFields) ||
        !serviceCohortFields.every(key => service[key] === null || cents(service[key]))) {
      throw new Error('Enter free and paid service costs in nonnegative whole USD cents or null while preparing.');
    }
    const { freeCents, paidCents } = service;
    if (month.serviceCents !== null && (freeCents ?? 0) + (paidCents ?? 0) > month.serviceCents) {
      throw new Error('Allocated service costs cannot exceed the monthly service total.');
    }
    if ((freeCents > 0 && households !== null && households === payingHouseholds) ||
        (paidCents > 0 && payingHouseholds === 0)) {
      throw new Error('Use zero service costs for a confirmed empty cohort, or null while preparing.');
    }
  }
  if (!hasFields(month.revenueByCadence, cadenceNames) || cadenceNames.some(name => {
    const cadence = month.revenueByCadence[name];
    return !hasFields(cadence, cadenceFields) ||
      (cadence.households !== null && !count(cadence.households)) ||
      (cadence.grossCents !== null && !cents(cadence.grossCents)) ||
      (cadence.terms !== null && !validTerms(cadence.terms, month.termEvidence != null));
  })) {
    throw new Error('Provide monthly and annual household counts, recognized cents and distinct term durations with service seconds, or null totals while preparing.');
  }
  if (Object.hasOwn(month, 'creditsCents') && !cents(month.creditsCents)) {
    throw new Error('Use nonnegative whole USD cents for credits, or omit the field.');
  }
  if (Object.hasOwn(month, 'providerUsage')) {
    const usage = month.providerUsage;
    if (!hasFields(usage, providerFields) || !providerFields.every(key =>
      usage[key] === null || (key === 'bankCents' ? cents(usage[key]) : count(usage[key]))) ||
      (month.providerCents !== null && usage.bankCents > month.providerCents)) {
      throw new Error('Enter whole billed login and call counts and a bank subtotal within provider costs, or null while preparing.');
    }
  }
  if (Object.hasOwn(month, 'cash') && !validCash(month.cash, month.period)) {
    throw new Error('Use whole USD cents for cash totals or null while preparing. Optional daily rows must be in date order and reconcile to the totals.');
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

// At month end a billing anchor may have been clamped to the last available
// date. Let the next term recover that anchor when its month has room.
function possibleTermService(period, termMonths) {
  const monthStart = new Date(period + '-01T00:00:00Z');
  const monthEnd = new Date(monthStart);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1);
  const start = new Date(monthStart);
  start.setUTCMonth(start.getUTCMonth() - termMonths, 0);
  const dayMs = secondsPerDay * 1000;
  const hourMs = secondsPerHour * 1000;
  const coverage = new Map();
  for (; start <= monthEnd; start.setUTCDate(start.getUTCDate() + 1)) {
    const startMonthEnd = new Date(start);
    startMonthEnd.setUTCMonth(start.getUTCMonth() + 1, 0);
    const startDay = start.getUTCDate();
    const lastAnchor = startDay === startMonthEnd.getUTCDate() ? 31 : startDay;
    const end = new Date(start);
    end.setUTCMonth(start.getUTCMonth() + termMonths + 1, 0);
    const endMonthLastDay = end.getUTCDate();
    for (let anchor = startDay; anchor <= lastAnchor; anchor++) {
      end.setUTCDate(Math.min(anchor, endMonthLastDay));
      // A local billing date can start at UTC+14 or end at UTC−12.
      // Bound both ends at the actual offset limits. Padding to whole UTC
      // days would allow extra service before or after a term can be active.
      const first = Math.max(monthStart.getTime(), start.getTime() - maxHoursAheadOfUtc * hourMs);
      const last = Math.min(monthEnd.getTime(), end.getTime() + dayMs + maxHoursBehindUtc * hourMs);
      if (first >= last) continue;
      const duration = (end.getTime() - start.getTime()) / 1000;
      let window = coverage.get(duration);
      if (!window) {
        window = { first, last, repeats: false, priorEnds: new Map() };
        coverage.set(duration, window);
      }
      window.first = Math.min(window.first, first);
      window.last = Math.max(window.last, last);
      // UTC offsets can stretch the union of possible local dates beyond
      // one term. Extra service needs a renewal of the same duration at
      // the same billing anchor, as in July and August.
      if (window.priorEnds.get(anchor) === start.getTime()) window.repeats = true;
      window.priorEnds.set(anchor, end.getTime());
    }
  }
  return coverage;
}

function fitsCadenceWindows(period, { termMonths, terms, households }) {
  if (!terms.length) return true;
  const windows = [...possibleTermService(period, termMonths)].map(([duration, window]) => ({
    duration, ...window, serviceSeconds: 0n, terms: [],
  }));
  for (const { termSeconds, serviceSeconds } of terms) {
    const window = windows.find(({ duration }) => Math.abs(termSeconds - duration) <= secondsPerHour);
    if (!window) return false;
    window.serviceSeconds += BigInt(serviceSeconds);
    window.terms.push({ termSeconds, serviceSeconds });
  }

  // Service confined to an interval shares the household capacity in that
  // interval. Only the endpoints of windows with reported service can tighten
  // this bound. The duration mapping also groups daylight-time variants.
  const usedWindows = windows.filter(({ serviceSeconds }) => serviceSeconds > 0n);
  for (const window of usedWindows) {
    if (window.repeats) continue;
    // Count fractions of the precise paid term, even for mixed DST lengths.
    const { numerator, denominator } = catalogEarnings(window.terms, 1n);
    if (numerator > households * denominator) return false;
  }
  return usedWindows.every(({ first }) => usedWindows.every(({ last }) => {
    if (last <= first) return true;
    const service = usedWindows.reduce((seconds, window) => {
      return window.first >= first && window.last <= last ? seconds + window.serviceSeconds : seconds;
    }, 0n);
    return service <= households * BigInt((last - first) / 1000);
  }));
}

function catalogEarnings(terms, priceCents) {
  let numerator = 0n;
  let denominator = 1n;
  for (const term of terms) {
    const duration = serviceMilliseconds(term.termSeconds);
    numerator = numerator * duration + serviceMilliseconds(term.serviceSeconds) * denominator;
    denominator *= duration;
  }
  return { numerator: priceCents * numerator, denominator };
}

function grossCeiling({ households, priceCents, terms }, monthSeconds) {
  if (households === 0n) return 0n;
  const roundUp = (numerator, denominator) => (numerator + denominator - 1n) / denominator;
  const { numerator, denominator } = catalogEarnings(terms, priceCents);
  const shortest = terms.reduce((value, t) => value < BigInt(t.termSeconds) ? value : BigInt(t.termSeconds),
    BigInt(terms[0].termSeconds));
  // Round after summing all durations. Each household may round its own
  // cadence subtotal up, but can receive at most one month of service.
  const byService = roundUp(numerator, denominator) + households - 1n;
  const byHousehold = households * roundUp(priceCents * monthSeconds, shortest);
  return byService < byHousehold ? byService : byHousehold;
}

// A long month can otherwise mask a discount in a short month. Keep the
// observed fraction of sticker price by cadence. Never increase a price
// because of rounding or assign discounts from a cadence with no sales.
function realizedPrice(cadence, priceCents) {
  const { numerator, denominator } = catalogEarnings(cadence.terms, priceCents);
  const realized = BigInt(cadence.grossCents) * denominator;
  return realized < numerator ? { part: realized, whole: numerator } : { part: 1n, whole: 1n };
}

function secondsInMonth(period) {
  const lastDay = new Date(period + '-01T00:00:00Z');
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  return BigInt(lastDay.getUTCDate() * secondsPerDay);
}

function paidMilliseconds(month) {
  return cadenceNames.reduce((total, name) => month.revenueByCadence[name].terms
    .reduce((sum, term) => sum + serviceMilliseconds(term.serviceSeconds), total), 0n);
}

function checkRecognizedRevenue(month, offer, prefix, blockers, providerEvidence) {
  const monthSeconds = secondsInMonth(month.period);
  const monthMilliseconds = monthSeconds * 1000n;
  const minimumService = providerEvidence ? 1n : 1000n;
  const paying = BigInt(month.payingHouseholds);
  const cadences = cadenceNames.map(name => {
    const { households, terms, grossCents } = month.revenueByCadence[name];
    return {
      termMonths: cadenceMonths[name], priceCents: offer && cadencePriceCents(offer, name),
      terms, households: BigInt(households), grossCents: BigInt(grossCents),
      serviceMilliseconds: terms.reduce((sum, term) => sum + serviceMilliseconds(term.serviceSeconds), 0n),
    };
  });
  const [monthly, annual] = cadences;
  if (!providerEvidence && monthly.grossCents + annual.grossCents !== BigInt(month.grossCents)) {
    blockers.push(prefix + '_gross_cadence_mismatch');
  }
  const sharedHouseholds = monthly.households + annual.households - paying;
  if (sharedHouseholds < 0n || monthly.serviceMilliseconds + annual.serviceMilliseconds > paying * monthMilliseconds ||
      cadences.some(({ households, serviceMilliseconds: paid }) => households > paying ||
        paid < households * minimumService || paid > households * monthMilliseconds - sharedHouseholds * minimumService)) {
    blockers.push(prefix + '_inconsistent_cadence_service');
    return;
  }
  if (providerEvidence) return;
  if (cadences.some(cadence => !fitsCadenceWindows(month.period, cadence))) {
    blockers.push(prefix + '_invalid_cadence_term');
    return;
  }
  if (offer && cadences.some(cadence => cadence.grossCents > grossCeiling(cadence, monthSeconds))) {
    blockers.push(prefix + '_gross_above_plan_ceiling');
  }
}

function applyTermEvidence(month, termEvidence, prefix, blockers) {
  const offer = plans.get(month.plan);
  if (!offer) throw new Error('Select a confirmed offer before supplying paid-term evidence.');
  const proof = reconcilePaidTerms(termEvidence, month.period, Object.fromEntries(cadenceNames.map(name =>
    [name, cadencePriceCents(offer, name)])));
  let matches = month.payingHouseholds === proof.payingHouseholds;
  for (const name of cadenceNames) {
    const supplied = month.revenueByCadence[name];
    const verified = proof.cadences[name];
    const byDuration = new Map(verified.terms.map(term => [term.termSeconds, term.serviceSeconds]));
    matches &&= supplied.households === verified.households && supplied.grossCents === verified.grossCents &&
      (supplied.terms === null || (supplied.terms.length === byDuration.size &&
        supplied.terms.every(term => byDuration.get(term.termSeconds) === term.serviceSeconds)));
  }
  if (month.grossCents !== proof.cadences.monthly.grossCents + proof.cadences.annual.grossCents || !matches) {
    blockers.push(prefix + '_term_evidence_mismatch');
  }
  if (proof.paidCoverage && month.paidStarts != null && month.paidStarts !== proof.paidCoverage.starts) {
    blockers.push(prefix + '_paid_starts_mismatch');
  }
  // Only the reconciled aggregates are part of the report.
  return { ...month, revenueByCadence: proof.cadences,
    ...(proof.paidCoverage && { paidCoverage: proof.paidCoverage }) };
}

function summarizeMonth({ termEvidence, ...month }, position, rolloutPlan, today, blockers) {
  const prefix = 'month_' + position;
  if (termEvidence != null) month = applyTermEvidence(month, termEvidence, prefix, blockers);
  if (!month.reconciledOn || month.reconciledOn.slice(0, 7) <= month.period || month.reconciledOn > today) {
    blockers.push(prefix + '_unreconciled');
  }
  if (month.plan === null) blockers.push(prefix + '_plan_unconfirmed');
  else if (rolloutPlan !== null && month.plan !== rolloutPlan) blockers.push(prefix + '_plan_mismatch');
  const netCashMovementCents = month.cash && cashFields.every(key => month.cash[key] !== null) ?
    month.cash.receivedCents - month.cash.paidCents : null;
  if (totals.some(key => month[key] === null) ||
      cadenceNames.some(name => cadenceFields.some(key => month.revenueByCadence[name][key] === null))) {
    blockers.push(prefix + '_missing_totals');
    return {
      ...month, adoptionPct: null, paidServicePct: null, totalCostCents: null, operatingResultCents: null,
      operatingMarginPct: null, marginBeforeCreditsPct: null, netCashMovementCents,
    };
  }
  if (month.payingHouseholds === 0) blockers.push(prefix + '_zero_paying_households');
  if (coreCosts.some(key => month[key] === 0)) blockers.push(prefix + '_missing_core_cost');
  checkRecognizedRevenue(month, plans.get(month.plan), prefix, blockers, termEvidence != null);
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
    paidServicePct: percent(paidMilliseconds(month), BigInt(month.households) * secondsInMonth(month.period) * 1000n),
    totalCostCents: Number(totalCosts),
    operatingResultCents: Number(operatingResult),
    operatingMarginPct: percent(operatingResult, gross),
    marginBeforeCreditsPct: percent(resultBeforeCredits, gross),
    netCashMovementCents,
  };
}

export function evaluatePricingActuals(input, now = new Date()) {
  if (!hasFields(input, ['source', 'plan', 'months'], ['priorPayingHouseholds', 'priorClosingPayingHouseholds']) ||
      !['illustration', 'reconciled'].includes(input.source) ||
      !Array.isArray(input.months) || input.months.length > 2) {
    throw new Error('Use the example format with up to two months.');
  }
  if (!validPlan(input.plan)) throw new Error('Use a supported US Connect plan code or null for the review.');
  if (input.priorPayingHouseholds != null && !count(input.priorPayingHouseholds)) {
    throw new Error('Use a nonnegative whole previous paid household count or null while preparing.');
  }
  if (input.priorClosingPayingHouseholds != null && !count(input.priorClosingPayingHouseholds)) {
    throw new Error('Use a nonnegative whole prior month closing paid household count or null while preparing.');
  }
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
  const peakCashDrawCents = months.length && months.every(month => month.netCashMovementCents !== null) ?
    peakOperatingDraw(months) : null;
  return { actualsPass: blockers.length === 0, blockers, plan: input.plan,
    minimumMarginPct: Number(minimumMarginPct), expectedPeriods, peakCashDrawCents, months };
}

// Apply each observed rate to the planned population. Limit projected new
// sales, but never treat that cap as a release from existing obligations.
function checkObservedDemand(scenario, month, priorPaying, closingPaying, offer) {
  if (month.households > scenario.households || month.payingHouseholds > scenario.paying) {
    return ['capacity_exceeded'];
  }
  const subscribers = BigInt(month.payingHouseholds);
  const population = BigInt(month.households);
  const capacity = BigInt(scenario.paying);
  const projected = BigInt(scenario.households) * subscribers;
  const limited = projected > capacity * population;
  const served = limited ? capacity : (projected + population - 1n) / population;
  // The forecast uses ratios of these values. A shared millisecond unit
  // preserves the exact provider-paid fraction, including subsecond terms.
  const elapsed = name => month.revenueByCadence[name].terms
    .reduce((sum, term) => sum + serviceMilliseconds(term.serviceSeconds), 0n);
  const monthlySeconds = elapsed('monthly');
  const annualSeconds = elapsed('annual');
  const monthSeconds = secondsInMonth(month.period) * 1000n;
  const costs = observedCostIssues(scenario, month);
  // The first closed month can already be replacing an established cohort.
  // Give credit for growth only against a reconciled preceding headcount.
  const growth = priorPaying == null ? 0 : Math.max(0, closingPaying - priorPaying);
  if (month.paidStarts > 0 && priorPaying == null) costs.push('missing_prior_paying');
  if (month.paidStarts != null && month.paidStarts < growth) costs.push('starts_below_growth');
  const replacementStarts = priorPaying != null && month.paidStarts != null ?
    BigInt(Math.max(0, month.paidStarts - growth)) : 0n;
  if (replacementStarts > 0n && !coversObservedAcquisitionReserve(scenario, {
    replacementStarts, monthSeconds, paidSeconds: monthlySeconds + annualSeconds,
  })) costs.push('acquisition_reserve');
  const margins = observedMarginIssues(scenario, Number(served), {
    factor: limited ? capacity : BigInt(scenario.households),
    divisor: limited ? subscribers : population,
    monthSeconds, monthlySeconds, annualSeconds, replacementStarts,
    monthlyPrice: realizedPrice(month.revenueByCadence.monthly, cadencePriceCents(offer, 'monthly')),
    annualPrice: realizedPrice(month.revenueByCadence.annual, cadencePriceCents(offer, 'annual')),
    grossCents: BigInt(month.grossCents), storeFeesCents: BigInt(month.storeFeesCents),
    lossesCents: BigInt(month.lossesCents),
  });
  return [...costs, ...margins];
}

// Largest possible cash draw from a peak to a later trough. Receipts
// cannot fund an earlier payment. Within a day (or an undated month),
// payments may lead receipts, or follow them just before the next day.
// Keep both possibilities. Two months of whole cents fit in a safe integer.
function peakOperatingDraw(months) {
  let peak = 0;
  let trailing = 0;
  for (const { cash } of months) {
    for (const { paidCents, receivedCents } of cash.daily ?? [cash]) {
      peak = Math.max(peak, trailing + paidCents);
      trailing = Math.max(paidCents, trailing + paidCents - receivedCents);
    }
  }
  return peak;
}

function observedCashIssues(scenario, { months, peakCashDrawCents }) {
  const missing = months.flatMap(({ netCashMovementCents }, i) =>
    netCashMovementCents === null ? ['observed_month_' + (i + 1) + '_missing_cash_totals'] : []);
  if (missing.length) return missing;

  const fundedUnits = BigInt(Math.round(scenario.reserveBudgetUsd * 10000));
  return BigInt(peakCashDrawCents) * 100n > fundedUnits ? ['observed_cash_draw_exceeds_reserve'] : [];
}

// Re-evaluate the original inputs together. Neither two passing reports nor
// a plan name supplied alongside a forecast establishes matching terms.
export function checkPricingRollout(input, now = new Date()) {
  if (!hasFields(input, ['forecast', 'actuals']) || !hasFields(input.forecast, ['scenario', 'evidence'], ['opening'])) {
    throw new Error('Provide the original forecast and actuals inputs together.');
  }
  const { scenario, evidence, opening } = input.forecast;
  const forecast = checkEconomics(scenario, evidence, now, opening);
  const actuals = evaluatePricingActuals(input.actuals, now);
  const blockers = [...forecast.blockers.map(code => 'forecast_' + code), ...actuals.blockers.map(code => 'actuals_' + code)];
  const terms = plans.get(actuals.plan);
  const exactCoverage = actuals.plan === connectPilotCode;
  const { priorClosingPayingHouseholds } = input.actuals;
  if (exactCoverage) {
    for (const code of forecast.openingBlockers) {
      if (!forecast.blockers.includes(code)) blockers.push('forecast_' + code);
    }
    if (!matchesConnectPilot(scenario)) blockers.push('forecast_plan_mismatch');
    const months = [...input.actuals.months].sort((a, b) => a.period.localeCompare(b.period));
    for (const [index, month] of months.entries()) {
      const prefix = 'actuals_month_' + (index + 1);
      if (month.termEvidence == null) blockers.push(prefix + '_term_evidence_required');
      else if (!actuals.months[index].paidCoverage) blockers.push(prefix + '_paid_coverage_required');
    }
    const [older, newer] = actuals.months.map(month => month.paidCoverage);
    if (older && newer) {
      if (priorClosingPayingHouseholds == null) blockers.push('actuals_prior_closing_paying_required');
      else if (older.openingHouseholds !== priorClosingPayingHouseholds) blockers.push('actuals_month_1_opening_paying_mismatch');
      if (newer.openingHouseholds !== older.closingHouseholds) blockers.push('actuals_month_2_opening_paying_mismatch');
    }
  } else if (terms && !matchesOffer(scenario, terms)) {
    blockers.push('forecast_plan_mismatch');
  }
  if (actuals.plan === comparisonPlan) blockers.push('comparison_offer_analysis_only');
  if (blockers.length === 0) {
    for (const [i, month] of actuals.months.entries()) {
      const previous = actuals.months[i - 1];
      const priorPaying = exactCoverage ? previous?.paidCoverage.closingHouseholds ?? priorClosingPayingHouseholds :
        previous?.payingHouseholds ?? input.actuals.priorPayingHouseholds;
      const closingPaying = exactCoverage ? month.paidCoverage.closingHouseholds : month.payingHouseholds;
      blockers.push(...checkObservedDemand(scenario, month, priorPaying, closingPaying, terms)
        .map(code => 'observed_month_' + (i + 1) + '_' + code));
    }
    blockers.push(...observedCashIssues(scenario, actuals));
  }
  return { rolloutPass: blockers.length === 0, blockers };
}

function example(now = new Date()) {
  return {
    source: 'illustration',
    plan: null,
    priorPayingHouseholds: null,
    priorClosingPayingHouseholds: null,
    months: [2, 1].map(prior => ({
      period: utcMonth(now, prior), plan: null, reconciledOn: null, paidStarts: null,
      termEvidence: null,
      ...Object.fromEntries(totals.map(key => [key, null])),
      serviceByCohort: { freeCents: null, paidCents: null },
      cash: { receivedCents: null, paidCents: null, daily: null },
      providerUsage: Object.fromEntries(providerFields.map(key => [key, null])),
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
    if (size > 8 * 1024 * 1024) throw new Error('The input exceeds the 8 MiB limit.');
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
