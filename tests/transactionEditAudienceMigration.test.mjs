import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { sameTransactionEditorSnapshot } from '../packages/core/src/domain/transactionEditor.ts';

const dir = new URL('../supabase/migrations/', import.meta.url);
const signupHold = '20261228085500_review_new_account_eligibility.sql';
const familyHold = '20261228085600_hold_new_family_access.sql';
const [owner, member, invited, household, checking, savings, expense, linkedOut, linkedIn, tag, otherMerchant] =
  Array.from({ length: 11 }, (_, i) => `dad10000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

async function asReader(db, reader, action) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [reader]);
  await db.exec('set role authenticated');
  try {
    return await action();
  } finally {
    await db.exec('reset role');
  }
}

async function snapshot(db, id = expense) {
  const [result] = await rows(db, 'select * from read_reviewed_transaction_edit_snapshot($1)', [id]);
  return result;
}

async function save(db, { transaction, context }, patch, undo = false) {
  const [result] = await rows(db, 'select * from save_reviewed_transaction_edit($1,$2,$3,$4,$5,$6,false,$7)', [
    transaction.id, transaction.updated_at, context.audience_stamp, context.tag_ids, patch, context.counterpart_updated_at, undo,
  ]);
  return result;
}

async function shareAccount(db, id) {
  await asReader(db, owner, async () => {
    const [review] = await rows(db, 'select audience_key, visibility, updated_at::text from preview_family_account_visibility($1,$2)',
      [household, [id]]);
    await rows(db, 'select * from apply_family_account_visibility($1,$2,$3)', [household, review.audience_key, JSON.stringify([{
      account_id: id, expected_visibility: review.visibility, visibility: 'family', expected_updated_at: review.updated_at,
    }])]);
  });
}

test('reviewed edits bind writes and Undo to the currently authorized transaction audience', async (t) => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      grant usage on schema auth to anon, authenticated;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    `);
    const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
    for (const path of files.filter((file) => file < signupHold)) {
      let sql = await readFile(new URL(path, dir), 'utf8');
      if (path === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await db.exec('alter table auth.users disable trigger on_auth_user_created');
    await db.query("insert into auth.users (id,email) values ($1,'owner@example.test'),($2,'member@example.test'),($3,'invite@example.test')",
      [owner, member, invited]);
    await db.exec('alter table auth.users enable trigger on_auth_user_created');
    await db.query("insert into households (id,name) values ($1,'Synthetic home')", [household]);
    await db.query('insert into profiles (id,household_id) values ($1,$4),($2,$4),($3,$4)', [owner, member, invited, household]);
    await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'owner'),($1,$3,'member')", [household, owner, member]);
    await db.query(`insert into accounts (id,household_id,owner_user_id,name,type,is_manual,visibility) values
      ($1,$3,$4,'Checking','depository',true,'private'),($2,$3,$4,'Savings','depository',true,'private')`,
    [checking, savings, household, owner]);
    await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description,notes) values
      ($1,$4,$5,'2026-12-01',-1000,'Purchase','Previous note'),
      ($2,$4,$5,'2026-12-01',-1000,'Outgoing transfer',null),
      ($3,$4,$6,'2026-12-01',1000,'Incoming transfer',null)`, [expense, linkedOut, linkedIn, household, checking, savings]);
    await db.query("insert into tags (id,household_id,name) values ($1,$2,'Household tag')", [tag, household]);
    await db.query("insert into merchants (id,household_id,account_id,name) values ($1,$2,$3,'Other account merchant')",
      [otherMerchant, household, savings]);
    for (const file of files.filter((path) => path >= signupHold && path < familyHold)) {
      await db.exec(await readFile(new URL(file, dir), 'utf8'));
    }

    await t.test('checks permissions, validates revisions, and returns a usable stamped result', async () => {
      await db.exec('set role anon');
      try {
        await assert.rejects(snapshot(db), { code: '42501' });
      } finally {
        await db.exec('reset role');
      }
      await asReader(db, member, async () => assert.equal(await snapshot(db), undefined));
      await asReader(db, owner, async () => {
        const firstTab = await snapshot(db);
        const secondTab = await snapshot(db);
        assert.match(firstTab.context.audience_stamp, /^[a-f0-9]{64}$/);
        const saved = await save(db, firstTab, { notes: 'First tab' });
        assert.equal(saved.context.audience_stamp, firstTab.context.audience_stamp);
        assert.equal(saved.transaction.notes, 'First tab');
        assert.equal(sameTransactionEditorSnapshot(saved, await snapshot(db)), true);
        await assert.rejects(save(db, secondTab, { description: 'Second tab' }), { code: '40001' });
        assert.equal((await save(db, saved, { notes: 'Previous note' }, true)).transaction.notes, 'Previous note');
        const latest = await snapshot(db);
        await assert.rejects(save(db, { ...latest, context: { ...latest.context, audience_stamp: null } }, { notes: 'Missing review' }),
          { code: '22023' });
      });
    });

    await t.test('rejects stale tag context and Undo whose patch would have side effects', async () => {
      await asReader(db, owner, async () => {
        const beforeTags = await snapshot(db);
        const tagged = await save(db, beforeTags, { tag_ids: [tag] });
        await assert.rejects(save(db, { ...tagged, context: beforeTags.context }, { description: 'Outdated tags' }), { code: '40001' });
        for (const patch of [{ tag_ids: [] }, { is_hidden: true }, { needs_review: true }, { merchant_name: 'Catalog' }, { rule: {} }]) {
          await assert.rejects(save(db, tagged, patch, true), { code: '22023' });
        }
        await assert.rejects(save(db, tagged, { merchant_id: otherMerchant }, true), { code: '40001' });
        assert.deepEqual((await snapshot(db)).context.tag_ids, [tag]);
        // Existing installations can still use the preceding editor RPC.
        const [legacy] = await rows(db, 'select * from save_transaction_edit($1,$2,$3)',
          [expense, tagged.transaction.updated_at, { notes: 'Compatible save' }]);
        assert.equal(legacy.transaction.notes, 'Compatible save');
        const [legacyRead] = await rows(db, 'select * from read_transaction_edit_snapshot($1)', [expense]);
        assert.deepEqual(legacyRead.context, legacy.context);
        assert.equal(legacyRead.context.audience_stamp, undefined);
      });
    });

    await t.test('invalidates the same row revision when an account becomes shared or a Family member joins', async () => {
      const privateReview = await asReader(db, owner, () => snapshot(db));
      await shareAccount(db, checking);
      const familyReview = await asReader(db, owner, () => snapshot(db));
      assert.equal(familyReview.transaction.updated_at, privateReview.transaction.updated_at);
      assert.equal(sameTransactionEditorSnapshot(familyReview, privateReview), false);
      await asReader(db, owner, () => assert.rejects(save(db, privateReview, { notes: 'Previous private note' }, true), { code: '40001' }));
      await asReader(db, member, async () => {
        const memberReview = await snapshot(db);
        assert.notEqual(memberReview.context.audience_stamp, familyReview.context.audience_stamp);
        await assert.rejects(save(db, familyReview, { notes: 'Different editor' }), { code: '40001' });
      });
      await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [household, invited]);
      await asReader(db, owner, async () => {
        const expanded = await snapshot(db);
        assert.equal(expanded.transaction.updated_at, familyReview.transaction.updated_at);
        assert.notEqual(expanded.context.audience_stamp, familyReview.context.audience_stamp);
        await assert.rejects(save(db, familyReview, { notes: 'Audience changed' }), { code: '40001' });
        assert.equal((await save(db, expanded, { notes: 'Reviewed for Family' })).transaction.notes, 'Reviewed for Family');
      });
    });

    await t.test('guards both the current account and the audience of a visible transfer counterpart', async () => {
      await asReader(db, owner, () => rows(db, 'select link_transfer_pair($1,$2)', [linkedOut, linkedIn]));
      const oldPair = await asReader(db, owner, () => snapshot(db, linkedOut));
      await asReader(db, member, async () => assert.equal((await snapshot(db, linkedOut)).context.counterpart_updated_at, null));
      await shareAccount(db, savings);
      // Retain the pre-hold membership and sharing history when checking the old transfer review on the release schema.
      await db.exec('reset request.jwt.claim.sub');
      for (const file of files.filter((path) => path >= familyHold)) {
        await db.exec(await readFile(new URL(file, dir), 'utf8'));
      }
      const newPair = await asReader(db, owner, () => snapshot(db, linkedOut));
      assert.equal(newPair.transaction.updated_at, oldPair.transaction.updated_at);
      assert.equal(newPair.context.counterpart_updated_at, oldPair.context.counterpart_updated_at);
      assert.notEqual(newPair.context.audience_stamp, oldPair.context.audience_stamp);
      await asReader(db, owner, async () => {
        await assert.rejects(save(db, oldPair, { notes: 'Older transfer audience' }), { code: '40001' });
        assert.equal((await save(db, newPair, { notes: 'Current transfer audience' })).transaction.notes, 'Current transfer audience');
      });

      const beforeMove = await asReader(db, owner, () => snapshot(db));
      await db.query('update transactions set account_id = $1 where id = $2', [savings, expense]);
      const afterMove = await asReader(db, owner, () => snapshot(db));
      assert.equal(afterMove.transaction.account_id, savings);
      await asReader(db, owner, () => assert.rejects(save(db, { ...afterMove, context: beforeMove.context },
        { notes: 'Old account review with a fresh row revision' }), { code: '40001' }));
      await asReader(db, owner, () => db.query("update accounts set visibility = 'private' where id = $1", [checking]));
      await assert.rejects(shareAccount(db, checking), { code: '42501', message: /sharing is paused/i });
    });

    await t.test('keeps MFA in force for both the read and write', async () => {
      const reviewed = await asReader(db, owner, () => snapshot(db));
      await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
      await asReader(db, owner, async () => {
        assert.equal(await snapshot(db), undefined);
        assert.equal((await rows(db, 'select transaction_edit_audience_stamp($1) as stamp', [expense]))[0].stamp, null);
        await assert.rejects(save(db, reviewed, { notes: 'No MFA' }), { code: '42501' });
      });
    });
  } finally {
    await db.close();
  }
});
