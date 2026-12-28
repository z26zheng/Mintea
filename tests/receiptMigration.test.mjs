import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const budgetMigration = '20261227150000_limit_receipt_storage.sql';
const privacyHoldMigration = '20261228085700_hold_new_receipt_attachments.sql';
const owner = '31000000-0000-4000-8000-000000000001';
const member = '31000000-0000-4000-8000-000000000002';
const session = '31000000-0000-4000-8000-000000000003';

async function asRole(db, role, claims, action) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${role}`);
  try {
    return await action();
  } finally {
    await db.exec('reset role; reset request.jwt.claims');
  }
}

test('receipt metadata and Storage lifecycle follow owner, household, MFA and account deletion', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create role authenticator;
      create schema auth;
      grant usage on schema auth to anon, authenticated;
      create table auth.users (
        id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create function auth.uid() returns uuid language sql stable as
      $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      create schema storage;
      grant usage on schema storage to anon, authenticated;
      create table storage.buckets (
        id text primary key, name text not null, public boolean not null,
        file_size_limit bigint, allowed_mime_types text[]
      );
      create table storage.objects (
        bucket_id text not null references storage.buckets(id), name text not null,
        primary key (bucket_id, name)
      );
      alter table storage.buckets enable row level security;
      alter table storage.objects enable row level security;
      -- Simulate broader policies for unrelated buckets.
      grant all on storage.buckets, storage.objects to anon, authenticated;
      create policy test_bucket_allow on storage.buckets using (true) with check (true);
      create policy test_object_allow on storage.objects using (true) with check (true);
    `);
    // Create an existing reservation immediately before the budget upgrade.
    // Later migrations require that contract, so apply them after the fixture.
    const ordered = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort();
    const budgetIndex = ordered.indexOf(budgetMigration);
    assert.ok(budgetIndex > 0, 'receipt budget migration must follow the legacy schema');
    for (const file of ordered.slice(0, budgetIndex)) {
      let sql = await readFile(new URL(file, migrations), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }

    await db.query("insert into auth.users (id, email) values ($1, 'owner@example.test'), ($2, 'member@example.test')", [owner, member]);
    const { rows: [{ household_id: household }] } = await db.query(
      'select household_id from profiles where id = $1', [owner],
    );
    const { rows: [{ token }] } = await asRole(db, 'authenticated', { sub: owner }, () =>
      db.query("select token from create_family_invitation('member@example.test')"));
    await asRole(db, 'authenticated', { sub: member }, () =>
      db.query('select * from accept_family_invitation($1)', [token]));

    const { rows: [{ id: account }] } = await db.query(`
      insert into accounts (household_id, owner_user_id, visibility, name, type)
      values ($1, $2, 'family', 'Shared checking', 'depository') returning id
    `, [household, owner]);
    const { rows: [{ id: transaction }] } = await db.query(`
      insert into transactions (household_id, account_id, date, amount_cents, description)
      values ($1, $2, '2026-12-20', -100, 'Synthetic purchase') returning id
    `, [household, account]);

    const reserve = (user) => asRole(db, 'service_role', {}, () => db.query(
      "select reserve_transaction_receipt($1, $2, $3, 'image/png', 25) as id",
      [user, household, transaction],
    ));
    await assert.rejects(reserve(member), /Transaction not found/);
    const { rows: [{ id }] } = await reserve(owner);
    const holdIndex = ordered.indexOf(privacyHoldMigration);
    assert.ok(holdIndex > budgetIndex);
    for (const file of ordered.slice(budgetIndex, holdIndex)) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    const usage = async () => (await db.query('select used_bytes::text from mintea_receipt_budget.policy')).rows[0].used_bytes;
    const setLimit = (limit) => db.query('update mintea_receipt_budget.policy set activated = true, lifetime_limit_bytes = $1', [limit]);
    const unavailable = { code: 'MTR02', message: /New receipt uploads are unavailable/ };
    assert.equal(await usage(), '0');
    await assert.rejects(reserve(owner), /duplicate key/);
    await assert.rejects(asRole(db, 'authenticated', { sub: owner }, () => db.query(
      'select reserve_transaction_receipt($1, $2, $3, $4, $5)', [owner, household, transaction, 'image/png', 25],
    )), /permission denied/);

    await asRole(db, 'service_role', {}, async () => {
      await assert.rejects(db.query('select activate_transaction_receipt($1, $2)', [owner, id]),
        /upload could not be confirmed/);
    });
    const writeObject = () => db.query("insert into storage.objects values ('transaction-receipts', $1)", [id]);
    await writeObject();
    await asRole(db, 'service_role', {}, () => db.query('select activate_transaction_receipt($1, $2)', [owner, id]));

    async function reserveBeforeHold(request) {
      const { rows: [{ receipt_id }] } = await asRole(db, 'service_role', {}, () => db.query(
        "select * from reserve_transaction_receipt_upload_v2($1,$2,$3,'image/png',25,$4,$5)",
        [owner, household, transaction, request, 'f'.repeat(64)],
      ));
      return receipt_id;
    }
    const oldRequestWithObject = '31000000-0000-4000-8000-000000000051';
    const stagedFile = await reserveBeforeHold(oldRequestWithObject);
    const reservedFile = await reserveBeforeHold('31000000-0000-4000-8000-000000000052');
    await db.query("insert into storage.objects values ('transaction-receipts', $1)", [stagedFile]);
    for (const file of ordered.slice(holdIndex)) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    await assert.rejects(reserve(owner), unavailable);
    await assert.rejects(reserveBeforeHold('31000000-0000-4000-8000-000000000053'), unavailable);
    await assert.rejects(reserveBeforeHold(oldRequestWithObject), unavailable);
    await assert.rejects(db.query("insert into storage.objects values ('transaction-receipts', $1)", [reservedFile]), unavailable);
    await assert.rejects(db.query("update storage.objects set name = $1 where bucket_id = 'transaction-receipts' and name = $2",
      [reservedFile, stagedFile]), unavailable);
    await asRole(db, 'service_role', {}, async () => {
      assert.deepEqual((await db.query('select read_receipt_attachment_intake() as open')).rows, [{ open: false }]);
      await assert.rejects(db.query('select activate_transaction_receipt($1, $2)', [owner, stagedFile]), unavailable);
      assert.deepEqual((await db.query('select read_transaction_receipt($1, $2, $3) as allowed', [owner, household, id])).rows,
        [{ allowed: true }]);
      assert.deepEqual((await db.query('select read_transaction_receipt($1, $2, $3) as allowed', [member, household, id])).rows,
        [{ allowed: false }]);
      assert.deepEqual((await db.query('select read_transaction_receipt($1, $2, $3) as allowed', [owner, household, stagedFile])).rows,
        [{ allowed: false }]);
      for (const receipt of [stagedFile, reservedFile]) {
        await db.query('select mark_transaction_receipt_for_removal($1, $2)', [owner, receipt]);
      }
    });
    await asRole(db, 'authenticated', { sub: owner }, () =>
      assert.rejects(db.query('select read_receipt_attachment_intake()'), /permission denied/));
    await db.exec('begin');
    try {
      await asRole(db, 'service_role', {}, async () => {
        assert.deepEqual((await db.query('select mark_transaction_receipt_for_removal($1, $2) as marked', [member, id])).rows,
          [{ marked: false }]);
        assert.deepEqual((await db.query('select mark_transaction_receipt_for_removal($1, $2) as marked', [owner, id])).rows,
          [{ marked: true }]);
      });
      await db.query("delete from storage.objects where bucket_id = 'transaction-receipts' and name = $1", [id]);
      await asRole(db, 'service_role', {}, () => db.query('select finish_transaction_receipt_removal($1)', [id]));
      assert.deepEqual((await db.query('select id from transaction_receipts where id = $1', [id])).rows, []);
    } finally {
      await db.exec('rollback');
    }
    await db.query("delete from storage.objects where bucket_id = 'transaction-receipts' and name = $1", [stagedFile]);
    await asRole(db, 'service_role', {}, async () => {
      for (const receipt of [stagedFile, reservedFile]) await db.query('select finish_transaction_receipt_removal($1)', [receipt]);
    });
    await db.query('delete from receipt_upload_requests where request_id = any($1::uuid[])', [[
      oldRequestWithObject, '31000000-0000-4000-8000-000000000052',
    ]]);
    assert.equal(await usage(), '0');
    // Reopen only the disposable fixture for the existing funded limit and retry cases.
    await db.exec('update mintea_receipt_budget.policy set privacy_hold = false');
    await asRole(db, 'service_role', {}, async () => {
      assert.deepEqual((await db.query('select read_receipt_attachment_intake() as open')).rows, [{ open: true }]);
    });

    await asRole(db, 'authenticated', { sub: owner, aal: 'aal1' }, async () => {
      assert.deepEqual((await db.query('select id from transaction_receipts')).rows, [{ id }]);
      assert.deepEqual((await db.query('select name from storage.objects')).rows, []);
      assert.deepEqual((await db.query('select id from storage.buckets')).rows, []);
      await assert.rejects(db.query("insert into storage.objects values ('transaction-receipts', $1)", [
        '31000000-0000-4000-8000-000000000004',
      ]), /requires the receipt endpoint/);
    });
    await asRole(db, 'authenticated', { sub: member, aal: 'aal1' }, async () => {
      assert.deepEqual((await db.query('select id from transactions where id = $1', [transaction])).rows, [{ id: transaction }]);
      assert.deepEqual((await db.query('select id from transaction_receipts')).rows, []);
    });

    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [owner]);
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [session, owner]);
    await asRole(db, 'authenticated', { sub: owner, aal: 'aal1' }, async () => {
      assert.deepEqual((await db.query('select id from transaction_receipts')).rows, []);
    });
    await asRole(db, 'authenticated', { sub: owner, aal: 'aal2', session_id: session }, async () => {
      assert.deepEqual((await db.query('select id from transaction_receipts')).rows, [{ id }]);
    });

    const receiptRequest = '31000000-0000-4000-8000-000000000040';
    const reserveGallery = (user, request = receiptRequest, size = 26, digest = 'a'.repeat(64)) => asRole(db, 'service_role', {}, async () =>
      (await db.query("select * from reserve_transaction_receipt_upload_v2($1,$2,$3,'image/png',$4,$5,$6)",
        [user, household, transaction, size, request, digest])).rows[0]);
    await assert.rejects(reserveGallery(member), /Transaction not found/);
    const missingRequest = '31000000-0000-4000-8000-000000000043';
    await db.exec(`
      create function test_skip_receipt_request() returns trigger language plpgsql as $$ begin return null; end; $$;
      create trigger test_skip_receipt_request before insert on receipt_upload_requests
        for each row when (new.request_id = '${missingRequest}') execute function test_skip_receipt_request();
    `);
    await assert.rejects(reserveGallery(owner, missingRequest), { code: '55000', message: /could not be verified/ });
    await db.exec('drop trigger test_skip_receipt_request on receipt_upload_requests; drop function test_skip_receipt_request()');
    // A pre-upgrade reservation can finish, and new reservations cost nothing
    // until the private policy is activated.
    await db.exec('begin');
    try {
      assert.equal((await reserveGallery(owner)).phase, 'reserved');
      assert.equal(await usage(), '0');
    } finally {
      await db.exec('rollback');
    }
    await setLimit(26);

    await db.exec('begin');
    try {
      // Reach the bigint boundary without overflowing, then roll back both the
      // debit and the idempotency marker from the reservation.
      await setLimit('9223372036854775807');
      await db.exec('update mintea_receipt_budget.policy set used_bytes = 9223372036854775781');
      const trial = await reserveGallery(owner);
      assert.equal(trial.phase, 'reserved');
      assert.equal(await usage(), '9223372036854775807');
      await setLimit(0);
      assert.deepEqual(await reserveGallery(owner), { receipt_id: trial.receipt_id, phase: 'uploading' });
      await assert.rejects(db.query("select * from reserve_transaction_receipt_upload_v2($1,$2,$3,'image/png',1,$4,$5)",
        [owner, household, transaction, missingRequest, 'a'.repeat(64)]), unavailable);
    } finally {
      await db.exec('rollback');
    }
    assert.equal(await usage(), '0');
    assert.deepEqual((await db.query('select request_id from receipt_upload_requests')).rows, []);

    const added = await reserveGallery(owner);
    assert.equal(added.phase, 'reserved');
    assert.notEqual(added.receipt_id, id);
    assert.equal(await usage(), '26');
    await assert.rejects(reserveGallery(owner, missingRequest, 1), unavailable);
    assert.deepEqual((await db.query('select request_id from receipt_upload_requests')).rows, [{ request_id: receiptRequest }]);
    await db.query(`insert into transaction_receipts (id,transaction_id,household_id,owner_user_id,content_type,size_bytes,legacy_primary)
      values ($1,$2,$3,$4,'image/png',26,false) on conflict (id) do nothing`, [added.receipt_id, transaction, household, owner]);
    assert.equal(await usage(), '26');
    await assert.rejects(db.query('update transaction_receipts set size_bytes = 25 where id = $1', [added.receipt_id]),
      { code: '23514', message: /reserved receipt size/ });
    assert.deepEqual(await reserveGallery(owner), { receipt_id: added.receipt_id, phase: 'uploading' });
    await assert.rejects(reserveGallery(owner, receiptRequest, 27), /already in use/);
    await assert.rejects(reserveGallery(owner, receiptRequest, 26, 'b'.repeat(64)), { code: '40001', message: /another file/ });
    await assert.rejects(reserveGallery(owner, '31000000-0000-4000-8000-000000000041', 5242881), /size_bytes_check/);
    await db.query("insert into storage.objects values ('transaction-receipts', $1)", [added.receipt_id]);
    assert.deepEqual(await reserveGallery(owner), { receipt_id: added.receipt_id, phase: 'available' });
    await assert.rejects(reserveGallery(owner, receiptRequest, 26, 'b'.repeat(64)), { code: '40001', message: /another file/ });
    assert.deepEqual(await reserveGallery(owner), { receipt_id: added.receipt_id, phase: 'available' });
    for (const brokenPolicy of [
      `alter table mintea_receipt_budget.policy disable trigger receipt_budget_keep_lifetime_usage;
       delete from mintea_receipt_budget.policy`,
      `alter table mintea_receipt_budget.policy drop constraint policy_check;
       update mintea_receipt_budget.policy set lifetime_limit_bytes = null`,
    ]) {
      await db.exec('begin');
      try {
        await db.exec(brokenPolicy);
        assert.deepEqual(await reserveGallery(owner), { receipt_id: added.receipt_id, phase: 'available' });
        const named = await db.query('update transaction_receipts set description = $2 where id = $1 returning id',
          [added.receipt_id, 'Temporary name']);
        assert.deepEqual(named.rows, [{ id: added.receipt_id }]);
        await assert.rejects(db.query("select * from reserve_transaction_receipt_upload_v2($1,$2,$3,'image/png',1,$4,$5)",
          [owner, household, transaction, missingRequest, 'a'.repeat(64)]), unavailable);
      } finally {
        await db.exec('rollback');
      }
    }
    await db.query('update receipt_upload_requests set sha256 = null where request_id = $1', [receiptRequest]);
    await assert.rejects(reserveGallery(owner), { code: '40001', message: /no longer available/ });
    await db.query('update receipt_upload_requests set sha256 = $2 where request_id = $1', [receiptRequest, 'a'.repeat(64)]);
    const gallery = async () => (await db.query('select id, description from list_transaction_receipts($1) order by id', [transaction])).rows;
    const portableReceipts = async (cursor = null) => (await db.query(
      'select * from read_archive_receipt_metadata($1,$2,1)', [household, cursor],
    )).rows;
    await asRole(db, 'authenticated', { sub: owner, aal: 'aal1' }, async () => {
      assert.deepEqual(await gallery(), []);
      assert.deepEqual(await portableReceipts(), []);
      await assert.rejects(db.query('select set_transaction_receipt_description($1,$2,null)', [added.receipt_id, 'Expense copy']), /Verify your account/);
    });
    await asRole(db, 'authenticated', { sub: member, aal: 'aal1' }, async () => {
      assert.deepEqual(await gallery(), []);
      assert.deepEqual(await portableReceipts(), []);
      await assert.rejects(db.query('select set_transaction_receipt_description($1,$2,null)', [added.receipt_id, 'Not mine']), /unavailable/);
    });
    await asRole(db, 'authenticated', { sub: owner, aal: 'aal2', session_id: session }, async () => {
      assert.deepEqual((await db.query('select id from transaction_receipts')).rows, [{ id }]);
      await assert.rejects(db.query('select * from receipt_upload_requests'), /permission denied/);
      assert.equal((await gallery()).length, 2);
      await db.query('select set_transaction_receipt_description($1,$2,null)', [added.receipt_id, ' Expense copy ']);
      assert.equal((await gallery()).find((row) => row.id === added.receipt_id).description, 'Expense copy');
      const [first] = await portableReceipts();
      const [second] = await portableReceipts(first.id);
      assert.deepEqual(new Set([first.id, second.id]), new Set([id, added.receipt_id]));
      assert.deepEqual(await portableReceipts(second.id), []);
      assert.deepEqual(Object.keys(first), ['id', 'transaction_id', 'content_type', 'size_bytes', 'description', 'created_at']);
      assert.equal([first, second].find((row) => row.id === added.receipt_id).description, 'Expense copy');
      await assert.rejects(db.query('select set_transaction_receipt_description($1,$2,null)', [added.receipt_id, 'Stale copy']), /changed/);
      await assert.rejects(db.query('select set_transaction_receipt_description($1,$2,$3)',
        [added.receipt_id, 'too\nlong', 'Expense copy']), /one line/);
    });

    const canRead = (user) => asRole(db, 'service_role', {}, async () =>
      (await db.query('select read_transaction_receipt($1, $2, $3) as allowed', [user, household, id])).rows[0].allowed);
    assert.equal(await canRead(owner), true);
    assert.equal(await canRead(member), false);
    assert.equal(await asRole(db, 'service_role', {}, async () => (await db.query(
      'select read_transaction_receipt($1,$2,$3) as allowed', [owner, household, added.receipt_id],
    )).rows[0].allowed), true);
    await asRole(db, 'service_role', {}, () => db.query('select mark_transaction_receipt_for_removal($1,$2)', [owner, added.receipt_id]));
    await asRole(db, 'authenticated', { sub: owner, aal: 'aal2', session_id: session }, async () => {
      assert.deepEqual((await portableReceipts()).map((row) => row.id), [id]);
    });
    await asRole(db, 'service_role', {}, () => assert.rejects(
      db.query('select finish_transaction_receipt_removal($1)', [added.receipt_id]), /still exists/,
    ));
    assert.deepEqual(await reserveGallery(owner), { receipt_id: added.receipt_id, phase: 'deleting' });
    await db.query("delete from storage.objects where bucket_id = 'transaction-receipts' and name = $1", [added.receipt_id]);
    await asRole(db, 'service_role', {}, () => db.query('select finish_transaction_receipt_removal($1)', [added.receipt_id]));
    await assert.rejects(reserveGallery(owner), { code: 'MTR01', message: /no longer available/ });
    assert.deepEqual((await db.query('select receipt_id, sha256 from receipt_upload_requests where request_id=$1', [receiptRequest])).rows,
      [{ receipt_id: null, sha256: null }]);
    assert.deepEqual((await db.query('select id from transaction_receipts')).rows, [{ id }]);
    assert.equal(await canRead(owner), true);
    assert.equal(await usage(), '26');
    await assert.rejects(reserveGallery(owner, missingRequest, 1), unavailable);
    for (const reset of [
      'update mintea_receipt_budget.policy set activated = false, lifetime_limit_bytes = null, used_bytes = 0',
      'update mintea_receipt_budget.policy set used_bytes = 0',
      'delete from mintea_receipt_budget.policy',
      'truncate mintea_receipt_budget.policy',
    ]) {
      await assert.rejects(db.exec(reset), { code: '23514', message: /allowance cannot be reset|allowance policy cannot be removed/ });
    }

    // A trusted account-ownership change must not expose the old receipt or
    // prevent the successor from attaching their own separate receipt.
    await db.query('update accounts set owner_user_id = $1 where id = $2', [member, account]);
    assert.equal(await canRead(owner), false);
    assert.equal(await canRead(member), false);
    await asRole(db, 'authenticated', { sub: owner, aal: 'aal2', session_id: session }, async () => {
      assert.deepEqual(await portableReceipts(), []);
    });
    await assert.rejects(reserve(member), unavailable);
    await setLimit(51);
    const { rows: [{ id: successorReceipt }] } = await reserve(member);
    assert.equal(await usage(), '51');
    assert.notEqual(successorReceipt, id);
    await asRole(db, 'service_role', {}, async () => {
      await db.query('select mark_transaction_receipt_for_removal($1, $2)', [member, successorReceipt]);
      await db.query('select finish_transaction_receipt_removal($1)', [successorReceipt]);
    });
    await db.query('update accounts set owner_user_id = $1 where id = $2', [owner, account]);
    await db.query('update transactions set deleted_at = now() where id = $1', [transaction]);
    assert.equal(await canRead(owner), false);
    await db.query('update transactions set deleted_at = null where id = $1', [transaction]);
    assert.equal(await canRead(owner), true);
    await assert.rejects(db.query('delete from transactions where id = $1', [transaction]), /foreign key constraint/);

    // Retry after an uncertain activation must preserve a committed upload.
    await asRole(db, 'service_role', {}, async () => {
      assert.deepEqual((await db.query(
        'select mark_transaction_receipt_for_removal($1, $2, true) as marked', [owner, id],
      )).rows, [{ marked: false }]);
    });

    await asRole(db, 'authenticated', { sub: owner, aal: 'aal2', session_id: session }, () =>
      db.query("update accounts set visibility = 'private' where id = $1", [account]));
    await db.query('delete from household_members where user_id = $1', [member]);
    await db.query('delete from profiles where id = $1', [member]);
    await asRole(db, 'service_role', {}, async () => {
      await db.query("select prepare_reviewed_account_deletion($1, review_account_deletion($1)->>'reviewRevision')", [owner]);
      assert.deepEqual((await db.query('select prepare_receipt_account_cleanup($1) as id', [owner])).rows, [{ id }]);
      await assert.rejects(db.query('select finish_account_deletion($1)', [owner]), /foreign key constraint/);
      await assert.rejects(db.query('select finish_transaction_receipt_removal($1)', [id]), /still exists/);
    });
    await setLimit(51 + 51 * 26);
    await db.query(`insert into transaction_receipts (transaction_id,household_id,owner_user_id,content_type,size_bytes,legacy_primary)
      select $1,$2,$3,'image/png',26,false from generate_series(1,51)`, [transaction, household, owner]);
    assert.equal(await usage(), '1377');
    // Simulate the Storage API's successful removal of the object.
    await db.query("delete from storage.objects where bucket_id = 'transaction-receipts' and name = $1", [id]);
    await assert.rejects(writeObject(), /no active reservation/);
    const lateReceipt = await asRole(db, 'service_role', {}, async () => {
      await db.query('select finish_transaction_receipt_removal($1)', [id]);
      const first = (await db.query('select prepare_gallery_account_cleanup($1) as id', [owner])).rows;
      assert.equal(first.length, 50);
      await db.query('select finish_gallery_account_cleanup($1,$2)', [owner, first.map((row) => row.id)]);
      const rest = (await db.query('select prepare_gallery_account_cleanup($1) as id', [owner])).rows;
      assert.equal(rest.length, 1);
      await db.query('select finish_gallery_account_cleanup($1,$2)', [owner, rest.map((row) => row.id)]);
      return rest[0].id;
    });
    // A late object write for a reservation whose metadata was just cleared
    // cannot recreate an object between gallery cleanup and final deletion.
    await assert.rejects(db.query("insert into storage.objects values ('transaction-receipts', $1)", [lateReceipt]),
      /no active reservation/);
    await asRole(db, 'service_role', {}, () => db.query('select finish_account_deletion($1)', [owner]));
    assert.deepEqual((await db.query('select id from transaction_receipts')).rows, []);
    assert.deepEqual((await db.query('select id from households where id = $1', [household])).rows, []);
    await assert.rejects(writeObject(), /no active reservation/);
    assert.equal(await usage(), '1377');
    // The auth deletion that follows household cleanup removes the upload tombstone.
    await db.query('delete from auth.users where id=$1', [owner]);
    assert.deepEqual((await db.query('select request_id from receipt_upload_requests where owner_user_id=$1', [owner])).rows, []);
  } finally {
    await db.close();
  }
});
