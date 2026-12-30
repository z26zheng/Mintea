// Run from the selected candidate checkout. Keep test diagnostics, temporary
// mail, credentials and replies out of the public CI log and artifacts.
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function fixtureEnvironment(source) {
  const keys = ['PATH', 'HOME', 'TMPDIR', 'DENO_DIR', 'DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH',
    'MINTEA_LOCAL_LEDGER_PG_BIN', 'MINTEA_LOCAL_LEDGER_PSQL', 'MINTEA_LOCAL_LEDGER_POSTGREST', 'MINTEA_LOCAL_AUTH_GOTRUE'];
  const env = Object.fromEntries(keys.filter(key => source[key]).map(key => [key, source[key]]));
  if (!env.MINTEA_LOCAL_LEDGER_PG_BIN || !env.MINTEA_LOCAL_LEDGER_POSTGREST || !env.MINTEA_LOCAL_AUTH_GOTRUE) {
    throw new Error('Provide the disposable PostgreSQL, PostgREST and GoTrue executables.');
  }
  env.MINTEA_LOCAL_DELETION_GOTRUE = env.MINTEA_LOCAL_AUTH_GOTRUE;
  for (const flag of ['LEDGER_QA', 'LEGACY_FAMILY_QA', 'CONNECT_BILLING', 'DELETION_QA', 'DELETION_RECEIPT_QA',
    'DELETION_GOTRUE_QA', 'AUTH_EMAIL_QA', 'CONNECT_BALANCE_WORKER', 'CONNECT_BILLING_WORKERS', 'INVITE_RETENTION_QA',
    'MAIL_WORKERS', 'PLAID_PERMISSION_WORKERS', 'PROPERTY_CONSENT_WORKER', 'OPTIONAL_WITHDRAWAL', 'ENROLLMENT_QA',
    'PACKAGED_WORKERS', 'STATEMENT_TEXT']) env['MINTEA_LOCAL_' + flag] = '1';
  return env;
}

export function passingCount(tap) {
  const count = key => {
    const hits = [...tap.matchAll(new RegExp('^# ' + key + ' ([0-9]+)$', 'gm'))];
    if (hits.length !== 1) throw new Error('Missing or ambiguous test summary.');
    return Number(hits[0][1]);
  };
  const tests = count('tests');
  if (!Number.isSafeInteger(tests) || !tests || tests !== count('pass') ||
      ['fail', 'skipped', 'cancelled', 'todo'].some(key => count(key) !== 0)) {
    throw new Error('Incomplete staging test run.');
  }
  return tests;
}

export function stagingPlan(contract, tests) {
  // Earlier PRs predate the mail and enrollment rehearsals. Require the
  // corresponding checks whenever their contracts are present.
  if (!/^\d{14}$/.test(contract) || contract < '20261228060000') throw new Error('Unsupported staging contract.');
  const notices = contract >= '20261228085000';
  const holds = contract >= '20261229012000';
  const files = tests.filter(file => /^[A-Za-z0-9]+Local\.test\.mjs$/.test(file)).sort();
  const required = ['connectBilling', 'connectBalance', 'paidPlaidConnect'];
  if (notices) required.push('plaidPermissions', 'propertyConsent', 'notificationWorkers');
  if (holds) required.push('distribution', 'launchEnrollment', 'optionalEmailWithdrawal', 'packagedWorkers');
  if (contract >= '20261230020000') required.push('statementPrivacy');
  if (contract >= '20261230030000') required.push('reviewedLabels');
  if (files.length < (holds ? 25 : notices ? 20 : 9) || required.some(name => !files.includes(name + 'Local.test.mjs'))) {
    throw new Error('The selected release lacks required integration suites.');
  }
  const scripts = ['legacy-family-upgrade', 'ledger', 'connect-billing', 'account-deletion'];
  if (notices) scripts.push('deletion-receipts', 'deletion-gotrue', 'auth-email');
  return { files, scripts, holds };
}

function verify(revision) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  if (!/^[a-f0-9]{40}$/.test(revision) || git('rev-parse', 'HEAD') !== revision) {
    throw new Error('Check out the requested staging revision first.');
  }
  git('diff', '--quiet', 'HEAD', '--');
  const migrations = readdirSync('supabase/migrations').filter(file => file.endsWith('.sql')).sort();
  const contract = migrations.at(-1)?.split('_')[0];
  const { files, scripts, holds } = stagingPlan(contract, readdirSync('tests'));
  const env = fixtureEnvironment(process.env);
  console.log(`Staging ${revision} with ${migrations.length} migrations through ${contract}.`);
  const marker = `Applied ${migrations.length} migrations. Backend contract ${contract}.`;
  const run = (name, args) => {
    console.log('Checking ' + name);
    const result = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', ...args], {
      env, encoding: 'utf8', timeout: 600_000, maxBuffer: 8 * 1024 * 1024,
    });
    if (result.status !== 0 || result.error) throw new Error('Reproduce the failed rehearsal locally for private diagnostics.');
    return result.stdout;
  };
  for (const name of scripts) {
    const output = run(name, [join('scripts', 'test-local-' + name + '.mjs')]);
    if (name === 'legacy-family-upgrade') {
      if (!output.includes(`PASS legacy Family upgrade: 22 → ${migrations.length + 3} migrations`)) {
        throw new Error('Missing populated Family upgrade evidence.');
      }
      console.log(`Populated Family upgrade passed from 22 to ${migrations.length + 3} records.`);
    } else if (!output.includes(marker)) {
      throw new Error('No matching migrated service confirmed.');
    }
    if (name === 'auth-email') {
      const summary = holds ? '55 local Auth messages across 12 scenarios' : '50 local Auth messages across 10 scenarios';
      if (!output.includes('Verified ' + summary + '.')) throw new Error('Missing captured Auth delivery checks.');
      console.log('Verified ' + summary + '.');
    }
  }
  let count = 0;
  for (const file of [...files, 'connectPilotSeats.test.mjs']) {
    const selection = file === 'connectPilotSeats.test.mjs' ? ['--test-name-pattern=^competing PostgREST requests'] : [];
    const tap = run(file, ['--test', '--test-reporter=tap', '--test-concurrency=1', ...selection, join('tests', file)]);
    const passed = passingCount(tap);
    if (file === 'packagedWorkersLocal.test.mjs') {
      const evidence = `Verified 11 maintenance handlers and 20 packaged workers on ${contract}@${revision}.`;
      if (!tap.includes(evidence)) throw new Error('Missing packaged release evidence.');
      console.log(evidence);
    }
    count += passed;
    console.log(`${passed} passed.`);
  }
  git('diff', '--quiet', 'HEAD', '--');
  console.log(`Passed ${scripts.length} standalone rehearsals and ${count} integration tests in ${files.length + 1} files. No skips.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) verify(process.argv[2]);
