import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { enrollmentRelease } from './release/enrollment.mjs';
import { launchHoldSql } from './release/launch-scope.mjs';
import { fictionalEnrollment } from './local-ledger-enrollment.mjs';
import { releasedSchemaSql } from './deploy-backend.mjs';
import { release } from './verify-production-readiness.mjs';

// The release probe returns a contract plus boolean checks. Enforce every
// check, including new ones, before seeding users or running a ledger test.
export const ledgerReadySql = `
  select 1 as ready from (${releasedSchemaSql}) as probe
  where (${launchHoldSql}) and probe.contract = '${release}' and probe.released and probe.service_consent_guard
    and not exists (
      select 1 from jsonb_each(to_jsonb(probe) - 'contract') as checks
      where checks.value is distinct from 'true'::jsonb
    )
`;

const origin = 'http://127.0.0.1';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const runFile = promisify(execFile);
const bootstrap = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create role fixture_api login noinherit;
  grant anon, authenticated to fixture_api;
  create schema storage;
  create table storage.objects (bucket_id text, name text, primary key(bucket_id, name));
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  alter table storage.objects enable row level security;
  alter table storage.buckets enable row level security;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key);
`;

const simulatedAuth = `
  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}',
    email_confirmed_at timestamptz default now(), deleted_at timestamptz, banned_until timestamptz);
  create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
  create table auth.mfa_factors (user_id uuid not null, status text not null);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
`;

function reader(name) {
  return { id: randomUUID(), email: `${name}@example.test`, session: randomUUID() };
}

function seed(readers, memberAgain) {
  const { owner, member } = readers;
  return `
    insert into auth.users (id, email) values ${Object.values(readers).map(({ id, email }) => `('${id}', '${email}')`).join(', ')};
    insert into auth.sessions (id, user_id, aal) values
      ${[...Object.values(readers), memberAgain].map(({ id, session }) => `('${session}', '${id}', 'aal1')`).join(', ')};
    update household_members set household_id = (select household_id from profiles where id = '${owner.id}'), role = 'member'
      where user_id = '${member.id}';
    update profiles set household_id = (select household_id from profiles where id = '${owner.id}') where id = '${member.id}';
    update households set plaid_environment = 'sandbox';
  `;
}

function start(executable, args, env, services, cwd) {
  const child = spawn(executable, args, { env, cwd, stdio: 'ignore' });
  const service = { child, stopped: false };
  service.closed = new Promise((resolve) => {
    child.once('error', (error) => { service.error = error.code; });
    child.once('close', () => { service.stopped = true; resolve(); });
  });
  services.push(service);
  return service;
}

async function stop(service) {
  if (!service.stopped) service.child.kill('SIGTERM');
  const timeout = setTimeout(() => { if (!service.stopped) service.child.kill('SIGKILL'); }, 3000);
  try { await service.closed; } finally { clearTimeout(timeout); }
}

async function setupDatabase({ database, psql, script, temporary, env, signal }) {
  const args = ['--no-psqlrc', '--no-password', '--quiet', '--set=ON_ERROR_STOP=1',
    `--host=${temporary}`, '--port=5432', '--username=fixture_admin', '--dbname=postgres'];
  const options = { cwd: migrations, env, signal, encoding: 'utf8' };
  const deadline = Date.now() + 20_000;
  while (true) {
    signal.throwIfAborted();
    if (database.stopped || database.error) {
      throw new Error(`Could not start the disposable PostgreSQL service (${database.error ?? 'exited'}).`);
    }
    try {
      await runFile(psql, [...args, '--command=select 1'], { ...options, timeout: 3000 });
      break;
    } catch (error) {
      signal.throwIfAborted();
      if (error.code !== 2 && !error.killed) {
        throw new Error(`Could not run the disposable PostgreSQL client (${error.code ?? 'failed'}). Check the local psql binary.`);
      }
      if (Date.now() >= deadline) throw new Error('The disposable PostgreSQL service did not accept a local connection.');
    }
    await sleep(100, undefined, { signal });
  }
  try {
    await runFile(psql, [...args, `--file=${script}`], { ...options, timeout: 90_000, maxBuffer: 4_000_000 });
  } catch (error) {
    signal.throwIfAborted();
    const diagnostic = error.stderr?.match(/^.*\b(?:ERROR|FATAL|PANIC):[^\r\n]+/m)?.[0];
    throw new Error(diagnostic ?? `Could not apply the disposable ledger migrations (${error.code ?? error.signal ?? 'failed'}).`);
  }
}

function socketFetch(socketPath, runSignal) {
  return async (input, options) => {
    const incoming = new Request(input, options);
    const url = new URL(incoming.url);
    if (url.origin !== origin || !url.pathname.startsWith('/rest/v1/')) {
      throw new Error('The ledger fixture only accepts its own REST requests.');
    }
    const body = incoming.body ? Buffer.from(await incoming.arrayBuffer()) : null;
    const headers = Object.fromEntries(incoming.headers);
    if (body) headers['content-length'] = String(body.length);
    const signal = AbortSignal.any([runSignal, incoming.signal, AbortSignal.timeout(8000)]);
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest({ socketPath, path: url.pathname.slice('/rest/v1'.length) + url.search,
        method: incoming.method, headers, signal }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const status = response.statusCode;
          const empty = [204, 205, 304].includes(status) || incoming.method === 'HEAD';
          resolve(new Response(empty ? null : Buffer.concat(chunks), { status, headers: response.headers }));
        });
      });
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  };
}

export async function withLedgerFixture(run, signal, { fixtureSql = '', serviceAccess = false, edgeAccess = false, startAuth, beforeEnrollment } = {}) {
  const temporary = mkdtempSync(join(tmpdir(), 'mt-ledger-'));
  const data = join(temporary, 'pg');
  const socket = join(temporary, 'rest.sock');
  const services = [];
  const env = Object.fromEntries(['PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH']
    .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  const pgBin = process.env.MINTEA_LOCAL_LEDGER_PG_BIN;
  const pg = (name) => pgBin ? join(pgBin, name) : name;
  const psql = process.env.MINTEA_LOCAL_LEDGER_PSQL ?? pg('psql');
  const readers = { owner: reader('owner'), member: reader('member'), newcomer: reader('newcomer'), outsider: reader('outsider') };
  const memberAgain = { ...readers.member, session: randomUUID() };
  const key = randomBytes(48).toString('hex');
  try {
    if (Buffer.byteLength(join(temporary, '.s.PGSQL.5432')) >= 104) {
      throw new Error('Use a shorter local temporary directory for the Unix sockets.');
    }
    const init = spawnSync(pg('initdb'), ['-D', data, '-U', 'fixture_admin', '--auth-local=trust',
      '--auth-host=reject', '--no-locale', '--encoding=UTF8'], { env, encoding: 'utf8', timeout: 60_000 });
    if (init.status !== 0) throw new Error(`Could not initialize disposable PostgreSQL (${init.error?.code ?? init.status}). Check the local binary and run as a regular user.`);

    const names = readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort();
    if (!names.length || names.some((name) => !/^\d{14}_[\w-]+\.sql$/.test(name))) {
      throw new Error('The fixture expects timestamped SQL migrations.');
    }
    signal.throwIfAborted();
    // Standalone startup can assign fixture tables OIDs in the system range,
    // where PostgreSQL skips RLS. Apply migrations through a normal backend.
    const database = start(pg('postgres'), ['-D', data, '-c', 'listen_addresses=', '-c', 'port=5432',
      '-c', `unix_socket_directories="${temporary.replaceAll('"', '""')}"`], env, services);
    let auth;
    if (startAuth) {
      const script = join(temporary, 'bootstrap.sql');
      writeFileSync(script, `${bootstrap}
        create role postgres nologin;
        create role fixture_auth login noinherit;
        create schema auth authorization fixture_auth;
        alter role fixture_auth set search_path = auth, public;
        grant usage on schema auth to anon, authenticated, service_role;`, { mode: 0o600 });
      await setupDatabase({ database, psql, script, temporary, env, signal });
      auth = await startAuth({
        databaseUrl: `postgresql://fixture_auth@/postgres?host=${encodeURIComponent(temporary)}&port=5432&sslmode=disable`,
        signingKey: key,
        spawnAuth: (executable, args, variables) => start(executable, args, { ...env, ...variables }, services, temporary),
      });
    }

    const stages = startAuth ? [] : [bootstrap, simulatedAuth];
    stages.push(...names.map((name) => `\\i ${name}
      insert into supabase_migrations.schema_migrations (version) values ('${name.slice(0, 14)}');`));
    stages.push(`do $$ begin
      if not exists (${ledgerReadySql}) then
        raise exception 'The disposable ledger failed release checks: %', coalesce((
          select string_agg(checks.key, ', ' order by checks.key)
          from (${releasedSchemaSql}) as probe, lateral jsonb_each(to_jsonb(probe)) as checks
          where case when checks.key = 'contract' then checks.value is distinct from to_jsonb('${release}'::text)
            else checks.value is distinct from 'true'::jsonb end
        ), 'missing release probe');
      end if;
    end $$;`);
    if (!startAuth) stages.push(fictionalEnrollment, seed(readers, memberAgain));
    if (serviceAccess) stages.push('grant service_role to fixture_api;');
    if (fixtureSql) stages.push(fixtureSql);
    // Check the effective policy as a real reader, including on a fresh cluster.
    stages.push(`set local role authenticated;
      do $$ begin
        if not row_security_active('public.accounts') or not row_security_active('public.transactions') then
          raise exception 'Row security must be active for ledger readers';
        end if;
      end $$;`);
    // Authenticate a pre-existing invitation on the upgraded server. Issue
    // it before the signup hold so no test exception enters the release.
    if (beforeEnrollment) {
      const boundary = names.findIndex(name => name.startsWith(enrollmentRelease + '_'));
      if (!startAuth || boundary < 1) throw new Error('Expected real Auth and the signup migration.');
      const prior = join(temporary, 'before-enrollment.sql');
      writeFileSync(prior, stages.splice(0, boundary).map(sql => `begin;\n${sql}\ncommit;\n`).join('\n'), { mode: 0o600 });
      await setupDatabase({ database, psql, script: prior, temporary, env, signal });
      await beforeEnrollment(token(null, 'service_role'));
    }
    const script = join(temporary, 'setup.sql');
    writeFileSync(script, stages.map((sql) => `begin;\n${sql}\ncommit;\n`).join('\n'), { mode: 0o600 });
    await setupDatabase({ database, psql, script, temporary, env, signal });

    const api = start(process.env.MINTEA_LOCAL_LEDGER_POSTGREST ?? 'postgrest', [], {
      ...env, PGRST_DB_URI: `postgresql://fixture_api@/postgres?host=${encodeURIComponent(temporary)}&port=5432`,
      PGRST_JWT_SECRET: key, PGRST_DB_ANON_ROLE: 'anon', PGRST_DB_PRE_REQUEST: 'public.enforce_financial_mfa',
      PGRST_DB_MAX_ROWS: '1000', PGRST_SERVER_HOST: '127.0.0.1', PGRST_SERVER_UNIX_SOCKET: socket,
      PGRST_SERVER_UNIX_SOCKET_MODE: '600',
    }, services);

    function token(user, role) {
      const claims = user ? { role, sub: user.id, session_id: user.session, aal: 'aal1', email: user.email } : { role };
      const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: Math.floor(Date.now() / 1000) + 600 })}`;
      return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
    }

    const transport = socketFetch(socket, signal);
    const anon = token(null, 'anon');
    const connect = (user, role, adapt = (fetch) => fetch) => createClient(origin, anon, {
      accessToken: async () => token(user, role),
      global: { fetch: adapt(transport), headers: { 'X-Client-Info': 'mintea/ledger-v2' } },
    });
    const client = (user, adapt) => connect(user, user ? 'authenticated' : 'anon', adapt);
    const probe = client(startAuth ? null : readers.owner);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const failed = [database, api].find((service) => service.stopped || service.error);
      if (failed) throw new Error(`Could not start the disposable ${failed === database ? 'PostgreSQL' : 'PostgREST'} service (${failed.error ?? 'exited'}).`);
      if (existsSync(socket)) {
        const result = await probe.rpc('mintea_release_version');
        if (!result.error && result.data === release) {
          console.log(`Applied ${names.length} migrations. Backend contract ${result.data}.`);
          const service = serviceAccess ? connect(null, 'service_role') : undefined;
          const edge = edgeAccess && serviceAccess ? {
            origin, transport, token: (reader) => token(reader, 'authenticated'), serviceToken: token(null, 'service_role'), anonToken: anon,
          } : undefined;
          return await run({ client, readers, memberAgain, service, edge, auth });
        }
      }
      await sleep(150, undefined, { signal });
    }
    throw new Error('The disposable PostgREST service did not expose the migrated schema.');
  } finally {
    for (const service of services.reverse()) await stop(service);
    rmSync(temporary, { recursive: true });
  }
}
