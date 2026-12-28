import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { member, outsider, rows, scenario } from './support/household.mjs';

const migration = '20261228085000_bind_deletion_receipt_to_request.sql';
const digest = (token) => createHash('sha256').update(token).digest('hex');

test('the receipt upgrade keeps exact legacy bindings and retires ambiguous digests', () => scenario(async (db, migrate) => {
  const [multiplePending, pendingAndConfirmed, exactPending, exactConfirmed] =
    ['a', 'b', 'c', 'd'].map((character) => character.repeat(64));
  const bind = async (reader, token) => {
    const [{ review }] = await rows(db, 'select public.review_account_deletion($1) as review', [reader]);
    return rows(db, 'select public.prepare_account_deletion_with_receipt($1,$2,$3) as result',
      [reader, review.reviewRevision, digest(token)]);
  };
  const verify = async (token) =>
    (await rows(db, 'select public.check_account_deletion_receipt($1) as confirmed', [token]))[0].confirmed;
  const bound = [{ result: { blockedReason: null, itemIds: [] } }];

  await db.query("select set_config('request.method', 'POST', false)");
  assert.deepEqual(await bind(member, multiplePending), bound);
  assert.deepEqual(await bind(outsider, multiplePending), bound);
  assert.deepEqual(await bind(member, exactPending), bound);
  assert.deepEqual(await bind(outsider, pendingAndConfirmed), bound);
  await db.query("insert into mintea_account_deletion.outcome_receipts(token_digest,expires_at) values "
    + "($1, now() + interval '7 days'), ($2, now() + interval '7 days')",
  [digest(pendingAndConfirmed), digest(exactConfirmed)]);
  assert.equal(await verify(pendingAndConfirmed), true, 'the old registry can report another request as complete');

  await migrate(async (path) => {
    if (path === migration) assert.deepEqual(await rows(db, 'select contract,revision from mintea_deploy.backend'),
      [{ contract: '20261228085000', revision: null }]);
  });
  for (const retired of [multiplePending, pendingAndConfirmed]) {
    assert.equal(await verify(retired), false);
    await assert.rejects(bind(member, retired), { code: '22023', message: 'Invalid deletion receipt' });
    await assert.rejects(bind(outsider, retired), { code: '22023', message: 'Invalid deletion receipt' });
  }
  assert.equal(await verify(exactPending), false);
  assert.equal(await verify(exactConfirmed), true);
  assert.deepEqual(await bind(member, exactPending), bound);
  await assert.rejects(bind(outsider, exactPending), { code: '22023', message: 'Invalid deletion receipt' });

  await db.query('select public.finish_account_deletion($1)', [member]);
  await db.query('delete from auth.users where id=$1', [member]);
  assert.equal(await verify(exactPending), true);
  assert.equal(await verify(multiplePending), false);
  assert.equal(await verify(pendingAndConfirmed), false);
  assert.deepEqual(await rows(db, 'select pending_user_id,is_confirmed from mintea_account_deletion.outcome_receipts '
    + 'where token_digest = $1', [digest(exactPending)]), [{ pending_user_id: null, is_confirmed: true }]);
}, { deferFrom: '20261228084000' }));
