import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, home, member, owner, rows, scenario } from './support/household.mjs';

async function account(db, name, user = owner) {
  return (await rows(db, `insert into accounts(household_id,owner_user_id,name,type,is_manual,visibility,is_asset,currency)
    values ($1,$2,$3,'depository',true,'family',true,'USD') returning id`, [home, user, name]))[0].id;
}

async function entry(db, accountId, cents, date, pending = false) {
  return (await rows(db, `insert into transactions(household_id,account_id,date,amount_cents,currency,description,is_pending)
    values ($1,$2,$3,$4,'USD','Savings transfer',$5) returning id`, [home, accountId, date, cents, pending]))[0].id;
}

async function pair(db, source, savings, cents = 1234) {
  const outgoing = await entry(db, source, -cents, '2020-01-31');
  const incoming = await entry(db, savings, cents, '2020-02-01');
  await db.query('update transactions set transfer_pair_id = case when id = $1::uuid then $2::uuid else $1::uuid end where id in ($1,$2)',
    [incoming, outgoing]);
  return { incoming, outgoing };
}

const get = async (db, id) => (await rows(db, 'select id,revision,saved_cents,monthly_cents from savings_goals where id=$1', [id]))[0];
const create = async (db, key) => (await rows(db, `select * from save_savings_goal(null,null,$1,'Goal',10000,4321,250,null)`, [key]))[0];
const link = (db, goal, accountId) => rows(db, 'select set_savings_goal_funding($1,$2,$3)', [goal.id, goal.revision, accountId]);
const candidates = (db, goal, limit = 12, before = null) => rows(db,
  'select incoming_id,outgoing_id,source_name,incoming_updated_at::text,outgoing_updated_at::text,posted_on::text,amount_cents from list_savings_transfer_candidates($1,$2,$3,$4,$5,$6)',
  [home, goal.id, goal.revision, before?.posted_on ?? null, before?.incoming_id ?? null, limit]);
const receipts = (db, goal, start = null, end = null) => rows(db,
  'select id,posted_on::text,amount_cents,status from list_savings_transfer_receipts($1,$2,$3,null,null,12,$4,$5)',
  [home, goal.id, goal.revision, start, end]);
const record = async (db, goal, review) => (await rows(db, 'select record_savings_transfer_receipt($1,$2,$3,$4,$5,$6,$7,$8,$9) as id',
  [home, goal.id, goal.revision, review.incoming_id, review.outgoing_id, review.incoming_updated_at,
    review.outgoing_updated_at, review.posted_on, review.amount_cents]))[0].id;
const remove = (db, goal, receiptId) => rows(db, 'select remove_savings_transfer_receipt($1,$2,$3,$4)', [home, goal.id, goal.revision, receiptId]);

test('only verified owned pairs can be reviewed and the receipt records original date and cents once without changing money', () => scenario(async (db) => {
  const source = await account(db, 'Personal checking');
  const savings = await account(db, 'Personal savings');
  const partner = await account(db, 'Partner checking', member);
  const legitimate = await pair(db, source, savings);
  await pair(db, partner, savings);
  await entry(db, savings, 4321, '2020-02-01', true);
  await entry(db, savings, 300, '2020-02-01');
  const before = await rows(db, 'select to_jsonb(t) as row from transactions t order by id');

  const goalId = await asUser(db, owner, async () => {
    const initial = await create(db, 'receipt-test-goal');
    await link(db, initial, savings);
    const goal = await get(db, initial.id);
    const [review, ...others] = await candidates(db, goal, 1);
    assert.deepEqual(others, []);
    assert.equal(review.incoming_id, legitimate.incoming);
    assert.equal(review.source_name, 'Personal checking');
    assert.equal(review.posted_on, '2020-02-01');
    assert.deepEqual(await candidates(db, goal, 1, review), []);
    await assert.rejects(record(db, goal, { ...review, amount_cents: 1 }), { code: '40001' });
    const receipt = await record(db, goal, review);
    assert.equal(await record(db, goal, review), receipt);
    const updated = await get(db, goal.id);
    assert.deepEqual(updated, { ...goal, revision: goal.revision + 1 });
    assert.deepEqual(await receipts(db, updated), [{ id: receipt, posted_on: '2020-02-01', amount_cents: 1234, status: 'verified' }]);
    assert.deepEqual(await receipts(db, updated, '2020-01-01', '2020-01-31'), []);
    assert.deepEqual(await candidates(db, updated), []);
    assert.deepEqual(await rows(db, 'select * from list_savings_contributions($1,$2,12,$3)', [home, null, goal.id]), []);
    await assert.rejects(remove(db, goal, receipt), { code: '40001' });
    return goal.id;
  });
  await asUser(db, member, async () => {
    await assert.rejects(receipts(db, { id: goalId, revision: 3 }), { code: '40001' });
    await assert.rejects(rows(db, 'select * from savings_goal_transfer_receipts'), /permission denied/);
  });
  assert.deepEqual(await rows(db, 'select to_jsonb(t) as row from transactions t order by id'), before);
}));

test('changes to either half, account access and unlinking are visible and the owner can remove the historical receipt', () => scenario(async (db) => {
  const source = await account(db, 'Checking');
  const savings = await account(db, 'Savings');
  const { incoming, outgoing } = await pair(db, source, savings, 501);
  let goal = await asUser(db, owner, async () => {
    const initial = await create(db, 'receipt-history-goal');
    await link(db, initial, savings);
    return get(db, initial.id);
  });
  const [stale] = await asUser(db, owner, () => candidates(db, goal));
  await db.query("update transactions set description='Transfer with an edited source' where id=$1", [outgoing]);
  await asUser(db, owner, async () => {
    await assert.rejects(record(db, goal, stale), { code: '40001' });
    const [review] = await candidates(db, goal);
    await record(db, goal, review);
    goal = await get(db, goal.id);
  });
  await db.query("update transactions set description='Transfer edited after capture' where id=$1", [outgoing]);
  await asUser(db, owner, async () => assert.equal((await receipts(db, goal))[0].status, 'transfer-changed'));
  await db.query(`update transactions set transfer_pair_id=null,
    deleted_at=case when id=$1::uuid then now() else null end where id in ($1,$2)`, [outgoing, incoming]);
  await asUser(db, owner, async () => assert.equal((await receipts(db, goal))[0].status, 'transfer-changed'));
  await db.query('update accounts set is_hidden=true where id=$1', [source]);
  await asUser(db, owner, async () => {
    const [historical] = await receipts(db, goal);
    assert.equal(historical.status, 'account-unavailable');
    await link(db, goal, null);
    const unlinked = await get(db, goal.id);
    assert.deepEqual(await receipts(db, unlinked), [{ ...historical, status: 'unlinked' }]);
    const other = await create(db, 'receipt-history-other-goal');
    await assert.rejects(record(db, other, stale), { code: '23505' });
    await remove(db, unlinked, historical.id);
    const removed = await get(db, goal.id);
    assert.equal(removed.saved_cents, goal.saved_cents);
    assert.deepEqual(await receipts(db, removed), []);
  });
}));
