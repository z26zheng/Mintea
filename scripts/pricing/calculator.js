// Embedded in one local, network-disabled document by scripts/pricing.mjs.
const get = id => document.getElementById(id);
const currency = Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const compact = Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const count = x => x === null ? 'Out of reach' : x.toLocaleString('en-US');
const percent = x => x === null ? 'No sales' : x.toFixed(2) + '%';
const quote = value => '$' + value.toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
// Funding uses the full precision of the budget inputs, including fractions
// of a cent. Show an amount the operator can enter to cover the requirement.
const fundingAmount = value => Math.round(value * 10000) % 100 === 0 ? money(value) : quote(value);
const possibleLogins = n => count(n) + (n === 1 ? ' extra possible billed login' : ' extra possible billed logins');
function money(value) {
  if (value === 0) return currency.format(0);
  if (Math.abs(value) < 0.005) return (value < 0 ? '−' : '') + '<$0.01';
  return currency.format(value);
}

function marginText(result, target) {
  if (result.marginPct !== null && !result.meetsTarget && Number(result.marginPct.toFixed(2)) >= target) {
    return '<' + percent(target);
  }
  return percent(result.marginPct);
}
const positive = value => value >= 0 ? 'up' : 'down';

const groups = [
  ['Households', [
    ['households', 'All households'], ['paying', 'Paying households'],
    ['monthlyUsd', 'Monthly price ($)'], ['annualUsd', 'Annual price ($)'],
    ['annualPct', 'Paying annually (%)'], ['minimumMarginPct', 'Target margin (%)'],
  ], 'Count every household you pay to serve, including inactive ones. One subscription covers the household.'],
  ['Bank connections', [
    ['includedItems', 'Included simultaneous bank logins'],
    ['monthlyBillableItemsCap', 'Monthly billed login ceiling'], ['avgItems', 'Average monthly billed logins'],
    ['itemUsd', 'Per login per month ($)'], ['legacyItems', 'Existing extra billed logins'],
    ['unsettledItemCap', 'Extra possible billed logins'],
    ['includedCalls', 'Included live calls'], ['monthlyBillableCallsCap', 'Billed calls per provider month'],
    ['avgCalls', 'Average paid calls'],
    ['callUsd', 'Per live call ($)'], ['extraCalls', 'Extra live calls'],
  ], 'Use the busiest provider month for the ceilings. Count both logins when a replacement is also billed. For extra possible billed logins, count unresolved charges across the entire service, including after cancellation. Exclude charges already in forecast billed usage or confirmed inventory. Include calls from overlapping quota periods and retries.'],
  ['Provider commitments', [
    ['minimumUsd', 'Shared minimum ($)'], ['itemMinimumUsd', 'Login minimum ($)'],
    ['callMinimumUsd', 'Live call minimum ($)'], ['otherProviderUsd', 'Additional monthly fees ($)'],
  ], 'Use either one shared minimum or individual minimums. Include commitments that apply even with no subscribers. Enter additive fees separately.'],
  ['Store fees and losses', [
    ['iosMonthlyPct', 'iOS share of monthly plans (%)'], ['iosAnnualPct', 'iOS share of annual plans (%)'],
    ['iosFeePct', 'iOS fee (%)'],
    ['androidFeePct', 'Android fee (%)'], ['lossesPct', 'Average deductions (%)'],
    ['worstLossesPct', 'Highest deductions (%)'],
  ], 'Include refunds, tax leakage and billing services as a share of gross revenue. Check each store and billing period separately. Full use takes the higher deduction rate.'],
  ['Operating costs', [
    ['freeServiceUsd', 'Per free household ($)'], ['paidServiceUsd', 'Per paying household ($)'],
    ['extraSupportUsd', 'Extra support per payer at full use ($)'],
    ['acquisitionUsd', 'Acquire one payer ($)'], ['retainedMonths', 'Paid lifetime (months)'],
    ['monthlyReplacementPct', 'Payers replaced each month (%)'], ['fixedUsd', 'Fixed monthly costs ($)'],
  ], 'Count hosting, payroll, compliance, support and overhead once. Include extra support at full use. Enter the share of subscribers who leave and are replaced at the same cost each month. Use zero only if replacements are excluded from the pilot.'],
  ['Cash before payouts', [
    ['payoutLagMonths', 'Months until payout'], ['pendingCostsUsd', 'Unpaid one-time costs ($)'],
    ['additionalPaidStarts', 'Other paid starts during the reserve period'],
    ['extraBankInvoices', 'Extra bank invoices'], ['otherProviderAdvanceUsd', 'Other provider advances ($)'],
    ['reserveBudgetUsd', 'Funded launch reserve ($)'],
  ], 'Use the slowest payout across all active channels, including web. Allow at least three months. Enter other paid starts beyond the initial cohort and the monthly replacements. The reserve adds all three. Budget any overlapping billed logins separately. Include extra bank invoices and other advances due above one bill per month.'],
  ['Free launch costs and limits', [
    ['pendingItems', 'Pending bank logins'], ['newItemsCap', 'Most extra logins billed in a month'],
    ['monthlyCallCap', 'Total monthly billable calls'],
  ], 'Include pending and new logins separately from legacy logins. Count all additional logins that could be billed in the busiest month, including replacements. Include retries in the free service call cap. Count unpaid invoices and setup once.'],
];
const controls = new Map();
const fieldLabels = new Map(groups.flatMap(([, entries]) => entries));
function element(tag, text) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}
for (const [title, entries, note] of groups) {
  const group = element('details');
  group.open = title === 'Households';
  group.append(element('summary', title));
  for (const [key, name] of entries) {
    const label = element('label', name);
    const field = element('input');
    field.type = 'number';
    field.autocomplete = 'off';
    field.id = key;
    const { min, max, precision } = fieldSpec(key);
    field.min = String(min);
    field.max = String(max);
    field.step = String(10 ** -precision);
    field.required = true;
    field.value = initial[key] ?? freeExample[key];
    field.addEventListener('input', render);
    controls.set(key, field);
    label.append(field);
    group.append(label);
  }
  group.append(element('small', note));
  get('fields').append(group);
}

const opInputs = new Map();
const opLabels = new Map(operatingFields.map(([key, name]) => [key, name]));
const costToggle = get('useOperations');
const sharedRows = [
  ['hosting', 'Vercel and CDN'], ['database', 'Supabase plan, compute and disk'],
  ['auth', 'Auth overage'], ['edge', 'Edge Functions'], ['storageAndTraffic', 'Other storage and traffic'],
  ['receipts', 'Receipts above shared quotas'], ['email', 'Resend'], ['mobile', 'Expo builds'],
  ['monitoringAndTools', 'Monitoring, CI and tools'], ['annualMemberships', 'Apple and domain, monthly share'],
  ['labor', 'Maintenance and payroll'], ['business', 'Business expenses'],
];
for (const [title, entries, note] of operatingGroups) {
  const group = element('details');
  const body = element('div');
  body.className = 'alternatives';
  group.append(element('summary', title));
  for (const entry of entries) {
    const [key, name] = entry;
    const spec = operatingSpec(entry);
    const label = element('label', name);
    const field = element('input');
    field.id = 'ops-' + key;
    field.type = 'number';
    field.required = true;
    field.autocomplete = 'off';
    field.min = String(spec.min);
    field.max = String(spec.max);
    field.step = String(10 ** -spec.precision);
    field.addEventListener('input', render);
    opInputs.set(key, field);
    label.append(field);
    body.append(label);
  }
  group.append(body, element('small', note));
  get('operatingFields').append(group);
}

function resetOperatingInputs() {
  for (const [key, field] of opInputs) field.value = operatingExample[key];
}

// Keep the private all-in version and the additional obligations of the
// itemized version separate. A toggle or a reset never stacks the same bill.
const operatingTotals = ['fixedUsd', 'pendingCostsUsd', 'otherProviderUsd'];
let costModes;
function resetOperatingMode() {
  const totals = Object.fromEntries(operatingTotals.map(key => [key, initial[key]]));
  costModes = { manual: totals, detailed: { ...totals, pendingCostsUsd: 0, otherProviderUsd: 0 } };
  costToggle.checked = itemizeByDefault;
  resetOperatingInputs();
  for (const key of operatingTotals) controls.get(key).value = costModes[itemizeByDefault ? 'detailed' : 'manual'][key];
}
resetOperatingMode();
costToggle.addEventListener('change', () => {
  const [before, after] = costToggle.checked ? ['manual', 'detailed'] : ['detailed', 'manual'];
  for (const key of operatingTotals) {
    costModes[before][key] = controls.get(key).value;
    controls.get(key).value = costModes[after][key];
  }
  render();
});
get('resetOperations').addEventListener('click', () => {
  resetOperatingInputs();
  render();
});

function renderOperatingReport(readings, ops) {
  controls.get('fixedUsd').disabled = costToggle.checked;
  for (const field of opInputs.values()) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
  }
  const { households, paying, payoutLagMonths } = readings;
  let projection;
  try {
    projection = projectOperations(ops, { households, paying, payoutLagMonths, checkoutLimit: households });
  } catch (error) {
    validationMessage('operationsError', error, opInputs, opLabels);
    get('operationsReport').hidden = true;
    if (costToggle.checked) controls.get('fixedUsd').value = '';
    return null;
  }
  validationMessage('operationsError');
  get('operationsReport').hidden = false;
  const { regular, busy, reserveMonths } = projection;
  get('typicalOperating').textContent = money(regular.operatingUsd);
  get('busyOperating').textContent = money(busy.operatingUsd);
  get('typicalInfra').textContent = money(regular.infrastructureUsd) + ' infrastructure';
  get('busyInfra').textContent = money(busy.infrastructureUsd) + ' infrastructure';
  const impact = get('operationsImpact');
  impact.className = costToggle.checked ? 'note' : 'note caution';
  impact.textContent = costToggle.checked ?
    'The forecast reserves the busy bill, including ' + money(busy.monthlyUsd.labor) +
    ' for maintenance and payroll. It allows ' + count(households) + ' households to use paid features plus ' +
    count(ops.headroomPct) + '% traffic headroom. Typical usage would leave ' +
    money(busy.operatingUsd - regular.operatingUsd) + ' more each month.' :
    'Comparison only. The model uses your manual totals. Turning on this worksheet replaces those three totals with its own cost assumptions and separate fields for additional obligations. Your manual amounts are preserved.';
  const body = get('operatingRows');
  body.replaceChildren();
  for (const [key, name] of [...sharedRows, [null, 'All shared expenses']]) {
    const tr = element('tr');
    const th = element('th', name);
    th.scope = 'row';
    tr.append(th);
    for (const data of [regular, busy]) tr.append(element('td', money(key ? data.monthlyUsd[key] : data.operatingUsd)));
    body.append(tr);
  }
  const bar = get('operatingBar');
  const legend = get('operatingLegend');
  bar.replaceChildren();
  legend.replaceChildren();
  for (const [name, value, color] of [
    ['Infrastructure', busy.infrastructureUsd, '#007057'], ['Payroll', busy.monthlyUsd.labor, '#68b788'],
    ['Other overhead', busy.monthlyUsd.business + busy.monthlyUsd.annualMemberships, '#c08744'],
  ]) {
    const slice = element('span');
    slice.style.width = (busy.operatingUsd ? 100 * value / busy.operatingUsd : 0) + '%';
    slice.style.background = color;
    bar.append(slice);
    const dot = element('i');
    dot.style.background = color;
    const item = element('span');
    item.append(dot, element('span', name + ' ' + money(value)));
    legend.append(item);
  }
  const m = busy.meters;
  get('operatingMeters').textContent = 'Busy month · ' + count(m.requests) + ' CDN requests, ' +
    count(m.transfer / 1000000) + ' GB web transfer, ' + count(m.disk) + ' GB production disk, ' +
    count(m.people) + ' active users, ' + count(m.edge) + ' Edge calls, ' +
    count((m.api + m.reads) / 1000) + ' GB uncached egress and ' + count(m.messages) + ' emails.';
  get('operatingFunds').textContent = 'The itemized budget allocates ' + money(busy.fixedUsd) +
    ' to fixed costs and ' + money(busy.receiptUsd) + ' to receipt overages. It adds ' + money(busy.pendingCostsUsd) +
    ' to the opening reserve, including ' + money(busy.annualAdvanceUsd) + ' above the annual fees already covered by ' +
    count(reserveMonths) + ' months. Additional fees and unpaid costs in Assumptions are added separately.';
  if (costToggle.checked) controls.get('fixedUsd').value = busy.fixedUsd;
  return ops;
}

function plot(input, data) {
  const svg = get('curve');
  svg.replaceChildren();
  const mobile = svg.clientWidth < 475;
  const width = mobile ? 372 : 650;
  const height = mobile ? 190 : 208;
  svg.style.aspectRatio = width + '/' + height;
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  const graphNode = (tag, attrs, label) => {
    const item = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) item.setAttribute(k, v);
    if (label !== undefined) item.textContent = label;
    svg.append(item);
  };
  const left = 76;
  const right = width - 32;
  const edge = Math.min(input.households, Math.max(1, Math.ceil(input.paying * 1.45),
    Math.ceil((data.base.targetPaying ?? data.base.breakEvenPaying ?? input.households) * 1.2),
    Math.ceil((data.stress.targetPaying ?? data.stress.breakEvenPaying ?? 0) * 1.1)));
  const steps = Math.min(60, edge);
  const xs = new Set(Array.from({ length: steps + 1 }, (_, i) => Math.round(i * edge / steps)));
  xs.add(input.paying);
  const points = [...xs].sort((a, b) => a - b).map(paying => {
    const at = { ...input, paying };
    return [paying, scenario(at).profitUsd, stressScenario(at).profitUsd];
  });
  const ys = points.flatMap(p => p.slice(1));
  const rawHigh = Math.max(0, ...ys);
  const rawLow = Math.min(0, ...ys);
  const rough = Math.max(0.01, (rawHigh - rawLow) / 4);
  const step = 10 ** Math.floor(Math.log10(rough));
  const tick = step * [1, 2, 5, 10].find(multiple => step * multiple >= rough);
  const top = Math.ceil(rawHigh / tick);
  const bottom = Math.floor(rawLow / tick);
  const high = top === bottom ? tick : top * tick;
  const low = bottom * tick;
  const x = k => left + (right - left) * k / edge;
  const y = value => 17 + (height - 48) * (high - value) / (high - low);
  for (let i = bottom; i <= (top === bottom ? 1 : top); i++) {
    const value = i * tick;
    if (i) graphNode('line', { x1:left, x2:right, y1:y(value), y2:y(value), stroke:'#e3ebe4' });
    graphNode('text', { x:left - 8, y:y(value) + 4, 'text-anchor':'end' },
      tick < 0.1 ? currency.format(value) : compact.format(value || 0));
  }
  graphNode('line', { x1:left, x2:right, y1:y(0), y2:y(0), class:'zero' });
  for (const k of new Set([0, Math.round(edge / 2), edge])) {
    graphNode('text', { x:x(k), y:height-7, 'text-anchor':k === edge ? 'end' : 'middle' }, count(k));
  }
  for (const column of [1, 2]) {
    graphNode('polyline', { points:points.map(p => x(p[0]) + ',' + y(p[column])).join(' '),
      class:column === 1 ? 'forecast' : 'stress' });
  }
  const xNow = x(input.paying);
  graphNode('line', { x1:xNow, x2:xNow, y1:15, y2:height-30, stroke:'#264f40', 'stroke-dasharray':'2 3' });
  for (const [value, color] of [[data.base.profitUsd, '#008964'], [data.stress.profitUsd, '#996132']]) {
    graphNode('circle', { cx:xNow, cy:y(value), r:5, fill:color, stroke:'white', 'stroke-width':2 });
  }
  const note = count(input.paying) + ' paying households shown. ' + (data.stress.breakEvenPaying === null ?
    'The heavy-use case cannot break even at this scale.' : 'The heavy-use case breaks even at ' +
      count(data.stress.breakEvenPaying) + ' paying households.');
  get('curveInfo').textContent = note;
  svg.setAttribute('aria-label', 'Operating result by paying households. ' + note);
}

function validationMessage(id, error, fields = controls, labels = fieldLabels) {
  get(id).textContent = error?.message.replace(/^Check (\w+)\./,
    (message, key) => labels.has(key) ? `Check ${labels.get(key)}.` : message) ?? '';
  for (const key of error?.fields ?? []) {
    const field = fields.get(key);
    if (!field) continue;
    field.setAttribute('aria-invalid', 'true');
    const description = field.getAttribute('aria-describedby');
    field.setAttribute('aria-describedby', description ? description + ' ' + id : id);
  }
}

const alternativeLabels = new Map([
  ['includedItems', 'Smaller login allowance'],
  ['paying', 'Expected paying households'],
  ['avgItems', 'Average billed logins'],
]);
const alternativeFields = new Map();
const changedAlternative = new Set();
for (const [key, name] of alternativeLabels) {
  const label = element('label', name);
  const field = element('input');
  const { min, precision } = fieldSpec(key);
  field.id = 'alternative-' + key;
  field.type = 'number';
  field.required = true;
  field.autocomplete = 'off';
  field.min = String(min);
  field.step = String(10 ** -precision);
  field.addEventListener('input', () => {
    changedAlternative.add(key);
    render();
  });
  alternativeFields.set(key, field);
  label.append(field);
  get('alternativeFields').append(label);
}
get('resetAlternative').addEventListener('click', () => {
  changedAlternative.clear();
  render();
});

function compareDemand(input, data) {
  const single = input.includedItems === 1;
  get('oneLogin').hidden = !single;
  get('alternatives').hidden = single;
  get('resetAlternative').hidden = single;
  if (single) {
    changedAlternative.clear();
    return;
  }
  const values = {};
  const replacements = input.monthlyBillableItemsCap - input.includedItems;
  // Track the main inputs until a field is edited. Never silently change
  // the operator's alternative if a later edit makes it invalid.
  for (const [key, field] of alternativeFields) {
    const max = key === 'includedItems' ? input.includedItems - 1 : key === 'paying' ? input.households :
      (Number.isInteger(values.includedItems) && values.includedItems > 0 && values.includedItems < input.includedItems
        ? values.includedItems : input.includedItems - 1) + replacements;
    field.max = String(max);
    if (!changedAlternative.has(key)) field.value = Math.min(max, input[key]);
    values[key] = field.valueAsNumber;
    field.removeAttribute('aria-invalid');
    field.setAttribute('aria-describedby', 'alternativeNote');
  }
  get('alternativeNote').textContent = (input.includedItems === 2 ? 'Compare one login' :
    'Compare 1 to ' + count(input.includedItems - 1) + ' logins') +
    ' with up to ' + count(input.households) + ' paying households. The average starts at current usage, capped at the smaller billing ceiling.';
  let result;
  try {
    result = compareSmallerPlan(input, values);
    if (result.reason) throw inputError('Enter all required costs in Assumptions.', []);
  } catch (error) {
    get('alternativeResults').hidden = true;
    validationMessage('alternativeError', error, alternativeFields, alternativeLabels);
    return;
  }
  validationMessage('alternativeError');
  get('alternativeResults').hidden = false;
  const loginText = n => count(n) + (n === 1 ? ' login' : ' logins');
  get('currentPlan').textContent = loginText(input.includedItems);
  get('smallerPlan').textContent = loginText(values.includedItems);
  const rows = get('demandRows');
  rows.replaceChildren();
  const average = x => x.toLocaleString('en-US', { maximumFractionDigits:4 });
  for (const [label, a, b, format] of [
    ['Paying households', input.paying, values.paying, count],
    ['Average billed logins', input.avgItems, values.avgItems, average],
    ['Billing ceiling', input.monthlyBillableItemsCap, result.monthlyBillableItemsCap, count],
    ['Monthly profit', data.base.profitUsd, result.profitUsd, money],
    ['Heavy-use profit', data.stress.profitUsd, result.stressProfitUsd, money],
    ['Launch reserve', data.base.launchReserveUsd, result.launchReserveUsd, fundingAmount],
  ]) {
    const row = element('tr');
    const title = element('th', label);
    title.setAttribute('scope', 'row');
    row.append(title, element('td', format(a)), element('td', format(b)));
    rows.append(row);
  }
  get('marginFloor').textContent = count(result.marginPaying);
  get('marginPolicy').textContent = percent(Math.max(input.minimumMarginPct, proposal.minimumMarginPct)) +
    ' expected and ' + percent(stressPolicy.marginPct) + ' at heavy use.';
  get('parityFloor').textContent = count(result.parityPaying);
  const change = result.parityPaying === null ? null : result.parityPaying - input.paying;
  get('parityChange').textContent = result.parityPaying === null ? 'Unattainable with this household count.' :
    change === 0 ? 'Keep the current paying household count.' :
      count(Math.abs(change)) + (change < 0 ? ' fewer' : ' more') +
      (Math.abs(change) === 1 ? ' payer' : ' payers') + ' than the current plan.';
  get('profitDifference').textContent = result.profitChangeUsd === 0 ? 'Expected monthly profit is unchanged.' :
    'Expected monthly profit ' + (result.profitChangeUsd < 0 ? 'falls by ' : 'rises by ') +
      money(Math.abs(result.profitChangeUsd)) + '.';
  get('demandDecision').textContent = !result.meetsMargins ?
    'The smaller plan falls short of at least one margin target.' :
    result.preservesProfit ? 'The smaller plan meets both margins and keeps at least the current profit.' :
      'The smaller plan meets both margins, but earns less than the current plan.';
}

const freeBankLimitFields = new Map([
  ['remainingItemCapacity', get('freeRemainingItemCapacity')],
  ['dispatchUnitsCap', get('freeDispatchUnitsCap')],
]);
const freeBankLimitLabels = new Map([
  ['remainingItemCapacity', 'remaining provider Item capacity'],
  ['dispatchUnitsCap', 'remaining lifetime dispatch allowance'],
]);
for (const field of freeBankLimitFields.values()) {
  field.value = '';
  field.addEventListener('input', render);
}

function renderFreeBankCapacity(input) {
  const limits = {};
  for (const [key, field] of freeBankLimitFields) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
    limits[key] = field.value === '' && !field.validity?.badInput ? null : field.valueAsNumber;
  }
  let result;
  try {
    result = evaluateFreeBankCapacity(input, limits);
  } catch (error) {
    validationMessage('freeBankCapacityError', error, freeBankLimitFields, freeBankLimitLabels);
    get('freeBankCapacityResults').hidden = true;
    return;
  }
  validationMessage('freeBankCapacityError');
  get('freeBankCapacityResults').hidden = false;
  const cash = get('freeBankFinancial');
  const constrained = get('freeBankWithinLimits');
  const { financial, withinEnteredLimits, baseline } = result;
  if (!financial) {
    cash.textContent = baseline.reserveCovered === false ?
      fundingAmount(baseline.shortfallUsd) + ' still to fund with zero new logins.' :
      result.blockers.includes('missing_item_rate') ? 'Enter a confirmed per-login rate to size new connections.' :
        'Complete the free operating costs and applicable bank rates to size new connections.';
    constrained.textContent = '';
    return;
  }
  const costText = estimate => fundingAmount(estimate.monthlyCostUsd) + ' per month and ' +
    fundingAmount(estimate.launchReserveUsd) + ' for three months including early and unpaid bills.';
  cash.textContent = 'Cash covers ' + possibleLogins(financial.newItemsCap) +
    ' for ' + count(input.households) + ' households at ' + costText(financial);
  if (!withinEnteredLimits) {
    constrained.textContent = 'Enter both provider and dispatch limits to apply them to this estimate.';
    return;
  }
  const cap = withinEnteredLimits.newItemsCap;
  const pairs = withinEnteredLimits.maxFreshPairs;
  constrained.textContent = 'Together the entered limits cover ' + possibleLogins(cap) +
    (cap === financial.newItemsCap ? '.' : ' at ' + costText(withinEnteredLimits)) +
    ' At two requests per setup, that funds at most ' + count(pairs) + (pairs === 1 ? ' new connection.' : ' new connections.');
  if (withinEnteredLimits.dispatchUnitsAboveCap > 0) {
    constrained.textContent += ' The entered dispatch allowance exceeds that cap by ' + count(withinEnteredLimits.dispatchUnitsAboveCap) + '.';
  }
}

function renderFree(original, ops) {
  let result, input, capacity, bankProjection;
  try {
    input = ops ? applyFreeOperations(original, ops) : original;
    result = evaluateFreeLaunch(input);
    if (ops) capacity = freeOperatingCapacity(original, ops, evaluateFreeLaunch);
    bankProjection = ops ? applyFreeOperations(original, ops, true) : input;
  } catch (error) {
    validationMessage('freeError', error);
    get('freeResults').hidden = true;
    return;
  }
  validationMessage('freeError');
  get('freeResults').hidden = false;
  get('freeMonthly').textContent = result.fundedMonths === null ? 'Monthly costs are incomplete' :
    money(result.monthlyCostUsd) + ' per month at the entered limits';
  get('freeRunway').textContent = result.fundedMonths === null ? '' :
    count(result.fundedMonths) + ' whole months funded after unpaid costs and ' +
      money(result.providerAdvancesUsd) + ' in extra provider payments. Recheck timing beyond month three.';
  get('freeCapacity').textContent = result.maxFundedHouseholds === null ? '' :
    !result.reserveCoversFixedObligations ? 'The reserve falls short of three months of fixed obligations, even before serving households.' :
      'Cash funds up to ' + count(result.maxFundedHouseholds) +
      (result.maxFundedHouseholds === 1 ? ' household' : ' households') + ' in total for three months at these costs.';
  if (ops && capacity !== null) {
    get('freeCapacity').textContent = 'Three months of cash cover ' + count(capacity) +
      ' households under these traffic rates at the selected compute tier and staffing. Verify capacity before adding households.';
  }
  const logins = result.billableItems === 1 ? 'billable bank login' : 'billable bank logins';
  const calls = result.monthlyCallCap === 1 ? 'billable call' : 'billable calls';
  get('freeSpend').textContent = count(result.billableItems) + ' ' + logins + ' and up to ' + count(result.monthlyCallCap) +
    ' ' + calls + ' per month.' + (result.fundedMonths === null ? '' :
      ' Three months including unpaid costs and early payments require ' + fundingAmount(result.launchReserveUsd) + '.');
  const explanations = {
    missing_operating_cost: 'Enter fixed overhead and the cost of serving a free household.',
    missing_unit_cost: 'Enter rates for every billable login and call.',
  };
  if (result.reserveCovered === false) explanations.free_launch_reserve = fundingAmount(result.shortfallUsd) + ' still to fund.';
  get('freeFunding').textContent = result.blockers.length ? result.blockers.map(key => explanations[key]).join(' ') :
    'Modeled funding requirement met. Review evidence and verify the spending limits separately.';
  renderFreeBankCapacity(bankProjection);
  if (ops) get('freeBankFinancial').textContent += ' For this comparison, reserve bank traffic for every household.';
}

function applyOffer(terms) {
  for (const [key, value] of Object.entries(terms)) controls.get(key).value = value;
  render();
}

function compareOffers(input) {
  const { minimumMarginPct: _, ...termsForPilot } = connectPilot;
  const options = [{ code: connectPilotCode, terms: termsForPilot }, ...connectOffers];
  const selected = options.find(({ terms }) => matchesOffer(input, terms));
  get('bundles').hidden = !selected;
  get('offerHint').textContent = selected ?
    'Each option shows profit at full use in a 28-day month and the bank bill. Connect allows up to 33 days per monthly term and 368 per year. The older comparisons use calendar terms.' :
    'Custom forecast. Changing a reviewed offer can alter the cost of existing bank connections.';
  if (!selected) {
    get('offerDetail').textContent = 'Keep these terms for your calculations. The bundle options require matching prices and billing limits.';
    return;
  }
  for (const { terms, code } of options) {
    const { includedItems: items, includedCalls: calls } = terms;
    const button = get(code === connectPilotCode ? 'offerCheck' : 'offer' + items + calls);
    const active = code === selected.code;
    const label = code === connectPilotCode ? '2 logins · 1 check, up to 2 attempts' : items + ' logins · ' + calls + (calls === 1 ? ' request' : ' requests');
    button.replaceChildren();
    button.append(element('span', label));
    button.setAttribute('aria-pressed', String(active));
    button.disabled = input.avgItems > items || input.avgCalls > terms.monthlyBillableCallsCap;
    if (button.disabled) {
      button.append(element('small', 'Entered usage exceeds this allowance.'));
      button.onclick = null;
      continue;
    }
    const choice = { ...withMarginFloor(input), ...terms };
    const base = scenario(choice);
    const stress = stressScenario(choice);
    const result = element('b', money(stress.profitUsd));
    result.className = positive(stress.profitUsd);
    const need = base.targetPaying === null || stress.targetPaying === null ? null :
      Math.max(base.targetPaying, stress.targetPaying);
    button.append(result, element('small', (active ? 'Selected · ' : '') +
      (need === null ? 'Margins out of reach' : count(need) + ' payers needed')),
      element('small', 'Bank bill ' + money(stress.bankUsd) + (code === connectPilotCode ? ' · Connect' : ' · Calendar comparison')));
    button.onclick = () => applyOffer(terms);
    if (active) {
      get('offerDetail').textContent = money(input.monthlyUsd) + ' monthly or ' + money(input.annualUsd) +
        ' annually per household. ' + (base.meetsTarget && stress.meetsTarget ?
          'Both margin targets met at the entered volume.' : 'One or both margins fall short at this volume.') +
        ' Cash required before payouts is ' + fundingAmount(base.launchReserveUsd) +
        (code === connectPilotCode ? ' before simultaneous linking and late approvals.' : '.');
    }
  }
}

const providerLabels = new Map([
  ['secondItemUsd', 'Second provider per login ($)'], ['secondCallUsd', 'Per live call ($)'],
  ['secondMinimumUsd', 'Shared minimum ($)'], ['secondItemPct', 'Share of logins (%)'],
  ['secondCallPct', 'Share of live calls (%)'], ['additionalOtherProviderUsd', 'New nonbank fees per month ($)'],
  ['secondItemMinimumUsd', 'Login minimum ($)'], ['secondCallMinimumUsd', 'Live call minimum ($)'],
  ['parallelSecondItems', 'Duplicate bank logins'], ['secondLegacyItems', 'Legacy logins moved'],
  ['secondUnsettledItems', 'Unresolved logins moved'], ['secondExtraCalls', 'Other calls moved'],
]);
const providerFields = new Map();
for (const [key, labelText] of providerLabels) {
  const label = element('label', labelText);
  const field = element('input');
  const percentage = key.endsWith('Pct');
  field.id = key;
  field.type = 'number';
  field.autocomplete = 'off';
  field.min = '0';
  field.max = percentage ? '100' : key.endsWith('Items') ? '100000000000' : '1000000000';
  field.step = percentage ? '0.01' : key.endsWith('Usd') ? '0.0001' : '1';
  field.required = true;
  field.addEventListener('input', render);
  label.append(field);
  get(providerFields.size < 6 ? 'providerFields' : 'providerAdvanced').append(label);
  providerFields.set(key, field);
}
function resetProvider() {
  for (const [key, field] of providerFields) {
    const rate = key === 'secondItemUsd' || key === 'secondCallUsd';
    field.value = isCustom ? (rate ? '' : 0) : providerComparisonExample[key];
  }
}
resetProvider();
get('resetProvider').addEventListener('click', () => { resetProvider(); render(); });

function renderProviderCosts(input, data) {
  get('providerContext').textContent = (isCustom ? 'Enter the second quote below. ' : 'Both rates are fictional. ') +
    'The first provider costs ' + quote(input.itemUsd) + ' per login and ' + quote(input.callUsd) +
    ' per live call. The main plan already counts ' + fundingAmount(input.otherProviderUsd) + ' in other monthly provider fees.';
  for (const field of providerFields.values()) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
  }
  const options = Object.fromEntries([...providerFields].map(([key, field]) => [key, field.value === '' &&
    (key === 'secondItemUsd' || key === 'secondCallUsd') ? null : field.valueAsNumber]));
  const results = get('providerResults');
  const rows = get('providerRows');
  results.hidden = true;
  rows.replaceChildren();
  let report;
  try {
    report = compareProviderCosts(input, options);
    if (report.reason) throw inputError('Enter the missing bank rates. Use zero only for a confirmed free unit.', report.missingFields);
  } catch (error) {
    validationMessage('providerError', error, providerFields, providerLabels);
    const advanced = get('providerAdvanced');
    if (error.fields?.some(key => [...providerFields.keys()].indexOf(key) >= 6) && advanced.parentElement) advanced.parentElement.open = true;
    return;
  }
  validationMessage('providerError');
  const { expected, stress } = report;
  const delta = expected.split.operatingProfitDeltaUsd;
  const downside = stress.worstRouting.operatingProfitDeltaUsd;
  const change = amount => amount === 0 ? 'no change' : money(Math.abs(amount)) + (amount < 0 ? ' less' : ' more');
  const combinedProfit = (base, row) => base.profitUsd + row.operatingProfitDeltaUsd;
  get('providerResult').textContent = 'With two providers, expected operating profit is ' +
    money(combinedProfit(data.base, expected.split)) + ' per month (' + change(delta) + '). ' +
    'At full use with the most expensive routing, it is ' + money(data.stress.profitUsd + downside) + ' over 28 days.';
  get('providerResult').className = delta < 0 || downside < 0 ? 'note caution' : 'note';
  for (const [label, period, format] of [
    ['First provider', expected, row => row.primary.totalUsd],
    ['Second provider', expected, row => row.second?.totalUsd ?? 0],
    ['Other provider fees', expected, row => row.nonbankUsd],
    ['Total at expected use', expected, row => row.totalUsd],
    ['Total at full use', stress, row => row.totalUsd],
    ['28-day operating profit', stress, row => combinedProfit(data.stress, row)],
  ]) {
    const tr = element('tr');
    const heading = element('th', label);
    heading.setAttribute('scope', 'row');
    tr.append(heading, element('td', money(format(period.primaryOnly))), element('td', money(format(period.split))));
    rows.append(tr);
  }
  get('providerStress').textContent = 'If the mix changes, total provider fees at full use could reach ' +
    money(stress.worstRouting.totalUsd) + '. This includes both contracts’ minimums and any duplicate logins.';
  const noLogin = row => row.primary.callsWithoutItems || row.second?.callsWithoutItems;
  get('providerWarning').textContent = noLogin(expected.split) || noLogin(stress.split) ?
    'Check the split. It sends calls to a provider with no assigned logins. Keep calls with the authorized connection.' :
    'The stress test allows the costliest split of calls and logins, even when that mix cannot occur. Confirm the provider that actually serves each bank.';
  results.hidden = false;
}

const packFields = new Map();
const packLabels = new Map([
  ['packUsd', 'Pack price ($)'], ['checksPerPack', 'Checks per pack'], ['extraAttemptsPerPack', 'Extra billed attempts per pack'],
  ['supportPerPackUsd', 'Support per pack ($)'], ['packFeePct', 'Store fee for packs (%)'], ['outstandingPacks', 'Outstanding packs'],
]);
for (const [key, name] of packLabels) {
  const label = element('label', name);
  const field = element('input');
  const { min, max, precision } = fieldSpec(key);
  field.type = 'number';
  field.id = key;
  field.autocomplete = 'off';
  field.min = String(min);
  field.max = String(max);
  field.step = String(10 ** -precision);
  field.required = true;
  field.addEventListener('input', render);
  label.append(field);
  get('packFields').append(label);
  packFields.set(key, field);
}
function resetPack() {
  for (const [key, field] of packFields) field.value = refreshPackExample[key];
}
resetPack();
get('resetPack').addEventListener('click', () => { resetPack(); render(); });

function renderRefreshPack(input) {
  for (const field of packFields.values()) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
  }
  const pack = Object.fromEntries([...packFields].map(([key, field]) => [key, field.valueAsNumber]));
  const section = get('packResults');
  section.hidden = true;
  const rows = get('packRows');
  rows.replaceChildren();
  let result;
  try {
    result = compareRefreshPack(input, pack);
    if (result.reason) throw inputError('Enter a positive live call rate and store fee to compare packs.',
      !pack.packFeePct ? ['packFeePct'] : []);
  } catch (error) {
    validationMessage('packError', error, packFields, packLabels);
    return;
  }
  validationMessage('packError');
  const { selected, all, targetPct } = result;
  const amount = n => n === null ? 'Out of reach' : money(n);
  const contribution = n => n < 0 ? '−' + quote(-n) : quote(n);
  const change = selected.contributionUsd;
  get('packVerdict').textContent = 'At ' + money(pack.packUsd) + ' for ' + count(pack.checksPerPack) +
    (pack.checksPerPack === 1 ? ' check' : ' checks') + ', one selected bank per check ' +
    (change < 0 ? 'loses ' + quote(-change) : change > 0 ? 'leaves ' + quote(change) : 'breaks even') +
    ' per pack before shared costs. ' + (selected.meetsTarget ? 'Meets' : 'Misses') + ' the ' +
    percent(targetPct) + ' contribution target.';
  get('packVerdict').className = selected.meetsTarget ? 'note' : 'note caution';
  get('packAll').textContent = count(all.banks) + (all.banks === 1 ? ' login' : ' logins') + ' per check';
  for (const [label, format, style] of [
    ['Billed attempts', row => count(row.billedAttempts)],
    ['Provider cost', row => fundingAmount(row.bankUsd)],
    ['Left before support and retries', row => contribution(row.beforeRetriesAndSupportUsd)],
    ['Left after support and retries', row => contribution(row.contributionUsd), row => positive(row.contributionUsd)],
    ['Break-even price', row => amount(row.breakEvenUsd)],
    ['Price for ' + percent(targetPct) + ' contribution', row => amount(row.targetPriceUsd)],
    ['Cost to honor outstanding packs', row => fundingAmount(row.redemptionCostUsd)],
  ]) {
    const tr = element('tr');
    const heading = element('th', label);
    heading.setAttribute('scope', 'row');
    tr.append(heading);
    for (const entry of [selected, all]) {
      const cell = element('td', format(entry));
      if (style) cell.className = style(entry);
      tr.append(cell);
    }
    rows.append(tr);
  }
  get('packFee').textContent = 'Using the higher store fee of ' + percent(result.commissionPct) + ' and losses of ' +
    percent(result.lossesPct) + ' leaves ' + quote(result.netUsd) + ' of each sale. Each billed attempt costs ' + quote(input.callUsd) + '.';
  const needed = selected.packsToCoverLogins;
  get('packFunding').textContent = 'At full use, keeping the included bank logins costs ' +
    fundingAmount(result.loginsUsd) + ' per household each month before minimums. ' +
    (needed === null ? 'These packs cannot cover that ongoing cost.' :
      'It takes at least ' + count(needed) + (needed === 1 ? ' single-bank pack' : ' single-bank packs') +
      ' sold each month just to cover those logins.');
  section.hidden = false;
}

function comparePrices(input) {
  const monthly = monthlyPriceWindow(input);
  const annual = annualPriceWindow(input);
  const noDemand = 'Enter a paid household count to estimate a price.';
  const band = range => range.reason ? 'No range' :
    money(range.minimumUsd) + ' to ' + money(range.maximumUsd);
  get('monthlyBand').textContent = band(monthly);
  get('annualBand').textContent = band(annual);
  const monthlyAdvice = {
    no_subscribers: noDemand,
    annual_ceiling: 'Choose an annual price below $60.',
    stress_margin: 'No monthly price below $7 clears the heavy-use margin with this annual price.',
    base_margin: 'No monthly price below $7 meets both margins with this annual price.',
  };
  const annualAdvice = {
    no_subscribers: noDemand,
    monthly_ceiling: 'Choose a monthly price below $7 to stay within the proposed price limits.',
    stress_margin: 'No discounted annual price under $60 clears the full-use safety margin. Reduce costs or test a larger paid cohort.',
    base_margin: 'No discounted annual price under $60 meets both cost targets at this monthly price.',
  };
  get('monthlyWindow').textContent = monthly.reason ? monthlyAdvice[monthly.reason] :
    'At ' + money(input.annualUsd) + ' per year, meeting ' + percent(monthly.minimumMarginPct) +
    ' expected and ' + percent(monthly.stressMarginPct) + ' heavy-use margins.';
  get('annualWindow').textContent = annual.reason ? annualAdvice[annual.reason] :
    'At ' + money(input.monthlyUsd) + ' per month, including a discount over twelve payments.';

  const test = compareMonthlyPrice(input);
  get('discountResults').hidden = Boolean(test.reason);
  if (test.reason) {
    get('discountNote').textContent = test.reason === 'no_discount' ?
      'The current monthly price is already $4.49 or less.' : test.reason === 'price_limits' ?
        'At $4.49 a month, the annual price must be below $53.88 to offer a saving.' : noDemand;
    return;
  }
  get('discountNote').textContent = 'Compare ' + money(input.monthlyUsd) + ' with ' + money(test.monthlyUsd) +
    ' per month. Keep the annual price at ' + money(input.annualUsd) + ' and the same bank limits.';
  get('discountProfit').textContent = money(test.profitUsd);
  get('discountDifference').textContent = test.preservesProfit ? 'No profit lost at current demand.' :
    money(-test.profitChangeUsd) + ' less each month';
  get('discountFloor').textContent = count(test.marginPaying);
  get('discountMargins').textContent = test.meetsMargins ? 'Both margins met at current demand.' :
    'At least one margin falls short at current demand.';
  get('discountParity').textContent = count(test.parityPaying);
  const extra = test.parityPaying === null ? null : Math.max(0, test.parityPaying - input.paying);
  get('discountDemand').textContent = extra === null ? 'Exceeds the available market or margin limits.' :
    extra === 0 ? 'No additional payers required.' : count(extra) + ' more than today’s forecast';
  get('discountCash').textContent = extra === null ? 'Unavailable' : fundingAmount(test.parityReserveUsd);
  get('discountFunding').textContent = extra === null ? '' : test.parityReserveCovered ?
    'Covered by entered cash.' : !input.reserveBudgetUsd ? 'No funding entered.' :
      fundingAmount(test.parityShortfallUsd) + ' still to fund';
  get('discountDecision').textContent = extra === null ?
    'At this scale the discount cannot meet both margins and preserve expected profit.' :
    'Test demand before offering a discount. Verify the share paying annually, acquisition costs and ability to connect at this volume. No prices have changed.';
}

const webCostControls = [
  ['monthlyOverheadUsd', get('webMonthlyOverhead')],
  ['perPayerUsd', get('webPerPayer')],
  ['setupUsd', get('webSetupCost')],
  ['salesTaxPct', get('webSalesTax')],
];
for (const [, field] of webCostControls) {
  field.value = '0';
  field.addEventListener('input', render);
}

const mixControls = ['webMonthlyUsd', 'webAnnualUsd', 'monthlyWebPct', 'annualWebPct'].map(key => [key, get(key)]);
const mixAssumptions = [
  ['remainingIosMonthlyPct', 'Apple share of monthly store plans (%)'],
  ['remainingIosAnnualPct', 'Apple share of annual store plans (%)'],
  ['webLossesPct', 'Expected web losses (%)'],
  ['webWorstLossesPct', 'Web losses at full use (%)'],
  ['webAcquisitionUsd', 'Cost per new web subscriber ($)'],
  ['webMonthlyReplacementPct', 'Web subscribers replaced each month (%)'],
  ['webRetainedMonths', 'Average paid months on web'],
].map(([key, title]) => {
  const source = channelDownsideFields[key];
  const { min, max, precision } = fieldSpec(source);
  const label = element('label', title);
  const field = element('input');
  Object.assign(field, {
    id: key, type: 'number', inputMode: precision ? 'decimal' : 'numeric',
    min, max, step: (1 / 10 ** precision).toFixed(precision), autocomplete: 'off',
  });
  field.addEventListener('input', render);
  label.append(field);
  get(key.startsWith('remaining') ? 'mixRemaining' : 'mixWebCosts').append(label);
  return { key, source, title, field };
});
function resetChannelCosts() {
  for (const { field } of mixAssumptions) field.value = '';
}
get('resetChannelCosts').addEventListener('click', () => { resetChannelCosts(); render(); });
function resetMix() {
  resetChannelCosts();
  for (const [key, field] of mixControls) field.value = String(blendedChannelExample[key]);
}
resetMix();
for (const [, field] of mixControls) field.addEventListener('input', render);
get('resetMix').addEventListener('click', () => { resetMix(); render(); });

function formatMixRange(range) {
  if (!range) return 'no share works';
  const { minimumPct: low, maximumPct: high } = range;
  if (low === high) return 'only ' + percent(low);
  if (low === 0 && high === 100) return 'any share works';
  if (low === 0) return 'at most ' + percent(high);
  if (high === 100) return 'at least ' + percent(low);
  return percent(low) + ' to ' + percent(high);
}

function compareSalesMix(input, webCosts) {
  const results = get('mixResults');
  const error = get('mixError');
  const rows = get('mixRows');
  const ranges = get('mixRanges');
  const downsideRows = get('mixDownsideRows');
  const track = get('mixTrack');
  const legend = get('mixLegend');
  results.hidden = true;
  for (const node of [rows, ranges, track, legend, downsideRows]) node.replaceChildren();
  const options = { webCosts };
  const invalid = new Set();
  for (const [key, field] of mixControls) {
    const value = field.valueAsNumber;
    const price = key.endsWith('Usd');
    const ceiling = key === 'webMonthlyUsd' ? 6.99 : price ? 59.99 : 100;
    if (!Number.isFinite(value) || value < (price ? 0.50 : 0) || value > ceiling || Number(value.toFixed(2)) !== value) {
      invalid.add(key);
    }
    options[key] = value;
  }
  if (!invalid.size && units(options.webMonthlyUsd) * 12n <= units(options.webAnnualUsd)) {
    invalid.add('webMonthlyUsd');
    invalid.add('webAnnualUsd');
  }
  for (const [key, field] of mixControls) {
    if (invalid.has(key)) {
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'mixError');
    } else {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    }
  }
  const overrides = { ...channelDownsideExample };
  const conditions = get('mixConditions');
  conditions.textContent = '';
  let channelError = '';
  for (const { key, source, title, field } of mixAssumptions) {
    field.placeholder = String(input[source]);
    field.removeAttribute('aria-invalid');
    field.setAttribute('aria-describedby', 'mixDefaults');
    if (field.value === '' && !field.validity?.badInput) continue;
    try {
      validateField(key, field.valueAsNumber, source);
      overrides[key] = field.valueAsNumber;
    } catch {
      const { min, max, precision } = fieldSpec(source);
      channelError ||= title + ' must be ' + (precision ?
        'between ' + min + ' and ' + count(max) + ' with up to ' + precision + ' decimal places.' :
        'a whole number from ' + min + ' to ' + max + '.');
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'mixError');
    }
  }
  error.textContent = invalid.size ? 'Use 0–100% and prices of at least $0.50, below $7 monthly and $60 yearly. The annual price must save money. Use up to two decimals.' :
    !webCosts ? 'Correct the web costs above to see the combined result.' : channelError;
  if (error.textContent) return;
  const changed = Object.values(overrides).some(value => value !== null);
  const report = changed ? compareChannelDownside(input, options, overrides) : compareBlendedChannels(input, options);
  if (report.reason) {
    error.textContent = report.reason === 'unsupported_price'
      ? 'Check that app prices are below $7 monthly and $60 annually, with a saving for the year.'
      : 'Complete the paid plan costs to see the combined result.';
    return;
  }
  const { blended: mix, store, funding, noSales, parity, channels, downside, firstWebFeesUsd } = report;
  const labels = { apple: 'Apple', play: 'Play', web: 'Web' };
  get('mixChart').hidden = !input.paying;
  if (input.paying) {
    for (const [key, label] of Object.entries(labels)) {
      const payers = channels.filter(row => row.channel === key).reduce((total, row) => total + row.paying, 0);
      const share = 100 * payers / input.paying;
      const part = element('span');
      part.style.width = share + '%';
      track.append(part);
      const item = element('span', label + ' ' + percent(share));
      item.className = key + 'Dot';
      legend.append(item);
    }
  }
  const verdict = get('mixVerdict');
  const requiresNewDemand = input.paying > 0 && changed && Object.values(report.migrationFeasible).includes(false);
  conditions.className = requiresNewDemand ? 'hold' : 'muted';
  if (changed) {
    conditions.textContent = (requiresNewDemand ?
      'This mix needs a different audience. Moving existing subscribers to web alone cannot produce it. ' :
      'Using separate channel assumptions. ') +
      'The profit comparison holds the remaining Apple share fixed as web adoption changes. ' +
      'The all-store downside uses the original store shares.';
  }
  const downsideCases = [
    ['Half as many subscribers', downside.halfAdoption],
    ['Everyone pays through stores', downside.noWebSales],
    ['Half subscribe, all through stores', downside.halfAdoptionNoWebSales],
    ['Everyone pays on the web', downside.allWebSales],
    ['Half subscribe, all on the web', downside.halfAdoptionAllWebSales],
  ];
  const downsidePassed = downsideCases.every(([, result]) => result.meetsMargins);
  verdict.className = !requiresNewDemand && mix.meetsMargins && downsidePassed &&
    mix.preservesStoreProfit && funding.covered ? 'note' : 'note hold';
  const comparison = !input.paying ? 'No subscriptions. Fixed costs and existing obligations still apply.' :
    mix.profitChangeUsd === 0 ? 'Monthly profit matches selling through stores alone.' :
      money(Math.abs(mix.profitChangeUsd)) + (mix.preservesStoreProfit ? ' more' : ' less') +
      ' monthly profit than stores alone at ' + money(store.profitUsd) + '.';
  verdict.textContent = comparison + (input.paying ? (mix.meetsMargins ?
    ' Both margin targets are met for the modeled mix.' : ' At least one margin falls short for the modeled mix.') +
    (downsidePassed ? '' : ' At least one downside case falls short.') : '') +
    (funding.covered ? ' Cash target covered.' : ' Cash target unfunded.');
  get('mixProfit').textContent = money(mix.profitUsd);
  get('mixProfit').className = positive(mix.profitUsd);
  get('mixChange').textContent = input.paying ?
    marginText(mix, Math.max(proposal.minimumMarginPct, input.minimumMarginPct)) + ' margin after ' + money(mix.storeUsd) + ' in channel fees' :
    'No revenue or margin';
  get('mixStress').textContent = money(mix.stressProfitUsd);
  get('mixStress').className = positive(mix.stressProfitUsd);
  get('mixMargin').textContent = input.paying ? 'Lowest margin across both plans is ' +
    marginText({ marginPct: mix.stressMarginPct, meetsTarget: mix.meetsStressMargin }, stressPolicy.marginPct) + '.' :
    'No paying households';
  const storeCash = downside.noWebSales.funding.requiredUsd;
  const webCash = downside.allWebSales.funding.requiredUsd;
  let cashScope = ' across ' + count(mix.reserveMonths) + ' months.';
  if (funding.requiredUsd > Math.max(storeCash, webCash, mix.stressFundingUsd)) {
    cashScope = ' for the most expensive sales mix.';
  } else if (storeCash > Math.max(webCash, mix.stressFundingUsd)) {
    cashScope = ' if everyone pays through stores.';
  } else if (webCash > Math.max(storeCash, mix.stressFundingUsd)) {
    cashScope = ' if everyone pays on the web.';
  }
  get('mixReserve').textContent = fundingAmount(funding.requiredUsd);
  get('mixCash').textContent = funding.covered ? 'Covers every mix of store and web sales at this subscriber count.' :
    fundingAmount(funding.shortfallUsd) + ' still to fund' + cashScope;
  get('mixNoSales').textContent = fundingAmount(noSales.noSalesCostUsd);
  get('mixNoSalesCash').textContent = fundingAmount(noSales.launchReserveUsd) + ' needed at launch if nobody pays';
  get('mixTarget').textContent = mix.marginPaying === null ? 'The current audience cannot meet both margins.' :
    count(mix.marginPaying) + ' of ' + count(input.households) + ' households need to subscribe to reach ' +
    percent(Math.max(input.minimumMarginPct, proposal.minimumMarginPct)) + ' expected margin and ' +
    percent(stressPolicy.marginPct) + ' at full use.';
  get('mixThreshold').textContent = parity ?
    'Web share needed to match store profit at this volume, assuming the same share for both plans — ' +
      formatMixRange(parity.sameShare) + '.' :
    'Enter a paying household count to find the web share that matches store profit.';
  get('mixDownside').hidden = !input.paying;
  get('mixFirstFees').textContent = input.paying ?
    'Fees on the first web payments are about ' + money(firstWebFeesUsd.expected) +
    ' at this mix, ' + money(firstWebFeesUsd.allMonthly) + ' with only monthly plans or ' +
    money(firstWebFeesUsd.allAnnual) + ' with only annual plans. For separately debited fees, use whole payments and include every collection before the first payout once in web setup.' : '';
  if (input.paying) {
    for (const [label, result] of downsideCases) {
      const row = element('div');
      row.className = 'compare';
      const description = element('div', label);
      description.append(element('small', count(result.paying) + (result.paying === 1 ? ' paying household' : ' paying households')));
      if (result.funding) description.append(element('small', fundingAmount(result.funding.requiredUsd) + ' cash needed'));
      const amount = element('b', money(result.stressProfitUsd));
      amount.className = result.meetsMargins ? 'up' : 'down';
      row.append(description, amount);
      downsideRows.append(row);
    }
  }
  if (parity) {
    for (const [name, share, bound] of [['monthly', options.monthlyWebPct, parity.annualShare],
      ['annual', options.annualWebPct, parity.monthlyShare]]) {
      const other = name === 'monthly' ? 'annual' : 'monthly';
      ranges.append(element('p', 'Match store profit with ' + percent(share) + ' of ' + name +
        ' plans on web. For the ' + other + ' group, ' + formatMixRange(bound) + '.'));
    }
  }
  for (const row of channels) {
    const line = element('tr');
    const heading = element('th', labels[row.channel] + ' · ' + row.cadence);
    line.setAttribute('role', 'row');
    heading.setAttribute('scope', 'row');
    heading.setAttribute('role', 'rowheader');
    line.append(heading);
    for (const text of [count(row.paying), money(row.grossUsd), money(row.feesUsd)]) {
      const cell = element('td', text);
      cell.setAttribute('role', 'cell');
      line.append(cell);
    }
    rows.append(line);
  }
  results.hidden = false;
}

function compareWebPrices(input) {
  const results = get('webComparisonResults');
  const metrics = get('webOffers');
  const titles = get('webTitles');
  const decision = get('webDecision');
  const error = get('webComparisonError');
  const status = get('webComparisonStatus');
  const costs = {};
  let valid = true;
  for (const [name, field] of webCostControls) {
    const amount = field.valueAsNumber;
    const limit = name === 'salesTaxPct' ? 100 : 1e9;
    if (Number.isFinite(amount) && amount >= 0 && amount <= limit && Number(amount.toFixed(2)) === amount) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    } else {
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'webComparisonError');
      valid = false;
    }
    costs[name] = amount;
  }

  results.hidden = true;
  metrics.replaceChildren();
  titles.replaceChildren();
  decision.textContent = '';
  status.textContent = '';
  error.textContent = valid ? '' : 'Enter costs from $0 to $1,000,000,000 in whole cents and a tax rate of 0–100% with up to two decimals.';
  compareSalesMix(input, valid ? costs : null);
  if (!valid) return;
  const comparison = compareWebChannel(input, costs);
  const unavailable = {
    missing_costs: 'Complete the paid plan costs to compare web billing.',
    no_subscribers: 'Enter a paying household count to compare web billing.',
    unsupported_price: 'Use at least $0.50 per charge, below $7 monthly and $60 annually, with an annual saving.',
  };
  if (comparison.reason) {
    status.textContent = unavailable[comparison.reason];
    return;
  }

  const { rows, lowestDiscountMatchingProfit: discount } = comparison;
  const target = rows.find(row => row.monthlyUsd === discount?.monthlyUsd && row.annualUsd === discount?.annualUsd);
  decision.className = target ? 'note' : 'note hold';
  decision.textContent = target ?
    money(target.monthlyUsd) + ' monthly or ' + money(target.annualUsd) +
      ' yearly is the lowest pair tested that cuts both prices, meets both margins and matches or beats app profit at this volume.' :
    'None of the lower price pairs tested meets both margins and keeps app profit at the current volume.';
  get('webBaseline').textContent = 'At ' + count(input.paying) +
    (input.paying === 1 ? ' paying household' : ' paying households') + ', the app forecast shows ' + money(comparison.currentProfitUsd) +
    ' in monthly profit and ' + money(comparison.currentFeesUsd) + ' in monthly store fees.';
  const cell = (text, scope, match) => {
    const node = element(scope ? 'th' : 'td', text);
    if (scope) node.setAttribute('scope', scope);
    node.setAttribute('role', scope === 'col' ? 'columnheader' : scope === 'row' ? 'rowheader' : 'cell');
    if (match) node.className = 'match';
    return node;
  };
  get('webComparisonTable').setAttribute('data-offers', String(rows.length));
  titles.append(cell('Web price', 'col'));
  for (const row of rows) {
    const price = cell(money(row.monthlyUsd) + '/mo', 'col', row === target);
    price.append(element('small', money(row.annualUsd) + '/yr'));
    titles.append(price);
  }
  const funding = amount => amount === null ? '' : amount === 0 ?
    'Covered by entered cash' : fundingAmount(amount) + ' still to fund';
  const metric = (label, read) => {
    const line = element('tr');
    line.setAttribute('role', 'row');
    line.append(cell(label, 'row'));
    for (const row of rows) {
      const [value, detail] = read(row);
      const amount = cell(value, null, row === target);
      if (detail) amount.append(element('small', detail));
      line.append(amount);
    }
    metrics.append(line);
  };
  metric('Expected monthly profit', row => [money(row.profitUsd)]);
  metric('Change from app profit', row => [(row.profitChangeUsd > 0 ? '+' : '') + money(row.profitChangeUsd)]);
  metric('Worst 28-day profit', row => [money(row.stressProfitUsd)]);
  metric('Monthly web fees', row => [money(row.feesUsd)]);
  metric('Fee per charge', row => [money(row.monthlyFeeUsd) + ' monthly', money(row.annualFeeUsd) + ' yearly']);
  metric('Payers for both margins', row => [count(row.marginPaying)]);
  metric('Payers to also match app profit', row => [count(row.parityPaying)]);
  metric('Cash at that payer count', row =>
    [row.parityCashUsd === null ? 'Unavailable' : fundingAmount(row.parityCashUsd),
      input.reserveBudgetUsd ? funding(row.parityShortfallUsd) : '']);
  // At the entered volume, all web prices have the same cash requirement.
  // Payouts are excluded until received. A lower hypothetical floor cannot
  // reduce the obligations at the original subscriber count.
  get('webCash').textContent = 'Cash needed for ' + count(input.paying) +
    (input.paying === 1 ? ' web subscription' : ' web subscriptions') + ' at any tested price is ' +
    fundingAmount(rows[0].launchReserveUsd) + '. ' + (input.reserveBudgetUsd ? funding(rows[0].shortfallUsd) : 'No funding entered') + '.';
  results.hidden = false;
}

const openingFields = new Map([
  ['minimumPaidServiceDays', get('openingServiceDays')], ['otherUnsettledItems', get('openingOtherItems')],
]);
const openingLabels = new Map([
  ['minimumPaidServiceDays', 'the minimum paid service days'], ['otherUnsettledItems', 'the other possible billed logins'],
]);
for (const [key, field] of openingFields) {
  field.value = initialOpening[key] ?? '';
  field.addEventListener('input', render);
}

// Match the server budget's separate provision for a late native approval.
// The calculator models one possible purchase per paying household. The
// private operator budget uses its independently verified checkout limit.
function openingCash(input, result) {
  if (result.reason || !matchesConnectPilot(withMarginFloor(input))) return null;
  const late = connectionCapacity(input, {
    ...result.openingAssumptions, minimumPaidServiceDays: 0,
  }).allNewStressLossFundingUsd;
  const required = units(result.allNewReserveUsd) + units(late);
  const shortfall = max(0n, required - units(input.reserveBudgetUsd));
  return { late, total: Number(required) / 10000, shortfall: Number(shortfall) / 10000 };
}

function compareConnections(input, result, cash = null) {
  const unavailable = get('connectionUnavailable');
  const action = get('modelConnectionCap');
  get('connectionResults').hidden = Boolean(result.reason);
  for (const name of ['connectionLateRow', 'connectionTotalRow', 'connectionTotalNote']) get(name).hidden = !cash;
  unavailable.hidden = !result.reason;
  action.hidden = true;
  action.onclick = null;
  if (result.reason) {
    unavailable.textContent = result.reason === 'no_subscribers' ?
      'Enter a paying household count to model everyone connecting at once.' :
      result.reason === 'missing_costs' ?
        'Enter the applicable bank rates, service costs and overhead to model connection costs.' : '';
    return;
  }
  unavailable.textContent = '';

  const first = result.allNewMinimum;
  get('openingMinimum').textContent = first ? count(first.paying) + ' of ' + count(input.households) : 'Out of reach';
  get('openingMinimumCash').textContent = first ?
    'Both margins require ' + possibleLogins(first.unsettledItemCap) + ' and ' + fundingAmount(first.launchReserveUsd) +
      (cash ? ' before the separate late approval provision at that count.' :
        ' in cash at that count. ' + (first.reserveCovered ? 'Cash covered.' : 'More cash needed.')) :
    'Even if every household paid, at least one margin would fall short.';
  get('connectionCurrent').textContent = 'The current forecast models ' + possibleLogins(result.unsettledItemCap) + ' across the service, including canceled plans.';
  get('connectionMarginLimit').textContent = result.marginLimit === null ? 'No fit, even at zero' : count(result.marginLimit);
  get('connectionFundedLimit').textContent = result.fundedLimit === null ? 'No fit, even at zero' : count(result.fundedLimit);
  get('connectionCohort').textContent = 'If all ' + count(input.paying) +
    ' paying households use their full billing allowance at once, allow one extra possible charge per new login and ' +
    possibleLogins(result.openingAssumptions.otherUnsettledItems ?? 0) + ' from other attempts. ' +
    'Each paying household earns ' + count(result.earnedDays) + (result.earnedDays === 1 ? ' day' : ' days') + ' of service. ' +
    'This models ' + possibleLogins(result.allNewCap) +
    (result.allNewCap > result.openingRequiredItemCap ? ' to keep the larger cap already entered.' : '.') + ' Existing billed logins and other costs stay in the forecast.';
  get('connectionStress').textContent = money(result.allNewStressProfitUsd) + ' · ' +
    (result.earnedDays === 0 ? 'No revenue earned' :
      marginText({ marginPct: result.allNewStressMarginPct, meetsTarget: result.allNewStressMeetsTarget }, stressPolicy.marginPct));
  get('connectionMargins').textContent = result.allNewMeetsMargins ? 'Both margins met.' : 'At least one margin falls short.';
  get('connectionCash').textContent = fundingAmount(result.allNewReserveUsd);
  get('connectionCashStatus').textContent = cash ? 'Excludes late approvals.' :
    result.allNewReserveCovered ? 'Covered by entered cash.' : 'More cash is needed.';
  if (cash) {
    get('connectionLate').textContent = fundingAmount(cash.late);
    get('connectionTotal').textContent = fundingAmount(cash.total);
    get('connectionTotalStatus').textContent = cash.shortfall > 0 ?
      fundingAmount(cash.shortfall) + ' still to fund.' : 'Both cash amounts are covered at this volume.';
    get('connectionTotalNote').textContent = 'This example allows ' + count(input.paying) +
      (input.paying === 1 ? ' checkout' : ' checkouts') + ', one per paying household. The other cash limits above exclude late approvals. ' +
      'Verify the full checkout cap, store fees, web costs, turnover and renewal funding in the private launch review.';
  }
  get('connectionRate').textContent = result.allNewRateCeilingUsd === null ? 'No rate fits' : quote(result.allNewRateCeilingUsd);

  action.hidden = result.unsettledItemCap === result.allNewCap || result.allNewCap > fieldSpec('unsettledItemCap').max;
  if (action.hidden) return;
  action.textContent = 'Model ' + possibleLogins(result.allNewCap);
  action.onclick = () => {
    controls.get('unsettledItemCap').value = result.allNewCap;
    render();
    get('connectionCurrent').focus();
  };
}

function renderOpening(input, issues) {
  const parameters = {};
  for (const [key, field] of openingFields) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
    parameters[key] = field.value === '' && !field.validity?.badInput ? null : field.valueAsNumber;
  }
  const summary = get('openingSummary');
  let opening;
  try {
    opening = connectionCapacity(input, parameters);
  } catch (error) {
    validationMessage('openingError', error, openingFields, openingLabels);
    compareConnections(input, { reason: 'invalid_opening' });
    summary.className = 'warn';
    summary.textContent = 'Check the opening assumptions.';
    return;
  }
  validationMessage('openingError');
  const openingIssues = openingCostIssues(input, opening);
  const cash = openingCash(input, opening);
  summary.className = issues.length || openingIssues.length || cash?.shortfall ? 'warn' : '';
  summary.textContent = opening.reason ? 'Enter a paying household count to check costs.' :
    !opening.allNewMeetsMargins ? 'Hold. If everyone connects at once, the ' + opening.earnedDays + '-day result is ' +
      money(opening.allNewStressProfitUsd) + ' and at least one margin falls short.' :
    cash?.shortfall ? 'Hold. Opening and late approvals together need ' + fundingAmount(cash.total) + ' in cash.' :
    !opening.allNewReserveCovered ? 'Hold. Connecting everyone needs ' + fundingAmount(opening.allNewReserveUsd) + ' in cash.' :
    openingIssues.includes('unreviewed_offer') ? 'Use a proposed Connect offer to check opening costs.' :
    openingIssues.includes('opening_exceeds_reviewed_cap') ? 'Allow for ' + possibleLogins(opening.allNewCap) + ' before opening.' :
    issues.length ? 'Check the monthly plan before opening.' :
    openingIssues.includes('opening_assumptions_unverified') ?
      'Modeled costs covered in the illustration. Enter service days and other possible charges before review.' :
      'Modeled costs covered. Verify actual provider terms and limits.';
  compareConnections(input, opening, cash);
}

function compareCohorts(input, original, ops) {
  const group = get('sizes');
  group.replaceChildren();
  get('sizeNote').textContent = 'Compare monthly profit at ' + percent(100 * input.paying / input.households) +
    ' paid adoption and ' + money(input.fixedUsd) + ' in fixed costs. Payer counts round down. Other commitments stay in place.';
  let sizes = cohortSensitivity(input);
  if (ops) {
    get('sizeNote').textContent = 'Monthly results at ' + percent(100 * input.paying / input.households) +
      ' paid adoption. Reprice traffic at each size. Compute tier and staff hours stay fixed. Verify both at the target scale.';
    sizes = sizes.map(row => {
      try {
        const next = applyOperations({ ...original, households: row.households, paying: row.paying }, ops);
        return cohortSensitivity(next).find(value => value.households === row.households);
      } catch {
        return { ...row, unsupported: true };
      }
    });
  }
  for (const cohort of sizes) {
    const chosen = cohort.households === input.households;
    const row = element('div');
    row.className = chosen ? 'size chosen' : 'size';
    row.setAttribute('role', 'listitem');
    const label = element('strong', count(cohort.households));
    label.append(element('small', count(cohort.paying) + ' paying' + (chosen ? ' · Current' : '')));
    row.append(label);
    if (cohort.unsupported) {
      row.append(element('small', 'Review rates for this larger workload.'));
      group.append(row);
      continue;
    }
    for (const [name, amount, style, format = money] of [
      ['Expected', cohort.profitUsd, positive(cohort.profitUsd)],
      ['Heavy use', cohort.stressProfitUsd, positive(cohort.stressProfitUsd)],
      ['Fixed limit', cohort.maximumFixedUsd, cohort.meetsMargins ? 'up' : 'down'],
      ['Cash needed', cohort.launchReserveUsd, '', fundingAmount],
    ]) {
      const field = element('b');
      field.className = style;
      field.append(element('small', name), element('span', amount === null ? 'None' : format(amount)));
      row.append(field);
    }
    group.append(row);
  }
  const first = sizes.find(c => c.households === 100);
  if (first.unsupported) {
    get('firstHundred').textContent = 'Review infrastructure pricing at 100 households.';
    return;
  }
  const allPay = stressScenario(ops ? applyOperations({ ...original, households: 100, paying: 100 }, ops) :
    { ...input, households: 100, paying: 100 });
  const fixed = first.maximumFixedUsd === null ?
    'Even zero fixed overhead cannot deliver both margins.' :
    'Both margins allow up to ' + money(first.maximumFixedUsd) + ' in monthly fixed costs.';
  get('firstHundred').textContent = 'At 100 households with ' + count(first.paying) + ' paying, ' +
    (first.meetsMargins ? 'the model meets both margins. ' : 'a pilot needs separate funding. ') + fixed +
    (allPay.coversCosts ? '' : ' Even with all 100 paying, heavy use loses ' + money(-allPay.profitUsd) + ' a month.');
}

function ratesAndAlternatives(input, data) {
  const offer = pilotAllowance(input);
  const trial = get('trial');
  const fewerCalls = offer.includedCalls < input.includedCalls;
  trial.hidden = !offer.includedItems || (offer.includedItems === input.includedItems && !fewerCalls);
  const allowanceAdvice = {
    missing_costs: 'Include the bank, store and operating costs to check the login allowance.',
    no_subscribers: 'Enter a paid household count to check the login allowance.',
    unsupported_offer: 'Custom scenario. The pilot requires a supported price and matching login and live request limits. Keep any extra billing commitments in your budget.',
    base_margin: 'Reducing the limit alone cannot fix the expected margin at current average use.',
    stress_margin: 'No supported allowance at or below these limits covers current average use and the full-use margin. Try better rates or a larger paying cohort.',
  };
  get('allowance').textContent = offer.reason ? allowanceAdvice[offer.reason] :
    (trial.hidden ? 'The full login allowance meets both margins. ' :
      'Test ' + count(offer.includedItems) + (offer.includedItems === 1 ? ' login' : ' logins') +
      (fewerCalls ? ' and one live balance request per household each month. ' :
        ' instead, with a monthly billing ceiling of ' + count(offer.monthlyBillableItemsCap) + '. ')) +
    'At full use in a 28-day month that leaves ' + money(offer.stressProfitUsd) + ' (' + percent(offer.stressMarginPct) +
    '). The reserve target is ' + fundingAmount(offer.launchReserveUsd) + '. Recheck demand before changing the offer.';
  if (!trial.hidden) {
    trial.textContent = fewerCalls ? 'Model 2 logins and 1 live request' :
      'Model ' + count(offer.includedItems) + (offer.includedItems === 1 ? ' bank login' : ' bank logins');
    trial.onclick = () => {
      controls.get('includedItems').value = offer.includedItems;
      controls.get('monthlyBillableItemsCap').value = offer.monthlyBillableItemsCap;
      if (fewerCalls) {
        controls.get('includedCalls').value = offer.includedCalls;
        controls.get('monthlyBillableCallsCap').value = offer.monthlyBillableCallsCap;
      }
      render();
      get('allowance').focus();
    };
  } else trial.onclick = null;
  const bounds = bankRateCeilings(input);
  for (const name of ['item', 'call']) {
    const key = name + 'Usd';
    const node = get(name + 'Ceiling');
    const rate = input[key];
    const cap = bounds[key];
    const unused = name === 'call' && !input.monthlyBillableCallsCap && !input.extraCalls;
    node.textContent = unused ? 'Unused' : bounds.reason ? 'More data needed' :
      cap === null ? 'No rate fits' : quote(cap);
    node.className = unused || bounds.reason ? '' : cap === null || rate > cap ? 'down' : 'up';
    get(name + 'Rate').textContent = unused ? 'No calls budgeted.' : 'Entered ' + quote(rate);
  }
  get('sponsorship').textContent = bounds.reason ? 'Enter provider rates, operating costs and a paid household count to estimate limits.' :
    (bounds.sponsoredItems === 0 ? 'No additional free bank logins fit both margin targets.' :
      'Up to ' + count(bounds.sponsoredItems) + ' extra bank logins fit both margin targets, at one per free household.') +
      ' Recheck retention, replacements, extra calls and cash funding before sponsoring any connections.';
  const rows = get('comparisons');
  rows.replaceChildren();
  const lifetime = Math.min(input.retainedMonths, stressPolicy.retainedMonths);
  get('stressSummary').textContent = '28-day month at full use with ' + count(lifetime) + (lifetime === 1 ? ' paid month' : ' paid months') +
    ' · ' + money(data.stress.profitUsd) + ' · ' + marginText(data.stress, stressPolicy.marginPct) +
    ' against a ' + stressPolicy.marginPct + '% target.';
  const comparisons = [
    ['Current assumptions', 'All included usage at the higher store fee.', data.stress],
    ['Another $0.25 in support per payer', 'Five percent of payers need ten extra minutes at $30 per hour.',
      input.extraSupportUsd <= fieldSpec('extraSupportUsd').max - 0.25 ?
        stressScenario({ ...input, extraSupportUsd: Number((input.extraSupportUsd + 0.25).toFixed(4)) }) : null],
    ['One extra billed login', 'One replacement per paying household beyond the ceiling.',
      input.monthlyBillableItemsCap < fieldSpec('monthlyBillableItemsCap').max ?
        stressScenario({ ...input, monthlyBillableItemsCap: input.monthlyBillableItemsCap + 1 }) : null],
    ['Cached balances only', 'Remove live calls from the paid allowance. Keep legacy calls and commitments.',
      input.monthlyBillableCallsCap ? stressScenario({ ...input, includedCalls: 0, avgCalls: 0, monthlyBillableCallsCap: 0 }) : null],
    ['Lower store fee', 'Apply the lower entered commission on both stores only if approved.',
      input.iosFeePct !== input.androidFeePct ? stressScenario({ ...input,
        iosFeePct: Math.min(input.iosFeePct, input.androidFeePct), androidFeePct: Math.min(input.iosFeePct, input.androidFeePct) }) : null],
  ];
  for (const [label, detail, outcome] of comparisons) {
    if (!outcome) continue;
    const row = element('div');
    row.className = 'compare';
    const heading = element('div');
    heading.append(element('strong', label), element('small', detail));
    const value = element('b', money(outcome.profitUsd));
    value.className = positive(outcome.profitUsd);
    value.append(element('small', marginText(outcome, stressPolicy.marginPct)));
    row.append(heading, value);
    rows.append(row);
  }
}

function showPaidResults(visible) {
  get('noResult').hidden = visible;
  get('summaryHero').hidden = !visible;
  for (const id of ['results', 'offersLink', 'providerLink', 'packLink', 'connectionLink', 'priceLink', 'webChannelLink', 'mixLink', 'scaleLink', 'demandLink', 'ratesLink', 'retentionLink', 'costsLink']) get(id).hidden = !visible;
  if (!visible) {
    get('webComparisonResults').hidden = true;
    get('mixResults').hidden = true;
    get('packResults').hidden = true;
    get('providerResults').hidden = true;
    const action = get('modelConnectionCap');
    action.hidden = true;
    action.onclick = null;
  }
}

function render() {
  for (const field of controls.values()) {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
  }
  const readings = Object.fromEntries([...controls].map(([key, field]) => [key, field.valueAsNumber]));
  const fromControls = template => Object.fromEntries(Object.keys(template).map(key => [key, readings[key]]));
  const original = fromControls(example);
  const values = Object.fromEntries([...opInputs].map(([key, field]) => [key, field.valueAsNumber]));
  const ops = renderOperatingReport(readings, values);
  const itemized = costToggle.checked;
  renderFree(fromControls(freeExample), itemized ? values : null);
  let input, data;
  try {
    if (itemized && !ops) throw new Error('Check the operating worksheet and household counts.');
    input = itemized ? applyOperations(original, ops) : original;
    data = evaluate(input);
    const missing = Object.values(requiredCostFields(input)).flat().filter(key => !input[key]);
    if (missing.length) {
      const names = missing.map(key => fieldLabels.get(key)).join(', ');
      throw inputError('Enter positive costs for ' + names + ' to calculate paid results.', missing);
    }
  } catch (error) {
    validationMessage('error', error);
    showPaidResults(false);
    return;
  }
  validationMessage('error');
  showPaidResults(true);
  const main = data.base;
  get('profit').textContent = money(main.profitUsd);
  get('margin').textContent = marginText(main, input.minimumMarginPct);
  get('breakEven').textContent = count(main.breakEvenPaying);
  get('conversion').textContent = percent(data.conversionPct);
  const issues = budgetIssues(input, data);
  const explanations = {
    competitive_price_or_annual_discount: 'Review prices and the annual discount',
    base_margin: input.minimumMarginPct < proposal.minimumMarginPct ?
      'The required target is at least ' + percent(proposal.minimumMarginPct) : 'Below the margin requirement',
    full_allowance_loss: 'A loss at full use',
    stress_margin: 'Heavy use falls below the safety margin',
    launch_reserve: 'The launch reserve needs funding',
  };
  renderOpening(input, issues);
  get('result').className = issues.length ? 'warn' : '';
  get('result').textContent = issues.length ? explanations[issues[0]] : 'Monthly cost targets met · Review still required';
  get('review').textContent = (issues.length ? issues.map(code => explanations[code]).join('. ') + '. ' : '') +
    (matchesConnectPilot(input) ? 'Check the opening reserve and evidence for the Connect pilot. ' : 'Comparison only. The Connect pilot budgets two attempts for one delivered check. ') +
    'This calculator does not verify contracts, enrollment, evidence dates or customer demand.';
  get('price').textContent = money(input.monthlyUsd) + ' monthly · ' + money(input.annualUsd) + ' yearly';
  comparePrices(input);
  compareWebPrices(input);
  compareOffers(input);
  renderProviderCosts(input, data);
  renderRefreshPack(input);
  compareCohorts(input, original, itemized ? ops : null);
  ratesAndAlternatives(input, data);
  compareDemand(input, data);
  plot(input, data);
  get('decision').textContent = main.targetPaying === null ?
    'The target margin is out of reach at this scale. Try lower costs or a different price.' :
    'At ' + percent(input.minimumMarginPct) + ' margin, you need ' + count(main.targetPaying) +
    ' paying households at expected usage. Annual billing ' + (data.annualSavingUsd > 0 ?
      'saves each household ' + money(data.annualSavingUsd) + ' a year.' : 'has no discount.');
  const standard = scenario(withMarginFloor(input));
  const required = Math.max(standard.targetPaying, data.stress.targetPaying);
  get('requiredPaying').textContent = standard.targetPaying === null || data.stress.targetPaying === null ?
    'This cohort cannot meet both release margins.' :
    'To meet both release margins at these prices, ' + count(required) + ' of ' + count(input.households) +
    ' households need to pay (' + percent(100 * required / input.households) + ').';
  const scenarios = get('scenarios');
  scenarios.replaceChildren();
  const fullUsage = count(input.monthlyBillableItemsCap) + ' billed bank ' +
    (input.monthlyBillableItemsCap === 1 ? 'login' : 'logins') + ' per paying household per month. ' +
    (input.unsettledItemCap ? possibleLogins(input.unsettledItemCap) + ' across the paid cohort. ' : '') +
    count(input.monthlyBillableCallsCap) + (input.monthlyBillableCallsCap === 1 ? ' billed live call.' : ' billed live calls.');
  for (const [label, scenarioData, detail] of [
    ['Zero subscribers', data.noSales, 'Paid plan with no sales. Includes extra logins and calls. See Fund the free launch for the separate free service limits.'],
    ['Expected paid use', main, 'Typical month with the selected plan and store mix.'],
    ['Half the subscribers at full use', data.slow, count(Math.floor(input.paying / 2)) + ' paying households with a paid lifetime of ' +
      count(Math.min(input.retainedMonths, stressPolicy.retainedMonths)) + ' months. ' + fullUsage],
    ['Full paid usage', data.full, fullUsage],
    ['Sponsor a login for every free household', data.freeBank, 'Adds one bank login per free household on top of all other commitments.'],
  ]) {
    const row = element('div');
    const value = element('b', money(scenarioData.profitUsd));
    value.className = positive(scenarioData.profitUsd);
    row.append(element('strong', label), value, element('small', detail));
    scenarios.append(row);
  }
  const waterfall = get('waterfall');
  waterfall.replaceChildren();
  for (const [label, value] of [
    ['Subscription revenue', main.grossUsd], ['Store fees', -main.storeUsd],
    ['Refunds and reserves', -main.reserveUsd], ['Billable bank logins', -main.itemUsd],
    ['Real-time balance calls', -main.callUsd], ['Unused minimum commitment', -main.minimumTopUpUsd],
    ['Free household service', -main.freeServiceUsd], ['Paid household service', -main.paidServiceUsd],
    ['Acquisition', -main.acquisitionUsd], ['Fixed and other providers', -main.fixedUsd],
    ['Monthly result', main.profitUsd],
  ]) {
    const row = element('div');
    row.append(element('span', label), element('b', money(value)));
    waterfall.append(row);
  }
  const replacements = replacementCapacity(input);
  const ceilingText = value => replacements.reason ? 'Enter paying households' :
    value === null ? 'No fit, even at zero' : percent(value);
  for (const [id, ceiling] of [['replacementMargin', replacements.marginLimitPct], ['replacementCash', replacements.fundedLimitPct]]) {
    const el = get(id);
    el.textContent = ceilingText(ceiling);
    el.className = ceiling == null || input.monthlyReplacementPct > ceiling ? 'down' : 'up';
  }
  const replacementStarts = main.fundedAdditionalStarts - input.additionalPaidStarts;
  get('replacementSummary').textContent = replacements.reason ? '' :
    'At ' + percent(input.monthlyReplacementPct) + ' replacement, monthly acquisition costs are ' +
    money(main.acquisitionUsd) + ' at expected use and ' + money(data.stress.acquisitionUsd) +
    ' in the 28-day case. Over ' + count(main.reserveMonths) + ' months, the reserve funds ' +
    count(replacementStarts) + (replacementStarts === 1 ? ' replacement start and ' : ' replacement starts and ') +
    count(input.additionalPaidStarts) + (input.additionalPaidStarts === 1 ? ' other start' : ' other starts') +
    ' beyond the initial cohort.';
  const showRunoff = !replacements.reason && matchesConnectPilot(withMarginFloor(input));
  get('closedSales').hidden = !showRunoff;
  if (showRunoff) {
    const { months, paying, monthlyAttritionPct } = runoffAssumptions(input);
    const atRunoff = evaluate({ ...withMarginFloor(input), paying });
    const funded = atRunoff.base.meetsTarget && atRunoff.full.coversCosts && atRunoff.stress.meetsTarget;
    get('closedSalesEstimate').textContent = 'At ' + percent(monthlyAttritionPct) + ' monthly attrition, ' +
      count(paying) + ' of ' + count(input.paying) + ' payers remain after ' + count(months) + ' months.';
    get('closedSalesProfit').textContent = 'At that volume, monthly profit is ' + money(atRunoff.base.profitUsd) +
      ' at expected use and ' + money(atRunoff.stress.profitUsd) + ' under stress. ' +
      (funded ? 'Both modeled margins hold.' : 'At least one margin falls short.');
    get('closedSalesProfit').className = funded ? 'up' : 'down';
  }
  get('budget').textContent = main.bankBudgetUsd < 0 ?
    'Other costs already exceed the margin budget. Bank discounts alone cannot close the gap.' :
    'Monthly bank budget at the target margin is ' + money(main.bankBudgetUsd) +
    '. Expected bank costs are ' + money(main.bankUsd) + '. ' + (main.bankHeadroomUsd >= 0 ?
      money(main.bankHeadroomUsd) + ' remains.' : 'Costs exceed that budget by ' + money(-main.bankHeadroomUsd) + '.');
  get('reserve').textContent = 'Reserve target of ' + fundingAmount(main.launchReserveUsd) +
    ' covers ' + count(main.reserveMonths) + ' months before payouts, ' + money(main.launchAcquisitionUsd) +
    ' in acquisition costs and any unpaid costs. ' +
    'Budget for the higher monthly cost of zero sales (' + money(main.noSalesCostUsd) +
    ') or full use (' + money(main.fullUsageCostUsd) + '). Includes ' + money(main.providerAdvancesUsd) +
      ' in extra provider payments. ' +
    (main.reserveCovered ? 'Covered by the entered budget.' :
      fundingAmount(main.shortfallUsd) + ' still to fund.');
}

if (isCustom) {
  get('intro').textContent = 'Private scenario. This file contains the initial rates and costs. Keep it private. Household counts and usage are assumptions until verified.';
} else {
  get('intro').textContent = itemizeByDefault ?
    'Explore a household subscription after bank fees, commercial hosting, database capacity, labor and business expenses. Prices and usage are estimates. No billing is enabled.' :
    'The example uses fictional costs for one bank provider. Use the operating worksheet for itemized costs. No billing is enabled.';
}
get('reset').addEventListener('click', () => {
  changedAlternative.clear();
  resetPack();
  resetProvider();
  for (const field of freeBankLimitFields.values()) field.value = '';
  for (const [key, field] of controls) field.value = initial[key] ?? freeExample[key];
  resetOperatingMode();
  for (const [key, field] of openingFields) field.value = initialOpening[key] ?? '';
  for (const [, field] of webCostControls) field.value = '0';
  resetMix();
  render();
});
window.addEventListener('resize', render);
render();
