import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';

const fixtureSql = `
  create function public.qa_native_delayed_checkout(p_user_id uuid, p_source text, p_opened_at timestamptz)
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
      select subject_id, home, m.membership_token, p_source, 'monthly', p_opened_at,
        p_opened_at + interval '1 hour' from public.household_members m
      where m.user_id = p_user_id and m.household_id = home returning c.id into checkout_id;
    return next;
  end;
  $$;
  revoke all on function public.qa_native_delayed_checkout(uuid,text,timestamptz) from public, anon, authenticated;
  grant execute on function public.qa_native_delayed_checkout(uuid,text,timestamptz) to service_role;
`;

const data = result => {
  assert.ifError(result.error);
  return result.data;
};
const day = 86400000;

test('a late store approval and later in-group renewal bind to the same original purchase', {
  skip: !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST,
}, async () => {
  await withLedgerFixture(async ({ service, readers }) => {
    const now = Date.now();
    const stamp = days => new Date(now + day * days).toISOString();
    let seq = 0;
    for (const [p_source, payer] of [['apple', readers.owner], ['google', readers.outsider]]) {
      const other = p_source === 'apple' ? 'google' : 'apple';
      const opened = data(await service.rpc('qa_native_delayed_checkout', {
        p_user_id: payer.id, p_source, p_opened_at: stamp(-33),
      }).single());
      const scope = { p_user_id: payer.id, p_household_id: opened.household_id, p_session_id: payer.session, p_aal: 'aal1' };
      const status = () => service.rpc('read_connect_billing', scope).single().then(data);
      const restore = async source => (await service.rpc('begin_connect_restore', { ...scope, p_source: source })
        .single().then(data)).restore_id;
      const exact = await restore(p_source);
      const unrelated = await restore(other);
      const apply = body => service.rpc('apply_verified_connect_event', {
        p_source, p_environment: 'production', p_event_id: randomUUID(), p_lineage: 'sub_' + p_source,
        p_billing_subject: opened.subject_id, p_checkout_id: null, p_restore_id: null,
        p_cadence: 'monthly', p_status: 'active', p_purchased_at: stamp(-31), p_store_period_start: stamp(-31),
        p_verified_at: new Date(now - 30000 + ++seq).toISOString(), p_paid_through: stamp(-1),
        p_grace_through: null, p_provider_closed: false, ...body,
      }).then(data);
      assert.equal((await status()).status, 'checkout_pending');
      for (const mutation of [
        { p_source: other }, { p_environment: 'sandbox' }, { p_store_period_start: null },
        { p_checkout_id: randomUUID() }, { p_restore_id: unrelated }, { p_billing_subject: randomUUID() },
        { p_purchased_at: stamp(-34) }, { p_paid_through: stamp(-23) },
        { p_cadence: 'annual', p_paid_through: stamp(334) },
        { p_source: 'stripe', p_checkout_id: opened.checkout_id },
      ]) assert.equal(await apply(mutation), false, JSON.stringify(mutation));
      assert.equal((await status()).status, 'checkout_pending');
      // A delayed first approval found during restore can establish the
      // original paid period even though this first period has now ended.
      assert.equal(await apply({ p_restore_id: exact }), true);
      assert.equal((await status()).status, 'lapsed');
      const renewal = { p_cadence: 'annual', p_store_period_start: stamp(-1), p_paid_through: stamp(364) };
      assert.equal(await apply({ ...renewal, p_store_period_start: stamp(-2) }), false);
      assert.equal(await apply({ ...renewal, p_lineage: 'sub_different' }), false);
      assert.equal(await apply({ ...renewal, p_restore_id: unrelated }), false);
      assert.equal(await apply(renewal), true);
      const active = await status();
      assert.equal(active.status, 'active');
      assert.equal(active.cadence, 'annual');
      assert.equal(Date.parse(active.coverage_ends_at), Date.parse(renewal.p_paid_through));
      assert.equal(await apply({}), false);
      assert.equal(await apply({ ...renewal, p_store_period_start: null }), false);
      assert.equal(await apply({ ...renewal, p_paid_through: stamp(363) }), false);
      assert.equal((await status()).status, 'active');
      assert.equal(await apply({ ...renewal, p_paid_through: null, p_store_period_start: null, p_status: 'refunded' }), true);
      assert.equal(await apply(renewal), false);
      assert.equal((await status()).coverage_ends_at, null);
    }
  }, AbortSignal.timeout(120_000), { fixtureSql, serviceAccess: true });
});
