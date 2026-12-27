import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

test('production rehearsal builds only a clean approved checkout with the selected public settings', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-production-web-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = join(cwd, 'bin');
  mkdirSync(bin);
  mkdirSync(join(cwd, 'scripts'));
  for (const name of ['rehearse-production-web.mjs', 'build-production-web.sh']) {
    copyFileSync(new URL('../scripts/' + name, import.meta.url), join(cwd, 'scripts', name));
  }
  writeFileSync(join(cwd, '.gitignore'), '/bin/\n/trace\n/apps/mintea/.env.local\n');
  mkdirSync(join(cwd, 'apps/mintea'), { recursive: true });
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, workspaces: ['apps/mintea'] }));
  writeFileSync(join(cwd, 'apps/mintea/package.json'), JSON.stringify({
    name: '@mintea/app', scripts: { 'build:web': 'sh ../../bin/mock-expo' },
  }));
  writeFileSync(join(cwd, 'apps/mintea/.env.local'), 'EXPO_PUBLIC_SUPABASE_ANON_KEY=wrong-dotenv-value\n');
  writeFileSync(join(cwd, 'scripts/check-client-export.mjs'), `
    import assert from 'node:assert/strict';
    import { appendFileSync } from 'node:fs';
    export const vercelPublicSettings = ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY'];
    export function checkProductionWebSettings(env) {
      assert.equal(env.VERCEL_ENV, 'production');
      assert.match(env.VERCEL_GIT_COMMIT_SHA, /^[a-f0-9]{40}$/);
      assert.equal(env.GITHUB_REPOSITORY, 'z26zheng/Mintea');
      if (!env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.startsWith('sb_publishable_')) throw new Error('Provide a public client key.');
    }
    export function checkBuiltWebRevision(path, env) {
      assert.ok(path.endsWith('/apps/mintea/dist'));
      assert.match(env.VERCEL_GIT_COMMIT_SHA, /^[a-f0-9]{40}$/);
      appendFileSync('trace', 'verify revision\\n');
    }
    if (process.argv[1].endsWith('/check-client-export.mjs')) appendFileSync('trace', process.argv.slice(2).join(' ') + '\\n');
  `);
  writeFileSync(join(bin, 'mock-expo'), `#!/bin/sh
set -e
test "$EXPO_NO_DOTENV" = 1
test "$EXPO_OFFLINE" = 1
test "$EXPO_NO_TELEMETRY" = 1
test "$NPM_CONFIG_OFFLINE" = true
test "$NPM_CONFIG_USERCONFIG" = /dev/null
test -z "$VERCEL_TOKEN$SUPABASE_ACCESS_TOKEN$NPM_TOKEN"
test "$EXPO_PUBLIC_SUPABASE_ANON_KEY" = sb_publishable_fixture
test "$EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE" = true
printf 'npm %s\\n' "$*" >> ../../trace
`, { mode: 0o755 });
  writeFileSync(join(cwd, 'scripts/verify-production-readiness.mjs'), "throw new Error('Hosted readiness must not run');\n");
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Fixture');
  const revision = git('rev-parse', 'HEAD').trim();
  const env = {
    PATH: [bin, dirname(process.execPath), process.env.PATH].join(delimiter),
    EXPO_PUBLIC_SUPABASE_URL: 'https://fixture.example.test',
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
    EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE: 'true',
    VERCEL_TOKEN: 'private-vercel-fixture',
    SUPABASE_ACCESS_TOKEN: 'private-supabase-fixture',
    NPM_TOKEN: 'private-npm-fixture',
  };
  const run = (args, overrides = {}) => {
    writeFileSync(join(cwd, 'trace'), '');
    const result = spawnSync(process.execPath, ['scripts/rehearse-production-web.mjs', ...args], {
      cwd, env: { ...env, ...overrides }, encoding: 'utf8',
    });
    assert.doesNotMatch(result.stdout + result.stderr, /private-.*-fixture|wrong-dotenv-value|sb_publishable_fixture/);
    return { ...result, trace: readFileSync(join(cwd, 'trace'), 'utf8') };
  };

  const first = run([revision, '--max-workers', '1'], { GITHUB_SHA: revision, VERCEL_GIT_COMMIT_SHA: revision });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, new RegExp('Verified the local production client for ' + revision));
  assert.equal(first.trace, 'production-target\nnpm --max-workers 1\nproduction-web apps/mintea/dist\nverify revision\n');

  for (const [args, overrides, message] of [
    [[revision.slice(0, 8)], {}, /full-git-sha/],
    [[revision, '--max-workers', '0'], {}, /positive-integer/],
    [[revision, '--max-workers', '1', '--upload'], {}, /Usage/],
    [['a'.repeat(40)], {}, /Check out the approved/],
    [[revision], { GITHUB_SHA: 'b'.repeat(40) }, /revision disagrees/],
    [[revision], { VERCEL_GIT_COMMIT_SHA: 'b'.repeat(40) }, /revision disagrees/],
    [[revision], { VERCEL_ENV: 'preview' }, /outside the preview/],
    [[revision], { EXPO_NO_CLIENT_ENV_VARS: '1' }, /Enable Expo public client settings/],
    [[revision], { EXPO_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: 'private-supabase-fixture' }, /supported public production settings/],
    [[revision], { EXPO_PUBLIC_SUPABASE_ANON_KEY: 'private-supabase-fixture' }, /Provide a public client key/],
  ]) {
    const failure = run(args, overrides);
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, message);
    assert.equal(failure.trace, '');
  }

  writeFileSync(join(cwd, 'untracked.txt'), '');
  const dirty = run([revision]);
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /clean checkout/);
  assert.equal(dirty.trace, '');
});
