import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// These synchronization functions exist only in the disposable database.
// Other backends can observe this gate after a test session has locked its row.
const fixtureSql = `
  alter database postgres set statement_timeout = '5s';
  alter database postgres set lock_timeout = '3s';
  alter database postgres set deadlock_timeout = '200ms';
  create table public.qa_deletion_gate (finished boolean not null);
  insert into public.qa_deletion_gate values (true);
  revoke all on public.qa_deletion_gate from public, anon, authenticated;

  create function public.qa_wait_deletion_gate() returns void language plpgsql as $$
  begin
    perform pg_advisory_xact_lock(98210);
    while not (select finished from public.qa_deletion_gate) loop
      perform pg_sleep(0.025);
    end loop;
  end;
  $$;
  create function public.qa_hold_deletion_lock(p_kind text, p_id uuid)
  returns void language plpgsql as $$
  begin
    case p_kind
      when 'membership' then perform 1 from public.household_members where user_id = p_id for update;
      when 'account' then perform 1 from public.accounts where id = p_id for update;
      when 'household' then perform 1 from public.households where id = p_id for update;
      when 'connection' then perform 1 from public.plaid_items where id = p_id for update;
      else raise exception 'Unknown fixture row';
    end case;
    if not found then raise exception 'Missing fixture row'; end if;
    perform public.qa_wait_deletion_gate();
  end;
  $$;
  create function public.qa_deletion_lock_state() returns jsonb language sql as $$
    select coalesce((select jsonb_build_object('held', true, 'waiters', (
      select count(*) from pg_stat_activity as activity where holder.pid = any(pg_blocking_pids(activity.pid))
    )) from pg_locks as holder where locktype = 'advisory' and classid = 0 and objid = 98210 and granted),
      jsonb_build_object('held', false, 'waiters', 0))
  $$;

  -- Pause the real role edit after its member lock or deletion preparation
  -- before it records the request. The trigger itself changes no data.
  create function public.qa_pause_deletion_write()
  returns trigger language plpgsql security definer set search_path = '' as $$
  begin
    if not (select finished from public.qa_deletion_gate) then
      perform public.qa_wait_deletion_gate();
    end if;
    return new;
  end;
  $$;
  create trigger aaa_qa_pause_family_role_change before update of role on public.household_members
    for each row when (old.role is distinct from new.role) execute function public.qa_pause_deletion_write();
  create trigger aaa_qa_pause_deletion_prepare before insert on public.account_deletion_requests
    for each row execute function public.qa_pause_deletion_write();
  revoke all on function public.qa_hold_deletion_lock(text, uuid), public.qa_deletion_lock_state(),
    public.qa_pause_deletion_write(), public.qa_wait_deletion_gate() from public, anon, authenticated;
  grant execute on function public.qa_hold_deletion_lock(text, uuid), public.qa_deletion_lock_state(),
    public.qa_wait_deletion_gate() to service_role;
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

async function runDeletion({ service, client, readers, memberAgain }, signal) {
  const rpc = async (name, args = {}) => data(await service.rpc(name, args));
  const owner = client(readers.owner);
  const member = client(readers.member);
  const userId = readers.member.id;
  const args = { p_user_id: userId };
  const stale = { blockedReason: 'scope-changed' };
  const review = () => rpc('review_account_deletion', args);
  const recover = () => rpc('recover_native_account_deletion', args);
  const prepare = (revision) => rpc('prepare_reviewed_account_deletion', { ...args, p_review_revision: revision });
  const finish = () => service.rpc('finish_account_deletion', args);
  const requests = () => service.from('account_deletion_requests').select('*').eq('user_id', userId).then(data);
  const profile = (who, id) => who.from('profiles').select('household_id').eq('id', id).single().then(data);
  const { household_id: home } = await profile(owner, readers.owner.id);
  assert.equal((await profile(member, userId)).household_id, home);
  assert.notEqual((await profile(client(readers.outsider), readers.outsider.id)).household_id, home);
  const account = (name, owner_user_id, visibility = 'private') => service.from('accounts').insert({ household_id: home,
    owner_user_id, name, visibility, type: 'depository', is_manual: true, is_asset: true, currency: 'USD', current_balance_cents: 25000,
  }).select('id').single().then(data);
  const item = (name) => service.from('plaid_items').insert({ household_id: home, owner_user_id: userId,
    plaid_item_id: name, plaid_environment: 'sandbox', institution_name: 'Fictional institution',
  }).select('id').single().then(data);

  const kept = await account('Surviving ledger', readers.owner.id, 'family');
  const withdrawn = await account('Former Family ledger', userId, 'family');
  const archived = await account('Archived Family ledger', userId, 'family');
  const removable = await account('Replaceable checking', userId);
  const visibleAccounts = async (who) => data(await who.from('accounts').select('id')).map(({ id }) => id).sort();
  // A successful privileged cleanup cannot establish that reader access is scoped.
  assert.deepEqual(await visibleAccounts(owner), [kept.id, withdrawn.id, archived.id].sort());
  assert.deepEqual(await visibleAccounts(member), [kept.id, withdrawn.id, archived.id, removable.id].sort());
  assert.deepEqual(await visibleAccounts(client(readers.outsider)), []);
  const insertPurchase = (who, accountId, description) => who.rpc('capture_manual_transaction', {
    p_household_id: home, p_request_id: randomUUID(), p_kind: 'expense', p_account_id: accountId,
    p_expected_account_visibility: 'family',
    p_currency: 'USD', p_description: description, p_date: '2026-01-03', p_amount_cents: 1200,
  }).single().then(data);
  const { transaction_id: retainedPurchase } = await insertPurchase(owner, kept.id, 'Survivor purchase');
  const { transaction_id: privatePurchase } = await insertPurchase(member, withdrawn.id, 'Withdrawn purchase');
  const subscription = { household_id: home, user_id: readers.owner.id, name: 'Fictional subscription', amount_cents: 1799,
    currency: 'USD', cadence: 'monthly', classification: 'subscription', anchor_date: '2026-01-03',
    cancellation_effective_date: '2026-03-14' };
  const trackedBill = data(await owner.from('recurring_bill_plans').insert({ ...subscription, amount_cents: 1999 }).select('id').single());
  const linkedBill = data(await owner.from('recurring_bill_plans').insert({ ...subscription, account_id: withdrawn.id,
    cancellation_payee_key: 'fictional-former-payee' }).select('id').single());
  const beforeBill = data(await owner.from('recurring_bill_plans').update({ amount_cents: 1999 }).eq('id', linkedBill.id)
    .select('subscription_price_history').single());
  assert.equal(beforeBill.subscription_price_history.length, 1);
  assert.equal(beforeBill.subscription_price_history[0].amount_cents, 1799);
  const connections = [await item('fixture-item-one'), await item('fixture-item-two')].map(({ id }) => id).sort();

  assert.equal((await review()).blockedReason, 'shared-owned-history');
  const visibility = data(await member.rpc('preview_family_account_visibility', {
    p_household_id: home, p_account_ids: [withdrawn.id],
  }).single());
  const changedVisibility = data(await member.rpc('apply_family_account_visibility', {
    p_household_id: home, p_audience_key: visibility.audience_key, p_changes: [{ account_id: withdrawn.id,
      expected_visibility: visibility.visibility, expected_updated_at: visibility.updated_at, visibility: 'private' }],
  }).single());
  assert.equal(changedVisibility.visibility, 'private');
  assert.deepEqual(await visibleAccounts(owner), [kept.id, archived.id].sort());
  assert.deepEqual(data(await owner.from('transactions').select('id').eq('id', privatePurchase)), []);
  console.log('Passed direct Family and unrelated household reads before and after making a shared account private.');
  assert.equal((await review()).blockedReason, 'shared-owned-history');
  const removal = data(await member.rpc('preview_manual_account_removal_v2', { p_account_id: archived.id }).single());
  data(await member.rpc('remove_reviewed_manual_account_v2', { p_account_id: archived.id, p_revision: removal.revision }));
  const initial = await review();
  assert.equal(initial.outcome, 'left-household');
  assert.equal(initial.blockedReason, null);
  assert.ok((await member.rpc('prepare_reviewed_account_deletion', { ...args, p_review_revision: initial.reviewRevision })).error);
  assert.ok((await service.rpc('prepare_account_deletion', args)).error);
  data(await owner.rpc('update_family_member_role', { p_user_id: userId, p_role: 'owner' }));
  assert.deepEqual(await prepare(initial.reviewRevision), stale);
  const afterMembership = await review();
  assert.deepEqual(afterMembership, { ...initial, reviewRevision: afterMembership.reviewRevision });
  assert.notEqual(afterMembership.reviewRevision, initial.reviewRevision);
  data(await service.from('accounts').delete().eq('id', removable.id));
  const replacement = await account('Replaceable checking', userId);
  const afterAccount = await review();
  assert.deepEqual(afterAccount, { ...afterMembership, reviewRevision: afterAccount.reviewRevision });
  assert.notEqual(afterAccount.reviewRevision, afterMembership.reviewRevision);
  assert.deepEqual(await prepare(afterMembership.reviewRevision), stale);
  assert.deepEqual(await requests(), []);
  console.log('Passed stale membership and equal-count account replacement, service-only review and retained Family scope.');

  const otherReader = { p_user_id: readers.outsider.id };
  for (const signedReader of [member, client(memberAgain), client(readers.outsider), client(null)]) {
    assert.ok((await signedReader.rpc('recover_native_account_deletion', args)).error);
  }
  const otherReview = await rpc('review_account_deletion', otherReader);
  const delayed = Promise.withResolvers();
  const delayedPrepare = delayed.promise.then(() => prepare(afterAccount.reviewRevision));
  const resumed = await recover();
  delayed.resolve();
  assert.equal(resumed.canResumeDevicePlanSaving, true);
  assert.deepEqual(resumed.preview, { ...afterAccount, reviewRevision: resumed.preview.reviewRevision });
  assert.notEqual(resumed.preview.reviewRevision, afterAccount.reviewRevision);
  assert.deepEqual(await delayedPrepare, stale);
  assert.deepEqual(await requests(), []);
  assert.deepEqual(await rpc('review_account_deletion', otherReader), otherReview);
  const fresh = (await recover()).preview;
  assert.notEqual(fresh.reviewRevision, resumed.preview.reviewRevision);
  assert.deepEqual(await prepare(resumed.preview.reviewRevision), stale);
  assert.deepEqual(fresh, await review());
  console.log('Passed fenced recovery before preparation, delayed stale confirmations and isolation across signed readers.');

  const lockState = () => rpc('qa_deletion_lock_state');
  async function waitForLock(condition, message) {
    const deadline = Date.now() + 1800;
    while (Date.now() < deadline) {
      if (condition(await lockState())) return;
      await sleep(25, undefined, { signal });
    }
    assert.fail(message);
  }
  async function gate(finished) {
    data(await service.from('qa_deletion_gate').update({ finished }).eq('finished', !finished));
  }
  async function withHeldLock(label, hold, exercise) {
    await gate(false);
    const holder = hold().then((result) => result);
    let result;
    try {
      await waitForLock(({ held }) => held, `Expected another PostgreSQL session to hold the ${label} row`);
      result = await exercise();
    } finally {
      await gate(true);
      await holder;
    }
    return { result, holder: await holder };
  }
  const holdRow = (kind, id, exercise) => withHeldLock(kind,
    () => service.rpc('qa_hold_deletion_lock', { p_kind: kind, p_id: id }), exercise);
  const competingRows = [['membership', userId], ['account', replacement.id], ['household', home], ['connection', connections[0]]];
  for (const [kind, id] of competingRows) {
    const { holder } = await holdRow(kind, id, async () => {
      const start = performance.now();
      assert.deepEqual(await prepare(fresh.reviewRevision), stale);
      assert.ok(performance.now() - start < 1500, `Preparation waited on the ${kind} lock instead of returning promptly`);
      assert.ok((await lockState()).held, `Preparation returned while the ${kind} lock was held`);
      assert.deepEqual(await requests(), []);
    });
    data(holder);
  }
  const concurrent = await Promise.all([prepare(fresh.reviewRevision), prepare(fresh.reviewRevision)]);
  assert.equal(concurrent.filter(({ blockedReason }) => blockedReason === 'scope-changed').length, 1);
  assert.deepEqual(concurrent.find(({ blockedReason }) => blockedReason === null), { blockedReason: null, itemIds: connections });
  assert.equal((await requests()).length, 1);
  console.log('Passed four live row-lock conflicts and simultaneous confirmation with one request committed.');

  const pending = await review();
  assert.deepEqual(await recover(), { canResumeDevicePlanSaving: false, preview: pending });
  const acknowledge = (id) => rpc('record_account_deletion_disconnect', { ...args, p_item_id: id });
  await Promise.all([acknowledge(connections[0]), acknowledge(connections[0])]);
  assert.equal((await finish()).error?.code, '55000');
  assert.deepEqual(await prepare(pending.reviewRevision), stale);
  const [interrupted] = await requests();
  assert.equal(interrupted.database_completed_at, null);
  assert.deepEqual(interrupted.disconnected_item_ids, [connections[0]]);
  assert.deepEqual(await prepare((await review()).reviewRevision), { blockedReason: null, itemIds: [connections[1]] });
  assert.equal((await profile(member, userId)).household_id, home);
  assert.equal(data(await service.from('transactions').select('id').eq('id', privatePurchase).single()).id, privatePurchase);
  await acknowledge(connections[1]);

  const deletionState = () => Promise.all([
    requests(),
    service.from('household_members').select('user_id,role,membership_token').eq('household_id', home).order('user_id').then(data),
    service.from('profiles').select('id,household_id').eq('household_id', home).order('id').then(data),
    service.from('accounts').select('id,visibility,current_balance_cents,deleted_at').eq('household_id', home).order('id').then(data),
    service.from('plaid_items').select('id,owner_user_id').eq('household_id', home).order('id').then(data),
    service.from('transactions').select('id,account_id,amount_cents').in('id', [retainedPurchase, privatePurchase]).order('id').then(data),
    service.from('recurring_bill_plans').select('*').in('id', [linkedBill.id, trackedBill.id]).order('id').then(data),
  ]);
  const beforeFinish = await deletionState();
  const roleRace = await withHeldLock('member role change',
    () => owner.rpc('update_family_member_role', { ...args, p_role: 'member' }), async () => {
      const start = performance.now();
      let result;
      const competingFinish = finish().then((response) => {
        result = { response, elapsed: performance.now() - start };
        return result;
      });
      await waitForLock(({ waiters }) => result || waiters > 0, 'Finish did not return or contend for the member row');
      // Let the old lock order complete its cycle so the regression reports
      // the PostgreSQL deadlock instead of an artificial harness timeout.
      const returnedWithRolePaused = Boolean(result);
      if (!returnedWithRolePaused) await gate(true);
      return { ...await competingFinish, returnedWithRolePaused };
    });
  assert.deepEqual(await deletionState(), beforeFinish);
  assert.equal(roleRace.result.response.error?.code, '55P03',
    `Finish returned ${roleRace.result.response.error?.code ?? 'success'} during a competing Family role change`);
  assert.ok(roleRace.result.returnedWithRolePaused && roleRace.result.elapsed < 1500, 'Finish waited for the competing Family role change');
  assert.equal(roleRace.holder.error?.code, '55000', 'A pending deletion must reject the competing Family role change');

  for (const [kind, id] of competingRows) {
    const { holder } = await holdRow(kind, id, async () => {
      const start = performance.now();
      const result = await finish();
      assert.equal(result.error?.code, '55P03', `Finish must report a held ${kind} row as retryable`);
      assert.ok(performance.now() - start < 1500, `Finish waited on the ${kind} lock instead of returning promptly`);
      assert.ok((await lockState()).held, `Finish returned while the ${kind} lock was held`);
      assert.deepEqual(await deletionState(), beforeFinish);
    });
    data(holder);
  }
  console.log('Passed retryable finish contention against the real Family role edit and four held rows without partial changes.');
  const expected = { outcome: 'left-household', connectionsRemoved: 2 };
  for (const result of await Promise.all([finish(), finish()])) assert.deepEqual(data(result), expected);
  const authOnly = await review();
  assert.equal(authOnly.inProgress, true);
  assert.deepEqual(await recover(), { canResumeDevicePlanSaving: false, preview: authOnly });
  assert.deepEqual(await prepare(authOnly.reviewRevision), { blockedReason: null, itemIds: [] });
  assert.deepEqual(data(await finish()), expected);
  assert.ok((await requests())[0].database_completed_at);
  assert.deepEqual(data(await service.from('profiles').select('id').eq('id', userId)), []);
  assert.deepEqual(data(await service.from('transactions').select('id').eq('id', privatePurchase)), []);
  assert.deepEqual(data(await service.from('plaid_items').select('id').in('id', connections)), []);
  assert.equal((await profile(owner, readers.owner.id)).household_id, home);
  assert.equal(data(await owner.from('transactions').select('id').eq('id', retainedPurchase).single()).id, retainedPurchase);
  const surviving = data(await owner.from('recurring_bill_plans').select('*').eq('id', linkedBill.id).single());
  assert.equal(surviving.account_id, null);
  assert.equal(surviving.state, 'hidden');
  assert.equal(surviving.amount_cents, 1999);
  assert.equal(surviving.cancellation_effective_date, subscription.cancellation_effective_date);
  assert.equal(surviving.cancellation_payee_key, null);
  assert.deepEqual(surviving.subscription_price_history, beforeBill.subscription_price_history);
  assert.match(surviving.name, / · Unlinked 1$/);
  assert.equal(data(await owner.from('recurring_bill_plans').select('name').eq('id', trackedBill.id).single()).name, subscription.name);
  console.log('Passed interrupted cleanup, duplicate acknowledgement, concurrent finish and Auth-only retry with surviving household records.');

  const solo = otherReader;
  const soloHome = (await profile(client(readers.outsider), readers.outsider.id)).household_id;
  const soloReview = await rpc('review_account_deletion', solo);
  assert.equal(soloReview.outcome, 'household-deleted');
  assert.deepEqual(soloReview, otherReview);
  const preparing = await withHeldLock('account deletion preparation',
    () => service.rpc('prepare_reviewed_account_deletion', { ...solo, p_review_revision: soloReview.reviewRevision }),
    async () => {
      assert.equal((await rpc('review_account_deletion', solo)).inProgress, false);
      assert.equal((await service.rpc('recover_native_account_deletion', solo)).error?.code, '55P03');
    });
  assert.deepEqual(data(preparing.holder), { blockedReason: null, itemIds: [] });
  const soloPending = await rpc('review_account_deletion', solo);
  assert.equal(soloPending.inProgress, true);
  assert.deepEqual(await rpc('recover_native_account_deletion', solo), { canResumeDevicePlanSaving: false, preview: soloPending });
  assert.deepEqual(await rpc('finish_account_deletion', solo), { outcome: 'household-deleted', connectionsRemoved: 0 });
  assert.deepEqual(data(await service.from('households').select('id').eq('id', soloHome)), []);
  assert.equal((await profile(owner, readers.owner.id)).household_id, home);
  console.log('Passed sole-member deletion without changing the unrelated surviving household.');
}

if (process.env.MINTEA_LOCAL_DELETION_QA !== '1') {
  console.error('Set MINTEA_LOCAL_DELETION_QA=1 to run the disposable account deletion check. See CONTRIBUTING.md.');
  process.exitCode = 1;
} else {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
    await withLedgerFixture((fixture) => runDeletion(fixture, stop.signal), stop.signal, { fixtureSql, serviceAccess: true });
  } catch (error) {
    console.error(stop.signal.aborted ? 'Local account deletion check interrupted.' : `Local account deletion check failed. ${error.message}`);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
