import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync,
  truncateSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertRuntimeReady, runRecovery } from '../scripts/recovery-archive.mjs';
import {
  assertCapturePaths, maxDump, openRecoveryCopy, saveRecoveryCopy,
} from '../scripts/release/recovery-archive.mjs';
import {
  assertIsolated, dumpSnapshot, isolatedDatabase, readSnapshot, restoreEntries, sourceDatabase,
} from '../scripts/release/recovery-postgres.mjs';
import project from '../scripts/production-supabase.json' with { type: 'json' };

const cli = fileURLToPath(new URL('../scripts/recovery-archive.mjs', import.meta.url));
const opt = { mode: 0o600, flag: 'wx' };
const dump = Buffer.from('PGDMP-private-fictional-rows');
const info = { private: 'fictional-private-schema', version: 1 };
const unix = { skip: typeof process.getuid !== 'function' };

function fixture(t) {
  // The test runner's TMPDIR can be inside its checkout. The operator
  // file restrictions still apply to every synthetic key and archive.
  const root = mkdtempSync(join(realpathSync('/tmp'), 'mt-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = join(root, 'copies');
  const credentials = join(root, 'keys');
  mkdirSync(files, { mode: 0o700 });
  mkdirSync(credentials, { mode: 0o700 });
  const paths = { file: join(files, 'private-copy'), keyPath: join(credentials, 'key') };
  writeFileSync(paths.keyPath, randomBytes(32), opt);
  const passfile = join(credentials, 'credential');
  writeFileSync(passfile, 'fictional-private-credential', opt);
  const env = {
    MINTEA_RECOVERY_ROLE: 'mintea_test_reader', MINTEA_RECOVERY_READ_HOSTED: '1',
    MINTEA_RECOVERY_PG_BIN: root, MINTEA_RECOVERY_PGPASSFILE: passfile,
    MINTEA_RECOVERY_ARCHIVE: paths.file, MINTEA_RECOVERY_KEY_FILE: paths.keyPath,
  };
  return { root, files, credentials, paths, env };
}

test('private operator archive hides metadata and row contents, then authenticates the entire copy', unix, t => {
  const { paths, files } = fixture(t);
  assertCapturePaths(paths);
  saveRecoveryCopy(paths, info, dump);
  const bytes = readFileSync(paths.file);
  assert.equal(statSync(paths.file).mode & 0o777, 0o600);
  assert.equal(bytes.includes(dump), false);
  assert.equal(bytes.includes(info.private), false);
  assert.deepEqual(openRecoveryCopy(paths), { metadata: info, dump });
  assert.throws(() => assertCapturePaths(paths), /unused/);
  assert.throws(() => saveRecoveryCopy(paths, { replacement: true }, dump), { code: 'EEXIST' });
  assert.deepEqual(readFileSync(paths.file), bytes);
  const another = { ...paths, file: join(files, 'second') };
  saveRecoveryCopy(another, info, dump);
  assert.notDeepEqual(readFileSync(another.file), bytes);
  for (const i of [0, 17, 30, bytes.length - 17, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[i] ^= 1;
    writeFileSync(paths.file, changed);
    assert.throws(() => openRecoveryCopy(paths), /authenticated|Unrecognized/);
  }
  writeFileSync(paths.file, bytes.subarray(0, bytes.length - 1));
  assert.throws(() => openRecoveryCopy(paths), /authenticated/);
  writeFileSync(paths.keyPath, randomBytes(32));
  assert.throws(() => openRecoveryCopy(another), /authenticated/);
});

test('recovery paths reject worktrees, shared files and directories, aliases and overwritten destinations', unix, t => {
  const { root, files, paths } = fixture(t);
  const rejected = p => assert.throws(() => saveRecoveryCopy(p, info, dump));
  rejected({ ...paths, file: 'relative' });
  rejected({ ...paths, file: files + '/../copies/archive' });
  rejected({ ...paths, keyPath: join(files, 'local') });
  writeFileSync(join(root, '.git'), 'fixture', opt);
  rejected(paths);
  unlinkSync(join(root, '.git'));
  chmodSync(files, 0o755);
  rejected(paths);
  chmodSync(files, 0o700);
  chmodSync(paths.keyPath, 0o640);
  rejected(paths);
  chmodSync(paths.keyPath, 0o600);
  const other = join(root, 'alias');
  symlinkSync(paths.keyPath, other);
  rejected({ ...paths, keyPath: other });
  unlinkSync(other);
  linkSync(paths.keyPath, other);
  rejected(paths);
  unlinkSync(other);
  symlinkSync(files, other);
  rejected({ ...paths, file: join(other, 'copy') });
  symlinkSync(paths.keyPath, paths.file);
  rejected(paths);
  unlinkSync(paths.file);
  saveRecoveryCopy(paths, info, dump);
  linkSync(paths.file, join(root, 'duplicate'));
  assert.throws(() => openRecoveryCopy(paths));
  unlinkSync(join(root, 'duplicate'));
  chmodSync(paths.file, 0o644);
  assert.throws(() => openRecoveryCopy(paths));
});

test('archive refuses incorrectly sized inputs and unrecognized dump headers', unix, t => {
  const { paths } = fixture(t);
  assert.throws(() => saveRecoveryCopy(paths, info, Buffer.from('wrong')));
  assert.throws(() => saveRecoveryCopy(paths, { over: 'z'.repeat(512 * 1024) }, dump));
  assert.equal(existsSync(paths.file), false);
  saveRecoveryCopy(paths, info, dump);
  truncateSync(paths.file, maxDump + 1024 * 1024);
  assert.throws(() => openRecoveryCopy(paths), /size/);
  unlinkSync(paths.file);
  for (const n of [0, 31, 33]) {
    writeFileSync(paths.keyPath, Buffer.alloc(n));
    assert.throws(() => assertCapturePaths(paths));
    assert.equal(existsSync(paths.file), false);
  }
});

test('hosted recovery pins the database, role and network target, requires explicit opt-in and ignores ambient settings', unix, t => {
  const { env } = fixture(t);
  const { env: settings } = sourceDatabase({ ...env, PGHOST: 'wrong.invalid', PGDATABASE: 'alternate', PGUSER: 'unexpected',
    PGPASSWORD: 'unexpected', PGSERVICE: 'other', PGOPTIONS: 'unsafe', PGSSLROOTCERT: '/wrong', PGPORT: '6543' });
  assert.equal(settings.PGHOST, 'db.' + project.projectRef + '.supabase.co');
  assert.equal(settings.PGUSER, env.MINTEA_RECOVERY_ROLE);
  assert.equal(settings.PGDATABASE, 'postgres');
  assert.equal(settings.PGPORT, '5432');
  assert.equal(settings.PGSSLMODE, 'verify-full');
  assert.equal(settings.PGSSLROOTCERT, 'system');
  assert.equal(settings.PGSERVICE, undefined);
  assert.equal(settings.PGPASSWORD, undefined);
  assert.match(settings.PGOPTIONS, /default_transaction_read_only=on/);
  const pool = 'aws-0-us-east-1.pooler.supabase.com';
  assert.equal(sourceDatabase({ ...env, MINTEA_RECOVERY_SESSION_POOLER: pool }).env.PGUSER,
    env.MINTEA_RECOVERY_ROLE + '.' + project.projectRef);
  for (const bad of [
    { MINTEA_RECOVERY_READ_HOSTED: '' }, { MINTEA_RECOVERY_ROLE: 'user.any' }, { MINTEA_RECOVERY_PG_BIN: '.' },
    { MINTEA_RECOVERY_SESSION_POOLER: pool + '.example.test' }, { MINTEA_RECOVERY_SESSION_POOLER: pool + ':6543' },
    { MINTEA_RECOVERY_SESSION_POOLER: 'db.other.supabase.co' }, { MINTEA_RECOVERY_SESSION_POOLER: '/tmp' },
    { MINTEA_RECOVERY_PGPASSFILE: undefined }, { MINTEA_RECOVERY_SSLROOTCERT: './ca' },
  ]) assert.throws(() => sourceDatabase({ ...env, ...bad }));
  chmodSync(env.MINTEA_RECOVERY_PGPASSFILE, 0o644);
  assert.throws(() => sourceDatabase(env));
});

test('local restore requires a private socket, the dedicated database and same isolated server', unix, async t => {
  const { env, root } = fixture(t);
  const local = { ...env, PGHOST: 'foreign.invalid', MINTEA_RECOVERY_LOCAL_SOCKET: root };
  assert.throws(() => isolatedDatabase(local));
  const listener = createServer();
  listener.listen(join(root, '.s.PGSQL.5432'));
  await once(listener, 'listening');
  t.after(() => listener.close());
  const target = isolatedDatabase(local);
  assert.equal(target.env.PGHOST, root);
  assert.equal(target.env.PGDATABASE, 'mintea_rehearsal');
  assert.notEqual(target.env.PGPASSFILE, env.MINTEA_RECOVERY_PGPASSFILE);
  const good = { isolated: true, directory: root, unoccupied: true };
  await assertIsolated(async sql => {
    assert.match(sql, /listen_addresses/);
    assert.match(sql, /inet_server_addr\(\) is null/);
    assert.match(sql, /mintea_rehearsal/);
    return [good];
  }, target, true);
  for (const change of [{ isolated: false }, { directory: root + '-other' }, { unoccupied: false }]) {
    await assert.rejects(assertIsolated(async () => [{ ...good, ...change }], target, true), /dedicated offline/);
  }
  await assert.rejects(dumpSnapshot(target, 'invalid', ['public']), /Invalid snapshot/);
  await assert.rejects(dumpSnapshot(target, '12345678-12345678-1', ['*']), /Invalid snapshot/);
  await assert.rejects(readSnapshot(target, () => {}), /PostgreSQL 17/);
  chmodSync(root, 0o755);
  assert.throws(() => isolatedDatabase(local));
});

test('restore selects archive IDs in order, excluding only CREATE SCHEMA public', () => {
  const list = [
    '; TOC', '10; 2615 2200 SCHEMA - public pg_database_owner', '401; 0 0 ACL - SCHEMA public postgres',
    '11; 2615 2201 SCHEMA - public_extra postgres', '402; 0 0 COMMENT - SCHEMA public postgres',
    '221; 1259 17321 TABLE public other postgres', '199; 0 17321 TABLE DATA public other postgres', '',
  ].join('\n');
  assert.equal(restoreEntries(list), '401;\n11;\n402;\n221;\n199;\n');
  assert.throws(() => restoreEntries(''));
  assert.throws(() => restoreEntries(list + '10; 0 0 TABLE public duplicate postgres'));
  assert.throws(() => restoreEntries(list + '12; 0 0 SCHEMA - public owner'));
  assert.throws(() => restoreEntries(list + 'unrecognized entry'));
});

test('preflight compares PostgreSQL and gateway prerequisites without displaying their values', () => {
  const preflight = { major: 17, locale: ['C'], public_owner: 'postgres', extensions: [['pgcrypto', '1.3', 'public']],
    roles: [['reader', true, false, false]], memberships: [], no_large_objects: true, gateway_hook: 'mintea_mfa',
    global_default_acl: [['private-fixture-owner', 'r', [['private-fixture-owner', 'reader', 'SELECT', false]]]] };
  assertRuntimeReady({ ...preflight, mfa_function_present: true, code: 'source' },
    { ...preflight, mfa_function_present: false, code: 'empty' });
  for (const key of Object.keys(preflight)) {
    assert.throws(() => assertRuntimeReady(preflight, { ...preflight, [key]: null }), /prerequisites/);
  }
  assert.throws(() => assertRuntimeReady(preflight, { ...preflight, gateway_hook: 'private-fixture-setting', global_default_acl: [] }), {
    message: 'Rehearsal prerequisites differ. Check the PostgREST MFA pre-request hook, global default privileges.',
  });
});

test('CLI omits configuration, diagnostics and all secrets on error and refuses unknown commands', unix, async t => {
  const { env, root, paths } = fixture(t);
  const marker = join(root, 'invoked');
  writeFileSync(join(root, 'psql'), '#!/bin/sh\nif [ "$1" = --version ]; then echo "psql (PostgreSQL) 17.8"; exit 0; fi\n' +
    'echo private-diagnostic >&2\necho invoked > "' + marker + '"\nexit 1\n',
    { mode: 0o700, flag: 'wx' });
  await assert.rejects(runRecovery('capture', { ...env, MINTEA_RECOVERY_READ_HOSTED: '' }));
  await assert.rejects(runRecovery('capture', { ...env, MINTEA_RECOVERY_KEY_FILE: '' }));
  await assert.rejects(runRecovery('restore', env), /Unknown/);
  await assert.rejects(runRecovery('capture', env, AbortSignal.abort()));
  assert.equal(existsSync(marker), false);
  const result = spawnSync(process.execPath, [cli, 'capture'], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 1);
  assert.equal(existsSync(marker), true);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Recovery check incomplete/);
  for (const value of ['private-diagnostic', root, 'fictional-private-credential', project.projectRef]) {
    assert.equal(result.stderr.includes(value), false);
  }
  assert.equal(existsSync(paths.file), false);
  saveRecoveryCopy(paths, info, dump);
  await assert.rejects(runRecovery('restore-local', env), /Wrong recovery target/);
});

test('archives predating the runtime checks fail before connecting to a rehearsal database', unix, async t => {
  const { env, paths } = fixture(t);
  saveRecoveryCopy(paths, { version: 1, project: project.projectRef, manifest: { storageObjectsPresent: false } }, dump);
  const result = spawnSync(process.execPath, [cli, 'check-local'], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /archive lacks required gateway or default-privilege coverage/);
  assert.equal(result.stderr.includes(project.projectRef), false);
});
