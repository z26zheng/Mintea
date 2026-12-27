// USD, one calendar month, one subscription per household. No customer records.
// The public example is invented. Keep contract prices and observed cohorts private.
export const proposal = Object.freeze({
  monthlyUsd: 4.99, annualUsd: 44.99, includedItems: 3, includedCalls: 2,
  minimumMarginPct: 20,
});

export const example = Object.freeze({
  households: 10000, paying: 1000, ...proposal,
  annualPct: 70, iosMonthlyPct: 60, iosAnnualPct: 60, iosFeePct: 30, androidFeePct: 15, lossesPct: 3,
  avgItems: 2, avgCalls: 0.5, itemUsd: 0.40, callUsd: 0.08,
  legacyItems: 0, extraCalls: 0, minimumUsd: 0, otherProviderUsd: 0,
  freeServiceUsd: 0.04, paidServiceUsd: 0.15, acquisitionUsd: 4,
  retainedMonths: 20, fixedUsd: 600, reserveBudgetUsd: 0,
});

export const freeExample = Object.freeze({
  households: example.households,
  legacyItems: 0, pendingItems: 0, newItemsCap: 0, monthlyCallCap: 0,
  itemUsd: example.itemUsd, callUsd: example.callUsd, minimumUsd: 0, otherProviderUsd: 0,
  freeServiceUsd: example.freeServiceUsd, fixedUsd: example.fixedUsd,
  pendingCostsUsd: 0, reserveBudgetUsd: 0,
});

const integerRanges = {
  households: [1, 100000000], paying: [0, 100000000], legacyItems: [0, 1000000000], extraCalls: [0, 1000000000],
  includedItems: [1, 100], includedCalls: [0, 1000], retainedMonths: [1, 240],
  pendingItems: [0, 1000000000], newItemsCap: [0, 1000000000], monthlyCallCap: [0, 1000000000],
};
const percentFields = ['annualPct', 'iosMonthlyPct', 'iosAnnualPct', 'iosFeePct', 'androidFeePct', 'lossesPct', 'minimumMarginPct'];
const ticketFields = ['monthlyUsd', 'annualUsd'];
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

// Reject blanks, imprecise inputs and unknown fields. No customer or contract
// identifiers are accepted. Arithmetic stays exact through the release decision.
function validateFields(input, template, name) {
  const expected = Object.keys(template);
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      expected.length !== Object.keys(input).length || !expected.every(k => Object.hasOwn(input, k))) {
    throw new Error(`Use exactly the fields in the ${name} example.`);
  }
  for (const key of expected) {
    const value = input[key];
    const { min, max, precision } = fieldSpec(key);
    if (!Number.isFinite(value) || value < min || value > max || Number(value.toFixed(precision)) !== value) {
      throw inputError(`Check ${key}. Use a number from ${min} to ${max} with up to ${precision} decimal places.`, [key]);
    }
  }
}

export function validateScenario(input) {
  validateFields(input, example, 'pricing');
  if (input.paying > input.households) {
    throw inputError('Paying households cannot exceed all households.', ['paying', 'households']);
  }
  if (input.avgItems > input.includedItems) {
    throw inputError('Average paid logins cannot exceed included bank logins.', ['avgItems', 'includedItems']);
  }
  if (input.avgCalls > input.includedCalls) {
    throw inputError('Average paid calls cannot exceed included live calls.', ['avgCalls', 'includedCalls']);
  }
  if (max(pct(input.iosFeePct), pct(input.androidFeePct)) + pct(input.lossesPct) >= basis) {
    const fee = input.iosFeePct >= input.androidFeePct ? 'iosFeePct' : 'androidFeePct';
    throw inputError('The highest store fee plus reserves and losses must be below 100%.', [fee, 'lossesPct']);
  }
  return input;
}

export function validateFreeScenario(input) {
  validateFields(input, freeExample, 'free-launch');
  return input;
}

const basis = 10000n;
const pct = value => BigInt(Math.round(value * 100));
const units = value => BigInt(Math.round(value * 10000));
const max = (a, b) => a > b ? a : b;
const min = (a, b) => a < b ? a : b;
const ceil = (a, b) => (a + b - 1n) / b;

export function evaluateFreeLaunch(input) {
  validateFreeScenario(input);
  const billableItems = input.legacyItems + input.pendingItems + input.newItemsCap;
  const itemCost = BigInt(billableItems) * units(input.itemUsd);
  const callCost = BigInt(input.monthlyCallCap) * units(input.callUsd);
  const bank = max(units(input.minimumUsd), itemCost + callCost);
  const service = BigInt(input.households) * units(input.freeServiceUsd);
  const fixed = units(input.fixedUsd) + units(input.otherProviderUsd);
  const monthly = bank + service + fixed;
  const pending = units(input.pendingCostsUsd);
  const reserve = units(input.reserveBudgetUsd);
  const required = 3n * monthly + pending;
  const display = amount => Number(amount) / Number(basis);
  const blockers = [];
  if (!input.freeServiceUsd || !input.fixedUsd) blockers.push('missing_operating_cost');
  if ((billableItems > 0 && !input.itemUsd) || (input.monthlyCallCap > 0 && !input.callUsd)) {
    blockers.push('missing_unit_cost');
  }
  const costsKnown = blockers.length === 0;
  if (reserve < required) blockers.push('free_launch_reserve');
  return {
    billableItems, monthlyCallCap: input.monthlyCallCap,
    itemUsd: display(itemCost), callUsd: display(callCost), minimumTopUpUsd: display(bank - itemCost - callCost),
    bankUsd: display(bank), serviceUsd: display(service), fixedUsd: display(fixed), monthlyCostUsd: display(monthly),
    pendingCostsUsd: display(pending), launchReserveUsd: display(required),
    shortfallUsd: display(max(0n, required - reserve)), reserveCovered: costsKnown ? reserve >= required : null,
    fundedMonths: costsKnown ? Number(max(0n, reserve - pending) / monthly) : null, blockers,
  };
}

// Both inequalities must hold: revenue covers usage AND the contractual
// minimum. This also handles zero contribution and unreachable targets.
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

function scenario(input, { fullUse = false, freeBank = false } = {}) {
  const n = BigInt(input.households);
  const paid = BigInt(input.paying);
  const life = BigInt(input.retainedMonths);
  // Denominator covers annualization, payer mix, blended commissions, unit
  // quantities and acquisition amortization. Convert only for display.
  const scale = 12n * basis ** 4n * life;
  const dollars = value => units(value) * (scale / basis);
  const display = scaled => Number(scaled / scale) + Number(scaled % scale) / Number(scale);
  const annual = pct(input.annualPct);
  const annualTicket = dollars(input.annualUsd) / 12n;
  const monthlyTicket = dollars(input.monthlyUsd);
  const gross = fullUse ? min(monthlyTicket, annualTicket) :
    (monthlyTicket * (basis - annual) + annualTicket * annual) / basis;
  // Apply each commission to the revenue on that platform. Annual and
  // monthly households need not have the same platform mix.
  const fee = ios => pct(ios) * pct(input.iosFeePct) + (basis - pct(ios)) * pct(input.androidFeePct);
  const stores = fullUse ? gross * max(pct(input.iosFeePct), pct(input.androidFeePct)) / basis :
    (monthlyTicket * (basis - annual) * fee(input.iosMonthlyPct)
      + annualTicket * annual * fee(input.iosAnnualPct)) / (basis ** 3n);
  const losses = gross * pct(input.lossesPct) / basis;
  const net = gross - stores - losses;
  const acquisition = dollars(input.acquisitionUsd) / life;
  const paidService = dollars(input.paidServiceUsd);
  const freeService = dollars(input.freeServiceUsd);
  const spendFloor = dollars(input.minimumUsd);
  const fixed = dollars(input.fixedUsd) + dollars(input.otherProviderUsd);
  const links = units(fullUse ? input.includedItems : input.avgItems);
  const calls = units(fullUse ? input.includedCalls : input.avgCalls);
  const itemRate = dollars(input.itemUsd);
  const callRate = dollars(input.callUsd);
  const subscriptions = count => itemRate * (count * links + basis *
    (BigInt(input.legacyItems) + (freeBank ? n - count : 0n))) / basis;
  const refreshes = count => callRate * (count * calls + basis * BigInt(input.extraCalls)) / basis;
  const afterOperations = count => (net - acquisition - paidService) * count - freeService * (n - count) - fixed;
  const beforeBank = afterOperations(paid);
  const linked = subscriptions(paid);
  const refreshed = refreshes(paid);
  const bank = max(spendFloor, linked + refreshed);
  const profit = beforeBank - bank;
  const revenue = gross * paid;
  const target = pct(input.minimumMarginPct);
  const thresholds = (margin, minimumCount) => payingRequired(n, count => {
    const room = afterOperations(count) - gross * count * margin / basis;
    return [room - spendFloor, room - subscriptions(count) - refreshes(count)];
  }, minimumCount);
  const available = beforeBank - revenue * target / basis;
  const room = available - linked - refreshed;
  const atTarget = profit * basis >= revenue * target && revenue > 0n;
  const meetingCost = profit >= 0n;
  const reserve = -afterOperations(0n) + max(spendFloor, subscriptions(0n) + refreshes(0n));
  const launchReserve = 3n * reserve + paid * dollars(input.acquisitionUsd);
  return {
    grossUsd: display(revenue), storeUsd: display(stores * paid),
    reserveUsd: display(losses * paid), netUsd: display(net * paid),
    itemUsd: display(linked), callUsd: display(refreshed),
    minimumTopUpUsd: display(bank - linked - refreshed), bankUsd: display(bank),
    freeServiceUsd: display((n - paid) * freeService), paidServiceUsd: display(paidService * paid),
    acquisitionUsd: display(acquisition * paid), fixedUsd: display(fixed),
    profitUsd: display(profit), marginPct: revenue > 0n ? 100 * Number(profit) / Number(revenue) : null,
    perPaidNetUsd: display(net), perPaidBankUsd: display((itemRate * links + callRate * calls) / basis),
    bankBudgetUsd: display(available), bankHeadroomUsd: display(available - bank),
    // A committed minimum can include more calls at no extra cash cost.
    additionalItemsAtTarget: !atTarget || itemRate === 0n || freeBank ? null : Number(min(room / itemRate, n - paid)),
    breakEvenPaying: thresholds(0n, 0n), targetPaying: thresholds(target, 1n),
    launchReserveUsd: display(launchReserve), reserveCovered: dollars(input.reserveBudgetUsd) >= launchReserve,
    meetsTarget: atTarget, coversCosts: meetingCost,
  };
}

export function budgetIssues(input, result) {
  const issues = [];
  if (input.monthlyUsd >= 7 || input.annualUsd >= 60 || result.annualSavingUsd <= 0) {
    issues.push('competitive_price_or_annual_discount');
  }
  if (!input.itemUsd || (!input.callUsd && (input.includedCalls || input.extraCalls))) issues.push('missing_unit_cost');
  if (!input.fixedUsd || !input.freeServiceUsd || !input.paidServiceUsd) issues.push('missing_operating_cost');
  if (input.minimumMarginPct < proposal.minimumMarginPct || !result.base.meetsTarget) issues.push('base_margin');
  if (!result.full.coversCosts) issues.push('full_allowance_loss');
  if (!result.base.reserveCovered) issues.push('launch_reserve');
  return issues;
}

export function evaluate(input) {
  validateScenario(input);
  const base = scenario(input);
  const full = scenario(input, { fullUse: true });
  const freeBank = scenario(input, { freeBank: true });
  const slow = scenario({ ...input, paying: Math.floor(input.paying / 2) }, { fullUse: true });
  const noSales = scenario({ ...input, paying: 0 });
  return {
    base, full, freeBank, slow, noSales,
    annualSavingUsd: Number(units(input.monthlyUsd) * 12n - units(input.annualUsd)) / 10000,
    annualEquivalentUsd: input.annualUsd / 12,
    conversionPct: 100 * input.paying / input.households,
  };
}
