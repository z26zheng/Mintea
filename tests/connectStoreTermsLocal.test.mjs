import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { billingDatabase, persistEvent } from '../supabase/functions/connect-billing/repository.ts';
import { captureNotices, noticeLedgerSql } from './support/billingNoticeLedger.mjs';

const fixtureSql = `
  ${noticeLedgerSql}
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
  create function public.qa_native_lineage_lock(p_source text, p_lineage text, p_hold boolean)
  returns boolean language plpgsql security definer set search_path = '' as $$
  declare key bigint := hashtextextended('mintea-store-lineage:' || p_source || ':' || p_lineage, 0);
  begin
    if p_hold then
      perform pg_advisory_xact_lock(key);
      perform pg_sleep(2);
      return true;
    end if;
    return not pg_try_advisory_xact_lock(key);
  end;
  $$;
  create function public.qa_native_obligations(p_checkout uuid)
  returns jsonb language sql security definer set search_path = '' as $$
    select jsonb_build_object(
      'retirementHeld', mintea_connect_retirement.paid_time_remains(c.household_id),
      'terminal', mintea_connect_retirement.terminal_evidence(c.household_id, '-infinity'),
      'departure', d.state,
      'redacted', s.store_transaction is null and s.store_signal_transaction is null and s.store_period_start is null)
    from mintea_billing.checkouts c join mintea_billing.subscriptions s on s.checkout_id = c.id
    left join mintea_billing.departures d on d.checkout_id = c.id where c.id = p_checkout;
  $$;
  create function public.qa_native_detach(p_subject uuid)
  returns void language sql security definer set search_path = '' as $$
    update mintea_billing.subjects set payer_id = null where id = p_subject;
  $$;
  create function public.qa_native_review(p_checkout uuid, p_cadence text, p_boundary timestamptz, p_digest text)
  returns boolean language sql security definer set search_path = '' as $$
    select case when p_cadence is null then mintea_billing.resolve_reviewed_checkout(p_checkout, p_digest)
      else mintea_billing.resolve_reviewed_store_transition(p_checkout, p_cadence, p_boundary, p_digest) end;
  $$;
  revoke all on function public.qa_native_delayed_checkout(uuid,text,timestamptz), public.qa_native_lineage_lock(text,text,boolean),
    public.qa_native_obligations(uuid), public.qa_native_detach(uuid), public.qa_native_review(uuid,text,timestamptz,text)
    from public, anon, authenticated;
  grant execute on function public.qa_native_delayed_checkout(uuid,text,timestamptz), public.qa_native_lineage_lock(text,text,boolean),
    public.qa_native_obligations(uuid), public.qa_native_detach(uuid), public.qa_native_review(uuid,text,timestamptz,text)
    to service_role;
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

test('verified native successors and Apple refund reversals preserve the original checkout and membership', {
  skip: !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withLedgerFixture(async ({ service, readers, client }) => {
    const now = Date.now();
    const utc = instant => new Date(instant).toISOString();
    let serial = 0;
    const stamp = () => utc(now - 10_000 + serial++);
    const apply = args => service.rpc('apply_verified_connect_event', {
      ...args, p_event_id: randomUUID(),
    }).then(data);
    const open = async (payer, p_source, start) => {
      const checkout = data(await service.rpc('qa_native_delayed_checkout', {
        p_user_id: payer.id, p_source, p_opened_at: utc(start),
      }).single());
      const scope = { p_user_id: payer.id, p_household_id: checkout.household_id,
        p_session_id: payer.session, p_aal: 'aal1' };
      return {
        checkout,
        status: () => service.rpc('read_connect_billing', scope).single().then(data),
        args: { p_source, p_environment: 'production', p_billing_subject: checkout.subject_id, p_checkout_id: null,
          p_restore_id: null, p_grace_through: null, p_provider_closed: false },
      };
    };

    for (const [source, payer] of [['apple', readers.owner], ['google', readers.outsider]]) {
      const start = now - 33 * day;
      const next = now - 3 * day;
      const { args, checkout, status } = await open(payer, source, start);
      const notices = captureNotices(service, source, checkout.household_id, payer, readers.member);
      const app = source === 'apple' ? 'appFixtureApple' : 'appFixtureGoogle';
      const first = { ...args, p_lineage: 'sub_previous_' + source, p_cadence: 'monthly', p_status: 'active',
        p_purchased_at: utc(start), p_paid_through: utc(next), p_verified_at: utc(start + day),
        p_store_period_start: utc(start), p_store_evidence: { app, transaction: 'a'.repeat(64) } };
      assert.equal(await apply(first), true);
      assert.deepEqual(await notices('paid'), ['purchase']);
      const destination = { ...args, p_lineage: 'sub_successor_' + source, p_cadence: 'annual', p_status: 'active',
        p_purchased_at: utc(next), p_paid_through: utc(next + 365 * day), p_store_period_start: utc(next),
        p_verified_at: stamp(), p_store_evidence: { app, transaction: 'b'.repeat(64), predecessor: first.p_lineage } };
      assert.equal(await apply(destination), false, 'adjacency alone is not authorization');
      const query = { p_billing_subject: args.p_billing_subject, p_source: source, p_app: app,
        p_lineage: destination.p_lineage, p_predecessors: [first.p_lineage] };
      const retired = (overrides = {}) => service.rpc('connect_store_retirements_confirmed',
        { ...query, ...overrides }).then(data);
      assert.equal(await retired(), false, 'unverified adjacency cannot close an outstanding approval');

      assert.equal(await apply({ ...first, p_verified_at: utc(start + 2 * day),
        p_store_evidence: { ...first.p_store_evidence, nextCadence: 'annual' } }), true);
      assert.deepEqual(await notices('change_scheduled'), ['purchase', 'plan_change']);
      assert.equal(await apply({ ...first, p_status: 'lapsed', p_verified_at: utc(next + day), p_provider_closed: true,
        p_paid_through: null, p_store_period_start: null }), true);
      assert.equal((await status()).provider_open, true, 'a scheduled native successor is a possible charge');
      assert.deepEqual(await notices('change_pending'), ['purchase', 'plan_change']);
      assert.equal(await retired(), false, 'a scheduled switch is not a completed retirement');
      for (const change of [
        { p_store_evidence: { ...destination.p_store_evidence, app: 'appUnrelated' } },
        { p_store_evidence: { ...destination.p_store_evidence, predecessor: 'sub_unknown' } },
        { p_purchased_at: utc(next - day), p_store_period_start: utc(next - day) },
        { p_checkout_id: randomUUID() },
        { p_billing_subject: randomUUID() },
      ]) assert.equal(await apply({ ...destination, ...change, p_verified_at: stamp() }), false);

      if (source === 'apple') {
        const lock = p_hold => service.rpc('qa_native_lineage_lock', {
          p_source: source, p_lineage: first.p_lineage, p_hold,
        }).then(data);
        const holding = lock(true);
        const until = Date.now() + 1000;
        let held = false;
        while (!held && Date.now() < until) {
          await sleep(15);
          held = await lock(false);
        }
        assert.equal(held, true);
        assert.equal(await apply({ ...destination, p_verified_at: stamp() }), false, 'the predecessor is still locked');
        await holding;
      }
      assert.equal(await apply({ ...destination, p_checkout_id: checkout.checkout_id, p_verified_at: stamp() }), true);
      assert.deepEqual(await notices('paid'), ['purchase', 'plan_change', 'renewal']);
      assert.equal(await retired(), true);
      for (const overrides of [
        { p_billing_subject: randomUUID() }, { p_app: 'appOther' }, { p_source: source === 'apple' ? 'google' : 'apple' },
        { p_lineage: 'sub_unrelated' }, { p_predecessors: [] }, { p_predecessors: [null] },
        { p_predecessors: [first.p_lineage, first.p_lineage] },
        { p_predecessors: [first.p_lineage, 'sub_unknown'] }, { p_predecessors: [destination.p_lineage] },
      ]) assert.equal(await retired(overrides), false);
      for (const reader of [payer, null]) {
        assert.ok((await client(reader).rpc('connect_store_retirements_confirmed', query)).error);
      }
      assert.equal((await status()).cadence, 'annual');
      assert.equal(await apply({ ...first, p_verified_at: stamp() }), true, 'old provider delivery is acknowledged');
      assert.deepEqual(await notices('paid'), ['purchase', 'plan_change', 'renewal']);
      assert.equal((await status()).cadence, 'annual');
      assert.equal(Date.parse((await status()).coverage_ends_at), Date.parse(destination.p_paid_through));
      // The replacement is now refunded. A second outstanding approval must
      // still block repurchase until only the recorded retirement remains.
      for (const outstanding of [true, false]) {
        await persistEvent(billingDatabase(service), {
          subject: args.p_billing_subject, source, eventId: randomUUID(), checkoutId: null,
          lineage: destination.p_lineage, cadence: 'annual', purchasedAt: utc(next), verifiedAt: stamp(),
          status: 'refunded', paidThrough: null, graceThrough: null,
          storeTerm: { app, transaction: 'b'.repeat(64) },
          checkRetiredLineages: outstanding ? [first.p_lineage, 'sub_unconfirmed'] : [first.p_lineage],
        });
        assert.equal((await status()).provider_open, outstanding);
        assert.equal((await status()).coverage_ends_at, null);
      }
    }

    const start = now - 5 * day;
    const { args, status, checkout } = await open(readers.newcomer, 'apple', start);
    const notices = captureNotices(service, 'apple', checkout.household_id, readers.newcomer, readers.member);
    const app = 'appFixtureApple';
    const transaction = 'c'.repeat(64);
    const first = { ...args, p_lineage: 'sub_refund_reversal', p_cadence: 'monthly', p_status: 'active',
      p_purchased_at: utc(start), p_paid_through: utc(start + 30 * day), p_verified_at: utc(start + day),
      p_store_period_start: utc(start), p_store_evidence: { app, transaction } };
    assert.equal(await apply(first), true);
    assert.deepEqual(await notices('paid'), ['purchase']);
    const refund = { ...first, p_status: 'refunded', p_provider_closed: true, p_paid_through: null,
      p_store_period_start: null, p_verified_at: utc(now - 2 * day + 1000),
      p_store_evidence: { app, transaction, signal: 'refund', signalAt: now - 2 * day } };
    assert.equal(await apply(refund), true);
    assert.deepEqual(await notices('refund', 1), ['purchase', 'refund']);
    assert.equal((await status()).status, 'refunded');

    const reversal = { ...first, p_store_evidence: { app, transaction, signal: 'reversal', signalAt: now - day } };
    for (const change of [
      { p_store_evidence: { ...reversal.p_store_evidence, transaction: 'd'.repeat(64) } },
      { p_store_evidence: { ...reversal.p_store_evidence, app: 'appUnrelated' } },
      { p_store_evidence: { app, transaction } },
      { p_store_period_start: utc(start + day), p_paid_through: utc(start + 31 * day) },
    ]) assert.equal(await apply({ ...reversal, ...change, p_verified_at: stamp() }), false);
    assert.equal(await apply({ ...reversal, p_verified_at: stamp() }), true);
    assert.deepEqual(await notices('refund_reversed', 1), ['purchase', 'refund', 'reversal']);
    assert.equal((await status()).status, 'active');
    assert.equal(await apply({ ...refund, p_verified_at: stamp() }), true);
    assert.equal((await status()).status, 'active', 'stale refund does not deny the restored term');
    assert.deepEqual(await notices('paid'), ['purchase', 'refund', 'reversal']);

    assert.equal(await apply({ ...refund, p_verified_at: stamp(),
      p_store_evidence: { ...refund.p_store_evidence, signalAt: now - day / 2 } }), true);
    assert.equal(await apply({ ...reversal, p_verified_at: stamp() }), true);
    assert.equal((await status()).status, 'refunded', 'an old reversal cannot undo a later verified refund');
    assert.deepEqual(await notices('refund', 2), ['purchase', 'refund', 'reversal', 'refund']);
  }, signal, { fixtureSql, serviceAccess: true });
});


test('unresolved scheduled changes hold retirement and survive departure only as an opaque liability', {
  skip: !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withLedgerFixture(async ({ service, readers }) => {
    const now = Date.now();
    const utc = instant => new Date(instant).toISOString();
    const start = now - 31 * day;
    const boundary = now - day;
    for (const [source, payer] of [['apple', readers.owner], ['google', readers.outsider]]) {
      const checkout = data(await service.rpc('qa_native_delayed_checkout', {
        p_user_id: payer.id, p_source: source, p_opened_at: utc(start),
      }).single());
      const app = source === 'apple' ? 'appFixtureApple' : 'appFixtureGoogle';
      const first = { p_source: source, p_environment: 'production', p_billing_subject: checkout.subject_id,
        p_checkout_id: null, p_restore_id: null, p_lineage: 'sub_scheduled_' + source, p_cadence: 'monthly',
        p_status: 'active', p_purchased_at: utc(start), p_verified_at: utc(start + day),
        p_paid_through: utc(boundary), p_grace_through: null, p_provider_closed: false,
        p_store_period_start: utc(start), p_store_evidence: { app, transaction: 'd'.repeat(64), nextCadence: 'annual' } };
      const apply = args => service.rpc('apply_verified_connect_event', { ...args, p_event_id: randomUUID() }).then(data);
      assert.equal(await apply(first), true);
      assert.equal(await apply({ ...first, p_status: 'lapsed', p_paid_through: null, p_verified_at: utc(now - 3600_000),
        p_provider_closed: true, p_store_period_start: null, p_store_evidence: { app, transaction: 'd'.repeat(64) } }), true);

      const p_checkout = checkout.checkout_id;
      const obligations = () => service.rpc('qa_native_obligations', { p_checkout }).then(data);
      assert.deepEqual(await obligations(), { retirementHeld: true, terminal: false, departure: null, redacted: false });
      const review = (p_cadence, p_boundary = utc(boundary)) => service.rpc('qa_native_review', {
        p_checkout, p_cadence, p_boundary, p_digest: 'e'.repeat(64),
      }).then(data);
      if (source === 'apple') {
        assert.equal(await review('annual', utc(boundary - 1)), false);
        assert.equal(await review('monthly'), false);
        assert.equal(await review('annual'), true);
        assert.equal(await review('annual'), true);
        assert.equal(await apply({ ...first, p_lineage: 'sub_uncollected_successor', p_cadence: 'annual',
          p_purchased_at: utc(boundary), p_store_period_start: utc(boundary),
          p_paid_through: utc(boundary + 365 * day), p_verified_at: utc(now),
          p_store_evidence: { app, transaction: 'f'.repeat(64), predecessor: first.p_lineage } }), false);
        assert.deepEqual(await obligations(), { retirementHeld: false, terminal: true, departure: null, redacted: false });
      } else {
        data(await service.rpc('qa_native_detach', { p_subject: checkout.subject_id }));
        assert.deepEqual(await obligations(), { retirementHeld: true, terminal: false, departure: 'review', redacted: true });
        assert.equal(await review('annual'), false);
        assert.equal(await review(null), true);
        assert.deepEqual(await obligations(), { retirementHeld: false, terminal: true, departure: 'closed', redacted: true });
      }
    }
  }, signal, { fixtureSql, serviceAccess: true });
});
