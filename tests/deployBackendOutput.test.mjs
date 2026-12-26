import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { canonicalVersions } from '../scripts/release/migration-history.mjs';
import { initial, standard } from './support/hostedHistory.mjs';

const fakeCli = `#!${process.execPath}
const args = process.argv.slice(2);
const scenario = process.env.DEPLOY_OUTPUT_SCENARIO;
const upgraded = scenario === 'unpublished';
const populated = upgraded || scenario === 'provider' || scenario === 'deferred';
console.error('PRIVATE_CLI_STDERR');
if (args[0] === 'link') {
  console.log('PRIVATE_CLI_STDOUT');
  if (scenario === 'auth') {
    console.error('Unauthorized deployment token: PRIVATE_ACCESS_TOKEN');
    process.exitCode = 1;
  }
} else if (args[1] === 'query') {
  const sql = args.at(-1);
  if (sql.includes('as ledger')) {
    if (scenario === 'malformed') console.log('PRIVATE_MALFORMED_JSON');
    else console.log(JSON.stringify([{ ...${JSON.stringify(standard)}, ledger: populated }]));
  } else if (sql.includes('json_agg')) {
    const versions = upgraded ? ${JSON.stringify(canonicalVersions.filter(v => v <= '20261221047000'))} : ${JSON.stringify(initial)};
    console.log(JSON.stringify([{ versions }]));
  } else if (sql.includes('revision is not null')) {
    console.log(JSON.stringify([{ published: false }]));
  } else if (sql.includes('as exchange_fenced')) {
    console.log(JSON.stringify([{ populated, upgraded,
      exchange_fenced: false, postgres_17_or_later: true, activity_search_collation: true,
      compatible: true, protected: upgraded }]));
  } else {
    process.exitCode = 2;
  }
} else if (args[1] === 'push') {
  console.log('PRIVATE_CLI_STDOUT');
  if (!args.includes('--dry-run')) {
    console.error('canceling statement due to lock timeout at PRIVATE_DATABASE_DETAIL');
    process.exitCode = 1;
  }
} else if (args[0] === 'functions' && scenario === 'provider') {
  console.log('PRIVATE_CLI_STDOUT');
} else {
  process.exitCode = 2;
}
`;

const fakeGit = `#!${process.execPath}
const command = process.argv[2];
const scenario = process.env.DEPLOY_OUTPUT_SCENARIO;
const revision = process.env.GITHUB_SHA;
console.error('PRIVATE_GIT_STDERR');
if (command === 'ls-remote' && scenario !== 'git-error') {
  const main = scenario === 'stale' ? 'b'.repeat(40) : revision;
  console.log(main + '\\trefs/heads/main');
} else if (command === 'rev-parse') {
  console.log(revision);
} else {
  process.exitCode = 1;
}
`;

test('the production deployment entry point prints only safe command and provider errors', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-deploy-output-'));
  try {
    writeFileSync(join(directory, 'supabase'), fakeCli, { mode: 0o700 });
    writeFileSync(join(directory, 'git'), fakeGit, { mode: 0o700 });
    const preload = join(directory, 'fake-provider.mjs');
    writeFileSync(preload, "globalThis.fetch = async () => { throw new Error('PRIVATE_PROVIDER_RESPONSE'); };\n");

    for (const [scenario, notice] of [
      ['deferred', /Initial upgrade deferred/], ['unpublished', /Unpublished deployment deferred/],
    ]) {
      await t.test(`a main push reports no publication for ${scenario} production`, () => {
        const output = join(directory, 'rollout-output-' + scenario);
        const result = spawnSync(process.execPath, ['scripts/deploy-backend.mjs'], {
          cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 15_000,
          env: {
            PATH: directory, TMPDIR: directory, GITHUB_SHA: 'a'.repeat(40), GITHUB_OUTPUT: output,
            SUPABASE_ACCESS_TOKEN: 'PRIVATE_ACCESS_TOKEN', DEPLOY_OUTPUT_SCENARIO: scenario,
          },
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0);
        assert.match(result.stdout, notice);
        assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_/);
        assert.equal(readFileSync(output, 'utf8'), 'deployed=false\n');
      });
    }

    const cases = [
      ['auth', 'Supabase failed the project link. Check the deployment token and its project access.'],
      ['malformed', 'Supabase returned invalid JSON for a linked database query. Check the CLI and project status.'],
      ['stale', 'The deployment checkout is no longer the current main revision.'],
      ['git-error', 'Could not verify the current main revision. Check GitHub access before retrying.'],
      ['push', 'Supabase failed the migration push. Check for conflicting database activity before retrying.'],
      ['provider', 'The Mintea backend deployment stopped unexpectedly. Check the linked project and worker status.'],
    ];
    for (const [scenario, expected] of cases) {
      await t.test(scenario, () => {
        const result = spawnSync(process.execPath, [
          '--import', pathToFileURL(preload).href, 'scripts/deploy-backend.mjs',
        ], {
          cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 10_000,
          env: {
            PATH: directory, TMPDIR: directory, GITHUB_SHA: 'a'.repeat(40), MINTEA_RECOVERY_REVISION: 'a'.repeat(40),
            SUPABASE_ACCESS_TOKEN: 'PRIVATE_ACCESS_TOKEN', DEPLOY_OUTPUT_SCENARIO: scenario,
          },
        });
        assert.ifError(result.error);
        assert.equal(result.status, 1);
        assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_/);
        assert.equal(result.stderr.split('\n')[0], expected);
      });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
