import test from 'node:test';
import assert from 'node:assert/strict';
import { scenario, asUser, rows, owner, member, outsider, home, otherHome, linked } from './support/household.mjs';

test('members see institution status without getting the owner’s phone number or provider fields', () => scenario(async (db) => {
  const [item] = await rows(db, `insert into public.plaid_items
    (household_id, owner_user_id, plaid_item_id, institution_name, status, plaid_phone_number,
      error_message, transactions_cursor)
    values ($1, $2, 'bank-fixture', 'Example', 'login_required', '+12025550109', 'detail', 'cursor') returning id`, [home, owner]);
  await db.query('update accounts set plaid_item_id = $1 where id = $2', [item.id, linked]);
  const visible = () => rows(db, 'select * from public.get_visible_bank_connections()');
  await asUser(db, owner, async () => {
    const [connection] = await visible();
    assert.equal(connection.plaid_phone_number, '+12025550109');
    assert.equal(connection.error_message, 'detail');
    assert.equal('transactions_cursor' in connection, false);
    await db.query("update plaid_items set plaid_phone_number = '+12025550108' where id = $1", [item.id]);
    await assert.rejects(db.query("update plaid_items set status = 'good'"), /permission denied/);
  });
  await asUser(db, member, async () => {
    const [connection] = await visible();
    assert.equal(connection.institution_name, 'Example');
    assert.equal(connection.status, 'login_required');
    assert.equal(connection.plaid_phone_number, null);
    assert.equal(connection.error_message, null);
    assert.equal('plaid_item_id' in connection, false);
    assert.deepEqual(await rows(db, 'select * from plaid_items'), []);
    assert.deepEqual(await rows(db, 'update plaid_items set plaid_phone_number = null returning id'), []);
  });
  await asUser(db, outsider, async () => assert.deepEqual(await visible(), []));
  await asUser(db, owner, () => db.query("update accounts set visibility = 'private' where id = $1", [linked]));
  await asUser(db, member, async () => assert.deepEqual(await visible(), []));
  await asUser(db, owner, async () => assert.equal((await visible())[0].plaid_phone_number, '+12025550108'));
}));

test('profile editing is limited to the viewer’s name and cannot replace membership or the calendar', () => scenario(async (db) => {
  await asUser(db, member, async () => {
    assert.deepEqual(await rows(db, "update profiles set display_name = 'Jo' returning id", []), [{ id: member }]);
    await assert.rejects(db.query('update profiles set household_id = $1', [otherHome]), /permission denied/);
    await assert.rejects(db.query("update profiles set timezone = 'UTC'"), /permission denied/);
    const [profile] = await rows(db, 'select display_name,household_id from profiles where id = $1', [member]);
    assert.deepEqual(profile, { display_name: 'Jo', household_id: home });
  });
}));

test('the connection environment is visible only to its owner and never expands the connection roster', () => scenario(async (db) => {
  const [item] = await rows(db, `insert into public.plaid_items
    (household_id,owner_user_id,plaid_item_id,institution_name,plaid_environment)
    values ($1,$2,'environment-fixture','Example','sandbox') returning id`, [home, owner]);
  await db.query('update accounts set plaid_item_id=$1 where id=$2', [item.id, linked]);

  const visible = () => rows(db, 'select * from public.get_visible_bank_connections_with_environment()');
  const legacy = () => rows(db, 'select * from public.get_visible_bank_connections()');
  for (const [viewer, expectedEnvironment] of [[owner, 'sandbox'], [member, null]]) {
    await asUser(db, viewer, async () => {
      const [{ plaid_environment, ...connection }] = await visible();
      assert.equal(plaid_environment, expectedEnvironment);
      assert.deepEqual([connection], await legacy());
    });
  }
  await asUser(db, outsider, async () => assert.deepEqual(await visible(), []));
  await db.exec('set role anon');
  await assert.rejects(visible(), { code: '42501' });
  await db.exec('reset role');
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => assert.deepEqual(await visible(), []));
}));
