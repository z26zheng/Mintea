// USD, one calendar month, one subscription per household. No customer records.
// The public example is invented. Keep contract prices and observed cohorts private.
// These floors are release criteria. Scenario inputs can raise the expected
// margin target but cannot reduce the protection against heavy use.
export const stressPolicy = Object.freeze({ marginPct: 5, retainedMonths: 12 });

// A reviewed offer fixes both consumer promises and provider billing limits.
// Keep these independent of mutable scenario defaults and order them from
// most to least generous for the pilot recommendation.
export const connectOffers = Object.freeze([[3, 2], [2, 2], [2, 1]].map(([logins, calls]) =>
  Object.freeze({
    code: 'connect-us-499-4999-' + logins + '-logins-' + calls + (calls === 1 ? '-call' : '-calls'),
    terms: Object.freeze({ monthlyUsd: 4.99, annualUsd: 49.99, includedItems: logins,
      monthlyBillableItemsCap: logins, includedCalls: calls, monthlyBillableCallsCap: calls }),
  })));

export function matchesOffer(input, terms) {
  return Object.entries(terms).every(([key, value]) => input[key] === value);
}

export const proposal = Object.freeze({ ...connectOffers.at(-1).terms, minimumMarginPct: 20 });

// Price research only. Keep the terms fixed and outside the list of pilot
// offers so a comparison cannot change recommendations or unlock rollout.
export const monthlyComparisonOffer = Object.freeze({
  code: 'connect-us-449-4999-2-logins-1-call-comparison-v1',
  terms: Object.freeze({ monthlyUsd: 4.49, annualUsd: 49.99, includedItems: 2,
    monthlyBillableItemsCap: 2, includedCalls: 1, monthlyBillableCallsCap: 1 }),
});

export const example = Object.freeze({
  households: 10000, paying: 1000, ...proposal,
  annualPct: 70, iosMonthlyPct: 60, iosAnnualPct: 60, iosFeePct: 30, androidFeePct: 15,
  lossesPct: 3, worstLossesPct: 3,
  avgItems: 2, avgCalls: 0.5, itemUsd: 0.40, callUsd: 0.08,
  legacyItems: 0, unsettledItemCap: 0, extraCalls: 0, minimumUsd: 0, itemMinimumUsd: 0, callMinimumUsd: 0, otherProviderUsd: 0,
  freeServiceUsd: 0.04, paidServiceUsd: 0.15, extraSupportUsd: 0, acquisitionUsd: 4,
  monthlyReplacementPct: 0, additionalPaidStarts: 0,
  retainedMonths: 20, fixedUsd: 600, pendingCostsUsd: 0, extraBankInvoices: 0, otherProviderAdvanceUsd: 0,
  reserveBudgetUsd: 0, payoutLagMonths: 2,
});

export const freeExample = Object.freeze({
  households: example.households,
  legacyItems: 0, pendingItems: 0, newItemsCap: 0, monthlyCallCap: 0,
  itemUsd: example.itemUsd, callUsd: example.callUsd, minimumUsd: 0, itemMinimumUsd: 0, callMinimumUsd: 0, otherProviderUsd: 0,
  freeServiceUsd: example.freeServiceUsd, fixedUsd: example.fixedUsd,
  pendingCostsUsd: 0, extraBankInvoices: 0, otherProviderAdvanceUsd: 0, reserveBudgetUsd: 0,
});

export const freeBankLimitsExample = Object.freeze({ remainingItemCapacity: null, dispatchUnitsCap: null });
export const openingExample = Object.freeze({ minimumPaidServiceDays: null, otherUnsettledItems: null });

const integerRanges = {
  minimumPaidServiceDays: [0, 28],
  households: [1, 100000000], paying: [0, 100000000], legacyItems: [0, 1000000000], extraCalls: [0, 1000000000],
  includedItems: [1, 100], monthlyBillableItemsCap: [1, 1000], includedCalls: [0, 1000], retainedMonths: [1, 240],
  monthlyBillableCallsCap: [0, 100000], payoutLagMonths: [0, 24], extraBankInvoices: [0, 1000],
  additionalPaidStarts: [0, 1000000000],
  checksPerPack: [1, 1000], extraAttemptsPerPack: [0, 100000], outstandingPacks: [0, 1000000000],
  unsettledItemCap: [0, 100000000000],
  pendingItems: [0, 1000000000], newItemsCap: [0, 1000000000], monthlyCallCap: [0, 1000000000],
};
const percentFields = ['annualPct', 'iosMonthlyPct', 'iosAnnualPct', 'iosFeePct', 'androidFeePct',
  'lossesPct', 'worstLossesPct', 'minimumMarginPct', 'monthlyReplacementPct', 'monthlyWebPct', 'annualWebPct', 'packFeePct'];
const ticketFields = ['monthlyUsd', 'annualUsd', 'webMonthlyUsd', 'webAnnualUsd', 'packUsd'];
const inputError = (message, fields) => Object.assign(new Error(message), { fields });

// Keep the controls and command-line validation on the same bounds.
const fieldSpec = key => {
  const percentage = percentFields.includes(key);
  const ticket = ticketFields.includes(key);
  const precision = integerRanges[key] ? 0 : percentage || ticket ? 2 : 4;
  const [min, max] = integerRanges[key] ?? [ticket ? 0.01 : 0,
    key === 'minimumMarginPct' ? 99.99 : percentage ? 100 : 1000000000];
  return { min, max, precision };
};

function validateField(key, value, specKey = key) {
  const { min, max, precision } = fieldSpec(specKey);
  if (!Number.isFinite(value) || value < min || value > max || Number(value.toFixed(precision)) !== value) {
    throw inputError(`Check ${key}. Use a number from ${min} to ${max} with up to ${precision} decimal places.`, [key]);
  }
}

// Reject blanks, imprecise inputs and unknown fields. No customer or contract
// identifiers are accepted. Arithmetic stays exact through the release decision.
function validateFields(input, template, name) {
  const expected = Object.keys(template);
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      expected.length !== Object.keys(input).length || !expected.every(k => Object.hasOwn(input, k))) {
    throw new Error(`Use exactly the fields in the ${name} example.`);
  }
  for (const key of expected) validateField(key, input[key]);
  if (input.minimumUsd && (input.itemMinimumUsd || input.callMinimumUsd)) {
    throw inputError('Use a shared provider minimum or separate login and call minimums. Enter additive fees separately.',
      ['minimumUsd', 'itemMinimumUsd', 'callMinimumUsd']);
  }
}

export function validateScenario(input) {
  if (Object.hasOwn(input ?? {}, 'includedItems') && !Object.hasOwn(input, 'monthlyBillableItemsCap')) {
    throw inputError('Enter monthlyBillableItemsCap, the most bank logins billed in one month per paying household, including replacements.',
      ['monthlyBillableItemsCap']);
  }
  if (Object.hasOwn(input ?? {}, 'includedCalls') && !Object.hasOwn(input, 'monthlyBillableCallsCap')) {
    throw inputError('Enter monthlyBillableCallsCap, the most calls billed per paying household in a provider month.',
      ['monthlyBillableCallsCap']);
  }
  if (Object.hasOwn(input ?? {}, 'includedItems') && !Object.hasOwn(input, 'unsettledItemCap')) {
    throw inputError('Enter unsettledItemCap for possible extra bank charges across the entire paid service.',
      ['unsettledItemCap']);
  }
  if (Object.hasOwn(input ?? {}, 'additionalPaidStarts') && !Object.hasOwn(input, 'monthlyReplacementPct')) {
    throw inputError('Enter monthlyReplacementPct, the share of paying households replaced each month. Review the full reserve separately.',
      ['monthlyReplacementPct']);
  }
  validateFields(input, example, 'pricing');
  if (input.paying > input.households) {
    throw inputError('Paying households cannot exceed all households.', ['paying', 'households']);
  }
  if (input.monthlyBillableItemsCap < input.includedItems) {
    throw inputError('The monthly billed login ceiling must cover all included simultaneous logins.', ['monthlyBillableItemsCap', 'includedItems']);
  }
  if (input.avgItems > input.monthlyBillableItemsCap) {
    throw inputError('Average billed logins cannot exceed the monthly billed login ceiling.', ['avgItems', 'monthlyBillableItemsCap']);
  }
  if (input.monthlyBillableCallsCap < input.includedCalls) {
    throw inputError('The billed call ceiling must cover every included live call.', ['monthlyBillableCallsCap', 'includedCalls']);
  }
  if (input.avgCalls > input.monthlyBillableCallsCap) {
    throw inputError('Average paid calls cannot exceed the billed call ceiling.', ['avgCalls', 'monthlyBillableCallsCap']);
  }
  const deductions = input.lossesPct >= input.worstLossesPct ? 'lossesPct' : 'worstLossesPct';
  if (max(pct(input.iosFeePct), pct(input.androidFeePct)) + pct(input[deductions]) >= basis) {
    const fee = input.iosFeePct >= input.androidFeePct ? 'iosFeePct' : 'androidFeePct';
    throw inputError('The highest store fee plus reserves and losses must be below 100%.', [fee, deductions]);
  }
  return input;
}

export function validateFreeScenario(input) {
  validateFields(input, freeExample, 'free-launch');
  return input;
}

export function validateOpening(input = openingExample) {
  const fields = Object.keys(openingExample);
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== fields.length || !fields.every(key => Object.hasOwn(input, key))) {
    throw new Error('Use the two fields in the opening example.');
  }
  if (input.minimumPaidServiceDays !== null) validateField('minimumPaidServiceDays', input.minimumPaidServiceDays);
  if (input.otherUnsettledItems !== null) validateField('otherUnsettledItems', input.otherUnsettledItems, 'unsettledItemCap');
  return input;
}

const basis = 10000n;
const pct = value => BigInt(Math.round(value * 100));
const units = value => BigInt(Math.round(value * 10000));
const max = (a, b) => a > b ? a : b;
const min = (a, b) => a < b ? a : b;
const ceil = (a, b) => (a + b - 1n) / b;

// A shared minimum absorbs both products. A product-specific minimum
// applies only to its own usage. Keep the same formula for both launches.
function billing(input, dollars) {
  const shared = dollars(input.minimumUsd);
  const items = dollars(input.itemMinimumUsd);
  const calls = dollars(input.callMinimumUsd);
  return {
    shared, items, calls,
    bill: (linked, refreshed) => max(shared, max(items, linked) + max(calls, refreshed)),
  };
}

export function evaluateFreeLaunch(input) {
  validateFreeScenario(input);
  const billableItems = input.legacyItems + input.pendingItems + input.newItemsCap;
  const exposure = { billableItems, monthlyCallCap: input.monthlyCallCap };
  const blockers = [];
  if (!input.freeServiceUsd || !input.fixedUsd) blockers.push('missing_operating_cost');
  if ((billableItems > 0 && !input.itemUsd) || (input.monthlyCallCap > 0 && !input.callUsd)) {
    blockers.push('missing_unit_cost');
  }
  if (blockers.length) return { ...exposure, reserveCovered: null, fundedMonths: null,
    maxFundedHouseholds: null, reserveCoversFixedObligations: null, blockers };

  const itemCost = BigInt(billableItems) * units(input.itemUsd);
  const callCost = BigInt(input.monthlyCallCap) * units(input.callUsd);
  const bank = billing(input, units).bill(itemCost, callCost);
  const householdCost = units(input.freeServiceUsd);
  const service = BigInt(input.households) * householdCost;
  const fixed = units(input.fixedUsd) + units(input.otherProviderUsd);
  const monthly = bank + service + fixed;
  const pending = units(input.pendingCostsUsd);
  const advances = bank * BigInt(input.extraBankInvoices) + units(input.otherProviderAdvanceUsd);
  const reserve = units(input.reserveBudgetUsd);
  const fixedObligations = 3n * (bank + fixed) + pending + advances;
  const required = fixedObligations + 3n * service;
  const availableForHouseholds = reserve - fixedObligations;
  const display = amount => Number(amount) / Number(basis);
  if (reserve < required) blockers.push('free_launch_reserve');
  return {
    ...exposure,
    itemUsd: display(itemCost), callUsd: display(callCost), minimumTopUpUsd: display(bank - itemCost - callCost),
    bankUsd: display(bank), serviceUsd: display(service), fixedUsd: display(fixed), monthlyCostUsd: display(monthly),
    pendingCostsUsd: display(pending), providerAdvancesUsd: display(advances), launchReserveUsd: display(required),
    shortfallUsd: display(max(0n, required - reserve)), reserveCovered: reserve >= required,
    fundedMonths: Number(max(0n, reserve - pending - advances) / monthly),
    maxFundedHouseholds: Number(max(0n, availableForHouseholds) / (3n * householdCost)),
    reserveCoversFixedObligations: availableForHouseholds >= 0n, blockers,
  };
}

export function evaluateFreeBankCapacity(input, limits = freeBankLimitsExample) {
  validateFreeScenario(input);
  const limitFields = Object.keys(freeBankLimitsExample);
  if (!limits || Object.keys(limits).length !== limitFields.length ||
      !limitFields.every(key => Object.hasOwn(limits, key))) {
    throw new Error('Use exactly the fields in the free bank limits example.');
  }
  const capLimit = fieldSpec('newItemsCap').max;
  for (const key of limitFields) {
    const value = limits[key];
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > capLimit)) {
      throw inputError(`Check ${key}. Use a whole number from 0 to ${capLimit}, or leave it unspecified.`, [key]);
    }
  }
  const at = newItemsCap => evaluateFreeLaunch({ ...input, newItemsCap });
  const noNewItems = at(0);
  const result = {
    households: input.households, reserveBudgetUsd: input.reserveBudgetUsd,
    enteredNewItemsCap: input.newItemsCap, limits,
    baseline: {
      reserveCovered: noNewItems.reserveCovered, monthlyCostUsd: noNewItems.monthlyCostUsd ?? null,
      launchReserveUsd: noNewItems.launchReserveUsd ?? null, shortfallUsd: noNewItems.shortfallUsd ?? null,
    },
    financial: null, withinEnteredLimits: null, blockers: [...noNewItems.blockers],
  };
  if (!noNewItems.reserveCovered) return result;
  // Zero is valid for a plan with no Items, but does not price any expansion.
  if (!input.itemUsd) {
    result.blockers.push('missing_item_rate');
    return result;
  }
  // Bank billing is nondecreasing across Item counts, including when usage
  // starts below a minimum. Compare using the launch model's exact cash test.
  let funded = 0;
  let upper = capLimit;
  while (funded < upper) {
    const candidate = Math.ceil((funded + upper) / 2);
    if (at(candidate).reserveCovered) funded = candidate;
    else upper = candidate - 1;
  }
  const estimate = newItemsCap => {
    const { monthlyCostUsd, launchReserveUsd } = at(newItemsCap);
    return { newItemsCap, monthlyCostUsd, launchReserveUsd };
  };
  result.financial = estimate(funded);
  const { remainingItemCapacity, dispatchUnitsCap } = limits;
  if (remainingItemCapacity !== null && dispatchUnitsCap !== null) {
    const cap = Math.min(funded, remainingItemCapacity, dispatchUnitsCap);
    // A fresh Link and its exchange use separate lifetime units. Existing
    // pending work, interruptions and household caps can leave fewer pairs.
    result.withinEnteredLimits = { ...estimate(cap), dispatchUnitsAboveCap: dispatchUnitsCap - cap,
      maxFreshPairs: Math.floor(cap / 2) };
  }
  return result;
}

// Revenue must cover every applicable linear combination of fees and
// minimums. This also handles zero contribution and unreachable targets.
function payingRequired(total, afterCostsAt, minimumCount) {
  const atZero = afterCostsAt(0n);
  const atOne = afterCostsAt(1n);
  let needed = minimumCount;
  for (let i = 0; i < atZero.length; i++) {
    if (atZero[i] >= 0n) continue;
    const step = atOne[i] - atZero[i];
    if (step <= 0n) return null;
    needed = max(needed, ceil(-atZero[i], step));
  }
  if (needed > total || afterCostsAt(needed).some(v => v < 0n)) return null;
  return Number(needed);
}

function scenario(input, options) {
  return scenarioModel(input, options).result;
}

// Each weight has three factors: billing cadence, store or web, then
// Apple or Play within the stores. Keep the full weight until display.
const channelWeight = basis ** 3n;

function routeAcquisitionCash(paid, webPayers, periods, store, web) {
  const storePayers = paid - webPayers;
  const storeReplacements = ceil(storePayers * periods * store.replacementRate, basis);
  const webReplacements = ceil(webPayers * periods * web.replacementRate, basis);
  return {
    replacementStarts: storeReplacements + webReplacements,
    acquisitionCash: (storePayers + storeReplacements) * store.startCost +
      (webPayers + webReplacements) * web.startCost,
  };
}

function maximumRouteCash(paid, periods, storeRate, webRate, cashAt) {
  const gcd = (a, b) => {
    while (b > 0n) [a, b] = [b, a % b];
    return a;
  };
  // The replacement roundings repeat at this interval. Between allocations
  // with the same remainder, acquired starts change linearly and operating
  // cash is the higher of two linear costs. Only check the ends of each run.
  const interval = basis / gcd(gcd(basis, periods * storeRate), periods * webRate);
  let required = max(cashAt(0n), cashAt(paid));
  const lastMixed = paid - 1n;
  for (let first = 1n; first <= min(lastMixed, interval); first++) {
    const last = first + (lastMixed - first) / interval * interval;
    required = max(required, cashAt(first));
    if (last !== first) required = max(required, cashAt(last));
  }
  return required;
}

function blendedBilling(input, web, { fullUse, cadence, annual, monthlyTicket, annualTicket,
  monthlyWebTicket, annualWebTicket, monthlyWebFee, annualWebFee }) {
  const appleFee = pct(input.iosFeePct);
  const playFee = pct(input.androidFeePct);
  const worstFee = max(appleFee, playFee);
  const termShare = (term, expected) => cadence ? (cadence === term ? basis : 0n) : expected;
  const terms = [
    {
      cadence: 'monthly', share: termShare('monthly', basis - annual), ios: pct(input.iosMonthlyPct),
      web: pct(web.mix.monthlyWebPct), storeTicket: monthlyTicket, webTicket: monthlyWebTicket, webFee: monthlyWebFee,
    },
    {
      cadence: 'annual', share: termShare('annual', annual), ios: pct(input.iosAnnualPct),
      web: pct(web.mix.annualWebPct), storeTicket: annualTicket, webTicket: annualWebTicket, webFee: annualWebFee,
    },
  ];
  return terms.flatMap(term => {
    const storeShare = basis - term.web;
    const slices = [
      ['apple', storeShare * term.ios, term.storeTicket, term.storeTicket * (fullUse ? worstFee : appleFee) / basis],
      ['play', storeShare * (basis - term.ios), term.storeTicket, term.storeTicket * (fullUse ? worstFee : playFee) / basis],
      ['web', term.web * basis, term.webTicket, term.webFee],
    ];
    return slices.map(([channel, channelShare, ticket, fee]) => {
      const weight = term.share * channelShare;
      return { channel, cadence: term.cadence, weight, gross: ticket * weight / channelWeight, fees: fee * weight / channelWeight };
    });
  });
}

function scenarioModel(input, { fullUse = false, freeBank = false, shortMonth = false, earnedDays = 28, replacementStartRate,
  web, webCadence } = {}) {
  const n = BigInt(input.households);
  const paid = BigInt(input.paying);
  const life = BigInt(input.retainedMonths);
  const profile = web?.profile;
  const webLife = profile ? BigInt(fullUse ?
    Math.min(profile.webRetainedMonths, stressPolicy.retainedMonths) : profile.webRetainedMonths) : 1n;
  // An opening can earn less service against the same provider bill.
  // Connect budgets both provider attempts and the longest verified store
  // terms. Earlier allowance comparisons retain their calendar-term example.
  const days = BigInt(earnedDays);
  const hours = days * 24n;
  const connectTerms = input.includedCalls === connectPilot.includedCalls &&
    input.monthlyBillableCallsCap >= connectPilot.monthlyBillableCallsCap;
  const monthHours = connectTerms ? 33n * 24n : 31n * 24n + 1n;
  const yearHours = connectTerms ? 368n * 24n : 366n * 24n + 1n;
  // Exact across term length, commissions, payer mix, unit quantities and
  // acquisition amortization. Convert only for display.
  const serviceScale = shortMonth ? monthHours * yearHours : earnedDays === 28 ? 1n : 28n;
  const scale = 12n * basis ** (web?.mix ? 5n : 4n) * life * webLife * serviceScale;
  const dollars = value => units(value) * (scale / basis);
  const display = scaled => Number(scaled / scale) + Number(scaled % scale) / Number(scale);
  const annual = pct(input.annualPct);
  const earnAnnual = amount => shortMonth ? amount * hours / yearHours : amount * days / (28n * 12n);
  const earnMonthly = amount => shortMonth ? amount * hours / monthHours : amount * days / 28n;
  const annualTicket = earnAnnual(dollars(input.annualUsd));
  const monthlyTicket = earnMonthly(dollars(input.monthlyUsd));
  const blend = (monthlyAmount, annualAmount) =>
    (monthlyAmount * (basis - annual) + annualAmount * annual) / basis;
  const webTerm = (monthlyAmount, annualAmount) => webCadence === 'annual' ? annualAmount :
    webCadence === 'monthly' ? monthlyAmount : blend(monthlyAmount, annualAmount);
  const webMonthlyFee = web ? earnMonthly(web.monthlyFeeCents * (scale / 100n)) : 0n;
  const webAnnualFee = web ? earnAnnual(web.annualFeeCents * (scale / 100n)) : 0n;
  const channels = web?.mix ? blendedBilling(input, web, {
    fullUse, cadence: webCadence, annual, monthlyTicket, annualTicket,
    monthlyWebTicket: earnMonthly(dollars(web.mix.webMonthlyUsd)),
    annualWebTicket: earnAnnual(dollars(web.mix.webAnnualUsd)),
    monthlyWebFee: webMonthlyFee, annualWebFee: webAnnualFee,
  }) : null;
  const gross = channels ? channels.reduce((sum, row) => sum + row.gross, 0n) :
    web ? webTerm(monthlyTicket, annualTicket) :
    fullUse ? min(monthlyTicket, annualTicket) : blend(monthlyTicket, annualTicket);
  // Direct subscriptions pay once per charge, including the fixed card
  // component. Recognize that cost over the same service as the ticket.
  // Store comparisons keep the original revenue-weighted commissions.
  const fee = ios => pct(ios) * pct(input.iosFeePct) + (basis - pct(ios)) * pct(input.androidFeePct);
  const stores = channels ? channels.reduce((sum, row) => sum + row.fees, 0n) :
    web ? webTerm(webMonthlyFee, webAnnualFee) :
    fullUse ? gross * max(pct(input.iosFeePct), pct(input.androidFeePct)) / basis :
      (monthlyTicket * (basis - annual) * fee(input.iosMonthlyPct)
        + annualTicket * annual * fee(input.iosAnnualPct)) / (basis ** 3n);
  const lossRate = (expected, worst) => pct(fullUse ? Math.max(expected, worst) : expected);
  const webChannels = channels?.filter(row => row.channel === 'web') ?? [];
  const webGross = profile ? webChannels.reduce((sum, row) => sum + row.gross, 0n) : 0n;
  const webLosses = profile ? webGross * lossRate(profile.webLossesPct, profile.webWorstLossesPct) / basis : 0n;
  const losses = (gross - webGross) * lossRate(input.lossesPct, input.worstLossesPct) / basis + webLosses;
  const net = gross - stores - losses;
  const webWeight = channels ? webChannels.reduce((sum, row) => sum + row.weight, 0n) : web ? channelWeight : 0n;
  const startCost = dollars(input.acquisitionUsd);
  // A steady paid count can conceal churn. Both estimates describe the
  // same acquisition expense, so charge the higher one, never their sum.
  const replacementRate = pct(input.monthlyReplacementPct);
  const storeAcquisition = max(startCost / life, startCost * replacementRate / basis);
  const webStartCost = profile ? dollars(profile.webAcquisitionUsd) : startCost;
  const webReplacementRate = profile ? pct(profile.webMonthlyReplacementPct) : replacementRate;
  const acquisition = profile ?
    (storeAcquisition * (channelWeight - webWeight) +
      max(webStartCost / webLife, webStartCost * webReplacementRate / basis) * webWeight) / channelWeight : storeAcquisition;
  const baseService = dollars(input.paidServiceUsd);
  const webService = dollars(web?.perPayerUsd ?? 0);
  const extraSupport = dollars(input.extraSupportUsd);
  const paidService = baseService + webService * webWeight / channelWeight + (fullUse ? extraSupport : 0n);
  const freeService = dollars(input.freeServiceUsd);
  const floors = billing(input, dollars);
  const fixed = dollars(input.fixedUsd) + dollars(input.otherProviderUsd) + dollars(web?.monthlyOverheadUsd ?? 0);
  const billableItems = units(fullUse ? input.monthlyBillableItemsCap : input.avgItems);
  const calls = units(fullUse ? input.monthlyBillableCallsCap : input.avgCalls);
  const itemRate = dollars(input.itemUsd);
  const callRate = dollars(input.callUsd);
  // Existing connections and the service-wide ceiling for uncertain
  // provider charges can both outlast subscribers. Fund them even at zero
  // sales. Neither changes what a household is entitled to connect.
  const outsideItems = BigInt(input.legacyItems) + BigInt(input.unsettledItemCap);
  const subscriptions = count => itemRate * (count * billableItems + basis *
    (outsideItems + (freeBank ? n - count : 0n))) / basis;
  const refreshes = count => callRate * (count * calls + basis * BigInt(input.extraCalls)) / basis;
  const afterOperations = count => (net - acquisition - paidService) * count - freeService * (n - count) - fixed;
  const beforeBank = afterOperations(paid);
  const linked = subscriptions(paid);
  const refreshed = refreshes(paid);
  const bank = floors.bill(linked, refreshed);
  const profit = beforeBank - bank;
  const revenue = gross * paid;
  const target = pct(input.minimumMarginPct);
  const thresholds = (margin, minimumCount, minimumProfit = 0n) => payingRequired(n, count => {
    const room = afterOperations(count) - gross * count * margin / basis - minimumProfit;
    const items = subscriptions(count);
    const calls = refreshes(count);
    return [room - floors.shared, room - items - calls, room - floors.items - calls,
      room - items - floors.calls, room - floors.items - floors.calls];
  }, minimumCount);
  const available = beforeBank - revenue * target / basis;
  const overheadRoom = available - bank + dollars(input.fixedUsd);
  const room = available - linked - max(floors.calls, refreshed);
  const atTarget = profit * basis >= revenue * target && revenue > 0n;
  const meetingCost = profit >= 0n;
  // Until a payout arrives, fund the higher monthly bill at zero sales or
  // full use. Provider minimums and old connections can cost money at zero.
  const noSalesBank = floors.bill(subscriptions(0n), refreshes(0n));
  const noSalesCost = -afterOperations(0n) + noSalesBank;
  const fullUsageBank = floors.bill(
    itemRate * (paid * BigInt(input.monthlyBillableItemsCap) + outsideItems + (freeBank ? n - paid : 0n)),
    callRate * (paid * BigInt(input.monthlyBillableCallsCap) + BigInt(input.extraCalls)),
  );
  const sharedFullUsageCost = fixed + (n - paid) * freeService + paid * (baseService + extraSupport) + fullUsageBank;
  const reserveMonths = Math.max(3, input.payoutLagMonths);
  const reservePeriods = BigInt(reserveMonths);
  // Cash timing is separate from monthly expense. A 30-day billing cycle
  // can collect four times in three calendar months. Cover the largest bank
  // invoice even if the highest total monthly spend occurs at zero sales.
  const advances = max(noSalesBank, fullUsageBank) * BigInt(input.extraBankInvoices) + dollars(input.otherProviderAdvanceUsd);
  // Acquisition is paid up front. Round each projected replacement count
  // up once across the reserve window. Fund the higher projection plus
  // all other starts beyond the initial paid cohort.
  const replacementPeriods = reservePeriods - 1n;
  const subsequentMonths = paid * replacementPeriods;
  const plannedReplacements = ceil(subsequentMonths * replacementRate, basis);
  const measuredReplacements = replacementStartRate ?
    ceil(subsequentMonths * replacementStartRate.numerator, replacementStartRate.denominator) : 0n;
  const otherStarts = BigInt(input.additionalPaidStarts);
  const commonReplacements = max(plannedReplacements, measuredReplacements);
  const separateAcquisition = webStartCost !== startCost || webReplacementRate !== replacementRate;
  // Additional starts have no route breakdown. Fund the higher active cost.
  const otherStartCost = webWeight === 0n ? startCost :
    webWeight === channelWeight ? webStartCost : max(startCost, webStartCost);
  const upfrontCash = dollars(input.pendingCostsUsd) + dollars(web?.setupUsd ?? 0) + advances;
  const launchAt = (webPayers, additionalStartCost = otherStartCost) => {
    const { replacementStarts, acquisitionCash } = separateAcquisition ?
      routeAcquisitionCash(paid, webPayers, replacementPeriods, { startCost, replacementRate },
        { startCost: webStartCost, replacementRate: webReplacementRate }) :
      { replacementStarts: commonReplacements, acquisitionCash: (paid + commonReplacements) * startCost };
    const fullUsageCost = sharedFullUsageCost + webPayers * webService;
    const fundedStarts = replacementStarts + otherStarts;
    const launchAcquisition = acquisitionCash + otherStarts * additionalStartCost;
    const launchReserve = reservePeriods * max(noSalesCost, fullUsageCost) + launchAcquisition + upfrontCash;
    return { fullUsageCost, fundedStarts, launchAcquisition, launchReserve };
  };
  // Cash must cover either adjacent whole-household allocation with its own
  // service and acquisition costs. The forecast keeps fractional weighting.
  const weightedWebPayers = paid * webWeight;
  const lower = launchAt(weightedWebPayers / channelWeight);
  const upper = weightedWebPayers % channelWeight === 0n ? lower : launchAt(ceil(weightedWebPayers, channelWeight));
  const { fullUsageCost, fundedStarts, launchAcquisition, launchReserve } = lower.launchReserve > upper.launchReserve ||
    (lower.launchReserve === upper.launchReserve && lower.fundedStarts > upper.fundedStarts) ? lower : upper;
  const funded = dollars(input.reserveBudgetUsd);
  const fundingDollars = amount => Number(ceil(amount, scale / basis)) / Number(basis);
  function fundingForAnyChannelMix() {
    // Additional starts may use either route, even if the first cohort did
    // not. Without distinct acquisition schedules, all-web is most costly.
    const cashAt = count => launchAt(count, max(startCost, webStartCost)).launchReserve;
    const required = separateAcquisition ?
      maximumRouteCash(paid, replacementPeriods, replacementRate, webReplacementRate, cashAt) : cashAt(paid);
    return {
      requiredUsd: fundingDollars(required), shortfallUsd: fundingDollars(max(0n, required - funded)),
      covered: funded >= required,
    };
  }
  const result = {
    grossUsd: display(revenue), storeUsd: display(stores * paid),
    reserveUsd: display(losses * paid), netUsd: display(net * paid),
    itemUsd: display(linked), callUsd: display(refreshed),
    minimumTopUpUsd: display(bank - linked - refreshed), bankUsd: display(bank),
    freeServiceUsd: display((n - paid) * freeService), paidServiceUsd: display(paidService * paid),
    acquisitionUsd: display(acquisition * paid), fixedUsd: display(fixed),
    profitUsd: display(profit), marginPct: revenue > 0n ? 100 * Number(profit) / Number(revenue) : null,
    perPaidNetUsd: display(net), perPaidBankUsd: display((itemRate * billableItems + callRate * calls) / basis),
    bankBudgetUsd: display(available), bankHeadroomUsd: display(available - bank),
    maximumFixedUsd: revenue > 0n && overheadRoom >= 0n ? Number(overheadRoom / (scale / 100n)) / 100 : null,
    // Extra Items can consume unused shared or Item commitments, but
    // never the unspent portion of a separate live-call commitment.
    additionalItemsAtTarget: !atTarget || itemRate === 0n || freeBank ? null : Number(min(room / itemRate, n - paid)),
    breakEvenPaying: thresholds(0n, 0n), targetPaying: thresholds(target, 1n),
    reserveMonths, fundedAdditionalStarts: Number(fundedStarts), launchAcquisitionUsd: display(launchAcquisition),
    noSalesCostUsd: display(noSalesCost), fullUsageCostUsd: display(fullUsageCost),
    providerAdvancesUsd: display(advances), launchReserveUsd: display(launchReserve), reserveCovered: funded >= launchReserve,
    shortfallUsd: display(max(0n, launchReserve - funded)),
    meetsTarget: atTarget, coversCosts: meetingCost,
  };
  // Preserve earned service down to the second, including when paid
  // capacity binds. Ordinary expenses still cover every household served.
  function supportsPaidService(observed) {
    const { factor, divisor, monthSeconds, monthlySeconds, annualSeconds, monthlyPrice, annualPrice,
      grossCents, storeFeesCents, lossesCents, replacementStarts = 0n } = observed;
    const seconds = monthlySeconds + annualSeconds;
    const period = monthSeconds * divisor;
    if (seconds <= 0n || seconds * factor > paid * period || grossCents <= 0n) return false;
    // Cap projected revenue by the reviewed scenario, the observed
    // cadence mix and the reconciled yield (including any discounts).
    const priceScale = monthlyPrice.whole * annualPrice.whole;
    const realizedMonthly = monthlyTicket * monthlyPrice.part * annualPrice.whole;
    const realizedAnnual = annualTicket * annualPrice.part * monthlyPrice.whole;
    const reviewed = fullUse ? min(realizedMonthly, realizedAnnual) :
      (realizedMonthly * (basis - annual) + realizedAnnual * annual) / basis;
    const cadence = realizedMonthly * monthlySeconds + realizedAnnual * annualSeconds;
    const recognized = grossCents * (scale / 100n) * monthSeconds * priceScale;
    const projected = factor * min(reviewed * seconds, min(cadence, recognized));
    // Use the worse rate independently for each deduction. Across unlike
    // cadences, keep the reviewed commission mix as a floor as well.
    const rateScale = gross * grossCents;
    const commission = max(stores * grossCents, storeFeesCents * gross);
    const deductions = max(losses * grossCents, lossesCents * gross);
    const room = (basis - target) * rateScale - basis * (commission + deductions);
    // The measured pace per earned month times projected earned months
    // equals observed replacements scaled by the same cohort ratio.
    const forecastAcquisition = acquisition * paid;
    const comparedExpenses = (net * paid - profit - forecastAcquisition) * divisor +
      max(forecastAcquisition * divisor, startCost * replacementStarts * factor);
    return projected * room * divisor >= comparedExpenses * basis * rateScale * period * priceScale;
  }
  return { result, profit, scale, display, thresholds, supportsPaidService, channels, webWeight, fundingForAnyChannelMix,
    // Rates can require fractions of a cent. Keep the budget's precision.
    fundingUsd: fundingDollars(launchReserve), fundingGapUsd: fundingDollars(max(0n, launchReserve - funded)),
  };
}

const monthlyCeiling = 7;
const annualCeiling = 60;

function requiredCostFields(input) {
  return {
    missing_unit_cost: ['itemUsd', ...(input.monthlyBillableCallsCap || input.extraCalls ? ['callUsd'] : [])],
    missing_operating_cost: ['fixedUsd', 'freeServiceUsd', 'paidServiceUsd'],
    missing_store_fee: ['iosFeePct', 'androidFeePct'],
  };
}

export function costIssues(input) {
  const required = requiredCostFields(input);
  return Object.keys(required).filter(code => required[code].some(key => !input[key]));
}

function stressModel(input, web, webCadence, earnedDays) {
  return scenarioModel({
    ...input, retainedMonths: Math.min(input.retainedMonths, stressPolicy.retainedMonths),
    minimumMarginPct: stressPolicy.marginPct,
  }, { fullUse: true, shortMonth: true, earnedDays, web, webCadence });
}

function stressScenario(input) {
  return stressModel(input).result;
}

function withMarginFloor(input) {
  return { ...input, minimumMarginPct: Math.max(input.minimumMarginPct, proposal.minimumMarginPct) };
}

// Compare complete, alternative launch sizes at the same paying share.
// Round new sales down to whole households and keep all fixed obligations.
// Never infer demand from this comparison or reduce an existing cohort.
export function cohortSensitivity(input) {
  validateScenario(input);
  if (costIssues(input).length) return [];
  const sizes = [...new Set([100, 1000, 5000, 10000, input.households])].sort((a, b) => a - b);
  return sizes.map(households => {
    const paying = Number(BigInt(households) * BigInt(input.paying) / BigInt(input.households));
    const plan = withMarginFloor({ ...input, households, paying });
    const base = scenario(plan);
    const stress = stressScenario(plan);
    return {
      households, paying, profitUsd: base.profitUsd, stressProfitUsd: stress.profitUsd,
      launchReserveUsd: base.launchReserveUsd, reserveCovered: base.reserveCovered,
      meetsMargins: base.meetsTarget && stress.meetsTarget,
      maximumFixedUsd: base.maximumFixedUsd === null || stress.maximumFixedUsd === null ? null :
        Math.min(base.maximumFixedUsd, stress.maximumFixedUsd),
    };
  });
}

// Check closed invoices at the observed volume before applying a rate to
// more customers. A future discount is not evidence for the pilot price.
// Allow a single final rounding up to cents, including for provider minimums.
export function observedCostIssues(input, month) {
  const { providerUsage: usage, payingHouseholds, households, serviceByCohort: service } = month;
  if (!usage || Object.values(usage).includes(null)) return ['missing_provider_usage'];
  const issues = [];
  const paid = BigInt(payingHouseholds);
  const free = BigInt(households) - paid;
  const items = BigInt(usage.billedLogins);
  const calls = BigInt(usage.billedCalls);
  const cents = amount => ceil(amount, 100n);
  const bank = billing(input, units).bill(items * units(input.itemUsd), calls * units(input.callUsd));
  const bankCents = BigInt(usage.bankCents);
  if (month.paidStarts == null) issues.push('missing_paid_starts');
  else if (BigInt(month.acquisitionCents) > cents(BigInt(month.paidStarts) * units(input.acquisitionUsd))) {
    issues.push('acquisition_cost');
  }
  if (bankCents > cents(bank) || bankCents > BigInt(month.providerCents) ||
      BigInt(month.providerCents) - bankCents > cents(units(input.otherProviderUsd))) {
    issues.push('provider_cost');
  }
  // Reforecast if either invoice includes more activity than the reviewed
  // averages. Extra obligations count once, outside the per-payer amount.
  // A closed invoice is no longer uncertain. Move confirmed extra Items
  // into the reviewed inventory instead of silently spending contingency.
  if ((items - BigInt(input.legacyItems)) * basis > paid * units(input.avgItems) ||
      (calls - BigInt(input.extraCalls)) * basis > paid * units(input.avgCalls)) {
    issues.push('provider_volume');
  }
  const freeService = free * units(input.freeServiceUsd);
  const paidService = paid * units(input.paidServiceUsd);
  if (BigInt(month.serviceCents) > cents(freeService + paidService) ||
      BigInt(month.overheadCents) > cents(units(input.fixedUsd))) issues.push('operating_cost');
  // A matching total can hide an underestimated cohort rate. When a paid
  // cap changes the mix, the pilot's offsetting savings may disappear.
  // Compare each rate without rounding up a subtotal that will be scaled
  // to a different household count.
  if (service?.freeCents == null || service.paidCents == null) issues.push('missing_service_cohort_costs');
  else if (service.freeCents + service.paidCents !== month.serviceCents) issues.push('unallocated_service_cost');
  else {
    if (BigInt(service.freeCents) * 100n > freeService) issues.push('free_service_cost');
    if (BigInt(service.paidCents) * 100n > paidService) issues.push('paid_service_cost');
    if (free === 0n && input.households > input.paying) issues.push('missing_free_service_cohort');
  }
  return issues;
}

// The reconciled cohort supplies exact paid service time. Households that
// incur costs round up, without increasing the funded capacity.
export function observedMarginIssues(input, served, observed) {
  if (!Number.isSafeInteger(served) || served < 0 || served > input.paying) {
    throw new Error('Use paid service within the reviewed capacity.');
  }
  const plan = withMarginFloor({ ...validateScenario(input), paying: served });
  const issues = [];
  if (!scenarioModel(plan).supportsPaidService(observed)) issues.push('base_margin');
  if (!stressModel(plan).supportsPaidService(observed)) issues.push('stress_margin');
  return issues;
}

export function coversObservedAcquisitionReserve(input, { replacementStarts, monthSeconds, paidSeconds }) {
  if (paidSeconds <= 0n) return false;
  return scenario(input, { replacementStartRate: {
    numerator: replacementStarts * monthSeconds, denominator: paidSeconds,
  } }).reserveCovered;
}

// The two limits are independent negotiations. Raise one unit price at
// a time, keeping the other fixed. Rounding up a quoted rate could turn
// a failing offer into an apparent pass, so search units of $0.0001.
function bankRateCeiling(plan, key, meets = test => scenario(test).meetsTarget && stressScenario(test).meetsTarget) {
  const feasible = units => {
    const test = { ...plan, [key]: units / 10000 };
    return meets(test);
  };
  if (!feasible(1)) return null;
  let low = 1;
  let high = fieldSpec(key).max * 10000;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (feasible(middle)) low = middle;
    else high = middle - 1;
  }
  return low / 10000;
}

export function bankRateCeilings(input) {
  validateScenario(input);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  const plan = withMarginFloor(input);
  const base = scenario(plan);
  const stress = stressScenario(plan);
  return {
    itemUsd: bankRateCeiling(plan, 'itemUsd'),
    callUsd: plan.monthlyBillableCallsCap || plan.extraCalls ? bankRateCeiling(plan, 'callUsd') : null,
    sponsoredItems: Math.min(base.additionalItemsAtTarget ?? 0, stress.additionalItemsAtTarget ?? 0),
  };
}

// Find the highest recurring replacement rate the launch can absorb.
// At fixed enrollment, raising this rate can only increase cost. Search
// whole basis points so a rounded display can never turn a loss into a pass.
export function replacementCapacity(input) {
  validateScenario(input);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  const plan = withMarginFloor(input);
  const fits = (points, cash) => {
    const test = { ...plan, monthlyReplacementPct: points / 100 };
    const base = scenario(test);
    return base.meetsTarget && (!cash || base.reserveCovered) && stressScenario(test).meetsTarget;
  };
  function highest(upper, cash) {
    if (upper === null || !fits(0, cash)) return null;
    let low = 0;
    while (low < upper) {
      const mid = Math.ceil((low + upper) / 2);
      if (fits(mid, cash)) low = mid;
      else upper = mid - 1;
    }
    return low;
  }
  const margins = highest(10000, false);
  const funded = highest(margins, true);
  return { marginLimitPct: margins === null ? null : margins / 100,
    fundedLimitPct: funded === null ? null : funded / 100 };
}

export function runoffAssumptions(scenario) {
  validateScenario(scenario);
  // The initial sales window is shorter than a sold annual term. Unused
  // authorizations are not a replacement cohort after that window closes.
  // Stress the sold annual term or longer payout runway using the reviewed
  // monthly replacement assumption as attrition, rounded down once.
  const months = Math.max(12, scenario.payoutLagMonths);
  const basis = 10_000n;
  const surviving = basis - BigInt(Math.round(scenario.monthlyReplacementPct * 100));
  const paying = Number(BigInt(scenario.paying) * surviving ** BigInt(months) / basis ** BigInt(months));
  return { months, monthlyAttritionPct: scenario.monthlyReplacementPct, paying };
}

// Every new Link and its exchange can represent two independent provider
// charges until reliable evidence says otherwise. Measure the most extra
// exposure affordable across the entire service. This is a cost bound,
// not an entitlement, a reservation or a claim about actual Plaid billing.
export function connectionCapacity(input, openingInputs) {
  validateScenario(input);
  const openingAssumptions = validateOpening(openingInputs);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  const plan = withMarginFloor(input);
  const at = unsettledItemCap => ({ ...plan, unsettledItemCap });
  const meets = (current, cash) => {
    const base = scenario(current);
    return base.meetsTarget && (!cash || base.reserveCovered) && stressScenario(current).meetsTarget;
  };
  // Increasing the cap never lowers an invoice or the reserve. Search
  // whole Items and keep the exact margin and cash comparisons throughout.
  function highest(ceiling, cash) {
    if (ceiling === null || !meets(at(0), cash)) return null;
    let low = 0;
    let high = ceiling;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (meets(at(mid), cash)) low = mid;
      else high = mid - 1;
    }
    return low;
  }
  const marginLimit = highest(fieldSpec('unsettledItemCap').max, false);
  const fundedLimit = highest(marginLimit, true);
  // Everyone can use the full billed login allowance. Each fresh login
  // can add one more charge on top of earlier holds and other attempts.
  // Keep a higher reviewed service-wide ceiling when it applies.
  const earnedDays = openingAssumptions.minimumPaidServiceDays ?? 28;
  const otherUnsettledItems = openingAssumptions.otherUnsettledItems ?? 0;
  const requiredOpeningCap = paying => otherUnsettledItems + paying * input.monthlyBillableItemsCap;
  const opening = paying => ({
    ...plan, paying, avgItems: input.monthlyBillableItemsCap, avgCalls: input.monthlyBillableCallsCap,
    unsettledItemCap: Math.max(input.unsettledItemCap, requiredOpeningCap(paying)),
  });
  const openingBase = current => scenario(current, { earnedDays });
  const openingStress = current => stressModel(current, undefined, undefined, earnedDays);
  const openingMeets = current => openingBase(current).meetsTarget && openingStress(current).result.meetsTarget;
  const allNew = opening(input.paying);
  const allNewCap = allNew.unsettledItemCap;
  const base = openingBase(allNew);
  const { result: stress, profit: stressProfit, scale: stressScale } = openingStress(allNew);
  // An ordinary threshold holds the number of unresolved charges fixed.
  // An opening has one more possible charge for EACH new billed login.
  // The provider floors and the entered cap are maxima of linear costs.
  // Every margin constraint must pay for positive overhead at zero sales,
  // so a feasible payer count remains feasible at all higher counts.
  let minimum = null;
  if (openingMeets(opening(input.households))) {
    let low = 1;
    let high = input.households;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (openingMeets(opening(middle))) high = middle;
      else low = middle + 1;
    }
    const planAtMinimum = opening(low);
    const cost = scenario(planAtMinimum);
    minimum = { paying: low, unsettledItemCap: planAtMinimum.unsettledItemCap,
      launchReserveUsd: cost.launchReserveUsd, reserveCovered: cost.reserveCovered };
  }
  return {
    unsettledItemCap: input.unsettledItemCap, marginLimit, fundedLimit, allNewCap,
    openingAssumptions, earnedDays, openingRequiredItemCap: requiredOpeningCap(input.paying),
    allNewMinimum: minimum, allNewBaseProfitUsd: base.profitUsd, allNewBaseMarginPct: base.marginPct,
    allNewStressProfitUsd: stress.profitUsd, allNewStressMarginPct: stress.marginPct,
    allNewStressLossFundingUsd: Number(ceil(max(0n, -stressProfit), stressScale / 100n)) / 100,
    allNewReserveUsd: stress.launchReserveUsd, allNewMeetsMargins: base.meetsTarget && stress.meetsTarget,
    allNewStressMeetsTarget: stress.meetsTarget,
    allNewReserveCovered: stress.reserveCovered, allNewRateCeilingUsd: bankRateCeiling(allNew, 'itemUsd', openingMeets),
  };
}

// Find a smaller launch allowance before suggesting a price rise. Keep
// current usage, replacement room and every live balance call in the test.
export function affordableLoginLimit(input) {
  validateScenario(input);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  const plan = withMarginFloor(input);
  if (!scenario(plan).meetsTarget) return { reason: 'base_margin' };
  const replacements = input.monthlyBillableItemsCap - input.includedItems;
  let low = Math.max(1, Math.ceil(input.avgItems) - replacements);
  let high = input.includedItems;
  const at = count => stressScenario({ ...plan, includedItems: count, monthlyBillableItemsCap: count + replacements });
  if (!at(low).meetsTarget) return { reason: 'stress_margin' };
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (at(middle).meetsTarget) low = middle;
    else high = middle - 1;
  }
  const stress = at(low);
  return { includedItems: low, monthlyBillableItemsCap: low + replacements,
    stressProfitUsd: stress.profitUsd, stressMarginPct: stress.marginPct, launchReserveUsd: stress.launchReserveUsd };
}

// Check the first provider month separately from ordinary operations.
// This models one Link and one exchange per new login from an empty
// opening pool. Earlier unresolved charges and extra attempts still need
// an explicit allowance on top of that floor.
// The live offer funds up to two provider attempts for one delivered
// check. The earlier one-call and two-check comparisons remain research.
export const connectPilotCode = 'connect-us-499-4999-2-logins-1-check-v1';
export const connectPilot = Object.freeze({ ...proposal, monthlyBillableCallsCap: 2 });
export function matchesConnectPilot(input) {
  const { minimumMarginPct, monthlyBillableCallsCap, ...terms } = connectPilot;
  return matchesOffer(input, terms) && input.minimumMarginPct >= minimumMarginPct &&
    input.monthlyBillableCallsCap >= monthlyBillableCallsCap;
}

export function openingCostIssues(input, capacity) {
  if (capacity.reason) return [capacity.reason];
  const issues = [];
  if (!matchesConnectPilot(input) && !connectOffers.some(({ terms }) => matchesOffer(input, terms))) issues.push('unreviewed_offer');
  if (Object.values(capacity.openingAssumptions).includes(null)) issues.push('opening_assumptions_unverified');
  if (input.unsettledItemCap < capacity.openingRequiredItemCap) issues.push('opening_exceeds_reviewed_cap');
  if (!capacity.allNewMeetsMargins) issues.push('opening_margin');
  if (!capacity.allNewReserveCovered) issues.push('opening_reserve');
  return issues;
}

// Test a smaller live-call allowance only for the reviewed US offers.
// Never erase the cost of overlapping resets, retries or replacements.
// Leave the ordinary login-only sensitivity separate from this decision.
export function pilotAllowance(input) {
  validateScenario(input);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  const pilot = matchesConnectPilot(input);
  if (!pilot && !connectOffers.some(({ terms }) => matchesOffer(input, terms))) return { reason: 'unsupported_offer' };
  const plan = withMarginFloor(input);
  if (!scenario(plan).meetsTarget) return { reason: 'base_margin' };
  // A billed attempt can fail. A delivered check must never be repriced as
  // a single attempt, including when the provider window spans two resets.
  const options = pilot ? [{ code: connectPilotCode, terms: {
    ...connectOffers.at(-1).terms, monthlyBillableCallsCap: input.monthlyBillableCallsCap,
  } }] : connectOffers;
  for (const { code, terms } of options) {
    if (terms.includedItems > plan.includedItems || terms.includedCalls > plan.includedCalls ||
        terms.monthlyBillableItemsCap < plan.avgItems || terms.monthlyBillableCallsCap < plan.avgCalls) continue;
    const stress = stressScenario({ ...plan, ...terms });
    if (stress.meetsTarget) return {
      code, ...terms, stressProfitUsd: stress.profitUsd, stressMarginPct: stress.marginPct,
      launchReserveUsd: stress.launchReserveUsd,
    };
  }
  return { reason: 'stress_margin' };
}

export function compareSmallerPlan(input, overrides) {
  validateScenario(input);
  validateFields(overrides, { includedItems: 2, paying: example.paying, avgItems: example.avgItems }, 'smaller plan');
  if (overrides.includedItems >= input.includedItems) {
    throw inputError('Choose fewer included bank logins than in the current plan.', ['includedItems']);
  }
  const replacements = input.monthlyBillableItemsCap - input.includedItems;
  const monthlyBillableItemsCap = overrides.includedItems + replacements;
  const smaller = withMarginFloor({ ...input, ...overrides, monthlyBillableItemsCap });
  validateScenario(smaller);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  return { ...compareLaunch(input, smaller), monthlyBillableItemsCap };
}

function compareLaunch(input, alternative) {
  const current = scenarioModel(input);
  const expected = scenarioModel(alternative);
  const stress = stressScenario(alternative);
  const expectedPaying = expected.result.targetPaying;
  const stressPaying = stress.targetPaying;
  // With positive operating costs, any applicable margin inequality starts
  // below target at zero payers. Once both margins pass they continue to pass.
  const marginPaying = expectedPaying === null || stressPaying === null ?
    null : Math.max(expectedPaying, stressPaying);
  // Both expected profits share the same scale because retention is unchanged.
  // Search at or above the margin floor and test all provider commitments again.
  const parityPaying = marginPaying === null ? null :
    expected.thresholds(0n, BigInt(marginPaying), current.profit);
  const profitChange = expected.profit - current.profit;
  return {
    marginPaying, parityPaying,
    profitUsd: expected.result.profitUsd, profitChangeUsd: expected.display(profitChange),
    stressProfitUsd: stress.profitUsd, stressMarginPct: stress.marginPct,
    meetsMargins: expected.result.meetsTarget && stress.meetsTarget,
    preservesProfit: profitChange >= 0n, launchReserveUsd: expected.result.launchReserveUsd,
  };
}

// Changing just the monthly ticket may lower profit without changing the
// stress result when the annual plan already earns less. Price the additional
// sales needed to recover that profit, including the higher cash requirement.
// The absolute limit on unresolved provider work stays in force.
export function compareMonthlyPrice(input, monthlyUsd = monthlyComparisonOffer.terms.monthlyUsd) {
  validateScenario(input);
  const alternative = withMarginFloor({ ...input, monthlyUsd });
  validateScenario(alternative);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  if (monthlyUsd >= input.monthlyUsd) return { reason: 'no_discount' };
  if (monthlyUsd >= monthlyCeiling || input.annualUsd >= annualCeiling ||
      units(monthlyUsd) * 12n <= units(input.annualUsd)) return { reason: 'price_limits' };
  const comparison = compareLaunch(input, alternative);
  const parity = comparison.parityPaying === null ? null :
    scenario({ ...alternative, paying: comparison.parityPaying });
  return {
    ...comparison, monthlyUsd, annualUsd: input.annualUsd,
    parityReserveUsd: parity?.launchReserveUsd ?? null, parityReserveCovered: parity?.reserveCovered ?? null,
    parityShortfallUsd: parity?.shortfallUsd ?? null,
  };
}

// A completed balance check and a billed provider attempt are different
// units. Budget every promised check even when none have been redeemed yet.
// This research never adds revenue to a subscription or grants a purchase.
export const refreshPackExample = Object.freeze({
  packUsd: 0.99, checksPerPack: 5, extraAttemptsPerPack: 1,
  supportPerPackUsd: 0.25, packFeePct: 30, outstandingPacks: 100,
});

export function compareRefreshPack(input, pack = refreshPackExample) {
  validateScenario(input);
  validateFields(pack, refreshPackExample, 'refresh pack');
  if (costIssues(input).length || !input.callUsd || !pack.packFeePct) return { reason: 'missing_costs' };
  // Stores can price consumables differently from subscriptions. Never
  // assume the most favorable channel, refunds, or unredeemed balances.
  const commission = Math.max(input.iosFeePct, input.androidFeePct, pack.packFeePct);
  const losses = Math.max(input.lossesPct, input.worstLossesPct);
  const netRate = basis - pct(commission) - pct(losses);
  if (netRate <= 0n) throw inputError('Keep store fees and losses below 100% in total.', ['packFeePct']);
  const targetPct = Math.max(input.minimumMarginPct, proposal.minimumMarginPct);
  const target = pct(targetPct);
  const scale = basis * basis;
  const dollars = amount => Number(amount) / Number(scale);
  const gross = units(pack.packUsd) * basis;
  const net = units(pack.packUsd) * netRate;
  const support = units(pack.supportPerPackUsd) * basis;
  const unit = units(input.callUsd) * basis;
  const recurring = BigInt(input.includedItems) * units(input.itemUsd) * basis;
  // The price has to clear the floor before display rounding. One cent
  // is 100 units of the price input. A target above net proceeds cannot fit.
  const floorUsd = (cost, rate) => {
    if (rate <= 0n) return null;
    const cents = ceil(cost, rate * 100n);
    return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) / 100 : null;
  };
  function quoteFor(banks) {
    const successful = BigInt(pack.checksPerPack * banks);
    const billed = successful + BigInt(pack.extraAttemptsPerPack);
    const costs = billed * unit + support;
    const contribution = net - costs;
    const packs = contribution > 0n ? ceil(recurring, contribution) : null;
    return {
      banks, billedAttempts: Number(billed), bankUsd: dollars(billed * unit),
      beforeRetriesAndSupportUsd: dollars(net - successful * unit),
      contributionUsd: dollars(contribution), marginPct: 100 * Number(contribution) / Number(gross),
      meetsTarget: contribution * basis >= gross * target,
      breakEvenUsd: floorUsd(costs, netRate), targetPriceUsd: floorUsd(costs, netRate - target),
      packsToCoverLogins: packs !== null && packs <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(packs) : null,
      redemptionCostUsd: dollars(costs * BigInt(pack.outstandingPacks)),
    };
  }
  return {
    commissionPct: commission, lossesPct: losses, targetPct, netUsd: dollars(net), loginsUsd: dollars(recurring),
    selected: quoteFor(1), all: quoteFor(input.includedItems),
  };
}

// Independent US web research. These are reference costs, not verified
// merchant terms. Expose the assumptions in each private report. Web-only
// tickets have no purchase identifier and cannot pass a store offer check.
export const webCostExample = Object.freeze({ monthlyOverheadUsd: 0, perPayerUsd: 0, setupUsd: 0, salesTaxPct: 0 });
export const webRates = Object.freeze({
  minimumChargeUsd: 0.50, cardPct: 2.9, fixedUsd: 0.30, billingPct: 0.7, taxSoftwarePct: 0.5,
});

function webPaymentCents(ticket, salesTaxPct) {
  // Tax is collected on top of the US price. Pass it through in full,
  // but conservatively budget all three fees on the total card charge.
  // Round the tax and each fee up to cents. Annual plans pay one fixed fee.
  const cents = ceil(units(ticket) / 100n * (basis + pct(salesTaxPct)), basis);
  const fee = rate => ceil(cents * pct(rate), basis);
  return units(webRates.fixedUsd) / 100n + fee(webRates.cardPct) + fee(webRates.billingPct) + fee(webRates.taxSoftwarePct);
}

function validateWebCosts(webCosts) {
  validateFields(webCosts, webCostExample, 'web costs');
  if (Object.values(webCosts).some(value => Number(value.toFixed(2)) !== value) || webCosts.salesTaxPct > 100) {
    throw new Error('Enter web costs in whole cents and a sales tax of 0 to 100 percent with up to two decimal places.');
  }
}

function supportedTicketPair(monthly, annual, minimum = 0) {
  return monthly >= minimum && annual >= minimum && monthly < monthlyCeiling && annual < annualCeiling &&
    units(monthly) * 12n > units(annual);
}

export function compareWebChannel(input, webCosts = webCostExample) {
  validateScenario(input);
  validateWebCosts(webCosts);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  if (!supportedTicketPair(input.monthlyUsd, input.annualUsd, webRates.minimumChargeUsd)) return { reason: 'unsupported_price' };
  const current = scenarioModel(input);
  const prices = [[input.monthlyUsd, input.annualUsd], [4.49, 44.99], [3.99, 39.99]]
    .filter(([month, year], index) => !index || month !== input.monthlyUsd || year !== input.annualUsd);
  const rows = prices.map(([monthlyUsd, annualUsd]) => {
    const plan = withMarginFloor({ ...input, monthlyUsd, annualUsd });
    const web = {
      ...webCosts,
      monthlyFeeCents: webPaymentCents(monthlyUsd, webCosts.salesTaxPct),
      annualFeeCents: webPaymentCents(annualUsd, webCosts.salesTaxPct),
    };
    const base = scenarioModel(plan, { web });
    // A fixed fee has a different impact on each cadence. Stress both
    // separately. The lower profit need not imply the tighter margin.
    const monthly = stressModel(plan, web, 'monthly');
    const annual = stressModel(plan, web, 'annual');
    const worst = monthly.profit <= annual.profit ? monthly : annual;
    const thresholds = [base, monthly, annual].map(model => model.result.targetPaying);
    const marginPaying = thresholds.includes(null) ? null : Math.max(...thresholds);
    const parityPaying = marginPaying === null ? null :
      base.thresholds(0n, BigInt(marginPaying), current.profit);
    const parity = parityPaying === null ? null : scenario({ ...plan, paying: parityPaying }, { web });
    return {
      monthlyUsd, annualUsd, monthlyFeeUsd: Number(web.monthlyFeeCents) / 100,
      annualFeeUsd: Number(web.annualFeeCents) / 100,
      grossUsd: base.result.grossUsd, feesUsd: base.result.storeUsd, profitUsd: base.result.profitUsd,
      profitChangeUsd: base.display(base.profit - current.profit), marginPct: base.result.marginPct,
      stressProfitUsd: worst.result.profitUsd, stressCadence: worst === monthly ? 'monthly' : 'annual',
      stressMarginPct: Math.min(monthly.result.marginPct, annual.result.marginPct),
      marginPaying, parityPaying, parityCashUsd: parity?.launchReserveUsd ?? null,
      parityShortfallUsd: parity?.shortfallUsd ?? null,
      meetsMargins: base.result.meetsTarget && monthly.result.meetsTarget && annual.result.meetsTarget,
      preservesProfit: base.profit >= current.profit,
      launchReserveUsd: base.result.launchReserveUsd, reserveCovered: base.result.reserveCovered,
      shortfallUsd: base.result.shortfallUsd,
    };
  });
  // Both fixed research offers are ordered from higher to lower on each
  // cadence. A custom app pair can be cheaper on just one cadence.
  const discount = rows.findLast(row => row.monthlyUsd < input.monthlyUsd && row.annualUsd < input.annualUsd &&
    row.meetsMargins && row.preservesProfit);
  return {
    currentProfitUsd: current.result.profitUsd, currentFeesUsd: current.result.storeUsd,
    lowestDiscountMatchingProfit: discount ? { monthlyUsd: discount.monthlyUsd, annualUsd: discount.annualUsd } : null,
    rows,
  };
}

const blendedOfferExample = Object.freeze({
  monthlyWebPct: 50, annualWebPct: 50, webMonthlyUsd: 4.49, webAnnualUsd: 44.99,
});
export const blendedChannelExample = Object.freeze({ ...blendedOfferExample, webCosts: webCostExample });

const channelDownsideFields = Object.freeze({
  remainingIosMonthlyPct: 'iosMonthlyPct',
  remainingIosAnnualPct: 'iosAnnualPct',
  webLossesPct: 'lossesPct',
  webWorstLossesPct: 'worstLossesPct',
  webAcquisitionUsd: 'acquisitionUsd',
  webMonthlyReplacementPct: 'monthlyReplacementPct',
  webRetainedMonths: 'retainedMonths',
});
export const channelDownsideExample = Object.freeze(Object.fromEntries(
  Object.keys(channelDownsideFields).map(key => [key, null]),
));

function resolveChannelDownside(input, assumptions) {
  const fields = Object.entries(channelDownsideFields);
  if (!assumptions || typeof assumptions !== 'object' || Array.isArray(assumptions) ||
      Object.keys(assumptions).length !== fields.length || !fields.every(([key]) => Object.hasOwn(assumptions, key))) {
    throw new Error('Use exactly the fields in the channel downside assumptions example.');
  }
  return Object.fromEntries(fields.map(([key, source]) => {
    const value = assumptions[key];
    if (value === null) return [key, input[source]];
    validateField(key, value, source);
    return [key, value];
  }));
}

function canShiftToWeb(baselineIosPct, remainingIosPct, webPct) {
  const baseline = pct(baselineIosPct);
  const remaining = pct(remainingIosPct);
  const storeShare = basis - pct(webPct);
  return remaining * storeShare <= baseline * basis &&
    (basis - remaining) * storeShare <= (basis - baseline) * basis;
}

// Profit is affine in an individual web share or in the two shares moved
// together. Round each endpoint inward to preserve profit at both bounds.
function profitParityRange(zero, full) {
  if (zero < 0n && full < 0n) return null;
  const minimum = zero < 0n ? ceil(-zero * basis, full - zero) : 0n;
  const maximum = full < 0n ? zero * basis / (zero - full) : basis;
  return { minimumPct: Number(minimum) / 100, maximumPct: Number(maximum) / 100 };
}

// Keep fixed commitments at the original size, including when nobody
// chooses web. Lower subscriber counts help assess earnings.
function mixedDemandCase(plan, web, base = scenarioModel(plan, { web })) {
  const { paying } = plan;
  const monthly = stressModel(plan, web, 'monthly');
  const annual = stressModel(plan, web, 'annual');
  const worst = monthly.profit <= annual.profit ? monthly : annual;
  return {
    paying, profitUsd: base.result.profitUsd, stressProfitUsd: worst.result.profitUsd,
    stressCadence: paying ? (worst === monthly ? 'monthly' : 'annual') : null,
    meetsMargins: base.result.meetsTarget && monthly.result.meetsTarget && annual.result.meetsTarget,
  };
}

// The first collection debits the full annual fee, even though only one
// month's expense appears in the income statement. An expected mix can
// represent fractional buyers, so round a cash estimate up to cents.
function firstWebFees(model, web, paying) {
  const weightedFee = model.channels.reduce((sum, row) => {
    if (row.channel !== 'web') return sum;
    return sum + row.weight * (row.cadence === 'monthly' ? web.monthlyFeeCents : web.annualFeeCents);
  }, 0n);
  return Number(ceil(weightedFee * paying, channelWeight)) / 100;
}

// This research view describes one household population and one bank bill.
// A committed web channel pays its fixed costs and setup even at zero sales.
export function compareBlendedChannels(input, options = blendedChannelExample) {
  return compareMixedPricing(input, options);
}

export function compareChannelDownside(input, options = blendedChannelExample, assumptions = channelDownsideExample) {
  return compareMixedPricing(input, options, assumptions);
}

function compareMixedPricing(input, options, overrides) {
  validateScenario(input);
  const { webCosts, ...mix } = options ?? {};
  validateFields(mix, blendedOfferExample, 'blended channels');
  validateWebCosts(webCosts);
  const assumptions = overrides === undefined ? null : resolveChannelDownside(input, overrides);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!supportedTicketPair(input.monthlyUsd, input.annualUsd) ||
      !supportedTicketPair(mix.webMonthlyUsd, mix.webAnnualUsd, webRates.minimumChargeUsd)) {
    return { reason: 'unsupported_price' };
  }
  const { monthlyWebPct, annualWebPct } = mix;
  const plan = withMarginFloor(input);
  const alternative = assumptions ?
    { ...plan, iosMonthlyPct: assumptions.remainingIosMonthlyPct, iosAnnualPct: assumptions.remainingIosAnnualPct } : plan;
  const profile = assumptions && Object.entries(channelDownsideFields).some(([key, source]) =>
    key.startsWith('web') && assumptions[key] !== input[source]) ? assumptions : null;
  const web = {
    ...webCosts, mix, profile,
    monthlyFeeCents: webPaymentCents(mix.webMonthlyUsd, webCosts.salesTaxPct),
    annualFeeCents: webPaymentCents(mix.webAnnualUsd, webCosts.salesTaxPct),
  };
  const current = scenarioModel(plan);
  const storeStress = stressScenario(plan);
  const base = scenarioModel(alternative, { web });
  const monthly = stressModel(alternative, web, 'monthly');
  const annual = stressModel(alternative, web, 'annual');
  const worst = monthly.profit <= annual.profit ? monthly : annual;
  const mixedModels = [base, monthly, annual];
  const outcomes = mixedModels.map(model => model.result);
  const thresholds = outcomes.map(result => result.targetPaying);
  const currentProfit = current.profit * (base.scale / current.scale);
  const change = base.profit - currentProfit;

  // Vary web adoption holding the conditional remaining-store mix fixed.
  // These ranges compare earnings and do not establish attainable shares.
  const deltaAt = (monthlyWebPct, annualWebPct) => scenarioModel(alternative, {
    web: { ...web, mix: { ...mix, monthlyWebPct, annualWebPct } },
  }).profit - currentProfit;
  const parity = input.paying ? {
    sameShare: profitParityRange(deltaAt(0, 0), deltaAt(100, 100)),
    monthlyShare: profitParityRange(deltaAt(0, annualWebPct), deltaAt(100, annualWebPct)),
    annualShare: profitParityRange(deltaAt(monthlyWebPct, 0), deltaAt(monthlyWebPct, 100)),
  } : null;
  const paid = BigInt(input.paying);
  const half = Math.floor(plan.paying / 2);
  const withoutWebSales = { ...web, mix: { ...mix, monthlyWebPct: 0, annualWebPct: 0 } };
  const withoutStoreSales = { ...web, mix: { ...mix, monthlyWebPct: 100, annualWebPct: 100 } };
  // Buyers can all choose either route while fixed web bills stay due.
  // Before payouts, acquisition and service costs are cadence-independent.
  const allStore = scenarioModel(plan, { web: withoutWebSales });
  const allWeb = scenarioModel(plan, { web: withoutStoreSales });
  const endpointFunding = model => ({
    requiredUsd: model.fundingUsd, shortfallUsd: model.fundingGapUsd, covered: model.result.reserveCovered,
  });
  const allStoreFunding = endpointFunding(allStore);
  const allWebFunding = endpointFunding(allWeb);
  const funding = base.fundingForAnyChannelMix();
  const mixedFundingUsd = Math.max(...mixedModels.map(model => model.fundingUsd));
  const mixedFundingGapUsd = Math.max(...mixedModels.map(model => model.fundingGapUsd));
  const mixedReserveCovered = outcomes.every(result => result.reserveCovered);
  const channels = base.channels.map(({ channel, cadence, weight, gross, fees }) => ({
    channel, cadence, paying: base.display((base.scale / channelWeight) * weight * paid),
    grossUsd: base.display(gross * paid), feesUsd: base.display(fees * paid),
  }));
  return {
    ...(assumptions ? {
      assumptions,
      // A changed store mix is still a valid hypothetical forecast. Identify
      // when it would require more than migration of the original customers.
      migrationFeasible: {
        monthly: input.annualPct === 100 ? null : canShiftToWeb(input.iosMonthlyPct, alternative.iosMonthlyPct, monthlyWebPct),
        annual: input.annualPct === 0 ? null : canShiftToWeb(input.iosAnnualPct, alternative.iosAnnualPct, annualWebPct),
      },
      constraints: { bankCostsSharedAcrossChannels: true, parityHoldsRemainingStoreMixFixed: true },
    } : {}),
    store: {
      ...current.result, stressProfitUsd: storeStress.profitUsd, stressMarginPct: storeStress.marginPct,
      stressLaunchReserveUsd: storeStress.launchReserveUsd, stressShortfallUsd: storeStress.shortfallUsd,
      stressReserveCovered: storeStress.reserveCovered,
      meetsMargins: current.result.meetsTarget && storeStress.meetsTarget,
    },
    blended: {
      ...base.result, stressProfitUsd: worst.result.profitUsd,
      stressMarginPct: input.paying ? Math.min(monthly.result.marginPct, annual.result.marginPct) : null,
      stressCadence: worst === monthly ? 'monthly' : 'annual',
      stressLaunchReserveUsd: Math.max(...outcomes.map(result => result.launchReserveUsd)),
      stressShortfallUsd: Math.max(...outcomes.map(result => result.shortfallUsd)),
      stressReserveCovered: mixedReserveCovered,
      stressFundingUsd: mixedFundingUsd,
      stressFundingGapUsd: mixedFundingGapUsd,
      marginPaying: thresholds.includes(null) ? null : Math.max(...thresholds),
      meetsMargins: outcomes.every(result => result.meetsTarget),
      meetsStressMargin: monthly.result.meetsTarget && annual.result.meetsTarget,
      profitChangeUsd: base.display(change), preservesStoreProfit: input.paying ? change >= 0n : null,
    },
    funding,
    downside: {
      halfAdoption: mixedDemandCase({ ...alternative, paying: half }, web),
      noWebSales: { ...mixedDemandCase(plan, withoutWebSales, allStore), funding: allStoreFunding },
      allWebSales: { ...mixedDemandCase(plan, withoutStoreSales, allWeb), funding: allWebFunding },
      halfAdoptionNoWebSales: mixedDemandCase({ ...plan, paying: half }, withoutWebSales),
      halfAdoptionAllWebSales: mixedDemandCase({ ...plan, paying: half }, withoutStoreSales),
    },
    firstWebFeesUsd: {
      expected: firstWebFees(base, web, paid),
      allMonthly: firstWebFees(monthly, web, paid),
      allAnnual: firstWebFees(annual, web, paid),
    },
    noSales: scenario({ ...plan, paying: 0 }, { web }),
    parity,
    channels,
    expectedWebSharePct: Number(base.webWeight) * 100 / Number(channelWeight),
  };
}

export function annualPriceWindow(input) {
  validateScenario(input);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  if (input.monthlyUsd >= monthlyCeiling) return { reason: 'monthly_ceiling' };
  const highest = Math.min(annualCeiling * 100, 12 * Math.round(input.monthlyUsd * 100)) - 1;
  return priceWindow(input, 'annualUsd', 1, highest);
}

export function monthlyPriceWindow(input) {
  validateScenario(input);
  if (costIssues(input).length) return { reason: 'missing_costs' };
  if (!input.paying) return { reason: 'no_subscribers' };
  if (input.annualUsd >= annualCeiling) return { reason: 'annual_ceiling' };
  // A yearly purchase must save at least one cent over twelve monthly bills.
  const lowest = Math.floor(Math.round(input.annualUsd * 100) / 12) + 1;
  return priceWindow(input, 'monthlyUsd', lowest, monthlyCeiling * 100 - 1);
}

// Hold demand and store mix fixed. Search whole cents, checking the exact
// operating result, including any binding provider minimum. At fixed usage
// the expected-margin inequality is linear in either ticket. It can slope
// down for a cadence with unusually high fees. With positive costs, the
// stress test can only pass if a higher ticket helps or leaves it unchanged.
function priceWindow(input, field, lowest, highest) {
  const { minimumMarginPct } = withMarginFloor(input);
  const at = cents => ({ ...input, [field]: cents / 100, minimumMarginPct });
  const covers = cents => stressScenario(at(cents)).meetsTarget;
  const meets = cents => scenario(at(cents)).meetsTarget;
  function first(low, high, passes) {
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (passes(middle)) high = middle;
      else low = middle + 1;
    }
    return low;
  }
  if (!covers(highest)) return { reason: 'stress_margin' };
  const floor = first(lowest, highest, covers);
  const lower = meets(floor);
  const upper = meets(highest);
  if (!lower && !upper) return { reason: 'base_margin' };
  return {
    minimumUsd: (lower ? floor : first(floor, highest, meets)) / 100,
    maximumUsd: (upper ? highest : first(floor, highest, cents => !meets(cents)) - 1) / 100,
    minimumMarginPct, stressMarginPct: stressPolicy.marginPct,
  };
}

export function budgetIssues(input, result) {
  const issues = [];
  if (input.monthlyUsd >= monthlyCeiling || input.annualUsd >= annualCeiling || result.annualSavingUsd <= 0) {
    issues.push('competitive_price_or_annual_discount');
  }
  issues.push(...costIssues(input));
  if (input.minimumMarginPct < proposal.minimumMarginPct || !result.base.meetsTarget) issues.push('base_margin');
  if (!result.full.coversCosts) issues.push('full_allowance_loss');
  else if (!result.stress.meetsTarget) issues.push('stress_margin');
  if (!result.base.reserveCovered) issues.push('launch_reserve');
  return issues;
}

export function evaluate(input) {
  validateScenario(input);
  const base = scenario(input);
  const full = scenario(input, { fullUse: true });
  const stress = stressScenario(input);
  const freeBank = scenario(input, { freeBank: true });
  const slow = stressScenario({ ...input, paying: Math.floor(input.paying / 2) });
  const noSales = scenario({ ...input, paying: 0 });
  return {
    base, full, stress, freeBank, slow, noSales,
    annualSavingUsd: Number(units(input.monthlyUsd) * 12n - units(input.annualUsd)) / 10000,
    annualEquivalentUsd: input.annualUsd / 12,
    conversionPct: 100 * input.paying / input.households,
  };
}
