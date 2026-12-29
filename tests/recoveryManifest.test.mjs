import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { assertRuntimeReady, readRecoveryRuntime } from '../scripts/recovery-archive.mjs';
import {
  assertRecoveryManifestsMatch, captureRecoveryManifest, recoverySnapshotSettingsSql,
} from '../scripts/release/recovery-manifest.mjs';

const requiredSql = `
  create schema auth;
  create schema storage;
  create schema supabase_migrations;
  create table auth.users (id text);
  create table auth.identities (id text);
  create table storage.buckets (id text);
  create table storage.objects (id text);
  create table supabase_migrations.schema_migrations (version text, statements text[]);
`;

function readRuntime(db, database) {
  return readRecoveryRuntime(async sql => {
    // The fixture uses a newer PostgreSQL build than the operator tool allows.
    sql = sql.replace("current_setting('server_version_num')::integer / 10000", '17');
    if (database) sql = sql.replace('datname = current_database()', 'datname = $1');
    return (await db.query(sql, database ? [database] : [])).rows;
  });
}

test('runtime inventory verifies the effective gateway hook and global defaults without reading gateway values into JS', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role authenticator; create role fixture_reader;');
    const [{ database, owner }] = (await db.query('select quote_ident(current_database()) as database, quote_ident(current_user) as owner')).rows;
    const baseline = await readRuntime(db);
    assert.equal(baseline.gateway_hook, 'absent');
    assert.equal(baseline.mfa_function_present, false);
    assert.deepEqual(baseline.global_default_acl, []);

    await db.exec(`alter database ${database} set pgrst.db_pre_request = '';
      alter role authenticator set pgrst.db_pre_request = 'public.enforce_financial_mfa';`);
    const configured = await readRuntime(db);
    assert.equal(configured.gateway_hook, 'mintea_mfa');
    assert.equal(configured.mfa_function_present, false);
    await db.exec('create function public.enforce_financial_mfa() returns void language sql as $$ select null::void $$;');
    assert.equal((await readRuntime(db)).mfa_function_present, true);

    await db.exec(`alter role authenticator in database ${database} set pgrst.db_pre_request = '';`);
    const overridden = await readRuntime(db);
    assert.equal(overridden.gateway_hook, 'absent');
    assert.throws(() => assertRuntimeReady(configured, overridden), /PostgREST MFA pre-request hook/);
    await db.exec(`alter role authenticator in database ${database} reset pgrst.db_pre_request;
      alter database ${database} set pgrst.db_pre_request = 'private_fixture_setting';`);
    const unsupported = await readRuntime(db);
    assert.equal(unsupported.gateway_hook, 'unsupported');
    assert.equal(JSON.stringify(unsupported).includes('private_fixture_setting'), false);

    await db.exec(`alter database ${database} reset pgrst.db_pre_request;
      alter default privileges in schema public grant insert on tables to fixture_reader;`);
    assert.deepEqual((await readRuntime(db)).global_default_acl, []);
    await db.exec(`alter default privileges grant select on tables to fixture_reader with grant option;
      alter default privileges revoke execute on functions from public, ${owner};`);
    const changed = await readRuntime(db);
    assert.deepEqual(changed.global_default_acl.find(([, type]) => type === 'f')?.[2], []);
    const tableGrants = changed.global_default_acl.find(([, type]) => type === 'r')?.[2];
    assert.ok(tableGrants?.some(([, grantee, privilege, grantable]) =>
      grantee === 'fixture_reader' && privilege === 'SELECT' && grantable === true));
    assert.throws(() => assertRuntimeReady(configured, changed), /global default privileges/);
  } finally {
    await db.close();
  }
});

test('database owner and effective ACL are compared independently of the database name', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role fixture_db_owner; create role fixture_db_reader;');
    await db.exec('create database mintea_rehearsal template template0');
    const [{ database }] = (await db.query('select quote_ident(current_database()) as database')).rows;
    const baseline = await readRuntime(db);
    const initialTarget = await readRuntime(db, 'mintea_rehearsal');
    assertRuntimeReady(baseline, initialTarget);
    assert.ok(baseline.database_acl.some(([, grantee, privilege]) => grantee === null && privilege === 'CONNECT'));

    await db.exec(`grant connect on database ${database} to fixture_db_reader with grant option;
      revoke connect on database ${database} from fixture_db_reader;`);
    assertRuntimeReady(await readRuntime(db), initialTarget);

    await db.exec('grant connect on database mintea_rehearsal to fixture_db_reader with grant option');
    const granted = await readRuntime(db, 'mintea_rehearsal');
    assert.ok(granted.database_acl.some(([, grantee, privilege, grantable]) =>
      grantee === 'fixture_db_reader' && privilege === 'CONNECT' && grantable));
    assert.throws(() => assertRuntimeReady(baseline, granted), /database privileges/);

    await db.exec(`grant connect on database ${database} to fixture_db_reader;`);
    const withoutGrantOption = await readRuntime(db);
    assert.throws(() => assertRuntimeReady(withoutGrantOption, granted), /database privileges/);
    await db.exec(`grant connect on database ${database} to fixture_db_reader with grant option;`);
    assertRuntimeReady(await readRuntime(db), granted);

    await db.exec('alter database mintea_rehearsal owner to fixture_db_owner');
    const newOwner = await readRuntime(db, 'mintea_rehearsal');
    assert.equal(newOwner.database_owner, 'fixture_db_owner');
    assert.throws(() => assertRuntimeReady(granted, newOwner), /database ownership/);
  } finally {
    await db.close();
  }
});

async function capture(db, options) {
  await db.exec('begin isolation level repeatable read read only');
  try {
    await db.exec(recoverySnapshotSettingsSql);
    return await captureRecoveryManifest(async sql => {
      // The in-memory test dependency currently runs PG18. Keep every session check except the server version.
      const syntheticSql = sql.replace("current_setting('server_version_num')::integer between 170000 and 179999", 'true');
      const result = await db.query(`select pg_catalog.row_to_json(fixture_result) from (${syntheticSql}) as fixture_result`);
      return result.rows.map(row => row.row_to_json);
    }, options);
  } finally {
    await db.exec('rollback');
  }
}

test('covered schema default privileges affect the restored manifest but are not prerequisites', async () => {
  const db = new PGlite();
  try {
    await db.exec(requiredSql + 'create role fixture_reader; create schema ignored_fixture;');
    const emptyRuntime = await readRuntime(db);
    const noDefaults = await capture(db);
    await db.exec('alter default privileges in schema storage grant insert on tables to fixture_reader with grant option');
    const withDefaults = await capture(db);
    assertRuntimeReady(await readRuntime(db), emptyRuntime);
    assert.throws(() => assertRecoveryManifestsMatch(withDefaults, noDefaults), /does not match/);

    await db.exec('alter default privileges in schema storage revoke grant option for insert on tables from fixture_reader');
    const withoutGrantOption = await capture(db);
    assert.throws(() => assertRecoveryManifestsMatch(withDefaults, withoutGrantOption), /does not match/);
    await db.exec('alter default privileges in schema ignored_fixture grant insert on tables to fixture_reader with grant option');
    assertRecoveryManifestsMatch(withoutGrantOption, await capture(db));

    await db.exec('alter default privileges in schema storage revoke insert on tables from fixture_reader');
    assertRecoveryManifestsMatch(noDefaults, await capture(db));
  } finally {
    await db.close();
  }
});

test('manifest compares all covered rows and normalized metadata independent of insert order and physical column slots', async () => {
  const source = new PGlite();
  const restored = new PGlite();
  const common = `
    create role fixture_reader;
    create schema "mintea_fixture""name";
    create schema bill_concierge;
    create table bill_concierge.cases (id bigint);
    create table public.partitioned_fixture (id integer, note text) partition by range (id);
    create table "mintea_fixture""name"."fixture""rows" partition of public.partitioned_fixture
      for values from (0) to (10);
    create view public.fixture_view as select id, note from public.partitioned_fixture;
    alter table public.partitioned_fixture enable row level security;
    create policy visible_fixture on public.partitioned_fixture to fixture_reader using (id > 0);
    grant select on public.partitioned_fixture to fixture_reader;
    insert into supabase_migrations.schema_migrations values ('20261226000000', array['fixture migration']);
  `;
  try {
    await source.exec(requiredSql + common + `
      create table public.normalized (a integer, dropped text, b text);
      alter table public.normalized drop column dropped;
      insert into public.normalized select i % 2, null from generate_series(1, 4102) as series(i);
      insert into public.partitioned_fixture values (1, 'one'), (2, 'two');
    `);
    await restored.exec(requiredSql + common + `
      create table public.normalized (a integer, b text);
      insert into public.normalized select i % 2, null from generate_series(4102, 1, -1) as series(i);
      insert into public.partitioned_fixture values (2, 'two'), (1, 'one');
      create schema ignored_fixture;
      create table ignored_fixture.extra (id text);
    `);

    const expected = await capture(source);
    assert.deepEqual(expected.schemas, ['auth', 'bill_concierge', 'mintea_fixture"name', 'public', 'storage', 'supabase_migrations']);
    assert.ok(expected.roles.includes('fixture_reader'));
    assertRecoveryManifestsMatch(expected, await capture(restored));

    await restored.exec(`delete from public.normalized where ctid in (select ctid from public.normalized limit 1)`);
    const altered = await capture(restored);
    assert.throws(() => assertRecoveryManifestsMatch(expected, altered), /does not match/);
  } finally {
    await Promise.all([source.close(), restored.close()]);
  }
});

test('manifest catches changed sequence state, ACL and RLS policy without exposing catalog or row contents', async () => {
  const db = new PGlite();
  try {
    await db.exec(requiredSql + `
      create role fixture_reader;
      create sequence public.fixture_seq start with 9007199254741005;
      create table public.fixture (secret_fixture text);
      insert into public.fixture values ('never carried in the manifest');
      alter table public.fixture enable row level security;
      create policy fixture_access on public.fixture to fixture_reader using (true);
    `);
    const original = await capture(db);
    assert.doesNotMatch(JSON.stringify(original), /never carried|secret_fixture|9007199254741005/);

    await db.exec("select setval('public.fixture_seq', 9007199254741005, true)");
    const called = await capture(db);
    assert.throws(() => assertRecoveryManifestsMatch(original, called), /does not match/);
    await db.exec("select setval('public.fixture_seq', 9007199254741006, true)");
    const advanced = await capture(db);
    assert.throws(() => assertRecoveryManifestsMatch(called, advanced), /does not match/);

    await db.exec('grant select (secret_fixture) on public.fixture to fixture_reader');
    const granted = await capture(db);
    assert.throws(() => assertRecoveryManifestsMatch(advanced, granted), /does not match/);
    await db.exec('alter policy fixture_access on public.fixture using (false)');
    const policy = await capture(db);
    assert.throws(() => assertRecoveryManifestsMatch(granted, policy), /does not match/);
  } finally {
    await db.close();
  }
});

test('manifest compares enum labels in logical order, alongside type ownership and grants', async () => {
  const source = new PGlite();
  const restored = new PGlite();
  const setup = requiredSql + `
    create role fixture_type_owner;
    create role fixture_type_reader;
    grant usage on schema public to fixture_type_owner, fixture_type_reader;
  `;
  const data = `
    create table public.fixture_statuses (status public.fixture_status);
    insert into public.fixture_statuses values ('ready');
    alter type public.fixture_status owner to fixture_type_owner;
    grant usage on type public.fixture_status to fixture_type_reader;
  `;
  try {
    await source.exec(setup + `
      create type public.fixture_status as enum ('ready', 'done');
      alter type public.fixture_status add value 'pending' before 'ready';
    `);
    await source.exec(data);
    await restored.exec(setup + `create type public.fixture_status as enum ('pending', 'ready', 'done');` + data);

    const expected = await capture(source);
    assertRecoveryManifestsMatch(expected, await capture(restored));
    assert.doesNotMatch(JSON.stringify(expected), /fixture_status|pending|ready/);

    await restored.exec('revoke usage on type public.fixture_status from fixture_type_reader');
    const revoked = await capture(restored);
    assert.throws(() => assertRecoveryManifestsMatch(expected, revoked), /does not match/);

    await restored.exec(`
      grant usage on type public.fixture_status to fixture_type_reader;
      alter type public.fixture_status owner to fixture_type_reader;
    `);
    const newOwner = await capture(restored);
    assert.throws(() => assertRecoveryManifestsMatch(expected, newOwner), /does not match/);

    await restored.exec(`
      alter type public.fixture_status rename to old_fixture_status;
      create type public.fixture_status as enum ('ready', 'pending', 'done');
      alter table public.fixture_statuses alter column status type public.fixture_status
        using status::text::public.fixture_status;
      drop type public.old_fixture_status;
      alter type public.fixture_status owner to fixture_type_owner;
      grant usage on type public.fixture_status to fixture_type_reader;
    `);
    const reordered = await capture(restored);
    assert.throws(() => assertRecoveryManifestsMatch(expected, reordered), /does not match/);
  } finally {
    await Promise.all([source.close(), restored.close()]);
  }
});

test('manifest distinguishes domain defaults, validation, nullability and type grants', async () => {
  const db = new PGlite();
  try {
    await db.exec(requiredSql + `
      create role fixture_domain_reader;
      grant usage on schema public to fixture_domain_reader;
      create domain public.fixture_domain as varchar(12) default 'sample' not null
        constraint valid_length check (length(value) > 0);
      create table public.fixture_domains (label public.fixture_domain);
      insert into public.fixture_domains values ('unchanged');
    `);
    for (const mutation of [
      "alter domain public.fixture_domain set default 'other'",
      'alter domain public.fixture_domain drop not null',
      'alter domain public.fixture_domain add constraint more_than_one check (length(value) > 1) not valid',
      'alter domain public.fixture_domain validate constraint more_than_one',
      'grant usage on domain public.fixture_domain to fixture_domain_reader',
    ]) {
      const before = await capture(db);
      await db.exec(mutation);
      const after = await capture(db);
      assert.throws(() => assertRecoveryManifestsMatch(before, after), /does not match/);
    }
  } finally {
    await db.close();
  }
});

test('manifest compares the actual definitions of collations referenced by columns or domains', async () => {
  const db = new PGlite();
  try {
    await db.exec(requiredSql + `
      create schema external_fixture;
      create collation external_fixture.field_rules from pg_catalog."C";
      create collation external_fixture.domain_rules from pg_catalog."C";
      create table public.fixture_collated (label text collate external_fixture.field_rules);
      create domain public.fixture_collated_domain as text collate external_fixture.domain_rules;
    `);
    const before = await capture(db);
    assert.ok(!before.schemas.includes('external_fixture'));

    await db.exec(`
      drop domain public.fixture_collated_domain;
      drop collation external_fixture.domain_rules;
      create collation external_fixture.domain_rules from pg_catalog."POSIX";
      create domain public.fixture_collated_domain as text collate external_fixture.domain_rules;
    `);
    const domainCollation = await capture(db);
    assert.throws(() => assertRecoveryManifestsMatch(before, domainCollation), /does not match/);

    await db.exec(`
      drop table public.fixture_collated;
      drop collation external_fixture.field_rules;
      create collation external_fixture.field_rules from pg_catalog."POSIX";
      create table public.fixture_collated (label text collate external_fixture.field_rules);
    `);
    const columnCollation = await capture(db);
    assert.throws(() => assertRecoveryManifestsMatch(domainCollation, columnCollation), /does not match/);
  } finally {
    await db.close();
  }
});

test('manifest refuses partial coverage, unverified Storage bytes and unsupported persistent relations', async () => {
  const db = new PGlite();
  try {
    await db.exec(requiredSql + 'create role fixture_reader; set role fixture_reader');
    await assert.rejects(capture(db), /lacks USAGE/);
    await db.exec('reset role; grant usage on schema auth, storage, supabase_migrations to fixture_reader; set role fixture_reader');
    await assert.rejects(capture(db), /lacks SELECT/);
    await db.exec(`
      reset role;
      grant select on all tables in schema auth, storage, supabase_migrations to fixture_reader;
      alter table auth.users enable row level security;
      set role fixture_reader;
    `);
    await assert.rejects(capture(db), /Row-level security can filter/);

    await db.exec("reset role; insert into storage.objects values ('synthetic object')");
    await assert.rejects(capture(db), /separate verification of backing object bytes/);
    assert.equal((await capture(db, { storageObjectsVerified: true })).storageObjectsPresent, true);
    await db.exec('delete from storage.objects; create materialized view public.fixture_view as select 1 as value');
    await assert.rejects(capture(db), /unsupported relation type/);
    await db.exec(`
      drop materialized view public.fixture_view;
      create schema ignored_fixture;
      create table public.partitioned_fixture (id integer) partition by range (id);
      create table ignored_fixture.fixture partition of public.partitioned_fixture for values from (0) to (10);
    `);
    await assert.rejects(capture(db), /unsupported cross-schema or pending dependency/);
    await db.exec('drop table public.partitioned_fixture; drop table auth.identities');
    await assert.rejects(capture(db), /catalog coverage is missing/);
  } finally {
    await db.close();
  }
});

test('manifest refuses a changing sequence or snapshot even when table reads succeed', async () => {
  const schemas = ['public', 'auth', 'storage', 'supabase_migrations'];
  const relations = [
    ['auth', 'users'], ['auth', 'identities'], ['storage', 'buckets'], ['storage', 'objects'],
    ['supabase_migrations', 'schema_migrations'],
  ].map(([schema, name]) => ({ schema, name, kind: 'r' }));
  relations.push({ schema: 'public', name: 'fixture sequence', kind: 'S' });
  const digest = 'a'.repeat(64);
  const captureMovingFixture = ({ sequenceMoves, snapshotMoves }) => {
    let sequenceReads = 0;
    let snapshotReads = 0;
    return captureRecoveryManifest(async sql => {
      if (sql.includes('pg_current_snapshot')) {
        const snapshot = ++snapshotReads === 2 && snapshotMoves ? '2:2:' : '1:1:';
        return [{ compatible: true, backend: '1', started: 'synthetic', snapshot }];
      }
      if (sql.includes('with schemas')) return [{
        schemas, roles: [], relations, metadata_digest: digest, missing_usage: false, missing_select: false,
        active_rls: false, unsupported_dependencies: false,
      }];
      if (sql.includes('objects_present')) return [{ objects_present: false }];
      if (sql.includes('last_value')) {
        const lastValue = ++sequenceReads === 2 && sequenceMoves ? '2' : '1';
        return [{ last_value: lastValue, is_called: true }];
      }
      return [{ row_count: '0', digest }];
    });
  };
  await assert.rejects(captureMovingFixture({ sequenceMoves: true }), /sequence changed during recovery verification/);
  await assert.rejects(captureMovingFixture({ snapshotMoves: true }), /snapshot transaction changed during verification/);
});

test('manifest refuses malformed probe output and masks driver failures', async () => {
  await assert.rejects(captureRecoveryManifest(async () => [
    { compatible: false, backend: '1', started: 'synthetic', snapshot: '1:1:' },
  ]), /requires a normalized PostgreSQL 17/);

  await assert.rejects(captureRecoveryManifest(async () => [
    { compatible: true, backend: '1', started: 'synthetic', snapshot: '1:1:', privateDetails: 'fixture' },
  ]), { message: 'The recovery query returned unexpected output.' });
  await assert.rejects(captureRecoveryManifest(async () => { throw new Error('private fixture output'); }), error => {
    assert.equal(error.message, 'A read-only recovery query failed.');
    assert.equal(error.cause, undefined);
    return true;
  });
});
