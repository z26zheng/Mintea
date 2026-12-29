import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, card, cash, home, linked, member, otherHome, outsider, owner, property, rows, scenario } from './support/household.mjs';

const migration = '20261221027000_review_recent_manual_account_recovery.sql';
const preview = (db, account = cash, reader = owner) => asUser(db, reader, async () =>
  (await rows(db, 'select * from preview_manual_account_removal_v2($1)', [account]))[0]);
const remove = (db, review, account = cash, reader = owner) => asUser(db, reader, () =>
  rows(db, 'select remove_reviewed_manual_account_v2($1,$2)', [account, review.revision]));
const recent = (db, reader = owner) => asUser(db, reader, () => rows(db, 'select * from recent_manual_account_removals()'));
const review = (db, id, reader = owner) => asUser(db, reader, async () =>
  (await rows(db, 'select * from preview_manual_account_recovery($1)', [id]))[0]);
const restore = (db, evidence, reader = owner) => asUser(db, reader, async () =>
  (await rows(db, 'select restore_reviewed_manual_account($1,$2) as id', [evidence.id, evidence.account_revision]))[0].id);
const entry = async (db, account, description, cents, { hidden = false, pending = false } = {}) => (await rows(db, `
  insert into transactions(household_id,account_id,date,description,amount_cents,currency,is_hidden,is_pending)
  values ($1,$2,'2026-12-12',$3,$4,'CAD',$5,$6) returning id,updated_at::text
`, [home, account, description, cents, hidden, pending]))[0];

test('upgrade leaves old removals alone and privately restores exactly the reviewed account and ledger', () => scenario(async (db, upgrade) => {
  await asUser(db, owner, async () => {
    const [oldCard] = await rows(db, 'select revision from preview_manual_account_removal($1)', [card]);
    await rows(db, 'select remove_reviewed_manual_account($1,$2)', [card, oldCard.revision]);
  });
  await upgrade();
  assert.deepEqual(await recent(db), []);

  const [split, pending, active, old, sent, received] = await asUser(db, owner, async () => {
    const split = await entry(db, cash, 'Split purchase', -300);
    await rows(db, 'select save_transaction_split_edit($1,$2,$3,$4)', [
      split.id, split.updated_at, '[]', '[{"amount_cents":-100},{"amount_cents":-200}]',
    ]);
    const pending = await entry(db, cash, 'Hidden pending', -400, { hidden: true, pending: true });
    const active = await entry(db, cash, 'Visible purchase', -2700);
    const old = await entry(db, cash, 'Previously removed', -500);
    await rows(db, 'select soft_delete_transaction($1)', [old.id]);
    const sent = await entry(db, cash, 'Transfer out', -2100);
    const received = await entry(db, linked, 'Transfer in', 2100);
    await rows(db, 'select link_transfer_pair($1,$2)', [sent.id, received.id]);
    return [split, pending, active, old, sent, received];
  });
  const [oldState] = await rows(db, 'select deleted_at::text,is_hidden from transactions where id=$1', [old.id]);
  await db.query("update transactions set notes='Keep the edit' where id=$1", [active.id]);
  await db.query('insert into family_transaction_attributions(transaction_id,household_id,account_id,member_user_id) values ($1,$2,$3,$4)',
    [active.id, home, cash, member]);
  await db.query('insert into family_transaction_review_assignments(transaction_id,household_id,account_id,reviewer_user_id) values ($1,$2,$3,$4)',
    [active.id, home, cash, member]);
  const approved = await preview(db);
  assert.equal(approved.recovery_window_days, 30);
  await remove(db, approved);
  await remove(db, approved);
  const [removed] = await recent(db);
  assert.equal(removed.name, 'Cash');
  assert.equal(Date.parse(removed.expires_at) - Date.parse(removed.removed_at), 30 * 86_400_000);
  assert.deepEqual(await recent(db, member), []);
  assert.deepEqual(await recent(db, outsider), []);
  assert.equal(await review(db, removed.id, member), undefined);
  assert.deepEqual(await rows(db, 'select visibility from accounts where id=$1', [cash]), [{ visibility: 'family' }]);
  assert.deepEqual(await asUser(db, member, () => rows(db, 'select id from accounts where id=$1 and deleted_at is null', [cash])), []);
  const evidence = await review(db, removed.id);
  assert.ok(evidence);
  assert.deepEqual([evidence.posted_count, evidence.pending_count, evidence.hidden_count,
    evidence.split_count, evidence.balance_point_count], [3, 1, 1, 1, 1]);
  await assert.rejects(restore(db, evidence, member), { code: '42501' });
  await assert.rejects(restore(db, { ...evidence, account_revision: '2000-01-01T00:00:00Z' }), { code: '40001' });
  await asUser(db, owner, () => assert.rejects(rows(db, 'select * from manual_account_removal_receipts'), { code: '42501' }));
  assert.equal(await restore(db, evidence), cash);

  assert.deepEqual(await recent(db), []);
  assert.equal(await review(db, removed.id), undefined);
  await assert.rejects(restore(db, evidence), { code: '42501' });
  assert.deepEqual(await rows(db, 'select visibility,deleted_at,is_hidden,include_in_net_worth from accounts where id=$1', [cash]),
    [{ visibility: 'private', deleted_at: null, is_hidden: false, include_in_net_worth: true }]);
  assert.deepEqual(await asUser(db, member, () => rows(db, 'select id from transactions where account_id=$1', [cash])), []);
  assert.deepEqual(await rows(db, 'select deleted_at::text,is_hidden from transactions where id=$1', [old.id]), [oldState]);
  assert.deepEqual(await rows(db, 'select is_hidden,is_pending,deleted_at from transactions where id=$1', [pending.id]),
    [{ is_hidden: true, is_pending: true, deleted_at: null }]);
  assert.deepEqual(await rows(db, 'select is_hidden,deleted_at from transactions where parent_id=$1 order by id', [split.id]),
    [{ is_hidden: false, deleted_at: null }, { is_hidden: false, deleted_at: null }]);
  assert.deepEqual(await rows(db, 'select has_splits from transactions where id=$1', [split.id]), [{ has_splits: true }]);
  assert.deepEqual(await rows(db, 'select notes,is_hidden from transactions where id=$1', [active.id]), [{ notes: 'Keep the edit', is_hidden: false }]);
  assert.deepEqual(await rows(db, 'select transfer_pair_id from transactions where id in ($1,$2)', [sent.id, received.id]),
    [{ transfer_pair_id: null }, { transfer_pair_id: null }]);
  assert.deepEqual(await rows(db, 'select transaction_id from family_transaction_attributions where account_id=$1', [cash]), []);
  assert.deepEqual(await rows(db, 'select transaction_id from family_transaction_review_assignments where account_id=$1', [cash]), []);
  assert.deepEqual(await rows(db, 'select id from accounts where id=$1 and deleted_at is null', [card]), []);
}, { deferFrom: migration }));

test('expiration, archived edits, MFA and membership loss fail closed', () => scenario(async (db) => {
  const purchase = await asUser(db, owner, () => entry(db, cash, 'Buy', -900));
  await db.query('update accounts set is_hidden=true,include_in_net_worth=false where id=$1', [cash]);
  await remove(db, await preview(db));
  await remove(db, await preview(db, card), card);
  const removals = await recent(db);
  const cashRemoval = removals.find(({ name }) => name === 'Cash');
  const cardRemoval = removals.find(({ name }) => name === 'Card');
  const cashEvidence = await review(db, cashRemoval.id);
  const cardEvidence = await review(db, cardRemoval.id);
  assert.deepEqual([cashEvidence.account_was_hidden, cashEvidence.included_in_net_worth], [true, false]);
  const older = await asUser(db, owner, () => rows(db, 'select id from recent_manual_account_removals($1,$2)',
    [removals[0].removed_at, removals[0].id]));
  assert.deepEqual(older, [{ id: removals[1].id }]);

  await db.query("insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  assert.deepEqual(await recent(db), []);
  await assert.rejects(restore(db, cashEvidence), { code: '42501' });
  const [session] = await rows(db, "insert into auth.sessions(id,user_id,aal) values (gen_random_uuid(),$1,'aal2') returning id", [owner]);
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ aal: 'aal2', session_id: session.id })]);
  assert.deepEqual(await review(db, cashRemoval.id), cashEvidence);
  await db.exec('reset request.jwt.claims');
  await db.query('delete from auth.mfa_factors where user_id=$1', [owner]);

  await db.query("update transactions set notes='Changed by an archival process' where id=$1", [purchase.id]);
  assert.equal(await review(db, cashRemoval.id), undefined);
  await assert.rejects(restore(db, cashEvidence), { code: '40001' });
  const [aged] = await rows(db, "update accounts set deleted_at=now()-interval '31 days' where id=$1 returning deleted_at::text,updated_at::text", [card]);
  await db.query('update manual_account_removal_receipts set removed_at=$2, account_revision=$3 where account_id=$1',
    [card, aged.deleted_at, aged.updated_at]);
  assert.equal(await review(db, cardRemoval.id), undefined);
  await assert.rejects(restore(db, { ...cardEvidence, account_revision: aged.updated_at }), { code: '40001' });
  assert.deepEqual(await rows(db, 'select id from transactions where id=$1 and deleted_at is null', [purchase.id]), []);
  assert.deepEqual(await rows(db, 'select id from accounts where id in ($1,$2) and deleted_at is null', [cash, card]), []);

  // Changing the existing membership revision cannot reuse an old removal.
  await db.query('update household_members set membership_token=gen_random_uuid() where user_id=$1 and household_id=$2', [owner, home]);
  assert.deepEqual(await recent(db), []);
  await assert.rejects(restore(db, cashEvidence), { code: '42501' });
}));

test('restore expiry retains removed entries and statement references until scoped account cleanup', () => scenario(async (db) => {
  const control = await asUser(db, owner, () => entry(db, card, 'Other member’s entry', -237));
  for (const [reader, household, outcome] of [[member, home, 'left-household'], [outsider, otherHome, 'household-deleted']]) {
    const [{ id: account }] = await rows(db, `insert into accounts
      (household_id, owner_user_id, name, type, visibility, is_manual, currency)
      values ($1, $2, 'Personal', 'depository', 'private', true, 'CAD') returning id`, [household, reader]);
    const destination = { name: 'Personal', owner_user_id: reader, household_id: household, visibility: 'private',
      type: 'depository', is_manual: true, plaid_item_id: null, plaid_account_id: null };
    const statement = [
      { line: 2, date: '2026-12-12', amount_cents: -801, description: 'Earlier purchase', original_description: 'Skipped label' },
      { line: 3, date: '2026-12-12', amount_cents: -934, description: 'New purchase', original_description: 'Saved label' },
    ];
    const [{ request }] = await rows(db, 'select gen_random_uuid() as request');
    const receipts = () => rows(db, `select reader_id, request_id, inserted_lines from mintea_statement_import.receipts
      where account_id=$1`, [account]);
    const entries = () => rows(db, 'select original_description, notes from transactions where account_id=$1 order by amount_cents', [account]);
    const removal = () => rows(db, 'select id from manual_account_removal_receipts where account_id=$1', [account]);
    await asUser(db, reader, async () => {
      await db.query(`insert into transactions(household_id,account_id,date,description,amount_cents,currency)
        values ($1,$2,'2026-12-12','Earlier purchase',-801,'CAD')`, [household, account]);
      const check = async approved => (await rows(db, `select * from import_reviewed_bank_statement(
        $1,'CAD',$2::jsonb,'ofx',$3,$4,$5::jsonb,$6::integer[],array[2],array[]::integer[],array[]::integer[])`,
      [account, JSON.stringify(statement), reader, request, JSON.stringify(destination), approved]))[0];
      const plan = await check(null);
      assert.deepEqual(plan.new_lines, [3]);
      assert.deepEqual(plan.possible_match_lines, [2]);
      assert.deepEqual(await receipts(), []);
      assert.equal((await entries()).length, 1);
      assert.equal((await check([3])).inserted_count, 1);
      const [{ id }] = await rows(db, "update transactions set notes='Saved note' where account_id=$1 and amount_cents=-934 returning id", [account]);
      await db.query('select soft_delete_transaction($1)', [id]);
    });

    const approved = await preview(db, account, reader);
    assert.equal(approved.recovery_window_days, 30);
    await remove(db, approved, account, reader);
    const [recoverable] = await recent(db, reader);
    assert.ok(recoverable);
    const [aged] = await rows(db, "update accounts set deleted_at=now()-interval '31 days' where id=$1 returning deleted_at::text, updated_at::text", [account]);
    await db.query('update manual_account_removal_receipts set removed_at=$2, account_revision=$3 where account_id=$1',
      [account, aged.deleted_at, aged.updated_at]);
    assert.deepEqual(await recent(db, reader), []);
    assert.deepEqual(await removal(), [{ id: recoverable.id }]);
    assert.deepEqual(await entries(), [{ original_description: 'Saved label', notes: 'Saved note' }, { original_description: null, notes: null }]);
    assert.deepEqual(await receipts(), [{ reader_id: reader, request_id: request, inserted_lines: [3] }]);

    // Only the database portion of account deletion. Auth and provider cleanup have separate checks.
    const [{ review }] = await rows(db, 'select review_account_deletion($1) as review', [reader]);
    assert.equal(review.blockedReason, null);
    await db.query('select prepare_reviewed_account_deletion($1,$2)', [reader, review.reviewRevision]);
    const [{ result }] = await rows(db, 'select finish_account_deletion($1) as result', [reader]);
    assert.equal(result.outcome, outcome);
    assert.deepEqual(await entries(), []);
    assert.deepEqual(await receipts(), []);
    assert.deepEqual(await removal(), []);
    assert.deepEqual(await rows(db, 'select description from transactions where id=$1', [control.id]), [{ description: 'Other member’s entry' }]);
  }
}, { launchHold: true }));

test('older clients and accounts with provider history or notification dependencies get no recovery receipt', () => scenario(async (db) => {
  assert.equal(await preview(db, property), undefined);
  assert.equal(await preview(db, linked), undefined);
  const approved = await preview(db);
  await db.query('insert into account_alert_rules(account_id,user_id,currency,low_balance_cents) values ($1,$2,$3,500)', [cash, owner, 'CAD']);
  await assert.rejects(remove(db, approved), { code: '40001' });
  const withAlert = await preview(db);
  assert.equal(withAlert.recovery_window_days, null);
  await remove(db, withAlert);
  await db.query(`insert into transactions(household_id,account_id,date,description,amount_cents,currency,plaid_transaction_id)
    values ($1,$2,'2026-12-12','Retained bank entry',-50,'CAD','historical-provider')`, [home, card]);
  const provider = await preview(db, card);
  assert.equal(provider.recovery_window_days, null);
  await remove(db, provider, card);
  const [legacy] = await rows(db, `
    insert into accounts(household_id,owner_user_id,name,type,is_manual,visibility,currency)
    values ($1,$2,'Legacy app account','depository',true,'private','CAD') returning id
  `, [home, owner]);
  await asUser(db, owner, async () => {
    const [{ revision }] = await rows(db, 'select revision from preview_manual_account_removal($1)', [legacy.id]);
    await rows(db, 'select remove_reviewed_manual_account($1,$2)', [legacy.id, revision]);
  });
  assert.deepEqual(await recent(db), []);
  assert.deepEqual(await rows(db, 'select account_id from account_alert_rules where account_id=$1', [cash]), [{ account_id: cash }]);
}));

test('prepared sign-in deletion blocks recovery and cleanup cascades the private receipt', () => scenario(async (db) => {
  const [wallet] = await rows(db, `
    insert into accounts(household_id,owner_user_id,name,type,is_manual,visibility,currency)
    values ($1,$2,'Personal wallet','depository',true,'private','CAD') returning id
  `, [home, member]);
  await remove(db, await preview(db, wallet.id, member), wallet.id, member);
  const [removed] = await recent(db, member);
  const evidence = await review(db, removed.id, member);
  assert.ok(evidence);
  const [exit] = await asUser(db, member, () => rows(db, 'select * from preview_family_exit($1)', [home]));
  assert.equal(exit.status, 'blocked');
  assert.ok(exit.blockers.includes('accounts'));

  const [prepared] = await rows(db, 'select prepare_account_deletion($1) as result', [member]);
  assert.equal(prepared.result.blockedReason, null);
  assert.deepEqual(await recent(db, member), []);
  await assert.rejects(restore(db, evidence, member), { code: '42501' });
  const [deleted] = await rows(db, 'select finish_account_deletion($1) as result', [member]);
  assert.equal(deleted.result.outcome, 'left-household');
  assert.deepEqual(await rows(db, 'select id from manual_account_removal_receipts where account_id=$1', [wallet.id]), []);
  assert.deepEqual(await rows(db, 'select id from accounts where id=$1', [wallet.id]), []);
  assert.deepEqual(await rows(db, 'select id from accounts where id=$1 and deleted_at is null', [cash]), [{ id: cash }]);
}));


test('manual card limits survive an authorized recovery and the recovered card is private', () => scenario(async (db) => {
  const [source] = await rows(db, 'select updated_at::text as version,currency from public.accounts where id=$1', [card]);
  await asUser(db, owner, () => rows(db, 'select id from public.save_manual_card_account($1,$2,$3,$4)', [card, source.version, source.currency, 123_456]));
  await remove(db, await preview(db, card), card);

  const [receipt] = await recent(db);
  assert.equal(Object.hasOwn(receipt, 'limit_cents'), false);
  const evidence = await review(db, receipt.id);
  assert.equal(Object.hasOwn(evidence, 'limit_cents'), false);
  await assert.rejects(restore(db, evidence, member), { code: '42501' });
  assert.equal(await restore(db, evidence), card);
  assert.deepEqual(await rows(db, 'select limit_cents,visibility,deleted_at from public.accounts where id=$1', [card]),
    [{ limit_cents: 123_456, visibility: 'private', deleted_at: null }]);
  assert.deepEqual(await asUser(db, member, () => rows(db, 'select limit_cents from public.accounts where id=$1', [card])), []);
}));
