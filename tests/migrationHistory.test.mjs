import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('new migrations must sort after the latest migration on main', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-migration-order-'));
  try {
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    const directory = join(cwd, 'supabase', 'migrations');
    const migrate = (version) => {
      writeFileSync(join(directory, `${version}_fixture.sql`), 'select 1;\n');
      git('add', 'supabase/migrations');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false',
        'commit', '-m', `Add migration ${version}`);
    };
    const script = fileURLToPath(new URL('../scripts/check-migrations.mjs', import.meta.url));
    const check = () => spawnSync(process.execPath, [script, 'main'], { cwd, encoding: 'utf8' });

    git('init', '--initial-branch=main');
    mkdirSync(directory, { recursive: true });
    migrate('20261220000000');
    git('switch', '-c', 'candidate');
    migrate('20261221000000');
    assert.equal(check().status, 0);
    migrate('20261219000000');
    const rejected = check();
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /out of order: supabase\/migrations\/20261219000000_fixture\.sql/);
    assert.match(rejected.stderr, /Use a version later than 20261220000000/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
