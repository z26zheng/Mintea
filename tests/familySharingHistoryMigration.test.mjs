import assert from 'node:assert/strict';
import test from 'node:test';

import {
  scenario, asUser, rows, owner, member, outsider, home, otherHome, cash, card, linked, property,
} from './support/household.mjs';

async function history(db, reader, household = home, cursor = {}) {
  return asUser(db, reader, async () => (await rows(db,
    'select * from public.read_my_family_sharing_history($1,$2,$3)', [household, cursor.at ?? null, cursor.id ?? null],
  ))[0]);
}

const setVisibility = (db, reader, account, visibility) => asUser(db, reader,
  () => db.query('update public.accounts set visibility = $2 where id = $1', [account, visibility]));
const eventSummary = (page) => page.events.map(({ account_id, visibility, other_members, current_visibility }) =>
  ({ account_id, visibility, other_members, current_visibility }));

test('owner-managed sharing is recorded atomically across reviewed and API-direct writes', async () => {
  await scenario(async (db) => {
    const origin = await history(db, owner);
    assert.ok(origin.recording_started_at);
    assert.deepEqual(origin.events, []);
    assert.deepEqual((await history(db, member)).events, []);
    await assert.rejects(history(db, outsider), /current family access/);
    await assert.rejects(history(db, owner, otherHome), /current family access/);
    await asUser(db, owner, async () => {
      await assert.rejects(rows(db, 'select * from public.family_account_visibility_history'), /permission denied/);
      await assert.rejects(rows(db, 'select * from public.family_account_visibility_recording'), /permission denied/);
    });
    await db.exec('set role anon');
    try {
      await assert.rejects(rows(db, 'select * from public.read_my_family_sharing_history($1)', [home]), /permission denied/);
    } finally { await db.exec('reset role'); }

    // A Family member can see Cash today but cannot change its sharing or see history.
    await asUser(db, member, async () => assert.deepEqual(await rows(db, 'select id from public.accounts where id = $1', [cash]), [{ id: cash }]));
    await assert.rejects(setVisibility(db, member, cash, 'private'), /Only the account owner/);
    await setVisibility(db, owner, cash, 'family');
    assert.deepEqual((await history(db, owner)).events, []);

    const reviewed = await asUser(db, owner, () => rows(db,
      'select account_id, visibility, updated_at::text, audience_key from public.preview_family_account_visibility($1,$2)',
      [home, [cash, card]],
    ));
    const changes = reviewed.map((row) => ({
      account_id: row.account_id, expected_visibility: row.visibility, expected_updated_at: row.updated_at,
      visibility: row.visibility === 'family' ? 'private' : 'family',
    }));
    const apply = (value) => asUser(db, owner, () => rows(db,
      'select * from public.apply_family_account_visibility($1,$2,$3)', [home, reviewed[0].audience_key, JSON.stringify(value)]));
    await assert.rejects(apply([changes[0], { ...changes[1], expected_updated_at: '1900-01-01T00:00:00Z' }]),
      /changed or is unavailable/);
    assert.deepEqual((await history(db, owner)).events, []);
    assert.equal((await apply(changes)).length, 2);

    const confirmed = await history(db, owner);
    assert.equal(String(confirmed.recording_started_at), String(origin.recording_started_at));
    assert.deepEqual(eventSummary(confirmed).sort((a, b) => a.account_id.localeCompare(b.account_id)), [
      { account_id: cash, visibility: 'private', other_members: 0, current_visibility: 'private' },
      { account_id: card, visibility: 'family', other_members: 1, current_visibility: 'family' },
    ]);
    for (const entry of confirmed.events) {
      assert.deepEqual(Object.keys(entry).sort(), ['account_id', 'current_visibility', 'id', 'other_members', 'recorded_at', 'visibility']);
      assert.ok(Date.parse(entry.recorded_at) >= new Date(confirmed.recording_started_at).getTime());
    }
    assert.deepEqual((await history(db, member)).events, []);

    await setVisibility(db, owner, card, 'private');
    await asUser(db, owner, () => db.query("update public.accounts set name = 'New private title' where id = $1", [card]));
    const afterDirect = await history(db, owner);
    assert.deepEqual(eventSummary(afterDirect).filter(({ account_id }) => account_id === card), [
      { account_id: card, visibility: 'private', other_members: 0, current_visibility: 'private' },
      { account_id: card, visibility: 'family', other_members: 1, current_visibility: 'private' },
    ]);
    assert.deepEqual((await history(db, member)).events, []);
    assert.deepEqual(await asUser(db, member, () => rows(db, 'select id from public.accounts where id = $1', [card])), []);

    const [createdFamily] = await asUser(db, owner, () => rows(db,
      "insert into public.accounts (household_id, name, type, visibility) values ($1,'Started shared','depository','family') returning id", [home]));
    assert.deepEqual(eventSummary(await history(db, owner))[0],
      { account_id: createdFamily.id, visibility: 'family', other_members: 1, current_visibility: 'family' });
    const [memberAccount] = await asUser(db, member, () => rows(db,
      "insert into public.accounts (household_id, name, type, visibility) values ($1,'Member owned','depository','family') returning id", [home]));
    assert.deepEqual(eventSummary(await history(db, member)),
      [{ account_id: memberAccount.id, visibility: 'family', other_members: 1, current_visibility: 'family' }]);
    assert.ok((await history(db, owner)).events.every((event) => event.account_id !== memberAccount.id));
  });
});

test('sharing history tracks verified audience counts through joins and stays owner and MFA scoped', async () => {
  await scenario(async (db) => {
    await setVisibility(db, owner, card, 'family');
    const joiner = 'a1000000-0000-4000-8000-000000000001';
    await db.exec('alter table auth.users enable trigger on_auth_user_created');
    await db.query("insert into auth.users (id, email) values ($1, 'joiner@example.test')", [joiner]);
    const [invitation] = await asUser(db, owner, () => rows(db, "select token from public.create_family_invitation('joiner@example.test','member')"));
    await asUser(db, joiner, () => rows(db, 'select * from public.accept_family_invitation($1)', [invitation.token]));
    await setVisibility(db, owner, card, 'private');
    await setVisibility(db, owner, card, 'family');
    assert.deepEqual(eventSummary(await history(db, owner)).map(({ other_members }) => other_members), [2, 0, 1]);
    assert.deepEqual((await history(db, joiner)).events, []);

    await db.query('delete from public.household_members where household_id = $1 and user_id = $2', [home, joiner]);
    await assert.rejects(history(db, joiner), /current family access/);
    assert.equal((await history(db, owner)).events[0].other_members, 2);

    const session = 'a1000000-0000-4000-8000-000000000002';
    await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
    await assert.rejects(history(db, owner), /current family access/);
    await db.query("insert into auth.sessions values ($1,$2,'aal2')", [session, owner]);
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
    assert.equal((await history(db, owner)).events.length, 3);

    // Moving the profile away invalidates this household's history even if an
    // old membership row still exists.
    await db.query('update public.profiles set household_id = $1 where id = $2', [otherHome, owner]);
    await assert.rejects(history(db, owner), /current family access/);
  });
});

test('paging stays stable and archived, moved and deleted accounts lose their history', async () => {
  await scenario(async (db) => {
    for (let index = 0; index < 22; index += 1) {
      await setVisibility(db, owner, card, index % 2 === 0 ? 'family' : 'private');
    }
    // Pin one timestamp to exercise the secondary cursor key.
    await db.query('update public.family_account_visibility_history set recorded_at = clock_timestamp()');
    await db.query('update public.family_account_visibility_history set recorded_at = (select max(recorded_at) from public.family_account_visibility_history)');
    const first = await history(db, owner);
    assert.equal(first.events.length, 20);
    const next = await history(db, owner, home, { at: first.next_before_at, id: first.next_before_id });
    assert.equal(next.events.length, 2);
    assert.equal(next.next_before_id, null);
    assert.equal(new Set([...first.events, ...next.events].map(({ id }) => id)).size, 22);
    await assert.rejects(history(db, owner, home, { id: first.next_before_id }), /Invalid sharing history cursor/);

    await setVisibility(db, owner, cash, 'private');
    await setVisibility(db, owner, linked, 'private');
    await setVisibility(db, owner, property, 'private');
    await db.exec("select set_config('request.jwt.claim.sub', '', false)");

    await db.query('update public.accounts set deleted_at = now() where id = $1', [card]);
    await db.query('update public.accounts set deleted_at = null where id = $1', [card]);
    await db.query('update public.accounts set merged_into_account_id = $2 where id = $1', [linked, cash]);
    await db.query('delete from public.accounts where id = $1', [property]);
    await db.query('update public.accounts set owner_user_id = $2 where id = $1', [cash, member]);
    assert.deepEqual(await rows(db, 'select account_id from public.family_account_visibility_history'), []);
    assert.deepEqual((await history(db, owner)).events, []);
    assert.deepEqual((await history(db, member)).events, []);
  });
});
