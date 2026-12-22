import assert from 'node:assert/strict';
import test from 'node:test';

import { scenario, asUser, rows, owner, member, outsider, home, otherHome, cash } from './support/household.mjs';

const request = (number) => `dd990000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const list = (db, household = home) => rows(db, 'select * from list_family_savings_goals($1)', [household]);
async function activity(db, id, before = null, revision) {
  const version = revision ?? (await list(db)).find((goal) => goal.id === id)?.revision ?? 'unavailable';
  return rows(db, 'select id,amount_cents,recorded_on::text,contributor,mine from list_family_savings_activity($1,$2,$3,$4)',
    [home, id, version, before]);
}
const recipient = async (db, user) => (await rows(db,
  'select user_id,membership_token from household_members where user_id = $1 and household_id = $2', [user, home]))[0];

async function create(db, recipients, { key = request(1), name = 'Family trip', target = 12000 } = {}) {
  const [result] = await rows(db, 'select create_family_savings_goal($1,$2,$3,$4,$5) as id',
    [home, key, name, target, JSON.stringify(recipients)]);
  return result.id;
}

async function contribute(db, goal, key, cents) {
  const [entry] = await rows(db, 'select record_family_savings_contribution($1,$2,$3,$4,$5) as id',
    [home, goal.id, goal.revision, key, cents]);
  return entry.id;
}

const remove = (db, goal, entryId) => rows(db, 'select remove_family_savings_contribution($1,$2,$3,$4) as removed',
  [home, goal.id, goal.revision, entryId]);
const update = (db, goal, name, cents, stop = false) => rows(db, 'select update_family_savings_goal($1,$2,$3,$4,$5,$6) as changed',
  [home, goal.id, goal.revision, name, cents, stop]);
const removedContribution = { code: '22023', message: 'This contribution was already removed from the Family goal.' };

test('Family goals opt in recipients and never expose private goals, balances or request identifiers', () => scenario(async (db) => {
  const selected = await recipient(db, member);
  await db.query("update profiles set display_name = case when id = $1 then 'Avery' else 'Casey' end where id in ($1,$2)",
    [owner, member]);
  await asUser(db, owner, () => rows(db, "select save_savings_goal(null,null,'private-example-001','Private goal',9999,888,0,null)"));
  const goalId = await asUser(db, owner, async () => {
    assert.deepEqual(await list(db), []);
    await assert.rejects(create(db, []), /Family recipients/);
    await assert.rejects(create(db, [selected, selected]), /distinct Family recipients/);
    const created = await create(db, [selected]);
    assert.equal(await create(db, [selected]), created);
    await assert.rejects(create(db, [selected], { target: 12001 }), /already saved/);
    return created;
  });
  await asUser(db, outsider, async () => {
    await assert.rejects(list(db), /Family is unavailable/);
    assert.deepEqual(await list(db, otherHome), []);
    await assert.rejects(activity(db, goalId), /Family is unavailable/);
  });

  await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [home, outsider]);
  await db.query('update profiles set household_id = $1 where id = $2', [home, outsider]);
  await asUser(db, outsider, async () => {
    assert.deepEqual(await list(db), []);
    await assert.rejects(activity(db, goalId), /goal is unavailable/);
    await assert.rejects(contribute(db, { id: goalId, revision: 'guessed' }, request(10), 1), /goal is unavailable/);
  });

  await asUser(db, member, async () => {
    const [goal] = await list(db);
    assert.deepEqual({ ...goal, revision: undefined }, {
      id: goalId, name: 'Family trip', target_cents: 12000, saved_cents: 0, mine: false,
      participants: ['Avery', 'Casey'], revision: undefined,
    });
    assert.deepEqual(await rows(db, 'select name from savings_goals'), []);
    await assert.rejects(rows(db, 'select * from family_savings_goals'), /permission denied/);
    await assert.rejects(rows(db, 'select * from family_savings_goal_members'), /permission denied/);
    await assert.rejects(rows(db, 'select * from family_savings_goal_contributions'), /permission denied/);
    await assert.rejects(update(db, goal, 'Other target', 3), /Only the goal creator/);
    await assert.rejects(update(db, goal, null, null, true), /Only the goal creator/);
    const [recording] = await rows(db, "select (clock_timestamp() at time zone 'Etc/GMT+12')::date::text as day");
    const entry = await contribute(db, goal, request(11), 101);
    assert.equal(await contribute(db, goal, request(11), 101), entry);
    await assert.rejects(contribute(db, goal, request(11), 100), /already saved/);
    const [record] = await activity(db, goalId);
    const [now] = await rows(db, "select (clock_timestamp() at time zone 'Etc/GMT+12')::date::text as day");
    assert.ok([recording.day, now.day].includes(record.recorded_on), 'activity uses the household calendar');

    assert.deepEqual({ ...record, recorded_on: undefined }, {
      id: entry, amount_cents: 101, contributor: 'Casey', mine: true, recorded_on: undefined,
    });
  });
  await asUser(db, owner, async () => {
    const [preview] = await rows(db, 'select account_id,updated_at::text,visibility,audience_key from preview_family_account_visibility($1,$2)', [home, [cash]]);
    assert.deepEqual(await rows(db, 'select visibility from apply_family_account_visibility($1,$2,$3)', [
      home, preview.audience_key, JSON.stringify([{
        account_id: cash, expected_updated_at: preview.updated_at, expected_visibility: preview.visibility, visibility: 'private',
      }]),
    ]), [{ visibility: 'private' }]);
    const [goal] = await list(db);
    assert.equal(goal.saved_cents, 101);
    const [entry] = await activity(db, goalId);
    assert.equal(entry.mine, false);
    await assert.rejects(remove(db, goal, entry.id), /only your own contributions/);
    await assert.rejects(contribute(db, goal, request(12), 10000000000), /supported savings total/);
    await contribute(db, goal, request(13), 200);
    await assert.rejects(update(db, goal, 'Stale edit', 300), /goal changed/);
    const [latest] = await list(db);
    await update(db, latest, 'Family vacation', 13000);
    const [renamed] = await list(db);
    assert.equal(renamed.name, 'Family vacation');
    assert.equal(renamed.target_cents, 13000);
    assert.equal(renamed.saved_cents, 301);
  });
  await asUser(db, member, async () => {
    const [latest] = await list(db);
    const entry = (await activity(db, goalId)).find(({ mine }) => mine);
    assert.deepEqual(await remove(db, latest, entry.id), [{ removed: true }]);
    assert.deepEqual(await remove(db, latest, entry.id), [{ removed: true }]);
    await assert.rejects(contribute(db, latest, request(11), 101), removedContribution);
    assert.equal((await list(db))[0].saved_cents, 200);
    assert.equal((await activity(db, goalId)).length, 1);
  });
  await asUser(db, owner, async () => {
    const [latest] = await list(db);
    assert.deepEqual(await update(db, latest, null, null, true), [{ changed: true }]);
    assert.deepEqual(await list(db), []);
    assert.equal(await create(db, [selected]), goalId, 'a retried creation cannot revive a stopped goal');
    await assert.rejects(activity(db, goalId), /goal is unavailable/);
  });
  await asUser(db, member, async () => {
    assert.deepEqual(await list(db), []);
    await assert.rejects(activity(db, goalId), /goal is unavailable/);
  });
}));

test('the replay migration preserves existing contributions and verifies removed requests without reviving them', () => scenario(async (db, migrate) => {
  const selected = await recipient(db, member);
  const goalId = await asUser(db, owner, () => create(db, [selected]));
  const oldKey = request(30);
  const retainedKey = request(31);
  const { original, removed, retained, atMigration } = await asUser(db, member, async () => {
    const [original] = await list(db);
    const removed = await contribute(db, original, oldKey, 500);
    const [withRecorded] = await list(db);
    const retained = await contribute(db, withRecorded, retainedKey, 200);
    const [beforeRemoval] = await list(db);
    assert.deepEqual(await remove(db, beforeRemoval, removed), [{ removed: true }]);
    assert.equal(await contribute(db, original, oldKey, 500), removed);
    const [atMigration] = await list(db);
    assert.equal(atMigration.saved_cents, 200);
    return { original, removed, retained, atMigration };
  });

  await migrate();
  assert.deepEqual(await rows(db, `
    select has_function_privilege('anon', 'public.record_family_savings_contribution(uuid,uuid,text,uuid,bigint)', 'EXECUTE') as anon,
      has_function_privilege('authenticated', 'public.record_family_savings_contribution(uuid,uuid,text,uuid,bigint)', 'EXECUTE') as authenticated
  `), [{ anon: false, authenticated: true }]);
  await asUser(db, outsider, () => assert.rejects(contribute(db, original, oldKey, 500), { code: '42501' }));
  await asUser(db, member, async () => {
    assert.equal(await contribute(db, original, retainedKey, 200), retained);
    for (const snapshot of [original, atMigration]) {
      await assert.rejects(contribute(db, snapshot, oldKey, 500), removedContribution);
    }
    await assert.rejects(contribute(db, atMigration, oldKey, 400), { code: '40001' });
    assert.deepEqual(await list(db), [atMigration]);
    assert.deepEqual((await activity(db, goalId)).map(({ id, amount_cents }) => ({ id, amount_cents })), [
      { id: retained, amount_cents: 200 },
    ]);

    const added = await contribute(db, atMigration, request(32), 500);
    assert.notEqual(added, removed);
    assert.equal((await list(db))[0].saved_cents, 700);
    assert.deepEqual(new Set((await activity(db, goalId)).map(({ id }) => id)), new Set([retained, added]));
  });
}, { deferFrom: '20261221041000_reject_removed_family_contribution_replays.sql' }));

test('departures invalidate reviewed writes, remove activity from progress, and never revive on rejoin', () => scenario(async (db) => {
  const previousMember = await recipient(db, member);
  const goalId = await asUser(db, owner, () => create(db, [previousMember]));
  const oldGoal = (await asUser(db, member, () => list(db)))[0];
  await asUser(db, member, () => contribute(db, oldGoal, request(20), 701));
  const reviewed = (await asUser(db, owner, () => list(db)))[0];
  assert.equal(reviewed.saved_cents, 701);
  await db.query('delete from household_members where household_id = $1 and user_id = $2', [home, member]);
  await asUser(db, member, () => assert.rejects(activity(db, goalId), /Family is unavailable/));
  await asUser(db, owner, async () => {
    const [latest] = await list(db);
    assert.notEqual(latest.revision, reviewed.revision);
    assert.equal(latest.saved_cents, 0);
    assert.deepEqual(await activity(db, goalId), []);
    await assert.rejects(activity(db, goalId, null, reviewed.revision), /goal changed/);
    await assert.rejects(contribute(db, reviewed, request(21), 50), /goal changed/);
    await assert.rejects(create(db, [previousMember], { key: request(22) }), /audience changed/);
    await contribute(db, latest, request(23), 500);
  });

  await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [home, member]);
  const rejoined = await recipient(db, member);
  assert.notEqual(rejoined.membership_token, previousMember.membership_token);
  await asUser(db, member, async () => {
    assert.deepEqual(await list(db), []);
    await assert.rejects(activity(db, goalId), /goal is unavailable/);
  });
  const newGoal = await asUser(db, owner, () => create(db, [rejoined], { key: request(24) }));
  assert.deepEqual((await asUser(db, member, () => list(db))).map(({ id, saved_cents }) => ({ id, saved_cents })), [{ id: newGoal, saved_cents: 0 }]);

  await db.query("update household_members set role = 'owner' where household_id = $1 and user_id = $2", [home, member]);
  await db.query('delete from household_members where household_id = $1 and user_id = $2', [home, owner]);
  await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [otherHome, owner]);
  await db.query('update profiles set household_id = $1 where id = $2', [otherHome, owner]);
  assert.deepEqual(await asUser(db, member, () => list(db)), []);
  await asUser(db, member, () => assert.rejects(activity(db, newGoal), /goal is unavailable/));
  await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [home, owner]);
  await db.query('update profiles set household_id = $1 where id = $2', [home, owner]);
  assert.deepEqual(await asUser(db, member, () => list(db)), []);
  assert.deepEqual(await asUser(db, owner, () => list(db)), []);
}));

test('a recipient can leave a goal without leaving the Family', () => scenario(async (db) => {
  const selected = await recipient(db, member);
  const goalId = await asUser(db, owner, () => create(db, [selected]));
  const [original] = await asUser(db, member, () => list(db));
  await asUser(db, member, () => contribute(db, original, request(25), 901));
  const leave = (goal) => rows(db, 'select leave_family_savings_goal($1,$2,$3) as left',
    [home, goalId, goal.revision]);

  await asUser(db, member, async () => {
    await assert.rejects(leave(original), /goal changed/);
    const [latest] = await list(db);
    assert.deepEqual(await leave(latest), [{ left: true }]);
    assert.deepEqual(await list(db), []);
    await assert.rejects(activity(db, goalId), /goal is unavailable/);
    await assert.rejects(contribute(db, latest, request(26), 100), /goal is unavailable/);
  });
  assert.deepEqual(await recipient(db, member), selected);
  await asUser(db, owner, async () => {
    const [latest] = await list(db);
    assert.equal(latest.saved_cents, 0);
    assert.equal(latest.participants.length, 1);
    assert.deepEqual(await activity(db, goalId), []);
    await assert.rejects(leave(latest), /creator can stop sharing/);
    assert.equal(await create(db, [selected]), goalId);
  });
  assert.deepEqual(await asUser(db, member, () => list(db)), []);
}));

test('activity pagination preserves every entry and enrolled MFA blocks both reads and mutations', () => scenario(async (db) => {
  const selected = await recipient(db, member);
  const goalId = await asUser(db, owner, () => create(db, [selected]));
  const start = (await asUser(db, owner, () => list(db)))[0];
  await asUser(db, member, () => contribute(db, start, request(30), 101));
  await asUser(db, owner, () => assert.rejects(contribute(db, start, request(31), 202), /goal changed/));

  await asUser(db, owner, async () => {
    for (let index = 0; index < 26; index++) {
      const [goal] = await list(db);
      await contribute(db, goal, request(100 + index), 100);
    }
    assert.equal((await list(db))[0].saved_cents, 2701);
    const page = await activity(db, goalId);
    assert.equal(page.length, 25);
    const rest = await activity(db, goalId, page.at(-1).id);
    assert.equal(rest.length, 2);
    assert.equal(new Set([...page, ...rest].map(({ id }) => id)).size, 27);
  });

  await db.query("insert into auth.mfa_factors values ($1,'verified')", [member]);
  await asUser(db, member, async () => {
    await assert.rejects(list(db), /Verify your account/);
    await assert.rejects(activity(db, goalId), /Verify your account/);
    await assert.rejects(contribute(db, start, request(32), 404), /Verify your account/);
  });
  const session = request(33);
  await db.query("insert into auth.sessions values ($1,$2,'aal2')", [session, member]);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
  await asUser(db, member, async () => {
    const [goal] = await list(db);
    assert.equal(goal.saved_cents, 2701);
    assert.equal((await activity(db, goalId)).length, 25);
    await contribute(db, goal, request(32), 404);
  });
}));
