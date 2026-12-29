import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { release as currentRelease } from '../scripts/verify-production-readiness.mjs';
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
  `select source_id, source_revision::text, destination_id, destination_revision::text,
    (to_jsonb(choice)->>'review_generation')::integer as review_generation
    from preview_manual_transaction_move($1,$2) choice`,
  [tx.id, tx.revision]));
const reviewArgs = (tx, target) => [
  tx.id, tx.revision, target.source_id, target.source_revision, target.destination_id, target.destination_revision,
];
const prepare = (db, tx, target, actor = owner) => asUser(db, actor, async () =>
  (await rows(db, 'select prepare_manual_transaction_move($1,$2,$3,$4,$5,$6,$7) as id', [...reviewArgs(tx, target), target.review_generation]))[0].id);
const legacyMove = (db, tx, target, requestId, actor = owner) => asUser(db, actor, async () =>
  (await rows(db, 'select move_manual_transaction($1,$2,$3,$4,$5,$6,$7) as id', [...reviewArgs(tx, target), requestId]))[0].id);
const move = (db, tx, target, requestId, actor = owner) => asUser(db, actor, async () =>
  (await rows(db, 'select move_manual_transaction_v2($1,$2,$3,$4,$5,$6,$7) as id', [...reviewArgs(tx, target), requestId]))[0].id);
const updateRequired = { code: '22023', message: /Update Mintea or reload this page/ };

const checkMove = (db, tx, target, requestId, actor = owner) => asUser(db, actor, async () =>
  (await rows(db, 'select check_manual_transaction_move($1,$2,$3,$4,$5,$6,$7) as outcome',
    [...reviewArgs(tx, target), requestId]))[0].outcome);
const pending = async (db, tx) => (await rows(db, `select pending_move_review as review, pending_move_expires_at as expires
  from manual_transaction_requests where transaction_id = $1`, [tx.id]))[0];

test('a server check fences a stale request and reports the original committed request after a rename', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  const tx = await entry(db, await capture(db));
  const [target] = await preview(db, tx);
  const interrupted = await prepare(db, tx, target);
  assert.ok(interrupted);

  assert.equal(await checkMove(db, tx, target, interrupted), 'unconfirmed');
  assert.deepEqual(await entry(db, tx.id), tx);
  await rows(db, "update accounts set name = 'Renamed wallet' where id = $1", [wallet]);
  assert.equal(await checkMove(db, tx, target, interrupted, member), 'retired');
  assert.equal(await checkMove(db, tx, target, interrupted, outsider), 'retired');
  assert.equal((await pending(db, tx)).review[0], interrupted);
  assert.equal(await checkMove(db, tx, target, interrupted), 'retired');
  assert.equal(await checkMove(db, tx, target, interrupted), 'retired');
  assert.deepEqual(await entry(db, tx.id), tx);

  const [revised] = await preview(db, tx);
  assert.notEqual(revised.destination_revision, target.destination_revision);
  assert.equal(await move(db, tx, target, interrupted), null);
  assert.equal(await move(db, tx, revised, interrupted), null);
  const committed = await prepare(db, tx, revised);
  assert.ok(committed);
  assert.equal(await move(db, tx, revised, committed), tx.id);
  await rows(db, "update accounts set name = 'Renamed source' where id = $1", [card]);
  assert.equal(await checkMove(db, tx, revised, committed), 'moved');
  assert.equal((await entry(db, tx.id)).account_id, wallet);
}));

test('a duplicate retires only the matching authorization and removing it does not revive that move', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  const alternate = await manualAccount(db, { name: 'Cash box' });
  const tx = await entry(db, await capture(db));
  const choices = await preview(db, tx);
  const target = choices.find(({ destination_id }) => destination_id === wallet);
  const other = choices.find(({ destination_id }) => destination_id === alternate);
  const superseded = await prepare(db, tx, other);
  const latest = async () => (await preview(db, tx)).find(({ destination_id }) => destination_id === wallet);
  const priorReview = await prepare(db, tx, await latest());
  const issued = await prepare(db, tx, await latest());
  assert.ok(superseded);
  assert.ok(priorReview);
  assert.ok(issued);
  const slot = await pending(db, tx);
  assert.equal(slot.review[0], issued);
  assert.notEqual(issued, superseded);
  assert.notEqual(issued, priorReview);
  assert.equal(await move(db, tx, target, randomUUID()), null);
  assert.equal(await move(db, tx, target, priorReview), null);
  assert.equal(await move(db, tx, other, superseded), null);
  assert.equal(await move(db, tx, other, issued), null);
  assert.equal(await checkMove(db, tx, other, issued), 'retired');
  assert.deepEqual(await pending(db, tx), slot);

  const duplicate = await capture(db, randomUUID(), wallet);
  assert.equal(await move(db, tx, target, issued), null);
  assert.deepEqual(await pending(db, tx), { review: null, expires: null });
  assert.deepEqual(await entry(db, tx.id), tx);
  await rows(db, 'update transactions set deleted_at = clock_timestamp() where id = $1', [duplicate]);
  assert.deepEqual(await latest(), { ...target, review_generation: target.review_generation + 3 });
  assert.equal(await checkMove(db, tx, target, issued), 'retired');
  assert.equal(await move(db, tx, target, issued), null);

  const replacement = await prepare(db, tx, await latest());
  assert.ok(replacement);
  assert.notEqual(replacement, issued);
  assert.equal(await move(db, tx, target, replacement), tx.id);
}));

test('a delayed choice cannot displace the review made from the same preview or restore a retired one', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  await manualAccount(db, { name: 'Cash box' });
  const tx = await entry(db, await capture(db));
  const choices = await preview(db, tx);
  const target = choices.find(({ destination_id }) => destination_id === wallet);
  const other = choices.find(({ destination_id }) => destination_id !== wallet);
  assert.equal(target.review_generation, 0);
  assert.equal(other.review_generation, target.review_generation);
  const issued = await prepare(db, tx, target);
  const active = await pending(db, tx);
  for (const stale of [target, other, { ...other, review_generation: null }, { ...other, review_generation: -1 }]) {
    await assert.rejects(prepare(db, tx, stale), { code: '40001' });
    assert.deepEqual(await pending(db, tx), active);
  }
  assert.equal(await checkMove(db, tx, target, issued), 'unconfirmed');
  const updated = (await preview(db, tx)).find(({ destination_id }) => destination_id === wallet);
  assert.equal(updated.review_generation, 1);
  await rows(db, "update manual_transaction_requests set pending_move_expires_at=clock_timestamp()-interval '1 second' where transaction_id=$1", [tx.id]);
  assert.equal(await checkMove(db, tx, target, issued), 'retired');
  await assert.rejects(prepare(db, tx, other), { code: '40001' });
  assert.deepEqual(await pending(db, tx), { review: null, expires: null });
  const next = await prepare(db, tx, updated);
  await assert.rejects(prepare(db, tx, target), { code: '40001' });
  assert.equal(await move(db, tx, updated, next), tx.id);
  assert.equal((await entry(db, tx.id)).account_id, wallet);
}));

test('expired authorizations retire through check and write, with a bounded pending receipt', () => scenario(async (db) => {
  await manualAccount(db);
  const tx = await entry(db, await capture(db));
  const [target] = await preview(db, tx);
  const [start] = await rows(db, 'select clock_timestamp() as now');
  let issue = await prepare(db, tx, target);
  let slot = await pending(db, tx);
  const [end] = await rows(db, 'select clock_timestamp() as now');
  assert.ok(slot.expires - start.now >= 600_000);
  assert.ok(slot.expires - end.now <= 600_000);
  for (const action of ['check', 'move']) {
    await rows(db, `update manual_transaction_requests set pending_move_expires_at = clock_timestamp() - interval '1 second'
      where transaction_id = $1`, [tx.id]);
    if (action === 'check') assert.equal(await checkMove(db, tx, target, issue), 'retired');
    else assert.equal(await move(db, tx, target, issue), null);
    assert.deepEqual(await pending(db, tx), { review: null, expires: null });
    const expired = issue;
    issue = await prepare(db, tx, (await preview(db, tx))[0]);
    assert.notEqual(issue, expired);
    slot = await pending(db, tx);
    assert.equal(await move(db, tx, target, expired), null);
    assert.deepEqual(await pending(db, tx), slot);
  }
  assert.deepEqual(await entry(db, tx.id), tx);
  assert.equal(await checkMove(db, tx, target, issue), 'unconfirmed');
  await rows(db, 'update household_members set membership_token = gen_random_uuid() where user_id = $1 and household_id = $2', [owner, home]);
  assert.equal(await checkMove(db, tx, target, issue), 'retired');
  assert.equal(await move(db, tx, target, issue), null);
  assert.deepEqual(await entry(db, tx.id), tx);
}));

test('the legacy endpoint cannot consume or retire a current review, even with an issued ID', () => scenario(async (db) => {
  await manualAccount(db);
  const tx = await entry(db, await capture(db));
  const [target] = await preview(db, tx);
  const issued = await prepare(db, tx, target);
  assert.ok(issued);
  const current = await pending(db, tx);
  for (const requestId of [randomUUID(), issued]) {
    await assert.rejects(legacyMove(db, tx, target, requestId), updateRequired);
    assert.deepEqual(await pending(db, tx), current);
    assert.deepEqual(await entry(db, tx.id), tx);
  }
  await rows(db, "update manual_transaction_requests set pending_move_expires_at = now() - interval '1 second' where transaction_id = $1", [tx.id]);
  const expired = await pending(db, tx);
  await assert.rejects(legacyMove(db, tx, target, issued), updateRequired);
  assert.deepEqual(await pending(db, tx), expired);
  assert.equal(await move(db, tx, target, issued), null);
  assert.equal((await pending(db, tx)).review, null);
  assert.deepEqual(await entry(db, tx.id), tx);
}));

test('upgrade keeps committed move receipts and rejects legacy pending and retired IDs', () => scenario(async (db, install) => {
  const wallet = await manualAccount(db);
  const moved = await entry(db, await capture(db));
  const waiting = await entry(db, await capture(db, randomUUID(), card, [], null, 'Fictional café'));
  const [target] = await preview(db, moved);
  const [waitingTarget] = await preview(db, waiting);
  const committed = randomUUID();
  const unconfirmed = randomUUID();
  const retired = randomUUID();
  assert.equal(await legacyMove(db, moved, target, committed), moved.id);
  const saved = await entry(db, moved.id);
  assert.equal(await checkMove(db, waiting, waitingTarget, unconfirmed), 'unconfirmed');
  await rows(db, 'insert into retired_manual_transaction_moves (transaction_id, request_id) values ($1,$2)', [waiting.id, retired]);
  await rows(db, 'update mintea_deploy.backend set revision = $1 where singleton', ['a'.repeat(40)]);

  const release = () => rows(db, 'select contract, revision from mintea_deploy.backend');
  let checkedMoveUpgrade = false;
  await install(async (path) => {
    if (path !== '20261225143000_bound_manual_transaction_moves.sql') return;
    assert.deepEqual(await release(), [{ contract: '20261225141500', revision: null }]);
    checkedMoveUpgrade = true;
  });
  assert.equal(checkedMoveUpgrade, true);
  assert.deepEqual(await release(), [{ contract: currentRelease, revision: null }]);
  assert.equal(await legacyMove(db, moved, target, committed), moved.id);
  assert.deepEqual(await entry(db, moved.id), saved);
  await assert.rejects(legacyMove(db, moved, target, randomUUID()), updateRequired);
  await assert.rejects(legacyMove(db, moved, target, committed, member), updateRequired);
  await assert.rejects(legacyMove(db, moved, { ...target, destination_revision: '2022-01-01' }, committed), updateRequired);
  assert.equal(await checkMove(db, moved, target, committed), 'moved');
  assert.equal(await move(db, moved, target, committed), moved.id);
  assert.equal((await entry(db, moved.id)).account_id, wallet);
  for (const requestId of [unconfirmed, retired]) {
    await assert.rejects(legacyMove(db, waiting, waitingTarget, requestId), updateRequired);
    assert.equal(await checkMove(db, waiting, waitingTarget, requestId), 'retired');
    assert.equal(await move(db, waiting, waitingTarget, requestId), null);
  }
  assert.deepEqual(await entry(db, waiting.id), waiting);
  assert.equal((await rows(db, "select to_regclass('public.retired_manual_transaction_moves') as name"))[0].name, null);
}, { deferFrom: '20261225143000_bound_manual_transaction_moves.sql' }));

test('a reviewed move preserves receipt access, tags and capture retry while changing only account activity', () => scenario(async (db, install) => {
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
  // Move an entry with an existing attachment after receipt intake is held.
  await install();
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
  const moveRequest = await prepare(db, original, target);
  assert.ok(moveRequest);
  assert.equal(await move(db, original, target, moveRequest), id);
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

  assert.equal(await move(db, original, target, moveRequest), id);
  assert.deepEqual(await pending(db, original), { review: null, expires: null });
  assert.deepEqual(await entry(db, id), moved);
  const [reverse] = await preview(db, moved);
  assert.equal(reverse.destination_id, card);
  const reverseRequest = await prepare(db, moved, reverse);
  assert.ok(reverseRequest);
  assert.equal(await move(db, moved, reverse, reverseRequest), id);
  assert.equal((await entry(db, id)).account_id, card);
  assert.equal(await move(db, original, target, moveRequest), null);
}, { deferFrom: '20261228085700_hold_new_receipt_attachments.sql', launchHold: true }));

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
    assert.equal(await prepare(db, tx, target, actor), null);
    assert.equal(await move(db, tx, target, randomUUID(), actor), null);
  }
  for (const account of [linked, cash, otherOwner, foreign, shared, usd]) {
    assert.equal(await prepare(db, tx, { ...target, destination_id: account,
      destination_revision: await accountRevision(db, account) }), null);
  }
  const issued = await prepare(db, tx, target);
  assert.ok(issued);
  await rows(db, "update accounts set name='Renamed wallet' where id=$1", [wallet]);
  assert.equal(await move(db, tx, target, issued), null);
  const [revised] = await preview(db, tx);
  const revisedId = await prepare(db, tx, revised);
  assert.ok(revisedId);
  await rows(db, "update transactions set notes='Updated after preview' where id=$1", [id]);
  assert.equal(await move(db, tx, revised, revisedId), null);

  const changed = await entry(db, id);
  const [reviewedBeforeDuplicate] = await preview(db, changed);
  const lastId = await prepare(db, changed, reviewedBeforeDuplicate);
  assert.ok(lastId);
  await capture(db, randomUUID(), wallet);
  assert.deepEqual(await preview(db, changed), []);
  assert.equal(await move(db, changed, reviewedBeforeDuplicate, lastId), null);
  assert.equal((await entry(db, id)).account_id, card);
}));

test('moves exclude split, transfer, linked bill and legacy entries and require the current MFA assurance', () => scenario(async (db) => {
  const wallet = await manualAccount(db);
  const id = await capture(db);
  const tx = await entry(db, id);
  const [target] = await preview(db, tx);
  const issued = await prepare(db, tx, target);
  assert.ok(issued);
  await rows(db, `insert into recurring_bill_plans(household_id,user_id,account_id,name,
    amount_cents,currency,cadence,anchor_date,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Fictional bill',2100,'CAD','monthly','2026-12-20',$4,array[$4::uuid])`, [home, owner, card, id]);
  assert.deepEqual(await preview(db, tx), []);
  assert.equal(await move(db, tx, target, issued), null);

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
  const moveRequest = await prepare(db, eligible, review);
  assert.ok(moveRequest);
  assert.equal(await move(db, eligible, review, moveRequest), eligible.id);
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
  await assert.rejects(prepare(db, restored, back), { code: '42501' });
  await assert.rejects(move(db, restored, back, randomUUID()), { code: '42501' });
  await db.exec('set role anon');
  try {
    await assert.rejects(rows(db, 'select * from preview_manual_transaction_move($1,$2)', [id, tx.revision]), { code: '42501' });
  } finally {
    await db.exec('reset role');
  }
}));
