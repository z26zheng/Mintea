import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fixtureEnvironment, passingCount, stagingPlan } from '../scripts/staging/verify.mjs';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const stage = workflow.split('\n  staging:\n')[1].split('\n  backend-preflight:\n')[0];

test('staging cannot run a deployment, consume hosted settings, upload artifacts or displace a release', () => {
  assert.match(workflow, /group: ci-\$\{\{ inputs.staging_revision && format\('staging-\{0\}', github.run_id\)/);
  assert.match(stage, /if: github.event_name == 'workflow_dispatch' && inputs.staging_revision != ''/);
  assert.match(stage, /permissions:\s+contents: read\s+steps:/);
  assert.match(stage, /fetch-depth: 0\s+persist-credentials: false/);
  assert.match(stage, /git merge-base --is-ancestor "\$REVISION" "\$GITHUB_SHA"\s+git worktree add --detach "\$RUNNER_TEMP\/candidate" "\$REVISION"/);
  assert.match(stage, /node "\$GITHUB_WORKSPACE\/scripts\/staging\/verify.mjs" "\$REVISION"/);
  assert.doesNotMatch(stage, /environment:|secrets[.[]|upload-artifact|deploy-backend|check-hosted|VERCEL_|SUPABASE_|\bwrite\b/);
  for (const job of ['backend-preflight', 'migrations', 'build', 'mobile', 'deploy', 'deploy-functions']) {
    const condition = workflow.split('\n  ' + job + ':\n')[1].split('    if:')[1].split(/\n    \S/)[0];
    assert.match(condition, /&& !inputs.staging_revision/, job);
    assert.doesNotMatch(condition, /\|\|/);
  }
  const prefix = "name: ${{ inputs.staging_revision && 'Omitted for staging - ' || '' }}";
  for (const required of ['Migrations are append-only', 'Typecheck and build web', 'Expo Doctor and native bundles']) {
    assert.ok(workflow.includes(prefix + required));
  }
});

test('the staging selector rejects partial or mixed dispatches before checkout', () => {
  assert.match(stage, /INCOMPATIBLE: \$\{\{ inputs.backend_preflight \|\| inputs.recovery_revision != '' \|\| inputs.backup_deferred_revision != '' \}\}/);
  const guard = stage.split('        run: |\n')[1].split('\n      - uses:')[0];
  const run = overrides => spawnSync('bash', ['-c', guard], { env: {
    REVISION: 'ab'.repeat(20), INCOMPATIBLE: 'false', GITHUB_REF_TYPE: 'branch', ...overrides,
  } }).status;
  assert.equal(run({}), 0);
  for (const invalid of [{ REVISION: '' }, { REVISION: 'abc123' }, { REVISION: 'x'.repeat(40) },
    { REVISION: 'ab'.repeat(20) + '\n' }, { INCOMPATIBLE: 'true' }, { GITHUB_REF_TYPE: 'tag' }]) {
    assert.equal(run(invalid), 1);
  }
});

test('service fixtures inherit only disposable paths, no credentials, deployment switches or source overrides', () => {
  const paths = { PATH: '/bin', MINTEA_LOCAL_LEDGER_PG_BIN: '/pg', MINTEA_LOCAL_LEDGER_POSTGREST: '/rest',
    MINTEA_LOCAL_AUTH_GOTRUE: '/auth' };
  const env = fixtureEnvironment({ ...paths, SUPABASE_ACCESS_TOKEN: 'excluded', EXPO_PUBLIC_SUPABASE_URL: 'excluded',
    GITHUB_TOKEN: 'excluded', MINTEA_LOCAL_CONNECT_STRIPE_SOURCE: 'excluded', MINTEA_LOCAL_LEGACY_FAMILY_SNAPSHOT_QA: 'excluded',
    NODE_OPTIONS: 'excluded', PGHOST: 'excluded', VERCEL_TOKEN: 'excluded' });
  assert.ok(!Object.values(env).includes('excluded'));
  assert.equal(env.MINTEA_LOCAL_DELETION_GOTRUE, paths.MINTEA_LOCAL_AUTH_GOTRUE);
  assert.equal(env.MINTEA_LOCAL_PACKAGED_WORKERS, '1');
  assert.equal(env.MINTEA_LOCAL_STATEMENT_TEXT, '1');
  assert.throws(() => fixtureEnvironment({ ...paths, MINTEA_LOCAL_LEDGER_PG_BIN: '' }), /Provide/);
});

test('a successful process alone cannot conceal missing or skipped integration cases', () => {
  const good = '# tests 14\n# pass 14\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.equal(passingCount(good), 14);
  for (const invalid of ['', good + good, good.replaceAll('14', '0'), good.replace('pass 14', 'pass 13'),
    ...['fail', 'cancelled', 'skipped', 'todo'].map(name => good.replace(name + ' 0', name + ' 1'))]) {
    assert.throws(() => passingCount(invalid), /summary|Incomplete/);
  }
});

test('the staging plan covers every local integration file and requires evidence specific to the selected release', () => {
  const names = readdirSync('tests');
  const plan = stagingPlan('20261229012000', names);
  assert.deepEqual(plan.files, names.filter(name => name.endsWith('Local.test.mjs')).sort());
  assert.equal(plan.scripts.length, 7);
  assert.equal(stagingPlan('20261228060000', names).scripts.length, 4);
  assert.equal(stagingPlan('20261228085000', names).holds, false);
  assert.throws(() => stagingPlan('20261229012000', names.filter(name => !name.startsWith('packagedWorkers'))), /required/);
  const previous = names.filter(name => name !== 'statementPrivacyLocal.test.mjs');
  assert.equal(stagingPlan('20261229012000', previous).holds, true);
  assert.throws(() => stagingPlan('20261230020000', previous), /required/);
  assert.ok(stagingPlan('20261230020000', names).files.includes('statementPrivacyLocal.test.mjs'));
  const beforeLabels = names.filter(name => name !== 'reviewedLabelsLocal.test.mjs');
  assert.equal(stagingPlan('20261230020000', beforeLabels).holds, true);
  assert.throws(() => stagingPlan('20261230030000', beforeLabels), /required/);
  assert.ok(stagingPlan('20261230030000', names).files.includes('reviewedLabelsLocal.test.mjs'));
  assert.throws(() => stagingPlan('20261228060000', []), /required/);
  assert.throws(() => stagingPlan('old', names), /Unsupported/);
});
