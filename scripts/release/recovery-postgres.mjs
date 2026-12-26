import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import project from '../production-supabase.json' with { type: 'json' };
import { assertPrivateFile, maxDump } from './recovery-archive.mjs';
import { recoverySnapshotSettingsSql } from './recovery-manifest.mjs';

const run = promisify(execFile);
const timeout = 5 * 60_000;
const readOptions = '-c default_transaction_read_only=on -c statement_timeout=90000 -c lock_timeout=5000';

// Only fixed operator instructions belong in these errors. Keep subprocess
// output, file paths and connection settings out of their messages.
export class RecoveryPostgresError extends Error {}

function driver(env, signal) {
  const bin = env.MINTEA_RECOVERY_PG_BIN;
  if (!bin || !isAbsolute(bin)) {
    throw new RecoveryPostgresError('Set MINTEA_RECOVERY_PG_BIN to an absolute PostgreSQL 17 client directory.');
  }
  // Ignore ambient libpq environment variables, including passwords and
  // targets. Preserve the local dynamic library path.
  const common = { HOME: '/var/empty', LC_ALL: 'C', PGPORT: '5432', PGCONNECT_TIMEOUT: '10',
    PGAPPNAME: 'mintea-recovery', PGCLIENTENCODING: 'UTF8', PGGSSENCMODE: 'disable' };
  for (const name of ['DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH']) {
    if (env[name]) common[name] = env[name];
  }
  return { bin, env: common, signal };
}

export function sourceDatabase(env, signal) {
  const client = driver(env, signal);
  const role = env.MINTEA_RECOVERY_ROLE;
  if (env.MINTEA_RECOVERY_READ_HOSTED !== '1') {
    throw new RecoveryPostgresError('Set MINTEA_RECOVERY_READ_HOSTED=1 after confirming authorized hosted access.');
  }
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role ?? '')) {
    throw new RecoveryPostgresError('Set MINTEA_RECOVERY_ROLE to the approved PostgreSQL export role.');
  }
  const direct = 'db.' + project.projectRef + '.supabase.co';
  const host = env.MINTEA_RECOVERY_SESSION_POOLER ?? direct;
  if (host !== direct && !/^aws-\d+-[a-z]+-[a-z]+-\d+\.pooler\.supabase\.com$/.test(host)) {
    throw new RecoveryPostgresError('Use the direct host or set MINTEA_RECOVERY_SESSION_POOLER to the approved Supabase session pooler hostname for port 5432.');
  }
  const passfile = env.MINTEA_RECOVERY_PGPASSFILE;
  try {
    assertPrivateFile(passfile, 16_384);
  } catch {
    throw new RecoveryPostgresError('Set MINTEA_RECOVERY_PGPASSFILE to an owner-only password file in a canonical private directory outside the repository.');
  }
  const root = env.MINTEA_RECOVERY_SSLROOTCERT ?? 'system';
  if (root !== 'system') {
    let certificate;
    try {
      if (isAbsolute(root)) certificate = lstatSync(root, { throwIfNoEntry: false });
    } catch {
      // An unreadable path gets the same fixed certificate diagnostic.
    }
    if (!certificate?.isFile()) {
      throw new RecoveryPostgresError('Use system trust roots or set MINTEA_RECOVERY_SSLROOTCERT to the absolute path of the approved CA file.');
    }
  }
  Object.assign(client.env, {
    PGHOST: host, PGDATABASE: 'postgres', PGSSLMODE: 'verify-full', PGSSLROOTCERT: root, PGPASSFILE: passfile,
    PGUSER: host === direct ? role : role + '.' + project.projectRef, PGOPTIONS: readOptions,
  });
  return client;
}

export function isolatedDatabase(env, signal) {
  const client = driver(env, signal);
  const role = env.MINTEA_RECOVERY_LOCAL_ROLE ?? 'postgres';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new RecoveryPostgresError('Select the PostgreSQL role for the offline rehearsal.');
  const directory = env.MINTEA_RECOVERY_LOCAL_SOCKET;
  const socketInstruction = 'Set MINTEA_RECOVERY_LOCAL_SOCKET to the canonical directory of the offline PostgreSQL socket on port 5432.';
  if (!directory || !/^\/[a-zA-Z0-9_./-]+$/.test(directory)) throw new RecoveryPostgresError(socketInstruction);
  let canonical;
  let status;
  let socket;
  try {
    canonical = realpathSync(directory);
    status = lstatSync(directory);
    socket = lstatSync(join(directory, '.s.PGSQL.5432'));
  } catch {
    throw new RecoveryPostgresError(socketInstruction);
  }
  if (canonical !== directory) throw new RecoveryPostgresError(socketInstruction);
  if (!status.isDirectory() || status.uid !== process.getuid() || (status.mode & 0o077)
    || !socket.isSocket() || socket.uid !== status.uid) {
    throw new RecoveryPostgresError('Use an owner-only rehearsal socket directory and an offline PostgreSQL socket owned by the operator.');
  }
  Object.assign(client.env, {
    PGHOST: directory, PGDATABASE: 'mintea_rehearsal', PGUSER: role, PGSSLMODE: 'disable',
    PGPASSFILE: join(directory, '.unused-' + randomBytes(16).toString('hex')), PGOPTIONS: readOptions,
  });
  return client;
}

const connection = ['--no-password'];
const marker = () => 'end_' + randomBytes(16).toString('hex');
const validSnapshotId = snapshot => typeof snapshot === 'string' && /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9]+$/.test(snapshot);

function binary(client, program) {
  client.signal?.throwIfAborted();
  const path = join(client.bin, program);
  const check = spawnSync(path, ['--version'], { env: client.env, timeout: 5000, encoding: 'utf8', maxBuffer: 4096 });
  if (check.status !== 0 || !check.stdout.startsWith(program + ' (PostgreSQL) 17.')) {
    throw new RecoveryPostgresError(`The PostgreSQL 17 ${program} client is missing or incompatible. Check MINTEA_RECOVERY_PG_BIN.`);
  }
  return path;
}

export function checkRecoveryClients(client) {
  for (const program of ['psql', 'pg_dump', 'pg_restore']) binary(client, program);
}

function deadline(signal) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
}

// All SQL is generated by the recovery modules, with no operator-supplied
// queries. The connection stays open while the callback uses its snapshot.
export async function readSnapshot(client, work, { importSnapshot } = {}) {
  client.signal?.throwIfAborted();
  if (importSnapshot !== undefined && !validSnapshotId(importSnapshot)) throw new Error('Invalid recovery snapshot.');
  const child = spawn(binary(client, 'psql'), [
    ...connection, '--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1', '--file=-',
  ], { env: client.env, stdio: ['pipe', 'pipe', 'ignore'], signal: deadline(client.signal) });
  const exited = once(child, 'close').catch(() => [null]);
  child.stdin.on('error', () => child.kill());
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = output[Symbol.asyncIterator]();
  async function command(sql) {
    if (sql.includes('\\') || sql.includes('\0')) throw new Error('Unsupported recovery query.');
    const end = marker();
    child.stdin.write(sql + '\n\\echo ' + end + '\n');
    const rows = [];
    for (;;) {
      const { value, done } = await lines.next();
      if (done || value.length > 4 * 1024 * 1024 || rows.length > 2) throw new Error('Incomplete recovery query.');
      if (value === end) return rows;
      try {
        rows.push(JSON.parse(value));
      } catch {
        throw new Error('Invalid recovery response.');
      }
    }
  }
  try {
    const importSql = importSnapshot ? `SET TRANSACTION SNAPSHOT '${importSnapshot}';\n` : '';
    await command('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n' + importSql + recoverySnapshotSettingsSql);
    const query = sql => command('SELECT pg_catalog.row_to_json(x) FROM (' + sql + ') AS x;');
    const result = await work(query);
    await command('ROLLBACK;');
    child.stdin.end();
    if ((await exited)[0] !== 0) throw new Error('Could not complete recovery snapshot.');
    return result;
  } finally {
    output.close();
    if (child.exitCode === null) child.kill();
    await exited;
  }
}

export async function dumpSnapshot(client, snapshot, schemas) {
  if (!validSnapshotId(snapshot) || !schemas.length ||
    schemas.some(name => !/^[a-z_][a-z0-9_]{0,62}$/.test(name))) throw new Error('Invalid snapshot or schema filter.');
  const program = binary(client, 'pg_dump');
  try {
    const { stdout } = await run(program, [
      ...connection, '--format=custom', '--strict-names', '--quote-all-identifiers', '--snapshot=' + snapshot,
      ...schemas.map(name => '--schema=' + name),
    ], { env: client.env, maxBuffer: maxDump, encoding: 'buffer', signal: deadline(client.signal) });
    return stdout;
  } catch (error) {
    if (Buffer.isBuffer(error.stdout)) error.stdout.fill(0);
    throw new RecoveryPostgresError('pg_dump could not complete the database copy. Check export permissions, connection stability and the archive size limit.');
  }
}

const targetCheck = String.raw`
  select current_database() = 'mintea_rehearsal' and inet_server_addr() is null
    and current_setting('listen_addresses') = ''
    and current_setting('server_version_num')::integer between 170000 and 179999
    and not pg_is_in_recovery() as isolated,
    current_setting('unix_socket_directories') as directory,
    exists (select from pg_namespace where nspname = 'public') and not exists (
      select from pg_namespace where nspname in ('auth', 'storage', 'supabase_migrations', 'bill_concierge')
        or starts_with(nspname::text, 'mintea_')
    ) and not exists (
      select from (
        select oid as objid, 'pg_class'::regclass as classid from pg_class where relnamespace = 'public'::regnamespace
        union all
        select oid, 'pg_proc'::regclass from pg_proc where pronamespace = 'public'::regnamespace
        union all
        select oid, 'pg_type'::regclass from pg_type where typnamespace = 'public'::regnamespace
          and not (typelem <> 0 and typlen = -1)
      ) as existing
      where not exists (select from pg_depend d where d.classid = existing.classid and d.objid = existing.objid
        and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e')
    ) as unoccupied
`;

export async function assertIsolated(query, client, empty) {
  const [state] = await query(targetCheck);
  if (state?.isolated !== true || ![client.env.PGHOST, '"' + client.env.PGHOST + '"'].includes(state.directory)
    || (empty && state.unoccupied !== true)) {
    throw new RecoveryPostgresError('The target must be a dedicated offline rehearsal database.');
  }
}

// PG17 schema-filtered archives include CREATE SCHEMA public. A fresh
// template0 already has it, possibly containing required extension members.
// Keep ownership and grant verification, and never drop existing objects.
export function restoreEntries(list) {
  const seen = new Set();
  const ids = [];
  let publicSchema = false;
  for (const line of list.split('\n')) {
    if (!line || line.startsWith(';')) continue;
    const entry = /^(\d+); \d+ \d+ (.+)$/.exec(line);
    if (!entry || seen.has(entry[1])) throw new Error('Unexpected archive inventory.');
    seen.add(entry[1]);
    if (entry[2].startsWith('SCHEMA - public ')) {
      if (publicSchema) throw new Error('Unexpected duplicate public schema.');
      publicSchema = true;
    } else ids.push(entry[1]);
  }
  if (!ids.length) throw new Error('Empty recovery archive.');
  return ids.map(id => id + ';\n').join('');
}

async function invokeRestore(client, dump, args, list = false) {
  const child = spawn(binary(client, 'pg_restore'), args, {
    env: { ...client.env, PGOPTIONS: '-c lock_timeout=5000' },
    stdio: ['pipe', list ? 'pipe' : 'ignore', 'ignore'], signal: deadline(client.signal),
  });
  const exited = once(child, 'close').catch(() => [null]);
  let failed = false;
  let inventory = '';
  child.stdout?.setEncoding('utf8').on('data', text => {
    if (inventory.length + text.length > 8 * 1024 * 1024) {
      failed = true;
      child.kill();
    } else inventory += text;
  });
  child.stdin.on('error', error => {
    // --list can exit successfully immediately after the TOC and close
    // the pipe before receiving a large archive's table data.
    if (!list || !['EPIPE', 'ERR_STREAM_DESTROYED'].includes(error.code)) failed = true;
  });
  child.stdin.end(dump);
  if ((await exited)[0] !== 0 || failed) {
    throw new RecoveryPostgresError(list ? 'pg_restore could not read the private archive inventory.'
      : 'The isolated pg_restore failed. Check the offline database prerequisites and restore role permissions.');
  }
  return inventory;
}

export async function restoreIsolated(env, dump, verifyPrerequisites, signal) {
  const client = isolatedDatabase(env, signal);
  if (env.MINTEA_RECOVERY_RESTORE_LOCAL !== '1') throw new RecoveryPostgresError('Local restore is disabled.');
  if (env.MINTEA_RECOVERY_NO_EGRESS !== '1') {
    throw new RecoveryPostgresError('Confirm the rehearsal server cannot reach external services.');
  }
  const entries = restoreEntries(await invokeRestore(client, dump, ['--list'], true));
  const temp = mkdtempSync(join(tmpdir(), 'mintea-restore-'));
  try {
    const order = join(temp, 'order');
    writeFileSync(order, entries, { flag: 'wx', mode: 0o600 });
    await readSnapshot(client, async query => {
      await assertIsolated(query, client, true);
      await verifyPrerequisites(query);
    });
    await invokeRestore(client, dump, [
      ...connection, '--single-transaction', '--exit-on-error', '--dbname=mintea_rehearsal', '--use-list=' + order,
    ]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
