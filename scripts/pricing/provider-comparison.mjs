// Fictional inputs for the offline calculator. Use null for either unverified
// rate in a private scenario. A verified zero rate is allowed.
export const providerComparisonExample = Object.freeze({
  secondItemUsd: 0.34, secondCallUsd: 0.10,
  secondMinimumUsd: 140, secondItemMinimumUsd: 0, secondCallMinimumUsd: 0,
  secondItemPct: 40, secondCallPct: 40, additionalOtherProviderUsd: 25,
  secondLegacyItems: 0, secondUnsettledItems: 0, secondExtraCalls: 0, parallelSecondItems: 0,
});

function validateProviderComparison(scenario, assumptions) {
  const fields = Object.keys(providerComparisonExample);
  if (!assumptions || typeof assumptions !== 'object' || Array.isArray(assumptions) ||
      Object.keys(assumptions).length !== fields.length || !fields.every(key => Object.hasOwn(assumptions, key))) {
    throw new Error('Use the fields in the provider comparison example.');
  }
  const ranges = {
    secondItemPct: [100, 2], secondCallPct: [100, 2],
    secondLegacyItems: [scenario.legacyItems, 0], secondUnsettledItems: [scenario.unsettledItemCap, 0],
    secondExtraCalls: [scenario.extraCalls, 0], parallelSecondItems: [100000000000, 0],
  };
  for (const key of fields) {
    const value = assumptions[key];
    if (value === null && (key === 'secondItemUsd' || key === 'secondCallUsd')) continue;
    const [limit, precision] = ranges[key] ?? [1000000000, 4];
    if (!Number.isFinite(value) || value < 0 || value > limit || Number(value.toFixed(precision)) !== value) {
      throw Object.assign(new Error(`Check ${key}. Use a number from 0 to ${limit} with up to ${precision} decimal places.`), {
        fields: [key],
      });
    }
  }
  if (assumptions.secondMinimumUsd && (assumptions.secondItemMinimumUsd || assumptions.secondCallMinimumUsd)) {
    throw Object.assign(new Error('Use one shared minimum or separate login and call minimums for the second provider.'), {
      fields: ['secondMinimumUsd', 'secondItemMinimumUsd', 'secondCallMinimumUsd'],
    });
  }
}

// Accept the validated household scenario used by the ordinary forecast.
// This research compares provider expenses at the same ticket prices, paid
// mix and other operating costs, so the profit effect is the cost difference.
export function compareProviderCosts(scenario, assumptions = providerComparisonExample) {
  validateProviderComparison(scenario, assumptions);
  const scale = 10000n;
  const moneyScale = scale ** 2n;
  const units = value => BigInt(Math.round(value * 10000));
  const percentage = value => BigInt(Math.round(value * 100));
  const higher = (a, b) => a > b ? a : b;
  const lower = (a, b) => a < b ? a : b;
  const display = (value, denominator = moneyScale) =>
    Number(value / denominator) + Number(value % denominator) / Number(denominator);

  const paid = BigInt(scenario.paying);
  const outsideItems = units(scenario.legacyItems + scenario.unsettledItemCap);
  const outsideCalls = units(scenario.extraCalls);
  const secondOutsideItems = units(assumptions.secondLegacyItems + assumptions.secondUnsettledItems);
  const secondOutsideCalls = units(assumptions.secondExtraCalls);
  const parallelItems = units(assumptions.parallelSecondItems);
  const fullItems = paid * units(scenario.monthlyBillableItemsCap);
  const fullCalls = paid * units(scenario.monthlyBillableCallsCap);
  const missingFields = [];
  if (!scenario.itemUsd && (fullItems > 0n || outsideItems > 0n)) missingFields.push('itemUsd');
  if (!scenario.callUsd && (fullCalls > 0n || outsideCalls > 0n)) missingFields.push('callUsd');
  if (assumptions.secondItemUsd === null && (fullItems > 0n || secondOutsideItems + parallelItems > 0n)) {
    missingFields.push('secondItemUsd');
  }
  if (assumptions.secondCallUsd === null && (fullCalls > 0n || secondOutsideCalls > 0n)) missingFields.push('secondCallUsd');
  if (missingFields.length) return { reason: 'missing_rates', missingFields };

  const primary = scenario;
  const second = {
    itemUsd: assumptions.secondItemUsd ?? 0, callUsd: assumptions.secondCallUsd ?? 0,
    minimumUsd: assumptions.secondMinimumUsd, itemMinimumUsd: assumptions.secondItemMinimumUsd,
    callMinimumUsd: assumptions.secondCallMinimumUsd,
  };
  const baselineOther = units(scenario.otherProviderUsd) * scale;
  const twoProviderOther = baselineOther + units(assumptions.additionalOtherProviderUsd) * scale;

  function invoice(rates, items, calls) {
    const itemUsage = items * units(rates.itemUsd);
    const callUsage = calls * units(rates.callUsd);
    const total = higher(units(rates.minimumUsd) * scale,
      higher(itemUsage, units(rates.itemMinimumUsd) * scale) + higher(callUsage, units(rates.callMinimumUsd) * scale));
    return { total, report: {
      items: display(items, scale), calls: display(calls, scale), callsWithoutItems: calls > 0n && items === 0n,
      itemUsageUsd: display(itemUsage), callUsageUsd: display(callUsage),
      minimumTopUpUsd: display(total - itemUsage - callUsage), totalUsd: display(total),
    } };
  }

  // Keep the aggregate modeled volume intact. A fractional split can
  // understate the two bills because the floors apply independently.
  // Test the adjacent whole assignments on either side, clipping only to
  // the modeled total when the aggregate is itself a fractional average.
  function adjacent(volume, pct) {
    if (pct === 0 || pct === 100) return [pct === 0 ? 0n : volume];
    const numerator = volume * percentage(pct);
    const down = numerator / moneyScale * scale;
    const up = lower(volume, (numerator + moneyScale - 1n) / moneyScale * scale);
    return down === up ? [down] : [down, up];
  }

  function compare(items, calls, gross, grossScale) {
    const current = invoice(primary, items + outsideItems, calls + outsideCalls);
    const currentTotal = current.total + baselineOther;
    function row(route, firstBill, secondBill, nonbank, extraItems) {
      const bank = firstBill.total + (secondBill?.total ?? 0n);
      const total = bank + nonbank;
      const delta = currentTotal - total;
      return { total, report: {
        route, primary: firstBill.report, second: secondBill?.report ?? null,
        parallelSecondItems: display(extraItems, scale), parallelSecondItemUsageUsd: display(extraItems * units(second.itemUsd)),
        bankUsd: display(bank), nonbankUsd: display(nonbank), totalUsd: display(total),
        operatingProfitDeltaUsd: display(delta),
        operatingMarginDeltaPctPoints: gross === 0n ? null : display(delta * 100n * grossScale, moneyScale * gross),
      } };
    }
    const allocate = (route, secondItems, secondCalls) => row(route,
      invoice(primary, items - secondItems + outsideItems - secondOutsideItems,
        calls - secondCalls + outsideCalls - secondOutsideCalls),
      invoice(second, secondItems + secondOutsideItems + parallelItems, secondCalls + secondOutsideCalls),
      twoProviderOther, parallelItems);
    const costliest = rows => rows.reduce((worst, next) => next.total > worst.total ? next : worst);
    const split = costliest(adjacent(items, assumptions.secondItemPct).flatMap(secondItems =>
      adjacent(calls, assumptions.secondCallPct).map(secondCalls => allocate('split', secondItems, secondCalls))));
    const allPrimary = allocate('allPrimary', 0n, 0n);
    const allSecond = allocate('allSecond', items, calls);
    // The maximum of the sum of contractual floors and linear usage costs
    // occurs at a corner. Include both crossed corners when call and Item
    // routing cannot be controlled together.
    const worst = costliest([allPrimary, allSecond,
      allocate('primaryItemsSecondCalls', 0n, calls), allocate('secondItemsPrimaryCalls', items, 0n)]);
    return { grossRevenueUsd: display(gross, grossScale),
      primaryOnly: row('primaryOnly', current, null, baselineOther, 0n).report,
      split: split.report, allPrimary: allPrimary.report, allSecond: allSecond.report, worstRouting: worst.report };
  }

  // Match the store forecast's gross revenue denominator, including the
  // 28-day result priced at the less valuable of the longest billing terms.
  const monthly = units(scenario.monthlyUsd);
  const annual = units(scenario.annualUsd);
  const annualShare = percentage(scenario.annualPct);
  const monthHours = 745n;
  const annualHours = 8785n;
  const expectedGross = paid * (monthly * (scale - annualShare) * 12n + annual * annualShare);
  const stressGross = paid * 672n * lower(monthly * annualHours, annual * monthHours);
  return {
    expected: compare(paid * units(scenario.avgItems), paid * units(scenario.avgCalls), expectedGross, 12n * scale ** 2n),
    stress: compare(fullItems, fullCalls, stressGross, scale * monthHours * annualHours),
  };
}
