import assert from 'node:assert/strict';
import { withLedgerFixture } from './local-ledger-fixture.mjs';
import { fixtureConnectProviderWindows, reviewFixtureConnectOpening, reviewFixtureConnectRenewal } from './local-ledger-connect-opening.mjs';

if (process.env.MINTEA_LOCAL_CONNECT_BILLING !== '1') {
  process.exitCode = 2;
  console.error('Set MINTEA_LOCAL_CONNECT_BILLING=1 to run the disposable Connect billing rehearsal.');
} else {
  await withLedgerFixture(rehearse, AbortSignal.timeout(120_000), { serviceAccess: true, fixtureSql: `
    update public.households set plaid_environment = 'production';
    insert into mintea_billing.policy (household_id, funded_through)
      select id, clock_timestamp() + interval '2 years' from public.households;
    update mintea_billing.budget set checkout_limit = 7 where singleton;
    update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 14;
    select public.confirm_connect_plaid_retirement_monitor(public.sweep_connect_plaid_retirement());
    select public.connect_closure_work('acknowledge', null);
    ${fixtureConnectProviderWindows}
    ${reviewFixtureConnectOpening}
    create or replace function mintea_connect.paid_checkout_available(p_household_id uuid) returns boolean
      language sql set search_path = '' as $$select true$$;
    create function public.fixture_connect_billing(p_action text, p_id uuid) returns void
      language plpgsql security definer set search_path = '' as $$
    declare disposable uuid;
    begin
      case p_action
        when 'enable' then
          update mintea_billing.policy set checkout_enabled = true where household_id = p_id;
          ${reviewFixtureConnectRenewal}
        when 'pause' then
          update mintea_billing.policy set checkout_enabled = false where household_id = p_id;
          ${reviewFixtureConnectRenewal}
        when 'promote' then update public.household_members set role = 'owner' where user_id = p_id;
        when 'demote' then update public.household_members set role = 'member' where user_id = p_id;
        when 'stale-checkout-membership' then
          update mintea_billing.checkouts set membership_token = gen_random_uuid() where id = p_id;
        when 'current-checkout-membership' then
          update mintea_billing.checkouts c set membership_token = member.membership_token
            from mintea_billing.subjects subject join public.household_members member
              on member.user_id = subject.payer_id and member.household_id = subject.household_id
            where c.id = p_id and c.subject_id = subject.id;
        when 'expire' then update mintea_billing.checkouts set created_at = created_at - interval '2 hours',
          expires_at = expires_at - interval '2 hours' where id = p_id;
        when 'resolve' then update mintea_billing.checkouts set resolved_at = clock_timestamp() where id = p_id;
        when 'release-fixture' then update mintea_billing.checkouts set released_at = clock_timestamp() where id = p_id;
        when 'reopen-fixture' then update mintea_billing.checkouts set resolved_at = null, released_at = null where id = p_id;
        when 'depart' then delete from public.household_members where user_id = p_id;
        when 'redact' then update mintea_billing.subjects set payer_id = null where payer_id = p_id;
        when 'remove-policy' then delete from mintea_billing.policy where household_id = p_id;
        when 'move-policy' then update mintea_billing.policy set household_id = gen_random_uuid() where household_id = p_id;
        when 'delete-household' then
          insert into public.households (name) values ('Disposable billing household') returning id into disposable;
          insert into mintea_billing.policy (household_id) values (disposable);
          delete from public.households where id = disposable;
          if mintea_billing.is_managed(disposable) then raise exception 'Deleted household retained its policy'; end if;
      end case;
    end;
    $$;
    revoke all on function public.fixture_connect_billing(text,uuid) from public, anon, authenticated;
    grant execute on function public.fixture_connect_billing(text,uuid) to service_role;
  ` });
}

async function rehearse({ service, client, readers }) {
  const checked = result => {
    assert.equal(result.error, null, result.error?.message);
    return result.data;
  };
  const admin = (p_action, p_id) => service.rpc('fixture_connect_billing', { p_action, p_id }).then(checked);
  const scope = async reader => {
    const home = checked(await service.from('profiles').select('household_id').eq('id', reader.id).single());
    return { p_user_id: reader.id, p_household_id: home.household_id, p_session_id: reader.session, p_aal: 'aal1' };
  };
  const owner = await scope(readers.owner);
  const member = await scope(readers.member);
  const newcomer = await scope(readers.newcomer);
  const status = args => service.rpc('read_connect_billing', args).single().then(checked);
  const begin = (args, p_source, p_cadence = 'annual') =>
    service.rpc('begin_connect_checkout', { ...args, p_source, p_cadence, p_model: 'a'.repeat(64) });
  const manage = (args, p_source) => service.rpc('read_connect_billing_owner', { ...args, p_source }).then(checked);
  const restoreCheckout = (args, p_source) => service.rpc('begin_connect_restore', { ...args, p_source }).then(checked);
  const apply = body => service.rpc('apply_verified_connect_event', body).then(checked);
  const release = (args, p_checkout_id) => service.rpc('release_connect_checkout', { ...args, p_checkout_id }).then(checked);

  assert.deepEqual(await status(owner), {
    status: 'free', checkout_available: false, is_billing_owner: false,
    purchase_source: null, cadence: null, coverage_ends_at: null, provider_open: false,
  });
  assert.deepEqual(checked(await begin(owner, 'stripe')), []);
  assert.ok((await client(readers.owner).rpc('read_connect_billing', owner)).error);
  assert.ok((await status(owner)).coverage_ends_at === null);
  assert.ok((await service.rpc('read_connect_billing', { ...owner, p_session_id: member.p_session_id })).error);
  assert.ok((await service.rpc('read_connect_billing', { ...owner, p_household_id: newcomer.p_household_id })).error);
  for (const p_action of ['remove-policy', 'move-policy']) {
    const result = await service.rpc('fixture_connect_billing', { p_action, p_id: owner.p_household_id });
    assert.equal(result.error?.code, '23514');
  }
  await admin('delete-household', owner.p_household_id);

  await admin('enable', owner.p_household_id);
  assert.equal((await status(owner)).checkout_available, true);
  assert.deepEqual(checked(await begin(member, 'google')), []);
  await admin('promote', member.p_user_id);
  const starts = await Promise.all([begin(owner, 'stripe'), begin(member, 'apple')]);
  const admitted = starts.flatMap((result, index) => checked(result).map(row => ({
    ...row, payer: index === 0 ? owner : member, other: index === 0 ? member : owner, source: index === 0 ? 'stripe' : 'apple',
  })));
  assert.equal(admitted.length, 1);
  const purchase = admitted[0];
  await admin('expire', purchase.checkout_id);
  assert.equal((await status(owner)).status, 'checkout_pending');
  assert.deepEqual(checked(await begin(purchase.other, 'google')), []);
  const clock = Date.now();
  const stamp = ms => new Date(ms).toISOString();
  const event = {
    p_source: purchase.source, p_environment: 'production', p_event_id: 'fixture-pending',
    p_lineage: 'fictional-store-lineage', p_billing_subject: purchase.billing_subject,
    p_checkout_id: purchase.source === 'stripe' ? purchase.checkout_id : null, p_restore_id: null,
    p_cadence: 'annual', p_status: 'pending', p_purchased_at: stamp(clock - 90 * 60_000),
    p_verified_at: stamp(clock), p_paid_through: null, p_grace_through: null, p_provider_closed: false,
  };
  assert.equal(await apply({ ...event, p_environment: 'sandbox' }), false);
  await admin('demote', purchase.payer.p_user_id);
  assert.deepEqual(await manage(purchase.payer, purchase.source), [{
    billing_subject: purchase.billing_subject, source_reference: null,
  }]);
  assert.notEqual((await manage(purchase.other, purchase.source))[0].billing_subject, purchase.billing_subject);
  for (const source of ['stripe', 'apple', 'google'].filter(source => source !== purchase.source)) {
    assert.deepEqual(await manage(purchase.payer, source), []);
    assert.deepEqual(await restoreCheckout(purchase.payer, source), []);
  }
  const [pending] = checked(await service.rpc('read_connect_pending_checkout', purchase.payer));
  assert.equal(pending.can_resume, false);
  assert.deepEqual(checked(await begin(purchase.payer, purchase.source)), []);
  assert.equal(await release(purchase.payer, purchase.checkout_id), false);
  for (const state of ['resolve', 'release-fixture']) {
    await admin(state, purchase.checkout_id);
    assert.deepEqual(await manage(purchase.payer, purchase.source), []);
    assert.deepEqual(await restoreCheckout(purchase.payer, purchase.source), []);
    await admin('reopen-fixture', purchase.checkout_id);
  }
  await admin('stale-checkout-membership', purchase.checkout_id);
  assert.deepEqual(await manage(purchase.payer, purchase.source), []);
  assert.deepEqual(await restoreCheckout(purchase.payer, purchase.source), []);
  await admin('current-checkout-membership', purchase.checkout_id);
  const [restore] = await restoreCheckout(purchase.payer, purchase.source);
  assert.equal(restore.billing_subject, purchase.billing_subject);
  assert.equal(await apply({ ...event, p_restore_id: restore.restore_id }), false);
  assert.equal(await apply(event), true);
  await admin('promote', purchase.payer.p_user_id);
  assert.equal(await release(purchase.payer, purchase.checkout_id), false);
  await admin('demote', purchase.payer.p_user_id);
  const active = { ...event, p_event_id: 'fixture-active', p_status: 'active', p_verified_at: stamp(clock + 1_000),
    p_paid_through: stamp(clock + 86400_000) };
  assert.equal(await apply(active), true);
  assert.equal((await status(purchase.other)).status, 'active');
  assert.equal((await status(purchase.other)).is_billing_owner, false);
  assert.equal((await manage(purchase.payer, purchase.source))[0].billing_subject, purchase.billing_subject);
  await admin('pause', owner.p_household_id);
  assert.equal(Date.parse((await status(owner)).coverage_ends_at), Date.parse(active.p_paid_through));
  assert.equal((await status(owner)).checkout_available, false);
  const grace = { ...active, p_event_id: 'fixture-grace', p_status: 'past_due',
    p_verified_at: stamp(clock + 2_000), p_grace_through: stamp(clock + 172800_000) };
  assert.equal(await apply(grace), true);
  assert.equal(await apply(active), true);
  assert.equal(await apply({ ...active, p_event_id: 'fixture-stale' }), false);
  assert.equal((await status(owner)).status, 'past_due');
  const canceled = { ...active, p_event_id: 'fixture-cancelling', p_status: 'cancelling', p_verified_at: stamp(clock + 3_000) };
  assert.equal(await apply(canceled), true);
  assert.equal((await status(owner)).status, 'cancelling');
  const refund = { ...active, p_event_id: 'fixture-refund', p_status: 'refunded', p_verified_at: stamp(clock + 4_000) };
  assert.equal(await apply({ ...refund, p_restore_id: restore.restore_id }), true);
  assert.equal((await status(owner)).coverage_ends_at, null);
  assert.equal((await manage(purchase.payer, purchase.source))[0].billing_subject, purchase.billing_subject);
  assert.equal(await apply({ ...active, p_event_id: 'fixture-resurrect', p_verified_at: stamp(clock + 5_000) }), false);
  await admin('enable', newcomer.p_household_id);
  const [abandoned] = checked(await begin(newcomer, 'stripe'));
  assert.equal(await release(purchase.other, abandoned.checkout_id), false);
  // Simulate the authenticated service after it confirms the checkout cannot pay.
  assert.equal(await release(newcomer, abandoned.checkout_id), true);
  const [replacement] = checked(await begin(newcomer, 'google'));
  assert.notEqual(replacement.checkout_id, abandoned.checkout_id);
  assert.equal(await apply({ ...active, p_billing_subject: abandoned.billing_subject, p_source: 'stripe',
    p_event_id: 'fixture-released', p_lineage: 'released-lineage', p_checkout_id: abandoned.checkout_id,
    p_purchased_at: stamp(Date.parse(abandoned.expires_at) - 60 * 60_000), p_verified_at: stamp(Date.now()) }), false);
  await admin('depart', purchase.payer.p_user_id);
  assert.equal((await status(purchase.other)).status, 'free');
  await admin('redact', purchase.payer.p_user_id);
  assert.equal(await apply({ ...refund, p_event_id: 'fixture-detached', p_verified_at: stamp(clock + 6_000) }), false);
  console.log('Connect billing routes preserve household scope, paid terms and reserved checkout across real PostgreSQL transactions and PostgREST.');
}
