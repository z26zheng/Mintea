import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, home, otherHome, owner, outsider, rows, scenario } from './support/household.mjs';

const migration = '20261228073000_minimize_stale_family_invitations.sql';
const cutoff = '2025-01-03T00:00:00Z';
const summary = ({ expired_count, revoked_count, applied_count }) => [expired_count, revoked_count, applied_count];
const prune = (db, householdId = home, before = cutoff, limit = 200, review = null) => rows(db,
  'select * from mintea_family_invite_retention.prune($1,$2,$3,$4)', [householdId, before, limit, review]).then(([batch]) => batch);

const createInvite = (db, email, actor = owner) => asUser(db, actor, () =>
  rows(db, 'select id,token from public.create_family_invitation($1)', [email]).then(([invitation]) => invitation));
const previewJoin = (db, actor, token) => asUser(db, actor, () =>
  rows(db, 'select revision,status from public.preview_family_invitation($1)', [token]).then(([review]) => review));
const join = (db, actor, token, revision) => asUser(db, actor, () =>
  rows(db, 'select household_id,role from public.accept_reviewed_family_invitation($1,$2)', [token, revision]));

async function fictionalReader(db, email) {
  const id = randomUUID();
  await db.exec('alter table auth.users enable trigger on_auth_user_created');
  try {
    await db.query('insert into auth.users(id,email) values ($1,$2)', [id, email]);
  } finally {
    await db.exec('alter table auth.users disable trigger on_auth_user_created');
  }
  return id;
}

test('only an explicitly reviewed batch of stale Family invites can be removed', () => scenario(async (db, migrate) => {
  // These neighboring release migrations are integrated separately. The
  // fixture supplies the preceding marker when run on this isolated branch.
  await db.exec(`update mintea_deploy.backend set contract='20261228072000'
    where singleton and contract in ('20261228070000','20261228071000')`);
  await migrate();
  assert.deepEqual(await rows(db, 'select contract,revision from mintea_deploy.backend'),
    [{ contract: '20261228073000', revision: null }]);

  const expired = await createInvite(db, 'expired@example.test');
  const revoked = await createInvite(db, 'revoked@example.test');
  const recent = await createInvite(db, 'within-window@example.test');
  const unrelated = await createInvite(db, 'expired@example.test', outsider);
  await asUser(db, owner, () => db.query('select public.revoke_family_invitation($1)', [revoked.id]));
  await db.query(`update public.family_invitations set expires_at='2025-01-01' where id=any($1)`, [[expired.id, unrelated.id]]);
  await db.query(`update public.family_invitations set revoked_at='2025-01-02' where id=$1`, [revoked.id]);
  await db.query(`update public.family_invitations set expires_at='2025-01-04' where id=$1`, [recent.id]);

  const joinedReader = await fictionalReader(db, 'join@example.test');
  const joined = await createInvite(db, 'join@example.test');
  const { status, revision } = await previewJoin(db, joinedReader, joined.token);
  assert.equal(status, 'ready');
  assert.deepEqual(await join(db, joinedReader, joined.token, revision), [{ household_id: home, role: 'member' }]);
  await db.query(`update public.family_invitations set expires_at='2025-01-01' where id=$1`, [joined.id]);

  const validReader = await fictionalReader(db, 'valid@example.test');
  const valid = await createInvite(db, 'valid@example.test');
  const validReview = await previewJoin(db, validReader, valid.token);
  assert.equal(validReview.status, 'ready');

  const deletedEmail = 'deleted@example.test';
  const deleting = await fictionalReader(db, deletedEmail);
  const crossHousehold = await createInvite(db, deletedEmail);
  await db.query(`update public.family_invitations set expires_at='2025-01-02 12:00:00+00' where id=$1`, [crossHousehold.id]);
  await db.query(`insert into public.notification_email_suppressions(email,reason) values ($1,'hard-bounce'),('keep-opt-out@example.test','user-unsubscribed')`,
    [deletedEmail]);
  const suppressions = await rows(db, 'select * from public.notification_email_suppressions order by email');
  const [{ review }] = await rows(db, 'select public.review_account_deletion($1) as review', [deleting]);
  assert.equal(review.blockedReason, null);
  const [{ outcome }] = await rows(db, 'select public.prepare_reviewed_account_deletion($1,$2) as outcome', [deleting, review.reviewRevision]);
  assert.equal(outcome.blockedReason, null);
  const [{ finished }] = await rows(db, 'select public.finish_account_deletion($1) as finished', [deleting]);
  assert.equal(finished.outcome, 'household-deleted');
  await db.query('delete from auth.users where id=$1', [deleting]);
  assert.deepEqual(await rows(db, 'select id from auth.users where id=$1', [deleting]), []);
  assert.deepEqual(await rows(db, 'select id from public.family_invitations where id=$1 and household_id=$2', [crossHousehold.id, home]),
    [{ id: crossHousehold.id }]);

  for (const role of ['anon', 'authenticated', 'service_role']) {
    await db.exec(`set role ${role}`);
    try {
      await assert.rejects(prune(db), { code: '42501' });
    } finally {
      await db.exec('reset role');
    }
  }
  await db.exec(`create role invite_retention_fixture;
    grant usage on schema mintea_family_invite_retention to invite_retention_fixture;
    grant execute on function mintea_family_invite_retention.prune(uuid,timestamptz,integer,text) to invite_retention_fixture;
    set role invite_retention_fixture`);
  try {
    await assert.rejects(rows(db, 'select email,token_hash from public.family_invitations'), { code: '42501' });
    for (const [scope, through, limit, digest] of [[null, cutoff, 1], [home, null, 1], [home, 'infinity', 1],
      [home, '2999-01-01', 1], [home, cutoff, null], [home, cutoff, 0], [home, cutoff, 201], [home, cutoff, 1, 'invalid']]) {
      await assert.rejects(prune(db, scope, through, limit, digest), { code: '22023' });
    }

    await db.exec('begin read only');
    const first = await prune(db, home, cutoff, 1);
    await db.exec('commit');
    assert.deepEqual(summary(first), [1, 0, 0]);
    assert.match(first.review_digest, /^[a-f\d]{64}$/);
    assert.deepEqual(Object.keys(first).sort(), ['applied_count', 'expired_count', 'review_digest', 'revoked_count']);
    assert.deepEqual(await prune(db, home, cutoff, 1), first, 'dry runs retain the same batch');
    await assert.rejects(prune(db, otherHome, cutoff, 1, first.review_digest), { code: '40001' });
    await assert.rejects(prune(db, home, cutoff, 2, first.review_digest), { code: '40001' });
    await assert.rejects(prune(db, home, '2025-01-02', 1, first.review_digest), { code: '40001' });
    assert.deepEqual(summary(await prune(db, home, cutoff, 1, first.review_digest)), [1, 0, 1]);
    await assert.rejects(prune(db, home, cutoff, 1, first.review_digest), { code: '40001' });
    const next = await prune(db);
    assert.deepEqual(summary(next), [1, 1, 0]);
    assert.deepEqual(summary(await prune(db, home, cutoff, 200, next.review_digest)), [1, 1, 2]);
    const empty = await prune(db);
    assert.deepEqual(summary(empty), [0, 0, 0]);
    assert.deepEqual(await prune(db, home, cutoff, 200, empty.review_digest), empty);
  } finally {
    await db.exec('reset role');
  }

  const remaining = await rows(db, 'select id from public.family_invitations order by id');
  assert.deepEqual(remaining.map(({ id }) => id), [recent.id, unrelated.id, joined.id, valid.id].sort());
  assert.deepEqual(await rows(db, 'select * from public.notification_email_suppressions order by email'), suppressions);
  assert.deepEqual(await join(db, joinedReader, joined.token, revision), [{ household_id: home, role: 'member' }]);
  assert.deepEqual(await join(db, validReader, valid.token, validReview.revision), [{ household_id: home, role: 'member' }]);
}, { deferFrom: migration }));
