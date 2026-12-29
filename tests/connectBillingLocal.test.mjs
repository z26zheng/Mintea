import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { withConnectPlanClient } from './support/connectPlanClient.mjs';
import test from 'node:test';
import { reviewFixtureConnectOpening } from '../scripts/local-ledger-connect-opening.mjs';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { withLedgerEdgeWorker } from './support/ledgerEdgeWorker.mjs';
import { captureNotices, noticeLedgerSql } from './support/billingNoticeLedger.mjs';

const project = 'projFixtureMintea';
const readKey = 'sk_fictionalRevenueCatReadOnly';
const webhookSecret = 'fictional-revenuecat-webhook-authority';
const model = 'a'.repeat(64);
const subscription = 'subFixtureMinteaMonthly';
const transactionId = 'fixture-store-transaction';
const monthMs = 30 * 86_400_000;
const worker = new URL('../scripts/local-connect-billing-workers.mjs', import.meta.url);

const fixtureSql = `
  ${noticeLedgerSql}
  -- A real empty-queue sweep and review are prerequisites to the offer.
  select public.connect_closure_work('acknowledge',null);
  select public.confirm_connect_plaid_retirement_monitor(public.sweep_connect_plaid_retirement());
  update public.households set plaid_environment = 'production';
  update mintea_billing.budget set checkout_limit = 3, reviewed_at = clock_timestamp(), reviewed_model = repeat('a',64)
    where singleton;
  update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 20
    where singleton;

  create function public.qa_connect_billing_fund(p_user_id uuid, p_household_id uuid)
  returns void language plpgsql security definer set search_path = '' as $$
  begin
    update mintea_plaid_pilot.policy set enabled = true, reader_id = p_user_id, household_id = p_household_id,
      lifetime_limit = 20, household_lifetime_limit = 20 where singleton;
    insert into mintea_billing.policy (household_id, funded_through)
      values (p_household_id, clock_timestamp() + interval '2 years 1 day');
    update mintea_billing.policy set checkout_enabled = true where household_id = p_household_id;
    insert into mintea_connect.policy (household_id) values (p_household_id);
    insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values (p_household_id, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', 0);
    update mintea_connect.policy set enabled = true where household_id = p_household_id;
    ${reviewFixtureConnectOpening}
  end;
  $$;

  create function public.qa_connect_store_delay(p_household_id uuid)
  returns void language sql security definer set search_path = '' as $$
    update mintea_billing.checkouts set created_at = created_at - interval '2 days',
      expires_at = expires_at - interval '2 days'
      where household_id = p_household_id and source in ('apple','google') and resolved_at is null;
  $$;
  revoke all on function public.qa_connect_store_delay(uuid) from public, anon, authenticated;
  grant execute on function public.qa_connect_store_delay(uuid) to service_role;

  create function public.qa_connect_billing_pause(p_household_id uuid)
  returns void language sql security definer set search_path = '' as $$
    update mintea_billing.policy set checkout_enabled = false where household_id = p_household_id;
  $$;

  create function public.qa_connect_billing_issued()
  returns integer language sql security definer set search_path = '' as $$
    select issued from mintea_billing.budget where singleton;
  $$;

  revoke all on function public.qa_connect_billing_fund(uuid,uuid), public.qa_connect_billing_pause(uuid),
    public.qa_connect_billing_issued() from public, anon, authenticated, service_role;
  grant execute on function public.qa_connect_billing_fund(uuid,uuid), public.qa_connect_billing_pause(uuid),
    public.qa_connect_billing_issued() to service_role;
`;

const data = result => {
  assert.ifError(result.error);
  return result.data;
};

function fictionalRevenueCat({ apiStore, monthlyProduct, storeProduct }) {
  const calls = [];
  let record;
  function provider({ url, method, headers }) {
    assert.ok(record, 'the store is queried only after a checkout exists');
    assert.equal(headers.authorization, 'Bearer ' + readKey);
    assert.equal(method, 'GET');
    const base = '/fixture/revenuecat/v2/projects/' + project;
    const customer = base + '/customers/' + record.subject + '/subscriptions';
    const transactions = base + '/subscriptions/' + subscription + '/transactions';
    if (url.pathname === customer) {
      assert.equal(url.searchParams.get('environment'), 'production');
      assert.equal(url.searchParams.get('limit'), '100');
      calls.push('subscriptions');
      return { object: 'list', next_page: null, items: [{
        object: 'subscription', environment: record.environment, store: apiStore, ownership: 'purchased',
        customer_id: record.subject, original_customer_id: record.subject, product_id: monthlyProduct,
        id: subscription, store_subscription_identifier: transactionId,
        starts_at: record.purchasedAt, current_period_starts_at: record.purchasedAt,
        current_period_ends_at: record.endsAt, gives_access: !record.expired,
        pending_payment: false, auto_renewal_status: record.expired ? 'will_not_renew' : 'will_renew',
        status: record.expired ? 'expired' : 'active',
      }] };
    }
    assert.equal(url.pathname, transactions);
    assert.equal(url.searchParams.get('sort'), 'purchased_at');
    assert.equal(url.searchParams.get('direction'), 'desc');
    calls.push('transactions');
    return { object: 'list', next_page: null, items: [{
      object: 'subscription_transaction', id: transactionId, product_store_identifier: storeProduct,
      purchased_at: record.purchasedAt, expiration_date: record.endsAt, effective_expiration_date: record.endsAt,
      revenue_in_local_currency: { currency: 'USD', gross: 4.99 },
    }] };
  }
  return { calls, provider, set(next) { record = next; } };
}

function notice(store, subject, purchasedAt, endsAt, { environment = 'PRODUCTION', type = 'INITIAL_PURCHASE' } = {}) {
  return { api_version: '1.0', event: {
    id: randomUUID(), type, event_timestamp_ms: Date.now(), app_id: store.app,
    app_user_id: subject, original_app_user_id: subject, aliases: [subject], store: store.webhookStore,
    environment, is_family_share: false, product_id: store.storeProduct, transaction_id: transactionId,
    original_transaction_id: transactionId, purchased_at_ms: purchasedAt, expiration_at_ms: endsAt,
    currency: 'USD', price_in_purchased_currency: 4.99,
  } };
}

const stores = [
  { source: 'apple', label: 'Apple', apiStore: 'app_store', webhookStore: 'APP_STORE',
    storeProduct: 'com.mintea.app.connect.monthly' },
  { source: 'google', label: 'Google Play', apiStore: 'play_store', webhookStore: 'PLAY_STORE',
    storeProduct: 'mintea_connect:monthly' },
];

const skip = !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST ||
  process.env.MINTEA_LOCAL_CONNECT_BILLING_WORKERS !== '1';

for (const store of stores) {
  test(store.label + ' Connect billing scopes and verifies a subscription through expiry', { skip },
    () => exerciseBilling(store, false));
  test(store.label + ' client restores a late purchase after demotion through the billing worker and ledger', { skip },
    () => exerciseBilling(store, true));
}

async function exerciseBilling(store, interactive) {
  const signal = AbortSignal.timeout(120_000);
  const { source } = store;
  const prefix = source.toUpperCase();
  const app = 'appFixture' + prefix;
  const monthlyProduct = 'prodFixtureMonthly' + prefix;
  const configuration = {
    MINTEA_RC_PROJECT: project, MINTEA_RC_READ_KEY: readKey, MINTEA_RC_WEBHOOK_SECRET: webhookSecret,
    MINTEA_CONNECT_COST_MODEL: model, MINTEA_PLAID_PAID_CONNECT_ENABLED: 'true',
    [`MINTEA_RC_${prefix}_APP`]: app, [`MINTEA_RC_${prefix}_MONTHLY_PRODUCT`]: monthlyProduct,
    [`MINTEA_RC_${prefix}_ANNUAL_PRODUCT`]: 'prodFixtureAnnual' + prefix,
    [`MINTEA_CONNECT_${prefix}_SALES`]: 'true',
  };
  const storeNotice = (...args) => notice({ ...store, app }, ...args);
  await withLedgerFixture(async ({ service, readers, edge, client }) => {
    const { owner, member, outsider } = readers;
    const homeOf = (reader) => service.from('profiles').select('household_id').eq('id', reader.id).single().then(data)
      .then(row => row.household_id);
    const [householdId, foreignHousehold] = await Promise.all([homeOf(owner), homeOf(outsider)]);
    const notices = captureNotices(service, source, householdId, owner, member);
    const rc = fictionalRevenueCat({ ...store, monthlyProduct });
    const issued = () => service.rpc('qa_connect_billing_issued').then(data);
    const bank = () => service.rpc('read_plaid_live_availability_v3', {
      p_owner_id: member.id, p_household_id: householdId, p_session_id: member.session, p_aal: 'aal1', p_allow_pilot: false,
    }).single().then(data);
    data(await service.rpc('qa_connect_billing_fund', { p_user_id: owner.id, p_household_id: householdId }));
    assert.equal((await bank()).availability, 'unavailable');

    async function rehearsal(variables, exercise) {
      await withLedgerEdgeWorker({
        edge, readers, signal, script: worker, variables, provider: rc.provider,
      },
        async ({ address, bearer }) => {
          const post = async (name, authorization, body, status = 200) => {
            const result = await fetch(address + name, {
              method: 'POST', headers: {
                ...(authorization ? { Authorization: authorization } : {}), 'Content-Type': 'application/json',
              },
              body: JSON.stringify(body), signal,
            });
            const payload = await result.json();
            assert.equal(result.status, status, JSON.stringify({ name, action: body.action, payload, store: rc.calls }));
            if (result.ok) assert.match(result.headers.get('cache-control'), /no-store/);
            return payload;
          };
          const send = (reader, input, status) => post('connect-billing', bearer(reader),
            { householdId, source, ...input }, status);
          const sendHeld = (reader, input, status) => post('connect-billing-held', bearer(reader),
            { householdId, source, ...input }, status);
          const webhook = (payload, status, authorization = 'Bearer ' + webhookSecret) =>
            post('connect-billing-webhook', authorization, payload, status);
          const denyLogin = async () => {
            for (const auth of [null, 'Bearer fictional-invalid-user']) {
              await post('connect-billing', auth, { householdId, source, action: 'status' }, 401);
            }
            const options = await fetch(address + 'connect-billing', {
              method: 'OPTIONS', headers: { Origin: 'https://fixture.example', 'Access-Control-Request-Method': 'POST' },
              signal,
            });
            assert.equal(options.status, 200);
            assert.match(options.headers.get('access-control-allow-methods'), /POST/);
            assert.match(options.headers.get('access-control-allow-headers'), /authorization/);
          };
          await exercise({ send, sendHeld, webhook, denyLogin });
        });
    }

    if (interactive) {
      await rehearsal(configuration, async ({ send, sendHeld }) => {
        const storeActions = [];
        let customer;
        let held = false;
        const free = await sendHeld(owner, { action: 'status' });
        assert.equal(free.available, false);
        assert.equal(free.prices, undefined);
        assert.equal(free.subject, undefined);
        assert.match((await sendHeld(owner, { action: 'checkout', cadence: 'monthly', confirmed: true }, 503)).error, /paused/);
        assert.equal(await issued(), 0);
        assert.deepEqual(rc.calls, []);
        await withConnectPlanClient({
          source,
          send: body => (held ? sendHeld : send)(owner, body),
          verify(subject, current) {
            assert.ok(current());
            customer = subject;
            storeActions.push('verify');
            return true;
          },
          buy(subject, term, current) {
            assert.ok(current());
            assert.equal(term, 'monthly');
            assert.equal(subject, customer);
            storeActions.push('buy');
            // The SDK returns first. A sandbox record must leave checkout pending.
            const purchasedAt = Date.now();
            rc.set({ subject, environment: 'sandbox', purchasedAt, endsAt: purchasedAt + monthMs });
            return 'submitted';
          },
          restore(subject, current) {
            assert.ok(current());
            assert.equal(subject, customer);
            storeActions.push('restore');
            const purchasedAt = Date.now();
            rc.set({ subject, environment: 'production', purchasedAt, endsAt: purchasedAt + monthMs });
          },
          manage(current) {
            assert.ok(current());
            storeActions.push('manage');
          },
        }, async ({ settle, purchase, calls }) => {
          const waiting = await settle('pending', purchase);
          assert.equal(waiting.checkout, undefined);
          assert.equal(waiting.resume, undefined);
          assert.equal(waiting.remainingBalanceChecks, undefined);
          assert.deepEqual(await notices(), []);
          assert.equal(await issued(), 1);
          assert.equal((await send(member, { action: 'status' })).canRestore, false);
          const setRole = async (reader, role) => data(await service.from('household_members').update({ role })
            .eq('household_id', householdId).eq('user_id', reader.id).select('role').single());
          assert.equal((await setRole(member, 'owner')).role, 'owner');
          assert.equal((await setRole(owner, 'member')).role, 'member');
          data(await service.rpc('qa_connect_store_delay', { p_household_id: householdId }));
          held = true;
          const pending = await sendHeld(owner, { action: 'status' });
          assert.equal(pending.status, 'checkout_pending');
          assert.equal(pending.canRestore, true);
          assert.equal(pending.available, false);
          assert.equal(pending.canResume, false);
          // The real confirmation throttle remains active even after a restore.
          await sleep(5_050, undefined, { signal });
          const restored = await settle('active', view => view.restore());
          assert.equal(restored.state.term, 'monthly');
          assert.equal(restored.renewalAmountCents, undefined);
          assert.equal(restored.remainingBalanceChecks, 1);
          assert.equal(restored.source, source);
          assert.deepEqual(await notices('paid'), ['purchase']);
          assert.equal((await bank()).availability, 'available');
          const shared = await send(member, { action: 'status' });
          assert.equal(shared.status, 'active');
          assert.equal(shared.canManage, false);
          assert.equal(shared.source, null);
          assert.equal(shared.renewalAmountCents, undefined);
          await settle('active', view => view.manage());
          assert.deepEqual(calls, ['status', 'checkout', 'confirm', 'restore', 'confirm', 'manage', 'status']);
          assert.deepEqual(storeActions, ['verify', 'buy', 'restore', 'manage']);
          assert.deepEqual(rc.calls, ['subscriptions', 'subscriptions', 'transactions']);
          assert.equal(await issued(), 1);
        });
      });
      return;
    }

    const checkout = { action: 'checkout', cadence: 'monthly', confirmed: true };
    await rehearsal({ ...configuration, MINTEA_RC_READ_KEY: '' }, async ({ send }) => {
      const disabled = await send(owner, { action: 'status' });
      assert.equal(disabled.status, 'free');
      assert.equal(disabled.available, false);
      assert.equal(disabled.subject, undefined);
      await send(owner, checkout, 409);
      await send(owner, { action: 'confirm' }, 409);
      assert.deepEqual(rc.calls, []);
      assert.equal(await issued(), 0);
    });

    await rehearsal(configuration, async ({ send, webhook, denyLogin }) => {
      await denyLogin();
      const privilegedRead = await client(owner).rpc('read_connect_billing', {
        p_user_id: owner.id, p_household_id: householdId, p_session_id: owner.session, p_aal: 'aal1',
      });
      assert.ok(['42501', 'PGRST202'].includes(privilegedRead.error?.code));
      const free = await send(owner, { action: 'status' });
      assert.equal(free.status, 'free');
      assert.equal(free.available, true);
      assert.equal(free.isBillingOwner, false);
      assert.ok(free.subject);
      await send(owner, { action: 'status', householdId: foreignHousehold }, 400);
      await send(owner, { ...checkout, householdId: foreignHousehold }, 400);
      const family = await send(member, { action: 'status' });
      assert.equal(family.available, false);
      assert.equal(family.subject, undefined);
      await send(member, checkout, 429);
      assert.equal(await issued(), 0);

      const grant = await send(owner, checkout);
      assert.equal(grant.subject, free.subject);
      assert.ok(Date.parse(grant.expiresAt) > Date.now());
      const purchasedAt = Date.now();
      const endsAt = purchasedAt + monthMs;
      const active = { subject: grant.subject, purchasedAt, endsAt, environment: 'production' };
      const directGrant = await client(owner).rpc('apply_verified_connect_event', {
        p_source: source, p_environment: 'production', p_event_id: 'fixture-direct-grant',
        p_lineage: subscription, p_billing_subject: grant.subject, p_checkout_id: null, p_restore_id: null,
        p_cadence: 'monthly', p_status: 'active', p_purchased_at: new Date(purchasedAt).toISOString(),
        p_verified_at: new Date().toISOString(), p_paid_through: new Date(endsAt).toISOString(), p_grace_through: null, p_provider_closed: false,
      });
      assert.ok(['42501', 'PGRST202'].includes(directGrant.error?.code));
      assert.equal((await send(owner, { action: 'status' })).status, 'checkout_pending');

      const sandbox = storeNotice(grant.subject, purchasedAt, endsAt, { environment: 'SANDBOX' });
      assert.deepEqual(await webhook(sandbox), { received: true });
      await webhook(storeNotice(grant.subject, purchasedAt, endsAt), 401, 'Bearer incorrect');
      assert.deepEqual(rc.calls, []);
      rc.set({ ...active, environment: 'sandbox' });
      assert.equal((await send(owner, { action: 'confirm' })).status, 'checkout_pending');
      await webhook(storeNotice(grant.subject, purchasedAt, endsAt), 503);
      assert.deepEqual(rc.calls, ['subscriptions', 'subscriptions']);
      assert.deepEqual(await notices(), []);
      assert.equal((await bank()).availability, 'unavailable');
      assert.equal((await send(owner, { action: 'status' })).status, 'checkout_pending');

      // Ask to Buy and delayed Play approvals may settle after the app
      // has closed. The original checkout remains the only authorization.
      data(await service.rpc('qa_connect_store_delay', { p_household_id: householdId }));
      assert.equal((await send(owner, { action: 'status' })).canResume, false);
      rc.set(active);
      assert.deepEqual(await webhook(storeNotice(grant.subject, purchasedAt, endsAt)), { received: true });
      assert.deepEqual(rc.calls, ['subscriptions', 'subscriptions', 'subscriptions', 'transactions']);
      const paid = await send(owner, { action: 'status' });
      assert.equal(paid.status, 'active');
      assert.deepEqual(await notices('paid'), ['purchase']);
      // Opening the same household on several devices must survive NOWAIT
      // profile contention without refreshing a provider or starting a sale.
      const providerCount = rc.calls.length;
      const simultaneous = await Promise.all(Array.from({ length: 3 }, () => send(owner, { action: 'status' })));
      for (const result of simultaneous) assert.deepEqual(result, paid);
      assert.equal(rc.calls.length, providerCount);
      assert.equal(paid.available, false);
      assert.equal(paid.isBillingOwner, true);
      assert.equal(paid.source, source);
      assert.equal(paid.term, 'monthly');
      assert.equal(Date.parse(paid.endsAt), endsAt);
      assert.equal(paid.canManage, true);
      assert.equal(paid.balanceStatus, 'available');
      assert.equal((await bank()).availability, 'available');
      assert.deepEqual(await send(owner, { action: 'manage' }), { source });
      await rehearsal({ ...configuration, MINTEA_RC_READ_KEY: '' }, async ({ send: paused }) => {
        const status = await paused(owner, { action: 'status' });
        assert.equal(status.canManage, true);
        assert.equal(status.canRestore, false);
        assert.deepEqual(await paused(owner, { action: 'manage' }), { source });
        await paused(member, { action: 'manage' }, 409);
        await paused(owner, { action: 'manage', source: source === 'apple' ? 'google' : 'apple' }, 409);
        await paused(owner, { action: 'confirm' }, 409);
      });
      const restore = await send(owner, { action: 'restore' });
      assert.equal(restore.subject, grant.subject);
      assert.ok(restore.restoreId);
      assert.deepEqual(await notices('paid'), ['purchase']);

      const shared = await send(member, { action: 'status' });
      assert.equal(shared.status, 'active');
      assert.equal(shared.available, false);
      assert.equal(shared.isBillingOwner, false);
      assert.equal(shared.source, null);
      assert.equal(shared.term, null);
      assert.equal(shared.canManage, false);
      assert.equal(shared.canRestore, false);
      for (const opaque of [grant.subject, owner.id, owner.email, subscription, transactionId]) {
        assert.ok(!JSON.stringify(shared).includes(opaque));
      }
      await send(member, checkout, 429);
      assert.equal(await issued(), 1);

      data(await service.rpc('qa_connect_billing_pause', { p_household_id: householdId }));
      assert.equal((await send(owner, { action: 'status' })).status, 'active');
      assert.equal((await bank()).availability, 'available');

      const expiredAt = Date.now() - 1;
      rc.set({ ...active, expired: true, endsAt: expiredAt });
      assert.deepEqual(await webhook(storeNotice(grant.subject, purchasedAt, expiredAt, { type: 'EXPIRATION' })), { received: true });
      const lapsed = await send(owner, { action: 'status' });
      assert.equal(lapsed.status, 'lapsed');
      assert.deepEqual(await notices('ended'), ['purchase', 'ended']);
      assert.equal(lapsed.endsAt, null);
      assert.equal(lapsed.available, false);
      assert.equal((await send(member, { action: 'status' })).status, 'lapsed');
      assert.equal((await bank()).availability, 'unavailable');
      assert.deepEqual(rc.calls, ['subscriptions', 'subscriptions', 'subscriptions', 'transactions', 'subscriptions']);
      assert.equal(await issued(), 1);
    });
  }, signal, { fixtureSql, serviceAccess: true, edgeAccess: true });
}
