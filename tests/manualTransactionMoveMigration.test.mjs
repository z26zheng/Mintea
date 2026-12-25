import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, card, cash, home, linked, member, outsider, otherHome, owner, rows, scenario } from './support/household.mjs';

async function manualAccount(db, { accountOwner = owner, household = home, visibility = 'private',
  currency = 'CAD', name = 'Wallet' } = {}) {
  const [row] = await rows(db, `insert into accounts (household_id,owner_user_id,name,type,is_manual,visibility,currency)
    values ($1,$2,$3,'depository',true,$4,$5) returning id`,
  [household, accountOwner, name, visibility, currency]);
  return row.id;
}

function capture(db, request = randomUUID(), account = card, tagIds = [], transfer = null, description = 'Fictional bookstore') {
  return asUser(db, owner, async () => (await rows(db,
    'select * from capture_manual_transaction($1,$2,$3,$4,$5,$6,$7,$8,$9,null,$10,$11)',
    [home, request, transfer ? 'transfer' : 'expense', account, 'CAD', '2026-12-20', 2100,
      description, 'Keep this note', tagIds, transfer]))[0].transaction_id);
}

const entry = async (db, id) => (await rows(db, `select id, account_id, updated_at::text as revision,
  amount_cents, date::text, currency, description, original_description, notes, merchant_id, deleted_at
  from transactions where id=$1`, [id]))[0];
const accountRevision = async (db, id) => (await rows(db, 'select updated_at::text as revision from accounts where id=$1', [id]))[0].revision;
const preview = (db, tx, actor = owner) => asUser(db, actor, () => rows(db,
  'select source_id, source_revision::text, destination_id, destination_revision::text from preview_manual_transaction_move($1,$2)',
  [tx.id, tx.revision]));
const move = (db, tx, target, requestId, actor = owner) => asUser(db, actor, () => rows(db,
  'select move_manual_transaction($1,$2,$3,$4,$5,$6,$7) as id',
  [tx.id, tx.revision, target.source_id, target.source_revision, target.destination_id, target.destination_revision, requestId]));

const checkMove = (db, tx, target, requestId, actor = owner) => asUser(db, actor, async () =>
  (await rows(db, 'select check_manual_transaction_move($1,$2,$3,$4,$5,$6,$7) as outcome',
    [tx.id, tx.revision, target.source_id, target.source_revision, target.destination_id, target.destination_revision, requestId]))[0].outcome);

test('a server check fences a stale request and reports the original committed request after a rename', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  const tx = await entry(db, await capture(db));
  const [target] = await preview(db, tx);
  const interrupted = randomUUID();

  assert.equal(await checkMove(db, tx, target, interrupted), 'unconfirmed');
  assert.deepEqual(await entry(db, tx.id), tx);
  await rows(db, "update accounts set name = 'Renamed wallet' where id = $1", [wallet]);
  await assert.rejects(checkMove(db, tx, target, interrupted, member), { code: '40001' });
  await assert.rejects(checkMove(db, tx, target, interrupted, outsider), { code: '40001' });
  assert.equal(await checkMove(db, tx, target, interrupted), 'retired');
  assert.equal(await checkMove(db, tx, target, interrupted), 'retired');
  assert.deepEqual(await entry(db, tx.id), tx);

  const [revised] = await preview(db, tx);
  assert.notEqual(revised.destination_revision, target.destination_revision);
  await assert.rejects(move(db, tx, target, interrupted), { code: '40001' });
  await assert.rejects(move(db, tx, revised, interrupted), { code: '40001' });
  const committed = randomUUID();
  assert.deepEqual(await move(db, tx, revised, committed), [{ id: tx.id }]);
  await rows(db, "update accounts set name = 'Renamed source' where id = $1", [card]);
  assert.equal(await checkMove(db, tx, revised, committed), 'moved');
  assert.equal((await entry(db, tx.id)).account_id, wallet);
}));

test('a reviewed move preserves receipt access, tags and capture retry while changing only account activity', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  const [tag] = await rows(db, "insert into tags(household_id,name) values ($1,'Books') returning id", [home]);
  const captureRequest = randomUUID();
  const id = await capture(db, captureRequest, card, [tag.id]);
  const [merchant] = await rows(db, `insert into merchants(household_id,account_id,name)
    values ($1,$2,'Bookshop') returning id`, [home, card]);
  await rows(db, 'update transactions set merchant_id=$2 where id=$1', [id, merchant.id]);
  const [receipt] = await rows(db, `insert into transaction_receipts
    (transaction_id,household_id,owner_user_id,content_type,size_bytes,state)
    values ($1,$2,$3,'image/jpeg',25,'available') returning id`, [id, home, owner]);
  const original = await entry(db, id);
  const balances = () => rows(db, `select id,current_balance_cents,updated_at::text from accounts
    where id in ($1,$2) order by id`, [card, wallet]);
  const history = () => rows(db, `select account_id,date::text,balance_cents,balance_currency from account_balances
    where account_id in ($1,$2) order by account_id,date`, [card, wallet]);
  const movement = () => asUser(db, owner, () => rows(db, `select account_id,sum(amount_cents)::integer as cents
    from transactions where account_id in ($1,$2) and date='2026-12-20'
      and deleted_at is null and not is_pending and parent_id is null group by account_id`, [card, wallet]));
  const [balancesBefore, historyBefore] = [await balances(), await history()];
  assert.deepEqual(await movement(), [{ account_id: card, cents: -2100 }]);
  const [target] = await preview(db, original);
  assert.equal(target.source_id, card);
  assert.equal(target.destination_id, wallet);
  const moveRequest = randomUUID();
  assert.deepEqual(await move(db, original, target, moveRequest), [{ id }]);
  const moved = await entry(db, id);
  assert.notEqual(moved.revision, original.revision);
  assert.notEqual(moved.merchant_id, original.merchant_id);
  assert.deepEqual({ ...moved, revision: original.revision, merchant_id: original.merchant_id },
    { ...original, account_id: wallet });
  assert.deepEqual(await rows(db, 'select account_id,name from merchants where id=$1', [moved.merchant_id]),
    [{ account_id: wallet, name: 'Bookshop' }]);
  assert.deepEqual(await rows(db, 'select tag_id as id from transaction_tags where transaction_id=$1', [id]), [tag]);
  assert.deepEqual(await asUser(db, owner, () => rows(db, 'select id from list_transaction_receipts($1)', [id])), [receipt]);
  assert.deepEqual(await asUser(db, member, () => rows(db, 'select id from list_transaction_receipts($1)', [id])), []);
  assert.deepEqual(await balances(), balancesBefore);
  assert.deepEqual(await history(), historyBefore);
  assert.deepEqual(await movement(), [{ account_id: wallet, cents: -2100 }]);
  assert.equal(await capture(db, captureRequest, card, [tag.id]), id);
  await assert.rejects(capture(db, captureRequest, wallet, [tag.id]), { code: '23505' });

  assert.deepEqual(await move(db, original, target, moveRequest), [{ id }]);
  assert.deepEqual(await entry(db, id), moved);
  const [reverse] = await preview(db, moved);
  assert.equal(reverse.destination_id, card);
  await move(db, moved, reverse, randomUUID());
  assert.equal((await entry(db, id)).account_id, card);
  await assert.rejects(move(db, original, target, moveRequest), { code: '40001' });
}));

test('a move rejects cross-family and private account access and rechecks revisions and duplicate activity', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  const otherOwner = await manualAccount(db, { accountOwner: member, name: 'Partner wallet' });
  const foreign = await manualAccount(db, { accountOwner: outsider, household: otherHome });
  const shared = await manualAccount(db, { visibility: 'family' });
  const usd = await manualAccount(db, { currency: 'USD' });
  const id = await capture(db);
  const tx = await entry(db, id);
  const [target] = await preview(db, tx);
  assert.equal(target.destination_id, wallet);
  assert.deepEqual(await preview(db, tx), [target]);
  assert.deepEqual(await preview(db, tx, member), []);
  assert.deepEqual(await preview(db, tx, outsider), []);
  for (const actor of [member, outsider]) {
    await assert.rejects(move(db, tx, target, randomUUID(), actor), { code: '40001' });
  }
  for (const account of [linked, cash, otherOwner, foreign, shared, usd]) {
    await assert.rejects(move(db, tx, { ...target, destination_id: account,
      destination_revision: await accountRevision(db, account) }, randomUUID()), { code: '40001' });
  }
  await rows(db, "update accounts set name='Renamed wallet' where id=$1", [wallet]);
  await assert.rejects(move(db, tx, target, randomUUID()), { code: '40001' });
  const [revised] = await preview(db, tx);
  await rows(db, "update transactions set notes='Updated after preview' where id=$1", [id]);
  await assert.rejects(move(db, tx, revised, randomUUID()), { code: '40001' });

  const changed = await entry(db, id);
  const [reviewedBeforeDuplicate] = await preview(db, changed);
  await capture(db, randomUUID(), wallet);
  assert.deepEqual(await preview(db, changed), []);
  await assert.rejects(move(db, changed, reviewedBeforeDuplicate, randomUUID()), { code: '40001' });
  assert.equal((await entry(db, id)).account_id, card);
}));

test('moves exclude split, transfer, linked bill and legacy entries and require the current MFA assurance', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  const id = await capture(db);
  const tx = await entry(db, id);
  const [target] = await preview(db, tx);
  await rows(db, `insert into recurring_bill_plans(household_id,user_id,account_id,name,
    amount_cents,currency,cadence,anchor_date,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Fictional bill',2100,'CAD','monthly','2026-12-20',$4,array[$4::uuid])`, [home, owner, card, id]);
  assert.deepEqual(await preview(db, tx), []);
  await assert.rejects(move(db, tx, target, randomUUID()), { code: '40001' });

  const transfer = await entry(db, await capture(db, randomUUID(), card, [], wallet));
  assert.deepEqual(await preview(db, transfer), []);
  const splitBefore = await entry(db, await capture(db));
  await asUser(db, owner, () => rows(db, 'select save_transaction_split_edit($1,$2,$3,$4)',
    [splitBefore.id, splitBefore.revision, '[]', '[{"amount_cents":-700},{"amount_cents":-1400}]']));
  assert.deepEqual(await preview(db, await entry(db, splitBefore.id)), []);
  const [legacy] = await rows(db, `insert into transactions(household_id,account_id,date,amount_cents,currency,description)
    values ($1,$2,'2026-12-21',-100,'CAD','Legacy') returning id`, [home, card]);
  assert.deepEqual(await preview(db, await entry(db, legacy.id)), []);

  const eligible = await entry(db, await capture(db, randomUUID(), card, [], null, 'Fictional café'));
  const [review] = await preview(db, eligible);
  await move(db, eligible, review, randomUUID());
  const relocated = await entry(db, eligible.id);
  await asUser(db, owner, async () => {
    const [{ revision }] = await rows(db, 'select preview_manual_transaction_removal_undo($1,$2)::text as revision',
      [relocated.id, relocated.revision]);
    assert.ok(revision);
    const requestId = randomUUID();
    await rows(db, 'select * from remove_manual_transaction_with_undo($1,$2,$3,$4)',
      [relocated.id, relocated.revision, revision, requestId]);
    await rows(db, 'select undo_manual_transaction_removal($1,$2)', [relocated.id, requestId]);
  });
  const restored = await entry(db, eligible.id);
  assert.equal(restored.account_id, wallet);
  const [back] = await preview(db, restored);
  await rows(db, "insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  assert.deepEqual(await preview(db, restored), []);
  await assert.rejects(move(db, restored, back, randomUUID()), { code: '42501' });
  await db.exec('set role anon');
  try {
    await assert.rejects(rows(db, 'select * from preview_manual_transaction_move($1,$2)', [id, tx.revision]), { code: '42501' });
  } finally {
    await db.exec('reset role');
  }
}));
