import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';

const fixtureSql = `
  create function public.qa_stripe_term_checkout(p_user_id uuid, p_started_at timestamptz)
  returns table (household_id uuid, subject_id uuid, checkout_id uuid)
  language plpgsql security definer set search_path = '' as $$
  declare home uuid;
  begin
    select p.household_id into strict home from public.profiles p where p.id = p_user_id;
    household_id := home;
    update public.households set plaid_environment = 'production' where id = home;
    insert into mintea_billing.policy (household_id) values (home);
    insert into mintea_billing.subjects as s (payer_id, household_id)
      values (p_user_id, home) returning s.id into subject_id;
    insert into mintea_billing.checkouts as c
      (subject_id, household_id, membership_token, source, cadence, created_at, expires_at)
      select subject_id, home, m.membership_token, 'stripe', 'monthly', p_started_at,
        p_started_at + interval '1 hour' from public.household_members m
      where m.user_id = p_user_id and m.household_id = home returning c.id into checkout_id;
    return next;
  end;
  $$;
  revoke all on function public.qa_stripe_term_checkout(uuid,timestamptz) from public, anon, authenticated;
  grant execute on function public.qa_stripe_term_checkout(uuid,timestamptz) to service_role;
`;

const data = result => {
  assert.ifError(result.error);
  return result.data;
};
const utc = s => new Date(s * 1000).toISOString();
const day = 86400;

test('Stripe refund and dispute recovery require the exact fresh payment term', {
  skip: !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withLedgerFixture(async ({ service, readers }) => {
    const now = Math.floor(Date.now() / 1000);
    const start = now - 31 * day;
    const [record] = data(await service.rpc('qa_stripe_term_checkout', { p_user_id: readers.owner.id, p_started_at: utc(start) }));
    const { household_id, subject_id, checkout_id } = record;
    const status = () => service.rpc('read_connect_billing', {
      p_user_id: readers.owner.id, p_household_id: household_id, p_session_id: readers.owner.session, p_aal: 'aal1',
    }).single().then(data);
    const apply = event => service.rpc('apply_verified_connect_event', event).then(data);
    const common = {
      p_source: 'stripe', p_environment: 'production', p_lineage: 'sub_fixture', p_billing_subject: subject_id,
      p_checkout_id: checkout_id, p_restore_id: null, p_cadence: 'monthly', p_purchased_at: utc(start),
      p_grace_through: null, p_provider_closed: false,
    };
    const term = { charge: 'a'.repeat(64), start, end: start + 30 * day, disputeWon: false };
    const newer = { charge: 'b'.repeat(64), start: term.end, end: term.end + 30 * day, disputeWon: false };
    let offset = 0;
    function event(state, payment) {
      return { ...common, p_event_id: randomUUID(), p_status: state, p_verified_at: utc(now - 60 + offset++),
        p_paid_through: state === 'active' ? utc(payment.end) : null, p_stripe_term: payment };
    }

    const original = event('active', term);
    const refund = event('refunded', term);
    assert.equal(await apply(original), true);
    assert.equal(await apply(refund), true);
    assert.equal((await status()).coverage_ends_at, null);
    assert.equal(await apply(original), true, 'an exact replay only acknowledges the earlier receipt');
    assert.equal((await status()).status, 'refunded');

    assert.equal(await apply(event('active', term)), false);
    assert.equal(await apply(event('active', { ...term, disputeWon: true })), false);
    assert.equal(await apply(event('active', { ...term, charge: newer.charge })), false);
    assert.equal(await apply(event('active', { ...newer, charge: term.charge })), false);

    const renewal = event('active', newer);
    assert.equal(await apply(renewal), true);
    assert.equal((await status()).status, 'active');
    assert.equal(Date.parse((await status()).coverage_ends_at), Date.parse(renewal.p_paid_through));
    assert.equal(await apply(refund), true, 'the older refund replay cannot revoke a later paid term');
    assert.equal(await apply(event('refunded', term)), false);
    assert.equal((await status()).status, 'active');

    assert.equal(await apply(event('revoked', newer)), true);
    assert.equal((await status()).status, 'revoked');
    assert.equal(await apply(event('active', newer)), false);
    assert.equal(await apply(event('active', { ...newer, end: newer.end + day, disputeWon: true })), false);
    const won = event('active', { ...newer, disputeWon: true });
    assert.equal(await apply(won), true);
    assert.equal(await apply(won), true);
    assert.equal((await status()).status, 'active');

    assert.equal(await apply({ ...event('refunded', newer), p_provider_closed: true }), true);
    assert.equal(await apply(event('active', { ...newer, disputeWon: true })), false);
    assert.equal((await status()).status, 'refunded');
  }, signal, { fixtureSql, serviceAccess: true });
});
