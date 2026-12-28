import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { familyVisibilityGuard, familyVisibilityRelease } from '../scripts/release/family-visibility.mjs';
import { migrationDigest } from '../scripts/release/migration-digest.mjs';
import { asUser, cash, card, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const migration = new URL('../supabase/migrations/20261228065000_bind_family_visibility_to_memberships.sql', import.meta.url);
const preview = (db, user, household, ids) => asUser(db, user, () => rows(db, `
  select account_id, visibility, updated_at::text, other_members, audience_key
  from public.preview_family_account_visibility($1, $2::uuid[])
`, [household, ids]));
const apply = (db, user, household, key, accounts) => asUser(db, user, () => rows(db,
  'select account_id, visibility from public.apply_family_account_visibility($1, $2, $3::jsonb)',
  [household, key, JSON.stringify(accounts.map(({ account_id, visibility, updated_at }) => ({
    account_id, expected_visibility: visibility, expected_updated_at: updated_at,
    visibility: visibility === 'private' ? 'family' : 'private',
  })))],
));

test('a Family visibility review binds both membership instances and still supports a solo household', () => scenario(async (db, upgrade) => {
  const accounts = [cash, card];
  const beforeUpgrade = await preview(db, owner, home, accounts);
  const oldAudience = beforeUpgrade[0].audience_key;
  assert.equal(oldAudience, member);
  await upgrade();

  const current = await preview(db, owner, home, accounts);
  const initialAudience = current[0].audience_key;
  assert.match(initialAudience, /^[a-f0-9]{64}$/);
  assert.deepEqual(current.map(({ audience_key, other_members }) => [audience_key, other_members]),
    [[initialAudience, 1], [initialAudience, 1]]);
  assert.deepEqual(await preview(db, owner, home, accounts.toReversed()), current);
  await assert.rejects(apply(db, owner, home, oldAudience, beforeUpgrade), /membership changed/i);
  await assert.rejects(asUser(db, member, () => rows(db, 'select * from public.family_visibility_audience($1,$2)', [home, owner])),
    /permission denied/i);

  await asUser(db, owner, () => rows(db, 'select * from public.update_family_member_role($1,$2)', [member, 'owner']));
  assert.equal((await preview(db, owner, home, accounts))[0].audience_key, initialAudience);
  await asUser(db, owner, () => rows(db, 'select * from public.update_family_member_role($1,$2)', [member, 'member']));

  const [exit] = await asUser(db, member, () => rows(db, 'select status, revision from public.preview_family_exit($1)', [home]));
  assert.equal(exit.status, 'ready');
  await asUser(db, member, () => rows(db, 'select household_id from public.commit_family_exit($1,$2)', [home, exit.revision]));
  const [invite] = await asUser(db, owner, () => rows(db, 'select token from public.create_family_invitation($1)', ['member@example.test']));
  const [join] = await asUser(db, member, () => rows(db, 'select status, revision from public.preview_family_invitation($1)', [invite.token]));
  assert.equal(join.status, 'ready');
  await asUser(db, member, () => rows(db, 'select household_id from public.accept_reviewed_family_invitation($1,$2)', [invite.token, join.revision]));
  const afterRejoin = await preview(db, owner, home, accounts);
  assert.equal(afterRejoin[0].other_members, 1);
  assert.notEqual(afterRejoin[0].audience_key, initialAudience);
  await assert.rejects(apply(db, owner, home, initialAudience, current), /membership changed/i);
  assert.deepEqual(afterRejoin.map(({ account_id, visibility, updated_at }) => ({ account_id, visibility, updated_at })),
    current.map(({ account_id, visibility, updated_at }) => ({ account_id, visibility, updated_at })));

  // Re-create the initiating membership while preserving the accounts as a
  // maintainer fixture. Readers cannot leave with owned accounts in the app.
  await asUser(db, owner, () => rows(db, 'select * from public.update_family_member_role($1,$2)', [member, 'owner']));
  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  await db.query('delete from public.household_members where household_id = $1 and user_id = $2', [home, owner]);
  await db.query("insert into public.household_members (household_id, user_id, role) values ($1,$2,'owner')", [home, owner]);
  const newReview = await preview(db, owner, home, accounts);
  assert.notEqual(newReview[0].audience_key, afterRejoin[0].audience_key);
  await assert.rejects(apply(db, owner, home, afterRejoin[0].audience_key, afterRejoin), /membership changed/i);
  assert.deepEqual((await apply(db, owner, home, newReview[0].audience_key, newReview)).sort((a, b) =>
    a.account_id.localeCompare(b.account_id)), [{ account_id: cash, visibility: 'private' }, { account_id: card, visibility: 'family' }]);

  await db.exec("select set_config('request.jwt.claim.sub', '', false)");
  const [{ id: soloAccount }] = await rows(db, `
    insert into public.accounts (name, household_id, owner_user_id, visibility, type, is_manual, is_asset, currency)
    values ('Fictional account', $1, $2, 'private', 'depository', true, true, 'USD') returning id
  `, [otherHome, outsider]);
  const solo = await preview(db, outsider, otherHome, [soloAccount]);
  assert.equal(solo[0].other_members, 0);
  assert.match(solo[0].audience_key, /^[a-f0-9]{64}$/);
  await assert.rejects(apply(db, outsider, otherHome, '', solo), /membership changed/i);
  assert.deepEqual(await apply(db, outsider, otherHome, solo[0].audience_key, solo), [{ account_id: soloAccount, visibility: 'family' }]);
}, { deferFrom: familyVisibilityRelease }));

test('the Family visibility release advances only its predecessor and rejects altered or exposed SQL', () => scenario(async (db, upgrade) => {
  await db.exec("update mintea_deploy.backend set contract = '20261228063000' where singleton");
  const migrationSql = await readFile(migration, 'utf8');
  await assert.rejects(db.exec(migrationSql), /previous Mintea backend contract/);
  assert.equal((await preview(db, owner, home, [cash]))[0].audience_key, member);
  await db.query('update mintea_deploy.backend set contract = $1, revision = $2 where singleton', ['20261228064000', 'a'.repeat(40)]);
  await upgrade(async (path) => {
    if (!path.startsWith(familyVisibilityRelease)) return;
    assert.deepEqual(await rows(db, 'select contract, revision from mintea_deploy.backend where singleton'),
      [{ contract: familyVisibilityRelease, revision: null }]);
  });

  await db.exec('create schema supabase_migrations; create table supabase_migrations.schema_migrations (version text primary key)');
  await db.query('insert into supabase_migrations.schema_migrations values ($1)', [familyVisibilityRelease]);
  const query = `select (${familyVisibilityGuard(migrationDigest)}) as verified`;
  assert.deepEqual(await rows(db, query), [{ verified: true }]);
  await db.exec('grant execute on function public.family_visibility_audience(uuid, uuid) to anon');
  assert.deepEqual(await rows(db, query), [{ verified: false }]);
  await db.exec('revoke execute on function public.family_visibility_audience(uuid, uuid) from anon');
  await db.exec('alter function public.family_visibility_audience(uuid, uuid) volatile');
  assert.deepEqual(await rows(db, query), [{ verified: false }]);
  await db.exec('alter function public.family_visibility_audience(uuid, uuid) stable');
  assert.deepEqual(await rows(db, query), [{ verified: true }]);
  const definition = migrationSql.split('\nrevoke all on function', 1)[0];
  await db.exec(definition.replace('mintea:family-visibility-audience:v1', 'different-audience'));
  assert.deepEqual(await rows(db, query), [{ verified: false }]);
  await db.exec(definition);
  assert.deepEqual(await rows(db, query), [{ verified: true }]);
  await db.query('delete from supabase_migrations.schema_migrations where version = $1', [familyVisibilityRelease]);
  assert.deepEqual(await rows(db, query), [{ verified: false }]);
}, { deferFrom: familyVisibilityRelease }));
