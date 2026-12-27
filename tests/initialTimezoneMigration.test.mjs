import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, member, owner, outsider, otherHome, home, rows, scenario } from './support/household.mjs';

const initialize = (db, user, zone) => asUser(db, user, async () =>
  (await rows(db, 'select initialize_reporting_timezone($1) as changed', [zone]))[0].changed);
const zoneFor = async (db, user) => (await rows(db,
  `select h.id, h.timezone, p.timezone as profile_zone, h.initial_timezone_pending as pending
    from households h join profiles p on p.household_id=h.id where p.id=$1`, [user]))[0];

async function signup(db, metadata = {}) {
  const id = crypto.randomUUID();
  await db.exec('alter table auth.users enable trigger on_auth_user_created');
  await db.query('insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,$3)',
    [id, id + '@example.test', metadata]);
  return id;
}

test('zone adoption runs once for a new signup missing a zone and preserves deliberate UTC', async () => {
  await scenario(async (db) => {
    const oauth = await signup(db);
    const { id } = await zoneFor(db, oauth);
    assert.deepEqual(await zoneFor(db, oauth), { id, timezone: 'UTC', profile_zone: 'UTC', pending: true });
    await assert.rejects(initialize(db, oauth, 'Impossible/Zone'), /Invalid reporting time zone/);
    assert.equal(await initialize(db, oauth, 'Europe/London'), true);
    assert.deepEqual(await zoneFor(db, oauth), { id, timezone: 'Europe/London', profile_zone: 'Europe/London', pending: false });
    assert.equal(await initialize(db, oauth, 'Europe/Paris'), false);

    const initialUTC = await signup(db, { timezone: 'UTC' });
    const firstDeviceUTC = await signup(db);
    const byChoice = await signup(db);
    assert.equal(await initialize(db, firstDeviceUTC, 'UTC'), false);
    await asUser(db, byChoice, () => rows(db, "select set_reporting_timezone('UTC')"));
    for (const user of [initialUTC, firstDeviceUTC, byChoice, outsider]) {
      assert.equal(await initialize(db, user, 'America/Los_Angeles'), false);
      assert.equal((await zoneFor(db, user)).timezone, 'UTC');
    }
  });
});

test('a family or saved irregular plan cannot be mistaken for an empty signup household', async () => {
  await scenario(async (db) => {
    await db.query("update public.households set timezone='UTC' where id=$1", [home]);
    await db.query('update public.households set initial_timezone_pending=true where id=$1', [home]);
    assert.equal(await initialize(db, member, 'America/New_York'), false);
    assert.equal((await zoneFor(db, owner)).timezone, 'UTC');
    assert.equal((await zoneFor(db, outsider)).id, otherHome);
    const invited = await signup(db);
    const { id } = await zoneFor(db, invited);
    assert.equal((await rows(db, 'select household_has_unmovable_resources($1,$2) as used', [id, invited]))[0].used, false);
    await db.query(`insert into budget_irregular_targets
        (household_id, category_id, start_month, due_month, target_cents)
      select household_id, id, '2026-12-01', '2027-04-01', 32500 from categories
      where household_id=$1 and name='Groceries'`, [id]);
    assert.equal((await rows(db, 'select household_has_unmovable_resources($1,$2) as used', [id, invited]))[0].used, true);
    assert.equal(await initialize(db, invited, 'America/Chicago'), false);
    assert.equal((await zoneFor(db, invited)).timezone, 'UTC');
  });
});
