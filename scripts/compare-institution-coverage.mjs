import { parseArgs } from 'node:util';
import { createInstitutionCoverageCatalog } from '../packages/core/src/domain/institutionCoverage.ts';
import { readPartnerCatalog } from './bank-feed/partner-catalog.mjs';

const usage = 'Usage: node --experimental-strip-types scripts/compare-institution-coverage.mjs ' +
  '--market US --environment sandbox [--as-of YYYY-MM-DD] baseline.json candidate.json';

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
    readPartnerCatalog(args.positionals[0], 'baseline'), readPartnerCatalog(args.positionals[1], 'candidate'),
  ]);
  const report = createInstitutionCoverageCatalog([baseline, candidate]).compare(baseline.provider, candidate.provider, {
    market, environment, asOf: args.values['as-of'] ?? new Date().toISOString().slice(0, 10),
  });
  const totals = {};
  for (const { comparison } of report.rows) totals[comparison] = (totals[comparison] ?? 0) + 1;
  const purpose = 'catalog-comparison-only';
  process.stdout.write(`${JSON.stringify({ purpose, productionAccessVerified: false, ...report, totals }, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
