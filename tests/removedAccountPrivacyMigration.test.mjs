import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, card, cash, home, linked, member, outsider, owner, rows, scenario } from './support/household.mjs';

const migration = '20261221050000_hide_removed_account_records.sql';
const version = migration.slice(0, 14);
const bank = '03db0000-0000-4000-8000-000000000101';
const merged = '03db0000-0000-4000-8000-000000000102';

const currentCard = (db, account) => rows(db,
  'select id,name,current_balance_cents,limit_cents,visibility from public.accounts where id=$1', [account]);
const visibleIds = (db, account) => rows(db, 'select id from public.current_visible_account_ids() id where id=$1', [account]);
const balances = (db, account) => rows(db, 'select date::text,balance_cents from public.account_balances where account_id=$1', [account]);
const ledger = (db, account) => rows(db, 'select id,description,amount_cents from public.transactions where account_id=$1', [account]);

async function assertRemovedIsPrivate(db, reader, account) {
  await asUser(db, reader, async () => {
    assert.deepEqual(await currentCard(db, account), []);
    assert.deepEqual(await visibleIds(db, account), []);
    assert.deepEqual(await balances(db, account), []);
    assert.deepEqual(await ledger(db, account), []);
    assert.deepEqual(await rows(db, `update public.accounts set name='New title',
      current_balance_cents=100,limit_cents=25000,deleted_at=null,merged_into_account_id=null
      where id=$1 returning id`, [account]), []);
    assert.deepEqual(await rows(db, 'delete from public.accounts where id=$1 returning id', [account]), []);
    assert.deepEqual(await rows(db, 'update public.account_balances set balance_cents=11 where account_id=$1 returning id', [account]), []);
    assert.deepEqual(await rows(db, "update public.transactions set description='Edited' where account_id=$1 returning id", [account]), []);
    await assert.rejects(rows(db, `insert into public.account_balances (household_id,account_id,date,balance_cents)
      values ($1,$2,'2020-02-28',123)`, [home, account]), { code: '42501' });
  });
}

test('populated upgrades block raw access to removed Family cards and keep recovery owner-only', () => scenario(async (db, upgrade) => {
  const [source] = await asUser(db, owner, () => rows(db,
    "update public.accounts set visibility='family' where id=$1 returning updated_at::text", [card]));
  await asUser(db, owner, () => rows(db,
    'select id from public.save_manual_card_account($1,$2,$3,$4)', [card, source.updated_at, 'CAD', 326_721]));
  const [entry] = await asUser(db, owner, () => rows(db, `insert into public.transactions
    (household_id,account_id,date,description,amount_cents,currency)
    values ($1,$2,'2020-02-29','Fixture purchase',-113,'CAD') returning id`, [home, card]));
  assert.equal((await asUser(db, member, () => currentCard(db, card)))[0].limit_cents, 326_721);
  assert.deepEqual(await asUser(db, outsider, () => currentCard(db, card)), []);

  await asUser(db, owner, async () => {
    const [reviewed] = await rows(db, 'select revision from public.preview_manual_account_removal_v2($1)', [card]);
    await rows(db, 'select public.remove_reviewed_manual_account_v2($1,$2)', [card, reviewed.revision]);
  });

  const [previous] = await asUser(db, member, () => currentCard(db, card));
  assert.equal(previous.current_balance_cents, -28_345);
  assert.equal(previous.limit_cents, 326_721);
  // Prove the old write exposure while preserving the genuine receipt for recovery.
  await db.exec('begin');
  try {
    assert.deepEqual(await asUser(db, member, () =>
      rows(db, "update public.accounts set name='Former Family edit' where id=$1 returning id", [card])), [{ id: card }]);
  } finally {
    await db.exec('rollback');
  }

  await upgrade(async (path) => {
    if (path === migration) {
      assert.deepEqual(await rows(db, 'select public.mintea_release_version() as contract'), [{ contract: version }]);
    }
  });
  for (const reader of [member, owner, outsider]) await assertRemovedIsPrivate(db, reader, card);

  const [item] = await asUser(db, owner, () => rows(db, 'select * from public.recent_manual_account_removals()'));
  assert.ok(item.id);
  assert.equal('limit_cents' in item, false);
  const evidence = () => rows(db, 'select * from public.preview_manual_account_recovery($1)', [item.id]);
  assert.deepEqual(await asUser(db, member, evidence), []);
  const [review] = await asUser(db, owner, evidence);
  assert.equal('limit_cents' in review, false);
  const restore = () => rows(db, 'select public.restore_reviewed_manual_account($1,$2) as account_id', [item.id, review.account_revision]);
  await asUser(db, member, () => assert.rejects(restore(), { code: '42501' }));
  await rows(db, "insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  assert.deepEqual(await asUser(db, owner, evidence), []);
  await asUser(db, owner, () => assert.rejects(restore(), { code: '42501' }));
  await rows(db, 'delete from auth.mfa_factors where user_id=$1', [owner]);

  assert.deepEqual(await asUser(db, owner, restore), [{ account_id: card }]);
  assert.deepEqual(await asUser(db, owner, () => currentCard(db, card)), [{

    id: card, name: 'Card', current_balance_cents: -28_345, limit_cents: 326_721, visibility: 'private',

  }]);
  assert.deepEqual(await asUser(db, owner, () => balances(db, card)), [{ date: '2020-02-29', balance_cents: -26_000 }]);
  assert.deepEqual(await asUser(db, owner, () => ledger(db, card)), [{ ...entry, description: 'Fixture purchase', amount_cents: -113 }]);
  assert.deepEqual(await asUser(db, member, () => currentCard(db, card)), []);
  assert.deepEqual(await asUser(db, member, () => ledger(db, card)), []);
}, { deferFrom: migration }));

test('merged Account sources and connection metadata are private while hidden live history and owner references remain available', () =>
  scenario(async (db, upgrade) => {
    await rows(db, `insert into public.plaid_items (id,household_id,owner_user_id,plaid_item_id,institution_name)
      values ($1,$2,$3,'synthetic-merged-bank','Merged bank')`, [bank, home, owner]);
    await rows(db, `update public.accounts set plaid_item_id=$1,plaid_account_id='merge-only',
      merged_into_account_id=$2 where id=$3`, [bank, cash, linked]);
    await rows(db, `insert into public.accounts
      (id,household_id,owner_user_id,name,type,visibility,currency,is_asset,current_balance_cents,limit_cents,
       deleted_at,merged_into_account_id,merged_at,merged_by_user_id)
      values ($1,$2,$3,'Merged card','credit','family','CAD',false,-2000,40000,now(),$4,now(),$3)`,
    [merged, home, owner, cash]);
    await rows(db, `insert into public.account_balances (household_id,account_id,date,balance_cents)
      values ($1,$2,'2020-02-29',100),($1,$3,'2020-02-29',-2000)`, [home, linked, merged]);
    const [attached] = await rows(db, `insert into public.transactions
      (household_id,account_id,date,description,amount_cents,currency)
      values ($1,$2,'2020-02-29','Retained balance history',-125,'CAD') returning id`, [home, linked]);
    await rows(db, `insert into public.transactions (household_id,account_id,date,description,amount_cents,currency,deleted_at)
      values ($1,$2,'2020-02-29','Archived merge charge',-2000,'CAD',now())`, [home, merged]);
    const [live] = await rows(db, `insert into public.transactions
      (household_id,account_id,date,description,amount_cents,currency)
      values ($1,$2,'2020-02-29','Old live-account history',-450,'CAD') returning id`, [home, cash]);
    await rows(db, 'update public.accounts set is_hidden=true where id=$1', [cash]);
    const connections = () => rows(db, 'select id,institution_name from public.get_visible_bank_connections()');
    assert.deepEqual(await asUser(db, member, connections), [{ id: bank, institution_name: 'Merged bank' }]);
    assert.deepEqual(await asUser(db, member, () => visibleIds(db, linked)), [{ id: linked }]);
    assert.deepEqual(await asUser(db, member, () => ledger(db, linked)), [{ ...attached, description: 'Retained balance history', amount_cents: -125 }]);

    await upgrade();
    for (const reader of [owner, member]) {
      await assertRemovedIsPrivate(db, reader, linked);
      await assertRemovedIsPrivate(db, reader, merged);
    }
    assert.deepEqual(await asUser(db, member, connections), []);
    assert.deepEqual(await asUser(db, owner, connections), [{ id: bank, institution_name: 'Merged bank' }]);
    await asUser(db, member, async () => {
      assert.deepEqual(await visibleIds(db, cash), [{ id: cash }]);
      assert.deepEqual(await currentCard(db, card), []);
      assert.deepEqual(await balances(db, cash), [{ date: '2020-02-29', balance_cents: 500 }]);
      assert.deepEqual(await ledger(db, cash), [{ ...live, description: 'Old live-account history', amount_cents: -450 }]);
      assert.deepEqual(await rows(db, "update public.accounts set name='Updated live account' where id=$1 returning id", [cash]), [{ id: cash }]);
    });

    const readMerge = () => rows(db, `select source_id, source_name, retained_archived_entries::int, retained_balance_dates::int,
      kept_account_id, kept_account_status from public.read_owned_merge_history($1)`, [home]);
    assert.deepEqual(await asUser(db, member, readMerge), []);
    assert.deepEqual(await asUser(db, owner, readMerge), [{
      source_id: merged, source_name: 'Merged card', retained_archived_entries: 1, retained_balance_dates: 1,
      kept_account_id: cash, kept_account_status: 'hidden',
    }]);
    await rows(db, "insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
    await asUser(db, owner, () => assert.rejects(readMerge(), { code: '42501' }));
    assert.deepEqual(await asUser(db, owner, () => currentCard(db, cash)), []);
  }, { deferFrom: migration }));
