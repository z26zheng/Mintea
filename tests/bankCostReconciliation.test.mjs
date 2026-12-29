import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { release } from '../scripts/verify-production-readiness.mjs';
import { freeRolloutSnapshotSql } from '../scripts/pricing/free-rollout.mjs';
import { scenario as householdScenario } from './support/household.mjs';

const sql = await readFile(new URL('../scripts/bank-cost-reconciliation.sql', import.meta.url), 'utf8');

async function scenario(run) {
  const db = new PGlite();
  try {
    // Only the relation shapes and metadata used by the operator query.
    await db.exec(`
      create schema mintea_plaid_escrow;
      create type public.plaid_item_status as enum ('good', 'login_required', 'pending_expiration', 'error', 'revoked');
      create table public.plaid_items (
        id uuid primary key, plaid_item_id text not null unique, plaid_environment text not null,
        owner_user_id uuid not null, household_id uuid not null, status public.plaid_item_status not null,
        disconnect_requested_at timestamptz, setup_pending boolean not null default false
      );
      create table public.accounts (
        id uuid primary key, plaid_item_id uuid references public.plaid_items(id) on delete set null,
        deleted_at timestamptz, merged_into_account_id uuid references public.accounts(id), is_hidden boolean
      );
      create table public.plaid_disconnect_receipts (
        item_id uuid primary key, owner_user_id uuid not null, household_id uuid not null, provider_removed_at timestamptz
      );
      create table public.account_deletion_requests (household_id uuid not null, disconnected_item_ids uuid[] not null);
      create table public.plaid_exchange_requests (
        environment text not null, provider_item_id text, local_item_id uuid, closed_at timestamptz,
        terminal_reason text, session_id uuid, legacy_closed_at timestamptz
      );
      create table mintea_plaid_escrow.removed_items (item_digest bytea primary key, provider_confirmed boolean not null);
    `);
    await run(db);
  } finally {
    await db.close();
  }
}

async function snapshot(db) {
  const result = (await db.exec(sql)).flatMap(({ rows }) => rows);
  assert.equal(result.length, 1);
  assert.deepEqual(Object.keys(result[0]), ['bank_cost_reconciliation']);
  return result[0].bank_cost_reconciliation;
}

const id = (n) => `c0130000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('reconciling Item candidates separates provider evidence, local accounts, and unresolved inventory', async () => {
  await scenario(async (db) => {
    const owner = id(100);
    const household = id(101);
    const insertItem = (n, environment, status, { disconnect = false, setup = false } = {}) => db.query(`
      insert into public.plaid_items values ($1, $2, $3, $4, $5, $6, case when $7 then now() end, $8)`,
    [id(n), `fixture-item-${n}`, environment, owner, household, status, disconnect, setup]);
    await insertItem(1, 'production', 'good');
    await insertItem(2, 'production', 'login_required');
    await insertItem(3, 'production', 'pending_expiration', { setup: true });
    await insertItem(4, 'production', 'error', { disconnect: true });
    await insertItem(5, 'production', 'revoked');
    await insertItem(6, 'production', 'good');
    await insertItem(7, 'production', 'error', { disconnect: true });
    await insertItem(8, 'production', 'revoked');
    await insertItem(9, 'production', 'good');
    await insertItem(10, 'sandbox', 'good');

    const fence = (identity, confirmed) => db.query(`insert into mintea_plaid_escrow.removed_items
      values (sha256(convert_to($1, 'UTF8')), $2)`, [identity, confirmed]);
    await fence('fixture-item-6', true);
    await fence('fixture-held-removed', true);
    await fence('fixture-deleted-known', false);
    await fence('fixture-deleted-unattributed', false);
    await fence('fixture-deleted-confirmed', true);
    await db.query('insert into public.plaid_disconnect_receipts values ($1,$2,$3,now()),($4,$5,$3,now())',
      [id(7), owner, household, id(9), id(102)]);
    await db.query('insert into public.account_deletion_requests values ($1, array[$2::uuid])', [household, id(8)]);

    await db.query(`insert into public.accounts values
      ($1,$9,null,null,false), ($2,$9,null,null,true), ($3,$9,now(),null,false), ($4,$9,null,$1,false),
      ($5,$10,null,null,false), ($6,$11,null,null,false), ($7,$12,null,null,false), ($8,$13,null,null,false)`,
    [id(20), id(21), id(22), id(23), id(24), id(25), id(26), id(27), id(1), id(4), id(5), id(6), id(10)]);

    // Multiple legacy/current receipts can refer to the same provider identity.
    const insertReceipt = (identity, { environment = 'production', local = null, closed = false, reason = null,
      legacy = false, reopened = false } = {}) => db.query(`insert into public.plaid_exchange_requests
      values ($1,$2,$3,case when $4 then now() end,$5,$6,case when $7 then now() end)`,
    [environment, identity, local, closed, reason, legacy ? null : id(103), reopened]);
    await insertReceipt('fixture-staged-twice');
    await insertReceipt('fixture-staged-twice', { reopened: true });
    await insertReceipt('fixture-item-1', { legacy: true });
    await insertReceipt('fixture-deleted-known', { local: id(15), closed: true });
    await insertReceipt('fixture-deleted-duplicate', { closed: true, reason: 'existing_item' });
    await insertReceipt('fixture-held-removed', { legacy: true });
    await insertReceipt('fixture-item-7', { legacy: true });
    await insertReceipt(null);
    await insertReceipt(null, { legacy: true });
    await insertReceipt(null, { closed: true, reason: 'provider_rejected' });
    await insertReceipt('fixture-sandbox-held', { environment: 'sandbox', legacy: true });

    const report = await snapshot(db);
    assert.match(report.snapshot_utc, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.deepEqual({ ...report, snapshot_utc: null }, {
      snapshot_utc: null,
      unattributed_local_removal_fences: 1,
      production: {
        saved_item_candidates: 6, saved_items_with_confirmed_removal: 3,
        saved_candidates_with_disconnect_requested: 1, saved_candidates_with_setup_pending: 1,
        saved_candidates_without_linked_accounts: 3, linked_financial_account_rows: 4,
        saved_candidate_status: { good: 2, login_required: 1, pending_expiration: 1, error: 1, revoked: 1 },
        known_detached_item_candidates: 3, unidentified_open_exchange_receipts: 2, legacy_open_exchange_receipts: 3,
      },
      sandbox: {
        saved_item_candidates: 1, saved_items_with_confirmed_removal: 0,
        saved_candidates_with_disconnect_requested: 0, saved_candidates_with_setup_pending: 0,
        saved_candidates_without_linked_accounts: 0, linked_financial_account_rows: 1,
        saved_candidate_status: { good: 1, login_required: 0, pending_expiration: 0, error: 0, revoked: 0 },
        known_detached_item_candidates: 1, unidentified_open_exchange_receipts: 0, legacy_open_exchange_receipts: 1,
      },
    });
    assert.doesNotMatch(JSON.stringify(report), /fixture-|c0130000|item_digest/);
  });
});

test('empty inventories are explicit and a scoped role cannot produce misleading partial aggregates', async () => {
  await scenario(async (db) => {
    const report = await snapshot(db);
    assert.equal(report.unattributed_local_removal_fences, 0);
    assert.deepEqual(report.production, report.sandbox);
    for (const [key, value] of Object.entries(report.production)) {
      if (key === 'saved_candidate_status') assert.ok(Object.values(value).every((count) => count === 0));
      else assert.equal(value, 0, key);
    }

    await db.exec(`
      create role fixture_scoped;
      grant select on all tables in schema public to fixture_scoped;
      grant usage on schema mintea_plaid_escrow to fixture_scoped;
      grant select on all tables in schema mintea_plaid_escrow to fixture_scoped;
      alter table public.plaid_items enable row level security;
      create policy fixture_policy on public.plaid_items for select to fixture_scoped using (false);
      set role fixture_scoped;
    `);
    await assert.rejects(snapshot(db), /would be affected by row-level security/);
    await db.exec('rollback; reset role;');
  });
});

test('free rollout snapshot checks current registration and receipt controls against the installed migrations', () =>
  householdScenario(async db => {
    const migrations = await readdir(new URL('../supabase/migrations/', import.meta.url));
    const versions = migrations.filter(file => file.endsWith('.sql')).map(file => file.slice(0, 14));
    // The synthetic household seed suspends bootstrap while it creates
    // existing members. Restore the actual trigger before checking policy.
    await db.exec(`alter table auth.users enable trigger on_auth_user_created;
      create schema supabase_migrations;
      create table supabase_migrations.schema_migrations (version text primary key);`);
    await db.query('insert into supabase_migrations.schema_migrations select unnest($1::text[])', [versions]);
    const revision = 'b'.repeat(40);
    await db.query('update mintea_deploy.backend set revision = $1 where singleton', [revision]);
    const sql = freeRolloutSnapshotSql();
    const read = async () => {
      const rows = (await db.exec(sql)).flatMap(result => result.rows);
      assert.equal(rows.length, 1);
      return rows[0].free_rollout_snapshot;
    };
    const installed = await read();
    assert.equal(installed.backend_release, release + '@' + revision);
    assert.equal(installed.registration.verified, true);
    assert.equal(installed.receipts.verified, true);
    assert.equal(installed.households, 2);
    assert.equal(installed.family_separation_slots, 1);
    await db.exec("delete from supabase_migrations.schema_migrations where version = '20261228085500'");
    assert.equal((await read()).registration.verified, false);
    await db.exec('alter table public.transaction_receipts disable trigger receipt_budget_charge_reservation');
    assert.equal((await read()).receipts.verified, false);
  }, { storage: true, launchHold: true }));

test('free rollout snapshot adds verified policy and three ordered UTC reservation months to Production inventory', async () => {
  await scenario(async db => {
    const revision = 'a'.repeat(40);
    // This compact fixture only installs the original two budget migrations.
    // It cannot claim the later eligibility, retention or receipt controls.
    const budgetContract = '20261227150000';
    const registration = await readFile(new URL(
      '../supabase/migrations/20261227140000_limit_new_registrations.sql', import.meta.url), 'utf8');
    const receipts = await readFile(new URL(
      '../supabase/migrations/20261227150000_limit_receipt_storage.sql', import.meta.url), 'utf8');
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users (id uuid);
      create function public.handle_new_user() returns trigger language plpgsql as $$ begin return new; end; $$;
      create trigger on_auth_user_created after insert on auth.users
        for each row execute function public.handle_new_user();
      create schema supabase_migrations;
      create table supabase_migrations.schema_migrations (version text);
      insert into supabase_migrations.schema_migrations values ('20261227140000'), ('20261227150000');
      create schema mintea_deploy;
      create table mintea_deploy.backend (singleton boolean, contract text, revision text);
      insert into mintea_deploy.backend values (true, '20261227130000', null);
      create function public.mintea_release_version() returns text stable language sql as $$
        select contract from mintea_deploy.backend where singleton
      $$;
      ${registration}
      create table public.transaction_receipts (
        owner_user_id uuid, state text, size_bytes integer not null check (size_bytes between 1 and 5242880)
      );
      insert into public.transaction_receipts values ('${id(100)}', 'available', 750);
      ${receipts}
      update mintea_deploy.backend set revision = '${revision}';

      create table public.households (id uuid, plaid_environment text);
      insert into public.households values ('${id(101)}', 'production'), ('${id(102)}', 'sandbox');
      create table public.household_members (household_id uuid, user_id uuid);
      insert into public.household_members values
        ('${id(101)}', '${id(100)}'), ('${id(101)}', '${id(104)}'), ('${id(101)}', '${id(105)}');

      insert into public.plaid_items (id, plaid_item_id, plaid_environment, owner_user_id, household_id, status)
        values ('${id(1)}', 'fixture-production', 'production', '${id(100)}', '${id(101)}', 'good'),
        ('${id(2)}', 'fixture-sandbox', 'sandbox', '${id(103)}', '${id(102)}', 'good');
      insert into public.plaid_exchange_requests (environment, provider_item_id) values
        ('production', 'fixture-detached'), ('production', null), ('sandbox', null);
      insert into mintea_plaid_escrow.removed_items values (sha256(convert_to('fixture-unattributed', 'UTF8')), false);

      create schema mintea_plaid_pilot;
      create table mintea_plaid_pilot.policy (
        singleton boolean, enabled boolean, reader_id uuid, household_id uuid,
        lifetime_limit integer, household_lifetime_limit integer, spent integer
      );
      create table mintea_plaid_pilot.receipts (action text);
      insert into mintea_plaid_pilot.policy values (true, true, '${id(100)}', '${id(101)}', 13, 3, 2);
      insert into mintea_plaid_pilot.receipts values ('link'), ('exchange');
    `);
    for (const [schema, enabled, cap, reserved] of [
      ['mintea_plaid_balance', false, 12, 7], ['mintea_property_estimates', true, 20, 8],
    ]) {
      await db.exec(`
        create schema ${schema};
        create table ${schema}.policy (
          singleton boolean, enabled boolean, household_monthly_limit integer, service_monthly_limit integer
        );
        insert into ${schema}.policy values (true, ${enabled}, 5, ${cap});

        create table ${schema}.service_usage (month_start date, requests integer);
        create table ${schema}.household_usage (month_start date, requests integer);
        insert into ${schema}.service_usage values
          (date_trunc('month', now() at time zone 'UTC'), ${reserved}),
          (date_trunc('month', now() at time zone 'UTC') - interval '1 month', 1000),
          (date_trunc('month', now() at time zone 'UTC') - interval '2 months', 15),
          (date_trunc('month', now() at time zone 'UTC') - interval '3 months', 2500);
        insert into ${schema}.household_usage values
          (date_trunc('month', now() at time zone 'UTC'), 3),
          (date_trunc('month', now() at time zone 'UTC'), ${reserved - 3}),
          (date_trunc('month', now() at time zone 'UTC') - interval '1 month', 999),
          (date_trunc('month', now() at time zone 'UTC') - interval '1 month', 1),
          (date_trunc('month', now() at time zone 'UTC') - interval '2 months', 15);
      `);
    }
    const rolloutSql = freeRolloutSnapshotSql();
    const rolloutSnapshot = async () => {
      const rows = (await db.exec(rolloutSql)).flatMap(result => result.rows);
      assert.equal(rows.length, 1);
      return rows[0].free_rollout_snapshot;
    };

    assert.deepEqual((await rolloutSnapshot()).registration,
      { verified: true, activated: false, lifetime_limit: null, used: 0 });
    assert.deepEqual((await rolloutSnapshot()).receipts,
      { verified: true, activated: false, lifetime_limit_bytes: null, used_bytes: 0, recorded_bytes: 750, largest_bytes: 750 });
    await db.exec('update mintea_registration.policy set activated = true, lifetime_limit = 9, used = 2;');
    await db.exec(`
      update mintea_receipt_budget.policy set activated = true, lifetime_limit_bytes = 400;
      insert into public.transaction_receipts values
        ('${id(101)}', 'uploading', 222), ('${id(102)}', 'deleting', 100);
    `);
    const report = await rolloutSnapshot();
    const previous = [
      { service_reserved: 1000, household_reserved: 1000 },
      { service_reserved: 15, household_reserved: 15 },
    ];
    assert.match(report.snapshot_utc, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.deepEqual(report, {
      snapshot_schema: 5,
      registration: { verified: true, activated: true, lifetime_limit: 9, used: 2 },
      receipts: { verified: true, activated: true, lifetime_limit_bytes: 400, used_bytes: 322, recorded_bytes: 1072, largest_bytes: 750 },
      backend_release: budgetContract + '@' + revision,
      snapshot_utc: report.snapshot_utc,
      month_utc: report.snapshot_utc.slice(0, 7),
      production_saved_items: 1,
      production_detached_items: 1,
      production_unidentified_exchanges: 1,
      unattributed_removal_fences: 1,
      households: 2,
      family_separation_slots: 2,
      plaid_pilot: { enabled_remaining: 11, spent: 2, receipt_count: 2 },
      monthly: {
        plaid_balance: { enabled_service_cap: 0, service_reserved: 7, household_reserved: 7, previous },
        rentcast: { enabled_service_cap: 20, service_reserved: 8, household_reserved: 8, previous },
      },
    });
    assert.doesNotMatch(JSON.stringify(report), /fixture-|c0130000|item_digest/);
    await db.exec('alter table auth.users disable trigger on_auth_user_created;');
    assert.equal((await rolloutSnapshot()).registration.verified, false);
    await db.exec('alter table auth.users enable trigger on_auth_user_created;');
    await db.exec('update mintea_registration.policy set lifetime_limit = 0;');
    await db.exec('alter table public.transaction_receipts disable trigger receipt_budget_charge_reservation;');
    assert.equal((await rolloutSnapshot()).receipts.verified, false);
    await db.exec(`
      alter table public.transaction_receipts enable trigger receipt_budget_charge_reservation;
      update mintea_receipt_budget.policy set lifetime_limit_bytes = 0;
      delete from public.transaction_receipts where state = 'deleting';
      update mintea_plaid_pilot.policy set enabled = false;
      update mintea_property_estimates.policy set enabled = false;
      update mintea_deploy.backend set revision = null;
    `);
    const paused = await rolloutSnapshot();
    assert.equal(paused.backend_release, null);
    assert.deepEqual(paused.registration, { verified: true, activated: true, lifetime_limit: 0, used: 2 });
    assert.deepEqual(paused.receipts,
      { verified: true, activated: true, lifetime_limit_bytes: 0, used_bytes: 322, recorded_bytes: 972, largest_bytes: 750 });
    assert.deepEqual(paused.plaid_pilot, { enabled_remaining: 0, spent: 2, receipt_count: 2 });
    assert.deepEqual(paused.monthly.rentcast, { enabled_service_cap: 0, service_reserved: 8, household_reserved: 8, previous });

    await db.exec('drop table mintea_property_estimates.policy;');
    await assert.rejects(rolloutSnapshot(), /relation .* does not exist/);
    await db.exec('rollback;');
    assert.equal((await snapshot(db)).production.saved_item_candidates, 1);
  });
});
