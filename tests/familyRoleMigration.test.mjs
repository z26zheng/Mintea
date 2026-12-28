import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { familyRoleGuard, familyRoleRelease } from '../scripts/release/family-role.mjs';
import { migrationDigest } from '../scripts/release/migration-digest.mjs';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const migration = new URL('../supabase/migrations/20261228066000_review_family_member_role_changes.sql', import.meta.url);
const roster = (db, user, household = home) => asUser(db, user, () =>
  rows(db, 'select * from public.get_reviewable_family_members($1)', [household]));
const reviewed = (db, user, actor, target, nextRole, household = home) => asUser(db, user, () =>
  rows(db, 'select * from public.update_reviewed_family_member_role($1,$2,$3,$4,$5,$6)',
    [household, actor.membership_token, target.user_id, target.membership_token, target.role, nextRole]));
const legacy = (db, user, target, nextRole) => asUser(db, user, () =>
  rows(db, 'select * from public.update_family_member_role($1,$2)', [target, nextRole]));

test('Family role confirmation requires current owner authority and the reviewed membership and role', () => scenario(async (db) => {
  const [actor, target] = await roster(db, owner);
  assert.equal(actor.user_id, owner);
  assert.equal(target.user_id, member);
  assert.notEqual(actor.membership_token, target.membership_token);
  assert.deepEqual(await roster(db, outsider), []);
  assert.deepEqual(await roster(db, owner, otherHome), []);
  assert.deepEqual(await roster(db, member), [actor, target]);
  const [outside] = await roster(db, outsider, otherHome);

  await assert.rejects(reviewed(db, member, target, actor, 'member'), { code: '42501' });
  await assert.rejects(reviewed(db, owner, actor, outside, 'member', otherHome), { code: '42501' });
  await assert.rejects(reviewed(db, owner, actor, outside, 'member'), { code: '40001' });
  await assert.rejects(legacy(db, owner, outsider, 'member'), { code: 'P0002' });
  await assert.rejects(reviewed(db, owner, actor, actor, 'member'), { code: '23514' });
  await assert.rejects(legacy(db, owner, owner, 'member'), { code: '23514' });
  await assert.rejects(reviewed(db, owner, actor, target, null), { code: '22023' });

  await db.query("insert into auth.mfa_factors values ($1, 'verified')", [owner]);
  assert.deepEqual(await roster(db, owner), []);
  await assert.rejects(reviewed(db, owner, actor, target, 'owner'), { code: '42501' });
  await assert.rejects(legacy(db, owner, member, 'owner'), { code: '42501' });
  const session = '03db0000-0000-4000-8000-000000000021';
  await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [session, owner]);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);

  await db.exec(`
    create table public.qa_role_changes (user_id uuid);
    create function public.qa_count_role_change() returns trigger language plpgsql as $$
    begin
      insert into public.qa_role_changes values (new.user_id);
      return new;
    end;
    $$;
    create trigger qa_role_change after update of role on public.household_members
      for each row execute function public.qa_count_role_change();
  `);
  assert.deepEqual(await reviewed(db, owner, actor, target, 'member'), [{ user_id: member, role: 'member' }]);
  assert.deepEqual(await legacy(db, owner, member, 'member'), [{ user_id: member, role: 'member' }]);
  assert.deepEqual(await rows(db, 'select user_id from public.qa_role_changes'), []);
  assert.deepEqual(await reviewed(db, owner, actor, target, 'owner'), [{ user_id: member, role: 'owner' }]);
  assert.deepEqual(await rows(db, 'select user_id from public.qa_role_changes'), [{ user_id: member }]);
  await assert.rejects(reviewed(db, owner, actor, target, 'owner'), { code: '40001' });

  // Re-create each membership with the same user and role so only the
  // membership token distinguishes the newly joined person from the review.
  const replaceMembership = async (user, role) => {
    await db.exec("select set_config('request.jwt.claim.sub', '', false)");
    await db.query('delete from public.household_members where household_id = $1 and user_id = $2', [home, user]);
    await db.query('insert into public.household_members (household_id, user_id, role) values ($1,$2,$3)', [home, user, role]);
  };
  await replaceMembership(member, 'owner');
  await assert.rejects(reviewed(db, owner, actor, { ...target, role: 'owner' }, 'member'), { code: '40001' });

  const currentTarget = (await roster(db, owner)).find(({ user_id }) => user_id === member);
  await replaceMembership(owner, 'owner');
  await assert.rejects(reviewed(db, owner, actor, currentTarget, 'member'), { code: '42501' });
  const currentActor = (await roster(db, owner)).find(({ user_id }) => user_id === owner);
  assert.deepEqual(await reviewed(db, owner, currentActor, currentTarget, 'member'), [{ user_id: member, role: 'member' }]);
  assert.deepEqual(await legacy(db, owner, member, 'owner'), [{ user_id: member, role: 'owner' }]);
}));

test('the Family role release advances its predecessor and verifies the restricted RPCs', () => scenario(async (db, upgrade) => {
  const sql = await readFile(migration, 'utf8');
  await db.exec("update mintea_deploy.backend set contract = '20261228064000' where singleton");
  await assert.rejects(db.exec(sql), /previous Mintea backend contract/);
  assert.deepEqual(await rows(db, "select to_regprocedure('public.get_reviewable_family_members(uuid)') as routine"), [{ routine: null }]);

  await db.exec("update mintea_deploy.backend set contract = '20261228065000', revision = repeat('a', 40) where singleton");
  await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
  const verified = async () => (await rows(db, `select (${familyRoleGuard(migrationDigest)}) as verified`))[0].verified;
  await upgrade(async (path) => {
    const version = path.slice(0, 14);
    if (version === familyRoleRelease) {
      assert.deepEqual(await rows(db, 'select contract, revision from mintea_deploy.backend where singleton'),
        [{ contract: familyRoleRelease, revision: null }]);
      assert.equal(await verified(), false);
    }
    await db.query('insert into supabase_migrations.schema_migrations values ($1)', [version]);
    if (version === familyRoleRelease) assert.equal(await verified(), true);
  });

  assert.equal(await verified(), true);
  await db.exec('grant execute on function public.update_family_member_role(uuid, text) to anon');
  assert.equal(await verified(), false);
  await db.exec('revoke execute on function public.update_family_member_role(uuid, text) from anon');
  assert.equal(await verified(), true);
  await db.exec('alter function public.get_reviewable_family_members(uuid) volatile');
  assert.equal(await verified(), false);
  await db.exec('alter function public.get_reviewable_family_members(uuid) stable');
  assert.equal(await verified(), true);
  const definition = sql.slice(0, sql.indexOf('create function public.update_reviewed_family_member_role'));
  await db.exec(definition.replace('create function', 'create or replace function').replace('order by (member.role', 'order by (member.role '));
  assert.equal(await verified(), false);
}, { deferFrom: familyRoleRelease }));
