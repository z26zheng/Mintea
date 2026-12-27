import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { reviewFixtureConnectOpening, reviewFixtureConnectRenewal } from '../scripts/local-ledger-connect-opening.mjs';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';

const fixtureSql = `
  update public.households set plaid_environment = 'production';
  update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 2;
  select public.confirm_connect_plaid_retirement_monitor(public.sweep_connect_plaid_retirement());
  select public.connect_closure_work('acknowledge', null);

  create function public.qa_paid_connect_fund(p_pilot_owner uuid, p_pilot_household uuid, p_limit integer)
  returns void language sql security definer set search_path = '' as $$
    update mintea_plaid_pilot.policy set enabled = true, reader_id = p_pilot_owner,
      household_id = p_pilot_household, lifetime_limit = p_limit, household_lifetime_limit = p_limit where singleton;
    ${reviewFixtureConnectRenewal}
  $$;

  create function public.qa_paid_connect_manage(p_household_id uuid)
  returns void language plpgsql security definer set search_path = '' as $$
  begin
    insert into mintea_billing.policy (household_id) values (p_household_id);
    insert into mintea_connect.policy (household_id) values (p_household_id);
    insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values (p_household_id, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', 0);
    update mintea_connect.policy set enabled = true where household_id = p_household_id;
    update mintea_billing.policy set checkout_enabled = true, funded_through = clock_timestamp() + interval '2 years'
      where household_id = p_household_id;
    update mintea_billing.budget set checkout_limit = 1 where singleton;
    ${reviewFixtureConnectOpening}
  end;
  $$;

  create function public.qa_paid_connect_spend()
  returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('spent', b.spent, 'receipts', (select count(*) from mintea_plaid_pilot.receipts),
      'checkoutIssued', (select issued from mintea_billing.budget where singleton))
    from mintea_plaid_pilot.policy b where singleton;
  $$;

  revoke all on function public.qa_paid_connect_fund(uuid,uuid,integer), public.qa_paid_connect_manage(uuid),
    public.qa_paid_connect_spend() from public, anon, authenticated, service_role;
  grant execute on function public.qa_paid_connect_fund(uuid,uuid,integer), public.qa_paid_connect_manage(uuid),
    public.qa_paid_connect_spend() to service_role;
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

const fingerprint = (value) => createHash('sha256').update(value).digest('hex');
const plus = (offset) => new Date(Date.now() + offset).toISOString();

test('funded Connect admits two shared seats, preserves exact recovery, and pauses provider refresh on lapse', {
  skip: !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withLedgerFixture(async ({ service, client, readers }) => {
    const { owner, member, newcomer, outsider } = readers;
    const householdOf = async (reader) => data(await client(reader).from('profiles').select('household_id')
      .eq('id', reader.id).abortSignal(signal).single()).household_id;
    const [paidHome, otherPaidHome, pilotHome] = await Promise.all([owner, newcomer, outsider].map(householdOf));
    const bankScope = (reader, home) => ({
      p_owner_id: reader.id, p_household_id: home, p_session_id: reader.session, p_aal: 'aal1',
    });
    const paid = bankScope(owner, paidHome);
    const sibling = bankScope(member, paidHome);
    const pilot = bankScope(outsider, pilotHome);
    const checkoutScope = (request) => ({
      p_user_id: request.p_owner_id, p_household_id: request.p_household_id, p_session_id: request.p_session_id,
      p_aal: request.p_aal, p_source: 'stripe', p_cadence: 'monthly', p_model: 'a'.repeat(64),
    });
    const rpc = (name, args = {}) => service.rpc(name, args).abortSignal(signal);
    const fund = (request, limit) => rpc('qa_paid_connect_fund', {
      p_pilot_owner: request.p_owner_id, p_pilot_household: request.p_household_id, p_limit: limit,
    }).then(data);
    const claimLink = (request, allowPilot = false) => rpc('claim_plaid_live_link_v3', {
      ...request, p_allow_pilot: allowPilot,
    }).single().then(data);
    const claimLegacyLink = (request) => rpc('claim_plaid_pilot_link_v2', request).single().then(data);
    const availability = (request) => rpc('read_plaid_live_availability_v3', {
      ...request, p_allow_pilot: false,
    }).single().then(data);
    const checkout = (request) => rpc('begin_connect_checkout', checkoutScope(request)).then(data);
    const spend = () => rpc('qa_paid_connect_spend').then(data);

    await rpc('qa_paid_connect_manage', { p_household_id: paidHome }).then(data);
    await rpc('qa_paid_connect_manage', { p_household_id: otherPaidHome }).then(data);
    await fund(pilot, 7);
    assert.deepEqual(await checkout(paid), []);
    assert.equal((await claimLink(paid, true)).admitted, false);
    assert.equal((await claimLegacyLink(pilot)).admitted, false);
    assert.deepEqual(await spend(), { spent: 0, receipts: 0, checkoutIssued: 0 });

    await fund(pilot, 8);
    const [purchase] = await checkout(paid);
    assert.ok(purchase.checkout_id);
    assert.deepEqual(await checkout(bankScope(newcomer, otherPaidHome)), []);
    const payment = {
      p_source: 'stripe', p_environment: 'production', p_event_id: 'fixture_verified_payment',
      p_lineage: 'fixture_lineage', p_billing_subject: purchase.billing_subject,
      p_checkout_id: purchase.checkout_id, p_restore_id: null, p_cadence: 'monthly',
      p_status: 'active', p_purchased_at: plus(0), p_verified_at: plus(1000),
      p_paid_through: plus(14 * 86_400_000), p_grace_through: null, p_provider_closed: false,
    };
    assert.equal(await rpc('apply_verified_connect_event', payment).then(data), true);
    assert.equal((await availability(sibling)).availability, 'available');
    assert.equal((await claimLegacyLink(pilot)).admitted, false);

    await fund(paid, 8);
    assert.equal((await claimLegacyLink(paid)).admitted, false);
    const seats = await Promise.all([claimLink(paid, true), claimLink(sibling)]);
    assert.deepEqual(seats.map((seat) => seat.admitted), [true, true]);
    assert.ok(seats.every((seat) => seat.dispatch_budget_ms > 0 && seat.reservation_id));
    assert.equal((await claimLink(paid, true)).admitted, false);
    assert.deepEqual(await spend(), { spent: 2, receipts: 2, checkoutIssued: 1 });

    async function register(index, request) {
      const link = fingerprint(`fixture-link-${index}`);
      const token = fingerprint(`fixture-public-${index}`);
      assert.equal(await rpc('register_plaid_pilot_link', {
        ...request, p_reservation_id: seats[index].reservation_id, p_link_fingerprint: link,
        p_expires_at: plus(3_600_000),
      }).then(data), true);
      return { link, token };
    }
    const [{ link: link1, token: token1 }, { link: link2, token: token2 }] = await Promise.all([
      register(0, paid), register(1, sibling),
    ]);
    const exchangeScope = (request, token) => ({ ...request, p_environment: 'production', p_fingerprint: token });
    const claimExchange = (request, token) => rpc('claim_plaid_live_exchange_v3', {
      ...exchangeScope(request, token), p_allow_pilot: true,
    }).single().then(data);
    const confirm = (link, token) => rpc('confirm_plaid_pilot_link', {
      p_link_fingerprint: link, p_public_fingerprint: token,
    }).then(data);
    assert.equal((await claimExchange(paid, token1)).phase, 'pending');
    assert.equal(await confirm(link1, token1), true);
    assert.notEqual((await claimExchange(sibling, token1)).phase, 'exchange');
    const first = await claimExchange(paid, token1);
    assert.equal(first.phase, 'exchange');
    assert.ok(first.dispatch_budget_ms > 0 && first.dispatch_budget_ms <= 60_000);
    assert.equal(await rpc('stage_plaid_exchange', {
      p_owner_id: owner.id, p_fingerprint: token1, p_attempt_id: first.claim_id,
      p_provider_item_id: 'fixture-paid-bank', p_access_token: 'fixture-provider-grant',
    }).then(data), true);
    const attach = () => rpc('attach_plaid_exchange', {
      ...exchangeScope(paid, token1), p_attempt_id: first.claim_id, p_phone: null,
    }).single().then(data);
    const saved = await attach();
    assert.equal(saved.phase, 'saved');
    const automation = () => rpc('read_plaid_automation_budget_v1', {
      p_item_id: saved.saved_item_id, p_household_id: paidHome,
    }).then(data);
    assert.ok(await automation() > 0);
    assert.deepEqual(await spend(), { spent: 3, receipts: 3, checkoutIssued: 1 });

    assert.equal(await rpc('apply_verified_connect_event', {
      ...payment, p_event_id: 'fixture_refund', p_status: 'refunded', p_verified_at: plus(2000),
    }).then(data), true);
    assert.equal(await automation(), 0);
    assert.equal(await confirm(link2, token2), true);
    assert.equal((await claimExchange(sibling, token2)).phase, 'paused');
    assert.equal((await claimLegacyLink(paid)).admitted, false);
    assert.equal((await rpc('begin_plaid_exchange', exchangeScope(paid, token1)).single().then(data)).phase, 'resume');
    assert.deepEqual(await attach(), saved);
    assert.deepEqual(await spend(), { spent: 3, receipts: 3, checkoutIssued: 1 });
    assert.ok((await client(member).rpc('claim_plaid_live_link_v3', { ...paid, p_allow_pilot: true })).error);
  }, signal, { fixtureSql, serviceAccess: true });
});
