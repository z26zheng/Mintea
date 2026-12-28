import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const propertyBudgetFixtureSql = `
  create table public.qa_property_budget_gate (held boolean not null);
  insert into public.qa_property_budget_gate values (false);
  revoke all on public.qa_property_budget_gate from public, anon, authenticated, service_role;

  create function public.qa_pause_property_budget_reservation()
  returns trigger language plpgsql security definer set search_path = '' as $$
  begin
    if (select held from public.qa_property_budget_gate) then
      perform pg_advisory_xact_lock(98218);
      while (select held from public.qa_property_budget_gate) loop
        perform pg_sleep(0.025);
      end loop;
    end if;
    return new;
  end;
  $$;
  create trigger qa_pause_property_budget_reservation after insert or update on mintea_property_estimates.service_usage
    for each row execute function public.qa_pause_property_budget_reservation();

  create function public.qa_set_property_budget_gate(p_held boolean) returns void
  language sql security definer set search_path = '' as $$
    update public.qa_property_budget_gate set held = p_held;
  $$;

  create function public.qa_property_budget_locks() returns jsonb
  language sql security definer set search_path = '' as $$
    select coalesce((select jsonb_build_object(
      'held', true,
      'blocked', exists (
        select 1 from pg_catalog.pg_locks waiting
        where waiting.locktype in ('transactionid', 'tuple') and not waiting.granted
          and holder.pid = any(pg_blocking_pids(waiting.pid))
      ),
      'observed_at', clock_timestamp()
    ) from pg_catalog.pg_locks holder where holder.locktype = 'advisory' and holder.classid = 0
      and holder.objid = 98218 and holder.granted),
      jsonb_build_object('held', false, 'blocked', false, 'observed_at', clock_timestamp()));
  $$;

  create function public.qa_set_property_budget_policy(p_enabled boolean, p_household_limit integer, p_service_limit integer)
  returns void language sql security definer set search_path = '' as $$
    update mintea_property_estimates.policy set enabled = p_enabled,
      household_monthly_limit = p_household_limit, service_monthly_limit = p_service_limit where singleton;
  $$;

  create function public.qa_property_budget_usage(p_household_id uuid) returns jsonb
  language sql stable security definer set search_path = '' as $$
    with bucket as (select date_trunc('month', now() at time zone 'UTC')::date as month_start)
    select jsonb_build_object('month', bucket.month_start, 'service', coalesce(service.requests, 0),
      'household', coalesce(household.requests, 0))
    from bucket left join mintea_property_estimates.service_usage service using (month_start)
    left join mintea_property_estimates.household_usage household
      on household.month_start = bucket.month_start and household.household_id = p_household_id;
  $$;

  create function public.qa_start_expiring_property_budget_session(p_owner_id uuid) returns jsonb
  language sql security definer set search_path = '' as $$
    insert into auth.sessions (id, user_id, aal, not_after)
      values (gen_random_uuid(), p_owner_id, 'aal1', clock_timestamp() + interval '5 seconds')
    returning jsonb_build_object('id', id, 'expires_at', not_after);
  $$;

  create function public.qa_clear_expiring_property_budget_session(p_session_id uuid) returns void
  language sql security definer set search_path = '' as $$
    delete from auth.sessions where id = p_session_id;
  $$;

  create function public.qa_age_property_estimate(p_account_id uuid) returns timestamptz
  language sql security definer set search_path = '' as $$
    update public.property_details set last_valued_at = clock_timestamp() - interval '31 days'
    where account_id = p_account_id returning updated_at;
  $$;

  create function public.qa_expire_property_estimate_request(p_account_id uuid) returns void
  language sql security definer set search_path = '' as $$
    update mintea_property_estimates.active_property_requests set expires_at = clock_timestamp() - interval '1 second'
    where account_id = p_account_id;
  $$;

  revoke all on function public.qa_pause_property_budget_reservation(), public.qa_set_property_budget_gate(boolean),
    public.qa_property_budget_locks(), public.qa_set_property_budget_policy(boolean, integer, integer),
    public.qa_property_budget_usage(uuid), public.qa_start_expiring_property_budget_session(uuid),
    public.qa_clear_expiring_property_budget_session(uuid), public.qa_age_property_estimate(uuid),
    public.qa_expire_property_estimate_request(uuid) from public, anon, authenticated, service_role;
  grant execute on function public.qa_set_property_budget_gate(boolean), public.qa_property_budget_locks(),
    public.qa_set_property_budget_policy(boolean, integer, integer), public.qa_property_budget_usage(uuid),
    public.qa_start_expiring_property_budget_session(uuid), public.qa_clear_expiring_property_budget_session(uuid),
    public.qa_age_property_estimate(uuid), public.qa_expire_property_estimate_request(uuid) to service_role;
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

export async function checkPropertyBudget({ client, readers, service, householdId, outsiderHome, signal, loseReply }) {
  const claimRpc = 'claim_rentcast_estimate';
  const rpc = (name, args) => service.rpc(name, args).abortSignal(signal);
  const setGate = held => rpc('qa_set_property_budget_gate', { p_held: held }).then(data);
  const setPolicy = (enabled, householdLimit, serviceLimit) => rpc('qa_set_property_budget_policy', {
    p_enabled: enabled, p_household_limit: householdLimit, p_service_limit: serviceLimit,
  }).then(data);
  const initialLocks = data(await rpc('qa_property_budget_locks'));
  assert.equal(initialLocks.held, false);

  // The dispatch window closes just before the UTC boundary. Let the entire
  // rehearsal run in one bucket, rather than waiting for time to roll over
  // while a PostgREST request holds a test lock.
  const now = new Date();
  const untilNextMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - now.getTime();
  if (untilNextMonth < 60_000) await sleep(untilNextMonth, undefined, { signal });
  const month = new Date().toISOString().slice(0, 7) + '-01';
  const expectUsage = async (home, serviceCount, householdCount) => {
    const usage = data(await rpc('qa_property_budget_usage', { p_household_id: home }));
    assert.deepEqual(usage, { month, service: serviceCount, household: householdCount });
  };
  async function waitForLock(check, message) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const state = data(await rpc('qa_property_budget_locks'));
      if (check(state)) return state;
      if (Date.now() >= deadline) assert.fail(message);
      await sleep(25, undefined, { signal });
    }
  }

  const owner = client(readers.owner);
  const member = client(readers.member);
  const outsider = client(readers.outsider);
  async function createProperty(reader, home, name) {
    return data(await reader.rpc('create_property_account', {
      p_household_id: home,
      p_request_id: randomUUID(),
      p_details: { name, address_line: '12 Example Street', city: 'Austin', state: 'TX', postal_code: '78701',
        currency: 'USD', visibility: 'private', value_cents: 12340000 },
    }).single().abortSignal(signal));
  }
  const first = await createProperty(owner, householdId, 'Fictional local property estimate');
  const other = await createProperty(outsider, outsiderHome, 'Fictional outside property estimate');
  const preview = (reader, home) => ({
    p_owner_id: reader.id, p_household_id: home, p_session_id: reader.session, p_aal: 'aal1',
    p_mode: 'preview', p_account_id: null, p_expected_updated_at: null,
  });
  const stored = (actor, property) => ({
    ...actor, p_mode: 'single', p_account_id: property.account.id, p_expected_updated_at: property.property.updated_at,
  });
  const approved = preview(readers.owner, householdId);
  // Use a different reader in the same household to prove the home quota
  // works independently of the viewer's login and owned property.
  const sameHome = preview(readers.member, householdId);
  const outside = preview(readers.outsider, outsiderHome);
  const claim = (args, lost) => {
    const request = rpc(claimRpc, args).single();
    if (lost) request.fetch = lost.adapt(request.fetch);
    return request.then(result => result);
  };
  const denied = status => ({ status, expires_at: null });
  const expectGrant = (result) => {
    const grant = data(result);
    assert.equal(grant.status, 'granted');
    assert.ok(Date.parse(grant.expires_at) > Date.now());
  };

  async function compete(start, contender, hold) {
    await setGate(true);
    const primary = start();
    let waiting;
    try {
      await waitForLock(state => state.held, 'Property budget did not hold its uncommitted reservation');
      waiting = contender();
      const blocked = await waitForLock(state => state.blocked, 'A separate PostgREST session did not wait for the property budget');
      await hold?.(blocked);
    } finally {
      if (!signal.aborted) await setGate(false);
    }
    return Promise.all([primary, waiting]);
  }

  assert.deepEqual(data(await claim(approved)), denied('paused'));
  await expectUsage(householdId, 0, 0);
  await expectUsage(outsiderHome, 0, 0);
  await setPolicy(true, 1, 2);
  try {
    assert.deepEqual(data(await claim(stored(sameHome, first))), denied('scope_changed'));
    assert.deepEqual(data(await claim(stored(approved, other))), denied('scope_changed'));
    for (const reader of [client(), owner, member, outsider]) {
      const untrusted = await reader.rpc(claimRpc, approved).abortSignal(signal);
      assert.equal(untrusted.error?.code, '42501');
      assert.equal(untrusted.data, null);
      const privateUsage = await reader.schema('mintea_property_estimates').from('household_usage').select('*').abortSignal(signal);
      assert.equal(privateUsage.error?.code, 'PGRST106');
      assert.equal(privateUsage.data, null);
    }

    const lost = loseReply(claimRpc);
    const [withheld, householdLimit] = await compete(() => claim(stored(approved, first), lost), () => claim(sameHome));
    assert.match(withheld.error?.message ?? '', /Simulated lost reply/);
    assert.equal(lost.committed, true);
    assert.deepEqual(data(householdLimit), denied('limited'));
    await expectUsage(householdId, 1, 1);
    await expectUsage(outsiderHome, 1, 0);

    // A second household can take the last service unit. The original home
    // has room after raising its limit, so only the service cap blocks it.
    await setPolicy(true, 2, 2);
    const [finalGrant, serviceLimit] = await compete(() => claim(stored(outside, other)), () => claim(approved));
    expectGrant(finalGrant);
    assert.deepEqual(data(serviceLimit), denied('limited'));
    // A lost approval still holds the request for this property. Expiry
    // clears that hold but never refunds the unit it consumed.
    assert.deepEqual(data(await claim(stored(approved, first))), denied('in_progress'));
    data(await rpc('qa_expire_property_estimate_request', { p_account_id: first.account.id }));
    assert.deepEqual(data(await claim(stored(approved, first))), denied('limited'));
    await expectUsage(householdId, 2, 1);
    await expectUsage(outsiderHome, 2, 1);

    // Start with room in both caps. The second session must reach the policy
    // row while it is still valid, then age out while PostgreSQL holds it there.
    await setPolicy(true, 3, 5);
    let expiring;
    try {
      const [heldGrant, expired] = await compete(() => claim(approved), async () => {
        expiring = data(await rpc('qa_start_expiring_property_budget_session', { p_owner_id: readers.member.id }));
        return claim({ ...sameHome, p_session_id: expiring.id });
      }, async (blocked) => {
        const expiresAt = Date.parse(expiring.expires_at);
        assert.ok(Date.parse(blocked.observed_at) < expiresAt, 'The contender must enter the wait before its session expires');
        await waitForLock(state => state.blocked && Date.parse(state.observed_at) >= expiresAt,
          'The contender did not remain blocked until its session expired');
      });
      expectGrant(heldGrant);
      assert.deepEqual(data(expired), denied('scope_changed'));
      await expectUsage(householdId, 3, 2);
      await expectUsage(outsiderHome, 3, 1);
    } finally {
      if (expiring && !signal.aborted) {
        data(await rpc('qa_clear_expiring_property_budget_session', { p_session_id: expiring.id }));
      }
    }
  } finally {
    if (!signal.aborted) await setPolicy(false, 3, 5);
  }

  const read = (reader, accountId) => reader.from('property_details')
    .select('last_valuation_cents,valuation_source').eq('account_id', accountId).abortSignal(signal).then(data);
  assert.deepEqual(await read(owner, first.account.id), [{ last_valuation_cents: 12340000, valuation_source: 'manual' }]);
  assert.deepEqual(await read(outsider, first.account.id), []);
  assert.deepEqual(await read(outsider, other.account.id), [{ last_valuation_cents: 12340000, valuation_source: 'manual' }]);
  data(await owner.rpc('save_manual_property_value', {
    p_household_id: householdId, p_account_id: first.account.id,
    p_value_cents: 12400000, p_expected_updated_at: first.property.updated_at,
  }).abortSignal(signal));
  assert.deepEqual(await read(owner, first.account.id), [{ last_valuation_cents: 12400000, valuation_source: 'manual' }]);
  await expectUsage(householdId, 3, 2);

  const target = { p_account_id: first.account.id };
  await rpc('qa_age_property_estimate', target).then(data);
  const scope = { p_owner_id: approved.p_owner_id, p_household_id: approved.p_household_id,
    p_session_id: approved.p_session_id, p_aal: approved.p_aal, ...target };
  const consent = data(await rpc('read_rentcast_monthly_consent', scope));
  assert.equal(consent.status, 'current');
  const grant = data(await rpc('change_rentcast_monthly_consent', {
    ...scope, p_decision: 'grant', p_disclosure_version: consent.disclosure.version,
    p_expected_updated_at: consent.revision, p_reference: randomUUID(),
  }));
  assert.equal(grant.status, 'granted');
  const revision = grant.revision;
  const single = { ...stored(approved, first), p_expected_updated_at: revision };
  const bulk = { ...single, p_mode: 'bulk' };
  await setPolicy(true, 5, 6);
  try {
    const [original, duplicate] = await compete(() => claim(single), () => claim(bulk));
    expectGrant(original);
    assert.deepEqual(data(duplicate), denied('in_progress'));
    assert.deepEqual(data(await claim(single)), denied('in_progress'));
    await expectUsage(householdId, 4, 3);

    data(await rpc('qa_expire_property_estimate_request', target));
    expectGrant(await claim(bulk));
    const failed = data(await service.from('property_details').update({ valuation_error: 'RentCast is limiting requests.' })
      .eq('account_id', target.p_account_id).eq('updated_at', revision).not('rentcast_consent_at', 'is', null)
      .select('updated_at').abortSignal(signal).single());
    assert.notEqual(failed.updated_at, revision);
    assert.deepEqual(data(await claim({ ...bulk, p_expected_updated_at: failed.updated_at })), denied('in_progress'));
    assert.deepEqual(data(await claim({ ...single, p_expected_updated_at: failed.updated_at })), denied('in_progress'));
    await expectUsage(householdId, 5, 4);
  } finally {
    if (!signal.aborted) await setPolicy(false, 5, 6);
  }
  console.log('Passed RentCast household and service contention, lost acknowledgement, session expiry, duplicate refreshes and manual property edits.');
}
