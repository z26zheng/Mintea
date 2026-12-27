import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { withConnectBalanceWorker } from './support/connectBalanceWorker.mjs';

const fixtureSql = `
  update public.households set plaid_environment = 'production';

  create function public.qa_balance_paid(p_user_id uuid, p_household_id uuid)
  returns void language plpgsql security definer set search_path = '' as $$
  declare
    subject uuid;
    checkout uuid;
    fixture_start timestamptz := clock_timestamp() - interval '5 minutes';
  begin
    insert into mintea_billing.policy (household_id) values (p_household_id);
    insert into mintea_connect.policy (household_id) values (p_household_id);
    update mintea_connect.policy set enabled = true where household_id = p_household_id;
    insert into mintea_billing.subjects (payer_id, household_id)
      values (p_user_id, p_household_id) returning id into subject;
    insert into mintea_billing.checkouts (household_id, subject_id, membership_token,
      source, cadence, created_at, expires_at, resolved_at)
      select p_household_id, subject, m.membership_token,
        'stripe', 'monthly', fixture_start, fixture_start + interval '60 minutes', fixture_start
      from public.household_members m where m.user_id = p_user_id and m.household_id = p_household_id
      returning id into checkout;
    insert into mintea_billing.subscriptions (source, environment, lineage_digest, subject_id, checkout_id,
      cadence, status, verified_at, paid_through)
      values ('stripe', 'production', sha256(convert_to(p_household_id::text,'UTF8')), subject, checkout,
        'monthly', 'active', fixture_start, fixture_start + interval '30 days');
  end;
  $$;

  create function public.qa_balance_change(p_action text, p_id uuid)
  returns void language plpgsql security definer set search_path = '' as $$
  begin
    case p_action
      when 'enable' then update mintea_plaid_balance.policy set enabled = true, service_monthly_limit = 10,
        household_monthly_limit = 5 where singleton;
      when 'refund' then update mintea_billing.subscriptions set status = 'refunded' where subject_id in (
        select s.id from mintea_billing.subjects s where s.household_id = p_id);
      when 'restore_fixture' then update mintea_billing.subscriptions set status = 'active' where subject_id in (
        select s.id from mintea_billing.subjects s where s.household_id = p_id);
      when 'expire' then update mintea_connect_balance.attempts set started_at = clock_timestamp() - interval '2 minutes',
        expires_at = clock_timestamp() - interval '1 minute' where request_id = p_id;
      when 'previous_month' then update mintea_connect_balance.attempts
        set month_start = (month_start - interval '1 month')::date where request_id = p_id;
      when 'earlier_month' then update mintea_connect_balance.attempts
        set month_start = (month_start - interval '2 months')::date where request_id = p_id;
    end case;
  end;
  $$;

  create function public.qa_balance_provider_usage(p_household_id uuid)
  returns integer language sql security definer set search_path = '' as $$
    select coalesce((select requests from mintea_plaid_balance.household_usage
      where household_id = p_household_id and month_start = mintea_connect_balance.month_start(clock_timestamp())), 0);
  $$;

  revoke all on function public.qa_balance_paid(uuid,uuid), public.qa_balance_change(text,uuid),
    public.qa_balance_provider_usage(uuid) from public, anon, authenticated, service_role;
  grant execute on function public.qa_balance_paid(uuid,uuid), public.qa_balance_change(text,uuid),
    public.qa_balance_provider_usage(uuid) to service_role;
`;

const checked = (result) => {
  assert.ifError(result.error);
  return result.data;
};

const needsPostgres = {
  skip: !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST,
};

async function householdScope(service, reader) {
  const { household_id } = checked(await service.from('profiles').select('household_id').eq('id', reader.id).single());
  return { p_user_id: reader.id, p_household_id: household_id, p_session_id: reader.session, p_aal: 'aal1' };
}

async function addBank(service, caller) {
  const suffix = randomUUID();
  const { id } = checked(await service.from('plaid_items').insert({
    owner_user_id: caller.p_user_id, household_id: caller.p_household_id,
    plaid_item_id: `fixture-${suffix}`, plaid_environment: 'production',
  }).select('id').single());
  checked(await service.from('plaid_item_secrets').insert({ item_id: id, access_token: 'disposable-fixture' }));
  const balances = [0, 1].map((index) => ({
    plaid_account_id: `fixture-${suffix}-${index}`, currency: 'USD', current_cents: 400 + index,
    available_cents: null, limit_cents: null,
  }));
  checked(await service.from('accounts').insert(balances.map((balance) => ({
    owner_user_id: caller.p_user_id, household_id: caller.p_household_id, plaid_item_id: id,
    plaid_account_id: balance.plaid_account_id, name: 'Bank fixture', currency: 'USD',
  }))));
  return { id, balances };
}

test('Connect applies one complete balance after verified paid claims and caps unsuccessful attempts', needsPostgres, async () => {
  await withLedgerFixture(async ({ service, client, readers }) => {
    const [owner, member, newcomer] = await Promise.all([readers.owner, readers.member, readers.newcomer]
      .map((reader) => householdScope(service, reader)));
    const rpc = (name, args) => service.rpc(name, args).single().then(checked);
    const makePaid = ({ p_user_id, p_household_id }) => rpc('qa_balance_paid', { p_user_id, p_household_id });
    const change = (p_action, p_id) => rpc('qa_balance_change', { p_action, p_id });
    const usage = ({ p_household_id }) => rpc('qa_balance_provider_usage', { p_household_id });
    const quota = (caller) => rpc('read_connect_balance_quota', caller);
    const fields = (caller, bank, requestId = null) => ({ ...caller, p_item_id: bank.id, p_request_id: requestId });
    const status = (...parameters) => rpc('read_connect_balance', fields(...parameters));
    const begin = (caller, bank, p_expected_resets_at, requestId = randomUUID()) => rpc('begin_connect_balance', {
      ...fields(caller, bank, requestId), p_expected_resets_at,
    }).then((record) => ({ ...record, requestId }));
    const finish = (caller, bank, attempt, p_outcome = 'received', p_accounts = bank.balances) =>
      rpc('finish_connect_balance', { ...fields(caller, bank, attempt.requestId), p_lease_id: attempt.lease_id,
        p_outcome, p_accounts });

    await makePaid(owner);
    await makePaid(newcomer);
    const [first, second, automatic, otherFirst, otherSecond, otherThird] =
      await Promise.all([owner, member, owner, newcomer, newcomer, newcomer].map((caller) => addBank(service, caller)));
    assert.equal((await quota(owner)).status, 'disabled');
    await change('enable', owner.p_household_id);

    const preview = await status(owner, first);
    assert.deepEqual(Object.keys(preview).sort(), ['observed_at', 'resets_at', 'retry_at', 'status']);
    assert.equal(preview.status, 'available');
    assert.equal((await status(member, first)).status, 'unavailable');
    assert.ok((await client(readers.owner).rpc('read_connect_balance_quota', owner)).error);
    assert.ok((await service.rpc('read_connect_balance', fields({ ...owner, p_session_id: member.p_session_id }, first))).error);
    const resetsAt = preview.resets_at;
    const atPreviousMonth = new Date(resetsAt);
    atPreviousMonth.setUTCMonth(atPreviousMonth.getUTCMonth() - 1);
    assert.equal((await begin(owner, first, atPreviousMonth.toISOString())).status, 'period_changed');
    assert.equal(await usage(owner), 0);
    assert.equal((await quota(member)).attempts_remaining, 2);

    // Existing provider reservations do not use the separate customer allowance.
    const legacy = await rpc('claim_plaid_production_balance', { p_item_id: automatic.id, p_household_id: owner.p_household_id });
    assert.ok(legacy.started_at);
    assert.equal(await usage(owner), 1);
    assert.equal((await quota(owner)).attempts_remaining, 2);

    const coalesced = await Promise.all([begin(owner, first, resetsAt), begin(member, second, resetsAt)]);
    assert.deepEqual(coalesced.map((result) => result.status).sort(), ['dispatch', 'in_progress']);
    const claimed = coalesced.findIndex((result) => result.status === 'dispatch');
    const [activeCaller, activeBank, waitingCaller, waitingBank] =
      claimed === 0 ? [owner, first, member, second] : [member, second, owner, first];
    const active = coalesced[claimed];
    assert.ok(active.lease_id && active.dispatch_window_ms > 0 && active.dispatch_window_ms <= 30_000);
    assert.equal((await begin(activeCaller, activeBank, resetsAt, active.requestId)).status, 'in_progress');
    assert.equal((await quota(waitingCaller)).attempts_remaining, 1);
    assert.equal(await usage(owner), 2);
    const partial = await finish(activeCaller, activeBank, active, 'received', activeBank.balances.slice(0, 1));
    assert.equal(partial.status, 'incomplete');
    assert.equal(partial.observed_at, null);
    assert.equal((await status(activeCaller, activeBank)).status, 'cooldown');

    const next = await begin(waitingCaller, waitingBank, resetsAt);
    assert.equal(next.status, 'dispatch');
    assert.equal((await finish(waitingCaller, waitingBank, { ...next, lease_id: randomUUID() })).status, 'unavailable');
    const complete = await finish(waitingCaller, waitingBank, next);
    assert.equal(complete.status, 'completed');
    assert.ok(complete.observed_at);
    assert.deepEqual(await finish(waitingCaller, waitingBank, next), complete);
    assert.equal((await status(activeCaller, activeBank)).status, 'used');
    assert.deepEqual(await status(waitingCaller, waitingBank, next.requestId), complete);
    assert.equal((await quota(owner)).attempts_remaining, 0);
    assert.equal(await usage(owner), 3);
    const amounts = checked(await service.from('accounts').select('current_balance_cents')
      .eq('plaid_item_id', waitingBank.id).order('current_balance_cents'));
    assert.deepEqual(amounts.map((row) => row.current_balance_cents), [400, 401]);

    // Losing coverage after a paid dispatch prevents writing bank amounts.
    const interrupted = await begin(newcomer, otherFirst, resetsAt);
    assert.equal(interrupted.status, 'dispatch');
    await change('refund', newcomer.p_household_id);
    assert.equal((await finish(newcomer, otherFirst, interrupted)).status, 'unavailable');
    assert.equal((await quota(newcomer)).status, 'disabled');
    assert.deepEqual(checked(await service.from('accounts').select('current_balance_cents').eq('plaid_item_id', otherFirst.id))
      .map((row) => row.current_balance_cents), [0, 0]);
    await change('restore_fixture', newcomer.p_household_id);

    const uncertain = await begin(newcomer, otherSecond, resetsAt);
    assert.equal(uncertain.status, 'dispatch');
    assert.equal((await finish(newcomer, otherSecond, uncertain, 'unconfirmed', null)).status, 'unconfirmed');
    assert.equal((await begin(newcomer, otherThird, resetsAt)).status, 'in_progress');
    await change('expire', uncertain.requestId);
    assert.equal((await finish(newcomer, otherSecond, uncertain)).status, 'unconfirmed');
    assert.equal((await begin(newcomer, otherThird, resetsAt)).status, 'unavailable');
    assert.equal(await usage(newcomer), 2);
    assert.equal((await quota(newcomer)).attempts_remaining, 0);

    // Advance only the receipt periods to rehearse a rollover without changing
    // the database clock. A pending receipt from a prior period cannot settle.
    await change('previous_month', interrupted.requestId);
    await change('previous_month', uncertain.requestId);
    const newPeriod = await begin(newcomer, otherThird, resetsAt);
    assert.equal(newPeriod.status, 'dispatch');
    await change('earlier_month', newPeriod.requestId);
    assert.equal((await finish(newcomer, otherThird, newPeriod)).status, 'unavailable');
    assert.equal((await quota(newcomer)).attempts_remaining, 2);
  }, AbortSignal.timeout(120_000), { fixtureSql, serviceAccess: true });
});

test('the loopback Edge worker replays a lost success through PostgreSQL without a second provider call', {
  skip: needsPostgres.skip || process.env.MINTEA_LOCAL_CONNECT_BALANCE_WORKER !== '1',
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withLedgerFixture(async ({ service, readers, edge }) => {
    const owner = await householdScope(service, readers.owner);
    const { p_household_id: householdId, p_user_id } = owner;
    checked(await service.rpc('qa_balance_paid', { p_user_id, p_household_id: householdId }));
    checked(await service.rpc('qa_balance_change', { p_action: 'enable', p_id: householdId }));
    const bank = await addBank(service, owner);
    const provider = bank.balances.map((balance) => ({
      account_id: balance.plaid_account_id,
      balances: { iso_currency_code: 'USD', current: balance.current_cents / 100 },
    }));
    await withConnectBalanceWorker({ edge, readers, provider, signal }, async ({ send, calls, lostReplies }) => {
      const status = { action: 'status', householdId, itemId: bank.id };
      const existing = await send(readers.owner, status);
      assert.equal(existing.status, 'available');
      assert.equal((await send(readers.member, status)).status, 'unavailable');
      assert.deepEqual(calls, []);
      const refresh = { ...status, action: 'refresh', requestId: randomUUID(), confirmed: true, expectedResetsAt: existing.resetsAt };
      const uncertain = await send(readers.owner, refresh);
      assert.deepEqual(uncertain, { status: 'unconfirmed', resetsAt: existing.resetsAt, retryAt: null, observedAt: null });
      assert.ok(lostReplies() >= 2);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].access_token, 'disposable-fixture');
      const found = await send(readers.owner, { ...status, requestId: refresh.requestId });
      assert.equal(found.status, 'completed');
      assert.ok(found.observedAt);
      assert.deepEqual(await send(readers.owner, refresh), found);
      assert.equal((await send(readers.owner, { ...refresh, requestId: randomUUID() })).status, 'used');
      assert.equal(calls.length, 1);
      const usage = checked(await service.rpc('qa_balance_provider_usage', { p_household_id: householdId }));
      assert.equal(usage, 1);
      const amounts = checked(await service.from('accounts').select('current_balance_cents')
        .eq('plaid_item_id', bank.id).order('current_balance_cents'));
      assert.deepEqual(amounts.map((row) => row.current_balance_cents), [400, 401]);
    });
  }, signal, { fixtureSql, serviceAccess: true, edgeAccess: true });
});
