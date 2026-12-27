import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

async function service(db, query, values) {
  await db.exec('set role service_role');
  try {
    return (await rows(db, query, values))[0].result;
  } finally {
    await db.exec('reset role');
  }
}

const reviewDeletion = (db, user) => service(db, 'select public.review_account_deletion($1) as result', [user]);
const confirmDeletion = (db, user, revision) => service(db,
  'select public.prepare_reviewed_account_deletion($1,$2) as result', [user, revision]);
const hold = (db, user, household) => db.query(`
  insert into public.plaid_exchange_requests (owner_user_id, household_id, environment, token_fingerprint, attempt_id, lease_expires_at)
  values ($1, $2, 'production', repeat('a', 64), gen_random_uuid(), now() - interval '1 day')
`, [user, household]);
const resolve = (db, user) => db.query('update public.plaid_exchange_requests set closed_at = now() where owner_user_id = $1', [user]);

test('deletion catches an expired hold in a former household and preserves other owners’ privacy', () => scenario(async (db) => {
  const before = await reviewDeletion(db, outsider);
  assert.equal(before.blockedReason, null);
  await hold(db, outsider, home);
  const ownHold = await reviewDeletion(db, outsider);
  assert.equal(ownHold.blockedReason, 'bank-review');
  assert.deepEqual(await confirmDeletion(db, outsider, before.reviewRevision), { blockedReason: 'scope-changed' });
  assert.deepEqual(await confirmDeletion(db, outsider, ownHold.reviewRevision), { blockedReason: 'bank-review' });
  await resolve(db, outsider);

  await hold(db, owner, otherHome);
  const householdHold = await reviewDeletion(db, outsider);
  assert.equal(householdHold.blockedReason, 'household-review');
  assert.deepEqual(await confirmDeletion(db, outsider, householdHold.reviewRevision), { blockedReason: 'household-review' });
  assert.deepEqual(await rows(db, 'select user_id from public.account_deletion_requests'), []);
  await resolve(db, owner);
  const clear = await reviewDeletion(db, outsider);
  assert.equal(clear.blockedReason, null);
  assert.deepEqual(await confirmDeletion(db, outsider, clear.reviewRevision), { blockedReason: null, itemIds: [] });
  await service(db, 'select public.finish_account_deletion($1) as result', [outsider]);
  // A legacy expired receipt can survive database deletion and block the later Auth delete.
  await db.query('update public.plaid_exchange_requests set closed_at = null where owner_user_id = $1', [outsider]);
  const authOnly = await reviewDeletion(db, outsider);
  assert.equal(authOnly.inProgress, true);
  assert.equal(authOnly.blockedReason, 'bank-review');
  assert.deepEqual(await confirmDeletion(db, outsider, authOnly.reviewRevision), { blockedReason: 'bank-review' });
}));

test('invitation preview blocks expired owner and retained records without revealing another owner’s bank work', () => scenario(async (db) => {
  await db.query("update public.households set name = 'My Household' where id = $1", [otherHome]);
  await db.query('select public.seed_default_categories($1)', [otherHome]);
  const [{ token }] = await asUser(db, owner, () => rows(db, "select token from public.create_family_invitation('outside@example.test')"));
  const preview = () => asUser(db, outsider, async () => (await rows(db, 'select * from public.preview_family_invitation($1)', [token]))[0]);
  const before = await preview();
  assert.equal(before.status, 'ready');
  await hold(db, outsider, otherHome);
  assert.deepEqual((await preview()).blockers, ['bank_connections']);
  for (const query of ['select * from public.accept_reviewed_family_invitation($1,$2)',
    'select * from public.accept_family_invitation($1)']) {
    const parameters = query.includes('$2') ? [token, before.revision] : [token];
    await assert.rejects(asUser(db, outsider, () => rows(db, query, parameters)), /invitation|saved data/i);
  }
  await resolve(db, outsider);
  await hold(db, owner, otherHome);
  assert.deepEqual((await preview()).blockers, ['retained_records']);
  await resolve(db, owner);
  assert.equal((await preview()).status, 'ready');
}));

test('separation and personal deletion from a retained Family check only the reader’s bank work', () => scenario(async (db) => {
  const preview = () => asUser(db, member, async () => (await rows(db, 'select * from public.preview_family_exit($1)', [home]))[0]);
  await hold(db, owner, home);
  const before = await preview();
  assert.equal(before.status, 'ready');
  assert.equal((await reviewDeletion(db, member)).blockedReason, null);
  await hold(db, member, home);
  assert.deepEqual((await preview()).blockers, ['banks']);
  assert.equal((await reviewDeletion(db, member)).blockedReason, 'bank-review');
  await assert.rejects(asUser(db, member, () => rows(db, 'select * from public.commit_family_exit($1,$2)', [home, before.revision])),
    /separation review changed/i);
  await resolve(db, member);
  assert.equal((await preview()).status, 'ready');
}));
