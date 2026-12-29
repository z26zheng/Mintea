import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { calculateReceiptItemSplit } from '../packages/core/src/domain/splits.ts';

const dir = new URL('../supabase/migrations/', import.meta.url);
const id = (n) => 'd8260000-0000-4000-8000-' + String(n).padStart(12, '0');
const [owner, member, home, otherHome, cash, card, shared, source, category, group, otherCategory, otherGroup, tag, otherTag, peer] =
  Array.from({ length: 15 }, (_, index) => id(index + 1));
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

async function scenario(run, { priorShare = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; grant usage on schema auth to anon, authenticated; "
      + "create table auth.mfa_factors (user_id uuid not null, status text not null); "
      + "create table auth.sessions (id uuid primary key, user_id uuid not null, aal text); "
      + "create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'); "
      + "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;");
    const paths = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
    const hold = paths.indexOf('20261228085600_hold_new_family_access.sql');
    assert.ok(hold > 0);
    for (const path of paths.slice(0, hold)) {
      let sql = await readFile(new URL(path, dir), 'utf8');
      if (path === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await db.exec('alter table auth.users disable trigger on_auth_user_created');
    await db.query("insert into auth.users (id,email) values ($1,'owner@example.test'),($2,'member@example.test')", [owner, member]);
    await db.query("insert into households (id,name) values ($1,'Main'),($2,'Outside')", [home, otherHome]);
    await db.query("insert into profiles (id,household_id) values ($1,$3),($2,$3)", [owner, member, home]);
    await db.query("insert into household_members (user_id,household_id,role) values ($1,$3,'owner'),($2,$3,'member')", [owner, member, home]);
    await db.query("insert into accounts (id,household_id,owner_user_id,name,type,is_manual,visibility) values "
      + "($1,$4,$5,'Cash','depository',true,'private'),($2,$4,$5,'Card','credit',true,'private'),($3,$4,$5,'Shared','depository',false,'family')",
    [cash, card, shared, home, owner]);
    await db.query("insert into category_groups (id,household_id,name,type) values ($1,$3,'Food','expense'),($2,$4,'Outside','expense')", [group, otherGroup, home, otherHome]);
    await db.query("insert into categories (id,household_id,group_id,name) values ($1,$3,$5,'Dining'),($2,$4,$6,'Outside')",
      [category, otherCategory, home, otherHome, group, otherGroup]);
    await db.query("insert into tags (id,household_id,name) values ($1,$3,'Travel'),($2,$4,'Outside')", [tag, otherTag, home, otherHome]);
    await db.query("insert into transactions (id,household_id,account_id,plaid_transaction_id,date,amount_cents,description,original_description) values "
      + "($1,$3,$4,'synthetic-bank-1','2025-12-19',-300,'BANK RAW','BANK RAW'),"
      + "($2,$3,$5,null,'2025-12-19',300,'Incoming leg','Incoming leg')", [source, peer, home, shared, cash]);
    const deferred = paths.slice(hold);
    async function upgrade() {
      await db.exec('alter table auth.users enable trigger on_auth_user_created');
      for (const path of deferred) await db.exec(await readFile(new URL(path, dir), 'utf8'));
      deferred.length = 0;
    }
    if (!priorShare) await upgrade();
    await run(db, upgrade);
    assert.equal(deferred.length, 0);
  } finally {
    await db.close();
  }
}

async function asUser(db, user, operation) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  await db.exec('set role authenticated');
  try { return await operation(); } finally { await db.exec('reset role'); }
}

const record = async (db, tx = source) => (await rows(db, 'select *, updated_at::text as version from transactions where id = $1', [tx]))[0];
const context = async (db, tx = source) => (await rows(db,
  'select tag_ids,rule_id,rule_updated_at::text,rule_enabled,counterpart_updated_at::text,manually_recorded_pair from transaction_editor_context($1)', [tx]))[0];
const save = async (db, baseline, review, patch, unlink = false) => (await rows(db,
  'select * from save_transaction_edit($1,$2,$3,$4,$5,$6)',
  [baseline.id, baseline.version ?? baseline.updated_at, patch, review.tag_ids, review.counterpart_updated_at, unlink]))[0];

test('the editor snapshot reads current dependencies without exposing a private counterpart or bypassing MFA', () => scenario(async (db) => {
  const snapshot = (entry = source) => rows(db, 'select * from read_transaction_edit_snapshot($1)', [entry]);
  await db.exec('set role anon');
  await assert.rejects(snapshot(), /permission denied/);
  await db.exec('reset role');

  await asUser(db, owner, async () => {
    const [opening] = await snapshot();
    await rows(db, 'select set_transaction_tags($1,$2)', [source, [tag]]);
    const [withTag] = await snapshot();
    assert.equal(withTag.transaction.id, source);
    assert.notEqual(withTag.transaction.updated_at, opening.transaction.updated_at);
    assert.deepEqual(withTag.context.tag_ids, [tag]);
    await assert.rejects(save(db, opening.transaction, opening.context, { tag_ids: [] }), { code: '40001' });
    await rows(db, 'select link_transfer_pair($1,$2)', [source, peer]);
    const [ownerPair] = await snapshot();
    assert.equal(ownerPair.transaction.transfer_pair_id, peer);
    assert.ok(ownerPair.context.counterpart_updated_at);
  });
  await asUser(db, member, async () => {
    const [sharedEntry] = await snapshot();
    assert.equal(sharedEntry.context.counterpart_updated_at, null);
    assert.equal(sharedEntry.context.manually_recorded_pair, false);
    assert.deepEqual(await snapshot(peer), []);
  });
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => assert.deepEqual(await snapshot(), []));
  const [session] = await rows(db, "insert into auth.sessions (id,user_id,aal) values (gen_random_uuid(),$1,'aal2') returning id", [owner]);
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: owner, aal: 'aal2', session_id: session.id })]);
  await asUser(db, owner, async () => assert.equal((await snapshot()).length, 1));
}));

test('private category suggestions learn only from fresh, independent owner corrections and recheck on save', () => scenario(async (db, upgrade) => {
  const [merchant, target, first, second, third, fourth, old, similar, alternate, session, foreign] =
    Array.from({ length: 11 }, (_, index) => id(index + 80));
  await db.query('insert into merchants (id,household_id,account_id,name) values ($1,$2,$3,$4)',
    [merchant, home, cash, 'Example Grocery']);
  await db.query('insert into categories (id,household_id,group_id,name) values ($1,$2,$3,$4)',
    [alternate, home, group, 'Other food']);

  async function purchase(tx, daysAgo, bankText = 'EXAMPLE GROCERY') {
    await db.query(`insert into transactions (id,household_id,account_id,merchant_id,plaid_transaction_id,
      date,amount_cents,description,original_description,category_id,needs_review)
      values ($1,$2,$3,$4,$1::uuid::text,current_date-$5::integer,-700,'Purchase',$6,$7,true)`,
    [tx, home, cash, merchant, daysAgo, bankText, alternate]);
  }
  await purchase(target, 1, ' Example  Grocery ');
  await purchase(first, 9);
  await purchase(second, 25);
  await purchase(third, 47);
  await purchase(fourth, 65);
  await purchase(old, 121);
  await purchase(similar, 11, 'EXAMPLE GROCERY STORE');
  const suggest = (baseline) => rows(db, 'select * from transaction_category_suggestion($1,$2)',
    [baseline.id, baseline.version]);
  const changeCategory = async (entry, category_id, extra = {}) =>
    save(db, await record(db, entry), await context(db, entry), { category_id, ...extra });

  // Provider values and pre-existing overrides alone do not prove a correction.
  await db.query('update transactions set category_id=$1, category_overridden=true where id=$2', [category, fourth]);
  await db.query('update transactions set category_id=$1 where id=$2', [category, similar]);
  const opening = await record(db, target);
  await db.exec('set role anon');
  await assert.rejects(suggest(opening), /permission denied/);
  await db.exec('reset role');
  await asUser(db, owner, async () => {
    await assert.rejects(rows(db, 'select * from transaction_category_corrections'), /permission denied/);
    await assert.rejects(rows(db, "select * from save_transaction_edit_internal($1,$2,'{}')", [target, opening.version]),
      /permission denied/);
    assert.deepEqual(await suggest(opening), []);
    await changeCategory(first, category);
    await changeCategory(second, category);
    await changeCategory(old, category);
    assert.deepEqual(await suggest(opening), []);
    await changeCategory(third, category);
    assert.deepEqual(await suggest(opening), [{ category_id: category, correction_count: 3 }]);
    assert.equal((await record(db, target)).category_id, alternate);
    assert.deepEqual(await suggest({ ...opening, version: '2020-01-01T00:00:00Z' }), []);
  });

  await asUser(db, member, async () => assert.deepEqual(await suggest(opening), []));
  await db.query("insert into auth.users (id,email) values ($1, 'outside@example.test')", [foreign]);
  await db.query('insert into profiles (id,household_id) values ($1,$2)', [foreign, otherHome]);
  await db.query("insert into household_members (user_id,household_id,role) values ($1,$2,'owner')", [foreign, otherHome]);
  await asUser(db, foreign, async () => assert.deepEqual(await suggest(opening), []));
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => assert.deepEqual(await suggest(opening), []));
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal2')", [session, owner]);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: owner, aal: 'aal2', session_id: session })]);
  await asUser(db, owner, async () => assert.equal((await suggest(opening)).length, 1));
  await db.exec('delete from auth.mfa_factors; reset request.jwt.claims');

  await asUser(db, owner, () => db.query("update accounts set visibility='family' where id=$1", [cash]));
  await upgrade();
  await asUser(db, owner, async () => assert.deepEqual(await suggest(opening), []));
  await asUser(db, member, async () => {
    assert.deepEqual(await suggest(opening), []);
    await changeCategory(fourth, alternate);
  });
  await asUser(db, owner, () => db.query("update accounts set visibility='private' where id=$1", [cash]));
  await assert.rejects(asUser(db, owner, () => db.query("update accounts set visibility='family' where id=$1", [cash])),
    { code: '42501', message: /sharing is paused/ });

  await asUser(db, owner, async () => {
    assert.deepEqual(await suggest(opening), [{ category_id: category, correction_count: 3 }]);
    // A deliberate clear is conflicting evidence. Undoes do not train.
    const clear = await changeCategory(fourth, null);
    assert.deepEqual(await suggest(opening), []);
    await save(db, clear.transaction, clear.context, { category_id: alternate, category_overridden: true });
    assert.deepEqual(await suggest(opening), [{ category_id: category, correction_count: 3 }]);
  });

  await db.query("update transactions set is_hidden=true where id=$1", [second]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await suggest(opening), []);
    await assert.rejects(save(db, opening, await context(db, target), { category_id: category, category_suggestion_count: 3 }),
      /category suggestion changed/);
    assert.equal((await record(db, target)).category_id, alternate);
  });
  await db.query('update transactions set is_hidden=false where id=$1', [second]);
  // The stale revision does not become valid again after a row is restored.
  await asUser(db, owner, async () => {
    assert.deepEqual(await suggest(opening), []);
    await changeCategory(fourth, category);
    assert.deepEqual(await suggest(opening), [{ category_id: category, correction_count: 3 }]);
    const editor = await context(db, target);
    await assert.rejects(save(db, opening, editor, { category_id: category, category_suggestion_count: 4 }),
      /category suggestion changed/);
    await assert.rejects(save(db, opening, editor, { category_id: category, category_suggestion_count: 3, amount_cents: -900 }),
      /Choose the category again/);
    const result = await save(db, opening, editor, { category_id: category, category_suggestion_count: 3 });
    assert.equal(result.transaction.category_id, category);
    assert.equal(result.transaction.category_overridden, true);
    assert.equal(result.transaction.needs_review, true);
    assert.deepEqual(await suggest(await record(db, target)), []);
  });
  const ineligible = id(95);
  await purchase(ineligible, 2);
  const checkIneligible = async () => asUser(db, owner, async () => {
    assert.deepEqual(await suggest(await record(db, ineligible)), []);
  });
  await asUser(db, owner, async () => assert.equal((await suggest(await record(db, ineligible))).length, 1));
  await db.query("update category_groups set type='income' where id=$1", [group]);
  await checkIneligible();
  await db.query("update category_groups set type='expense' where id=$1", [group]);
  await asUser(db, owner, () => rows(db, 'select * from save_transaction_rule($1,null,$2,false)', [ineligible, category]));
  await checkIneligible();
  await db.query('delete from transaction_rules where account_id=$1', [cash]);
  await db.query("update transactions set original_description='EXAMPLE GROCERY STORE' where id=$1", [ineligible]);
  await checkIneligible();
  await db.query("update transactions set original_description='EXAMPLE GROCERY', currency='CAD' where id=$1", [ineligible]);
  await checkIneligible();
  await db.query("update transactions set currency='USD', is_pending=true where id=$1", [ineligible]);
  await checkIneligible();
  await db.query(`update transactions set is_pending=false, plaid_category='{"primary":"LOAN_PAYMENTS"}' where id=$1`, [ineligible]);
  await checkIneligible();
  await db.query(`update transactions set is_pending=false, plaid_category='{"primary":"TRANSFER_OUT"}' where id=$1`, [ineligible]);
  await checkIneligible();
  await db.query('update transactions set plaid_category=null, is_hidden=true where id=$1', [ineligible]);
  await checkIneligible();
  await db.query('update transactions set is_hidden=false, category_overridden=true where id=$1', [ineligible]);
  await checkIneligible();
  await db.query('update transactions set category_overridden=false, merchant_id=null where id=$1', [ineligible]);
  await checkIneligible();

  await db.query('update transactions set merchant_id=$1, amount_cents=700 where id=$2', [merchant, ineligible]);
  await checkIneligible();
  await db.query('update transactions set amount_cents=-700 where id=$1', [ineligible]);
  await asUser(db, owner, async () => {
    const original = await record(db, ineligible);
    assert.deepEqual(await suggest(original), [{ category_id: category, correction_count: 3 }]);
    const parts = [
      { amount_cents: -300, category_id: category },
      { amount_cents: -400, category_id: alternate },
    ];
    const allocations = await rows(db, 'select id from save_transaction_split_edit($1,$2,$3::jsonb,$4::jsonb)',
      [ineligible, original.version, '[]', JSON.stringify(parts)]);
    assert.equal(allocations.length, 2);
    assert.deepEqual(await suggest(await record(db, ineligible)), []);
    for (const { id: child } of allocations) assert.deepEqual(await suggest(await record(db, child)), []);
  });
  const olderTarget = id(96);
  await purchase(olderTarget, 2, 'Older comparison');
  for (const [row, days] of [[id(97), 47], [id(98), 53], [id(99), 72]]) {
    await purchase(row, days, 'Older comparison');
    await asUser(db, owner, () => changeCategory(row, category));
  }
  await asUser(db, owner, async () => assert.deepEqual(await suggest(await record(db, olderTarget)), []));
  assert.deepEqual(await rows(db, 'select transaction_id from transaction_category_corrections where transaction_id = $1', [target]), []);
  assert.deepEqual(await rows(db, 'select id from transaction_rules'), []);
}, { priorShare: true }));

test('reviewed receipt allocations use existing shared split permissions and preserve the original transaction', () => scenario(async (db) => {
  await asUser(db, owner, async () => {
    await save(db, await record(db), await context(db), { notes: 'Keep this memo', amount_cents: -327, tag_ids: [tag] });
  });

  await asUser(db, member, async () => {
    const before = await record(db);
    const original = await context(db);
    const plan = calculateReceiptItemSplit(before.amount_cents, [
      { amountCents: 150, categoryId: category }, { amountCents: 150, categoryId: null },
    ]);
    const parts = plan.parts.map(({ amountCents, categoryId }) => ({ amount_cents: amountCents, category_id: categoryId }));
    const splitEdit = (version, children, parts) => rows(db, 'select * from save_transaction_split_edit($1,$2,$3::jsonb,$4::jsonb)',
      [source, version, JSON.stringify(children), JSON.stringify(parts)]);

    await assert.rejects(splitEdit('2025-01-01T00:00:00Z', [], parts), /original transaction changed/i);
    const saved = await splitEdit(before.version, [], parts);
    assert.deepEqual(saved.map(({ amount_cents, category_id }) => ({ amount_cents, category_id })), parts);
    assert.deepEqual(saved.map(({ description }) => description), [before.description, before.description]);
    const after = await record(db);
    assert.deepEqual([after.amount_cents, after.description, after.notes, after.merchant_id, after.has_splits],
      [before.amount_cents, before.description, before.notes, before.merchant_id, true]);
    assert.deepEqual((await context(db)).tag_ids, original.tag_ids);

    await rows(db, "update transactions set notes = 'Added later' where id = $1", [saved[0].id]);
    const refreshed = await rows(db, 'select id, updated_at::text from transactions where parent_id = $1', [source]);
    const stale = refreshed.map((child) => child.id === saved[0].id ? { ...child, updated_at: '2025-01-01T00:00:00Z' } : child);
    await assert.rejects(splitEdit(after.version, stale, []), /split changed while you were editing/i);
    assert.equal((await record(db, saved[0].id)).notes, 'Added later');
    await splitEdit(after.version, refreshed, []);
    const restored = await record(db);
    assert.equal(restored.has_splits, false);
    assert.equal(restored.amount_cents, before.amount_cents);
    assert.equal(restored.notes, before.notes);
    assert.deepEqual((await context(db)).tag_ids, original.tag_ids);
  });
}));

test('one save atomically commits metadata, new merchant, tags and rule without replacing bank text', () => scenario(async (db) => {
  await asUser(db, owner, async () => {
    const before = await record(db);
    const review = await context(db);
    const patch = { description: 'Lunch', notes: 'Work visit', merchant_name: 'Cafe Example',
      tag_ids: [otherTag], new_tag_names: ['Reimburse'], category_id: category,
      rule: { action: 'enable', expected_id: null, expected_updated_at: null } };
    await assert.rejects(save(db, before, review, patch), /Unknown tag/);
    assert.equal((await record(db)).description, 'BANK RAW');
    assert.deepEqual(await rows(db, "select id from merchants where name = 'Cafe Example'"), []);
    assert.deepEqual(await rows(db, "select id from tags where name = 'Reimburse'"), []);
    assert.deepEqual(await rows(db, 'select id from transaction_rules'), []);
    await assert.rejects(save(db, before, review, {
      notes: 'Late failure', tag_ids: [tag], new_tag_names: ['Reimburse'], rule: patch.rule,
    }), /Choose a merchant or category/);
    assert.deepEqual((await context(db)).tag_ids, []);
    assert.deepEqual(await rows(db, "select id from tags where name = 'Reimburse'"), []);

    const result = await save(db, before, review, { ...patch, tag_ids: [tag] });
    assert.equal(result.transaction.description, 'Lunch');
    assert.equal(result.transaction.original_description, 'BANK RAW');
    assert.ok(result.transaction.merchant_id);
    assert.ok(result.context.tag_ids.includes(tag));
    assert.equal(result.context.tag_ids.length, 2);
    assert.equal(result.context.rule_enabled, true);
    await assert.rejects(save(db, before, review, { description: 'Stale' }), /changed while you were editing/);
    assert.equal((await record(db)).description, 'Lunch');
  });
}));

test('tag and rule revisions reject stale changes, and edits remain household scoped', () => scenario(async (db) => {
  await asUser(db, member, async () => {
    const baseline = await record(db);
    const review = await context(db);
    assert.equal(await context(db, peer), undefined);
    await assert.rejects(save(db, { id: peer, version: baseline.version }, review, { description: 'Private' }), /Transaction not found/);
    await assert.rejects(save(db, baseline, review, { category_id: otherCategory }), /category available/);
    await rows(db, 'select set_transaction_tags($1,$2)', [source, [tag]]);
    await assert.rejects(save(db, baseline, review, { tag_ids: [] }), /transaction changed/);
    const currentRow = await record(db);
    await assert.rejects(save(db, currentRow, review, { tag_ids: [] }), /Tags changed/);
    await rows(db, 'select * from save_transaction_rule($1,null,$2,false)', [source, category]);
    await assert.rejects(save(db, currentRow, review, {
      rule: { action: 'enable', expected_id: null, expected_updated_at: null }, notes: 'Do not save',
    }), /automation rule changed/);
    assert.equal((await record(db)).notes, null);
    const fresh = await context(db);
    const current = await save(db, currentRow, fresh, { amount_cents: 87, needs_review: true });
    assert.equal(current.transaction.amount_overridden, true);
    assert.equal(current.transaction.amount_cents, 87);
    assert.equal(current.transaction.needs_review, true);
    const undo = await save(db, current.transaction, current.context, {
      amount_cents: baseline.amount_cents, amount_overridden: baseline.amount_overridden, needs_review: baseline.needs_review,
    });
    assert.equal(undo.transaction.amount_cents, -300);
    assert.equal(undo.transaction.amount_overridden, false);
  });
}));

test('recorded manual transfers stay paired; one-side edits require unlink confirmation', () => scenario(async (db) => {
  await asUser(db, owner, async () => {
    const [captured] = await rows(db, "select * from capture_manual_transaction($1,'test-transfer-for-edit','transfer',$2,'USD','2025-12-19',1000,'Transfer',null,null,'{}',$3)", [home, cash, card]);
    const previous = await record(db, captured.transaction_id);
    const review = await context(db, previous.id);
    assert.equal(review.manually_recorded_pair, true);
    const result = await save(db, previous, review, { date: '2025-12-20', amount_cents: -1205 });
    assert.equal(result.transaction.transfer_pair_id, captured.counterpart_id);
    const opposite = await record(db, captured.counterpart_id);
    assert.equal(opposite.transfer_pair_id, previous.id);
    assert.equal(opposite.amount_cents, 1205);
    assert.equal(opposite.date.toISOString().slice(0, 10), '2025-12-20');

    await rows(db, 'select link_transfer_pair($1,$2)', [source, peer]);
    const imported = await record(db);
    const importedReview = await context(db);
    assert.equal(importedReview.manually_recorded_pair, false);
    await assert.rejects(save(db, imported, importedReview, { amount_cents: -301 }), /Confirm unlinking/);
    const unlinked = await save(db, imported, importedReview, { amount_cents: -301 }, true);
    assert.equal(unlinked.transaction.transfer_pair_id, null);
    assert.equal((await record(db, peer)).transfer_pair_id, null);
    await rows(db, 'update transactions set amount_cents = -300 where id = $1', [source]);
    await rows(db, 'select link_transfer_pair($1,$2)', [source, peer]);
  });
  await asUser(db, member, async () => {
    const baseline = await record(db);
    const [visible] = await rows(db, 'select * from save_transaction_edit($1,$2,$3)', [source, baseline.version, { notes: 'Reviewed' }]);
    assert.equal(visible.transaction.transfer_pair_id, peer);
    assert.equal(visible.context.counterpart_updated_at, null);
    await rows(db, 'select unlink_transfer_pair($1)', [source]);
  });
  assert.equal((await record(db, peer)).transfer_pair_id, null);
}));

test('split edits retain child annotations and reject stale allocation or transaction edits', () => scenario(async (db) => {
  await asUser(db, owner, async () => {
    const [part] = await rows(db, 'select * from replace_transaction_splits($1,$2::jsonb)',
      [source, JSON.stringify([{ amount_cents: -200, category_id: category }, { amount_cents: -100 }])]);
    const first = await record(db, part.id);
    await save(db, first, await context(db, first.id), { notes: 'Receipt ID', tag_ids: [tag] });
    const parent = await record(db);
    const review = await context(db);
    await assert.rejects(save(db, parent, review, { amount_cents: -301 }), /Remove the split/);
    await assert.rejects(save(db, await record(db, part.id), await context(db, part.id), { date: '2025-12-20' }), /original transaction/);

    const versions = await rows(db, 'select id, updated_at::text from transactions where parent_id = $1', [source]);
    const allocations = [{ id: part.id, amount_cents: -225, category_id: category }, { amount_cents: -75 }];
    const [kept] = await rows(db, 'select * from save_transaction_split_edit($1,$2,$3::jsonb,$4::jsonb)',
      [source, parent.version, JSON.stringify(versions), JSON.stringify(allocations)]);
    assert.equal(kept.amount_cents, -225);
    assert.equal(kept.notes, 'Receipt ID');
    assert.deepEqual((await context(db, kept.id)).tag_ids, [tag]);
    await assert.rejects(rows(db, 'select * from save_transaction_split_edit($1,$2,$3::jsonb,$4::jsonb)',
      [source, parent.version, JSON.stringify(versions), '[]']), /changed/);
  });
}));
