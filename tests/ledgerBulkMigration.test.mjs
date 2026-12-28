import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

import { ledgerBulkUndo } from '../packages/core/src/domain/transactionList.ts';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const owner = '35000000-0000-4000-8000-000000000001';
const outsider = '35000000-0000-4000-8000-000000000002';

async function asUser(db, userId, callback, sessionId) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: userId, aal: 'aal1', session_id: sessionId })]);
  await db.exec('set role authenticated');
  try {
    return await callback();
  } finally {
    await db.exec('reset role; reset request.jwt.claims');
  }
}

async function initializeLedger(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role authenticator;
    create role service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    alter default privileges in schema public grant all on tables to service_role;
    alter default privileges in schema public grant execute on functions to service_role;
    create table auth.users (
      id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb
    );
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
    create function auth.uid() returns uuid language sql stable as
    $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  `);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
    let sql = await readFile(new URL(file, migrations), 'utf8');
    if (file === '20260727000100_initial_schema.sql') {
      sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    await db.exec(sql);
  }

  await db.exec(fictionalEnrollment);
  await db.query("insert into auth.users (id, email) values ($1, 'ledger@example.test'), ($2, 'other@example.test')", [owner, outsider]);
}

test('atomic ledger edits skip stale data and preserve splits and matched transfers', async () => {
  const db = new PGlite();
  try {
    await initializeLedger(db);
    const { rows: [{ household_id: household }] } = await db.query('select household_id from profiles where id = $1', [owner]);
    const { rows: [{ id: account }] } = await db.query(`
      insert into accounts (household_id, owner_user_id, name, type)
      values ($1, $2, 'Checking', 'depository') returning id
    `, [household, owner]);

    const { rows: [{ id: destination }] } = await db.query(`
      insert into accounts (household_id, owner_user_id, name, type)
      values ($1, $2, 'Savings', 'depository') returning id
    `, [household, owner]);

    async function transaction(name, { pending = false, parentId = null, amount = -100, accountId = account } = {}) {
      const result = await db.query(`
        insert into transactions (household_id, account_id, date, amount_cents, description, is_pending, parent_id, needs_review)
        values ($1, $2, '2026-12-17', $3, $4, $5, $6, false) returning id
      `, [household, accountId, amount, name, pending, parentId]);
      return result.rows[0].id;
    }
    async function revisions(ids) {
      return (await db.query('select id, updated_at::text from transactions where id = any($1)', [ids])).rows;
    }
    async function apply(action, rows, expectedHidden = false, referenceId = null, userId = owner) {
      return asUser(db, userId, async () => (await db.query(
        'select apply_ledger_bulk_action($1, $2, $3, $4) as result',
        [action, JSON.stringify(rows), expectedHidden, referenceId],
      )).rows[0].result);
    }

    const eligible = await transaction('Eligible');
    const stale = await transaction('Changed since selection');
    const pending = await transaction('Pending', { pending: true });
    const split = await transaction('Split');
    const child = await transaction('Split part', { parentId: split });
    const transfer = await transaction('Outgoing transfer');
    const pair = await transaction('Incoming transfer', { amount: 100, accountId: destination });
    await db.query('update transactions set transfer_pair_id = case when id = $1 then $2 else $1 end where id in ($1, $2)',
      [transfer, pair]);

    const hideRows = await revisions([eligible, stale, pending, split, transfer]);
    await db.query("update transactions set notes = 'Changed concurrently' where id = $1", [stale]);
    const hidden = await apply('hide', hideRows);
    assert.deepEqual(hidden.changed.map((row) => row.id), [eligible]);
    assert.deepEqual({ stale: hidden.stale, unsupported: hidden.unsupported, unchanged: hidden.unchanged },
      { stale: 1, unsupported: 3, unchanged: 0 });
    assert.deepEqual((await db.query('select id from transactions where is_hidden')).rows, [{ id: eligible }]);
    assert.equal((await db.query('select count(*) as count from transactions where transfer_pair_id is not null')).rows[0].count, 2);
    assert.equal((await db.query('select has_splits from transactions where id = $1', [split])).rows[0].has_splits, true);
    assert.equal((await db.query('select is_hidden from transactions where id = $1', [child])).rows[0].is_hidden, false);

    const undo = ledgerBulkUndo({ action: 'hide', rows: hideRows, expectedHidden: false }, hidden);
    const undone = await apply(undo.action, undo.rows, undo.expectedHidden);
    assert.deepEqual(undone.changed.map((row) => row.id), [eligible]);
    assert.equal((await db.query('select is_hidden from transactions where id = $1', [eligible])).rows[0].is_hidden, false);

    const reviewRows = await revisions([eligible, transfer, child]);
    const firstUnreviewed = await apply('unreview', reviewRows);
    assert.deepEqual(firstUnreviewed.changed.map(({ id }) => id), [eligible]);
    assert.equal(firstUnreviewed.unsupported, 2);
    assert.equal(firstUnreviewed.changed[0].previous_review_overridden, false);
    assert.deepEqual((await db.query('select needs_review from transactions where id = $1', [split])).rows, [{ needs_review: false }]);
    const reviewUndo = ledgerBulkUndo({ action: 'unreview', rows: reviewRows, expectedHidden: false }, firstUnreviewed);
    await apply(reviewUndo.action, reviewUndo.rows, reviewUndo.expectedHidden);
    assert.deepEqual((await db.query('select needs_review, review_overridden from transactions where id = $1', [eligible])).rows,
      [{ needs_review: false, review_overridden: false }]);

    const unreviewed = await apply('unreview', await revisions([eligible, transfer]));
    assert.equal(unreviewed.changed.length, 1);
    assert.equal(unreviewed.unsupported, 1);
    assert.equal((await db.query('select needs_review from transactions where id = $1', [eligible])).rows[0].needs_review, true);
    await db.query("update transactions set notes = 'A later edit' where id = $1", [eligible]);
    const staleUndo = await apply('review', unreviewed.changed);
    assert.equal(staleUndo.stale, 1);
    assert.equal(staleUndo.changed.length, 0);

    const { rows: [{ id: tag }] } = await db.query("insert into tags (household_id, name) values ($1, 'Fixture') returning id", [household]);
    await db.query('insert into transaction_tags (household_id, transaction_id, tag_id) values ($1, $2, $3), ($1, $4, $3)',
      [household, eligible, tag, pair]);
    const untagRows = await revisions([eligible, stale]);
    const removedTag = await apply('untag', untagRows, false, tag);
    assert.deepEqual(removedTag.changed.map((row) => row.id), [eligible]);
    assert.equal(removedTag.unchanged, 1);
    assert.deepEqual((await db.query('select transaction_id from transaction_tags where tag_id = $1', [tag])).rows,
      [{ transaction_id: pair }]);

    const undoTagRemoval = ledgerBulkUndo({ action: 'untag', rows: untagRows, expectedHidden: false, referenceId: tag }, removedTag);
    const reattached = await apply(undoTagRemoval.action, undoTagRemoval.rows, undoTagRemoval.expectedHidden, undoTagRemoval.referenceId);
    assert.equal(reattached.changed.length, 1);
    assert.deepEqual((await db.query('select transaction_id from transaction_tags where tag_id=$1 and transaction_id=$2', [tag, stale])).rows, []);
    await asUser(db, owner, async () => {
      await db.query("select set_transaction_tags($1,'{}')", [eligible]);
      await db.query('select set_transaction_tags($1,$2)', [eligible, [tag]]);
    });
    const staleTagSelection = await apply('untag', reattached.changed, false, tag);
    assert.deepEqual(staleTagSelection, { changed: [], stale: 1, unsupported: 0, unchanged: 0 });
    assert.equal((await db.query('select tag_id from transaction_tags where transaction_id=$1', [eligible])).rows[0].tag_id, tag);
    const { rows: [{ id: shortLivedTag }] } = await db.query("insert into tags (household_id,name) values ($1,'Removed tag') returning id", [household]);
    const addedTagRows = await revisions([eligible]);
    const addedTag = await apply('tag', addedTagRows, false, shortLivedTag);
    const undoDeletedTag = ledgerBulkUndo({ action: 'tag', rows: addedTagRows, expectedHidden: false, referenceId: shortLivedTag }, addedTag);
    await db.query('delete from tags where id=$1', [shortLivedTag]);
    await assert.rejects(apply(undoDeletedTag.action, undoDeletedTag.rows, undoDeletedTag.expectedHidden, undoDeletedTag.referenceId), { code: '22023' });

    const inaccessible = await apply('review', await revisions([eligible]), false, null, outsider);
    assert.deepEqual(inaccessible, { changed: [], stale: 1, unsupported: 0, unchanged: 0 });

    async function merchantChange(rows, { userId = owner, accountId = account, clear = false, merchantId = null, name = null } = {}) {
      return asUser(db, userId, async () => (await db.query(
        'select apply_ledger_merchant_change($1, $2, $3, $4, $5) as result',
        [accountId, JSON.stringify(rows), clear, merchantId, name],
      )).rows[0].result);
    }
    async function undoMerchant(id, userId = owner) {
      return asUser(db, userId, async () => (await db.query(
        'select undo_ledger_merchant_change($1) as restored', [id],
      )).rows[0].restored);
    }
    function expectMerchantChanges({ changed, unchanged, undo_id }, expectedChanged, expectedUnchanged = 0) {
      assert.deepEqual({ changed, unchanged }, { changed: expectedChanged, unchanged: expectedUnchanged });
      assert.match(undo_id, /^[\da-f-]{36}$/);
      return undo_id;
    }
    async function merchantState(id) {
      return (await db.query('select merchant_id, merchant_overridden from transactions where id = $1', [id])).rows[0];
    }
    const { rows: [{ id: otherMerchant }] } = await db.query(`
      insert into merchants (household_id, account_id, name) values ($1, $2, 'Private destination merchant') returning id
    `, [household, destination]);
    const mixed = await revisions([eligible, pair]);
    await assert.rejects(merchantChange(mixed, { name: 'Mixed scope' }), /selection changed or is unavailable/i);
    await assert.rejects(merchantChange(await revisions([eligible]), { merchantId: otherMerchant }), /merchant from this account/i);
    await assert.rejects(merchantChange(await revisions([eligible]), { name: 'x'.repeat(81) }), /up to 80 characters/i);
    await assert.rejects(merchantChange(await revisions([eligible]), { userId: outsider, name: 'Inaccessible' }), /selection changed or is unavailable/i);
    await assert.rejects(merchantChange(await revisions([eligible, split, transfer]), { name: 'Unsupported rows' }), /selection changed or is unavailable/i);

    const merchantPreview = await revisions([eligible, pending]);
    await db.query("update transactions set notes = 'Pending note saved' where id = $1", [pending]);
    await assert.rejects(merchantChange(merchantPreview, { name: 'Rollback merchant' }), /selection changed or is unavailable/i);
    assert.deepEqual((await db.query('select id from merchants where account_id = $1', [account])).rows, []);
    assert.deepEqual((await db.query('select merchant_id from transactions where id = $1', [eligible])).rows, [{ merchant_id: null }]);

    const absentMerchant = await revisions([pending]);
    assert.deepEqual(await merchantChange(absentMerchant, { clear: true }), { changed: 0, unchanged: 1, undo_id: null });
    assert.deepEqual(await revisions([pending]), absentMerchant);
    assert.deepEqual((await db.query('select merchant_overridden from transactions where id = $1', [pending])).rows,
      [{ merchant_overridden: false }]);

    const ledgerFields = 'id, amount_cents, description, original_description, is_pending, needs_review, review_overridden, category_id, notes';
    const { rows: [{ id: bankMerchant }] } = await db.query(`
      insert into merchants (household_id, account_id, name) values ($1, $2, 'Bank merchant') returning id
    `, [household, account]);
    await db.query('update transactions set merchant_id = $1 where id = $2', [bankMerchant, eligible]);
    await db.query('update transactions set merchant_overridden = true where id = $1', [pending]);
    const beforeMerchant = (await db.query(`select ${ledgerFields} from transactions where id = any($1) order by id`, [[eligible, pending]])).rows;
    const firstUndo = expectMerchantChanges(await merchantChange(await revisions([eligible, pending]), { name: '  Local   Coffee  ' }), 2);
    const { rows: [localMerchant] } = await db.query("select id, account_id from merchants where name = 'Local Coffee'");
    assert.equal(localMerchant.account_id, account);
    assert.deepEqual((await db.query(`select ${ledgerFields} from transactions where id = any($1) order by id`, [[eligible, pending]])).rows, beforeMerchant);
    assert.deepEqual((await db.query('select merchant_id, merchant_overridden from transactions where id = any($1)', [[eligible, pending]])).rows,
      Array.from({ length: 2 }, () => ({ merchant_id: localMerchant.id, merchant_overridden: true })));

    assert.deepEqual(await merchantChange(await revisions([eligible, pending]), { merchantId: localMerchant.id }),
      { changed: 0, unchanged: 2, undo_id: null });
    await assert.rejects(undoMerchant(firstUndo, outsider), /can no longer be undone/i);
    await assert.rejects(asUser(db, owner, () => db.query('select * from ledger_merchant_undos')), /permission denied/i);
    assert.equal(await undoMerchant(firstUndo), 2);
    assert.deepEqual(await merchantState(eligible), { merchant_id: bankMerchant, merchant_overridden: false });
    assert.deepEqual(await merchantState(pending), { merchant_id: null, merchant_overridden: true });
    const undoneRevisions = await revisions([eligible, pending]);
    assert.equal(await undoMerchant(firstUndo), 2);
    assert.deepEqual(await revisions([eligible, pending]), undoneRevisions);

    const conflictedUndo = expectMerchantChanges(await merchantChange(await revisions([eligible, pending]), { merchantId: localMerchant.id }), 2);
    await assert.rejects(undoMerchant(firstUndo), /can no longer be undone/i);
    await db.query("update transactions set notes = 'Updated after the batch' where id = $1", [pending]);
    await assert.rejects(undoMerchant(conflictedUndo), /batch was not undone/i);
    assert.deepEqual(await merchantState(eligible), { merchant_id: localMerchant.id, merchant_overridden: true });
    assert.deepEqual(await merchantState(pending), { merchant_id: localMerchant.id, merchant_overridden: true });

    const clearUndo = expectMerchantChanges(await merchantChange(await revisions([pending]), { clear: true }), 1);
    assert.deepEqual((await db.query('select merchant_id, merchant_overridden from transactions where id = $1', [pending])).rows,
      [{ merchant_id: null, merchant_overridden: true }]);

    // Sharing the destination ledger permits edits there, while the other account's merchant stays unavailable.
    const invitation = await asUser(db, owner, async () => (await db.query("select token from create_family_invitation('other@example.test')")).rows[0]);
    await asUser(db, outsider, () => db.query('select * from accept_family_invitation($1)', [invitation.token]));
    await asUser(db, owner, () => db.query("update accounts set visibility = 'family' where id = $1", [account]));
    await assert.rejects(merchantChange(await revisions([eligible]), { userId: outsider, merchantId: otherMerchant }), /merchant from this account/i);
    await assert.rejects(merchantChange(await revisions([eligible]), { userId: outsider, merchantId: bankMerchant }), /merchant from this account/i);
    const sharedUndo = expectMerchantChanges(await merchantChange(await revisions([eligible]), { userId: outsider, name: 'Shared account merchant' }), 1);
    assert.deepEqual(await asUser(db, outsider, async () => (await db.query('select id from merchants where id = $1', [localMerchant.id])).rows), []);
    await assert.rejects(undoMerchant(sharedUndo), /can no longer be undone/i);
    await asUser(db, owner, () => db.query("update accounts set visibility = 'private' where id = $1", [account]));
    await assert.rejects(undoMerchant(sharedUndo, outsider), /can no longer be undone/i);
    await asUser(db, owner, () => db.query("update accounts set visibility = 'family' where id = $1", [account]));
    assert.equal(await undoMerchant(sharedUndo, outsider), 1);
    assert.deepEqual(await merchantState(eligible), { merchant_id: localMerchant.id, merchant_overridden: true });

    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [owner]);
    const lowAssurance = await apply('review', await revisions([eligible]));
    assert.deepEqual(lowAssurance, { changed: [], stale: 1, unsupported: 0, unchanged: 0 });
    await assert.rejects(merchantChange(await revisions([eligible]), { clear: true }), /verify your authenticator/i);
    await assert.rejects(undoMerchant(clearUndo), /verify your authenticator/i);
    assert.equal((await db.query('select needs_review from transactions where id = $1', [eligible])).rows[0].needs_review, true);
  } finally {
    await db.close();
  }
});

test('reviewed bulk undo restores tag automation and Family review assignment state', async () => {
  const db = new PGlite();
  try {
    await initializeLedger(db);
    const { rows: permissions } = await db.query(`
      select role_name,
        has_table_privilege(role_name, 'public.ledger_bulk_undos', 'SELECT,INSERT,UPDATE,DELETE') as receipts,
        has_function_privilege(role_name, 'public.lock_ledger_bulk_scope()', 'EXECUTE') as internal_scope,
        has_function_privilege(role_name, 'public.lock_ledger_bulk_accounts(uuid,uuid[])', 'EXECUTE') as internal_accounts,
        has_function_privilege(role_name, 'public.apply_reversible_ledger_bulk_action(text,jsonb,boolean,uuid)', 'EXECUTE') as apply,
        has_function_privilege(role_name, 'public.undo_ledger_bulk_change(uuid)', 'EXECUTE') as undo
      from unnest(array['anon','authenticated','service_role']) role_name order by role_name
    `);
    assert.deepEqual(permissions, [
      { role_name: 'anon', receipts: false, internal_scope: false, internal_accounts: false, apply: false, undo: false },
      { role_name: 'authenticated', receipts: false, internal_scope: false, internal_accounts: false, apply: true, undo: true },
      { role_name: 'service_role', receipts: false, internal_scope: false, internal_accounts: false, apply: false, undo: false },
    ]);
    const { rows: [{ household_id: household }] } = await db.query('select household_id from profiles where id = $1', [owner]);
    const { rows: [{ id: account }] } = await db.query(`
      insert into accounts (household_id,owner_user_id,name,type,visibility)
      values ($1,$2,'Family checking','depository','family') returning id
    `, [household, owner]);
    const { rows: [invite] } = await asUser(db, owner, () => db.query("select token from create_family_invitation('other@example.test')"));
    await asUser(db, outsider, () => db.query('select * from accept_family_invitation($1)', [invite.token]));

    const { rows: transactions } = await db.query(`
      insert into transactions (household_id,account_id,date,amount_cents,description,needs_review)
      select $1,$2,'2026-12-17',-100,name,true from unnest($3::text[]) name returning id
    `, [household, account, ['No prior tag choice', 'Already tagged', 'Previously suppressed']]);
    const [fresh, attached, suppressed] = transactions.map(({ id }) => id);
    const { rows: [{ id: tag }] } = await db.query("insert into tags (household_id,name) values ($1,'Work') returning id", [household]);
    const { rows: [{ id: anotherTag }] } = await db.query("insert into tags (household_id,name) values ($1,'Other') returning id", [household]);
    await db.query(`
      insert into transaction_tags (household_id,transaction_id,tag_id)
      values ($1,$2,$3),($1,$4,$3),($1,$5,$6)
    `, [household, attached, tag, suppressed, fresh, anotherTag]);
    await db.query('delete from transaction_tags where (transaction_id,tag_id) in (($1,$2),($3,$4))',
      [suppressed, tag, fresh, anotherTag]);

    const revisions = async (ids) => (await db.query('select id,updated_at::text from transactions where id = any($1)', [ids])).rows;
    const apply = async (action, ids, { user = owner, tagId = null, hidden = false } = {}) => {
      const rows = await revisions(ids);
      return asUser(db, user, async () => (await db.query(
        'select apply_reversible_ledger_bulk_action($1,$2,$3,$4) as result',
        [action, JSON.stringify(rows), hidden, tagId],
      )).rows[0].result);
    };
    const undo = (id, user = owner) => asUser(db, user, async () => (await db.query(
      'select undo_ledger_bulk_change($1) as result', [id],
    )).rows[0].result);
    const tagNeeded = async (entry, tagId) => (await db.query(
      'select transaction_rule_tag_needed($1,$2) as needed', [entry, tagId],
    )).rows[0].needed;
    const assignment = async (entry) => (await db.query(
      'select reviewer_user_id from family_transaction_review_assignments where transaction_id = $1', [entry],
    )).rows[0]?.reviewer_user_id;
    const reviewState = async (entry) => (await db.query(
      'select needs_review,review_overridden from transactions where id = $1', [entry],
    )).rows[0];

    const tagged = await apply('tag', [fresh, attached, suppressed], { tagId: tag });
    assert.ok(tagged.undo_id);
    assert.equal(tagged.unchanged, 1);
    assert.deepEqual(new Set(tagged.changed.map(({ id }) => id)), new Set([fresh, suppressed]));
    await assert.rejects(undo(tagged.undo_id, outsider), { code: '40001' });
    await assert.rejects(asUser(db, owner, () => db.query('select * from ledger_bulk_undos')), /permission denied/);
    const undoneTags = await undo(tagged.undo_id);
    assert.deepEqual(new Set(undoneTags.changed.map(({ id }) => id)), new Set([fresh, suppressed]));
    assert.equal(await tagNeeded(fresh, tag), true);
    assert.equal(await tagNeeded(suppressed, tag), false);
    assert.equal(await tagNeeded(fresh, anotherTag), false);
    assert.deepEqual((await db.query('select transaction_id from transaction_tags where tag_id = $1', [tag])).rows,
      [{ transaction_id: attached }]);
    const tagRevisions = await revisions([fresh, suppressed]);
    assert.deepEqual(await undo(tagged.undo_id), undoneTags);
    assert.deepEqual(await revisions([fresh, suppressed]), tagRevisions);

    const untagged = await apply('untag', [attached], { tagId: tag });
    await db.query("update tags set name = 'Renamed work' where id = $1", [tag]);
    assert.equal((await undo(untagged.undo_id)).changed.length, 1);
    assert.deepEqual((await db.query('select transaction_id from transaction_tags where tag_id = $1', [tag])).rows,
      [{ transaction_id: attached }]);
    const { rows: [{ id: removedTag }] } = await db.query("insert into tags (household_id,name) values ($1,'Replaceable') returning id", [household]);
    await asUser(db, owner, () => db.query('select set_transaction_tags($1,$2)', [attached, [tag, removedTag]]));
    const pendingTagUndo = await apply('untag', [attached], { tagId: removedTag });
    assert.ok(pendingTagUndo.undo_id);
    await db.query('delete from tags where id=$1', [removedTag]);
    const { rows: [{ id: recreatedTag }] } = await db.query("insert into tags (household_id,name) values ($1,'Replaceable') returning id", [household]);
    assert.notEqual(removedTag, recreatedTag);
    await assert.rejects(undo(pendingTagUndo.undo_id), { code: '22023' });
    assert.deepEqual((await db.query('select tag_id from transaction_tags where transaction_id = $1', [attached])).rows,
      [{ tag_id: tag }]);

    const { rows: [{ id: privateCounterparty }] } = await db.query(`
      insert into accounts (household_id,owner_user_id,name,type,visibility)
      values ($1,$2,'Private transfer account','depository','private') returning id
    `, [household, owner]);
    const { rows: [{ id: sharedTransfer }] } = await db.query(`
      insert into transactions (household_id,account_id,date,amount_cents,description)
      values ($1,$2,'2026-12-17',-100,'Shared side of transfer') returning id
    `, [household, account]);
    const { rows: [{ id: privateTransfer }] } = await db.query(`
      insert into transactions (household_id,account_id,date,amount_cents,description)
      values ($1,$2,'2026-12-17',100,'Private side of transfer') returning id
    `, [household, privateCounterparty]);
    await asUser(db, owner, () => db.query('select link_transfer_pair($1,$2)', [sharedTransfer, privateTransfer]));
    const taggedTransfer = await apply('tag', [sharedTransfer], { tagId: tag, user: outsider });
    assert.deepEqual(taggedTransfer.changed.map(({ id }) => id), [sharedTransfer]);
    assert.deepEqual((await undo(taggedTransfer.undo_id, outsider)).changed.map(({ id }) => id), [sharedTransfer]);
    assert.equal((await db.query('select transfer_pair_id from transactions where id = $1', [sharedTransfer])).rows[0].transfer_pair_id, privateTransfer);
    assert.deepEqual((await db.query('select transaction_id from transaction_tags where transaction_id = any($1)', [[sharedTransfer, privateTransfer]])).rows, []);

    await asUser(db, owner, async () => {
      const { rows: [current] } = await db.query(`
        select transaction_updated_at::text, account_updated_at::text, revision, roster
        from get_family_transaction_review_assignment($1)
      `, [fresh]);
      await db.query('select set_family_transaction_review_assignment($1,$2,$3,$4,$5,$6,$7)',
        [fresh, account, current.transaction_updated_at, current.account_updated_at, current.revision, current.roster, outsider]);
      await db.query('select set_transaction_tags($1,$2)', [attached, [tag, anotherTag]]);
    });
    const mixedTag = await apply('tag', [fresh, attached], { tagId: anotherTag });
    assert.equal(mixedTag.unchanged, 1);
    assert.deepEqual(mixedTag.changed.map(({ id }) => id), [fresh]);
    const restoredMixedTag = await undo(mixedTag.undo_id);
    assert.deepEqual(restoredMixedTag.changed.map(({ id }) => id), [fresh]);
    assert.equal(restoredMixedTag.unavailable_reviewers, undefined);
    assert.equal(await assignment(fresh), outsider);
    assert.deepEqual(await reviewState(fresh), { needs_review: true, review_overridden: false });
    assert.equal(await tagNeeded(fresh, anotherTag), false);
    await db.query('delete from tags where id=$1', [anotherTag]);
    const afterTagDeletion = await revisions([fresh, attached]);
    assert.deepEqual(await undo(mixedTag.undo_id), restoredMixedTag);
    assert.deepEqual(await revisions([fresh, attached]), afterTagDeletion);

    const reviewed = await apply('review', [fresh]);
    assert.equal(await assignment(fresh), undefined);
    assert.deepEqual(await reviewState(fresh), { needs_review: false, review_overridden: true });
    const reopened = await undo(reviewed.undo_id);
    assert.equal(reopened.changed.length, 1);
    assert.equal(reopened.unavailable_reviewers, 0);
    assert.equal(await assignment(fresh), outsider);
    assert.deepEqual(await reviewState(fresh), { needs_review: true, review_overridden: false });
    assert.equal((await db.query('select updated_at = $2::timestamptz as current from transactions where id = $1',
      [fresh, reopened.changed[0].updated_at])).rows[0].current, true);

    const hidden = await apply('hide', [fresh]);
    assert.equal(await assignment(fresh), undefined);
    assert.equal((await undo(hidden.undo_id)).changed.length, 1);
    assert.equal(await assignment(fresh), outsider);

    const closedAgain = await apply('review', [fresh]);
    await db.query('update household_members set membership_token = gen_random_uuid() where household_id = $1 and user_id = $2',
      [household, outsider]);
    const reopenedWithoutPriorReviewer = await undo(closedAgain.undo_id);
    assert.equal(reopenedWithoutPriorReviewer.changed.length, 1);
    assert.equal(reopenedWithoutPriorReviewer.unavailable_reviewers, 1);
    assert.equal(await assignment(fresh), undefined);

    const mixedUndo = await apply('tag', [fresh, suppressed], { tagId: tag });
    await asUser(db, outsider, () => db.query("select set_transaction_tags($1,'{}')", [suppressed]));
    const mixedOutcome = await undo(mixedUndo.undo_id);
    assert.deepEqual(mixedOutcome.changed.map(({ id }) => id), [fresh]);
    assert.equal(mixedOutcome.stale, 1);
    assert.equal(await tagNeeded(fresh, tag), true);
    assert.equal(await tagNeeded(suppressed, tag), false);

    const alteredAfterReview = await apply('tag', [fresh], { tagId: tag });
    await db.query("update transactions set notes = 'More recent edit' where id = $1", [fresh]);
    assert.deepEqual(await undo(alteredAfterReview.undo_id), { changed: [], stale: 1, unsupported: 0, unchanged: 0 });
    assert.equal(await tagNeeded(fresh, tag), false);

    await asUser(db, owner, () => db.query("select * from update_family_member_role($1,'owner')", [outsider]));
    const roleScoped = await apply('hide', [fresh], { user: outsider });
    await asUser(db, owner, () => db.query("select * from update_family_member_role($1,'member')", [outsider]));
    assert.deepEqual((await undo(roleScoped.undo_id, outsider)).changed.map(({ id }) => id), [fresh]);

    const shared = await apply('untag', [fresh], { user: outsider, tagId: tag });
    await asUser(db, owner, () => db.query("update accounts set visibility = 'private' where id = $1", [account]));
    await assert.rejects(undo(shared.undo_id, outsider), { code: '40001' });
    assert.deepEqual(await apply('review', [fresh], { user: outsider }), { changed: [], stale: 1, unsupported: 0, unchanged: 0 });
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [owner]);
    await assert.rejects(apply('review', [fresh]), { code: '42501' });
    await assert.rejects(undo(alteredAfterReview.undo_id), { code: '42501' });
  } finally {
    await db.close();
  }
});

test('reversible bulk categories restore the exact prior choices and reject a conflicted batch atomically', async () => {
  const db = new PGlite();
  try {
    await initializeLedger(db);
    const first = async (sql, params = []) => (await db.query(sql, params)).rows[0];
    const { household_id: household } = await first('select household_id from profiles where id = $1', [owner]);
    const { household_id: otherHousehold } = await first('select household_id from profiles where id = $1', [outsider]);
    const foreignCategory = (await first('select id from categories where household_id = $1 limit 1', [otherHousehold])).id;
    const { id: account } = await first(`
      insert into accounts (household_id, owner_user_id, name, type, visibility)
      values ($1,$2,'Shared checking','depository','family') returning id
    `, [household, owner]);
    const { id: privateAccount } = await first(`
      insert into accounts (household_id, owner_user_id, name, type, visibility)
      values ($1,$2,'Private checking','depository','private') returning id
    `, [household, owner]);
    const { id: cadAccount } = await first(`
      insert into accounts (household_id, owner_user_id, name, type, visibility, currency)
      values ($1,$2,'Shared CAD checking','depository','family','CAD') returning id
    `, [household, owner]);
    const { id: group } = await first("select id from category_groups where household_id = $1 and type = 'expense' limit 1", [household]);
    const { id: priorCategory } = await first(
      "insert into categories (household_id, group_id, name) values ($1,$2,'Prior category') returning id", [household, group]);
    const { id: category } = await first(
      "insert into categories (household_id, group_id, name) values ($1,$2,'Batch category') returning id", [household, group]);
    const { token } = await asUser(db, owner, () => first("select token from create_family_invitation('other@example.test')"));
    await asUser(db, outsider, () => db.query('select * from accept_family_invitation($1)', [token]));

    async function record(description, { accountId = account, categoryId = null, override = false, parent = null, currency = 'USD' } = {}) {
      return (await first(`
        insert into transactions (household_id,account_id,date,amount_cents,description,category_id,category_overridden,needs_review,parent_id,currency)
        values ($1,$2,'2026-12-17',-100,$3,$4,$5,true,$6,$7) returning id
      `, [household, accountId, description, categoryId, override, parent, currency])).id;
    }
    const automatic = await record('Automatically categorized', { categoryId: priorCategory });
    const uncategorized = await record('Explicitly uncategorized', { accountId: cadAccount, currency: 'CAD', override: true });
    const unchanged = await record('Already matches', { categoryId: category });
    const original = await record('Split original');
    const allocation = await record('Unselected child', { parent: original, categoryId: category });
    const privateEntry = await record('Private activity', { accountId: privateAccount });
    const legacy = await record('Legacy client');
    const revisions = async (ids) => (await db.query(
      'select id, updated_at::text from transactions where id = any($1) order by id', [ids],
    )).rows;
    const entries = async (ids) => (await db.query(`
      select id, updated_at::text, category_id, category_overridden, needs_review, review_overridden, currency, amount_cents
      from transactions where id = any($1) order by id
    `, [ids])).rows;
    const choice = async (target) => (await first(`
      select c.id, c.name, c.system_key, c.exclude_from_budget, c.group_id, g.name as group_name, g.type as group_type
      from categories c join category_groups g on g.id = c.group_id where c.id = $1`, [target])) ?? { id: target };
    const apply = async (selection, viewer = owner, target = category, requestId = crypto.randomUUID(), sessionId) => {
      const reviewed = typeof target === 'string' ? await choice(target) : target;
      return asUser(db, viewer, async () => (await first(
        'select apply_reviewed_ledger_categories($1,false,$2,$3) as result',
        [JSON.stringify(selection), JSON.stringify(reviewed), requestId],
      )).result, sessionId);
    };
    const check = (id, viewer = owner, sessionId) => asUser(db, viewer, async () => (await first(
      'select check_ledger_category_update($1) as result', [id],
    )).result, sessionId);
    const undo = (id, viewer = owner, sessionId) => asUser(db, viewer, async () => (await first(
      'select undo_ledger_bulk_change($1) as result', [id],
    )).result, sessionId);
    const assignment = async () => await first(
      'select * from family_transaction_review_assignments where transaction_id = $1', [automatic]);
    const attribution = async () => await first(
      'select * from family_transaction_attributions where transaction_id = $1', [automatic]);

    await db.query(`
      insert into family_transaction_review_assignments (transaction_id,household_id,account_id,reviewer_user_id)
      values ($1,$2,$3,$4)
    `, [automatic, household, account, outsider]);
    await db.query(`
      insert into family_transaction_attributions (transaction_id,household_id,account_id,member_user_id)
      values ($1,$2,$3,$4)
    `, [automatic, household, account, outsider]);
    const previousAssignment = await assignment();
    const previousAttribution = await attribution();
    const changedIds = [automatic, uncategorized];
    const unaffected = [unchanged, original, allocation, privateEntry];
    const previous = await entries(changedIds);
    const untouched = await entries(unaffected);
    const input = (await revisions([...changedIds, unchanged, original])).map((row) => ({
      ...row, category_id: category, category_overridden: false, restore_review_overridden: true,
    }));

    const request = crypto.randomUUID();
    const originalSession = crypto.randomUUID();
    const replacementSession = crypto.randomUUID();
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$3,'aal1'),($2,$3,'aal1')",
      [originalSession, replacementSession, owner]);
    const picked = await choice(category);
    await assert.rejects(check(request), { code: '40001' });
    for (const changed of [{ group_type: 'income' }, { name: 'Before the edit' }, { group_name: 'Stale group' },
      { system_key: 'uncategorized' }]) {
      await assert.rejects(apply(input, owner, { ...picked, ...changed }), { code: '22023' });
    }
    await db.query('update categories set exclude_from_budget = not exclude_from_budget where id = $1', [category]);
    await assert.rejects(apply(input, owner, picked), { code: '22023' });
    await db.query('update categories set exclude_from_budget = not exclude_from_budget where id = $1', [category]);
    assert.deepEqual(await entries(changedIds), previous);
    const applied = await apply(input, owner, picked, request, originalSession);
    const afterApply = await entries(changedIds);
    assert.deepEqual(await check(request), applied);
    assert.deepEqual(await check(request, owner, replacementSession), applied);
    assert.deepEqual(await check(request), applied);
    await assert.rejects(check(request, outsider), { code: '40001' });
    await assert.rejects(check(crypto.randomUUID()), { code: '40001' });
    assert.deepEqual(await entries(changedIds), afterApply);
    assert.ok(applied.undo_id);
    assert.deepEqual(applied.changed.map(({ id }) => id), [...changedIds].sort());
    assert.deepEqual({ stale: applied.stale, unsupported: applied.unsupported, unchanged: applied.unchanged },
      { stale: 0, unsupported: 1, unchanged: 1 });
    assert.deepEqual((await entries(changedIds)).map(({ updated_at, ...entry }) => entry), previous.map(({ updated_at, ...entry }) =>
      ({ ...entry, category_id: category, category_overridden: true })));
    assert.deepEqual(await entries(unaffected), untouched);
    assert.deepEqual(await assignment(), previousAssignment);
    assert.deepEqual(await attribution(), previousAttribution);
    await assert.rejects(undo(applied.undo_id, outsider), { code: '40001' });
    await assert.rejects(apply(input), { code: '40001' });
    assert.deepEqual(await apply(await revisions(changedIds)), { changed: [], stale: 0, unsupported: 0, unchanged: 2 });

    const restored = await undo(applied.undo_id, owner, replacementSession);
    await assert.rejects(check(request), { code: '40001' });
    assert.deepEqual(restored.changed.map(({ id }) => id), [...changedIds].sort());
    for (const { id, updated_at } of restored.changed) {
      assert.equal((await first('select updated_at = $2::timestamptz as current from transactions where id = $1', [id, updated_at])).current, true);
    }
    assert.deepEqual((await entries(changedIds)).map(({ updated_at, ...entry }) => entry),
      previous.map(({ updated_at, ...entry }) => entry));
    assert.deepEqual(await assignment(), previousAssignment);
    assert.deepEqual(await attribution(), previousAttribution);
    assert.deepEqual(await entries(unaffected), untouched);
    const afterUndo = await entries(changedIds);
    assert.deepEqual(await undo(applied.undo_id), restored);
    assert.deepEqual(await entries(changedIds), afterUndo);

    const staleInput = await revisions(changedIds);
    await db.query("update transactions set notes = 'Later change' where id = $1", [uncategorized]);
    const beforeConflict = await entries(changedIds);
    assert.deepEqual(await undo(applied.undo_id), restored);
    assert.deepEqual(await entries(changedIds), beforeConflict);
    await assert.rejects(apply(staleInput), { code: '40001' });
    await assert.rejects(apply(await revisions([automatic, privateEntry]), outsider), { code: '40001' });
    await assert.rejects(apply(await revisions(changedIds), owner, foreignCategory), { code: '22023' });
    assert.deepEqual(await entries(changedIds), beforeConflict);
    assert.deepEqual(await entries([privateEntry]), untouched.filter(({ id }) => id === privateEntry));

    const conflictRequest = crypto.randomUUID();
    const conflicted = await apply(await revisions(changedIds), owner, category, conflictRequest);
    await db.query("update transactions set notes = 'Later manual edit' where id = $1", [uncategorized]);
    const afterManualEdit = await entries(changedIds);
    await assert.rejects(check(conflictRequest), { code: '40001' });
    await assert.rejects(undo(conflicted.undo_id), { code: '40001' });
    assert.deepEqual(await entries(changedIds), afterManualEdit);

    await db.query('update transactions set category_id = $1, category_overridden = false where id = $2', [priorCategory, automatic]);
    await db.query('update transactions set category_id = null where id = $1', [uncategorized]);
    const changedCategoryRequest = crypto.randomUUID();
    const missingCategory = await apply(await revisions(changedIds), owner, category, changedCategoryRequest);
    await db.query('update categories set exclude_from_budget = not exclude_from_budget where id = $1', [priorCategory]);
    await assert.rejects(check(changedCategoryRequest), { code: '40001' });
    await assert.rejects(undo(missingCategory.undo_id), { code: '40001' });
    await db.query('delete from categories where id = $1', [priorCategory]);
    const afterRemoval = await entries(changedIds);
    await assert.rejects(undo(missingCategory.undo_id), { code: '40001' });
    assert.deepEqual(await entries(changedIds), afterRemoval);
    await assert.rejects(undo(conflicted.undo_id), { code: '40001' });

    for (const [accountId, reviewedVisibility, changedVisibility] of [
      [account, 'family', 'private'], [privateAccount, 'private', 'family'],
    ]) {
      const affected = await record('Activity in an account changing visibility', { accountId });
      const stable = await record('Activity in an unchanged account', { accountId: cadAccount, currency: 'CAD' });
      const selected = [affected, stable];
      const changeVisibility = (visibility) => asUser(db, owner, () =>
        db.query('update accounts set visibility = $1 where id = $2', [visibility, accountId]));
      const requestId = crypto.randomUUID();
      const applied = await apply(await revisions(selected), owner, category, requestId);
      const receipt = () => first('select restore_rows, result from ledger_bulk_undos where id = $1', [applied.undo_id]);
      const afterApply = await entries(selected);
      const savedReceipt = await receipt();
      assert.deepEqual(savedReceipt.restore_rows.account_visibility, { [accountId]: reviewedVisibility, [cadAccount]: 'family' });

      await changeVisibility(changedVisibility);
      assert.deepEqual(await entries(selected), afterApply);
      const confirmation = await check(requestId).catch((error) => error.code);
      const reversal = await undo(applied.undo_id).catch((error) => error.code);
      assert.deepEqual([confirmation, reversal], ['40001', '40001'], `${reviewedVisibility} to ${changedVisibility}`);
      assert.deepEqual(await entries(selected), afterApply);
      assert.deepEqual(await receipt(), savedReceipt);

      await changeVisibility(reviewedVisibility);
      assert.deepEqual(await check(requestId), applied);
      const restored = await undo(applied.undo_id);
      const afterUndo = await entries(selected);
      const completedReceipt = await receipt();
      assert.deepEqual(completedReceipt.restore_rows, { account_visibility: savedReceipt.restore_rows.account_visibility });
      assert.deepEqual(await undo(applied.undo_id), restored);
      await changeVisibility(changedVisibility);
      await assert.rejects(undo(applied.undo_id), { code: '40001' });
      assert.deepEqual(await entries(selected), afterUndo);
      assert.deepEqual(await receipt(), completedReceipt);
      await changeVisibility(reviewedVisibility);
    }

    const memberReceipt = await apply(await revisions([legacy]), outsider);
    await db.query('update household_members set membership_token = gen_random_uuid() where user_id = $1', [outsider]);
    await assert.rejects(undo(memberReceipt.undo_id, outsider), { code: '40001' });
    await db.query('update transactions set category_id = null where id = $1', [legacy]);
    const shareRequest = crypto.randomUUID();
    const sharedReceipt = await apply(await revisions([legacy]), outsider, category, shareRequest);
    assert.deepEqual(await check(shareRequest, outsider), sharedReceipt);
    await asUser(db, owner, () => db.query("update accounts set visibility = 'private' where id = $1", [account]));
    await assert.rejects(check(shareRequest, outsider), { code: '40001' });
    await assert.rejects(undo(sharedReceipt.undo_id, outsider), { code: '40001' });

    await db.query('update transactions set category_id = null where id = $1', [legacy]);
    const legacySelection = await revisions([legacy]);
    await asUser(db, owner, () => db.query("select apply_ledger_bulk_action('categorize',$1,false,$2)", [
      JSON.stringify(legacySelection), category,
    ]));
    const [legacyResult] = await entries([legacy]);
    assert.equal(legacyResult.category_id, category);
    assert.equal(legacyResult.needs_review, false);
    assert.equal(legacyResult.review_overridden, true);
    await asUser(db, owner, () => assert.rejects(db.query('select * from ledger_bulk_undos'), { code: '42501' }));
    await asUser(db, owner, () => assert.rejects(db.query('select undo_ledger_bulk_change_base($1)', [applied.undo_id]), { code: '42501' }));
    await db.query("insert into auth.mfa_factors values ($1,'verified')", [owner]);
    await assert.rejects(apply(await revisions(changedIds)), { code: '42501' });
    await assert.rejects(undo(missingCategory.undo_id), { code: '42501' });
    await assert.rejects(check(request), { code: '42501' });
  } finally {
    await db.close();
  }
});
