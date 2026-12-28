import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, cash, card, home, linked, member, outsider, owner, rows, scenario } from './support/household.mjs';

const hold = '20261228085600_hold_new_family_access.sql';
const denied = { code: '42501' };
const actor = (db, id, query, args) => asUser(db, id, () => rows(db, query, args));

test('a held Family accepts no new address, prior link or membership but keeps review, revocation and exit', () =>
  scenario(async (db, upgrade) => {
    const offer = email => actor(db, owner, 'select id,token from public.create_family_invitation($1)', [email]);
    const [prior] = await offer('outside@example.test');
    const inspect = () => actor(db, outsider, 'select revision from public.preview_family_invitation($1)', [prior.token]);
    const [review] = await inspect();
    const roster = () => actor(db, owner, 'select user_id, membership_token, role from public.get_reviewable_family_members($1)', [home]);
    const before = await roster();
    assert.equal(before.length, 2);
    await upgrade();
    await assert.rejects(offer('new@example.test'), denied);
    await assert.rejects(offer('outside@example.test'), denied);
    await assert.rejects(inspect(), denied);
    await assert.rejects(actor(db, outsider, 'select * from public.accept_family_invitation($1)', [prior.token]), denied);
    await assert.rejects(actor(db, outsider, 'select * from public.accept_reviewed_family_invitation($1,$2)', [prior.token, review.revision]), denied);
    await assert.rejects(db.query(`update public.family_invitations set accepted_at=now(), accepted_by=$2 where id=$1`,
      [prior.id, outsider]), { ...denied, message: /invitations are paused/ });
    await assert.rejects(db.query(`insert into public.household_members (household_id,user_id,role) values ($1,$2,'owner')`,
      [home, outsider]), { ...denied, message: /Joining a Family is paused/ });
    assert.deepEqual(await roster(), before);
    assert.deepEqual(await actor(db, owner, 'select id from public.family_invitations where revoked_at is null'), [{ id: prior.id }]);
    assert.deepEqual(await actor(db, owner, 'select public.revoke_family_invitation($1) as revoked', [prior.id]), [{ revoked: true }]);
    const token = id => before.find(row => row.user_id === id).membership_token;
    const change = (from, to) => actor(db, owner, 'select role from public.update_reviewed_family_member_role($1,$2,$3,$4,$5,$6)',
      [home, token(owner), member, token(member), from, to]);
    assert.deepEqual(await change('member','owner'), [{ role: 'owner' }]);
    assert.deepEqual(await change('owner','member'), [{ role: 'member' }]);
    const [exit] = await actor(db, member, 'select status, revision from public.preview_family_exit($1)', [home]);
    assert.equal(exit.status, 'ready');
    const leave = () => actor(db, member, 'select household_id from public.commit_family_exit($1,$2)', [home, exit.revision]);
    const after = await leave();
    assert.notEqual(after[0].household_id, home);
    assert.deepEqual(await leave(), after);
    assert.deepEqual(await roster(), [before.find(row => row.user_id === owner)]);
    assert.deepEqual(await actor(db, member, 'select id from public.accounts where household_id=$1', [home]), []);
  }, { deferFrom: hold, launchHold: true }));

test('private account creation and visibility reduction stay available while new Family sharing fails atomically', () =>
  scenario(async db => {
    const preview = ids => actor(db, owner, `select account_id,visibility,updated_at::text,audience_key
      from public.preview_family_account_visibility($1,$2)`, [home, ids]);
    const apply = review => actor(db, owner, 'select account_id,visibility from public.apply_family_account_visibility($1,$2,$3)',
      [home, review[0].audience_key, JSON.stringify(review.map(({ account_id, visibility, updated_at }) => ({
        account_id, expected_visibility: visibility, expected_updated_at: updated_at,
        visibility: visibility === 'family' ? 'private' : 'family',
      })))]);
    const shared = () => actor(db, member, 'select id from public.accounts where id=any($1) order by id', [[cash,card,linked]]);
    const initial = [{ id: cash }, { id: linked }];
    assert.deepEqual(await shared(), initial);
    const paused = { ...denied, message: /Family sharing is paused/ };
    await assert.rejects(apply(await preview([cash, card])), paused);
    assert.deepEqual(await shared(), initial);
    await apply(await preview([cash, linked]));
    assert.deepEqual(await shared(), []);
    await assert.rejects(apply(await preview([linked])), paused);
    await assert.rejects(actor(db, owner, "update public.accounts set visibility='family' where id=$1", [card]), denied);
    const audience = (await actor(db, owner, 'select membership_token from public.list_family_report_recipients($1)', [home]))
      .map(row => row.membership_token);
    const [{ default_currency: currency }] = await rows(db, 'select default_currency from public.households where id=$1', [home]);
    const manual = visibility => actor(db, owner, `select id,visibility from public.create_manual_account_in_currency(
      $1,$2,'Personal cash','depository',true,500,$3,$4,$3,null,$5)`, [home, randomUUID(),currency,visibility,audience]);
    await assert.rejects(manual('family'), paused);
    const [added] = await manual('private');
    assert.equal(added.visibility, 'private');
    const property = visibility => actor(db, owner, 'select account from public.create_property_account($1,$2,$3,$4)',
      [home,randomUUID(),{ name: 'Home', address_line: '123 Example St', city: 'Austin', state: 'TX',
        postal_code: '78701', currency: 'USD', visibility, value_cents: 20000000 },audience]);
    await assert.rejects(property('family'), paused);
    const [house] = await property('private');
    assert.equal(house.account.visibility, 'private');
    assert.deepEqual(await actor(db, member, 'select id from public.accounts where id=any($1)', [[house.account.id,added.id]]), []);
    assert.deepEqual(await shared(), []);
  }, { launchHold: true }));
