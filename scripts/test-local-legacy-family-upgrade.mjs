// MINTEA_LOCAL_LEGACY_FAMILY_QA=1 node scripts/test-local-legacy-family-upgrade.mjs
// Use PostgreSQL 17+ with pgcrypto and pg_trgm on PATH, or set MINTEA_LOCAL_LEDGER_PG_BIN
// and MINTEA_LOCAL_LEDGER_PSQL as for the local ledger fixture. Uses only a private Unix socket.
// Also set MINTEA_LOCAL_LEGACY_FAMILY_SNAPSHOT_QA=1 to rehearse encrypted database
// and Storage snapshots before upgrading. Use matching pg_dump and pg_restore.
// Capture only the synthetic fixture below and restore into a separate cluster.
// Both clusters get explicit fixture roles. The archive and process-local key are disposable.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { historyCatalogSql, legacyBridgeCatalogSql, legacyFiles as historical } from './release/migration-history.mjs';

const bridge = '20260809000800_reconcile_legacy_family_schema.sql';
const legacyThrough = '20260809000600';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const archive = new URL('../supabase/legacy-family/', import.meta.url);
const pkg = new URL('../', import.meta.url);
const run = promisify(execFile);
const id = (n) => `21400000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, member, account, transaction, plan, event, contribution, property, unrelated, transfer, departure, ownerIdentity] =
  Array.from({ length: 12 }, (_, index) => id(index + 1));
const storageBucket = 'synthetic-private-recovery';
const originalObject = { id: id(13), name: `${owner}/statement.txt`, bytes: Buffer.from('Fictional statement: $10.00\n') };
const lateObject = { id: id(14), name: `${owner}/correction.txt`, bytes: Buffer.from('Fictional correction: $1.25\n') };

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
  create table storage.buckets (
    id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[], owner_id text
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id),
    name text not null, owner_id text, metadata jsonb, unique (bucket_id, name)
  );
  alter table storage.objects enable row level security;
  alter table storage.buckets enable row level security;
  grant usage on schema storage to authenticated;
  grant select on storage.buckets, storage.objects to authenticated;
  create policy fixture_bucket_owner on storage.buckets for select to authenticated
    using (id = '${storageBucket}' and not public and owner_id = (select auth.uid())::text);
  create policy fixture_object_owner on storage.objects for select to authenticated
    using (bucket_id = '${storageBucket}' and owner_id = (select auth.uid())::text);
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
`;

function insertStorageObject({ id, name, bytes }) {
  return `insert into storage.objects (id, bucket_id, name, owner_id, metadata)
    values ('${id}', '${storageBucket}', '${name}', '${owner}',
      jsonb_build_object('size', ${bytes.length}, 'mimetype', 'text/plain'));`;
}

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
  ['migration_ledger', 'select version, name, statements from supabase_migrations.schema_migrations',
    `select version, name, statements from supabase_migrations.schema_migrations where version <= '${legacyThrough}'`],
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
  ['storage_buckets', `select * from storage.buckets where id = '${storageBucket}'`],
  ['storage_objects', `select * from storage.objects where bucket_id = '${storageBucket}'`],
];

const snapshotInventorySql = `
  select jsonb_build_object('databaseDigest', encode(sha256(convert_to(jsonb_build_array(
    ${[
      ...snapshots.map(([, source]) => source),
      'select * from auth.users',
      'select * from auth.identities',
    ].map(source => `(select jsonb_agg(to_jsonb(entry) order by to_jsonb(entry)) from (${source}) entry)`).join(',\n    ')}
  )::text, 'UTF8')), 'hex'), 'objects', (
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'size', (metadata->>'size')::integer) order by id), '[]'::jsonb)
    from storage.objects where bucket_id = '${storageBucket}'
  ));`;

const restoredAccess = `
  do $check$ begin
    if not pg_has_role('authenticator', 'anon', 'MEMBER')
      or not pg_has_role('authenticator', 'authenticated', 'MEMBER')
      or not pg_has_role('authenticator', 'service_role', 'MEMBER')
      or not has_function_privilege('authenticated', 'public.get_family_accounts()', 'EXECUTE')
      or not has_schema_privilege('authenticated', 'storage', 'USAGE')
      or not has_table_privilege('authenticated', 'storage.buckets', 'SELECT')
      or not has_table_privilege('authenticated', 'storage.objects', 'SELECT')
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
      or exists (select from public.family_activity_events where id = '${event}')
      or exists (select from storage.objects where bucket_id = '${storageBucket}') then
      raise exception 'The restored Family policies did not preserve member access';
    end if;
  end $check$;
  select set_config('request.jwt.claims', '{"sub":"${owner}","role":"authenticated","aal":"aal1"}', true);
  do $check$ begin
    if not exists (select from public.accounts where id = '${property}')
      or not exists (select from public.family_activity_events where id = '${event}')
      or not exists (select from storage.buckets where id = '${storageBucket}' and not public and owner_id = '${owner}')
      or (select count(*) from storage.objects where bucket_id = '${storageBucket}' and owner_id = '${owner}') <> 2 then
      raise exception 'The restored Family policies did not preserve owner access';
    end if;
  end $check$;
  select set_config('request.jwt.claims', '{"sub":"${unrelated}","role":"authenticated","aal":"aal1"}', true);
  do $check$ begin
    if exists (select from public.accounts where id in ('${account}', '${property}'))
      or exists (select from public.account_balances where account_id = '${account}')
      or exists (select from public.family_activity_events where id = '${event}')
      or exists (select from storage.buckets where id = '${storageBucket}')
      or exists (select from storage.objects where bucket_id = '${storageBucket}') then
      raise exception 'The restored Family policies exposed records to an unrelated reader';
    end if;
  end $check$;`;

const nonceBytes = 12;
const tagBytes = 16;

function sealSnapshot(plaintext, key) {
  const nonce = randomBytes(nonceBytes);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  return Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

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

function readStorageFiles(directory, objects) {
  assert.deepEqual(readdirSync(directory).sort(), objects.map(({ id }) => id).sort(),
    'The synthetic Storage metadata and backing files have different object inventories.');
  return objects.map(({ id, size }) => {
    const bytes = readFileSync(join(directory, id));
    assert.equal(bytes.length, size, 'The synthetic Storage object length differs from its metadata.');
    return { id, bytes };
  });
}

function storageDigests(files) {
  return files.map(({ id, bytes }) => ({ id, digest: createHash('sha256').update(bytes).digest('hex') }));
}

async function rehearseOperatorCopy({ psql, source, target, temporary, env, signal }) {
  const { captureDatabase, checkRecoverySource, runRecovery, verifyDatabase } = await import('./recovery-archive.mjs');
  const { isolatedDatabase } = await import('./release/recovery-postgres.mjs');
  const { openRecoveryCopy } = await import('./release/recovery-archive.mjs');
  const keyDirectory = join(temporary, 'keys');
  mkdirSync(keyDirectory, { mode: 0o700 });
  const paths = { keyPath: join(keyDirectory, 'operator.key'), file: join(temporary, 'operator-copy') };
  writeFileSync(paths.keyPath, randomBytes(32), { mode: 0o600, flag: 'wx' });
  const rehearsal = {
    ...env, MINTEA_RECOVERY_PG_BIN: dirname(psql), MINTEA_RECOVERY_LOCAL_SOCKET: target.directory,
    MINTEA_RECOVERY_LOCAL_ROLE: 'fixture_admin', MINTEA_RECOVERY_KEY_FILE: paths.keyPath,
    MINTEA_RECOVERY_ARCHIVE: paths.file, MINTEA_RECOVERY_RESTORE_LOCAL: '1', MINTEA_RECOVERY_NO_EGRESS: '1',
  };
  const execute = (cluster, database, sql) => run(psql, [...cluster.psqlArgs, '--dbname=' + database, '--command=' + sql],
    { env, signal, timeout: 30_000 });
  // A large compressed payload exercises pg_restore --list closing the
  // input pipe before all data has been written, as a real copy can.
  await execute(source, 'postgres', `grant connect on database postgres to authenticated with grant option;
    create table public.fixture_padding as
    select n, gen_random_bytes(1024) as padding from generate_series(1, 1280) as n;`);
  const reader = isolatedDatabase({ ...rehearsal, MINTEA_RECOVERY_LOCAL_SOCKET: source.directory }, signal);
  reader.env.PGDATABASE = 'postgres';
  await checkRecoverySource(reader);
  await captureDatabase(reader, paths);
  const { metadata, dump } = openRecoveryCopy(paths);
  assert.ok(dump.length > 1024 * 1024);
  dump.fill(0);
  await verifyDatabase(reader, metadata, false);
  await execute(target, 'postgres', 'create database mintea_rehearsal template template0');
  await assert.rejects(runRecovery('restore-local', rehearsal, signal), /prerequisites differ/);
  await execute(target, 'mintea_rehearsal', 'create extension pgcrypto; create extension pg_trgm;');
  await assert.rejects(runRecovery('check-local', rehearsal, signal), /database privileges/);
  await execute(target, 'mintea_rehearsal', 'grant connect on database mintea_rehearsal to authenticated with grant option');
  await runRecovery('check-local', rehearsal, signal);
  await assert.rejects(runRecovery('restore-local', { ...rehearsal, MINTEA_RECOVERY_NO_EGRESS: '' }, signal), /external services/);
  await runRecovery('restore-local', rehearsal, signal);
  await runRecovery('verify-local', rehearsal, signal);
  await execute(target, 'mintea_rehearsal', 'revoke grant option for connect on database mintea_rehearsal from authenticated');
  await assert.rejects(runRecovery('verify-local', rehearsal, signal), /database privileges/);
  await execute(target, 'mintea_rehearsal', 'grant connect on database mintea_rehearsal to authenticated with grant option');
  await execute(target, 'mintea_rehearsal', 'alter default privileges in schema public revoke select on tables from anon');
  await assert.rejects(runRecovery('verify-local', rehearsal, signal), /does not match/);
  await execute(target, 'mintea_rehearsal', 'alter default privileges in schema public grant select on tables to anon');
  await runRecovery('verify-local', rehearsal, signal);
  await assert.rejects(runRecovery('restore-local', rehearsal, signal), /dedicated offline/);
  await execute(target, 'mintea_rehearsal', 'update public.transactions set amount_cents = amount_cents - 1');
  await assert.rejects(runRecovery('verify-local', rehearsal, signal), /does not match/);
  await execute(source, 'postgres', 'drop table public.fixture_padding');
  await assert.rejects(verifyDatabase(reader, metadata, false), /does not match/);
  await execute(source, 'postgres', `insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types, owner_id)
      values ('${storageBucket}', '${storageBucket}', false, 1024, array['text/plain'], '${owner}');`);
  await execute(source, 'postgres', insertStorageObject(originalObject));
  await assert.rejects(verifyDatabase(reader, metadata, false), /Nonempty Storage/);
  await execute(source, 'postgres', 'revoke connect on database postgres from authenticated');
  console.log('PASS private operator archive: isolated restore, occupied target, changed data and external Storage checks.');
}

async function rehearseSnapshot({ psql, source, target, temporary, env, signal }) {
  const options = { env, signal, timeout: 30_000 };
  const privateFile = { mode: 0o600, flag: 'wx' };
  const sourceStorage = join(source.directory, 'storage');
  const inventory = async ({ psqlArgs }, database) => {
    const result = await run(psql, [...psqlArgs, `--dbname=${database}`, '--tuples-only', '--no-align',
      `--command=${snapshotInventorySql}`], options);
    const value = JSON.parse(result.stdout);
    assert.match(value.databaseDigest, /^[a-f0-9]{64}$/, 'Could not fingerprint the synthetic Family snapshot.');
    return value;
  };
  const pgDump = join(dirname(psql), 'pg_dump');
  const pgRestore = join(dirname(psql), 'pg_restore');
  const key = randomBytes(32);
  async function captureSnapshot(label) {
    const directory = join(temporary, label);
    mkdirSync(directory, { mode: 0o700 });
    const { databaseDigest, objects } = await inventory(source, 'postgres');
    const files = readStorageFiles(sourceStorage, objects);
    assert.ok(files.length, 'The synthetic recovery copy must contain Storage bytes.');
    const archivePath = join(directory, 'family.snapshot');
    let archive;
    try {
      const dump = await run(pgDump, [...source.connection, '--no-password', '--dbname=postgres', '--format=custom'], {
        ...options, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024,
      });
      archive = dump.stdout;
      writeFileSync(archivePath, sealSnapshot(archive, key), privateFile);
    } catch {
      throw new Error('Could not dump the synthetic Family fixture. Verify the matching pg_dump is installed.');
    } finally {
      archive?.fill(0);
    }
    const storageDigest = storageDigests(files);
    for (const { id, bytes } of files) {
      writeFileSync(join(directory, id), sealSnapshot(bytes, key), privateFile);
      bytes.fill(0);
    }
    return { directory, archivePath, databaseDigest, storageDigest };
  }

  async function restoreDatabase({ archivePath }, database) {
    await run(psql, [...target.psqlArgs, '--dbname=postgres', `--command=create database ${database} template template0`], options);
    // Authenticate the whole archive before giving any of it to pg_restore.
    const plaintext = openSnapshot(readFileSync(archivePath), key);
    const restore = spawn(pgRestore, [...target.connection, '--no-password', `--dbname=${database}`, '--single-transaction'], {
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
    } finally {
      plaintext.fill(0);
    }
  }

  async function verifyDatabase(database, expected) {
    const result = await inventory(target, database);
    if (result.databaseDigest !== expected.databaseDigest) throw new Error('The restored Family data differs from the snapshot source.');
    return result.objects;
  }

  try {
    mkdirSync(sourceStorage, { mode: 0o700 });
    writeFileSync(join(sourceStorage, originalObject.id), originalObject.bytes, privateFile);
    const preliminary = await captureSnapshot('preliminary');

    // The preliminary copy is internally sound but misses writes accepted before cutover.
    writeFileSync(join(sourceStorage, lateObject.id), lateObject.bytes, privateFile);
    await run(psql, [...source.psqlArgs, '--dbname=postgres', `--command=
      update public.transactions set amount_cents = -125 where id = '${transaction}';
      ${insertStorageObject(lateObject)}`], options);
    const final = await captureSnapshot('final');

    const stale = 'fixture_preliminary';
    await restoreDatabase(preliminary, stale);
    await verifyDatabase(stale, preliminary);
    await assert.rejects(verifyDatabase(stale, final), { message: 'The restored Family data differs from the snapshot source.' });

    const tampered = readFileSync(final.archivePath);
    tampered[nonceBytes] ^= 1;
    assert.throws(() => openSnapshot(tampered, key), { message: 'The encrypted Family snapshot could not be authenticated.' });
    const restored = 'fixture_restored';
    await restoreDatabase(final, restored);
    const restoredObjects = await verifyDatabase(restored, final);

    const restoredStorage = join(target.directory, 'storage');
    mkdirSync(restoredStorage, { mode: 0o700 });
    for (const { id } of restoredObjects) {
      const bytes = openSnapshot(readFileSync(join(final.directory, id)), key);
      writeFileSync(join(restoredStorage, id), bytes, privateFile);
      bytes.fill(0);
    }
    const verifyStorage = () => assert.deepEqual(storageDigests(readStorageFiles(restoredStorage, restoredObjects)),
      final.storageDigest, 'The restored synthetic Storage bytes differ from the snapshot.');
    verifyStorage();

    const restoredObject = join(restoredStorage, lateObject.id);
    const recovered = readFileSync(restoredObject);
    unlinkSync(restoredObject);
    assert.throws(verifyStorage, /metadata and backing files have different object inventories/);
    const corrupted = Buffer.from(recovered);
    corrupted[0] ^= 1;
    writeFileSync(restoredObject, corrupted, privateFile);
    assert.throws(verifyStorage, /restored synthetic Storage bytes differ/);
    writeFileSync(restoredObject, recovered);
    verifyStorage();
    return restored;
  } finally {
    key.fill(0);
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
  const original = names.filter((name) => name.slice(0, 14) <= legacyThrough);
  const versions = [...original, ...historical].sort();

  function migration(name) {
    const legacy = historical.includes(name);
    const directory = legacy ? 'legacy-family' : 'migrations';
    const version = name.slice(0, 14);
    const recordedName = name.slice(15, -4);
    // Keep the full source as one fixture entry. The Supabase CLI splits it into statements.
    const statements = readFileSync(new URL(name, legacy ? archive : migrations), 'utf8');
    const delimiter = `$fixture_migration_${version}$`;
    assert.ok(!statements.includes(delimiter));
    const sql = `\\i supabase/${directory}/${name}
      insert into supabase_migrations.schema_migrations (version, name, statements)
      values ('${version}', '${recordedName}', array[${delimiter}${statements}${delimiter}]);`;
    if (!legacy) return sql;
    return `alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
      ${sql}
      alter default privileges in schema public revoke execute on functions from anon, authenticated, service_role;`;
  }

  const baseline = [bootstrap, ...versions.map(migration), seed];
  const stages = [
    `do $check$ begin
      if (select count(*) from supabase_migrations.schema_migrations) <> ${versions.length}
        or exists (select from supabase_migrations.schema_migrations
          where nullif(name, '') is null or coalesce(cardinality(statements), 0) = 0) then
        raise exception 'The original Family migration ledger is incomplete';
      end if;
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
  const psqlCommand = process.env.MINTEA_LOCAL_LEDGER_PSQL ?? executable('psql');
  const psql = psqlCommand.includes('/') ? resolve(psqlCommand)
    : env.PATH?.split(delimiter).filter(Boolean).map(dir => resolve(dir, psqlCommand)).find(file => {
      try { accessSync(file, constants.X_OK); return true; } catch { return false; }
    });
  if (!psql) throw new Error('PostgreSQL psql is required.');
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), 'mt-family-'));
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
      await rehearseOperatorCopy({ psql, source, target, temporary, env, signal });
      const restored = await rehearseSnapshot({ psql, source, target, temporary, env, signal });
      await assert.rejects(run(psql, [...target.psqlArgs, `--dbname=${restored}`, `--command=
        begin;
        revoke select on storage.objects from authenticated;
        ${restoredAccess}
        rollback;`], { env, signal, timeout: 30_000 }),
      (error) => /The restored Family roles or grants are incorrect/.test(error.stderr ?? ''));
      await runStages(target, restored, [`set transaction read only; ${restoredAccess}`, ...stages]);
      console.log('PASS encrypted Family snapshot: verified the final ledger, Auth identity, Storage bytes, and access.');
      console.log('PASS recovery drift checks: rejected a stale snapshot, tampering, missing or corrupt Storage bytes, and a missing grant.');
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
