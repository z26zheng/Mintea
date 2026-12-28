import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { canonicalVersions } from '../scripts/release/migration-history.mjs';
import { origin } from '../scripts/verify-production-readiness.mjs';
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
    writeFileSync(preload, `globalThis.fetch = async url => {
      if (url === '${origin}/auth/v1/settings' && process.env.DEPLOY_OUTPUT_SCENARIO !== 'signup') {
        return Response.json({ disable_signup: true, mailer_autoconfirm: false, external: { email: true, anonymous_users: false } });
      }
      throw new Error('PRIVATE_PROVIDER_RESPONSE');
    };\n`);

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
      ['signup', 'Could not verify the signup pause and existing email access. Check the public client settings and Auth configuration.'],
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
            PATH: directory + ':/usr/bin:/bin', TMPDIR: directory, GITHUB_SHA: 'a'.repeat(40),
            MINTEA_RECOVERY_REVISION: 'a'.repeat(40),
            EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
            GITHUB_EVENT_NAME: 'push', GITHUB_RUN_ATTEMPT: '1', GITHUB_REF: 'refs/heads/main',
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

test('the initial workflow step only skips a verified superseded main push', async (t) => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const rollout = workflow.split('\n        id: rollout\n')[1];
  const [, commands] = rollout.match(/^ {8}run: \|\n((?: {10}[^\n]*\n)+)/m);
  const directory = mkdtempSync(join(tmpdir(), 'mintea-rollout-guard-'));
  const output = join(directory, 'output');
  const checkout = 'a'.repeat(40);
  const remote = 'b'.repeat(40);
  const mainRef = revision => revision + '\trefs/heads/main\n';

  try {
    writeFileSync(join(directory, 'git'), `#!/bin/sh
case "$*" in
  'ls-remote --exit-code origin refs/heads/main')
    printf '%b' "$MOCK_REMOTE"
    exit "$MOCK_REMOTE_EXIT"
    ;;
  'rev-parse HEAD')
    printf '%b' "$MOCK_CHECKOUT"
    exit "$MOCK_CHECKOUT_EXIT"
    ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
    writeFileSync(join(directory, 'node'), `#!/bin/sh
[ "$*" = scripts/deploy-backend.mjs ] || exit 99
printf '%s\\n' 'deployed=true' >> "$GITHUB_OUTPUT"
`, { mode: 0o700 });

    const run = overrides => {
      writeFileSync(output, '');
      const result = spawnSync('/bin/sh', ['-e', '-c', commands], {
        cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 5_000,
        env: {
          PATH: directory + ':/usr/bin:/bin', GITHUB_OUTPUT: output,
          GITHUB_EVENT_NAME: 'push', GITHUB_RUN_ATTEMPT: '1', GITHUB_REF: 'refs/heads/main',
          MOCK_REMOTE: mainRef(remote), MOCK_CHECKOUT: checkout + '\n',
          MOCK_REMOTE_EXIT: '0', MOCK_CHECKOUT_EXIT: '0', ...overrides,
        },
      });
      assert.ifError(result.error);
      return { ...result, output: readFileSync(output, 'utf8') };
    };

    await t.test('current main invokes the deployer', () => {
      const result = run({ MOCK_REMOTE: mainRef(checkout) });
      assert.equal(result.status, 0);
      assert.equal(result.output, 'deployed=true\n');
    });

    await t.test('superseded first-attempt push reports no backend publication', () => {
      const result = run({});
      assert.equal(result.status, 0);
      assert.match(result.stdout, /::notice title=Backend deploy skipped::This push was superseded/);
      assert.equal(result.output, 'deployed=false\n');
    });

    for (const [name, overrides, expected] of [
      ['a manual dispatch', { GITHUB_EVENT_NAME: 'workflow_dispatch' }, /no longer the current main/],
      ['a push rerun', { GITHUB_RUN_ATTEMPT: '2' }, /no longer the current main/],
      ['a push to another ref', { GITHUB_REF: 'refs/heads/other' }, /no longer the current main/],
      ['a failed ref lookup', { MOCK_REMOTE_EXIT: '3' }, /Could not verify/],
      ['missing main', { MOCK_REMOTE: '', MOCK_REMOTE_EXIT: '2' }, /Could not verify/],
      ['an invalid remote SHA', { MOCK_REMOTE: mainRef('x'.repeat(40)) }, /Could not verify/],
      ['a NUL byte in the remote SHA', { MOCK_REMOTE: mainRef(remote + '\\000') }, /Could not verify/],
      ['an unexpected remote ref', { MOCK_REMOTE: remote + '\trefs/heads/other\n' }, /Could not verify/],
      ['multiple remote lines', { MOCK_REMOTE: mainRef(remote) + '\n' }, /Could not verify/],
      ['an incomplete remote line', { MOCK_REMOTE: mainRef(remote).trimEnd() }, /Could not verify/],
      ['a failed checkout lookup', { MOCK_CHECKOUT_EXIT: '3' }, /Could not read/],
      ['an invalid checkout SHA', { MOCK_CHECKOUT: 'abcd\n' }, /Could not read/],
      ['a NUL byte in the checkout SHA', { MOCK_CHECKOUT: checkout + '\\000\n' }, /Could not read/],
    ]) {
      await t.test(name + ' must fail before deployment', () => {
        const result = run(overrides);
        assert.equal(result.status, 1);
        assert.match(result.stderr, expected);
        assert.equal(result.output, '');
        assert.doesNotMatch(result.stdout, /::notice/);
      });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
