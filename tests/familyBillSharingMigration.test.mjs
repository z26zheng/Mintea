import assert from 'node:assert/strict';
import test from 'node:test';
import { billScheduleDates } from '../packages/core/src/domain/recurring.ts';
import { asUser, cash, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const migration = '20261221032000_review_family_bill_sharing.sql';
const viewer = '30bb0000-0000-4000-8000-000000000005';

async function addViewer(db) {
  await db.query("insert into auth.users (id,email) values ($1,'viewer@example.test')", [viewer]);
  await db.query("insert into profiles (id,household_id,display_name) values ($1,$2,'Viewer')", [viewer, home]);
  await db.query("insert into household_members (user_id,household_id,role) values ($1,$2,'viewer')", [viewer, home]);
}

const today = async (db) => (await rows(db, "select (now() at time zone timezone)::date::text as today from households where id=$1", [home]))[0].today;
const addBill = async (db, { reader = owner, name = 'Home internet', cadence = 'weekly', linked = null } = {}) =>
  (await rows(db, `insert into recurring_bill_plans(household_id,user_id,account_id,name,amount_cents,currency,cadence,anchor_date)
    values ($1,$2,$3,$4,1299,'CAD',$5,$6::date-2) returning id`, [home, reader, linked, name, cadence, await today(db)]))[0].id;
const preview = (db, plan, reader = owner) => asUser(db, reader, async () =>
  (await rows(db, 'select * from preview_family_bill_share($1,$2)', [home, plan]))[0]);
const list = (db, reader, householdId = home) => asUser(db, reader, () =>
  rows(db, 'select * from list_family_bill_shares($1)', [householdId]));
const audience = (review, ...people) => review.recipients.filter(({ user_id }) => people.includes(user_id))
  .map(({ user_id, membership_token }) => ({ user_id, membership_token }));
const publish = (db, plan, review, selected, reader = owner) => asUser(db, reader, async () =>
  (await rows(db, 'select publish_family_bill_share($1,$2,$3,$4) as id', [home, plan, review.revision, JSON.stringify(selected)]))[0].id);
const withdraw = (db, id, reader = owner) => asUser(db, reader, async () =>
  (await rows(db, 'select withdraw_family_bill_share($1,$2) as removed', [home, id]))[0].removed);
const dismiss = (db, id, reader = member) => asUser(db, reader, async () =>
  (await rows(db, 'select dismiss_family_bill_share($1,$2) as removed', [home, id]))[0].removed);

test('a populated upgrade leaves bills private and shares only reviewed schedules with named readers', () => scenario(async (db, upgrade) => {
  const plan = await addBill(db);
  const linked = await addBill(db, { name: 'Linked utility', linked: cash });
  await db.query("update profiles set display_name='Casey' where id=$1", [member]);
  await addViewer(db);
  await upgrade();
  assert.deepEqual(await list(db, member), []);
  assert.equal(await preview(db, linked), undefined);
  assert.equal(await preview(db, plan, member), undefined);
  await asUser(db, owner, async () => {
    assert.deepEqual((await rows(db, 'select id from list_family_bill_share_options($1)', [home])).map(({ id }) => id), [plan]);
    await assert.rejects(rows(db, 'select * from family_bill_shares'), { code: '42501' });
  });
  const review = await preview(db, plan);
  assert.deepEqual(review.recipients.map(({ display_name, email }) => [display_name, email]), [
    ['Casey', 'member@example.test'], ['Viewer', 'viewer@example.test'],
  ]);
  assert.equal(review.amount_cents, 1299);
  assert.equal(review.cadence, 'weekly');
  const [before] = await rows(db, 'select count(*)::int as count from notifications');
  await assert.rejects(publish(db, plan, review, []), { code: '22023' });
  await assert.rejects(publish(db, plan, review, audience(review, viewer), member), { code: '42501' });
  const id = await publish(db, plan, review, audience(review, member));
  await assert.rejects(publish(db, plan, review, audience(review, viewer)), { code: '40001' });
  assert.deepEqual(await list(db, viewer), []);
  assert.deepEqual(await list(db, outsider, otherHome), []);
  assert.deepEqual(await list(db, outsider), []);
  assert.deepEqual(await list(db, member), [{
    id, mine: false, plan_id: null, name: 'Home internet', amount_cents: 1299, currency: 'CAD', cadence: 'weekly',
    next_due_on: review.next_due_on, owner_name: null, recipient_count: null, status: 'shared',
  }]);
  assert.equal((await list(db, owner))[0].recipient_count, 1);
  assert.equal(await withdraw(db, id, member), false);
  assert.equal(await dismiss(db, id, owner), false);
  await asUser(db, member, async () => {
    assert.deepEqual(await rows(db, 'select id from recurring_bill_plans where id=$1', [plan]), []);
    assert.deepEqual(await rows(db, 'select nominal_date from recurring_bill_occurrences where bill_id=$1', [plan]), []);
    await assert.rejects(rows(db, 'select * from family_bill_share_readers'), { code: '42501' });
  });
  assert.equal(await dismiss(db, id), true);
  assert.deepEqual(await list(db, member), []);
  assert.equal((await list(db, owner))[0].status, 'no-recipients');
  assert.equal(await withdraw(db, id), true);
  assert.deepEqual(await list(db, owner), []);
  assert.deepEqual(await rows(db, 'select count(*)::int as count from notifications'), [before]);
}, { deferFrom: migration }));

test('owner review lists only active readers and becomes stale after a recipient dismisses', () => scenario(async (db) => {
  await addViewer(db);
  const plan = await addBill(db);
  const review = await preview(db, plan);
  const id = await publish(db, plan, review, audience(review, member));
  const managing = await preview(db, plan);
  assert.equal(await dismiss(db, id), true);
  await assert.rejects(publish(db, plan, managing, audience(managing, member, viewer)), { code: '40001' });
  assert.deepEqual(managing.recipients.filter((r) => r.already_shared).map((r) => r.user_id), [member]);
  assert.deepEqual(await list(db, member), []);
  const fresh = await preview(db, plan);
  assert.ok(fresh.recipients.every((r) => r.already_shared === false));
  await publish(db, plan, fresh, audience(fresh, viewer));
  await db.query("update recurring_bill_plans set amount_cents = 1350 where id = $1", [plan]);
  assert.ok((await preview(db, plan)).recipients.every((r) => r.already_shared === false));
  assert.equal(await preview(db, plan, viewer), undefined);
}));

test('a changed named audience or membership fails review, and rejoining never restores access', () => scenario(async (db) => {
  const plan = await addBill(db);
  const beforeRename = await preview(db, plan);
  await db.query("update profiles set display_name='New name' where id=$1", [member]);
  await assert.rejects(publish(db, plan, beforeRename, audience(beforeRename, member)), { code: '40001' });

  const first = await preview(db, plan);
  await publish(db, plan, first, audience(first, member));
  assert.equal((await list(db, member)).length, 1);
  await addViewer(db);
  assert.deepEqual(await list(db, viewer), []);
  const beforeRejoin = await preview(db, plan);
  await db.query('delete from household_members where household_id=$1 and user_id=$2', [home, member]);
  await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [home, member]);
  assert.deepEqual(await list(db, member), []);
  await assert.rejects(publish(db, plan, beforeRejoin, audience(beforeRejoin, member)), { code: '40001' });
  const current = await preview(db, plan);
  const id = await publish(db, plan, current, audience(current, member, viewer));
  assert.equal(await dismiss(db, id), true);
  assert.deepEqual(await list(db, member), []);
  assert.equal((await list(db, viewer)).length, 1);
}));

test('moving or reverting a bill date or value invalidates its previous share on legacy writes', () => scenario(async (db) => {
  const plan = await addBill(db);
  const original = await preview(db, plan);
  const nominal = original.next_due_on;
  await asUser(db, owner, async () => {
    await rows(db, `insert into recurring_bill_occurrences(bill_id,nominal_date,moved_date,status)
      values ($1,$2,$2::date+1,'expected')`, [plan, nominal]);
  });
  await assert.rejects(publish(db, plan, original, audience(original, member)), { code: '40001' });
  const moved = await preview(db, plan);
  assert.equal(Date.parse(moved.next_due_on) - Date.parse(nominal), 86_400_000);
  await publish(db, plan, moved, audience(moved, member));
  assert.deepEqual((await list(db, member))[0].next_due_on, moved.next_due_on);
  await db.transaction(async (tx) => asUser(tx, owner, async () => {
    await rows(tx, "update recurring_bill_occurrences set status='paid' where bill_id=$1", [plan]);
    await rows(tx, "update recurring_bill_occurrences set status='expected' where bill_id=$1", [plan]);
  }));
  assert.deepEqual(await list(db, member), []);
  assert.equal((await list(db, owner))[0].status, 'needs-review');
  const fresh = await preview(db, plan);
  const id = await publish(db, plan, fresh, audience(fresh, member));
  await db.transaction(async (tx) => asUser(tx, owner, async () => {
    await rows(tx, 'update recurring_bill_plans set amount_cents=1500 where id=$1', [plan]);
    await rows(tx, 'update recurring_bill_plans set amount_cents=1299 where id=$1', [plan]);
  }));
  assert.deepEqual(await list(db, member), []);
  assert.equal(await withdraw(db, id), true);
  const reviewedBeforeRevert = await preview(db, plan);
  await db.transaction(async (tx) => asUser(tx, owner, async () => {
    await rows(tx, "update recurring_bill_plans set name='Different' where id=$1", [plan]);
    await rows(tx, "update recurring_bill_plans set name='Home internet' where id=$1", [plan]);
  }));
  await assert.rejects(publish(db, plan, reviewedBeforeRevert, audience(reviewedBeforeRevert, member)), { code: '40001' });
  const last = await preview(db, plan);
  await publish(db, plan, last, audience(last, member));
  await db.query("update households set timezone='UTC' where id=$1", [home]);
  await db.query("update households set timezone='Etc/GMT+12' where id=$1", [home]);
  assert.deepEqual(await list(db, member), []);
  const beforeRemoval = await preview(db, plan);
  await publish(db, plan, beforeRemoval, audience(beforeRemoval, member));
  await asUser(db, owner, () => rows(db, 'delete from recurring_bill_plans where id=$1', [plan]));
  assert.deepEqual(await list(db, member), []);
  assert.deepEqual(await list(db, owner), []);
}));

test('next scheduled dates agree with the Bills calendar for weekly, annual and clipped monthly anchors', () => scenario(async (db) => {
  for (const { cadence, anchor, day, start } of [
    { cadence: 'monthly', anchor: '2026-02-28', day: 31, start: '2026-03-01' },
    { cadence: 'annual', anchor: '2024-02-29', day: null, start: '2025-02-01' },
    { cadence: 'quarterly', anchor: '2026-01-31', day: 31, start: '2026-05-01' },
    { cadence: 'biweekly', anchor: '2026-01-05', day: null, start: '2026-11-01' },
    { cadence: 'once', anchor: '2026-01-05', day: null, start: '2026-11-01' },
  ]) {
    const plan = await addBill(db, { name: cadence, cadence });
    await db.query('update recurring_bill_plans set anchor_date=$2, month_anchor_day=$3 where id=$1', [plan, anchor, day]);
    const [sql] = await rows(db, 'select family_bill_next_due(plan,$2)::text as due from recurring_bill_plans plan where id=$1', [plan, start]);
    const expected = billScheduleDates({ anchor_date: anchor, cadence, month_anchor_day: day }, { start, end: '2027-01-01' })[0] ?? null;
    assert.equal(sql.due, expected, cadence);
  }
}));

test('MFA, Family exit and sign-in deletion remove access without touching other members’ schedules', () => scenario(async (db) => {
  const plan = await addBill(db, { reader: member, name: 'Member bill' });
  const privatePlan = await addBill(db, { name: 'Owner bill' });
  const original = await preview(db, privatePlan);
  await publish(db, privatePlan, original, audience(original, member));
  const reviewed = await preview(db, plan, member);
  const shared = await publish(db, plan, reviewed, audience(reviewed, owner), member);
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [member]);
  assert.deepEqual(await list(db, member), []);
  await assert.rejects(dismiss(db, shared), { code: '42501' });
  assert.equal(await preview(db, plan, member), undefined);
  const [session] = await rows(db, "insert into auth.sessions (id,user_id,aal) values (gen_random_uuid(),$1,'aal2') returning id", [member]);
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ aal: 'aal2', session_id: session.id })]);
  assert.equal((await list(db, member)).length, 2);
  await db.exec('reset request.jwt.claims');

  const [prepared] = await rows(db, 'select prepare_account_deletion($1) as result', [member]);
  assert.equal(prepared.result.blockedReason, null);
  assert.equal((await list(db, owner)).length, 1);
  const [finished] = await rows(db, 'select finish_account_deletion($1) as result', [member]);
  assert.equal(finished.result.outcome, 'left-household');
  assert.deepEqual(await rows(db, 'select id from family_bill_shares where id=$1', [shared]), []);
  assert.deepEqual(await rows(db, 'select id from recurring_bill_plans where id=$1', [privatePlan]), [{ id: privatePlan }]);
  assert.deepEqual(await rows(db, 'select share_id from family_bill_share_readers where reader_id=$1', [member]), []);
}));

test('receiving a Family schedule does not block leaving and access is removed by the real exit flow', () => scenario(async (db) => {
  const plan = await addBill(db);
  const review = await preview(db, plan);
  const id = await publish(db, plan, review, audience(review, member));
  assert.equal((await list(db, member)).length, 1);
  const [exit] = await asUser(db, member, () => rows(db, 'select * from preview_family_exit($1)', [home]));
  assert.equal(exit.status, 'ready');
  const [left] = await asUser(db, member, () => rows(db, 'select household_id from commit_family_exit($1,$2)', [home, exit.revision]));
  assert.notEqual(left.household_id, home);
  assert.deepEqual(await list(db, member), []);
  assert.deepEqual(await list(db, member, left.household_id), []);
  assert.equal((await list(db, owner))[0].status, 'no-recipients');
  assert.equal(await withdraw(db, id), true);
}));
