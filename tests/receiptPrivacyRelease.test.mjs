import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrationDigest } from '../scripts/release/migration-digest.mjs';
import { receiptBudgetGuard, receiptPrivacyGuard, receiptPrivacyHeld, receiptPrivacyRelease } from '../scripts/release/receipt-budget.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const budgetRelease = '20261227150000';
const holdFile = `${receiptPrivacyRelease}_hold_new_receipt_attachments.sql`;
const budgetSql = receiptBudgetGuard(migrationDigest);
const privacySql = receiptPrivacyGuard(migrationDigest);

test('receipt release probes distinguish the historical catalog, actual hold and policy drift', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema storage;
      create table storage.objects (bucket_id text, name text);
      create table public.transaction_receipts (state text, size_bytes int);
      create schema mintea_deploy;
      create table mintea_deploy.backend (singleton boolean primary key, contract text, revision text);
      insert into mintea_deploy.backend values (true, '20261227140000', null);
      create function public.mintea_release_version() returns text language sql as $$
        select contract || '@' || coalesce(revision, '') from mintea_deploy.backend where singleton
      $$;
      create schema supabase_migrations;
      create table supabase_migrations.schema_migrations (version text primary key);
    `);
    async function apply(file) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
      await db.query('insert into supabase_migrations.schema_migrations values ($1)', [file.slice(0, 14)]);
    }
    async function guards() {
      return (await db.query(`select (${budgetSql}) as budget, (${privacySql}) as privacy`)).rows[0];
    }
    async function held() {
      return (await db.query(`select (${receiptPrivacyHeld}) as held`)).rows[0].held;
    }
    await apply(`${budgetRelease}_limit_receipt_storage.sql`);
    const holdSource = await readFile(new URL(holdFile, migrations), 'utf8');
    const prior = /where singleton and contract = '(\d{14})'/.exec(holdSource);
    assert.ok(prior && prior[1] < receiptPrivacyRelease);
    await db.query('update mintea_deploy.backend set contract = $1', [prior[1]]);
    assert.deepEqual(await guards(), { budget: true, privacy: true });

    await apply(holdFile);
    assert.deepEqual(await guards(), { budget: true, privacy: true });
    assert.equal(await held(), true);
    await db.exec('update mintea_receipt_budget.policy set privacy_hold = false');
    assert.deepEqual(await guards(), { budget: true, privacy: true });
    assert.equal(await held(), false);
    await db.exec('update mintea_receipt_budget.policy set privacy_hold = true');

    const privacyDrifts = [
      `delete from supabase_migrations.schema_migrations where version = '${receiptPrivacyRelease}'`,
      'alter table mintea_receipt_budget.policy alter column privacy_hold set default false',
      'alter table mintea_receipt_budget.policy alter column privacy_hold drop not null',
      'alter table public.transaction_receipts disable trigger receipt_privacy_before_reservation',
      'alter table public.transaction_receipts disable trigger receipt_privacy_before_activation',
      'drop trigger receipt_privacy_before_object_write on storage.objects',
      `drop trigger receipt_privacy_before_activation on public.transaction_receipts;
       create trigger receipt_privacy_before_activation before update of state on public.transaction_receipts
         for each row when (new.state = 'available') execute function mintea_receipt_budget.require_receipt_intake()`,
      'alter function public.read_receipt_attachment_intake() volatile',
      'alter function public.read_receipt_attachment_intake() set search_path = public',
      'grant execute on function public.read_receipt_attachment_intake() to public',
      'revoke execute on function public.read_receipt_attachment_intake() from service_role',
      'grant execute on function public.read_receipt_attachment_intake() to service_role with grant option',
      'grant execute on function mintea_receipt_budget.require_receipt_intake() to service_role',
      "create or replace function public.read_receipt_attachment_intake() returns boolean language sql stable security definer set search_path = '' as $$ select true $$",
    ];
    for (const sql of privacyDrifts) {
      await db.exec('begin');
      try {
        await db.exec(sql);
        assert.equal((await guards()).privacy, false, sql);
      } finally {
        await db.exec('rollback');
      }
    }
    await db.exec('grant update (privacy_hold) on mintea_receipt_budget.policy to service_role');
    assert.equal((await guards()).budget, false, 'The base guard rejects direct API column access.');
  } finally {
    await db.close();
  }
});
