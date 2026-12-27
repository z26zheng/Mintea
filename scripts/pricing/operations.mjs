// US public list prices and workload assumptions, dated in OPERATING_COSTS.md.
// Pure numeric input. The same code runs offline, in the CLI and before SQL
// generation. Use vendor billing units, never customer or invoice details.
export const operatingGroups = [
  ['Traffic and deployment', [
    ['headroomPct', 'Busy month above normal (%)', 25, 0, 500],
    ['loadsPer100', 'Web loads per 100 households', 600],
    ['publicLoads', 'Public visits, bots and other loads', 20000],
    ['requestsPerLoad', 'CDN requests per load', 12, 1],
    ['kbPerLoad', 'Transferred KB per load', 1200, 1],
    ['seats', 'Deploying seats', 1, 1, 10000],
    ['buildMinutes', 'Standard build minutes', 600],
    ['otherMeteredUsd', 'Other credit-eligible Vercel use ($)', 0],
    ['bundleUsd', 'Bundle or other Vercel add-ons ($)', 5],
  ], 'Pro includes one seat. Average compressed delivery across repeat visits. Include CDN hits that reach browsers. Include public visits outside the app. Direct API traffic goes to Supabase.'],
  ['Database, storage and traffic', [
    ['productionHourlyUsd', 'Production compute per hour ($)', 0.0822],
    ['busyHourlyUsd', 'Busy compute per hour ($)', 0.1517],
    ['stageProjects', 'Additional running Micro projects', 1, 0, 100],
    ['databaseFloorGb', 'Allocated production disk (GB)', 32],
    ['dbMb', 'Database MB per household', 5],
    ['otherDiskGb', 'Extra billable disk on other projects (GB)', 0],
    ['fileGb', 'Other stored files (GB)', 5],
    ['receiptMb', 'Retained receipt MB per household', 8],
    ['receiptReadMb', 'Receipt MB read per household', 2],
    ['receiptLegs', 'Billed legs per receipt read', 2, 1, 2],
    ['apiMb', 'Other egress MB per household', 15],
    ['bankMb', 'Extra egress MB per payer', 35],
    ['cachedGb', 'Cached egress (GB)', 20],
    ['peoplePer100', 'Active people per 100 households', 140],
    ['invocations', 'Edge calls per household', 100],
    ['payerInvocations', 'Extra Edge calls per payer', 400],
    ['otherInvocations', 'Other calls including retries', 100000],
    ['recoveryUsd', 'Recovery and other database add-ons ($)', 0],
  ], 'Use full retained data, including history and indexes. Count people for Auth, monthly reads for traffic and stored receipts once. Include every project. Use prices for compute tiers that have passed a load test.'],
  ['Email, app releases and upkeep', [
    ['emailsPer100', 'Emails per 100 households', 120],
    ['emailsPerPayer', 'Extra emails per payer', 2],
    ['otherEmails', 'Other transactional emails', 1000],
    ['buildUsageUsd', 'Expo build use before credits ($)', 35],
    ['monitoringUsd', 'Monitoring, logs and alerts ($)', 30],
    ['toolsUsd', 'Mailbox, CI and tools ($)', 15],
    ['domainAnnualUsd', 'Domain renewal per year ($)', 20],
    ['playDueUsd', 'Unpaid Play signup, once ($)', 25],
  ], 'Budget for authentication peaks. The paid email plan removes the free daily limit. Enter zero for an already paid Play fee. Annual invoices are reserved upfront.'],
  ['People and business expenses', [
    ['workHours', 'Monthly maintenance hours', 10],
    ['hourlyUsd', 'Loaded cost per hour ($)', 50],
    ['otherPayrollUsd', 'Other payroll and benefits ($)', 0],
    ['securityUsd', 'Security and compliance ($)', 100],
    ['insuranceUsd', 'Insurance and legal ($)', 100],
    ['booksUsd', 'Accounting and administration ($)', 35],
    ['otherFixedUsd', 'Other overhead, tax and contingency ($)', 0],
    ['setupDueUsd', 'Other launch payments, once ($)', 0],
  ], 'Value founder time as well as paid work. Keep customer support per household, acquisition, payment fees and bank charges in the main assumptions. Enter only incremental shared costs here.'],
  ['Contracted prices', [
    ['platformUsd', 'Pro platform including one seat ($)', 20],
    ['organizationUsd', 'Supabase Pro organization ($)', 25],
    ['mailUsd', 'Resend Pro ($)', 20],
    ['mobileUsd', 'Expo Starter ($)', 19],
    ['appleAnnualUsd', 'Apple membership per year ($)', 99],
  ], 'US list prices. Change only for the same allowances. If metering, included quotas or credit terms change, revise the rate card before launch.'],
];

const operatingFields = operatingGroups.flatMap(([, fields]) => fields);
export const operatingExample = Object.freeze(Object.fromEntries(operatingFields.map(([key, , value]) => [key, value])));
export const operatingVersion = 'us-commercial-20261227-v1';

export function operatingSpec([key, , , min = 0, max = 100000000]) {
  const precision = key.endsWith('HourlyUsd') ? 5 : key.endsWith('Usd') ? 2 : 0;
  return { min, max, precision };
}

function validateOperations(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== operatingFields.length) throw new Error('Supply the complete operating worksheet.');
  for (const field of operatingFields) {
    const [key, name] = field;
    const { min, max, precision } = operatingSpec(field);
    const value = input[key];
    if (!Object.hasOwn(input, key) || !Number.isFinite(value) || value < min || value > max ||
        Number(value.toFixed(precision)) !== value) {
      throw Object.assign(new Error('Check ' + name + '. Use ' + min + ' to ' + max + ' with up to ' + precision + ' decimal places.'), { fields: [key] });
    }
  }
  if (input.busyHourlyUsd < input.productionHourlyUsd) {
    throw Object.assign(new Error('Busy compute must cover at least the regular hourly rate.'), { fields: ['busyHourlyUsd'] });
  }
}

const opCeil = (value, d) => (value + d - 1n) / d;
const opExcess = (value, allowance) => value > allowance ? value - allowance : 0n;
const opCents = amount => BigInt(Math.round(amount * 100));
const opUsd = cents => {
  if (cents > 100000000000n) throw new Error('Shared costs exceed the supported monthly budget.');
  return Number(cents) / 100;
};

// The next billing cycle can step up on either meter. Never extrapolate the
// final flat tier to an on-demand contract with a different rate card.
export function cdnTier(requests, kilobytes) {
  const tier = [[1000000, 1, 0], [10000000, 50, 20], [50000000, 50, 100], [150000000, 50, 300]]
    .find(([maxRequests, tb]) => requests <= maxRequests && kilobytes <= tb * 1000000000);
  if (!tier) throw new Error('CDN traffic exceeds the commercial tiers. Review on-demand rates before calculating a larger launch.');
  return { requests: tier[0], tb: tier[1], usd: tier[2] };
}

function operatingMonth(p, households, paying, busy, reserveMonths) {
  const h = BigInt(households);
  const buyer = BigInt(paying);
  const usage = (amount, divisor = 1n) => opCeil(amount * BigInt(100 + (busy ? p.headroomPct : 0)), 100n * divisor);
  const usd = field => opCents(p[field]);
  const loads = usage(h * BigInt(p.loadsPer100) + 100n * BigInt(p.publicLoads), 100n);
  const requests = loads * BigInt(p.requestsPerLoad);
  const transfer = loads * BigInt(p.kbPerLoad);
  const tier = cdnTier(requests, transfer);
  const builds = opCeil(usage(BigInt(p.buildMinutes)) * 14n, 10n);
  const metered = builds + usage(usd('otherMeteredUsd'));
  const hosting = usd('platformUsd') + BigInt(p.seats - 1) * 2000n + usd('bundleUsd') +
    opCents(tier.usd) + opExcess(metered, 2000n);

  // One organization credit across all running projects. 744 hours funds a
  // 31-day month. Disk is purchased by project, not pooled between projects.
  const hourly = BigInt(Math.round((busy ? p.busyHourlyUsd : p.productionHourlyUsd) * 100000));
  const compute = opCeil((hourly + BigInt(p.stageProjects) * 1344n) * 744n, 1000n);
  const disk = Math.max(p.databaseFloorGb, Number(usage(h * BigInt(p.dbMb), 1000n)));
  const diskCost = opCeil(BigInt(Math.max(0, disk - 8) + p.otherDiskGb) * 125n, 10n);
  const database = usd('organizationUsd') + opExcess(compute, 1000n) + diskCost + usd('recoveryUsd');

  const people = usage(h * BigInt(p.peoplePer100), 100n);
  const edge = usage(h * BigInt(p.invocations) + buyer * BigInt(p.payerInvocations) + BigInt(p.otherInvocations));
  const auth = opCeil(opExcess(people, 100000n) * 325n, 1000n);
  const functions = opCeil(opExcess(edge, 2000000n), 1000000n) * 200n;
  const cached = usage(BigInt(p.cachedGb));
  const api = usage(h * BigInt(p.apiMb) + buyer * BigInt(p.bankMb));
  const files = usage(BigInt(p.fileGb) * 1000n);
  const reads = usage(h * BigInt(p.receiptReadMb) * BigInt(p.receiptLegs));
  const stored = usage(h * BigInt(p.receiptMb));
  const fileCost = mb => opCeil(opExcess(mb, 100000n) * 213n, 100000n);
  const egressCost = mb => opCeil(opExcess(mb, 250000n) * 9n, 1000n);
  const traffic = fileCost(files) + egressCost(api) + opExcess(cached, 250n) * 3n;
  // Isolate the incremental bill after ordinary usage consumes its share of
  // the same allowance. It belongs in otherProviderUsd exactly once.
  const receipts = fileCost(files + stored) - fileCost(files) + egressCost(api + reads) - egressCost(api);
  const messages = usage(h * BigInt(p.emailsPer100) +
    100n * (buyer * BigInt(p.emailsPerPayer) + BigInt(p.otherEmails)), 100n);
  const mail = usd('mailUsd') + opCeil(opExcess(messages, 50000n), 1000n) * 90n;
  const buildsMobile = usd('mobileUsd') + opExcess(usage(usd('buildUsageUsd')), 4500n);
  const tools = usd('monitoringUsd') + usd('toolsUsd');
  const annual = usd('domainAnnualUsd') + usd('appleAnnualUsd');
  const annualMonthly = opCeil(annual, 12n);
  const months = BigInt(reserveMonths);
  const prepaidGap = opExcess(opCeil(months, 12n) * annual, months * annualMonthly);
  const pending = prepaidGap + usd('playDueUsd') + usd('setupDueUsd');
  const labor = usd('hourlyUsd') * BigInt(p.workHours) + usd('otherPayrollUsd');
  const business = usd('securityUsd') + usd('insuranceUsd') + usd('booksUsd') + usd('otherFixedUsd');
  const infrastructure = hosting + database + auth + functions + traffic + receipts + mail + buildsMobile + tools;
  const total = infrastructure + annualMonthly + labor + business;
  const meters = { requests, transfer, people, edge, cached, api, reads, stored, files, messages };
  if (Object.values(meters).some(value => value > BigInt(Number.MAX_SAFE_INTEGER))) {
    throw new Error('Reduce the operating workload to a measurable range.');
  }
  return {
    meters: { ...Object.fromEntries(Object.entries(meters).map(([k, value]) => [k, Number(value)])), disk, tier },
    monthlyUsd: { hosting: opUsd(hosting), database: opUsd(database), auth: opUsd(auth), edge: opUsd(functions),
      storageAndTraffic: opUsd(traffic), receipts: opUsd(receipts), email: opUsd(mail), mobile: opUsd(buildsMobile),
      monitoringAndTools: opUsd(tools), annualMemberships: opUsd(annualMonthly), labor: opUsd(labor), business: opUsd(business) },
    infrastructureUsd: opUsd(infrastructure), operatingUsd: opUsd(total),
    fixedUsd: opUsd(total - receipts), receiptUsd: opUsd(receipts),
    annualAdvanceUsd: opUsd(prepaidGap), pendingCostsUsd: opUsd(pending),
  };
}

// The busy envelope stays funded through a slow month, zero sales, departure
// or opening at the cap. Holding the shared bill constant keeps every margin
// and reserve comparison on the same cost basis within the approved cohort.
export function projectOperations(input, { households, paying, payoutLagMonths, checkoutLimit = paying }) {
  validateOperations(input);
  if (![households, paying, payoutLagMonths, checkoutLimit].every(Number.isSafeInteger) ||
      households < 1 || households > 1e8 || paying < 0 || checkoutLimit < paying || checkoutLimit > households ||
      payoutLagMonths < 0 || payoutLagMonths > 24) throw new Error('Check the household count, checkout limit and payout lag.');
  const reserveMonths = Math.max(3, payoutLagMonths);
  const regular = operatingMonth(input, households, paying, false, reserveMonths);
  const busy = operatingMonth(input, households, checkoutLimit, true, reserveMonths);
  return { version: operatingVersion, households, paying, checkoutLimit, reserveMonths, regular, busy };
}

function operatingUnits(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1e9 || Number(value.toFixed(4)) !== value) {
    throw new Error('Check additional fees and unpaid costs. Use nonnegative amounts with up to four decimal places.');
  }
  return BigInt(Math.round(value * 10000));
}

export function operatingCoverage(operations, scenario, checkoutLimit, otherMonthlyUsd = 0, otherUnpaidUsd = 0) {
  let report;
  try {
    report = projectOperations(operations, { ...scenario, checkoutLimit });
  } catch {
    return ['invalid_operating_budget'];
  }
  const issues = [];
  const { busy } = report;
  if (!operations.platformUsd || !operations.organizationUsd || !operations.productionHourlyUsd ||
      !operations.mailUsd || !operations.mobileUsd || !operations.appleAnnualUsd ||
      !operations.loadsPer100 || !operations.peoplePer100 || !operations.dbMb || !operations.apiMb ||
      !operations.invocations || !operations.emailsPer100 || !operations.monitoringUsd ||
      !operations.securityUsd || !operations.insuranceUsd || !(operations.otherPayrollUsd || (operations.workHours && operations.hourlyUsd))) {
    issues.push('unverified_operating_costs');
  }
  if (scenario.fixedUsd < busy.fixedUsd ||
      operatingUnits(scenario.otherProviderUsd) < operatingUnits(busy.receiptUsd) + operatingUnits(otherMonthlyUsd) ||
      operatingUnits(scenario.pendingCostsUsd) < operatingUnits(busy.pendingCostsUsd) + operatingUnits(otherUnpaidUsd)) {
    issues.push('underfunded_operations');
  }
  return issues;
}

// Cost inputs are *additional* commitments here. Callers with existing all-in
// costs must first separate these from the shared bill, never stack both.
function addOperatingBill(input, busy) {
  const add = (amount, extra) => Number(operatingUnits(amount) + operatingUnits(extra)) / 10000;
  return { ...input, fixedUsd: busy.fixedUsd, otherProviderUsd: add(input.otherProviderUsd, busy.receiptUsd),
    pendingCostsUsd: add(input.pendingCostsUsd, busy.pendingCostsUsd) };
}

export function applyOperations(input, operations) {
  const { busy } = projectOperations(operations, { ...input, checkoutLimit: input.households });
  return addOperatingBill(input, busy);
}

// Reserve paid-like traffic only for households with a possible bank link.
// Multiple accounts can share one login. For a conservative upper bound,
// assign each billable login to a different household up to the cohort size.
export function freeOperatingLimit(input) {
  return Math.min(input.households, input.legacyItems + input.pendingItems + input.newItemsCap);
}

export function applyFreeOperations(input, operations, maximumBankTraffic = false) {
  const { busy } = projectOperations(operations, { households: input.households, paying: 0, payoutLagMonths: 3,
    checkoutLimit: maximumBankTraffic ? input.households : freeOperatingLimit(input) });
  return addOperatingBill(input, busy);
}

// Reprice every candidate. Both fixed plan steps and metered usage are
// monotone. An unpriced CDN tier cannot justify a larger enrollment.
export function freeOperatingCapacity(input, operations, evaluateFree) {
  const current = evaluateFree(applyFreeOperations(input, operations));
  if (current.maxFundedHouseholds === null) return null;
  let low = 0;
  let high = Math.min(100000000, Math.floor(input.reserveBudgetUsd / (3 * input.freeServiceUsd)) + 1);
  while (low < high) {
    const households = Math.floor((low + high + 1) / 2);
    let covered;
    try {
      covered = evaluateFree(applyFreeOperations({ ...input, households }, operations)).reserveCovered;
    } catch {
      // The starting point was validated above. Higher traffic can exceed
      // the rate card or supported arithmetic range.
      covered = false;
    }
    if (covered) low = households;
    else high = households - 1;
  }
  return low;
}
