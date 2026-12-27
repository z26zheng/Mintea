import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';

const fixtureSql = `
  create function public.qa_plaid_automation_item(p_owner_id uuid, p_sandbox boolean, p_setup boolean)
  returns uuid language plpgsql security definer set search_path = '' as $$
  declare
    home uuid;
    item uuid;
  begin
    select household_id into strict home from public.profiles where id = p_owner_id;
    if p_sandbox then
      update public.households set plaid_environment = 'sandbox' where id = home;
      insert into public.plaid_items (owner_user_id, household_id, plaid_item_id, plaid_environment, setup_pending)
        values (p_owner_id, home, gen_random_uuid()::text, 'sandbox', p_setup) returning id into item;
    else
      update public.households set plaid_environment = 'production' where id = home;
      insert into public.plaid_items (owner_user_id, household_id, plaid_item_id, plaid_environment, setup_pending)
        values (p_owner_id, home, gen_random_uuid()::text, 'production', p_setup) returning id into item;
    end if;
    return item;
  end;
  $$;

  create function public.qa_plaid_automation_subscribe(p_owner_id uuid, p_lineage text)
  returns uuid language plpgsql security definer set search_path = '' as $$
  declare
    home uuid;
    subject uuid;
    checkout uuid;
  begin
    select household_id into strict home from public.profiles where id = p_owner_id;
    insert into mintea_billing.policy (household_id) values (home);
    insert into mintea_connect.policy (household_id) values (home);
    update mintea_connect.policy set enabled = true where household_id = home;
    insert into mintea_billing.subjects (payer_id, household_id) values (p_owner_id, home) returning id into subject;
    insert into mintea_billing.checkouts (subject_id, household_id, membership_token, source, cadence, created_at, expires_at, resolved_at)
      select subject, home, m.membership_token, 'stripe', 'monthly',
        clock_timestamp() - interval '10 minutes', clock_timestamp() + interval '10 minutes',
        clock_timestamp() - interval '5 minutes'
      from public.household_members m where m.household_id = home and m.user_id = p_owner_id returning id into checkout;
    insert into mintea_billing.subscriptions (source, environment, lineage_digest, subject_id, checkout_id, offer,
      cadence, status, verified_at, paid_through)
    values ('stripe', 'production', sha256(convert_to(p_lineage, 'UTF8')), subject, checkout,
      'connect-us-499-4999-2-logins-1-check-v1', 'monthly', 'active',
      clock_timestamp() - interval '5 minutes', clock_timestamp() + interval '1 day');
    return subject;
  end;
  $$;

  create sequence public.qa_plaid_automation_writer_entered;
  create function public.qa_plaid_automation_expire_during_sync() returns trigger
    language plpgsql set search_path = '' as $$
  begin
    if new.transactions_cursor in ('expires-in-writer','consent-expires-in-writer') then
      perform nextval('public.qa_plaid_automation_writer_entered');
      perform pg_sleep(1.5);
    end if;
    return new;
  end;
  $$;
  create trigger qa_plaid_automation_expire before update of transactions_cursor on public.plaid_items
    for each row execute function public.qa_plaid_automation_expire_during_sync();
  create function public.qa_plaid_automation_set_end(p_subject uuid, p_soon boolean)
  returns void language sql security definer set search_path = '' as $$
    update mintea_billing.subscriptions
      set paid_through = clock_timestamp() + case when p_soon then interval '1 second' else interval '1 hour' end
      where subject_id = p_subject;
  $$;
  create function public.qa_plaid_automation_set_consent(p_item uuid, p_seconds integer)
  returns void language sql security definer set search_path = '' as $$
    update public.plaid_items set consent_expires_at = clock_timestamp() + p_seconds * interval '1 second'
      where id = p_item;
  $$;
  create function public.qa_plaid_automation_writer_calls()
  returns integer language sql security definer set search_path = '' as $$
    select case when is_called then last_value::integer else 0 end from public.qa_plaid_automation_writer_entered;
  $$;
  revoke all on function public.qa_plaid_automation_item(uuid,boolean,boolean),
    public.qa_plaid_automation_subscribe(uuid,text), public.qa_plaid_automation_set_end(uuid,boolean),
    public.qa_plaid_automation_set_consent(uuid,integer), public.qa_plaid_automation_writer_calls() from public, anon, authenticated, service_role;
  grant execute on function public.qa_plaid_automation_item(uuid,boolean,boolean),
    public.qa_plaid_automation_subscribe(uuid,text), public.qa_plaid_automation_set_end(uuid,boolean),
    public.qa_plaid_automation_set_consent(uuid,integer), public.qa_plaid_automation_writer_calls() to service_role;
`;

const data = result => {
  assert.ifError(result.error);
  return result.data;
};
const paused = result => assert.equal(result.error?.code, 'MPC01', JSON.stringify(result));

test('paid Plaid automation commits stop on consent expiry, paid expiry, and verified refunds through loopback PostgREST', {
  skip: !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withLedgerFixture(async ({ client, readers, service }) => {
    const rpc = (name, args = {}) => service.rpc(name, args).abortSignal(signal);
    const scope = async (owner, sandbox = false, setup = false) => ({
      p_item_id: data(await rpc('qa_plaid_automation_item', {
        p_owner_id: owner.id, p_sandbox: sandbox, p_setup: setup,
      })),
      p_household_id: data(await client(owner).from('profiles').select('household_id').eq('id', owner.id).single()).household_id,
    });
    const syncArgs = (item, start, next) => ({
      ...item, p_start_cursor: start, p_next_cursor: next, p_started_at: new Date().toISOString(),
      p_accounts: [], p_changes: [], p_removed: [],
    });
    const sync = (item, start, next) => rpc('apply_reviewed_plaid_transaction_sync_with_history', {
      ...syncArgs(item, start, next), p_initial_history_complete: true,
    }).single();
    const current = item => service.from('plaid_items')
      .select('transactions_cursor, initial_history_complete, last_balance_observation_at, updated_at, setup_pending')
      .eq('id', item.p_item_id).single().then(data);

    const paid = await scope(readers.owner);
    const pendingSetup = await scope(readers.owner, false, true);
    const lineage = randomUUID();
    const subject = data(await rpc('qa_plaid_automation_subscribe', { p_owner_id: readers.owner.id, p_lineage: lineage }));
    assert.ok(data(await rpc('read_plaid_automation_budget_v1', paid)) > 0);

    data(await rpc('qa_plaid_automation_set_end', { p_subject: subject, p_soon: true }));
    paused(await sync(paid, null, 'expires-in-writer'));
    assert.equal(data(await rpc('qa_plaid_automation_writer_calls')), 1);
    assert.equal((await current(paid)).transactions_cursor, null);
    assert.equal((await current(paid)).initial_history_complete, false);

    data(await rpc('qa_plaid_automation_set_end', { p_subject: subject, p_soon: false }));
    const consent = (item, p_seconds) => rpc('qa_plaid_automation_set_consent', { p_item: item.p_item_id, p_seconds }).then(data);
    await consent(paid, 60);
    const consentBudget = data(await rpc('read_plaid_automation_budget_v1', paid));
    assert.ok(consentBudget > 0 && consentBudget <= 60_000);
    await consent(paid, 1);
    paused(await sync(paid, null, 'consent-expires-in-writer'));
    assert.equal(data(await rpc('qa_plaid_automation_writer_calls')), 2);
    assert.equal(data(await rpc('read_plaid_automation_budget_v1', paid)), 0);
    assert.equal((await current(paid)).transactions_cursor, null);
    assert.equal((await current(paid)).initial_history_complete, false);
    paused(await sync(paid, null, 'already-expired'));

    await consent(paid, 3600);
    assert.equal(data(await sync(paid, null, 'active')).applied, true);
    const startedAt = data(await rpc('begin_plaid_balance_observation', { ...paid, p_realtime: false }));
    const refund = await rpc('apply_verified_connect_event', {
      p_source: 'stripe', p_environment: 'production', p_event_id: randomUUID(), p_lineage: lineage,
      p_billing_subject: subject, p_checkout_id: null, p_restore_id: null, p_cadence: 'monthly', p_status: 'refunded',
      p_purchased_at: new Date(Date.now() - 9 * 60_000).toISOString(),
      p_verified_at: new Date().toISOString(), p_paid_through: null, p_grace_through: null, p_provider_closed: true,
    });
    assert.equal(data(refund), true);
    assert.equal(data(await rpc('read_plaid_automation_budget_v1', paid)), 0);
    paused(await sync(paid, 'active', 'after-refund'));
    paused(await rpc('apply_plaid_transaction_sync', syncArgs(paid, 'active', 'legacy-worker')).single());
    paused(await rpc('apply_plaid_cached_balance_observation', { ...paid, p_started_at: startedAt, p_accounts: [] }).single());
    const pending = await current(pendingSetup);
    paused(await rpc('finish_plaid_setup', {
      ...pendingSetup, p_owner_id: readers.owner.id, p_expected_updated_at: pending.updated_at,
      p_accounts: [], p_institution_id: null, p_institution_name: null, p_institution_logo: null,
    }).single());
    assert.equal((await current(paid)).transactions_cursor, 'active');
    assert.equal((await current(paid)).last_balance_observation_at, null);
    assert.equal((await current(pendingSetup)).setup_pending, true);

    for (const item of [await scope(readers.outsider), await scope(readers.newcomer, true)]) {
      await consent(item, -60);
      assert.equal(data(await rpc('read_plaid_automation_budget_v1', item)), null);
      assert.equal(data(await sync(item, null, 'available')).applied, true);
      assert.equal((await current(item)).initial_history_complete, true);
    }
  }, signal, { fixtureSql, serviceAccess: true });
});
