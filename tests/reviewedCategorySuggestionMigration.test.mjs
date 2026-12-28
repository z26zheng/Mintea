import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const signupHold = '20261228085500_review_new_account_eligibility.sql';
const familyHold = '20261228085600_hold_new_family_access.sql';
const id = (number) => 'da7e0000-0000-4000-8000-' + String(number).padStart(12, '0');
const [
  owner, peer, outside, household, otherHousehold, account, otherAccount, merchant, otherMerchant,
  group, category, alternate, first, second, third, fourth, target, legacy, manual, crossAccount, undoOnly,
] = Array.from({ length: 21 }, (_, index) => id(index + 1));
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

async function prepareDatabase(db) {
  await db.exec(
    'create role anon; create role authenticated; create role service_role bypassrls; '
    + 'create schema auth; grant usage on schema auth to anon, authenticated; '
    + 'create table auth.mfa_factors (user_id uuid not null, status text not null); '
    + 'create table auth.sessions (id uuid primary key, user_id uuid not null, aal text); '
    + "create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'); "
    + "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;",
  );
  const files = (await readdir(migrations)).filter((path) => path.endsWith('.sql')).sort();
  for (const file of files.filter((path) => path < signupHold)) {
    let sql = await readFile(new URL(file, migrations), 'utf8');
    if (file === '20260727000100_initial_schema.sql') {
      sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    await db.exec(sql);
  }
  await db.exec('alter table auth.users disable trigger on_auth_user_created');
  await db.query("insert into auth.users (id,email) values ($1,'owner@example.test'),($2,'peer@example.test'),($3,'outside@example.test')",
    [owner, peer, outside]);
  await db.exec('alter table auth.users enable trigger on_auth_user_created');
  await db.query("insert into households (id,name) values ($1,'Home'),($2,'Outside')", [household, otherHousehold]);
  await db.query('insert into profiles (id,household_id) values ($1,$4),($2,$4),($3,$5)',
    [owner, peer, outside, household, otherHousehold]);
  await db.query("insert into household_members (user_id,household_id,role) values ($1,$4,'owner'),($2,$4,'member'),($3,$5,'owner'),($1,$5,'member')",
    [owner, peer, outside, household, otherHousehold]);
  await db.query("insert into accounts (id,household_id,owner_user_id,name,type,is_manual,visibility) values "
    + "($1,$3,$4,'Card','credit',true,'private'),($2,$3,$4,'Other card','credit',true,'private')",
  [account, otherAccount, household, owner]);
  await db.query("insert into public.merchants (id,household_id,account_id,name) values ($1,$3,$4,'Grocer'),($2,$3,$5,'Grocer')",
    [merchant, otherMerchant, household, account, otherAccount]);
  await db.query("insert into category_groups (id,household_id,name,type) values ($1,$2,'Everyday','expense')", [group, household]);
  await db.query("insert into categories (id,household_id,group_id,name) values ($1,$3,$4,'Groceries'),($2,$3,$4,'Other expense')",
    [category, alternate, household, group]);
  await db.query(
    'insert into transactions (id,household_id,account_id,merchant_id,plaid_transaction_id,date,amount_cents,description,'
    + 'original_description,category_id,needs_review) '
    + 'select entry.id, $3, case when entry.id = $7 then $8::uuid else $4::uuid end, '
    + 'case when entry.id = $7 then $9::uuid else $5::uuid end, '
    + "case when entry.id <> $10 then entry.id::text end, current_date - entry.position::integer, -700, 'Purchase', "
    + "case when entry.id = $6 then '  SAMPLE  GROCER  ' else 'Sample Grocer' end, $2, true "
    + 'from unnest($1::uuid[]) with ordinality as entry(id, position)',
    [[first, second, third, fourth, target, legacy, manual, crossAccount, undoOnly],
      alternate, household, account, merchant, target, crossAccount, otherAccount, otherMerchant, manual],
  );
  for (const file of files.filter((path) => path >= signupHold && path < familyHold)) {
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
  return files.filter((path) => path >= familyHold);
}

async function editSnapshot(db, transactionId) {
  return (await rows(db, 'select * from read_reviewed_transaction_edit_snapshot($1)', [transactionId]))[0];
}

function save(db, { transaction, context }, patch, undo = false) {
  return rows(db, 'select * from save_reviewed_transaction_edit($1,$2,$3,$4,$5,$6,false,$7)', [
    transaction.id, transaction.updated_at, context.audience_stamp, context.tag_ids, patch, context.counterpart_updated_at, undo,
  ]);
}

function suggestion(db, { transaction }) {
  return rows(db, 'select * from read_reviewed_category_suggestion($1,$2)', [transaction.id, transaction.updated_at]);
}

function acceptPatch(review) {
  return {
    category_id: review.category_id, category_suggestion_count: review.correction_count,
    category_suggestion_stamp: review.review_stamp,
  };
}

test('reviewed purchase suggestions bind private scope, exact corrections, and category details', async (t) => {
  const db = new PGlite();
  try {
    const launchMigrations = await prepareDatabase(db);
    let opening = await asReader(db, owner, async () => {
      for (const transactionId of [first, second, third]) {
        await save(db, await editSnapshot(db, transactionId), { category_id: category });
      }
      return editSnapshot(db, target);
    });
    const read = () => asReader(db, owner, () => suggestion(db, opening));
    const apply = (review) => asReader(db, owner, () => save(db, opening, acceptPatch(review)));

    await t.test('returns only the reviewed category and rejects unauthorized scope', async () => {
      const [review] = await read();
      const [storedCategory] = await rows(db, 'select updated_at from categories where id = $1', [category]);
      assert.deepEqual(review, {
        category_id: category, correction_count: 3, review_stamp: review.review_stamp, source: 'plaid',
        category_name: 'Groceries', category_updated_at: storedCategory.updated_at,
      });
      assert.match(review.review_stamp, /^[a-f0-9]{64}$/);
      for (const role of ['anon', 'service_role']) {
        await db.exec('set role ' + role);
        try {
          await assert.rejects(suggestion(db, opening), { code: '42501' });
        } finally {
          await db.exec('reset role');
        }
      }
      for (const reader of [peer, outside]) {
        await asReader(db, reader, async () => assert.deepEqual(await suggestion(db, opening), []));
      }
      await asReader(db, owner, async () => {
        await assert.rejects(rows(db, 'select * from private_purchase_category_suggestion($1,$2)',
          [target, opening.transaction.updated_at]), { code: '42501' });
        for (const transactionId of [manual, crossAccount]) {
          assert.deepEqual(await suggestion(db, await editSnapshot(db, transactionId)), []);
        }
      });
      await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
      assert.deepEqual(await read(), []);
      await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);

      await db.query('update profiles set household_id = $2 where id = $1', [owner, otherHousehold]);
      assert.deepEqual(await read(), []);
      await assert.rejects(apply(review), { code: '40001' });
      await db.query('update profiles set household_id = $2 where id = $1', [owner, household]);

      // Capture an audience change from before the hold, then try the old review on the release schema.
      await db.query("update accounts set visibility = 'family' where id = $1", [account]);
      await db.exec('reset request.jwt.claim.sub');
      for (const file of launchMigrations) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
      assert.deepEqual(await read(), []);
      await assert.rejects(apply(review), { code: '40001' });
      await db.query("update accounts set visibility = 'private' where id = $1", [account]);
      await assert.rejects(db.query("update accounts set visibility = 'family' where id = $1", [account]),
        { code: '42501', message: /sharing is paused/i });
      assert.notEqual((await read())[0].review_stamp, review.review_stamp);
      await assert.rejects(apply(review), { code: '40001' });

      const [beforeMembershipChange] = await read();
      await db.query('update household_members set membership_token = gen_random_uuid() where user_id = $1 and household_id = $2',
        [owner, household]);
      assert.notEqual((await read())[0].review_stamp, beforeMembershipChange.review_stamp);
      await assert.rejects(apply(beforeMembershipChange), { code: '40001' });
      opening = await asReader(db, owner, () => editSnapshot(db, target));
    });

    await t.test('rejects same-count evidence replacement and category edits', async () => {
      const [oldEvidence] = await read();
      await db.query("update transactions set notes = 'Revision changed' where id = $1", [first]);
      await asReader(db, owner, async () => save(db, await editSnapshot(db, fourth), { category_id: category }));
      const [newEvidence] = await read();
      assert.equal(newEvidence.correction_count, oldEvidence.correction_count);
      assert.equal(newEvidence.category_id, oldEvidence.category_id);
      assert.notEqual(newEvidence.review_stamp, oldEvidence.review_stamp);
      await assert.rejects(apply(oldEvidence), { code: '40001', message: /category suggestion changed/ });

      await db.query("update categories set name = 'Food shopping' where id = $1", [category]);
      await assert.rejects(apply(newEvidence), { code: '40001', message: /category suggestion changed/ });
      const [renamed] = await read();
      assert.equal(renamed.category_name, 'Food shopping');
      assert.notDeepEqual(renamed.category_updated_at, newEvidence.category_updated_at);

      await db.query("update category_groups set name = 'Daily purchases' where id = $1", [group]);
      const [groupChanged] = await read();
      assert.deepEqual(groupChanged.category_updated_at, renamed.category_updated_at);
      assert.notEqual(groupChanged.review_stamp, renamed.review_stamp);
      await assert.rejects(apply(renamed), { code: '40001', message: /category suggestion changed/ });
      assert.equal((await rows(db, 'select category_id from transactions where id = $1', [target]))[0].category_id, alternate);
    });

    await t.test('a reviewed group removal preserves categories and requires fresh suggestion consent', async () => {
      const destination = id(22);
      await db.query("insert into category_groups (id,household_id,name,type) values ($1,$2,'Other purchases','expense')",
        [destination, household]);
      const [before] = await read();
      const remove = () => rows(db, 'select delete_reviewed_category_group($1,$2,$3,$4,$5) as moved',
        [group, destination, 'Daily purchases', 'expense', 2]);
      await asReader(db, outside, () => assert.rejects(remove(), /Group not found/));
      assert.deepEqual(await asReader(db, owner, remove), [{ moved: 2 }]);
      assert.deepEqual(await rows(db, 'select group_id from categories where id = $1', [category]), [{ group_id: destination }]);
      assert.equal((await rows(db, 'select category_id from transactions where id = $1', [target]))[0].category_id, alternate);
      await assert.rejects(apply(before), { code: '40001', message: /category suggestion changed/ });
      const [after] = await read();
      assert.equal(after.category_id, before.category_id);
      assert.equal(after.correction_count, before.correction_count);
      assert.notEqual(after.review_stamp, before.review_stamp);
    });

    await t.test('saves only the reviewed category and does not train on acceptance or Undo', async () => {
      const [review] = await read();
      const patch = acceptPatch(review);
      await asReader(db, owner, async () => {
        await assert.rejects(save(db, opening, { ...patch, category_suggestion_stamp: 'invalid' }), { code: '22023' });
        await assert.rejects(save(db, opening, { ...patch, category_suggestion_count: 4 }), { code: '40001' });
        await assert.rejects(save(db, opening, { ...patch, category_id: alternate }), { code: '40001' });
        await assert.rejects(save(db, opening, patch, true), { code: '22023' });
        const [saved] = await save(db, opening, patch);
        assert.equal(saved.transaction.category_id, category);
        assert.equal(saved.transaction.category_overridden, true);
        assert.equal(saved.transaction.needs_review, true);
        assert.equal(saved.transaction.amount_cents, opening.transaction.amount_cents);
        await assert.rejects(save(db, opening, patch), { code: '40001' });
        const [restored] = await save(db, saved, { category_id: alternate, category_overridden: false }, true);
        assert.equal(restored.transaction.category_id, alternate);
        assert.equal(restored.transaction.category_overridden, false);

        const oldClient = await editSnapshot(db, legacy);
        const [previous] = await rows(db, 'select * from transaction_category_suggestion($1,$2)', [legacy, oldClient.transaction.updated_at]);
        assert.deepEqual(previous, { category_id: category, correction_count: 3 });
        const [oldSave] = await save(db, oldClient, { category_id: category, category_suggestion_count: 3 });
        assert.equal(oldSave.transaction.category_id, category);

        const [undoSave] = await save(db, await editSnapshot(db, undoOnly), { category_id: category }, true);
        assert.equal(undoSave.transaction.category_overridden, true);
      });
      assert.deepEqual(await rows(db, 'select transaction_id from transaction_category_corrections where transaction_id = any($1::uuid[])',
        [[target, legacy, undoOnly]]), []);
    });
  } finally {
    await db.close();
  }
});
