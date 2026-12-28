import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

// Only this disposable fixture can simulate the Auth administrator's hard
// delete and prove the actual FK cascade against a migrated PostgreSQL server.
const fixtureSql = `
  create function public.qa_delete_identity(p_user_id uuid, p_rollback boolean) returns void
  language plpgsql security definer set search_path = '' as $$
  begin
    delete from auth.users where id = p_user_id;
    if p_rollback then raise exception 'Roll back identity deletion'; end if;
  end;
  $$;
  create function public.qa_delete_request(p_user_id uuid) returns void
  language sql security definer set search_path = '' as $$
    delete from public.account_deletion_requests where user_id = p_user_id
  $$;
  create function public.qa_expire_deletion_receipt(p_digest text) returns void
  language sql security definer set search_path = '' as $$
    update mintea_account_deletion.outcome_receipts set expires_at = now() - interval '1 second'
    where token_digest = p_digest
  $$;
  create function public.qa_deletion_receipt_count() returns bigint
  language sql security definer set search_path = '' as $$
    select count(*) from mintea_account_deletion.outcome_receipts where is_confirmed
  $$;
  revoke all on function public.qa_delete_identity(uuid,boolean), public.qa_delete_request(uuid),
    public.qa_expire_deletion_receipt(text), public.qa_deletion_receipt_count()
    from public, anon, authenticated;
  grant execute on function public.qa_delete_identity(uuid,boolean), public.qa_delete_request(uuid),
    public.qa_expire_deletion_receipt(text), public.qa_deletion_receipt_count() to service_role;
`;

const capability = () => randomBytes(32).toString('hex');
const digest = (value) => createHash('sha256').update(value).digest('hex');

async function run({ service, client, readers, edge }) {
  async function rpc(name, args) {
    const { data, error } = await service.rpc(name, args);
    assert.ifError(error);
    return data;
  }

  const statusEndpoint = `${edge.origin}/rest/v1/rpc/check_account_deletion_receipt`;
  async function check(token, confirmed) {
    const response = await edge.transport(statusEndpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ p_receipt_token: token }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.json(), confirmed);
  }

  const member = { p_user_id: readers.member.id };
  const newcomer = { p_user_id: readers.newcomer.id };
  const outsider = { p_user_id: readers.outsider.id };
  const review = (args) => rpc('review_account_deletion', args);
  const bind = (args, revision, token) => rpc('prepare_account_deletion_with_receipt', {
    ...args, p_review_revision: revision, p_receipt_digest: digest(token),
  });
  async function rejectBinding(args, revision, token) {
    const { error } = await service.rpc('prepare_account_deletion_with_receipt', {
      ...args, p_review_revision: revision, p_receipt_digest: digest(token),
    });
    assert.equal(error?.code, '22023');
    assert.equal(error?.message, 'Invalid deletion receipt');
  }
  const count = () => rpc('qa_deletion_receipt_count');
  const finish = (args) => rpc('finish_account_deletion', args);
  const removeIdentity = (args) => rpc('qa_delete_identity', { ...args, p_rollback: false });
  const oldest = capability();
  const token = capability();
  const secondDevice = capability();
  const moreDevices = Array.from({ length: 14 }, capability);
  const directRemoval = capability();
  const incomplete = capability();
  const before = await review(member);
  const unauthorized = { ...member, p_review_revision: before.reviewRevision, p_receipt_digest: digest(token) };
  for (const reader of [client(null), client(readers.member), client(readers.outsider)]) {
    assert.ok((await reader.rpc('prepare_account_deletion_with_receipt', unauthorized)).error);
  }
  assert.ok((await client(readers.outsider).rpc('check_account_deletion_receipt', { p_receipt_token: token })).error);
  const get = await edge.transport(`${statusEndpoint}?p_receipt_token=invalid`, { method: 'GET' });
  assert.equal(get.status, 405);
  await check('invalid', false);
  await check(token, false);
  assert.deepEqual(await bind(member, 'a'.repeat(64), token), { blockedReason: 'scope-changed' });
  assert.equal((await review(member)).inProgress, false);
  assert.deepEqual(await bind(member, before.reviewRevision, oldest), { blockedReason: null, itemIds: [] });
  const pending = await review(member);
  assert.deepEqual(await bind(member, pending.reviewRevision, token), { blockedReason: null, itemIds: [] });
  await rejectBinding(outsider, (await review(outsider)).reviewRevision, token);
  assert.equal((await review(outsider)).inProgress, false);
  assert.deepEqual(await bind(member, pending.reviewRevision, secondDevice), { blockedReason: null, itemIds: [] });
  assert.deepEqual(await bind(member, pending.reviewRevision, oldest), { blockedReason: null, itemIds: [] });
  for (const device of moreDevices) {
    assert.deepEqual(await bind(member, pending.reviewRevision, device), { blockedReason: null, itemIds: [] });
  }
  await rejectBinding(outsider, (await review(outsider)).reviewRevision, oldest);
  assert.equal((await review(outsider)).inProgress, false);
  assert.deepEqual(await bind(member, pending.reviewRevision, token), { blockedReason: null, itemIds: [] });
  await finish(member);
  await finish(member);
  await check(token, false);
  assert.equal(await count(), 0);
  assert.ok((await service.rpc('qa_delete_identity', { ...member, p_rollback: true })).error);
  await check(token, false);
  assert.equal((await review(member)).inProgress, true);

  // Drop the Auth deletion reply. A separately initialized anonymous request
  // observes the receipt left by the committed cascade on the same identity.
  await edge.transport(`${edge.origin}/rest/v1/rpc/qa_delete_identity`, {
    method: 'POST', headers: { Authorization: `Bearer ${edge.serviceToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...member, p_rollback: false }),
  });
  await check(token, true);
  await check(secondDevice, true);
  await check(moreDevices.at(-1), true);
  await check(oldest, false);
  await check(capability(), false);
  assert.equal(await count(), 16);
  await removeIdentity(member);
  assert.equal(await count(), 16);

  await rejectBinding(outsider, (await review(outsider)).reviewRevision, token);
  await rejectBinding(outsider, (await review(outsider)).reviewRevision, oldest);
  assert.equal((await review(outsider)).inProgress, false);
  await rpc('qa_expire_deletion_receipt', { p_digest: digest(token) });
  await check(token, false);
  assert.equal(await count(), 16);
  await bind(outsider, (await review(outsider)).reviewRevision, directRemoval);
  assert.equal(await count(), 15);
  await bind(outsider, (await review(outsider)).reviewRevision, token);
  await check(token, false);
  await finish(outsider);
  await rpc('qa_delete_request', outsider);
  await removeIdentity(outsider);
  await check(directRemoval, false);
  await rejectBinding(newcomer, (await review(newcomer)).reviewRevision, directRemoval);
  assert.equal((await review(newcomer)).inProgress, false);
  await bind(newcomer, (await review(newcomer)).reviewRevision, incomplete);
  await removeIdentity(newcomer);
  await check(incomplete, false);
  await check(secondDevice, true);
  console.log('Passed anonymous POST, expiry, exact receipt binding, oldest device retirement, failed and repeated Auth deletion, committed cascade, direct request removal and incomplete deletion.');
}

if (process.env.MINTEA_LOCAL_DELETION_RECEIPT_QA !== '1') {
  console.error('Set MINTEA_LOCAL_DELETION_RECEIPT_QA=1 to run the disposable receipt check. See docs/DELETION_RECEIPTS.md.');
  process.exitCode = 1;
} else {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
    await withLedgerFixture(run, stop.signal, { fixtureSql, serviceAccess: true, edgeAccess: true });
  } catch (error) {
    console.error(stop.signal.aborted ? 'Local deletion receipt check interrupted.' : `Local deletion receipt check failed. ${error.message}`);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
