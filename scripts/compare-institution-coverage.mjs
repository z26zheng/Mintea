import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createInstitutionCoverageCatalog } from '../packages/core/src/domain/institutionCoverage.ts';

const usage = 'Usage: node --experimental-strip-types scripts/compare-institution-coverage.mjs ' +
  '--market US --environment sandbox [--as-of YYYY-MM-DD] baseline.json candidate.json';
const limit = 2 * 1024 * 1024;

async function readList(path, label) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error();
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stat.size) throw new Error();
      return JSON.parse(buffer.toString('utf8', 0, bytesRead));
    } finally {
      await file.close();
    }
  } catch {
    throw new Error(`Could not read ${label} as a local JSON file up to 2 MiB.`);
  }
}

async function main() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: {
      'as-of': { type: 'string' }, environment: { type: 'string' }, market: { type: 'string' }, help: { type: 'boolean' },
    } });
  } catch {
    throw new Error(usage);
  }
  if (args.values.help) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  const { market, environment } = args.values;
  if (args.positionals.length !== 2 || !/^[A-Z]{2}$/.test(market ?? '') ||
      (environment !== 'sandbox' && environment !== 'production')) throw new Error(usage);
  const [baseline, candidate] = await Promise.all([
    readList(args.positionals[0], 'baseline'), readList(args.positionals[1], 'candidate'),
  ]);
  const report = createInstitutionCoverageCatalog([baseline, candidate]).compare(baseline.provider, candidate.provider, {
    market, environment, asOf: args.values['as-of'] ?? new Date().toISOString().slice(0, 10),
  });
  const totals = {};
  for (const { comparison } of report.rows) totals[comparison] = (totals[comparison] ?? 0) + 1;
  process.stdout.write(`${JSON.stringify({ ...report, totals }, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
