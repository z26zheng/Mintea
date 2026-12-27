import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { estimateReceiptCapacity, example } from '../scripts/receipt-capacity.mjs';

const one = {
  households: 1, monthlyFilesPerHousehold: 1, retentionMonths: 1, maxReceiptBytes: 1000,
  monthlyReadsPerRetainedFile: 1, billableCopiesPerRead: 1,
  spareStorageBytes: 1001, spareMonthlyEgressBytes: 1001,
};

test('receipt retention and billable read legs draw from separate byte budgets', () => {
  const result = estimateReceiptCapacity(example);
  assert.equal(result.retainedFiles, 4800);
  assert.equal(result.monthlyReads, 1200);
  assert.equal(result.storage.forecastBytes, 5_033_164_800);
  assert.equal(result.egress.forecastBytes, 2_516_582_400);
  assert.equal(result.storage.maxRetainedFiles, 3814);
  assert.equal(result.egress.maxRetainedFiles, 2861);
  assert.equal(result.maxRetainedFiles, 2861);
  assert.equal(result.maxHouseholds, 59);
  assert.equal(result.withinFreeHeadroom, false);

  const oneLeg = estimateReceiptCapacity({ ...example, billableCopiesPerRead: 1 });
  assert.deepEqual(oneLeg.storage, result.storage);
  assert.equal(oneLeg.egress.forecastBytes, result.egress.forecastBytes / 2);
  assert.equal(oneLeg.maxHouseholds, 79);
  assert.equal(estimateReceiptCapacity({ ...example, households: 59 }).withinFreeHeadroom, true);
  assert.equal(estimateReceiptCapacity({ ...example, households: 60 }).withinFreeHeadroom, false);
  const largestFiles = estimateReceiptCapacity({ ...example, maxReceiptBytes: 5 * 1024 * 1024 });
  assert.equal(largestFiles.storage.forecastBytes, 25_165_824_000);
  assert.equal(largestFiles.egress.forecastBytes, 12_582_912_000);
  assert.equal(largestFiles.maxHouseholds, 11);
});

test('exact exhaustion holds a free estimate and an extra forecast byte is an overage', () => {
  const within = estimateReceiptCapacity(one);
  assert.equal(within.withinFreeHeadroom, true);
  assert.equal(within.storage.remainingBytes, 1);
  assert.equal(within.egress.remainingBytes, 1);
  assert.equal(within.maxHouseholds, 1);

  for (const [budget, meter] of [['spareStorageBytes', 'storage'], ['spareMonthlyEgressBytes', 'egress']]) {
    const exhausted = estimateReceiptCapacity({ ...one, [budget]: 1000 });
    assert.equal(exhausted.withinFreeHeadroom, false);
    assert.equal(exhausted[meter].status, 'exhausted');
    assert.equal(exhausted[meter].excessBytes, 0);
    assert.equal(exhausted.maxHouseholds, 0);
    assert.equal(exhausted.additionalMonthlyCostUsd, 0);

    const exceeded = estimateReceiptCapacity({ ...one, [budget]: 999 });
    assert.equal(exceeded.withinFreeHeadroom, false);
    assert.equal(exceeded[meter].status, 'exceeded');
    assert.equal(exceeded[meter].excessBytes, 1);
    assert.equal(exceeded.additionalMonthlyCostUsd, null);
  }
  const fractionalRead = estimateReceiptCapacity({ ...one, maxReceiptBytes: 1, monthlyReadsPerRetainedFile: 0.25 });
  assert.equal(fractionalRead.egress.forecastBytes, 1);
  assert.equal(fractionalRead.egress.maxRetainedFiles, 4000);
});

test('additional monthly cost prices only excess decimal GB and remains unknown without a required rate', () => {
  const result = estimateReceiptCapacity(example);
  assert.equal(result.storage.excessBytes, 1_033_164_800);
  assert.equal(result.egress.excessBytes, 1_016_582_400);
  assert.equal(result.storage.monthlyOverageUsd, 0.030994944);
  assert.equal(result.egress.monthlyOverageUsd, 0.091492416);
  assert.equal(result.additionalMonthlyCostUsd, 0.12248736);

  const noRates = { ...example };
  delete noRates.paidEgressUsdPerGb;
  assert.equal(estimateReceiptCapacity(noRates).additionalMonthlyCostUsd, null);
  assert.equal(estimateReceiptCapacity({ ...noRates, spareMonthlyEgressBytes: 3_000_000_000 }).additionalMonthlyCostUsd, 0.030994944);
  assert.equal(estimateReceiptCapacity({ ...noRates, paidEgressUsdPerGb: 0 }).additionalMonthlyCostUsd, 0.030994944);
});

test('explicit zero forecasts are distinct from missing inputs and zero headroom', () => {
  const budgets = { spareStorageBytes: 0, spareMonthlyEgressBytes: 0 };
  const empty = estimateReceiptCapacity({ ...one, ...budgets, households: 0 });
  assert.equal(empty.withinFreeHeadroom, true);
  assert.equal(empty.retainedFiles, 0);
  assert.equal(empty.maxHouseholds, 0);
  assert.equal(empty.additionalMonthlyCostUsd, 0);
  assert.equal(estimateReceiptCapacity({ ...one, ...budgets, monthlyFilesPerHousehold: 0 }).maxHouseholds, null);
  assert.equal(estimateReceiptCapacity({ ...one, ...budgets }).withinFreeHeadroom, false);
  const noReads = estimateReceiptCapacity({ ...one, spareMonthlyEgressBytes: 0, monthlyReadsPerRetainedFile: 0 });
  assert.equal(noReads.withinFreeHeadroom, true);
  assert.equal(noReads.egress.maxRetainedFiles, null);
  assert.equal(noReads.egress.status, 'unused');
  assert.equal(noReads.maxHouseholds, 1);
});

test('incomplete, invalid and unrepresentable scenarios fail closed', () => {
  for (const key of Object.keys(one)) {
    const incomplete = { ...one };
    delete incomplete[key];
    assert.throws(() => estimateReceiptCapacity(incomplete), new RegExp(key));
  }
  for (const patch of [
    { households: -1 }, { households: '1' }, { households: Infinity }, { retentionMonths: 0 },
    { maxReceiptBytes: 0 }, { maxReceiptBytes: 5 * 1024 * 1024 + 1 }, { monthlyFilesPerHousehold: 0.1 },
    { monthlyReadsPerRetainedFile: 0.00001 }, { billableCopiesPerRead: 0 }, { spareStorageBytes: null },
    { spareMonthlyEgressBytes: 1.5 }, { paidEgressUsdPerGb: -1 }, { paidStorageUsdPerGbMonth: null },
    { unknown: 0 },
  ]) assert.throws(() => estimateReceiptCapacity({ ...one, ...patch }));
  assert.throws(() => estimateReceiptCapacity({ ...one, households: Number.MAX_SAFE_INTEGER }), /exact whole-number range/);
  assert.throws(() => estimateReceiptCapacity(null));
  assert.doesNotThrow(() => estimateReceiptCapacity({ ...one, maxReceiptBytes: 5 * 1024 * 1024 }));
});

test('the offline CLI distinguishes spare capacity, exhaustion and bad input', () => {
  const path = fileURLToPath(new URL('../scripts/receipt-capacity.mjs', import.meta.url));
  const run = (mode, input) => spawnSync(process.execPath, [path, mode], { input, encoding: 'utf8' });
  const generated = run('--example');
  assert.equal(generated.status, 0);
  assert.deepEqual(JSON.parse(generated.stdout), example);
  const synthetic = run('--estimate', generated.stdout);
  assert.equal(synthetic.status, 1);
  assert.deepEqual(JSON.parse(synthetic.stdout), estimateReceiptCapacity(example));
  assert.equal(run('--estimate', JSON.stringify(one)).status, 0);
  assert.equal(run('--estimate', JSON.stringify({ ...one, spareStorageBytes: 1000 })).status, 1);
  for (const input of ['{ malformed', '{}', 'x'.repeat(8193)]) {
    const invalid = run('--estimate', input);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, '');
  }
});
