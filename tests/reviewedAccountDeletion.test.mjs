import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, home, owner, member, outsider, otherHome, rows, scenario } from './support/household.mjs';

async function service(db, expression, ...parameters) {
  await db.exec('reset request.jwt.claim.sub; set role service_role');
  try {
    const [{ result }] = await rows(db, 'select public.' + expression + ' as result', parameters);
    return result;
  } finally {
    await db.exec('reset role');
  }
}

const review = (db, user) => service(db, 'review_account_deletion($1)', user);
const recover = (db, user) => service(db, 'recover_native_account_deletion($1)', user);
const confirm = (db, user, revision) =>
  service(db, 'prepare_reviewed_account_deletion($1,$2)', user, revision);
const finish = (db, user) => service(db, 'finish_account_deletion($1)', user);
const changed = { blockedReason: 'scope-changed' };
const ready = { blockedReason: null, itemIds: [] };

test('confirmation to leave a Family cannot delete the household after the other owner departs', () =>
  scenario(async (db) => {
    await db.query("update household_members set role = 'owner' where user_id = $1", [member]);
    await db.query('delete from accounts where owner_user_id = $1', [owner]);
    const approved = await review(db, member);
    assert.equal(approved.outcome, 'left-household');
    assert.equal(approved.blockedReason, null);
    assert.match(approved.reviewRevision, /^[a-f0-9]{64}$/);
    assert.deepEqual(await review(db, member), approved, 'checking the same scope is stable');
    const other = await review(db, owner);
    assert.notEqual(approved.reviewRevision, other.reviewRevision);
    assert.deepEqual(await confirm(db, owner, approved.reviewRevision), changed);
    assert.deepEqual(await confirm(db, owner, other.reviewRevision), ready);
    assert.equal((await finish(db, owner)).outcome, 'left-household');

    const broader = await review(db, member);
    assert.equal(broader.outcome, 'household-deleted');
    assert.notEqual(broader.reviewRevision, approved.reviewRevision);
    assert.deepEqual(await confirm(db, member, approved.reviewRevision), changed);
    assert.deepEqual(await rows(db, 'select user_id from account_deletion_requests where user_id = $1', [member]), []);
    assert.deepEqual(await rows(db, 'select id from households where id = $1', [home]), [{ id: home }]);
    assert.deepEqual(await confirm(db, member, broader.reviewRevision), ready);
    assert.equal((await finish(db, member)).outcome, 'household-deleted');
  }));

test('an equal-count account or connection replacement requires another review before provider work', () =>
  scenario(async (db) => {
    const add = async () => (await rows(db, `insert into accounts
      (household_id, owner_user_id, name, type, is_manual, visibility, is_asset, current_balance_cents, currency)
      values ($1, $2, 'Checking', 'depository', true, 'private', true, 0, 'USD') returning id`,
    [otherHome, outsider]))[0].id;
    const link = async (id) => (await rows(db, `insert into plaid_items
      (household_id, owner_user_id, plaid_item_id) values ($1, $2, $3) returning id`,
    [otherHome, outsider, id]))[0].id;
    const account = await add();
    const bank = await link('earlier');
    const before = await review(db, outsider);
    await db.query('delete from accounts where id = $1', [account]);
    await add();
    const afterAccount = await review(db, outsider);
    assert.deepEqual(afterAccount, { ...before, reviewRevision: afterAccount.reviewRevision });
    assert.notEqual(afterAccount.reviewRevision, before.reviewRevision);
    assert.deepEqual(await confirm(db, outsider, before.reviewRevision), changed);
    await db.query('delete from plaid_items where id = $1', [bank]);
    const replacement = await link('replacement');
    const afterBank = await review(db, outsider);
    assert.deepEqual(afterBank, { ...afterAccount, reviewRevision: afterBank.reviewRevision });
    assert.notEqual(afterBank.reviewRevision, afterAccount.reviewRevision);
    for (const stale of [before.reviewRevision, afterAccount.reviewRevision, null, '', 'x'.repeat(64)]) {
      assert.deepEqual(await confirm(db, outsider, stale), changed);
    }
    assert.deepEqual(await rows(db, 'select user_id from account_deletion_requests'), []);
    assert.deepEqual(await confirm(db, outsider, afterBank.reviewRevision), { blockedReason: null, itemIds: [replacement] });
    assert.deepEqual(await confirm(db, outsider, afterBank.reviewRevision), changed, 'stale consent cannot restart work');
    const pending = await review(db, outsider);
    assert.equal(pending.inProgress, true);
    await service(db, 'record_account_deletion_disconnect($1,$2)', outsider, replacement);
    assert.deepEqual(await confirm(db, outsider, pending.reviewRevision), changed);
    const retry = await review(db, outsider);
    assert.deepEqual(await confirm(db, outsider, retry.reviewRevision), ready);
    assert.deepEqual(await finish(db, outsider), { outcome: 'household-deleted', connectionsRemoved: 1 });
    const authOnly = await review(db, outsider);
    assert.equal(authOnly.inProgress, true);
    assert.deepEqual(await confirm(db, outsider, retry.reviewRevision), changed);
    assert.deepEqual(await confirm(db, outsider, authOnly.reviewRevision), ready);
  }));

test('a busy household during preparation requires review before recording a request', () =>
  scenario(async (db) => {
    const approved = await review(db, member);
    // PGlite runs on one connection. Reproduce SQLSTATE 55P03 inside the
    // acquisition block, then retry on an available household.
    await db.exec('begin');
    try {
      await db.exec(`create or replace function public.account_deletion_scope(p_user_id uuid)
        returns table (household_id uuid, outcome text, blocked_reason text, private_accounts integer, item_ids uuid[])
        language plpgsql stable set search_path = '' as $$
        begin raise exception 'busy' using errcode = '55P03'; end;
        $$`);
      assert.deepEqual(await confirm(db, member, approved.reviewRevision), changed);
      assert.deepEqual(await rows(db, 'select user_id from account_deletion_requests'), []);
    } finally {
      await db.exec('rollback');
    }
    const refreshed = await review(db, member);
    assert.deepEqual(await confirm(db, member, refreshed.reviewRevision), ready);
  }));

test('device recovery fences an earlier confirmation while preserving other readers and new consent', () =>
  scenario(async (db, install) => {
    const earlier = await review(db, outsider);
    const other = await review(db, owner);
    await install();
    assert.deepEqual(await review(db, outsider), earlier);

    const recovered = await recover(db, outsider);
    assert.equal(recovered.canResumeDevicePlanSaving, true);
    assert.equal(recovered.preview.inProgress, false);
    assert.notEqual(recovered.preview.reviewRevision, earlier.reviewRevision);
    assert.deepEqual(await confirm(db, outsider, earlier.reviewRevision), changed);
    assert.deepEqual(await rows(db, 'select user_id from account_deletion_requests'), []);
    assert.deepEqual(await review(db, owner), other);

    const blocked = await recover(db, owner);
    assert.equal(blocked.canResumeDevicePlanSaving, true);
    assert.equal(blocked.preview.blockedReason, 'last-owner');
    assert.deepEqual(await confirm(db, owner, blocked.preview.reviewRevision), { blockedReason: 'last-owner' });

    assert.deepEqual(await confirm(db, outsider, recovered.preview.reviewRevision), ready);
    const pending = await review(db, outsider);
    assert.equal(pending.inProgress, true);
    assert.deepEqual(await recover(db, outsider), { canResumeDevicePlanSaving: false, preview: pending });
    await finish(db, outsider);
    const authOnly = await review(db, outsider);
    assert.equal(authOnly.inProgress, true);
    assert.deepEqual(await recover(db, outsider), { canResumeDevicePlanSaving: false, preview: authOnly });
    assert.deepEqual(await confirm(db, outsider, authOnly.reviewRevision), ready);
  }, { deferFrom: '20261226231500' }));

test('only the service can review or prepare, and legacy preparation is private', () =>
  scenario(async (db) => {
    await assert.rejects(service(db, 'prepare_account_deletion($1)', member), { code: '42501' });
    const current = await review(db, member);
    await asUser(db, member, async () => {
      await assert.rejects(db.query('select public.review_account_deletion($1)', [member]), { code: '42501' });
      await assert.rejects(db.query('select public.prepare_reviewed_account_deletion($1, $2)',
        [member, current.reviewRevision]), { code: '42501' });
      await assert.rejects(db.query('select public.recover_native_account_deletion($1)', [outsider]), { code: '42501' });
    });
    const grants = await rows(db, `select r, p, has_function_privilege(r, p, 'execute') as allowed
      from unnest(array['anon', 'authenticated', 'service_role']) r
      cross join unnest(array['public.review_account_deletion(uuid)', 'public.prepare_reviewed_account_deletion(uuid,text)',
        'public.recover_native_account_deletion(uuid)',
        'public.preview_account_deletion(uuid)', 'public.prepare_account_deletion(uuid)', 'public.prepare_household_deletion(uuid)']) p`);
    for (const { r, p, allowed } of grants) {
      const publicWorker = p === 'public.review_account_deletion(uuid)'
        || p === 'public.prepare_reviewed_account_deletion(uuid,text)'
        || p === 'public.recover_native_account_deletion(uuid)';
      assert.equal(allowed, r === 'service_role' && publicWorker, r + ' ' + p);
    }
    const blocked = await review(db, owner);
    assert.deepEqual(await confirm(db, owner, blocked.reviewRevision), { blockedReason: 'last-owner' });
    assert.deepEqual(await rows(db, 'select user_id from account_deletion_requests'), []);
  }));
