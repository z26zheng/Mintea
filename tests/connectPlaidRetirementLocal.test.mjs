import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { retireConnectPlaid } from '../scripts/retire-connect-plaid.mjs';
import { reviewFixtureConnectOpening } from '../scripts/local-ledger-connect-opening.mjs';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';

const fixtureSql = `
  update public.households set plaid_environment = 'production';
  update mintea_billing.budget set checkout_limit = 3 where singleton;

  create function public.qa_connect_retirement_paid(p_owner_id uuid, p_household_id uuid, p_legacy boolean)
  returns jsonb language plpgsql security definer set search_path = '' as $$
  declare
    subject uuid;
    checkout uuid;
    legacy uuid;
    purchased timestamptz := date_trunc('milliseconds', clock_timestamp() - interval '15 minutes');
    lineage text := 'fixture-' || p_household_id;
  begin
    if p_legacy then
      insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, plaid_environment)
        values (p_household_id, p_owner_id, 'fixture-legacy-' || p_household_id, 'production') returning id into legacy;
      insert into public.plaid_item_secrets (item_id, access_token) values (legacy, 'fictional-legacy-access');
    end if;
    update mintea_plaid_pilot.policy set enabled = true, reader_id = p_owner_id, household_id = p_household_id,
      lifetime_limit = 40, household_lifetime_limit = 40 where singleton;
    insert into mintea_connect.policy (household_id) values (p_household_id);
    insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values (p_household_id, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days',
        case when p_legacy then 1 else 0 end);
    update mintea_connect.policy set enabled = true where household_id = p_household_id;
    -- An existing pilot bank needs a funded provider window before the
    -- household enters billing. The first verified payment ends that bridge.
    insert into mintea_billing.policy (household_id, funded_through, legacy_automation_through)
      values (p_household_id, clock_timestamp() + interval '2 years',
        case when p_legacy then clock_timestamp() + interval '1 day' end);
    update mintea_billing.policy set checkout_enabled = true where household_id = p_household_id;
    ${reviewFixtureConnectOpening}
    insert into mintea_billing.subjects (payer_id, household_id)
      values (p_owner_id, p_household_id) returning id into subject;
    insert into mintea_billing.checkouts (household_id, subject_id, membership_token,
      source, cadence, created_at, expires_at)
      select p_household_id, subject, m.membership_token,
        'stripe', 'monthly', purchased, purchased + interval '60 minutes'
      from public.household_members m where m.user_id = p_owner_id and m.household_id = p_household_id
      returning id into checkout;
    if public.apply_verified_connect_event('stripe', 'production', 'paid-' || p_household_id, lineage, subject,
        checkout, null, 'monthly', 'active', purchased, purchased, purchased + interval '30 days', null, false)
        is distinct from true then raise exception 'Fictional payment was not accepted'; end if;
    if exists (select 1 from mintea_billing.legacy_automation_items where household_id = p_household_id)
      then raise exception 'Fictional payment did not complete the bank transition'; end if;
    return jsonb_build_object('subject', subject, 'checkout', checkout, 'lineage', lineage, 'purchasedAt', purchased, 'legacy', legacy);
  end;
  $$;

  -- Seed the held purchase that existed before removal started. Live checkout
  -- correctly rejects while the retirement queue is dispatching.
  create function public.qa_connect_retirement_pending(
    p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text
  ) returns table (billing_subject uuid, checkout_id uuid)
  language plpgsql security definer set search_path = '' as $$
  declare
    member public.household_members%rowtype := mintea_billing.current_membership(
      p_user_id, p_household_id, p_session_id, p_aal);
    started timestamptz := clock_timestamp();
  begin
    if member.role <> 'owner' then return; end if;
    return query
      insert into mintea_billing.checkouts as c (subject_id, household_id, membership_token, source, cadence, created_at, expires_at)
        select s.id, s.household_id, member.membership_token, 'stripe', 'monthly', started, started + interval '60 minutes'
        from mintea_billing.subjects s where s.payer_id = p_user_id and s.household_id = p_household_id
        returning c.subject_id, c.id;
  end;
  $$;

  create function public.qa_connect_retirement_expire(p_checkout_id uuid)
  returns void language sql security definer set search_path = '' as $$
    update mintea_billing.subscriptions set paid_through = clock_timestamp() - interval '1 minute' where checkout_id = p_checkout_id;
  $$;

  create function public.qa_connect_retirement_ready()
  returns boolean language sql security definer set search_path = '' as $$
    select mintea_connect_retirement.sales_ready();
  $$;

  create function public.qa_connect_retirement_activity(p_household_id uuid, p_account_id uuid)
  returns void language sql security definer set search_path = '' as $$
    insert into public.transactions (household_id, account_id, date, description, amount_cents, currency)
      values (p_household_id, p_account_id, date '2026-12-26', 'Fictional existing activity', -235, 'USD');
  $$;

  revoke all on function public.qa_connect_retirement_paid(uuid,uuid,boolean),
    public.qa_connect_retirement_pending(uuid,uuid,uuid,text), public.qa_connect_retirement_expire(uuid), public.qa_connect_retirement_ready(),
    public.qa_connect_retirement_activity(uuid,uuid) from public, anon, authenticated, service_role;
  grant execute on function public.qa_connect_retirement_paid(uuid,uuid,boolean),
    public.qa_connect_retirement_pending(uuid,uuid,uuid,text), public.qa_connect_retirement_expire(uuid), public.qa_connect_retirement_ready(),
    public.qa_connect_retirement_activity(uuid,uuid) to service_role;
`;

const checked = (response) => {
  assert.ifError(response.error);
  return response.data;
};
const fingerprint = value => createHash('sha256').update(value).digest('hex');
const fixtureSkip = !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST;

test('paid Plaid retirement preserves ledger data and requires proof after expiry or an ambiguous removal', {
  skip: fixtureSkip,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withLedgerFixture(async ({ service, client, readers }) => {
    const rpc = (name, args = {}) => service.rpc(name, args).abortSignal(signal);
    const seed = async (reader, legacy = false) => {
      const profile = checked(await service.from('profiles').select('household_id').eq('id', reader.id).single());
      const scope = { p_owner_id: reader.id, p_household_id: profile.household_id, p_session_id: reader.session, p_aal: 'aal1' };
      const billing = await rpc('qa_connect_retirement_paid', {
        p_owner_id: reader.id, p_household_id: profile.household_id, p_legacy: legacy,
      }).then(checked);
      return { scope, billing };
    };
    const attach = async ({ scope }, providerItem, accessToken) => {
      const link = fingerprint('link-' + randomUUID());
      const token = fingerprint('token-' + randomUUID());
      const reservation = await rpc('claim_plaid_live_link_v3', { ...scope, p_allow_pilot: false }).single().then(checked);
      assert.equal(reservation.admitted, true);
      assert.equal(await rpc('register_plaid_pilot_link', {
        ...scope, p_reservation_id: reservation.reservation_id, p_link_fingerprint: link,
        p_expires_at: new Date(Date.now() + 60_000).toISOString(),
      }).then(checked), true);
      assert.equal(await rpc('confirm_plaid_pilot_link', { p_link_fingerprint: link, p_public_fingerprint: token }).then(checked), true);
      const exchange = { ...scope, p_environment: 'production', p_fingerprint: token };
      const claim = await rpc('claim_plaid_live_exchange_v3', { ...exchange, p_allow_pilot: false }).single().then(checked);
      assert.equal(claim.phase, 'exchange');
      assert.equal(await rpc('stage_plaid_exchange', {
        p_owner_id: scope.p_owner_id, p_fingerprint: token, p_attempt_id: claim.claim_id,
        p_provider_item_id: providerItem, p_access_token: accessToken,
      }).then(checked), true);
      const saved = await rpc('attach_plaid_exchange', { ...exchange, p_attempt_id: claim.claim_id, p_phone: null })
        .single().then(checked);
      assert.equal(saved.phase, 'saved');
      return saved.saved_item_id;
    };

    let verifiedAt = Date.now();
    const billingEvent = ({ billing }, status, providerClosed = false) => {
      verifiedAt = Math.max(Date.now(), verifiedAt + 1);
      return rpc('apply_verified_connect_event', {
        p_source: 'stripe', p_environment: 'production', p_event_id: 'fixture-' + randomUUID(),
        p_lineage: billing.lineage, p_billing_subject: billing.subject, p_checkout_id: billing.checkout,
        p_restore_id: null, p_cadence: 'monthly', p_status: status, p_purchased_at: billing.purchasedAt,
        p_verified_at: new Date(verifiedAt).toISOString(),
        p_paid_through: status === 'active' ? new Date(verifiedAt + 86_400_000).toISOString() : null,
        p_grace_through: null, p_provider_closed: providerClosed,
      }).then(checked);
    };
    const renewalCheckout = async ({ scope }) => {
      const checkoutScope = {
        p_user_id: scope.p_owner_id, p_household_id: scope.p_household_id,
        p_session_id: scope.p_session_id, p_aal: scope.p_aal,
      };
      assert.deepEqual(await rpc('begin_connect_checkout', {
        ...checkoutScope, p_source: 'stripe', p_cadence: 'monthly', p_model: 'a'.repeat(64),
      }).then(checked), []);
      const grant = await rpc('qa_connect_retirement_pending', checkoutScope).single().then(checked);
      return { billing: { subject: grant.billing_subject, checkout: grant.checkout_id,
        purchasedAt: new Date().toISOString(), lineage: 'new-subscription-' + randomUUID() } };
    };
    const valid = await seed(readers.owner);
    const expiring = await seed(readers.newcomer);
    const legacy = await seed(readers.outsider, true);
    const paidItem = await attach(valid, 'fixture-paid-first', 'fictional-paid-first');
    const expiringItem = await attach(expiring, 'fixture-paid-next', 'fictional-paid-next');
    const reused = await attach(legacy, 'fixture-legacy-' + legacy.scope.p_household_id, 'fictional-legacy-access');
    assert.equal(reused, legacy.billing.legacy);
    const account = checked(await service.from('accounts').insert({
      name: 'Saved fixture account', plaid_item_id: paidItem, plaid_account_id: 'fixture-account',
      type: 'depository', owner_user_id: readers.owner.id, household_id: valid.scope.p_household_id,
      current_balance_cents: 317, currency: 'USD',
    }).select('id').single());
    checked(await rpc('qa_connect_retirement_activity', {
      p_account_id: account.id, p_household_id: valid.scope.p_household_id,
    }));
    const seen = [];
    let newPayment;
    const removeProvider = async (token, deadline) => {
      seen.push(token);
      assert.ok(performance.now() < deadline);
      if (token === 'fictional-paid-first') {
        assert.deepEqual(await remove(paidItem), { state: 'unavailable' });
        newPayment = await renewalCheckout(valid);
        assert.equal(await billingEvent(newPayment, 'active'), false, 'a new paid grant must wait during dispatch');
        return;
      }
      assert.equal(token, 'fictional-paid-next');
      throw new Error('Fictional lost provider reply');
    };
    const operator = (...args) => retireConnectPlaid(args, { admin: service, removeProvider });
    const ready = () => rpc('qa_connect_retirement_ready').then(checked);
    const remove = (item) => operator('remove', item, '--confirm');
    assert.equal(await ready(), false);
    const initial = await operator('sweep');
    assert.deepEqual(initial.jobs, []);
    assert.deepEqual(await operator('confirm-monitor', initial.sweptAt, '--reviewed'), { reviewed: true });
    assert.equal(await ready(), true);
    assert.ok((await client(readers.owner).rpc('list_connect_plaid_retirement', {})).error);
    assert.ok((await client(readers.owner).rpc('claim_connect_plaid_retirement', { p_item_id: paidItem })).error);

    assert.equal(await billingEvent(valid, 'lapsed'), true);
    assert.equal((await operator('sweep')).jobs.find(row => row.item_id === paidItem).state, 'review');
    assert.deepEqual(await operator('approve', paidItem, '--verified-store-ended'), { approved: false });
    assert.equal(await billingEvent(valid, 'active'), true);
    assert.deepEqual(await remove(paidItem), { state: 'unavailable' });
    assert.deepEqual(seen, []);
    assert.equal(await billingEvent(valid, 'lapsed', true), true);
    assert.equal(await billingEvent(legacy, 'lapsed', true), true);
    checked(await service.rpc('qa_connect_retirement_expire', { p_checkout_id: expiring.billing.checkout }));
    assert.equal(await ready(), false);
    const queued = await operator('sweep');
    assert.deepEqual(Object.fromEntries(queued.jobs.map(row => [row.item_id, row.state])), {
      [paidItem]: 'ready', [expiringItem]: 'review',
    });
    assert.deepEqual(await operator('confirm-monitor', queued.sweptAt, '--reviewed'), { reviewed: false });
    assert.deepEqual(await remove(expiringItem), { state: 'unavailable' });
    assert.deepEqual(await remove(paidItem), { state: 'completed' });
    assert.equal(await billingEvent(newPayment, 'active'), true);
    assert.deepEqual(await remove(paidItem), { state: 'unavailable' });
    assert.deepEqual(checked(await client(readers.owner).from('accounts').select('id,is_manual,current_balance_cents,plaid_item_id')
      .eq('id', account.id).single()), { id: account.id, is_manual: true, current_balance_cents: 317, plaid_item_id: null });
    assert.equal(checked(await client(readers.owner).from('transactions').select('amount_cents').eq('account_id', account.id)
      .single()).amount_cents, -235);
    assert.ok(checked(await service.from('plaid_items').select('id').eq('id', reused).single()));

    assert.deepEqual(await operator('approve', expiringItem, '--verified-store-ended'), { approved: false });
    assert.equal(await billingEvent(expiring, 'lapsed', true), true);
    assert.deepEqual(await operator('approve', expiringItem, '--verified-store-ended'), { approved: true });
    const uncertain = await remove(expiringItem);
    assert.equal(uncertain.state, 'uncertain');
    assert.ok(uncertain.attemptId);
    assert.deepEqual(await remove(expiringItem), { state: 'unavailable' });
    assert.deepEqual(seen, ['fictional-paid-first', 'fictional-paid-next']);
    assert.ok(checked(await service.from('plaid_items').select('disconnect_requested_at').eq('id', expiringItem).single())
      .disconnect_requested_at);
    const reconcile = () => operator('reconcile', expiringItem, uncertain.attemptId, '--verified-plaid-detached');
    assert.deepEqual(await reconcile(), { state: 'completed' });
    assert.deepEqual(await reconcile(), { state: 'completed' });
    const completed = await operator('sweep');
    assert.deepEqual(completed.jobs, []);
    assert.deepEqual(await operator('confirm-monitor', completed.sweptAt, '--reviewed'), { reviewed: true });
    assert.equal(await ready(), true);
  }, signal, { fixtureSql, serviceAccess: true });
});
