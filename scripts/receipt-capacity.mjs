#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const maxUploadBytes = 5 * 1024 * 1024;
const decimalScale = 10_000n;
const bytesPerGb = 1_000_000_000n;
const integerMinimums = {
  households: 0, monthlyFilesPerHousehold: 0, retentionMonths: 1, maxReceiptBytes: 1,
  billableCopiesPerRead: 1, spareStorageBytes: 0, spareMonthlyEgressBytes: 0,
};
const priceKeys = ['paidStorageUsdPerGbMonth', 'paidEgressUsdPerGb'];

export const example = Object.freeze({
  households: 100, monthlyFilesPerHousehold: 4, retentionMonths: 12, maxReceiptBytes: 1_048_576,
  monthlyReadsPerRetainedFile: 0.25, billableCopiesPerRead: 2,
  spareStorageBytes: 4_000_000_000, spareMonthlyEgressBytes: 1_500_000_000,
  paidStorageUsdPerGbMonth: 0.03, paidEgressUsdPerGb: 0.09,
});

function exactDecimal(input, key) {
  const value = input[key];
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000_000 || Number(value.toFixed(4)) !== value) {
    throw new Error(`Enter ${key} as a number from 0 to 1,000,000,000 with up to four decimal places.`);
  }
  return BigInt(value.toFixed(4).replace('.', ''));
}

function checkedNumber(value) {
  const display = Number(value);
  if (!Number.isSafeInteger(display)) throw new Error('Forecast or capacity exceeds the exact whole-number range.');
  return display;
}

const dollars = cost => cost === null ? null : Number(cost) / Number(bytesPerGb * decimalScale);

function forecastResource(files, bytesPerFile, spare, rate) {
  const budget = BigInt(spare);
  const bytes = (files * bytesPerFile + decimalScale - 1n) / decimalScale;
  const excess = bytes > budget ? bytes - budget : 0n;
  const maxFiles = bytesPerFile === 0n ? null : budget === 0n ? 0n : (budget - 1n) * decimalScale / bytesPerFile;
  const cost = excess === 0n ? 0n : rate === undefined ? null : excess * rate;
  const status = bytes === 0n ? 'unused' : bytes < budget ? 'within' : bytes === budget ? 'exhausted' : 'exceeded';
  return {
    cost,
    summary: { status, forecastBytes: checkedNumber(bytes), spareBytes: spare,
      remainingBytes: checkedNumber(budget > bytes ? budget - bytes : 0n), excessBytes: checkedNumber(excess),
      maxRetainedFiles: maxFiles === null ? null : checkedNumber(maxFiles), monthlyOverageUsd: dollars(cost) },
  };
}

export function estimateReceiptCapacity(input) {
  const allowed = [...Object.keys(integerMinimums), 'monthlyReadsPerRetainedFile', ...priceKeys];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new Error('Use only the numeric fields in the receipt capacity example.');
  }
  for (const [key, min] of Object.entries(integerMinimums)) {
    if (!Object.hasOwn(input, key) || !Number.isSafeInteger(input[key]) || input[key] < min) {
      throw new Error(`Enter ${key} as a whole number of at least ${min}.`);
    }
  }
  if (input.maxReceiptBytes > maxUploadBytes) throw new Error('maxReceiptBytes exceeds the 5 MiB per-file upload limit.');
  if (!Object.hasOwn(input, 'monthlyReadsPerRetainedFile')) throw new Error('Enter monthlyReadsPerRetainedFile, including zero if expected.');
  const reads = exactDecimal(input, 'monthlyReadsPerRetainedFile');
  const [storageRate, egressRate] = priceKeys.map(key => Object.hasOwn(input, key) ? exactDecimal(input, key) : undefined);

  const filesPerHousehold = BigInt(input.monthlyFilesPerHousehold) * BigInt(input.retentionMonths);
  const files = BigInt(input.households) * filesPerHousehold;
  const size = BigInt(input.maxReceiptBytes);
  const storage = forecastResource(files, size * decimalScale, input.spareStorageBytes, storageRate);
  const egress = forecastResource(files, size * reads * BigInt(input.billableCopiesPerRead), input.spareMonthlyEgressBytes, egressRate);
  const maxRetainedFiles = Math.min(storage.summary.maxRetainedFiles, egress.summary.maxRetainedFiles ?? Infinity);
  return {
    retainedFiles: checkedNumber(files), monthlyReads: Number(files * reads) / Number(decimalScale),
    storage: storage.summary, egress: egress.summary,
    maxRetainedFiles, maxHouseholds: filesPerHousehold === 0n ? null : checkedNumber(BigInt(maxRetainedFiles) / filesPerHousehold),
    withinFreeHeadroom: [storage.summary, egress.summary].every(({ status }) => status === 'unused' || status === 'within'),
    additionalMonthlyCostUsd: dollars(storage.cost === null || egress.cost === null ? null : storage.cost + egress.cost),
  };
}

async function main() {
  const [mode] = process.argv.slice(2);
  if (process.argv.length === 3 && mode === '--example') {
    console.log(JSON.stringify(example, null, 2));
    return;
  }
  if (process.argv.length !== 3 || mode !== '--estimate' || process.stdin.isTTY) {
    throw new Error('Use --example, or send a synthetic JSON scenario to --estimate on standard input.');
  }
  const parts = [];
  let size = 0;
  for await (const part of process.stdin) {
    size += part.length;
    if (size > 8192) throw new Error('The scenario exceeds the 8 KiB limit.');
    parts.push(part);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new Error('Enter a valid JSON receipt capacity scenario.');
  }
  const result = estimateReceiptCapacity(input);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.withinFreeHeadroom ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
