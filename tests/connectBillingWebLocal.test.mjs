import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { reviewFixtureConnectOpening } from '../scripts/local-ledger-connect-opening.mjs';
import { withConnectStripeSnapshot, withConnectStripeWorker } from './support/connectStripeWorker.mjs';
import { withConnectPlanClient } from './support/connectPlanClient.mjs';
import { captureNotices, noticeLedgerSql } from './support/billingNoticeLedger.mjs';

const fixtureSql = `
  ${noticeLedgerSql}
  -- A real empty-queue sweep and review are prerequisites to the offer.
  select public.connect_closure_work('acknowledge',null);
  select public.confirm_connect_plaid_retirement_monitor(public.sweep_connect_plaid_retirement());
  update public.households set plaid_environment = 'production';

  create function public.qa_fund_web_connect(p_first_home uuid, p_second_home uuid, p_pilot_reader uuid, p_pilot_home uuid)
  returns void language plpgsql security definer set search_path = '' as $$
  begin
    update mintea_plaid_pilot.policy set enabled = true, reader_id = p_pilot_reader,
      household_id = p_pilot_home, lifetime_limit = 32, household_lifetime_limit = 32 where singleton;
    insert into mintea_billing.policy (household_id) values (p_first_home), (p_second_home);
    update mintea_billing.policy set checkout_enabled = true, funded_through = clock_timestamp() + interval '2 years'
      where household_id in (p_first_home, p_second_home);
    insert into mintea_connect.policy (household_id) values (p_first_home), (p_second_home);
    update mintea_connect.policy set enabled = true where household_id in (p_first_home, p_second_home);
    insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
      values (p_first_home,clock_timestamp() - interval '1 day',clock_timestamp() + interval '29 days',0),
        (p_second_home,clock_timestamp() - interval '1 day',clock_timestamp() + interval '29 days',0);
    update mintea_billing.budget set checkout_limit = 3 where singleton;
    update mintea_plaid_balance.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 20 where singleton;
    ${reviewFixtureConnectOpening}
  end;
  $$;

  create function public.qa_web_funding_review(p_expire boolean)
  returns void language plpgsql security definer set search_path = '' as $$
  begin
    if p_expire then
      -- Age the review without changing its scope or any other sales gate.
      update mintea_billing.monitor set renewal_as_of = renewal_as_of - interval '24 hours',
        renewal_expires_at = renewal_expires_at - interval '24 hours' where singleton;
    else
      -- Record a fresh fictional operator approval for the current scope.
      update mintea_billing.monitor set renewal_review = repeat('c',64),
        renewal_scope = mintea_billing.renewal_review_scope(), renewal_as_of = clock_timestamp(),
        renewal_expires_at = clock_timestamp() + interval '2 hours' where singleton;
    end if;
  end;
  $$;

  create function public.qa_web_billing_ledger()
  returns jsonb language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
      'issued',(select issued from mintea_billing.budget where singleton),
      'checkouts',(select count(*) from mintea_billing.checkouts),
      'released',(select count(*) from mintea_billing.checkouts where released_at is not null),
      'resolved',(select count(*) from mintea_billing.checkouts where resolved_at is not null),
      'states',(select jsonb_agg(status order by status) from mintea_billing.subscriptions));
  $$;

  revoke all on function public.qa_fund_web_connect(uuid,uuid,uuid,uuid),
    public.qa_web_funding_review(boolean), public.qa_web_billing_ledger()
    from public, anon, authenticated, service_role;
  grant execute on function public.qa_fund_web_connect(uuid,uuid,uuid,uuid),
    public.qa_web_funding_review(boolean), public.qa_web_billing_ledger() to service_role;
`;

// Use MINTEA_LOCAL_CONNECT_STRIPE_SOURCE to verify a separate integration worktree.
const localOnly = !process.env.MINTEA_LOCAL_LEDGER_PG_BIN || !process.env.MINTEA_LOCAL_LEDGER_POSTGREST;

function checked(result) {
  assert.ifError(result.error);
  return result.data;
}

function success(result) {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.cacheControl, 'private, no-store');
  return result.body;
}

function checkoutSession(url) {
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://checkout.stripe.com');
  assert.match(parsed.pathname, /^\/c\/pay\/cs_live_local_\d+$/);
  return parsed.pathname.split('/').at(-1);
}

test('a lost Stripe reply on a busy account reconciles once during a sales pause without trusting browser claims', {
  skip: localOnly,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withConnectStripeSnapshot(async ({ withLedgerFixture, workerPath }) => {
    await withLedgerFixture(async ({ client, readers, service, edge }) => {
      const home = async reader => checked(await client(reader).from('profiles').select('household_id')
        .eq('id', reader.id).abortSignal(signal).single()).household_id;
      const [householdId, second, pilot] = await Promise.all([readers.owner, readers.newcomer, readers.outsider].map(home));
      checked(await service.rpc('qa_fund_web_connect', {
        p_first_home: householdId, p_second_home: second, p_pilot_reader: readers.outsider.id, p_pilot_home: pilot,
      }));
      await withConnectStripeWorker({ edge, readers, signal, workerPath }, async ({ action, heldAction, webhook, control }) => {
        let held = false;
        const send = (name, extra = {}, reader = readers.owner) =>
          (held ? heldAction : action)(reader, { householdId, source: 'stripe', action: name, ...extra });
        held = true;
        const free = success(await send('status'));
        assert.equal(free.available, false);
        assert.equal(free.prices, undefined);
        assert.equal((await send('checkout', { cadence: 'annual', confirmed: true })).status, 503);
        assert.equal((await control({ kind: 'stats' })).checkoutAttempts.length, 0);
        held = false;
        await control({ kind: 'lose_next' });
        await control({ kind: 'busy_window' });
        assert.equal((await send('checkout', { cadence: 'annual', confirmed: true })).status, 503);
        const original = await control({ kind: 'stats' });
        assert.equal(original.checkoutAttempts.length, 1);
        assert.equal(original.sessions.length, 1);
        const [sessionId] = original.sessions;
        assert.equal((await send('confirm', { sessionId, status: 'active' })).status, 400);
        assert.equal(success(await send('status')).status, 'checkout_pending');
        held = true;
        assert.equal(success(await send('status')).canResume, false);
        assert.equal((await send('resume', { confirmed: true })).status, 503);
        // Withhold delivery until after the server has reconciled independently.
        const notice = await control({ kind: 'paid', sessionId });
        const notices = captureNotices(service, 'stripe', householdId, readers.owner, readers.member);
        assert.deepEqual(await notices(), []);
        const verified = success(await send('confirm'));
        assert.equal(verified.status, 'active');
        assert.equal(verified.term, 'annual');
        assert.equal(verified.canResume, false);
        assert.equal(verified.available, false);
        assert.deepEqual(await notices('paid'), ['purchase']);
        for (let i = 0; i < 2; i++) {
          assert.equal((await webhook(notice.raw, notice.signature)).status, 200);
          assert.deepEqual(await notices('paid'), ['purchase']);
        }
        const otherDevice = success(await send('status', {}, readers.member));
        assert.equal(otherDevice.endsAt, verified.endsAt);
        assert.equal(otherDevice.source, null);
        assert.equal(otherDevice.canManage, false);
        assert.deepEqual(await control({ kind: 'stats' }), original);
        assert.deepEqual(checked(await service.rpc('qa_web_billing_ledger')),
          { issued: 1, checkouts: 1, released: 0, resolved: 1, states: ['active'] });
      });
    }, signal, { fixtureSql, serviceAccess: true, edgeAccess: true });
  });
});

test('Stripe checkout, recovery, coverage and management round-trip through the disposable billing ledger', {
  skip: localOnly,
}, async () => {
  const signal = AbortSignal.timeout(120_000);
  await withConnectStripeSnapshot(async ({ withLedgerFixture, workerPath }) => {
    await withLedgerFixture(async ({ client, readers, service, edge }) => {
      const home = async reader => checked(await client(reader).from('profiles').select('household_id')
        .eq('id', reader.id).abortSignal(signal).single()).household_id;
      const [firstHome, memberHome, secondHome, pilotHome] = await Promise.all(
        [readers.owner, readers.member, readers.newcomer, readers.outsider].map(home),
      );
      assert.equal(firstHome, memberHome);
      assert.notEqual(firstHome, secondHome);
      checked(await service.rpc('qa_fund_web_connect', {
        p_first_home: firstHome, p_second_home: secondHome, p_pilot_reader: readers.outsider.id, p_pilot_home: pilotHome,
      }));
      const tally = async () => checked(await service.rpc('qa_web_billing_ledger'));
      const notices = captureNotices(service, 'stripe', firstHome, readers.owner, readers.member);

      await withConnectStripeWorker({ edge, readers, signal, workerPath }, async ({ action, webhook, control }) => {
        const send = (reader, householdId, name, input = {}) => action(reader, { householdId, source: 'stripe', action: name, ...input });
        const status = async (reader = readers.owner, household = firstHome) => success(await send(reader, household, 'status'));
        const buy = (reader = readers.owner, household = firstHome) => send(reader, household, 'checkout', { cadence: 'monthly', confirmed: true });
        const deliver = async ({ raw, signature }) => {
          const response = await webhook(raw, signature);
          assert.equal(response.status, 200, JSON.stringify(response.body));
          assert.deepEqual(response.body, { received: true });
        };

        await control({ kind: 'price_tax', taxBehavior: 'inclusive' });
        assert.equal((await status(readers.newcomer, secondHome)).available, false);
        assert.equal((await buy(readers.newcomer, secondHome)).status, 409);
        assert.equal((await control({ kind: 'stats' })).checkoutAttempts.length, 0);
        await control({ kind: 'price_tax', taxBehavior: 'exclusive' });
        await control({ kind: 'portal_bank_debit', enabled: true });
        assert.equal((await status()).available, false);
        await control({ kind: 'portal_bank_debit', enabled: false });

        const free = await status();
        assert.equal(free.status, 'free');
        assert.equal(free.available, true);
        assert.deepEqual(free.prices, { monthly: 499, annual: 4999, currency: 'USD' });
        assert.equal((await status(readers.member)).available, false);
        assert.equal((await send(readers.newcomer, firstHome, 'status')).status, 400);
        assert.equal((await send(readers.owner, firstHome, 'checkout', { cadence: 'monthly', confirmed: false })).status, 400);
        assert.equal((await buy(readers.member)).status, 429);
        assert.deepEqual(await tally(), { issued: 0, checkouts: 0, released: 0, resolved: 0, states: null });

        const first = success(await buy());
        const expiredId = checkoutSession(first.url);
        assert.ok(Date.parse(first.expiresAt) > Date.now());
        const pending = await status();
        assert.equal(pending.status, 'checkout_pending');
        assert.equal(pending.canResume, true);
        assert.equal(pending.available, false);
        const strangerPending = await status(readers.member);
        assert.equal(strangerPending.source, null);
        assert.equal(strangerPending.canResume, false);
        assert.equal((await send(readers.member, firstHome, 'resume', { confirmed: true })).status, 429);
        assert.deepEqual(success(await send(readers.owner, firstHome, 'resume', { confirmed: true })), first);
        assert.equal((await control({ kind: 'stats' })).checkoutAttempts.length, 1);
        assert.equal((await buy()).status, 429, 'checkout pacing does not permit a second attempt');
        const expiration = await control({ kind: 'expire', sessionId: expiredId });
        assert.equal((await webhook(expiration.raw + ' ', expiration.signature)).status, 401);
        assert.equal((await status()).status, 'checkout_pending');
        await deliver(expiration);
        assert.deepEqual(await notices(), []);
        assert.equal((await status()).status, 'free');
        assert.equal((await tally()).released, 1);

        // The real RPC applies a five-second per-action window. Other status
        // reads above do not consume it.
        await sleep(5_050, undefined, { signal });
        await control({ kind: 'lose_next' });
        assert.equal((await buy()).status, 503);
        assert.equal((await status()).status, 'checkout_pending');
        assert.equal((await status()).canResume, true);
        const recovered = success(await send(readers.owner, firstHome, 'resume', { confirmed: true }));
        const paidId = checkoutSession(recovered.url);
        const recoveredProvider = await control({ kind: 'stats' });
        assert.equal(recoveredProvider.sessions.length, 2);
        assert.equal(recoveredProvider.checkoutAttempts.length, 3);
        assert.equal(recoveredProvider.checkoutAttempts[1].key, recoveredProvider.checkoutAttempts[2].key);
        for (const attempt of recoveredProvider.checkoutAttempts) {
          assert.equal(attempt.successUrl, 'https://mintea-ai.app/settings?section=profile&task=household-plan');
          assert.equal(attempt.cancelUrl, attempt.successUrl);
        }

        const setRole = async (reader, role) => checked(await service.from('household_members').update({ role })
          .eq('household_id', firstHome).eq('user_id', reader.id).select('role').single());
        assert.equal((await setRole(readers.member, 'owner')).role, 'owner');
        assert.equal((await setRole(readers.owner, 'member')).role, 'member');
        const demoted = await status();
        assert.equal(demoted.status, 'checkout_pending');
        assert.equal(demoted.canResume, false);
        assert.equal(demoted.available, false);
        assert.deepEqual(success(await send(readers.owner, firstHome, 'confirm')), demoted);
        assert.equal((await setRole(readers.owner, 'owner')).role, 'owner');
        assert.equal((await setRole(readers.member, 'member')).role, 'member');

        // The fake provider captures the base price plus tax with Canadian billing
        // and US shipping. Mintea grants coverage at the unchanged base plan price.
        const paid = await control({ kind: 'paid', sessionId: paidId });
        await deliver(paid);
        assert.deepEqual(await notices('paid'), ['purchase']);
        const active = await status();
        assert.equal(active.status, 'active');
        assert.equal(active.source, 'stripe');
        assert.equal(active.term, 'monthly');
        assert.equal(active.renewalAmountCents, 499);
        assert.equal(active.canManage, true);
        assert.equal(active.canResume, false);
        assert.equal(active.balanceStatus, 'available');
        const covered = await status(readers.member);
        assert.equal(covered.status, 'active');
        assert.equal(covered.endsAt, active.endsAt);
        assert.equal(covered.isBillingOwner, false);
        assert.equal(covered.source, null);
        assert.equal(covered.canManage, false);
        assert.equal(covered.renewalAmountCents, undefined);
        assert.equal(covered.subject, undefined);

        // With all other sales gates open, expiry alone blocks a new sale.
        assert.equal((await status(readers.newcomer, secondHome)).available, true);
        const issuedBeforeExpiry = await tally();
        const attemptsBeforeExpiry = (await control({ kind: 'stats' })).checkoutAttempts;
        checked(await service.rpc('qa_web_funding_review', { p_expire: true }));

        const stale = await status(readers.newcomer, secondHome);
        assert.equal(stale.status, 'free');
        assert.equal(stale.available, false);
        assert.equal(stale.prices, undefined);
        assert.equal((await buy(readers.newcomer, secondHome)).status, 409);
        assert.deepEqual((await control({ kind: 'stats' })).checkoutAttempts, attemptsBeforeExpiry);
        assert.deepEqual(await tally(), issuedBeforeExpiry);

        assert.deepEqual(await status(), active);
        assert.deepEqual(await status(readers.member), covered);
        await sleep(5_050, undefined, { signal });
        assert.deepEqual(success(await send(readers.owner, firstHome, 'confirm')), active);
        const existingPortal = success(await send(readers.owner, firstHome, 'manage'));
        assert.equal(existingPortal.url, 'https://billing.stripe.com/p/session/local_fixture');
        assert.equal((await control({ kind: 'stats' })).portalRequests.at(-1).flow_data, undefined);

        checked(await service.rpc('qa_web_funding_review', { p_expire: false }));
        assert.equal((await status(readers.newcomer, secondHome)).available, true);
        // The refused checkout and the payer's successful portal request consumed
        // their respective five-second request windows.
        await sleep(5_050, undefined, { signal });
        const destinations = [];
        await withConnectPlanClient({
          source: 'stripe',
          send: async body => success(await action(readers.newcomer, { ...body, householdId: secondHome })),
          open: url => destinations.push(url),
        }, async ({ settle, purchase, calls }) => {
          const waiting = await settle('pending', purchase);
          assert.equal(waiting.checkout, undefined);
          assert.equal(waiting.remainingBalanceChecks, undefined);
          assert.equal(waiting.restore, undefined);
          assert.equal(destinations.length, 1);
          await settle('pending', view => view.resume());
          assert.deepEqual(destinations, [destinations[0], destinations[0]]);
          assert.deepEqual(calls, ['status', 'checkout', 'status', 'resume', 'status']);
        });
        const nextId = checkoutSession(destinations[0]);
        assert.equal((await status(readers.newcomer, secondHome)).canResume, true);
        assert.equal((await control({ kind: 'stats' })).checkoutAttempts.length, attemptsBeforeExpiry.length + 1);
        assert.equal((await tally()).issued, issuedBeforeExpiry.issued + 1);
        assert.deepEqual(await status(), active);

        await control({ kind: 'sales', enabled: false });
        await control({ kind: 'portal_bank_debit', enabled: true });
        assert.equal((await status()).canManage, true);
        assert.equal((await status(readers.newcomer, secondHome)).available, false);
        assert.equal((await status(readers.newcomer, secondHome)).canResume, false);
        assert.equal((await send(readers.member, firstHome, 'manage')).status, 429);
        const portal = success(await send(readers.owner, firstHome, 'manage'));
        assert.equal(portal.url, 'https://billing.stripe.com/p/session/local_fixture');
        const portalRequest = (await control({ kind: 'stats' })).portalRequests.at(-1);
        assert.deepEqual(portalRequest.flow_data, {
          type: 'subscription_cancel',
          subscription_cancel: { subscription: 'sub_' + paidId.slice('cs_live_'.length) },
          after_completion: { type: 'redirect', redirect: { return_url: portalRequest.return_url } },
        });
        await control({ kind: 'portal_bank_debit', enabled: false });

        const pendingRefund = await control({ kind: 'refund_pending', sessionId: paidId });
        await deliver(pendingRefund);
        assert.deepEqual(await notices('paid'), ['purchase']);
        assert.equal((await status()).endsAt, active.endsAt);
        const failedRefund = await control({ kind: 'refund_failed', sessionId: paidId });
        await deliver(failedRefund);
        await deliver(pendingRefund);
        assert.deepEqual(await notices('paid'), ['purchase']);
        assert.equal((await status()).status, 'active');
        assert.equal((await status()).endsAt, active.endsAt);

        const refund = await control({ kind: 'refund', sessionId: paidId });
        await deliver(refund);
        assert.deepEqual(await notices('refund', 1), ['purchase', 'refund']);
        await deliver(failedRefund);
        await deliver(paid);
        assert.deepEqual(await notices('refund', 1), ['purchase', 'refund']);
        const refunded = await status();
        assert.equal(refunded.status, 'refunded');
        assert.equal(refunded.endsAt, null);
        assert.equal(refunded.renewalAmountCents, undefined);
        assert.equal((await status(readers.member)).endsAt, null);

        await control({ kind: 'sales', enabled: true });
        assert.equal((await status(readers.newcomer, secondHome)).canResume, true);
        await deliver(await control({ kind: 'paid', sessionId: nextId }));
        assert.equal((await status(readers.newcomer, secondHome)).status, 'active');
        await deliver(await control({ kind: 'lapse', sessionId: nextId }));
        assert.equal((await status(readers.newcomer, secondHome)).status, 'lapsed');
        assert.equal((await status(readers.newcomer, secondHome)).endsAt, null);
        assert.deepEqual(await tally(), { issued: 3, checkouts: 3, released: 1, resolved: 2, states: ['lapsed', 'refunded'] });
      });
    }, signal, { fixtureSql, serviceAccess: true, edgeAccess: true });
  });
});
