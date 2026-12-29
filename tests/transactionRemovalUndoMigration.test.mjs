import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { asUser, card, cash, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const capture = (db, accountId = card, destinationId = null) => asUser(db, owner, async () => {
  const [{ transaction_id }] = await rows(db,
    'select * from capture_manual_transaction($1,$2,$3,$4,$5,$6,$7,$8,$9,null,$10,$11,$12,$13)',
    [home, randomUUID(), destinationId ? 'transfer' : 'expense', accountId, 'CAD',
      '2026-12-20', 2100, 'Private fixture', 'Original note', [], destinationId,
      accountId === cash ? 'family' : 'private', destinationId === cash ? 'family' : 'private']);
  return revision(db, transaction_id);
});
const revision = async (db, id) => (await rows(db, 'select id, updated_at::text as revision from transactions where id=$1', [id]))[0];
const preview = async (db, entry, actor = owner) => asUser(db, actor, async () =>
  (await rows(db, 'select preview_manual_transaction_removal_undo($1,$2)::text as revision',
    [entry.id, entry.revision]))[0].revision);
const remove = (db, entry, accountRevision, requestId, actor = owner) => asUser(db, actor, () => rows(db,
  'select status, expires_at::text from remove_manual_transaction_with_undo($1,$2,$3,$4)',
  [entry.id, entry.revision, accountRevision, requestId]));
const undo = (db, entry, requestId, actor = owner) => asUser(db, actor, () =>
  rows(db, 'select undo_manual_transaction_removal($1,$2)', [entry.id, requestId]));
const recent = (db, actor = owner, household = home) => asUser(db, actor, () =>
  rows(db, 'select * from recent_manual_transaction_removal_v2($1)', [household]));
const entryState = async (db, entry) => (await rows(db, `
  select id, account_id, amount_cents, notes, is_hidden, deleted_at::text, category_id
  from transactions where id=$1`, [entry.id]))[0];

test('Undo restores the same private manual entry, its visibility and tags exactly once', () => scenario(async (db) => {
  let entry = await capture(db);
  const [tag] = await rows(db, "insert into tags(household_id,name) values ($1,'Original tag') returning id", [home]);
  await asUser(db, owner, () => rows(db, 'select set_transaction_tags($1,$2)', [entry.id, [tag.id]]));
  await asUser(db, owner, () => rows(db, 'update transactions set is_hidden=true where id=$1', [entry.id]));
  entry = await revision(db, entry.id);
  const before = await entryState(db, entry);
  const accountRevision = await preview(db, entry);
  assert.ok(accountRevision);
  assert.equal(await preview(db, entry, member), null);
  await assert.rejects(asUser(db, owner, () => rows(db, 'select * from manual_transaction_removal_undos')), { code: '42501' });
  const request = randomUUID();
  const receipt = await remove(db, entry, accountRevision, request);
  assert.equal(receipt[0].status, 'removed');
  assert.ok((await entryState(db, entry)).deleted_at);
  assert.equal(await preview(db, entry), null);
  assert.deepEqual(await remove(db, entry, accountRevision, request), receipt);
  await assert.rejects(remove(db, { ...entry, revision: '2026-12-20' }, accountRevision, request), { code: '40001' });
  await assert.rejects(undo(db, entry, request, outsider), { code: '40001' });
  await assert.rejects(undo(db, entry, request, member), { code: '40001' });
  await assert.rejects(undo(db, entry, randomUUID()), { code: '40001' });
  await undo(db, entry, request);
  const after = await revision(db, entry.id);
  await undo(db, entry, request);
  assert.deepEqual(await revision(db, entry.id), after);
  assert.deepEqual(await entryState(db, entry), before);
  assert.deepEqual(await rows(db, 'select tag_id as id from transaction_tags where transaction_id=$1', [entry.id]), [tag]);
  assert.equal((await remove(db, entry, accountRevision, request))[0].status, 'restored');
}, { launchHold: true }));

test('undoing a removal leaves a move prepared before that removal retired', () => scenario(async (db) => {
  const entry = await capture(db);
  const destination = randomUUID();
  await rows(db, `insert into accounts (id, household_id, owner_user_id, name, type, is_manual, visibility, currency)
    values ($1, $2, $3, 'Wallet', 'depository', true, 'private', 'CAD')`, [destination, home, owner]);
  const moveArgs = (reviewed) => asUser(db, owner, async () => {
    const [target] = await rows(db, `select source_id, source_revision::text, destination_id, destination_revision::text, review_generation
      from preview_manual_transaction_move($1, $2)`, [reviewed.id, reviewed.revision]);
    return [reviewed.id, reviewed.revision, target.source_id, target.source_revision, target.destination_id, target.destination_revision, target.review_generation];
  });
  const prepareMove = (args) => asUser(db, owner, async () =>
    (await rows(db, 'select prepare_manual_transaction_move($1,$2,$3,$4,$5,$6,$7) as id', args))[0].id);
  const move = (args, requestId) => asUser(db, owner, async () =>
    (await rows(db, 'select move_manual_transaction_v2($1,$2,$3,$4,$5,$6,$7) as id', [...args.slice(0, 6), requestId]))[0].id);
  const original = await moveArgs(entry);
  const interrupted = await prepareMove(original);
  assert.ok(interrupted);

  const removal = randomUUID();
  await remove(db, entry, await preview(db, entry), removal);
  await undo(db, entry, removal);
  const restored = await revision(db, entry.id);
  assert.notEqual(restored.revision, entry.revision);
  assert.equal(await move(original, interrupted), null);
  assert.equal((await entryState(db, restored)).account_id, card);

  const revised = await moveArgs(restored);
  assert.equal(await move(revised, interrupted), null);
  const requestId = await prepareMove(revised);
  assert.ok(requestId);
  assert.notEqual(requestId, interrupted);
  assert.equal(await move(revised, requestId), entry.id);
  assert.equal((await entryState(db, restored)).account_id, destination);
}, { launchHold: true }));

test('Undo excludes Family, provider, split, transferred and receipt-bearing entries and legacy tombstones', () => scenario(async (db, upgrade) => {
  const shared = await capture(db, cash);
  const transfer = await capture(db, card, cash);
  await asUser(db, owner, () => rows(db, 'select unlink_transfer_pair($1)', [transfer.id]));
  const receiptEntry = await capture(db);
  await rows(db, `insert into transaction_receipts(transaction_id,household_id,owner_user_id,content_type,size_bytes,state)
    values($1,$2,$3,'image/jpeg',25,'uploading')`, [receiptEntry.id, home, owner]);
  await upgrade();
  let split = await capture(db);
  await asUser(db, owner, () => rows(db, 'select save_transaction_split_edit($1,$2,$3,$4)',
    [split.id, split.revision, '[]', '[{"amount_cents":-700},{"amount_cents":-1400}]']));
  split = await revision(db, split.id);
  const legacy = await capture(db);
  await asUser(db, owner, () => rows(db, 'select apply_reviewed_transaction_action($1,$2,$3,null)',
    ['remove', legacy.id, JSON.stringify([{ id: legacy.id, updated_at: legacy.revision }])]));
  const provider = await capture(db);
  await rows(db, "update transactions set plaid_transaction_id='sandbox-fixture' where id=$1", [provider.id]);

  for (const entry of [shared, await revision(db, transfer.id), receiptEntry, split, legacy, await revision(db, provider.id)]) {
    assert.equal(await preview(db, entry), null);
    await assert.rejects(remove(db, entry, '2026-12-20', randomUUID()), { code: '40001' });
  }
  assert.equal((await rows(db, 'select count(*)::int as count from manual_transaction_removal_undos'))[0].count, 0);
  assert.deepEqual(await recent(db), []);
}, { deferFrom: '20261228085700_hold_new_receipt_attachments.sql', launchHold: true }));

test('Activity can review only the owner’s latest eligible removal and then restore the same receipt', () => scenario(async (db) => {
  const first = await capture(db);
  const otherCard = randomUUID();
  await rows(db, `insert into accounts (id, household_id, owner_user_id, name, type, is_manual, visibility, is_asset, currency)
    values ($1, $2, $3, 'Card', 'credit', true, 'private', false, 'CAD')`, [otherCard, home, owner]);
  let latest = await capture(db, otherCard);
  await asUser(db, owner, () => rows(db, 'update transactions set is_hidden = true where id = $1', [latest.id]));
  latest = await revision(db, latest.id);
  await remove(db, first, await preview(db, first), randomUUID());
  const requestId = randomUUID();
  await remove(db, latest, await preview(db, latest), requestId);
  const [{ checked_at, expires_at, ...receipt }] = await recent(db);
  assert.deepEqual(receipt, {
    transaction_id: latest.id, request_id: requestId, description: 'Private fixture', account_name: 'Card',
    date: new Date('2026-12-20'), amount_cents: -2100, currency: 'CAD', was_hidden: true, account_id: otherCard,
  });
  assert.ok(expires_at > checked_at && expires_at - checked_at <= 600_000);
  const [legacy] = await asUser(db, owner, () => rows(db, 'select * from recent_manual_transaction_removal($1)', [home]));
  const { account_id, ...legacyFields } = receipt;
  assert.deepEqual(legacy, { ...legacyFields, expires_at, checked_at: legacy.checked_at });
  assert.deepEqual(await recent(db, member), []);
  assert.deepEqual(await recent(db, outsider), []);
  assert.deepEqual(await recent(db, owner, otherHome), []);
  for (const role of ['anon', 'service_role']) {
    await db.exec(`set role ${role}`);
    try {
      await assert.rejects(rows(db, 'select * from recent_manual_transaction_removal_v2($1)', [home]), { code: '42501' });
    } finally {
      await db.exec('reset role');
    }
  }
  await rows(db, 'update manual_transaction_removal_undos set tag_ids=$2 where owner_id=$1', [owner, [randomUUID()]]);
  assert.deepEqual(await recent(db), []);
  await rows(db, "update manual_transaction_removal_undos set tag_ids='{}' where owner_id=$1", [owner]);
  await undo(db, latest, requestId);
  assert.deepEqual(await recent(db), []);
  assert.ok((await entryState(db, first)).deleted_at);
}, { launchHold: true }));

test('Undo stops if the account, tombstone or eligibility changes, and keeps one expiring receipt per owner', () => scenario(async (db, upgrade) => {
  const first = await capture(db);
  const second = await capture(db);
  const third = await capture(db);
  const accountRevision = await preview(db, first);
  const firstRequest = randomUUID();
  const secondRequest = randomUUID();
  await remove(db, first, accountRevision, firstRequest);
  await remove(db, second, accountRevision, secondRequest);
  assert.equal((await rows(db, 'select count(*)::int as count from manual_transaction_removal_undos'))[0].count, 1);
  await assert.rejects(undo(db, first, firstRequest), { code: '40001' });
  await rows(db, "update transactions set notes='Changed after deletion' where id=$1", [second.id]);
  assert.deepEqual(await recent(db), []);
  await assert.rejects(undo(db, second, secondRequest), { code: '40001' });
  const thirdRequest = randomUUID();
  await remove(db, third, accountRevision, thirdRequest);
  await rows(db, "update accounts set visibility='family' where id=$1", [card]);
  await upgrade();
  assert.deepEqual(await recent(db), []);
  await assert.rejects(undo(db, third, thirdRequest), { code: '40001' });
  const fourthAccount = await rows(db, "update accounts set visibility='private' where id=$1 returning updated_at", [card]);
  assert.equal(fourthAccount.length, 1);
  const fourth = await capture(db);
  const fourthRequest = randomUUID();
  await remove(db, fourth, await preview(db, fourth), fourthRequest);
  // Keep the receipt and tombstone in sync so expiry is the sole reason.
  await rows(db, `
    with tombstone as (
      update transactions set deleted_at=statement_timestamp()-interval '11 minutes' where id=$2 returning updated_at, deleted_at
    )
    update manual_transaction_removal_undos set removed_at=tombstone.deleted_at, transaction_revision=tombstone.updated_at
    from tombstone where owner_id=$1`, [owner, fourth.id]);
  assert.deepEqual(await recent(db), []);
  await assert.rejects(undo(db, fourth, fourthRequest), { code: '40001' });
  assert.ok((await entryState(db, fourth)).deleted_at);
}, { deferFrom: '20261228085600_hold_new_family_access.sql', launchHold: true }));

test('active membership and MFA protect the undo receipt', () => scenario(async (db) => {
  const entry = await capture(db);
  const accountRevision = await preview(db, entry);
  const requestId = randomUUID();
  await remove(db, entry, accountRevision, requestId);
  await rows(db, "insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  assert.deepEqual(await recent(db), []);
  await assert.rejects(undo(db, entry, requestId), { code: '42501' });
  const sessionId = randomUUID();
  await rows(db, "insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal2')", [sessionId, owner]);
  await rows(db, "select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: sessionId, aal: 'aal2' })]);
  assert.equal((await recent(db))[0].request_id, requestId);
  await rows(db, 'delete from auth.mfa_factors where user_id=$1', [owner]);
  await rows(db, 'update household_members set membership_token=gen_random_uuid() where user_id=$1 and household_id=$2', [owner, home]);
  assert.deepEqual(await recent(db), []);
  await assert.rejects(undo(db, entry, requestId), { code: '40001' });
  assert.ok((await entryState(db, entry)).deleted_at);
}, { launchHold: true }));
