import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const changeZone = (db, viewer, scope, expectedZone, nextZone) => asUser(db, viewer, async () =>
  (await rows(db, 'select set_reviewed_reporting_timezone($1,$2,$3,$4) as saved',
    [scope.user, scope.household, expectedZone, nextZone]))[0].saved);

const changePhone = (db, viewer, item, scope, expected, next) => asUser(db, viewer, async () =>
  (await rows(db, 'select set_reviewed_plaid_phone($1,$2,$3,$4,$5) as saved',
    [item, scope.household, scope.user, expected, next]))[0].saved);

test('a reporting zone save compares the reviewed value, household and reader before updating every member', async () => {
  await scenario(async (db) => {
    const ownerScope = { user: owner, household: home };
    const memberScope = { user: member, household: home };
    const initial = 'Etc/GMT+12';
    assert.equal(await changeZone(db, outsider, ownerScope, initial, 'Europe/London'), false);
    assert.equal(await changeZone(db, owner, { user: owner, household: otherHome }, 'UTC', 'Europe/London'), false);
    assert.equal(await changeZone(db, owner, ownerScope, initial, 'Europe/London'), true);
    assert.equal(await changeZone(db, member, memberScope, initial, 'America/Chicago'), false);
    assert.equal(await changeZone(db, member, memberScope, 'Europe/London', 'America/Chicago'), true);
    assert.deepEqual(await rows(db, 'select distinct timezone from profiles where household_id=$1', [home]),
      [{ timezone: 'America/Chicago' }]);
    assert.deepEqual(await rows(db, 'select timezone from households where id=$1', [home]), [{ timezone: 'America/Chicago' }]);
    assert.deepEqual(await rows(db, 'select timezone from households where id=$1', [otherHome]), [{ timezone: 'UTC' }]);

    // The prior value still matches the former household, but the user moved
    // to a different active profile household since opening the editor.
    await db.query('update profiles set household_id=$1 where id=$2', [otherHome, member]);
    assert.equal(await changeZone(db, member, memberScope, 'America/Chicago', 'Europe/Paris'), false);
    assert.equal((await rows(db, "select has_function_privilege('anon', 'public.set_reviewed_reporting_timezone(uuid,uuid,text,text)', 'execute') as permitted"))[0].permitted, false);
  });
});

test('a phone label save is owner scoped, safely compares nulls, and rejects stale removals and edits', async () => {
  await scenario(async (db) => {
    const { id: item } = (await rows(db, `insert into plaid_items (household_id, owner_user_id, plaid_item_id)
      values ($1, $2, 'test-phone-scope') returning id`, [home, owner]))[0];
    const scope = { user: owner, household: home };
    const original = '+14155550100';
    const replacement = '+14155550101';
    assert.equal(await changePhone(db, member, item, scope, null, original), false);
    assert.equal(await changePhone(db, owner, item, { ...scope, household: otherHome }, null, original), false);
    assert.equal(await changePhone(db, owner, item, scope, null, original), true);
    assert.equal(await changePhone(db, owner, item, scope, null, replacement), false);
    assert.equal(await changePhone(db, owner, item, scope, original, replacement), true);
    assert.equal(await changePhone(db, owner, item, scope, original, null), false);
    assert.equal(await changePhone(db, owner, item, scope, replacement, null), true);
    assert.deepEqual(await rows(db, 'select plaid_phone_number from plaid_items where id=$1', [item]), [{ plaid_phone_number: null }]);
    await assert.rejects(changePhone(db, owner, item, scope, null, 'invalid'), /Enter a valid phone number/);

    await db.query('update profiles set household_id=$1 where id=$2', [otherHome, owner]);
    assert.equal(await changePhone(db, owner, item, scope, null, replacement), false);
    assert.equal((await rows(db, "select has_function_privilege('anon', 'public.set_reviewed_plaid_phone(uuid,uuid,uuid,text,text)', 'execute') as permitted"))[0].permitted, false);
  });
});
