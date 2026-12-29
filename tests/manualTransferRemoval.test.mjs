import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, card, cash, home, linked, member, outsider, owner, rows, scenario } from './support/household.mjs';

const requestId = 'f7850000-0000-4000-8000-000000000001';
const differentRequest = 'f7850000-0000-4000-8000-000000000002';
const stale = { code: '40001' };
const capture = async (db, request = 'transfer-to-remove', amount = 28345, destination = card) => (await asUser(db, owner, () => rows(db, `
  select transaction_id as outgoing, counterpart_id as incoming
    from capture_manual_transaction($1,$2,'transfer',$3,'CAD',
      (now() at time zone 'Etc/GMT+12')::date - 1,$4,'Card payment',null,null,'{}',$5,'family','private')
`, [home, request, cash, amount, destination])))[0];
const preview = (db, id, viewer = owner) => asUser(db, viewer, () => rows(db, 'select * from preview_manual_transfer_removal($1)', [id]));
const remove = (db, id, revision, request = requestId, viewer = owner) => asUser(db, viewer, () =>
  rows(db, 'select remove_reviewed_manual_transfer($1,$2,$3)', [id, revision, request]));
const entries = (db, pair) => rows(db, `
  select id, amount_cents, transfer_pair_id, deleted_at::text, is_hidden from transactions where id in ($1,$2) order by id
`, [pair.outgoing, pair.incoming]);
const saveStatement = async (db, reader = owner) => (await asUser(db, reader, () => rows(db, `
  select save_reviewed_card_statement($1,$2,$3,'CAD',
    (now() at time zone 'Etc/GMT+12')::date - 2,(now() at time zone 'Etc/GMT+12')::date,
    28345,2000,null,null,null) as id
`, [home, card, cash])))[0].id;
const readStatementPlan = async (db, id, reader = owner) => (await asUser(db, reader, () => rows(db, `
  select id, anchor_date::text, updated_at::text from recurring_bill_plans where id=$1
`, [id])))[0];
const ignorePayment = (db, reader, plan, paymentId) => asUser(db, reader, () => rows(db, `
  select save_reviewed_bill_occurrence($1,$2,$3,null,'expected',null,array[$4::uuid]) as saved
`, [plan.id, plan.updated_at, plan.anchor_date, paymentId]));

test('removing a reviewed recorded transfer archives both legs together and replays only the same request', () => scenario(async (db) => {
  const pair = await capture(db);
  const planId = await saveStatement(db);
  const plan = await readStatementPlan(db, planId);
  const matchedPayments = () => asUser(db, owner, () => rows(db, 'select bill_id, payment_id from read_card_statement_payment_matches($1)', [home]));
  assert.deepEqual(await matchedPayments(), [{ bill_id: plan.id, payment_id: pair.outgoing }]);

  const [review] = await preview(db, pair.incoming);
  assert.deepEqual(await preview(db, pair.outgoing), [review]);
  assert.equal(review.source_id, pair.outgoing);
  assert.equal(review.source_account_id, cash);
  assert.equal(review.destination_id, pair.incoming);
  assert.equal(review.destination_account_id, card);
  assert.equal(review.blocked_reason, null);

  const balances = () => rows(db, 'select id,current_balance_cents,updated_at from accounts where id in ($1,$2) order by id', [cash, card]);
  const history = () => rows(db, 'select id,balance_cents,created_at from account_balances where account_id in ($1,$2) order by id', [cash, card]);
  const planDetails = () => rows(db, 'select * from recurring_bill_plans where id=$1', [plan.id]);
  const before = await balances();
  const snapshots = await history();
  const beforePlans = await planDetails();
  await remove(db, pair.incoming, review.review_revision);
  const removed = await entries(db, pair);
  assert.equal(removed.length, 2);
  assert.ok(removed.every((entry) => entry.deleted_at !== null && entry.is_hidden && entry.transfer_pair_id === null));
  assert.equal(removed[0].deleted_at, removed[1].deleted_at);
  assert.deepEqual(removed.map(({ amount_cents }) => amount_cents).sort((a, b) => a - b), [-28345, 28345]);
  await remove(db, pair.incoming, review.review_revision);
  await assert.rejects(remove(db, pair.incoming, review.review_revision, differentRequest), stale);
  await assert.rejects(remove(db, pair.incoming, review.review_revision + ' ', requestId), stale);
  await assert.rejects(remove(db, pair.outgoing, review.review_revision), stale);
  await assert.rejects(capture(db), { code: '23505' });
  const other = await capture(db, 'other-transfer-to-keep', 500);
  const [otherReview] = await preview(db, other.outgoing);
  await assert.rejects(remove(db, other.outgoing, otherReview.review_revision), { code: '40001', message: /another transfer/ });
  await asUser(db, owner, async () => {
    await rows(db, 'select unlink_transfer_pair($1)', [other.outgoing]);
    await rows(db, `
      insert into recurring_bill_plans (
        household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date, source_payment_id, evidence_ids
      ) values ($1,$2,$3,'Tracked payment',500,'CAD','monthly','2026-12-10',$4,array[$4::uuid])
    `, [home, owner, cash, other.outgoing]);
    await rows(db, 'select link_transfer_pair($1,$2)', [other.outgoing, other.incoming]);
  });
  const [withEvidence] = await preview(db, other.outgoing);
  assert.equal(withEvidence.blocked_reason, 'linked-activity');
  await assert.rejects(remove(db, other.outgoing, withEvidence.review_revision, differentRequest),
    { ...stale, message: /used by other activity/ });
  assert.ok((await entries(db, other)).every(({ deleted_at }) => deleted_at === null));
  assert.deepEqual(await entries(db, pair), removed);
  assert.deepEqual(await preview(db, pair.incoming), []);
  assert.deepEqual(await balances(), before);
  assert.deepEqual(await history(), snapshots);
  assert.deepEqual(await planDetails(), beforePlans);
  assert.deepEqual(await matchedPayments(), []);
  await assert.rejects(ignorePayment(db, owner, plan, pair.outgoing), { ...stale, message: /payment changed or is unavailable/ });
  await asUser(db, owner, () => assert.rejects(rows(db, `
    insert into recurring_bill_occurrences (bill_id,nominal_date,ignored_payment_ids)
    values ($1,$2,array[$3::uuid])
  `, [planId, plan.anchor_date, pair.outgoing]), stale));
  assert.deepEqual(await rows(db, 'select * from recurring_bill_occurrences where bill_id=$1', [planId]), []);
  assert.deepEqual(await rows(db, 'select transaction_id from manual_transaction_removal_undos'), []);
}));

test('a stale leg, account, or newly attached receipt blocks paired removal without touching either side', () => scenario(async (db, install) => {
  const pair = await capture(db);
  const [review] = await preview(db, pair.outgoing);
  const [receipt] = await rows(db, `insert into transaction_receipts (transaction_id,household_id,owner_user_id,content_type,size_bytes)
    values ($1,$2,$3,'application/pdf',100) returning id`, [pair.incoming, home, owner]);
  // A receipt attached after review still blocks removal after the intake hold.
  await install();
  assert.equal((await preview(db, pair.outgoing))[0].blocked_reason, 'receipt');
  await assert.rejects(remove(db, pair.outgoing, review.review_revision), { code: '40001', message: /has a receipt/ });
  assert.deepEqual(await rows(db, 'select id from transaction_receipts where id=$1', [receipt.id]), [receipt]);
  assert.ok((await entries(db, pair)).every((entry) => entry.deleted_at === null));
  await db.query('delete from transaction_receipts where id=$1', [receipt.id]);

  const [initial] = await preview(db, pair.outgoing);
  await db.query("update transactions set notes='A new memo' where id=$1", [pair.incoming]);
  await assert.rejects(remove(db, pair.outgoing, initial.review_revision), stale);

  const [latest] = await preview(db, pair.outgoing);
  await db.query("update accounts set name='Renamed card' where id=$1", [card]);
  await assert.rejects(remove(db, pair.outgoing, latest.review_revision), stale);

  const [visible] = await preview(db, pair.outgoing);
  await db.query('update accounts set is_hidden=true where id=$1', [card]);
  await assert.rejects(remove(db, pair.outgoing, visible.review_revision), stale);
  assert.deepEqual(await preview(db, pair.outgoing), []);
  await db.query('update accounts set is_hidden=false where id=$1', [card]);
  const [restored] = await preview(db, pair.outgoing);
  await remove(db, pair.outgoing, restored.review_revision);
  const removed = await entries(db, pair);
  assert.ok(removed.every((entry) => entry.deleted_at !== null));

  await db.query('update accounts set is_hidden=true where id=$1', [card]);
  await remove(db, pair.outgoing, restored.review_revision);
  await assert.rejects(remove(db, pair.outgoing, restored.review_revision, differentRequest), stale);
  await db.query('update household_members set membership_token=gen_random_uuid() where household_id=$1 and user_id=$2', [home, owner]);
  await assert.rejects(remove(db, pair.outgoing, restored.review_revision), stale);
  assert.deepEqual(await entries(db, pair), removed);
}, { deferFrom: '20261228085700_hold_new_receipt_attachments.sql', launchHold: true }));

test('private bill payment rejections neither block pair removal nor expose the other reader’s bill', () => scenario(async (db) => {
  const pair = await capture(db);
  await db.query("update accounts set visibility='family' where id=$1", [card]);
  const plan = await readStatementPlan(db, await saveStatement(db, member), member);
  const [review] = await preview(db, pair.outgoing);
  const readRejection = (reader) => asUser(db, reader, () => rows(db, `
    select status, ignored_payment_ids, updated_at::text from recurring_bill_occurrences where bill_id=$1
  `, [plan.id]));

  assert.equal(await readStatementPlan(db, plan.id), undefined);
  assert.deepEqual(await readRejection(owner), []);
  assert.deepEqual(await ignorePayment(db, member, plan, pair.outgoing), [{ saved: true }]);
  const [rejection] = await readRejection(member);
  assert.deepEqual(rejection.ignored_payment_ids, [pair.outgoing]);
  assert.deepEqual(await preview(db, pair.outgoing), [review]);
  await remove(db, pair.outgoing, review.review_revision);
  assert.ok((await entries(db, pair)).every((entry) => entry.deleted_at !== null));
  assert.deepEqual(await readRejection(owner), []);
  assert.deepEqual(await readRejection(member), [rejection]);

  const latest = await readStatementPlan(db, plan.id, member);
  assert.deepEqual(await asUser(db, member, () => rows(db, `
    select save_reviewed_bill_occurrence($1,$2,$3,$4,'skipped',null,array[$5::uuid]) as saved
  `, [plan.id, latest.updated_at, plan.anchor_date, rejection.updated_at, pair.outgoing])), [{ saved: true }]);
}));

test('owned manual investment transfers can be removed without changing the balance or cash-flow journal', () => scenario(async (db) => {
  const [investment] = await asUser(db, owner, () => rows(db, `
    select id from create_manual_account_in_currency(
      $1,'manual-investment-for-transfer','Portfolio','investment',true,83000,'CAD','private','USD'
    )
  `, [home]));
  const pair = await capture(db, 'portfolio-transfer-capture', 5000, investment.id);
  await asUser(db, owner, () => rows(db, `
    insert into investment_cash_flows (account_id, create_request_id, flow_date, direction, currency, amount_cents)
    values ($1, 'investment-flow-review', (now() at time zone 'Etc/GMT+12')::date - 1, 'deposit', 'CAD', 5000)
  `, [investment.id]));
  const investmentRecords = () => rows(db, `
    select current_balance_cents, (select jsonb_agg(to_jsonb(flow)) from investment_cash_flows flow where account_id=$1) as journal
    from accounts where id=$1
  `, [investment.id]);
  const before = await investmentRecords();
  const [review] = await preview(db, pair.incoming);
  assert.equal(review.destination_account_id, investment.id);
  await remove(db, pair.incoming, review.review_revision);
  assert.ok((await entries(db, pair)).every((entry) => entry.deleted_at !== null && entry.transfer_pair_id === null));
  assert.deepEqual(await investmentRecords(), before);
}));

test('only the active owner can remove captured pairs, and bank matches retain reviewed single-entry removal', () => scenario(async (db) => {
  const pair = await capture(db);
  await db.query("update accounts set visibility='family' where id=$1", [card]);
  const [shared] = await preview(db, pair.outgoing);
  await asUser(db, member, async () => assert.equal((await entries(db, pair)).length, 2));
  for (const reader of [member, outsider]) {
    assert.deepEqual(await preview(db, pair.outgoing, reader), []);
    await assert.rejects(remove(db, pair.outgoing, shared.review_revision, requestId, reader), stale);
  }
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  assert.deepEqual(await preview(db, pair.outgoing), []);
  await assert.rejects(remove(db, pair.outgoing, shared.review_revision), { code: '42501' });
  await db.query('delete from auth.mfa_factors where user_id=$1', [owner]);
  await db.query('update household_members set membership_token=gen_random_uuid() where household_id=$1 and user_id=$2', [home, owner]);
  await assert.rejects(remove(db, pair.outgoing, shared.review_revision), stale);
  assert.ok((await entries(db, pair)).every(({ deleted_at }) => deleted_at === null));

  const [outgoing] = await rows(db, `insert into transactions (household_id,account_id,date,amount_cents,currency,description)
    values ($1,$2,'2026-12-10',-2575,'CAD','Cash out') returning id`, [home, cash]);
  const [incoming] = await rows(db, `insert into transactions (household_id,account_id,date,amount_cents,currency,description)
    values ($1,$2,'2026-12-10',2575,'CAD','Bank transfer') returning id`, [home, linked]);
  await asUser(db, owner, () => rows(db, 'select link_transfer_pair($1,$2)', [outgoing.id, incoming.id]));
  assert.deepEqual(await preview(db, outgoing.id), []);
  await assert.rejects(remove(db, outgoing.id, shared.review_revision), stale);
  const reviewed = await rows(db, 'select id,updated_at::text from transactions where id in ($1,$2)', [outgoing.id, incoming.id]);
  await asUser(db, owner, () => rows(db, "select apply_reviewed_transaction_action('remove',$1,$2)", [outgoing.id, JSON.stringify(reviewed)]));
  assert.deepEqual(await rows(db, 'select transfer_pair_id,deleted_at from transactions where id=$1', [incoming.id]),
    [{ transfer_pair_id: null, deleted_at: null }]);
  assert.ok((await rows(db, 'select deleted_at from transactions where id=$1', [outgoing.id]))[0].deleted_at);
}));
