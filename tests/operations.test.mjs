import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { cdnTier, operatingExample, operatingCoverage, projectOperations, applyOperations } from '../scripts/pricing/operations.mjs';
import { freeOperatingCapacity, applyFreeOperations } from '../scripts/pricing/operations.mjs';
import { evaluate, example, evaluateFreeLaunch, freeExample } from '../scripts/pricing/households.mjs';

const cli = (flag, data) => spawnSync(process.execPath, ['scripts/pricing.mjs', flag], {
  encoding: 'utf8', input: data === undefined ? '' : JSON.stringify(data),
});
const volume = { households: 10000, paying: 1000, checkoutLimit: 10000, payoutLagMonths: 2 };
const month = (change = {}, usage = volume) => projectOperations({ ...operatingExample, ...change }, usage);

test('the same detailed operating bill flows through the CLI, household forecasts and cash funding', () => {
  const configuration = JSON.parse(cli('--example-operations').stdout);
  assert.deepEqual(configuration, { ...volume, operations: operatingExample });
  const report = JSON.parse(cli('--report-operations', configuration).stdout);
  assert.deepEqual(report, month());
  assert.equal(report.regular.operatingUsd, 945.33);
  assert.equal(report.busy.infrastructureUsd, 322.14);
  assert.equal(report.busy.operatingUsd, 1067.06);
  for (const bill of [report.regular, report.busy]) {
    assert.equal(Object.values(bill.monthlyUsd).reduce((sum, value) => sum + Math.round(value * 100), 0),
      Math.round(bill.operatingUsd * 100));
    assert.equal((bill.fixedUsd + bill.receiptUsd).toFixed(2), bill.operatingUsd.toFixed(2));
  }
  const { scenario } = JSON.parse(cli('--example-connect').stdout);
  assert.deepEqual(operatingCoverage(operatingExample, scenario, 10000), []);
  const { base } = evaluate(scenario);
  assert.equal(base.fixedUsd, report.busy.operatingUsd);
  assert.equal(base.profitUsd.toFixed(2), '560.36');
  assert.equal(applyOperations({ ...example, pendingCostsUsd: 10, otherProviderUsd: 20 }, operatingExample).pendingCostsUsd, 124.24);
  assert.equal(applyOperations({ ...example, pendingCostsUsd: 10, otherProviderUsd: 20 }, operatingExample).otherProviderUsd, 24.64);
});

test('static transfer and request tiers use the first plan covering both dimensions', () => {
  assert.equal(cdnTier(1000000, 1000000000).usd, 0);
  assert.equal(cdnTier(1000001, 0).usd, 20);
  assert.equal(cdnTier(1, 1000000001).usd, 20);
  assert.equal(cdnTier(10000001, 1000).usd, 100);
  assert.equal(cdnTier(50000001, 1000).usd, 300);
  assert.equal(cdnTier(150000000, 50000000000).usd, 300);
  assert.throws(() => cdnTier(1, 50000000001), /on-demand/);
  assert.throws(() => cdnTier(150000001, 1), /on-demand/);
  const sample = month({ buildMinutes: 1000, otherMeteredUsd: 6, bundleUsd: 0 });
  assert.equal(sample.regular.monthlyUsd.hosting, 20);
  assert.equal(sample.busy.monthlyUsd.hosting, 45);
  assert.equal(month({ seats: 2, buildMinutes: 1000, otherMeteredUsd: 6.01, bundleUsd: 0 }).regular.monthlyUsd.hosting, 40.01);
});

test('database compute gets one organization credit, allocated disks and peak load are separate', () => {
  const tiny = { households: 1, paying: 0, payoutLagMonths: 0 };
  const project = { productionHourlyUsd: 0.01344, busyHourlyUsd: 0.01344, stageProjects: 0, databaseFloorGb: 8 };
  assert.equal(month(project, tiny).regular.monthlyUsd.database, 25);
  assert.equal(month({ ...project, stageProjects: 1 }, tiny).regular.monthlyUsd.database, 35);
  assert.equal(month({ ...project, databaseFloorGb: 9 }, tiny).regular.monthlyUsd.database, 25.13);
  assert.equal(month({ ...project, otherDiskGb: 2 }, tiny).regular.monthlyUsd.database, 25.25);
  assert.equal(month({ ...project, recoveryUsd: 100 }, tiny).busy.monthlyUsd.database, 125);
  assert.equal(month().regular.meters.disk, 50);
  assert.equal(month().busy.meters.disk, 63);
  assert.equal(month().busy.monthlyUsd.database, 144.75);
  assert.equal(month().busy.monthlyUsd.mobile, 19);
  assert.equal(month({ buildUsageUsd: 46 }).regular.monthlyUsd.mobile, 20);
  assert.throws(() => month({ busyHourlyUsd: 0.01344 }), /at least/);
});

test('bill only the incremental storage and egress from receipts after both shared quotas', () => {
  const base = { apiMb: 25, bankMb: 0, fileGb: 100, receiptMb: 0, receiptReadMb: 0 };
  const bill = values => month({ ...base, ...values }).regular.monthlyUsd;
  assert.equal(bill({}).receipts, 0);
  assert.equal(bill({}).storageAndTraffic, 0);
  assert.equal(bill({ receiptMb: 1 }).receipts, 0.22);
  assert.equal(bill({ receiptReadMb: 1, receiptLegs: 1 }).receipts, 0.90);
  assert.equal(bill({ receiptReadMb: 1, receiptLegs: 2 }).receipts, 1.80);
  assert.equal(bill({ apiMb: 26, receiptReadMb: 1, receiptLegs: 2 }).storageAndTraffic, 0.90);
  assert.equal(bill({ apiMb: 26, receiptReadMb: 1, receiptLegs: 2 }).receipts, 1.80);
  assert.equal(bill({ cachedGb: 251 }).storageAndTraffic, 0.03);
});

test('Auth is counted by people and overage buckets round up separately for Edge and mail', () => {
  const values = { emailsPer100: 500, emailsPerPayer: 0, otherEmails: 0, peoplePer100: 1000,
    invocations: 200, payerInvocations: 0, otherInvocations: 0 };
  const base = month(values).regular.monthlyUsd;
  assert.deepEqual([base.email, base.edge, base.auth], [20, 0, 0]);
  const more = month({ ...values, peoplePer100: 1001, otherInvocations: 1, otherEmails: 1 }).regular.monthlyUsd;
  assert.deepEqual([more.email, more.edge, more.auth], [20.90, 2, 0.33]);
  const smaller = month({}, { ...volume, checkoutLimit: 1000 });
  assert.equal(smaller.regular.operatingUsd, month().regular.operatingUsd);
  assert.equal(smaller.busy.operatingUsd, 1021.63);
  const one = { ...example, ...smaller.busy, otherProviderUsd: smaller.busy.receiptUsd };
  assert.deepEqual(operatingCoverage(operatingExample, one, 1000), []);
  assert.deepEqual(operatingCoverage(operatingExample, one, 10000), ['underfunded_operations']);
});

test('annual costs affect monthly profit once and only the uncovered prepayment affects runway', () => {
  const bill = months => month({ domainAnnualUsd: 21, setupDueUsd: 11 }, { ...volume, payoutLagMonths: months }).busy;
  for (const [months, cash] of [[0, 90], [3, 90], [4, 80], [12, 0], [13, 110], [24, 0]]) {
    assert.equal(bill(months).annualAdvanceUsd, cash);
    assert.equal(bill(months).pendingCostsUsd, cash + 25 + 11);
    assert.equal(bill(months).monthlyUsd.annualMemberships, 10);
  }
  assert.equal(month({ playDueUsd: 0 }).busy.operatingUsd, month().busy.operatingUsd);
  assert.equal(month({ playDueUsd: 0 }).busy.pendingCostsUsd, 89.24);
  assert.equal(month({ hourlyUsd: 0 }).busy.operatingUsd, month().busy.operatingUsd - 500);
});

test('incomplete, invalid or out-of-range budgets cannot silently zero out a cost', () => {
  for (const changes of [{ headroomPct: -1 }, { seats: 0 }, { mailUsd: null }, { domainAnnualUsd: 0.001 },
    { peoplePer100: Infinity }, { receiptLegs: 3 }, { dbMb: 1.1 }, { unexpected: 1 }]) {
    assert.throws(() => month(changes));
  }
  assert.throws(() => month({}, { ...volume, checkoutLimit: 999 }));
  assert.throws(() => month({ hourlyUsd: 1e8, workHours: 1e8 }));
  const response = cli('--report-operations', { ...volume, operations: { ...operatingExample, secret: 'never-echo' } });
  assert.equal(response.status, 2);
  assert.doesNotMatch(response.stdout + response.stderr, /never-echo/);
  assert.deepEqual(operatingCoverage(null, example, 1000), ['invalid_operating_budget']);
});

test('Free reprices egress and traffic at each possible enrollment without counting paid usage', () => {
  const service = { ...freeExample, reserveBudgetUsd: 10000 };
  const repriced = households => evaluateFreeLaunch(applyFreeOperations({ ...service, households }, operatingExample));
  assert.equal(repriced(10000).fixedUsd, 1018.81);
  const maximum = freeOperatingCapacity(service, operatingExample, evaluateFreeLaunch);
  assert.equal(maximum, 52651);
  assert.equal(repriced(maximum).reserveCovered, true);
  assert.equal(repriced(maximum + 1).reserveCovered, false);
  assert.equal(freeOperatingCapacity({ ...service, reserveBudgetUsd: 1 }, operatingExample, evaluateFreeLaunch), 0);
  assert.equal(freeOperatingCapacity({ ...service, freeServiceUsd: 0 }, operatingExample, evaluateFreeLaunch), null);
  assert.equal(evaluateFreeLaunch(applyFreeOperations({ ...service, legacyItems: 1000 }, operatingExample)).fixedUsd, 1021.63);
  assert.throws(() => applyFreeOperations({ ...service, pendingCostsUsd: -0.01 }, operatingExample), /unpaid costs/);
  assert.throws(() => applyOperations({ ...example, otherProviderUsd: 0.00001 }, operatingExample), /additional fees/);
});

test('a worksheet edit changes profit, runway and scaled cohorts without mutating the manual budget', () => {
  const rendered = cli('--html-connect');
  assert.equal(rendered.status, 0);
  const code = rendered.stdout.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const controls = new Map(), elements = new Map();
  class Element {
    attributes = new Map();
    handlers = new Map();
    children = [];
    style = {};
    clientWidth = 700;
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren() { this.children = []; }
    addEventListener(name, handler) { this.handlers.set(name, handler); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); }
    set id(key) { controls.set(key, this); }
  }
  const get = key => {
    if (!elements.has(key)) elements.set(key, new Element());
    return elements.get(key);
  };
  const document = { getElementById: get, createElementNS: () => new Element(), createElement: () => new Element() };
  runInNewContext(code.replace(/^export /gm, ''), { document, window: new Element() });
  const edit = (id, number) => {
    const input = controls.get(id);
    input.value = number;
    input.handlers.get('input')();
  };
  const toggle = active => {
    get('useOperations').checked = active;
    get('useOperations').handlers.get('change')();
  };
  assert.equal(get('useOperations').checked, true);
  assert.equal(get('profit').textContent, '$560.36');
  assert.equal(get('typicalOperating').textContent, '$945.33');
  assert.equal(get('busyOperating').textContent, '$1,067.06');
  assert.equal(controls.get('fixedUsd').disabled, true);
  const reserve = get('reserve').textContent;
  const first = get('sizes').children[0].children[1].children[1].textContent;
  edit('ops-workHours', 20);
  assert.equal(get('profit').textContent, '$60.36');
  assert.notEqual(get('reserve').textContent, reserve);
  assert.notEqual(get('sizes').children[0].children[1].children[1].textContent, first);
  edit('ops-productionHourlyUsd', 0.24);
  assert.equal(get('operationsReport').hidden, true);
  assert.equal(get('results').hidden, true);
  assert.equal(get('summaryHero').hidden, true);
  assert.equal(controls.get('ops-busyHourlyUsd').getAttribute('aria-invalid'), 'true');
  toggle(false);
  assert.equal(get('results').hidden, false);
  assert.equal(controls.get('fixedUsd').disabled, false);
  assert.equal(get('profit').textContent, '$560.36');
  edit('fixedUsd', 1200);
  const manual = get('profit').textContent;
  toggle(true);
  edit('ops-productionHourlyUsd', 0.0822);
  assert.equal(get('profit').textContent, '$60.36');
  edit('otherProviderUsd', 10);
  assert.equal(get('profit').textContent, '$50.36');
  toggle(false);
  assert.equal(get('profit').textContent, manual);
  toggle(true);
  assert.equal(get('profit').textContent, '$50.36');
  get('reset').handlers.get('click')();
  assert.equal(get('profit').textContent, '$560.36');
  assert.equal(get('reserve').textContent, reserve);
  edit('reserveBudgetUsd', 10000);
  edit('paying', '');
  assert.equal(get('results').hidden, true);
  assert.equal(get('freeResults').hidden, false);
  assert.match(get('freeCapacity').textContent, /52,651/);
  edit('paying', 1);
  edit('payoutLagMonths', '');
  assert.equal(get('freeResults').hidden, false);
  edit('payoutLagMonths', 2);
  edit('otherProviderUsd', -1);
  assert.equal(get('freeResults').hidden, true);
  assert.equal(get('results').hidden, true);
});
