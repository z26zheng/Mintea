import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, card, cash, home, linked, member, outsider, owner, property, rows, scenario } from './support/household.mjs';

const preview = (db, account = cash, reader = owner) => asUser(db, reader, async () =>
  (await rows(db, 'select * from preview_manual_account_removal($1)', [account]))[0]);
const remove = (db, review, reader = owner, account = cash) => asUser(db, reader, () =>
  rows(db, 'select remove_reviewed_manual_account($1,$2)', [account, review.revision]));
const version = async (db) => (await rows(db, 'select updated_at::text from accounts where id=$1', [cash]))[0].updated_at;
const save = async (db, expected, name, balance) => (await rows(db,
  'select name, updated_at::text, current_balance_cents from save_manual_account($1,$2,$3,$4)', [cash, expected, name, balance],
))[0];
const entry = async (db, account, description, cents, { hidden = false, pending = false } = {}) => (await rows(db, `
  insert into transactions(household_id,account_id,date,description,amount_cents,currency,is_hidden,is_pending)
  values ($1,$2,'2026-12-12',$3,$4,'USD',$5,$6) returning id,updated_at::text
`, [home, account, description, cents, hidden, pending]))[0];

test('manual removal reviews current ledger and history, preserves older rows, and applies only for the owner', () => scenario(async (db) => {
  await db.query("update accounts set currency='USD' where id in ($1,$2)", [cash, card]);
  await asUser(db, owner, async () => {
    await save(db, await version(db), null, 91000);
    const split = await entry(db, cash, 'Split purchase', -300);
    await rows(db, 'select save_transaction_split_edit($1,$2,$3,$4)', [
      split.id, split.updated_at, '[]', '[{"amount_cents":-100},{"amount_cents":-200}]',
    ]);
    await entry(db, cash, 'Hidden pending', -400, { hidden: true, pending: true });
  });
  const [source, counterpart] = await asUser(db, owner, async () => {
    const outgoing = await entry(db, cash, 'Transfer out', -1300);
    const incoming = await entry(db, card, 'Transfer in', 1300);
    await rows(db, 'select link_transfer_pair($1,$2)', [outgoing.id, incoming.id]);
    return [outgoing, incoming];
  });
  const old = await asUser(db, owner, async () => {
    const removed = await entry(db, cash, 'Previously removed', -700);
    await rows(db, 'select soft_delete_transaction($1)', [removed.id]);
    return (await rows(db, 'select id,deleted_at::text from transactions where id=$1', [removed.id]))[0];
  });

  const attach = (reader, request) => asUser(db, reader, async () => {
    const [goal] = await rows(db, "select id,revision from save_savings_goal(null,null,$1,'Reserve',50000,0,0,null)", [request]);
    await rows(db, 'select set_savings_goal_funding($1,$2,$3)', [goal.id, goal.revision, cash]);
    await rows(db, `insert into recurring_bill_plans(household_id,user_id,account_id,name,amount_cents,currency,cadence,anchor_date)
      values ($1,$2,$3,'Plan',900,'USD','monthly','2026-12-15')`, [home, reader, cash]);
  });
  await attach(owner, 'manual-review-owner-goal');
  const initial = await preview(db);
  assert.match(initial.revision, /^[0-9a-f]{64}$/);
  assert.deepEqual({
    posted: initial.posted_count, pending: initial.pending_count, hidden: initial.hidden_count,
    linked: initial.linked_transfer_count, history: initial.balance_point_count,
    goals: initial.own_goal_count, bills: initial.own_bill_count,
  }, { posted: 2, pending: 1, hidden: 1, linked: 1, history: 2, goals: 1, bills: 1 });
  await attach(member, 'manual-review-member-goal');
  assert.deepEqual(await preview(db), initial);
  assert.equal(await preview(db, cash, member), undefined);
  assert.equal(await preview(db, cash, outsider), undefined);
  assert.equal(await preview(db, property), undefined);
  assert.equal(await preview(db, linked), undefined);
  await assert.rejects(remove(db, initial, member), { code: '42501' });
  await asUser(db, owner, async () => {
    await assert.rejects(db.query('update accounts set deleted_at=now() where id=$1', [cash]), { code: '42501' });
    await assert.rejects(db.query('delete from accounts where id=$1', [cash]), { code: '42501' });
  });

  // This fixture changes the account from CAD to USD. Its historical point
  // stays CAD until the owner reviews that date, even if the cents agree.
  const editHistory = (cents, expectedCurrency) => asUser(db, owner, () =>
    rows(db, 'select * from save_manual_balance_history($1,$2,$3)', [
      cash, 'USD', JSON.stringify([{ date: '2020-02-29', balance_cents: cents,
        expected_balance_cents: 500, expected_currency: expectedCurrency }]),
    ]));
  const previewV2 = () => asUser(db, owner, async () =>
    (await rows(db, 'select * from preview_manual_account_removal_v2($1)', [cash]))[0]);
  const initialV2 = await previewV2();
  await assert.rejects(editHistory(800), { code: '40001' });
  assert.deepEqual(await editHistory(500, 'CAD'), [{ added: 0, corrected: 1 }]);
  const currencyEdited = await preview(db);
  assert.equal(currencyEdited.balance_point_count, initial.balance_point_count);
  assert.notEqual(currencyEdited.revision, initial.revision);
  assert.notEqual((await previewV2()).revision, initialV2.revision);
  await assert.rejects(remove(db, initial), { code: '40001' });
  await asUser(db, owner, () => assert.rejects(db.query('select remove_reviewed_manual_account_v2($1,$2)',
    [cash, initialV2.revision]), { code: '40001' }));
  assert.deepEqual(await editHistory(800, 'USD'), [{ added: 0, corrected: 1 }]);
  const historyEdited = await preview(db);
  assert.equal(historyEdited.balance_point_count, initial.balance_point_count);
  assert.notEqual(historyEdited.revision, currencyEdited.revision);
  await assert.rejects(remove(db, currencyEdited), { code: '40001' });

  await asUser(db, member, () => rows(db, "update transactions set notes='Keep this edit' where id=$1", [source.id]));
  const ledgerEdited = await preview(db);
  assert.equal(ledgerEdited.posted_count, historyEdited.posted_count);
  assert.notEqual(ledgerEdited.revision, historyEdited.revision);
  await assert.rejects(remove(db, historyEdited), { code: '40001' });
  await asUser(db, member, () => entry(db, cash, 'New activity', 100));
  await assert.rejects(remove(db, ledgerEdited), { code: '40001' });

  const approved = await preview(db);
  await remove(db, approved);
  await remove(db, approved);
  assert.equal(await preview(db), undefined);
  assert.deepEqual(await rows(db, 'select deleted_at is not null as removed,is_hidden,include_in_net_worth from accounts where id=$1', [cash]),
    [{ removed: true, is_hidden: true, include_in_net_worth: false }]);
  assert.deepEqual(await rows(db, 'select id,deleted_at::text from transactions where id=$1', [old.id]), [old]);
  assert.deepEqual(await rows(db, 'select transfer_pair_id,deleted_at from transactions where id=$1', [counterpart.id]),
    [{ transfer_pair_id: null, deleted_at: null }]);
  assert.deepEqual(await rows(db, 'select id from transactions where account_id=$1 and deleted_at is null', [cash]), []);
  // Removal keeps the underlying row for private recovery. Even its owner
  // cannot read or lock it through the live account API.
  for (const reader of [owner, member, outsider]) {
    assert.deepEqual(await asUser(db, reader, () => rows(db,
      'select id from accounts where id=$1 for key share', [cash])), []);
  }
  await asUser(db, owner, () => assert.rejects(entry(db, cash, 'Late attachment', 500), /no longer available|row-level security/));
  assert.equal((await rows(db, 'select count(*)::int from account_balances where account_id=$1', [cash]))[0].count, 2);
  assert.equal((await rows(db, 'select count(*)::int from recurring_bill_plans where account_id=$1', [cash]))[0].count, 2);
  for (const reader of [owner, member]) {
    await asUser(db, reader, async () => {
      assert.deepEqual(await rows(db, 'select account_id,funding_status from get_savings_goal_funding()'),
        [{ account_id: null, funding_status: 'account-unavailable' }]);
      assert.deepEqual(await rows(db, 'select id from recurring_bill_plans where account_id=$1', [cash]), []);
    });
  }
}));

test('manual saves advance revisions within one transaction and enforce MFA on the edit and removal paths', () => scenario(async (db) => {
  await db.transaction((tx) => asUser(tx, owner, async () => {
    const before = await version(tx);
    const renamed = await save(tx, before, 'Renamed', null);
    const edited = await save(tx, renamed.updated_at, null, 50000);
    assert.notEqual(edited.updated_at, renamed.updated_at);
    assert.notEqual(renamed.updated_at, before);
    const retry = await save(tx, renamed.updated_at, null, 50000);
    assert.deepEqual(retry, edited);
  }));
  const approved = await preview(db);
  await asUser(db, member, () => assert.rejects(save(db, '2026-01-01', 'Stale name', null), { code: '40001' }));
  await db.query("insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  assert.equal(await preview(db), undefined);
  await asUser(db, owner, () => assert.rejects(save(db, approved.account_updated_at, 'Blocked', 1), { code: '42501' }));
  await assert.rejects(remove(db, approved), { code: '42501' });
  assert.deepEqual(await rows(db, 'select name,current_balance_cents,deleted_at from accounts where id=$1', [cash]),
    [{ name: 'Renamed', current_balance_cents: 50000, deleted_at: null }]);
  const [session] = await rows(db, "insert into auth.sessions(id,user_id,aal) values (gen_random_uuid(),$1,'aal2') returning id", [owner]);
  await asUser(db, owner, async () => {
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ aal: 'aal2', session_id: session.id })]);
    try {
      const [verified] = await rows(db, 'select * from preview_manual_account_removal($1)', [cash]);
      assert.deepEqual(verified, approved);
    } finally {
      await db.exec('reset request.jwt.claims');
    }
  });
}));

test('manual removal makes receipt work reachable and rejects both unseen and unfinished attachments until recovery', () => scenario(async (db, upgrade) => {
  await db.exec('create schema storage; create table storage.objects (bucket_id text, name text)');
  await db.query("update accounts set currency='USD' where id=$1", [cash]);
  const purchase = await asUser(db, owner, () => entry(db, cash, 'Receipt-backed purchase', -550));
  const before = await preview(db);
  const [attachment] = await rows(db, `
    insert into transaction_receipts (owner_user_id, household_id, transaction_id, content_type, size_bytes)
    values ($1,$2,$3,'image/png',100) returning id
  `, [owner, home, purchase.id]);
  const pending = await preview(db);
  assert.notEqual(pending.revision, before.revision);
  assert.equal(pending.unfinished_receipts, 1);
  assert.equal(pending.available_receipts, 0);
  assert.deepEqual(pending.receipt_transactions, [{
    transaction_id: purchase.id, posted_on: '2026-12-12', description: 'Receipt-backed purchase', receipt_count: 1,
  }]);
  await assert.rejects(remove(db, before), { code: '40001' });
  await assert.rejects(remove(db, pending), { code: '55000' });
  assert.equal((await asUser(db, owner, () => rows(db, 'select id from list_transaction_receipts($1)', [purchase.id]))).length, 1);
  assert.equal(await preview(db, cash, member), undefined);
  assert.deepEqual(await asUser(db, member, () => rows(db, 'select id from list_transaction_receipts($1)', [purchase.id])), []);

  // Finish the historical reservation before intake closes. The owner can
  // still see and remove it afterward, while any new upload is rejected.
  await db.query("insert into storage.objects values ('transaction-receipts',$1)", [attachment.id]);
  await rows(db, 'select activate_transaction_receipt($1,$2)', [owner, attachment.id]);
  await upgrade();
  await assert.rejects(db.query("insert into storage.objects values ('transaction-receipts',$1)", [attachment.id]),
    { code: 'MTR02', message: /uploads are unavailable/ });
  const available = await preview(db);
  assert.notEqual(available.revision, pending.revision);
  assert.equal(available.available_receipts, 1);
  assert.equal(available.unfinished_receipts, 0);
  await assert.rejects(remove(db, available), { code: '55000' });

  await rows(db, 'select mark_transaction_receipt_for_removal($1,$2)', [owner, attachment.id]);
  const deleting = await preview(db);
  assert.equal(deleting.unfinished_receipts, 1);
  await assert.rejects(remove(db, deleting), { code: '55000' });
  await db.query("delete from storage.objects where bucket_id='transaction-receipts' and name=$1", [attachment.id]);
  await rows(db, 'select finish_transaction_receipt_removal($1)', [attachment.id]);
  const ready = await preview(db);
  assert.equal(ready.available_receipts, 0);
  assert.equal(ready.unfinished_receipts, 0);
  assert.deepEqual(ready.receipt_transactions, []);
  await remove(db, ready);
  assert.equal(await preview(db), undefined);
}, { deferFrom: '20261228085700_hold_new_receipt_attachments.sql', launchHold: true }));
