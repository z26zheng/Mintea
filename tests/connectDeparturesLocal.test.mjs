import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { fixtureConnectProviderWindows, reviewFixtureConnectOpening } from '../scripts/local-ledger-connect-opening.mjs';

const fixtureSql = `
  update public.households set plaid_environment = 'production';
  insert into mintea_billing.policy (household_id, funded_through) select id, clock_timestamp() + interval '2 years'
    from public.households;
  update mintea_billing.policy set checkout_enabled = true;
  update mintea_billing.budget set checkout_limit = 12 where singleton;
  update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 24;
  ${fixtureConnectProviderWindows}
  ${reviewFixtureConnectOpening}
  create or replace function mintea_connect.paid_checkout_available(p_household_id uuid) returns boolean
    language sql set search_path = '' as $$select true$$;

  create function public.qa_departure(p_mode text, p_target uuid, p_evidence text) returns boolean
    language plpgsql security definer set search_path = '' as $$
  begin
    case p_mode
      when 'operator' then return mintea_billing.resolve_reviewed_checkout(p_target, p_evidence);
      when 'enable-member' then update public.household_members set role = 'owner' where user_id = p_target;
      when 'demote' then update public.household_members set role = 'member' where user_id = p_target;
      when 'depart' then delete from public.household_members where user_id = p_target;
      when 'detach' then update mintea_billing.subjects set payer_id = null where payer_id = p_target;
      when 'expire' then update mintea_billing.checkouts set created_at = created_at - interval '2 hours',
        expires_at = expires_at - interval '2 hours' where id = p_target;
      when 'redacted' then return exists(select 1 from mintea_billing.departures d
        join mintea_billing.checkouts c on c.id = d.checkout_id
        left join mintea_billing.subscriptions s on s.checkout_id = c.id
        where c.id = p_target and d.state = 'closed' and d.stripe_session is null
          and d.stripe_subscription is null and c.stripe_session is null and s.source_reference is null);
      when 'operational' then return mintea_billing.closure_sales_ready();
    end case;
    return found;
  end;
  $$;
  revoke all on function public.qa_departure(text,uuid,text) from public, anon, authenticated;
  grant execute on function public.qa_departure(text,uuid,text) to service_role;
`;
const checked = result => {
  assert.ifError(result.error);
  return result.data;
};

test('a departing payer can be reconciled after deletion, and a refund alone never permits another subscription', {
  skip: process.env.MINTEA_LOCAL_CONNECT_BILLING_WORKERS !== '1',
}, async () => {
  await withLedgerFixture(async ({ client, readers, service }) => {
    const { owner, member, newcomer, outsider } = readers;
    const admin = (p_mode, p_target, p_evidence = null) =>
      service.rpc('qa_departure', { p_mode, p_target, p_evidence }).then(checked);
    const scope = async reader => ({
      p_user_id: reader.id, p_session_id: reader.session, p_aal: 'aal1',
      p_household_id: checked(await service.from('profiles').select('household_id').eq('id', reader.id).single()).household_id,
    });
    const begin = async (reader, p_source) => service.rpc('begin_connect_checkout', {
      ...await scope(reader), p_source, p_cadence: 'monthly', p_model: 'a'.repeat(64),
    }).then(checked);
    const status = async reader => service.rpc('read_connect_billing', await scope(reader)).single().then(checked);
    const work = (p_action, p_lease = null) => service.rpc('connect_closure_work', { p_action, p_lease });
    const ok = (action, lease) => work(action, lease).then(checked);
    const apply = event => service.rpc('apply_verified_connect_event', event).then(checked);
    assert.equal(await admin('operational', owner.id), false);
    assert.ok((await client(owner).rpc('connect_closure_work', { p_action: 'claim', p_lease: null })).error);
    const emptyQueue = { ready: 0, working: 0, review: 0, unsettled: 0 };
    assert.deepEqual(await ok('check'), emptyQueue);
    const sweptAt = checked(await service.rpc('sweep_connect_plaid_retirement'));
    assert.equal(checked(await service.rpc('confirm_connect_plaid_retirement_monitor', { p_swept_at: sweptAt })), true);
    assert.deepEqual(await ok('acknowledge'), emptyQueue);
    assert.equal(await admin('operational', owner.id), true);
    await admin('enable-member', member.id);
    const [web] = await begin(owner, 'stripe');
    const time = Date.now();
    const at = delta => new Date(time + delta).toISOString();
    const charge = {
      p_source: 'stripe', p_environment: 'production', p_event_id: 'fixture-paid',
      p_lineage: 'sub_fixture', p_billing_subject: web.billing_subject, p_checkout_id: web.checkout_id,
      p_restore_id: null, p_cadence: 'monthly', p_status: 'active', p_purchased_at: at(0),
      p_verified_at: at(0), p_paid_through: at(30 * 86400_000), p_grace_through: null, p_provider_closed: false,
    };
    assert.equal(await apply({ ...charge, p_provider_closed: true }), false);
    assert.equal(await apply(charge), true);
    await admin('demote', owner.id);
    assert.equal((await ok('check')).ready, 0, 'a role change alone does not stop the plan');
    assert.equal((await status(member)).status, 'active');
    assert.equal(await apply({ ...charge, p_status: 'refunded', p_event_id: 'fixture-refund',
      p_paid_through: null, p_verified_at: at(30) }), true);
    assert.equal((await status(member)).coverage_ends_at, null);
    assert.equal((await status(member)).checkout_available, false);
    assert.deepEqual(await begin(member, 'google'), []);
    await admin('depart', owner.id);
    await admin('detach', owner.id);
    assert.equal((await ok('check')).ready, 1, 'duplicate departure observers enqueue one request');
    assert.equal((await status(member)).checkout_available, false);
    const claims = await Promise.all([ok('claim'), ok('claim')]);
    assert.equal(claims.filter(job => job.claimed).length, 1);
    const task = claims.find(job => job.claimed);
    assert.equal(task.subject, web.billing_subject);
    assert.equal(task.subscriptionId, 'sub_fixture');
    assert.equal(task.checkoutId, web.checkout_id);
    for (const value of [owner.id, owner.email, member.id]) assert.ok(!JSON.stringify(task).includes(value));
    assert.ok((await work('confirmed', randomUUID())).error);
    assert.equal((await ok('check')).working, 1);
    assert.deepEqual(await ok('confirmed', task.lease), { recorded: true });
    assert.ok((await work('confirmed', task.lease)).error);
    assert.equal(await admin('redacted', web.checkout_id), true);
    assert.equal((await status(member)).checkout_available, true);
    assert.equal(await apply({ ...charge, p_event_id: 'stale-payer', p_verified_at: at(90) }), false);

    // A user remains able to leave if the store is unreachable. The new
    // owner cannot spend the old grant and the original session cannot pay twice.
    const [pending] = await begin(member, 'stripe');
    assert.equal(checked(await service.rpc('record_connect_stripe_session', {
      p_billing_subject: pending.billing_subject, p_checkout_id: pending.checkout_id,
      p_stripe_session: 'cs_live_fictional_session', p_expired: false,
    })), true);
    await admin('detach', member.id);
    const next = await ok('claim');
    assert.equal(next.sessionId, 'cs_live_fictional_session');
    assert.deepEqual(await ok('review', next.lease), { recorded: true });
    assert.deepEqual(await ok('claim'), { claimed: false });
    assert.equal((await ok('check')).review, 1);
    assert.equal(await admin('operator', pending.checkout_id, 'a'.repeat(64)), false);
    await admin('expire', pending.checkout_id);
    assert.equal(await admin('operator', pending.checkout_id, 'missing-proof'), false);
    assert.equal(await admin('operator', pending.checkout_id, 'a'.repeat(64)), true);
    assert.equal(await admin('operator', pending.checkout_id, 'a'.repeat(64)), true);
    assert.equal(await admin('operator', pending.checkout_id, 'b'.repeat(64)), false);
    assert.equal(await admin('redacted', pending.checkout_id), true);

    const [native] = await begin(newcomer, 'apple');
    await admin('expire', native.checkout_id);
    assert.equal((await ok('check')).unsettled, 0, 'the current funded lease stays in the renewal review');
    assert.equal((await status(newcomer)).status, 'checkout_pending');
    assert.deepEqual(await begin(newcomer, 'google'), []);
    const [independent] = await begin(outsider, 'stripe');
    assert.ok(independent.checkout_id, 'another funded household can start payment after native cancellation');
    assert.equal(checked(await service.rpc('release_connect_checkout', {
      ...await scope(outsider), p_checkout_id: independent.checkout_id,
    })), true);
    assert.equal(await admin('operator', native.checkout_id, 'c'.repeat(64)), true);
    assert.equal((await status(newcomer)).checkout_available, true);
    assert.equal((await ok('check')).unsettled, 0);

    // A departure with no original provider reference must never reach Stripe.
    await begin(outsider, 'stripe');
    await admin('detach', outsider.id);
    assert.deepEqual(await ok('claim'), { claimed: false });
    assert.equal((await ok('acknowledge')).review, 1);
    assert.equal(await admin('operational', newcomer.id), false);
  }, AbortSignal.timeout(120_000), { serviceAccess: true, fixtureSql });
});
