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
    database_owner: 'postgres', database_acl: [['postgres', null, 'CONNECT', false]],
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
  assert.match(result.stderr, /archive lacks current gateway or privilege coverage/);
  assert.equal(result.stderr.includes(project.projectRef), false);
});

function inventoryArchive() {
  return {
    version: 3,
    project: project.projectRef,
    captured: '2026-12-26T15:00:00.000Z',
    manifest: { version: 2, schemas: ['public', 'auth', 'storage', 'supabase_migrations'],
      roles: ['private-inventory-role'], digest: 'a'.repeat(64), storageObjectsPresent: false },
    runtime: {
      major: 17, locale: ['C', 'C', 'c', null, null, null, null],
      database_owner: 'local-fixture-admin', database_acl: [['local-fixture-admin', null, 'CONNECT', false]],
      public_owner: 'private-inventory-role', no_large_objects: true, mfa_function_present: true, gateway_hook: 'mintea_mfa',
      extensions: [['pgcrypto', '1.3', 'extensions']],
      roles: [['private-inventory-role', true, false, false], ['local-fixture-admin', true, true, true]],
      memberships: [['private-inventory-role', 'local-fixture-admin', true, true, true]],
      global_default_acl: [['private-inventory-role', 'r', [['private-inventory-role', null, 'SELECT', false]]]],
      code: 'private-routine-fingerprint',
      unexpected: { password: 'fictional-do-not-export' },
    },
  };
}

function fakeSource(root, scenario) {
  const snapshot = '00000001-00000002-3';
  const exporter = join(root, 'exporter');
  const protocol = join(root, 'protocol');
  const dumpInvocation = join(root, 'dump-invocation');
  const { runtime, manifest: { schemas, roles, digest } } = inventoryArchive();
  const relations = [
    ['auth', 'users'], ['auth', 'identities'], ['storage', 'buckets'], ['storage', 'objects'],
    ['supabase_migrations', 'schema_migrations'],
  ].map(([schema, name]) => ({ schema, name, kind: 'r' }));
  const catalog = {
    schemas, roles, relations, metadata_digest: digest, missing_usage: false,
    missing_select: scenario === 'select', active_rls: scenario === 'rls', unsupported_dependencies: false,
  };
  const executable = { mode: 0o700, flag: 'wx' };
  writeFileSync(join(root, 'pg_dump'), '#!' + process.execPath + '\n' +
    'if (process.argv[2] === "--version") console.log("pg_dump (PostgreSQL) 17.8");\n' +
    'else require("node:fs").writeFileSync(' + JSON.stringify(dumpInvocation) + ', "invoked");\n', executable);
  writeFileSync(join(root, 'pg_restore'), '#!/bin/sh\nif [ "$1" = --version ]; then echo "pg_restore (PostgreSQL) 17.8"; else exit 1; fi\n', executable);
  writeFileSync(join(root, 'psql'), '#!' + process.execPath + '\n' + String.raw`
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { createInterface } = require('node:readline');
if (process.argv[2] === '--version') {
  console.log('psql (PostgreSQL) 17.8');
  process.exit(0);
}
const fixture = ` + JSON.stringify({
    snapshot, exporter, protocol, scenario, runtime: { ...runtime, code: digest }, catalog,
  }) + String.raw`;
const record = event => appendFileSync(fixture.protocol, event + '\n');
const fail = () => {
  console.error('private-diagnostic');
  process.exit(1);
};
let command = [];
let imported = false;
let commands = 0;
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.startsWith('\\echo ')) {
    if (line) command.push(line);
    return;
  }
  const sql = command.join('\n');
  if (commands++ === 0) {
    if (command[0] !== 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;') fail();
    if (command[1] === "SET TRANSACTION SNAPSHOT '" + fixture.snapshot + "';") {
      if (command.slice(2).some(statement => !statement.startsWith('set local '))) fail();
      // A separate process must still own the export when the import starts.
      const pid = Number(readFileSync(fixture.exporter, 'utf8'));
      if (pid === process.pid) fail();
      process.kill(pid, 0);
      record('import');
      if (fixture.scenario === 'import') fail();
      imported = true;
    } else if (command.slice(1).some(statement => !statement.startsWith('set local '))) fail();
  } else if (!imported && sql.includes('pg_export_snapshot()')) {
    writeFileSync(fixture.exporter, String(process.pid), { flag: 'wx' });
    record('export');
    console.log(JSON.stringify({ id: fixture.snapshot, primary_server: true }));
  } else if (sql.includes('pg_current_snapshot()')) {
    console.log(JSON.stringify({
      compatible: true, backend: String(process.pid), started: 'private-start',
      snapshot: imported && fixture.scenario === 'mismatch' ? 'private-other-snapshot' : 'private-snapshot-state',
    }));
  } else if (sql.includes('as primary_server')) {
    console.log(JSON.stringify({ primary_server: true }));
  } else if (sql.includes('as global_default_acl')) {
    console.log(JSON.stringify(fixture.runtime));
  } else if (sql.includes('as missing_usage')) {
    console.log(JSON.stringify(fixture.catalog));
  } else if (sql.includes('as objects_present')) {
    console.log(JSON.stringify({ objects_present: fixture.scenario === 'storage' }));
  } else if (sql === 'ROLLBACK;') {
    record(imported ? 'rollback-import' : 'rollback-export');
  } else {
    fail();
  }
  console.log(line.slice(6));
  command = [];
});
`, executable);
  return { protocol, dumpInvocation };
}

test('source check imports from a live read-only session and creates no archive', unix, async t => {
  for (const [scenario, diagnostic] of [
    ['ready', null],
    ['import', 'Could not import the snapshot in a second read-only connection. Verify session pooling and connection capacity.'],
    ['mismatch', 'A separate read-only session could not verify the exported recovery snapshot.'],
    ['select', 'The recovery reader lacks SELECT on a covered table or sequence.'],
    ['rls', 'Row-level security can filter a covered recovery table.'],
    ['storage', 'Nonempty Storage requires separate verification of backing object bytes.'],
  ]) await t.test(scenario, subtest => {
    const { env, root, paths } = fixture(subtest);
    const { protocol, dumpInvocation } = fakeSource(root, scenario);
    unlinkSync(paths.keyPath);
    delete env.MINTEA_RECOVERY_KEY_FILE;
    delete env.MINTEA_RECOVERY_ARCHIVE;
    const result = spawnSync(process.execPath, [cli, 'check-source'], { env, encoding: 'utf8', timeout: 15_000 });
    assert.equal(result.status, diagnostic ? 1 : 0);
    assert.equal(result.stdout, diagnostic ? '' :
      'Source checks passed. PostgreSQL 17 clients are available, a second read-only session imported the snapshot, covered tables and sequences allow unfiltered reads, and the Storage object catalog is empty. No archive was created.\n');
    assert.equal(result.stderr, diagnostic ? diagnostic + '\n' : '');
    assert.equal(readFileSync(protocol, 'utf8'), diagnostic ?
      'export\nimport\n' : 'export\nimport\nrollback-import\nrollback-export\n');
    for (const file of [paths.keyPath, paths.file, dumpInvocation]) assert.equal(existsSync(file), false);
  });
});

test('source check verifies all three PostgreSQL 17 clients before opening a snapshot', unix, async t => {
  for (const program of ['psql', 'pg_dump', 'pg_restore']) await t.test(program, subtest => {
    const { env, root, paths } = fixture(subtest);
    const { protocol, dumpInvocation } = fakeSource(root, 'ready');
    const binary = join(root, program);
    unlinkSync(binary);
    const check = () => spawnSync(process.execPath, [cli, 'check-source'], { env, encoding: 'utf8', timeout: 15_000 });
    const expected = `The PostgreSQL 17 ${program} client is missing or incompatible. Check MINTEA_RECOVERY_PG_BIN.\n`;
    const missing = check();
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, '');
    assert.equal(missing.stderr, expected);
    writeFileSync(binary, `#!/bin/sh\necho '${program} (PostgreSQL) 18.0 private-version-output'\n`, { mode: 0o700, flag: 'wx' });
    const incompatible = check();
    assert.equal(incompatible.status, 1);
    assert.equal(incompatible.stdout, '');
    assert.equal(incompatible.stderr, expected);
    for (const file of [protocol, dumpInvocation, paths.file]) assert.equal(existsSync(file), false);
  });
});

test('source configuration failures name the setting without emitting private input', unix, t => {
  const { env, root } = fixture(t);
  const { protocol } = fakeSource(root, 'ready');
  for (const [setting, value] of [
    ['MINTEA_RECOVERY_PG_BIN', 'private-relative-path'],
    ['MINTEA_RECOVERY_READ_HOSTED', 'private-opt-in'],
    ['MINTEA_RECOVERY_ROLE', 'private-invalid-role'],
    ['MINTEA_RECOVERY_SESSION_POOLER', 'private-invalid-host'],
    ['MINTEA_RECOVERY_PGPASSFILE', join(root, 'private-nonexistent-file')],
    ['MINTEA_RECOVERY_SSLROOTCERT', join(root, 'private-nonexistent-ca')],
  ]) {
    const result = spawnSync(process.execPath, [cli, 'check-source'], {
      env: { ...env, [setting]: value }, encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(setting));
    assert.equal(result.stderr.includes(value), false);
    assert.equal(result.stderr.includes(root), false);
  }
  assert.equal(existsSync(protocol), false);
});

test('the local rehearsal check verifies pg_restore before opening its snapshot', unix, async t => {
  const { env, root, paths } = fixture(t);
  const { protocol } = fakeSource(root, 'ready');
  saveRecoveryCopy(paths, inventoryArchive(), dump);
  unlinkSync(join(root, 'pg_restore'));
  const listener = createServer();
  listener.listen(join(root, '.s.PGSQL.5432'));
  await once(listener, 'listening');
  t.after(() => listener.close());
  const result = spawnSync(process.execPath, [cli, 'check-local'], {
    env: { ...env, MINTEA_RECOVERY_LOCAL_SOCKET: root }, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /PostgreSQL 17 pg_restore client is missing or incompatible/);
  assert.equal(existsSync(protocol), false);
});

test('capture and source comparison report newly nonempty Storage before dumping', unix, t => {
  const { env, root, paths } = fixture(t);
  const { dumpInvocation } = fakeSource(root, 'storage');
  const check = operation => spawnSync(process.execPath, [cli, operation], { env, encoding: 'utf8', timeout: 15_000 });
  const capture = check('capture');
  assert.equal(existsSync(paths.file), false);
  saveRecoveryCopy(paths, inventoryArchive(), dump);
  const comparison = check('compare-source');
  for (const result of [capture, comparison]) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Nonempty Storage requires separate verification of backing object bytes.\n');
  }
  assert.equal(existsSync(dumpInvocation), false);
});

test('prerequisite export writes only the allowlisted catalog fields and needs no database connection', unix, t => {
  const { paths, files } = fixture(t);
  const file = join(files, 'inventory.json');
  const archive = inventoryArchive();
  saveRecoveryCopy(paths, archive, dump);
  const result = spawnSync(process.execPath, [cli, 'export-prerequisites'], {
    env: {
      MINTEA_RECOVERY_ARCHIVE: paths.file, MINTEA_RECOVERY_KEY_FILE: paths.keyPath,
      MINTEA_RECOVERY_PREREQUISITES_FILE: file,
    },
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'Saved the private restore prerequisites.\n');
  assert.equal(result.stderr, '');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    version: 2,
    postgresqlMajor: 17,
    encoding: 'UTF8',
    collation: { collate: 'C', ctype: 'C', provider: 'c', locale: null, icuRules: null, version: null, actualVersion: null },
    databaseOwner: 'local-fixture-admin',
    databasePrivileges: [{ grantor: 'local-fixture-admin', grantee: null, privilege: 'CONNECT', grantable: false }],
    publicSchemaOwner: 'private-inventory-role',
    postgrestPreRequest: 'mintea_mfa',
    extensions: [{ name: 'pgcrypto', version: '1.3', schema: 'extensions' }],
    roles: [
      { name: 'private-inventory-role', inherit: true, bypassRls: false, superuser: false },
      { name: 'local-fixture-admin', inherit: true, bypassRls: true, superuser: true },
    ],
    memberships: [{ role: 'private-inventory-role', member: 'local-fixture-admin', admin: true, inherit: true, set: true }],
    globalDefaultPrivileges: [{ role: 'private-inventory-role', objectType: 'r',
      grants: [{ grantor: 'private-inventory-role', grantee: null, privilege: 'SELECT', grantable: false }] }],
  });
});

test('prerequisite export refuses unsafe destinations without replacing any file', unix, async t => {
  const { env, root, paths } = fixture(t);
  saveRecoveryCopy(paths, inventoryArchive(), dump);
  const directory = join(root, 'inventory');
  mkdirSync(directory, { mode: 0o700 });
  const output = join(directory, 'inventory.json');
  const other = join(root, 'linked-directory');
  symlinkSync(directory, other);
  const exportTo = file => runRecovery('export-prerequisites', { ...env, MINTEA_RECOVERY_PREREQUISITES_FILE: file });
  for (const file of [undefined, 'relative.json', paths.file, paths.keyPath, join(other, 'inventory.json')]) {
    await assert.rejects(exportTo(file));
  }
  chmodSync(directory, 0o755);
  await assert.rejects(exportTo(output));
  chmodSync(directory, 0o700);
  writeFileSync(join(directory, '.git'), 'fixture', opt);
  await assert.rejects(exportTo(output));
  unlinkSync(join(directory, '.git'));
  assert.equal(existsSync(output), false);
  symlinkSync(paths.file, output);
  await assert.rejects(exportTo(output));
  unlinkSync(output);
  writeFileSync(output, 'previous file', opt);
  await assert.rejects(exportTo(output));
  assert.equal(readFileSync(output, 'utf8'), 'previous file');
  assert.deepEqual(openRecoveryCopy(paths).metadata, inventoryArchive());
});

test('prerequisite export refuses tampered, incompatible or malformed archives before creating output', unix, async t => {
  const { env, paths, files } = fixture(t);
  const output = join(files, 'inventory.json');
  const run = () => runRecovery('export-prerequisites', { ...env, MINTEA_RECOVERY_PREREQUISITES_FILE: output });
  const unsupported = { ...inventoryArchive(), version: 2 };
  const invalid = inventoryArchive();
  invalid.runtime.roles[0][0] = { private: 'unexpected-nested-data' };
  for (const archive of [unsupported, invalid, { ...inventoryArchive(), project: 'other-project' }]) {
    saveRecoveryCopy(paths, archive, dump);
    await assert.rejects(run());
    assert.equal(existsSync(output), false);
    unlinkSync(paths.file);
  }
  saveRecoveryCopy(paths, inventoryArchive(), dump);
  const damaged = readFileSync(paths.file);
  damaged[damaged.length - 1] ^= 1;
  writeFileSync(paths.file, damaged);
  await assert.rejects(run(), /authenticated/);
  assert.equal(existsSync(output), false);
});
