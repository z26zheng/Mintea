// MINTEA_LOCAL_LEGACY_FAMILY_QA=1 node scripts/test-local-legacy-family-upgrade.mjs
// Use PostgreSQL 17+ with pgcrypto and pg_trgm on PATH, or set MINTEA_LOCAL_LEDGER_PG_BIN
// and MINTEA_LOCAL_LEDGER_PSQL as for the local ledger fixture. Uses only a private Unix socket.
// Also set MINTEA_LOCAL_LEGACY_FAMILY_SNAPSHOT_QA=1 to rehearse an encrypted snapshot
// and restore before upgrading. Use pg_dump and pg_restore from the same bin directory as psql.
// Capture only the synthetic fixture below and restore into a separate cluster.
// Both clusters get explicit fixture roles. The archive and process-local key are disposable.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { historyCatalogSql, legacyBridgeCatalogSql, legacyFiles as historical } from './release/migration-history.mjs';

const bridge = '20260809000800_reconcile_legacy_family_schema.sql';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const archive = new URL('../supabase/legacy-family/', import.meta.url);
const pkg = new URL('../', import.meta.url);
const run = promisify(execFile);
const id = (n) => `21400000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, member, account, transaction, plan, event, contribution, property, unrelated, transfer, departure, ownerIdentity] =
  Array.from({ length: 12 }, (_, index) => id(index + 1));

// pg_dump covers the database. Recreate the fixture's cluster roles explicitly at each destination.
const fixtureRoles = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create role authenticator noinherit;
  create role supabase_auth_admin;
  grant anon, authenticated, service_role to authenticator;
`;

const bootstrap = `
  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create table auth.identities (
    id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    provider text not null,
    provider_id text not null,
    identity_data jsonb not null,
    unique (provider, provider_id)
  );
  grant usage on schema auth to supabase_auth_admin;
  grant select, delete on auth.users to supabase_auth_admin;
  create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
  create table auth.mfa_factors (user_id uuid not null, status text not null);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  create schema storage;
  create table storage.objects (bucket_id text, name text, primary key (bucket_id, name));
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  alter table storage.objects enable row level security;
  alter table storage.buckets enable row level security;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key);
`;

const seed = `
  insert into auth.users (id,email) values
    ('${owner}','owner@example.test'), ('${member}','member@example.test'), ('${unrelated}','unrelated@example.test');
  insert into auth.identities (id, user_id, provider, provider_id, identity_data)
  values ('${ownerIdentity}', '${owner}', 'email', '${owner}',
    jsonb_build_object('sub', '${owner}', 'email', 'owner@example.test'));
  update public.household_members
  set household_id = (select household_id from public.profiles where id = '${owner}'), role = 'member'
  where user_id = '${member}';
  update public.profiles set household_id = (select household_id from public.profiles where id = '${owner}')
  where id = '${member}';

  insert into public.accounts (id, household_id, owner_user_id, name, type, is_manual, visibility, current_balance_cents)
  select '${account}'::uuid, household_id, id, 'Synthetic shared account', 'depository'::public.account_type, false, 'family', 1000
  from public.profiles where id = '${owner}'
  union all
  select '${property}'::uuid, household_id, id, 'Synthetic home', 'real_estate'::public.account_type, true, 'private', 17200000
  from public.profiles where id = '${owner}';
  insert into public.account_balances (account_id, household_id, date, balance_cents)
  select id, household_id, date '2026-07-29', current_balance_cents from public.accounts
  where id in ('${account}','${property}');
  insert into public.property_details (account_id,household_id,address_line,last_valuation_cents)
  select id, household_id, 'Synthetic address', current_balance_cents from public.accounts where id = '${property}';

  insert into public.transactions (id, household_id, account_id, date, amount_cents, description, review_assignee_user_id)
  select '${transaction}', household_id, id, date '2026-07-29', -100, 'Synthetic ledger entry', '${member}'
  from public.accounts where id = '${account}';
  insert into public.budget_category_plans (id, household_id, category_id, month, planned_cents, created_by_user_id)
  select '${plan}', profile.household_id, category.id, date '2026-07-01', 7800, '${member}'
  from public.profiles profile join public.categories category on category.household_id = profile.household_id
  where profile.id = '${owner}' order by category.id limit 1;
  insert into public.budget_plan_contributions (id, household_id, plan_id, user_id, amount_cents, note)
  select '${contribution}', household_id, id, '${member}', 500, 'Synthetic contribution'
  from public.budget_category_plans where id = '${plan}';
  insert into public.family_activity_events (id, household_id, actor_user_id, subject_user_id, event_type, visibility, metadata)
  select history.id, profile.household_id, profile.id, '${member}', history.kind, 'private', history.metadata
  from public.profiles profile cross join (values
    ('${event}'::uuid, 'transaction_review_changed',
      jsonb_build_object('assigned_to','${member}','needs_review',true)),
    ('${transfer}'::uuid, 'account_stewardship_changed',
      jsonb_build_object('from_user_id','${member}','to_user_id','${owner}')),
    ('${departure}'::uuid, 'family_member_removed',
      jsonb_build_object('from_user_id','${owner}','to_user_id','${member}',
        'new_household_id',(select household_id from public.profiles where id = '${unrelated}'),'accounts_moved',2))
  ) as history(id,kind,metadata) where profile.id = '${owner}';
`;

const snapshots = [
  ['family_activity', 'select * from public.family_activity_events', 'table mintea_legacy_family.family_activity_events'],
  ['contributions', 'select * from public.budget_plan_contributions', 'table mintea_legacy_family.budget_plan_contributions'],
  ['assignees', 'select id, review_assignee_user_id from public.transactions where review_assignee_user_id is not null',
    'select transaction_id, review_assignee_user_id from mintea_legacy_family.transaction_review_assignees'],
  ['authors', 'select id, created_by_user_id from public.budget_category_plans where created_by_user_id is not null',
    'select plan_id, created_by_user_id from mintea_legacy_family.budget_plan_authors'],
  ['accounts', 'select id, household_id, owner_user_id, name, type, current_balance_cents, visibility from public.accounts'],
  ['transactions', 'select id, household_id, account_id, date, amount_cents, description from public.transactions'],
  ['balances', 'select account_id, household_id, date, balance_cents from public.account_balances'],
  ['properties', 'select account_id, household_id, address_line, last_valuation_cents from public.property_details'],
  ['members', 'select household_id, user_id, role, created_at from public.household_members'],
];

const snapshotFingerprint = `
  select encode(sha256(convert_to(jsonb_build_array(
    ${[
      ...snapshots.map(([, source]) => source),
      'select * from supabase_migrations.schema_migrations',
      'select * from auth.users',
      'select * from auth.identities',
    ].map(source => `(select jsonb_agg(to_jsonb(entry) order by to_jsonb(entry)) from (${source}) entry)`).join(',\n    ')}
  )::text, 'UTF8')), 'hex');`;

const restoredAccess = `
  set transaction read only;
  do $check$ begin
    if not pg_has_role('authenticator', 'anon', 'MEMBER')
      or not pg_has_role('authenticator', 'authenticated', 'MEMBER')
      or not pg_has_role('authenticator', 'service_role', 'MEMBER')
      or not has_function_privilege('authenticated', 'public.get_family_accounts()', 'EXECUTE')
      or has_table_privilege('anon', 'public.family_activity_events', 'SELECT') then
      raise exception 'The restored Family roles or grants are incorrect';
    end if;
    if not exists (
      select from auth.identities auth_identity
      join auth.users account_user on account_user.id = auth_identity.user_id
      join public.profiles profile on profile.id = account_user.id
      where auth_identity.id = '${ownerIdentity}' and account_user.id = '${owner}'
        and auth_identity.provider = 'email' and auth_identity.provider_id = account_user.id::text
        and auth_identity.identity_data->>'sub' = account_user.id::text
        and auth_identity.identity_data->>'email' = account_user.email
    ) then
      raise exception 'The restored Auth identity is not linked to the fixture owner';
    end if;
  end $check$;
  set local role authenticated;
  select set_config('request.jwt.claims', '{"sub":"${member}","role":"authenticated","aal":"aal1"}', true);
  do $check$ begin
    if not exists (select from public.account_balances where account_id = '${account}' and balance_cents = 1000)
      or exists (select from public.accounts where id = '${property}')
      or exists (select from public.family_activity_events where id = '${event}') then
      raise exception 'The restored Family policies did not preserve member access';
    end if;
  end $check$;
  select set_config('request.jwt.claims', '{"sub":"${owner}","role":"authenticated","aal":"aal1"}', true);
  do $check$ begin
    if not exists (select from public.accounts where id = '${property}')
      or not exists (select from public.family_activity_events where id = '${event}') then
      raise exception 'The restored Family policies did not preserve owner access';
    end if;
  end $check$;
  select set_config('request.jwt.claims', '{"sub":"${unrelated}","role":"authenticated","aal":"aal1"}', true);
  do $check$ begin
    if exists (select from public.accounts where id in ('${account}', '${property}'))
      or exists (select from public.account_balances where account_id = '${account}')
      or exists (select from public.family_activity_events where id = '${event}') then
      raise exception 'The restored Family policies exposed records to an unrelated reader';
    end if;
  end $check$;`;

const nonceBytes = 12;
const tagBytes = 16;

function openSnapshot(encrypted, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, nonceBytes));
  decipher.setAuthTag(encrypted.subarray(-tagBytes));
  const plaintext = decipher.update(encrypted.subarray(nonceBytes, -tagBytes));
  try {
    decipher.final();
    return plaintext;
  } catch {
    plaintext.fill(0);
    throw new Error('The encrypted Family snapshot could not be authenticated.');
  }
}

async function rehearseSnapshot({ psql, source, target, temporary, env, signal }) {
  const options = { env, signal, timeout: 30_000 };
  const fingerprint = async ({ psqlArgs }, database) => {
    const result = await run(psql, [...psqlArgs, `--dbname=${database}`, '--tuples-only', '--no-align',
      `--command=${snapshotFingerprint}`], options);
    const value = result.stdout.trim();
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Could not fingerprint the synthetic Family snapshot.');
    return value;
  };
  const pgDump = join(dirname(psql), 'pg_dump');
  const pgRestore = join(dirname(psql), 'pg_restore');
  const expected = await fingerprint(source, 'postgres');
  const key = randomBytes(32);
  let archive, plaintext;
  try {
    try {
      const dump = await run(pgDump, [...source.connection, '--no-password', '--dbname=postgres', '--format=custom'], {
        ...options, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024,
      });
      archive = dump.stdout;
    } catch {
      throw new Error('Could not dump the synthetic Family fixture. Verify the matching pg_dump is installed.');
    }
    const nonce = randomBytes(nonceBytes);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const snapshot = join(temporary, 'family.snapshot');
    writeFileSync(snapshot, Buffer.concat([nonce, cipher.update(archive), cipher.final(), cipher.getAuthTag()]), {
      mode: 0o600, flag: 'wx',
    });
    archive.fill(0);
    const encrypted = readFileSync(snapshot);
    const tampered = Buffer.from(encrypted);
    tampered[nonceBytes] ^= 1;
    assert.throws(() => openSnapshot(tampered, key), { message: 'The encrypted Family snapshot could not be authenticated.' });
    // Authenticate the whole archive before giving any of it to pg_restore.
    plaintext = openSnapshot(encrypted, key);

    const restored = 'fixture_restored';
    await run(psql, [...target.psqlArgs, '--dbname=postgres', `--command=create database ${restored} template template0`], options);
    const restore = spawn(pgRestore, [...target.connection, '--no-password', `--dbname=${restored}`, '--single-transaction'], {
      env, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), stdio: ['pipe', 'ignore', 'ignore'],
    });
    const exited = once(restore, 'close');
    try {
      const [, [status]] = await Promise.all([pipeline(Readable.from(plaintext), restore.stdin), exited]);
      if (status !== 0) throw new Error('pg_restore failed.');
    } catch {
      restore.kill();
      await exited.catch(() => {});
      throw new Error('Could not restore the synthetic Family fixture. Verify the matching pg_restore is installed.');
    }
    if (await fingerprint(target, restored) !== expected) throw new Error('The restored Family data differs from the snapshot source.');
    return restored;
  } finally {
    key.fill(0);
    archive?.fill(0);
    plaintext?.fill(0);
  }
}

const erasure = `
  do $check$ begin
    if not exists (
      select from pg_catalog.pg_trigger t join pg_catalog.pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = 'auth.users'::regclass and t.tgname = 'auth_user_redact_legacy_family_activity'
        and t.tgtype = 11 and t.tgenabled = 'O' and p.prosecdef
        and p.oid = 'mintea_legacy_family.redact_deleted_auth_user()'::regprocedure
        and p.proconfig = array['search_path=""', 'row_security=off']
    ) or exists (
      select from (values ('anon'), ('authenticated'), ('service_role'), ('supabase_auth_admin')) as reader(name)
      where has_schema_privilege(reader.name, 'mintea_legacy_family', 'USAGE')
        or has_function_privilege(reader.name, 'mintea_legacy_family.redact_deleted_auth_user()', 'EXECUTE')
    ) or exists (
      select from pg_catalog.pg_attribute
      where not attisdropped and ((attrelid = 'public.transactions'::regclass and attname = 'review_assignee_user_id')
        or (attrelid = 'public.budget_category_plans'::regclass and attname = 'created_by_user_id'))
    ) then
      raise exception 'Legacy Family erasure is callable or exposes public attribution';
    end if;
  end $check$;

  set local role supabase_auth_admin;
  delete from auth.users where id = '${unrelated}';
  reset role;
  do $check$ begin
    if exists (
      select id, metadata from mintea_legacy_family.family_activity_events
      except all select id, metadata from before_family_activity
    ) or exists (
      select id, metadata from before_family_activity
      except all select id, metadata from mintea_legacy_family.family_activity_events
    ) then
      raise exception 'Unrelated Auth deletion changed archived event metadata';
    end if;
  end $check$;

  set local role supabase_auth_admin;
  delete from auth.users where id = '${member}';
  reset role;
  do $check$ begin
    if exists (select from auth.users where id = '${member}')
      or not exists (
        select from mintea_legacy_family.transaction_review_assignees
        where transaction_id = '${transaction}' and review_assignee_user_id is null
      ) or not exists (
        select from mintea_legacy_family.budget_plan_authors
        where plan_id = '${plan}' and created_by_user_id is null
      ) or exists (select from mintea_legacy_family.budget_plan_contributions where id = '${contribution}')
      or exists (
        select 1 from (values
          ('${event}'::uuid, '{"needs_review":true}'::jsonb),
          ('${transfer}'::uuid, jsonb_build_object('to_user_id', '${owner}')),
          ('${departure}'::uuid, jsonb_build_object('from_user_id', '${owner}', 'accounts_moved', 2))
        ) as expected(event_id, metadata)
        where not exists (
          select from mintea_legacy_family.family_activity_events as event
          where event.id = expected.event_id and event.metadata = expected.metadata
            and event.actor_user_id = '${owner}' and event.subject_user_id is null
        )
      ) then
      raise exception 'Auth deletion did not redact only the deleted Family member';
    end if;
  end $check$;
`;

const bridgeReady = `
  do $check$ begin
    if not exists (select from (${legacyBridgeCatalogSql}) h
      where routine_signatures and archive_relations and trigger_layout
        and policy_layout and migration_permissions and archive_permissions) then
      raise exception 'The preflight rejected the original Family bridge prerequisites';
    end if;
  end $check$;`;

const bridgeDrift = [
  ['routine_signatures', 'alter function public.transfer_candidates(uuid) security definer;'],
  ['archive_relations', `alter table public.family_activity_events
    drop constraint family_activity_events_subject_user_id_fkey;`],
  ['trigger_layout', 'alter table public.accounts disable trigger family_account_activity;'],
  ['trigger_layout', `create trigger auth_user_redact_legacy_family_activity before delete on auth.users
    for each row execute function public.set_updated_at();`],
  ['policy_layout', 'create policy fixture_extra on public.account_balances for select to authenticated using (true);'],
  ['migration_permissions', 'set local role authenticated;'],
  ['archive_permissions', `create role fixture_archive_reader;
    grant fixture_archive_reader to authenticated;
    grant execute on function public.get_family_accounts() to fixture_archive_reader;`],
].map(([guard, drift]) => `
  savepoint fixture_drift;
  ${drift}
  do $check$ begin
    if (select ${guard} from (${legacyBridgeCatalogSql}) as h) is distinct from false then
      raise exception 'The preflight accepted fixture drift in ${guard}';
    end if;
  end $check$;
  rollback to savepoint fixture_drift;
  release savepoint fixture_drift;`).join('\n');

async function verify(signal) {
  // Importing the deployment verifier never runs its CLI. Use its exact catalog assertions.
  const { ledgerReadySql } = await import('./local-ledger-fixture.mjs');
  const names = readdirSync(migrations).filter((name) => /^\d{14}_[\w-]+\.sql$/.test(name)).sort();
  if (!names.includes(bridge)) throw new Error('The legacy Family bridge migration is missing.');
  for (const name of historical) readFileSync(new URL(name, archive), 'utf8');
  const original = names.filter((name) => name.slice(0, 14) <= '20260809000600');
  const versions = [...original, ...historical].sort();

  function migration(name) {
    const legacy = historical.includes(name);
    const directory = legacy ? 'legacy-family' : 'migrations';
    const sql = `\\i supabase/${directory}/${name}
      insert into supabase_migrations.schema_migrations values ('${name.slice(0, 14)}');`;
    if (!legacy) return sql;
    return `alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
      ${sql}
      alter default privileges in schema public revoke execute on functions from anon, authenticated, service_role;`;
  }

  const baseline = [bootstrap, ...versions.map(migration), seed];
  const stages = [
    `do $check$ begin
      if not exists (select from (${historyCatalogSql}) h where ledger and notification_states and notifications
        and family_activity and contributions and family_views and owner_controls and public_legacy
        and definitions_match and not archive and not archive_private and can_install_erasure and not erasure_installed) then
        raise exception 'The deployment check did not recognize the original Family schema';
      end if;
    end $check$;`,
    `set transaction read only; ${bridgeReady}`,
    bridgeDrift,
    ...snapshots.map(([name, source]) => `create temporary table before_${name} as ${source};`),
    readFileSync(new URL('scripts/release/hold-writes.sql', pkg), 'utf8'),
    `set transaction read only; ${bridgeReady}`,
    ...names.filter((name) => !original.includes(name)).map(migration),
    `do $check$ begin
      if not exists (select from (${historyCatalogSql}) h where ledger and notification_states and notifications
        and not family_activity and not contributions and not family_views and owner_controls and not public_legacy
        and not definitions_match and archive and archive_private and erasure_installed) then
        raise exception 'The deployment check did not recognize the reconciled Family schema';
      end if;
      if (select count(*) from supabase_migrations.schema_migrations) <> ${names.length + historical.length}
        or not exists (${ledgerReadySql}) then
        raise exception 'The legacy upgrade did not reach the verified release schema';
      end if;
      ${snapshots.map(([name, before, after = before]) => `
        if exists ((${after}) except all table before_${name})
          or exists (table before_${name} except all (${after})) then
          raise exception 'Legacy upgrade changed the ${name} fixture';
        end if;`).join('\n')}
      if exists (select from (values ('anon'), ('authenticated'), ('service_role')) as reader(name)
        where has_schema_privilege(reader.name, 'mintea_legacy_family', 'USAGE')
           or has_table_privilege(reader.name, 'mintea_legacy_family.budget_plan_contributions', 'DELETE')
           or has_function_privilege(reader.name, 'mintea_legacy_family.separate_family_member(uuid,jsonb)', 'EXECUTE')) then
        raise exception 'A legacy Family object remains accessible to an API role';
      end if;
    end $check$;
    set local role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${member}","role":"authenticated","aal":"aal1"}', true);
    do $check$ begin
      if not exists (select from public.account_balances where account_id = '${account}' and balance_cents = 1000) then
        raise exception 'A Family reader lost their shared balance';
      end if;
      update public.account_balances set balance_cents = 1 where account_id = '${account}';
      if found then raise exception 'A non-owner updated a shared balance'; end if;
      delete from public.account_balances where account_id = '${account}';
      if found then raise exception 'A non-owner deleted a shared balance'; end if;
      update public.accounts set name = 'Changed' where id = '${account}';
      if found then raise exception 'A non-owner updated a shared account'; end if;
    end $check$;`,
    erasure,
  ];

  const env = Object.fromEntries(['PATH', 'DYLD_FALLBACK_LIBRARY_PATH', 'LD_LIBRARY_PATH']
    .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
  const pgBin = process.env.MINTEA_LOCAL_LEDGER_PG_BIN;
  const executable = (name) => pgBin ? join(pgBin, name) : name;
  const psql = process.env.MINTEA_LOCAL_LEDGER_PSQL ?? executable('psql');
  const temporary = mkdtempSync(join(tmpdir(), 'mt-family-'));
  const clusters = [];

  async function startCluster(name) {
    const directory = join(temporary, name);
    const data = join(directory, 'pg');
    if (Buffer.byteLength(join(directory, '.s.PGSQL.5432')) >= 104) {
      throw new Error('Use a shorter temporary directory for the Unix socket.');
    }
    mkdirSync(directory, { mode: 0o700 });
    await run(executable('initdb'), ['-D', data, '-U', 'fixture_admin', '--auth-local=trust',
      '--auth-host=reject', '--no-locale', '--encoding=UTF8'], { env, signal, timeout: 60_000 });
    const server = spawn(executable('postgres'), ['-D', data, '-c', 'listen_addresses=', '-c', 'port=5432',
      '-c', `unix_socket_directories="${directory.replaceAll('"', '""')}"`], { env, stdio: 'ignore' });
    let stopped = false;
    server.once('error', () => { stopped = true; });
    const closed = new Promise((resolve) => server.once('close', () => { stopped = true; resolve(); }));
    clusters.push({ server, closed });
    const connection = [`--host=${directory}`, '--port=5432', '--username=fixture_admin'];
    const psqlArgs = [...connection, '--no-psqlrc', '--no-password', '--quiet', '--set=ON_ERROR_STOP=1'];
    const deadline = Date.now() + 20_000;
    for (;;) {
      signal.throwIfAborted();
      if (stopped || Date.now() >= deadline) throw new Error('The disposable PostgreSQL socket did not start.');
      try {
        await run(psql, [...psqlArgs, '--dbname=postgres', '--command=select 1'], { env, signal, timeout: 3000 });
        break;
      } catch (error) {
        if (error.code !== 2) throw error;
        await delay(100, undefined, { signal });
      }
    }
    await run(psql, [...psqlArgs, '--dbname=postgres', `--command=${fixtureRoles}`], { env, signal, timeout: 30_000 });
    return { directory, connection, psqlArgs };
  }

  async function runStages({ directory, psqlArgs }, database, steps) {
    const sql = join(directory, database + '.sql');
    writeFileSync(sql, steps.map((step) => `begin;\n${step}\ncommit;\n`).join(''), { mode: 0o600, flag: 'wx' });
    await run(psql, [...psqlArgs, `--dbname=${database}`, `--file=${sql}`], { cwd: pkg, env, signal, timeout: 90_000 });
  }

  try {
    env.PGPASSFILE = join(temporary, 'pgpass-empty');
    env.PGSSLMODE = 'disable';
    writeFileSync(env.PGPASSFILE, '', { mode: 0o600, flag: 'wx' });
    const source = await startCluster('source');
    if (process.env.MINTEA_LOCAL_LEGACY_FAMILY_SNAPSHOT_QA === '1') {
      await runStages(source, 'postgres', baseline);
      const target = await startCluster('restore');
      const restored = await rehearseSnapshot({ psql, source, target, temporary, env, signal });
      await runStages(target, restored, [restoredAccess, ...stages]);
      console.log('PASS encrypted Family snapshot: separate-cluster restore verified data, Auth identity and access. Tampering rejected.');
    } else {
      await runStages(source, 'postgres', [...baseline, ...stages]);
    }
    console.log(`PASS legacy Family upgrade: ${versions.length} → ${names.length + historical.length} migrations; data, permissions, erasure and release guards verified.`);
  } finally {
    await Promise.all(clusters.map(async ({ server, closed }) => {
      server.kill('SIGTERM');
      const timer = setTimeout(() => server.kill('SIGKILL'), 3000);
      try { await closed; } finally { clearTimeout(timer); }
    }));
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.env.MINTEA_LOCAL_LEGACY_FAMILY_QA !== '1') {
  console.log('Set MINTEA_LOCAL_LEGACY_FAMILY_QA=1 to run this disposable PostgreSQL rehearsal.');
} else {
  const controller = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort());
  try {
    await verify(controller.signal);
  } catch (error) {
    console.error(error.stderr?.match(/^.*\b(?:ERROR|FATAL|PANIC):[^\r\n]+/m)?.[0] ?? error.message);
    process.exitCode = 1;
  }
}
