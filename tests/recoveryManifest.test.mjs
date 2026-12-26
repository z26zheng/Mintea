import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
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
