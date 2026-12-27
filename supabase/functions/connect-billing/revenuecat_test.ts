import assert from 'node:assert/strict';
import { acceptsNotice, storeNotice, storeVerifier } from './revenuecat.ts';
import { persistEvent } from './repository.ts';
import { evidenceArguments, type Cadence, type Store } from './verified.ts';

const subject = '11111111-1111-4111-8111-111111111111';
const otherSubject = '22222222-2222-4222-8222-222222222222';
const readKey = 'sk_fixture_read_key_123456789012345';
const noticeSecret = 'fixture_webhook_secret_12345678901234';
const config: Record<string, string> = {
  MINTEA_RC_PROJECT: 'proj_fixture',
  MINTEA_RC_APPLE_APP: 'app_fixture_apple',
  MINTEA_RC_GOOGLE_APP: 'app_fixture_google',
  MINTEA_RC_APPLE_MONTHLY_PRODUCT: 'prod_fixture_apple_month',
  MINTEA_RC_APPLE_ANNUAL_PRODUCT: 'prod_fixture_apple_year',
  MINTEA_RC_GOOGLE_MONTHLY_PRODUCT: 'prod_fixture_google_month',
  MINTEA_RC_GOOGLE_ANNUAL_PRODUCT: 'prod_fixture_google_year',
  MINTEA_RC_READ_KEY: readKey,
  MINTEA_RC_WEBHOOK_SECRET: noticeSecret,
};
const environment = (settings: Record<string, string | undefined> = {}) =>
  (key: string) => Object.hasOwn(settings, key) ? settings[key] : config[key];
const DAY = 86_400_000;
const start = Date.parse('2027-02-02T00:00:00.000Z');
const checkedAt = start + 10 * DAY;
const end = start + 28 * DAY;
const subscriptionId = 'sub_fixture_stable';
const transactionId = 'fixture_transaction_01';
const projectPath = '/v2/projects/proj_fixture';
const iso = (value: number) => new Date(value).toISOString();

const store = {
  apple: {
    app: 'app_fixture_apple', webhook: 'APP_STORE', api: 'app_store',
    monthly: { product: 'prod_fixture_apple_month', storeProduct: 'com.mintea.app.connect.monthly' },
    annual: { product: 'prod_fixture_apple_year', storeProduct: 'com.mintea.app.connect.annual' },
  },
  google: {
    app: 'app_fixture_google', webhook: 'PLAY_STORE', api: 'play_store',
    monthly: { product: 'prod_fixture_google_month', storeProduct: 'mintea_connect:monthly' },
    annual: { product: 'prod_fixture_google_year', storeProduct: 'mintea_connect:annual' },
  },
} as const;

function subscription(source: Store = 'apple', cadence: Cadence = 'monthly', overrides: Record<string, unknown> = {}) {
  return {
    object: 'subscription', id: subscriptionId, product_id: store[source][cadence].product,
    customer_id: subject, original_customer_id: subject, store: store[source].api,
    environment: 'production', country: 'US', ownership: 'purchased', starts_at: start,
    current_period_starts_at: start, current_period_ends_at: cadence === 'monthly' ? end : start + 365 * DAY,
    store_subscription_identifier: transactionId, gives_access: true, pending_payment: false,
    status: 'active', auto_renewal_status: 'will_renew', ...overrides,
  };
}

function transaction(source: Store = 'apple', cadence: Cadence = 'monthly', overrides: Record<string, unknown> = {}) {
  const expiry = cadence === 'monthly' ? end : start + 365 * DAY;
  return {
    object: 'subscription_transaction', id: transactionId,
    product_store_identifier: store[source][cadence].storeProduct, purchased_at: start,
    expiration_date: expiry, effective_expiration_date: expiry,
    revenue_in_local_currency: { currency: 'USD', gross: cadence === 'monthly' ? 4.99 : 49.99 },
    ...overrides,
  };
}

function event(source: Store = 'apple', cadence: Cadence = 'monthly', overrides: Record<string, unknown> = {}) {
  return { event: {
    id: 'fixture_event', type: 'RENEWAL', store: store[source].webhook, app_id: store[source].app,
    product_id: store[source][cadence].storeProduct, app_user_id: subject, original_app_user_id: subject,
    environment: 'PRODUCTION', is_family_share: false, transaction_id: transactionId, ...overrides,
  } };
}

type List = { object: string; items: unknown[]; next_page?: string | null };
const list = (items: unknown[], nextPage: string | null = null): List =>
  ({ object: 'list', items, next_page: nextPage });

function fixture({
  subscriptions = list([subscription()]), transactions = list([transaction()]),
  now = checkedAt, env = environment(), httpStatus = 200,
}: {
  subscriptions?: List;
  transactions?: List;
  now?: number;
  env?: ReturnType<typeof environment>;
  httpStatus?: number;
} = {}) {
  const calls: string[] = [];
  const verifier = storeVerifier(env, (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.revenuecat.com');
    assert.equal(url.username, '');
    assert.equal(url.password, '');
    assert.equal(url.hash, '');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.ok(init?.signal && !init.signal.aborted);
    assert.equal(init?.body, undefined);
    const headers = new Headers(init?.headers);
    assert.deepEqual(Object.fromEntries(headers), { accept: 'application/json', authorization: `Bearer ${readKey}` });
    calls.push(url.pathname);
    if (url.pathname === `${projectPath}/customers/${subject}/subscriptions`) {
      assert.deepEqual(Object.fromEntries(url.searchParams), { environment: 'production', limit: '100' });
      return Promise.resolve(Response.json(subscriptions, { status: httpStatus }));
    }
    assert.equal(url.pathname, `${projectPath}/subscriptions/${subscriptionId}/transactions`);
    assert.deepEqual(Object.fromEntries(url.searchParams), { sort: 'purchased_at', direction: 'desc', limit: '10' });
    return Promise.resolve(Response.json(transactions));
  }, () => now);
  return {
    verifier,
    calls,
    setSubscriptions(value: List, observedAt: number) {
      subscriptions = value;
      now = observedAt;
    },
  };
}
const customerRead = `${projectPath}/customers/${subject}/subscriptions`;
const transactionRead = `${projectPath}/subscriptions/${subscriptionId}/transactions`;

Deno.test('the webhook accepts the dedicated Bearer secret and rejects other credentials and malformed configuration', () => {
  const env = environment();
  assert.equal(acceptsNotice(env, `Bearer ${noticeSecret}`), true);
  for (const header of [
    null, noticeSecret, `bearer ${noticeSecret}`, `Bearer  ${noticeSecret}`, `Bearer ${noticeSecret} `,
    `Bearer ${noticeSecret.slice(0, -1)}x`, `Bearer ${readKey}`, 'Bearer fixture_access_jwt',
  ]) {
    assert.equal(acceptsNotice(env, header), false);
  }
  for (const name of [
    'MINTEA_RC_READ_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY',
    'MINTEA_STRIPE_SECRET_KEY', 'MINTEA_STRIPE_WEBHOOK_SECRET',
  ]) {
    const reused = environment({ [name]: noticeSecret });
    assert.equal(acceptsNotice(reused, `Bearer ${noticeSecret}`), false);
    assert.equal(fixture({ env: reused }).verifier.available('apple'), false);
  }
  for (const value of [undefined, 'short', `${noticeSecret}\nextra`, 'x'.repeat(257)]) {
    const invalid = environment({ MINTEA_RC_WEBHOOK_SECRET: value });
    assert.equal(acceptsNotice(invalid, `Bearer ${value}`), false);
    assert.equal(fixture({ env: invalid }).verifier.available('google'), false);
  }
});

Deno.test('availability and identity checks keep malformed credentials and selectors out of the provider transport', async () => {
  const configured = fixture();
  assert.equal(configured.verifier.available('apple'), true);
  assert.equal(configured.verifier.available('google'), true);
  for (const settings of [
    { MINTEA_RC_PROJECT: 'proj_fixture/../foreign' },
    { MINTEA_RC_APPLE_APP: 'https://other.example.test' },
    { MINTEA_RC_READ_KEY: 'appl_fixture_public_key' },
    { MINTEA_RC_APPLE_ANNUAL_PRODUCT: config.MINTEA_RC_APPLE_MONTHLY_PRODUCT },
    { MINTEA_RC_APPLE_ANNUAL_PRODUCT: 'com.mintea.app.connect.annual' },
  ]) {
    const worker = fixture({ env: environment(settings) });
    assert.equal(worker.verifier.available('apple'), false);
    await assert.rejects(worker.verifier.verify(subject, 'apple'), /verify the store record/);
    assert.deepEqual(worker.calls, []);
  }
  for (const value of ['$RCAnonymousID:fixture', '../other', `${subject}?environment=sandbox`]) {
    await assert.rejects(configured.verifier.verify(value, 'apple'), /verify the store record/);
  }
  const notice = storeNotice(environment(), event());
  assert.ok(notice);
  await assert.rejects(configured.verifier.verify(otherSubject, 'apple', notice), /verify the store record/);
  await assert.rejects(configured.verifier.verify(subject, 'google', notice), /verify the store record/);
  assert.deepEqual(configured.calls, []);
});

Deno.test('notices select only a production app, approved product and original identified owner', () => {
  for (const source of ['apple', 'google'] as const) {
    for (const cadence of ['monthly', 'annual'] as const) {
      assert.deepEqual(storeNotice(environment(), event(source, cadence)),
        { source, subject, refund: false, transactionId });
    }
  }
  for (const altered of [
    { environment: 'SANDBOX' }, { environment: 'production' }, { app_id: 'app_other_apple' },
    { app_id: store.google.app }, { store: 'PLAY_STORE' }, { store: 'STRIPE' },
    { product_id: store.apple.monthly.product }, { product_id: store.google.monthly.storeProduct },
    { original_app_user_id: otherSubject, aliases: [subject, otherSubject] },
    { app_user_id: '$RCAnonymousID:fixture', original_app_user_id: '$RCAnonymousID:fixture' },
    { type: 'TRANSFER', transferred_from: [otherSubject], transferred_to: [subject] },
    { type: 'TEST' }, { is_family_share: true }, { id: '' },
  ]) {
    assert.equal(storeNotice(environment(), event('apple', 'monthly', altered)), null, JSON.stringify(altered));
  }
  const cancellation = storeNotice(environment(), event('apple', 'monthly', {
    type: 'CANCELLATION', cancel_reason: 'UNSUBSCRIBE',
  }));
  assert.equal(cancellation?.refund, false);
});

Deno.test('replayed and stale notices trigger independent live production reads before any evidence is built', async () => {
  const oldRefund = storeNotice(environment(), event('apple', 'monthly', {
    type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', transaction_id: 'fixture_old_transaction',
    price: 0, currency: 'CAD', country_code: 'CA', expiration_at_ms: start - DAY,
  }));
  assert.ok(oldRefund);
  assert.equal(oldRefund.refund, true);
  const worker = fixture();
  const first = await worker.verifier.verify(subject, 'apple', oldRefund);
  const second = await worker.verifier.verify(subject, 'apple', oldRefund);
  assert.ok(first && second);
  assert.notEqual(first.eventId, second.eventId);
  assert.deepEqual({ ...second, eventId: first.eventId }, first);
  assert.deepEqual(worker.calls, [customerRead, transactionRead, customerRead, transactionRead]);
  assert.deepEqual(evidenceArguments(first, 'fixture-restore'), {
    p_source: 'apple', p_environment: 'production', p_event_id: first.eventId,
    p_lineage: subscriptionId, p_billing_subject: subject, p_checkout_id: null, p_restore_id: 'fixture-restore',
    p_cadence: 'monthly', p_status: 'active', p_purchased_at: iso(start), p_verified_at: iso(checkedAt),
    p_paid_through: iso(end), p_grace_through: null, p_provider_closed: false, p_store_period_start: iso(start),
    p_store_evidence: first.storeTerm,
  });

  worker.setSubscriptions(list([subscription('apple', 'monthly', { status: 'expired', gives_access: false })]), end + DAY);
  const expired = await worker.verifier.verify(subject, 'apple', oldRefund);
  assert.equal(expired?.status, 'lapsed');
  assert.equal(expired.paidThrough, null);
  assert.deepEqual(worker.calls, [customerRead, transactionRead, customerRead, transactionRead, customerRead]);
});

Deno.test('live verification selects the exact App Store or Play product and cadence', async () => {
  for (const source of ['apple', 'google'] as const) {
    for (const cadence of ['monthly', 'annual'] as const) {
      const worker = fixture({ subscriptions: list([subscription(source, cadence)]), transactions: list([transaction(source, cadence)]) });
      const current = await worker.verifier.verify(subject, source);
      assert.ok(current);
      assert.deepEqual({ source: current.source, cadence: current.cadence, status: current.status,
        paidThrough: current.paidThrough }, { source, cadence, status: 'active', paidThrough: iso(cadence === 'monthly' ? end : start + 365 * DAY) });
      assert.deepEqual(worker.calls, [customerRead, transactionRead]);
    }
  }
});

Deno.test('live subscription scope rejects mismatched environment, platform, ownership, customer and internal product', async () => {
  for (const altered of [
    { environment: 'sandbox' }, { environment: 'PRODUCTION' }, { store: 'play_store' },
    { original_customer_id: otherSubject }, { customer_id: otherSubject },
    { ownership: 'family_shared' }, { ownership: null }, { product_id: store.google.monthly.product },
    { product_id: 'prod_unknown' }, { object: 'customer' },
  ]) {
    const worker = fixture({ subscriptions: list([subscription('apple', 'monthly', altered)]) });
    assert.equal(await worker.verifier.verify(subject, 'apple'), null, JSON.stringify(altered));
    assert.deepEqual(worker.calls, [customerRead]);
  }
  const two = fixture({
    subscriptions: list([subscription(), subscription('apple', 'annual', { id: 'sub_fixture_duplicate' })]),
  });
  await assert.rejects(two.verifier.verify(subject, 'apple'), /verify the store record/);
  assert.deepEqual(two.calls, [customerRead]);
});

Deno.test('live transaction and country evidence must match the exact full USD price and billing cadence', async () => {
  for (const altered of [
    { id: 'fixture_wrong_current_transaction' }, { object: 'unknown' },
    { product_store_identifier: store.google.monthly.storeProduct },
    { product_store_identifier: store.apple.annual.storeProduct }, { purchased_at: start + DAY },
    { revenue_in_local_currency: { currency: 'CAD', gross: 4.99 } },
    { revenue_in_local_currency: { currency: 'USD', gross: 4.98 } },
    { revenue_in_local_currency: { currency: 'USD', gross: 0 } },
    { revenue_in_local_currency: { currency: 'USD', gross: '4.99' } },
    { revenue_in_local_currency: null }, { expiration_date: start + 34 * DAY },
    { effective_expiration_date: end - DAY },
  ]) {
    const worker = fixture({ transactions: list([transaction('apple', 'monthly', altered)]) });
    await assert.rejects(worker.verifier.verify(subject, 'apple'), /verify the store record/, JSON.stringify(altered));
    assert.deepEqual(worker.calls, [customerRead, transactionRead]);
  }
  const foreign = fixture({ subscriptions: list([subscription('apple', 'monthly', { country: 'CA' })]) });
  await assert.rejects(foreign.verifier.verify(subject, 'apple'), /verify the store record/);
  assert.deepEqual(foreign.calls, [customerRead]);
});

Deno.test('optional V2 billing country and absent pagination still require a full approved USD transaction', async () => {
  for (const source of ['apple', 'google'] as const) {
    for (const country of [undefined, null]) {
      const worker = fixture({
        subscriptions: { object: 'list', items: [subscription(source, 'monthly', { country })] },
        transactions: { object: 'list', items: [transaction(source, 'monthly')] },
      });
      const evidence = await worker.verifier.verify(subject, source);
      assert.equal(evidence?.status, 'active');
      assert.deepEqual(worker.calls, [customerRead, transactionRead]);
    }
  }
  const missingAmount = fixture({
    subscriptions: list([subscription('apple', 'monthly', { country: null })]),
    transactions: list([transaction('apple', 'monthly', { revenue_in_local_currency: null })]),
  });
  await assert.rejects(missingAmount.verifier.verify(subject, 'apple'), /verify the store record/);
});

Deno.test('a scheduled store product change keeps only the current verified paid term', async () => {
  const changed = fixture({
    subscriptions: list([subscription('apple', 'monthly', {
      auto_renewal_status: 'will_change_product',
      pending_changes: { product: { id: store.apple.annual.product, app_id: store.apple.app,
        store_identifier: store.apple.annual.storeProduct, type: 'subscription' }, current_period_starts_at: end },
    })]),
  });
  const evidence = await changed.verifier.verify(subject, 'apple');
  assert.equal(evidence?.status, 'active');
  assert.equal(evidence?.cadence, 'monthly');
  assert.equal(evidence?.paidThrough, iso(end));
  assert.equal(evidence?.storeTerm?.nextCadence, 'annual');
  assert.deepEqual(changed.calls, [customerRead, transactionRead]);
});

Deno.test('a short transaction cannot prove the configured monthly or annual term', async () => {
  for (const [cadence, duration] of [['monthly', 14], ['annual', 30]] as const) {
    const expiry = start + duration * DAY;
    const worker = fixture({
      subscriptions: list([subscription('apple', cadence, { current_period_ends_at: expiry })]),
      transactions: list([transaction('apple', cadence, { expiration_date: expiry, effective_expiration_date: expiry })]),
    });
    await assert.rejects(worker.verifier.verify(subject, 'apple'), /verify the store record/);
    assert.deepEqual(worker.calls, [customerRead, transactionRead]);
  }
});

Deno.test('grace evidence has separate paid and effective dates and fails closed after the grace cutoff', async () => {
  const grace = end + 7 * DAY;
  const graceSubscription = subscription('apple', 'monthly', { status: 'in_grace_period', current_period_ends_at: grace });
  const graceTransaction = transaction('apple', 'monthly', { effective_expiration_date: grace });
  const within = fixture({ subscriptions: list([graceSubscription]), transactions: list([graceTransaction]), now: end + DAY });
  const evidence = await within.verifier.verify(subject, 'apple');
  assert.equal(evidence?.status, 'past_due');
  assert.equal(evidence?.paidThrough, iso(end));
  assert.equal(evidence?.graceThrough, iso(grace));
  assert.deepEqual(within.calls, [customerRead, transactionRead]);

  const expired = fixture({ subscriptions: list([graceSubscription]), transactions: list([graceTransaction]), now: grace });
  await assert.rejects(expired.verifier.verify(subject, 'apple'), /verify the store record/);
  for (const effective_expiration_date of [undefined, null]) {
    const fromSubscription = fixture({
      subscriptions: list([graceSubscription]),
      transactions: list([transaction('apple', 'monthly', { effective_expiration_date })]), now: end + DAY,
    });
    const current = await fromSubscription.verifier.verify(subject, 'apple');
    assert.equal(current?.paidThrough, iso(end));
    assert.equal(current?.graceThrough, iso(grace));
  }
  const unproven = fixture({
    subscriptions: list([{ ...graceSubscription, current_period_ends_at: end }]),
    transactions: list([transaction('apple', 'monthly', { effective_expiration_date: null })]), now: end + DAY,
  });
  await assert.rejects(unproven.verifier.verify(subject, 'apple'), /verify the store record/);
  const inconsistent = fixture({
    subscriptions: list([graceSubscription]),
    transactions: list([transaction('apple', 'monthly', { effective_expiration_date: grace - DAY })]), now: end + DAY,
  });
  await assert.rejects(inconsistent.verifier.verify(subject, 'apple'), /verify the store record/);
});

Deno.test('expired and pending states carry no paid term and only a matching verified refund can end access terminally', async () => {
  const expired = subscription('apple', 'monthly', { gives_access: false, status: 'expired' });
  const pending = subscription('apple', 'monthly', { gives_access: false, status: 'incomplete', pending_payment: true });
  const refundNotice = storeNotice(environment(), event('apple', 'monthly', {
    type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT',
  }));
  const staleRefund = storeNotice(environment(), event('apple', 'monthly', {
    type: 'CANCELLATION', cancel_reason: 'CUSTOMER_SUPPORT', transaction_id: 'fixture_old_transaction',
  }));
  assert.ok(refundNotice && staleRefund);
  for (const [row, notice, status] of [
    [expired, undefined, 'lapsed'], [expired, staleRefund, 'lapsed'],
    [expired, refundNotice, 'refunded'], [pending, undefined, 'pending'],
    [pending, refundNotice, 'pending'],
    [subscription('apple', 'monthly', { gives_access: false, status: 'in_billing_retry' }), refundNotice, 'lapsed'],
  ] as const) {
    const worker = fixture({ subscriptions: list([row]), now: end + DAY });
    const evidence = await worker.verifier.verify(subject, 'apple', notice);
    assert.equal(evidence?.status, status);
    assert.equal(evidence?.paidThrough, null);
    assert.equal(evidence?.graceThrough, null);
    assert.deepEqual(worker.calls, [customerRead]);
  }

  const stillActive = fixture();
  await assert.rejects(stillActive.verifier.verify(subject, 'apple', refundNotice), /verify the store record/);
  const activePastEnd = fixture({ now: end });
  await assert.rejects(activePastEnd.verifier.verify(subject, 'apple'), /verify the store record/);
  const cancelAtEnd = fixture({ subscriptions: list([subscription('apple', 'monthly', { auto_renewal_status: 'will_not_renew' })]) });
  const cancelling = await cancelAtEnd.verifier.verify(subject, 'apple');
  assert.equal(cancelling?.status, 'cancelling');
  assert.equal(cancelling?.paidThrough, iso(end));
});

Deno.test('losing access alone cannot permit a second store purchase', async () => {
  for (const [status, auto_renewal_status, pending_payment, closed] of [
    ['expired', 'will_not_renew', false, true],
    ['in_billing_retry', 'will_not_renew', false, false],
    ['paused', 'will_not_renew', false, false],
    ['expired', 'will_renew', false, false],
    ['expired', 'will_not_renew', true, false],
  ] as const) {
    const worker = fixture({ subscriptions: list([subscription('apple', 'monthly', {
      status, gives_access: false, auto_renewal_status, pending_payment,
    })]), now: end + DAY });
    const evidence = await worker.verifier.verify(subject, 'apple');
    assert.ok(evidence);
    assert.equal(evidenceArguments(evidence).p_provider_closed, closed);
  }
});

Deno.test('a later expiry cannot release the household while another store purchase may still charge', async () => {
  for (const source of ['apple', 'google'] as const) {
    const ended = { status: 'expired', gives_access: false, auto_renewal_status: 'will_not_renew' };
    const latest = subscription(source, 'monthly', ended);
    for (const [other, closed] of [
      [{ status: 'incomplete', pending_payment: true }, false],
      [{ status: 'paused' }, false],
      [{ status: 'in_billing_retry' }, false],
      [{ auto_renewal_status: 'will_renew' }, false],
      [{}, true],
    ] as const) {
      const earlier = subscription(source, 'annual', {
        ...ended, id: 'sub_fixture_earlier', starts_at: start - 365 * DAY, current_period_starts_at: start - 365 * DAY,
        current_period_ends_at: start, store_subscription_identifier: 'fixture_earlier_transaction', ...other,
      });
      for (const rows of [[earlier, latest], [latest, earlier]]) {
        const worker = fixture({ subscriptions: list(rows), now: end + DAY });
        const evidence = await worker.verifier.verify(subject, source);
        assert.ok(evidence);
        assert.equal(evidence.status, 'lapsed');
        assert.equal(evidenceArguments(evidence).p_provider_closed, closed);
      }
    }
  }
});

Deno.test('an expired scheduled predecessor only clears after a verified retirement on the same purchase', async () => {
  for (const source of ['apple', 'google'] as const) {
    const ended = { status: 'expired', gives_access: false, auto_renewal_status: 'will_not_renew' };
    const current = subscription(source, 'monthly', ended);
    const previous = subscription(source, 'annual', {
      ...ended, id: 'sub_fixture_switched', starts_at: start - 365 * DAY, current_period_starts_at: start - 365 * DAY,
      current_period_ends_at: start, auto_renewal_status: 'will_change_product',
      store_subscription_identifier: 'fixture_switched',
    });
    const verify = (other: typeof previous) => fixture({
      subscriptions: list([current, other]), now: end + DAY,
    }).verifier.verify(subject, source);
    const expired = await verify(previous);
    assert.ok(expired);
    assert.equal(evidenceArguments(expired).p_provider_closed, false);
    for (const retired of [false, true]) {
      const calls: string[] = [];
      await persistEvent({
        async one() { throw new Error('Unexpected read'); },
        async check(name, args) {
          calls.push(name);
          if (name === 'connect_store_retirements_confirmed') {
            assert.deepEqual(args, { p_billing_subject: subject, p_source: source, p_app: store[source].app,
              p_lineage: subscriptionId, p_predecessors: ['sub_fixture_switched'] });
            return retired;
          }
          assert.deepEqual(args, { ...evidenceArguments(expired), p_provider_closed: retired });
          return true;
        },
      }, expired);
      assert.deepEqual(calls, ['connect_store_retirements_confirmed', 'apply_verified_connect_event']);
    }
    for (const alteration of [{ pending_payment: true }, { current_period_ends_at: start + 1 }, { id: subscriptionId }]) {
      const held = await verify({ ...previous, ...alteration });
      assert.ok(held);
      assert.equal(held.checkRetiredLineages, undefined);
      assert.equal(evidenceArguments(held).p_provider_closed, false);
    }
  }
});

Deno.test('a duplicated store transaction or a newer conflicting purchase cannot establish a current paid term', async () => {
  for (const source of ['apple', 'google'] as const) {
    for (const extra of [
      { revenue_in_local_currency: { currency: 'USD', gross: 0 } },
      { id: 'fixture_competing_transaction', purchased_at: start + DAY },
      { id: 'fixture_competing_transaction', purchased_at: start },
    ]) {
      const worker = fixture({ subscriptions: list([subscription(source)]),
        transactions: list([transaction(source), transaction(source, 'monthly', extra)]) });
      await assert.rejects(worker.verifier.verify(subject, source), /verify the store record/);
    }
  }
});

Deno.test('renewal uses the stable RevenueCat subscription ID while verifying the latest changed store transaction', async () => {
  const first = await fixture().verifier.verify(subject, 'apple');
  const nextEnd = end + 31 * DAY;
  const nextId = 'fixture_transaction_02';
  const renewed = fixture({
    subscriptions: list([subscription('apple', 'monthly', {
      store_subscription_identifier: nextId, current_period_starts_at: end,
      current_period_ends_at: nextEnd, auto_renewal_status: 'has_already_renewed',
    })]),
    transactions: list([transaction(), transaction('apple', 'monthly', {
      id: nextId, purchased_at: end, expiration_date: nextEnd, effective_expiration_date: nextEnd,
    })]),
    now: end + DAY,
  });
  const second = await renewed.verifier.verify(subject, 'apple');
  assert.ok(first && second);
  assert.equal(first.lineage, subscriptionId);
  assert.equal(second.lineage, first.lineage);
  assert.equal(second.purchasedAt, first.purchasedAt);
  assert.equal(second.paidThrough, iso(nextEnd));
  assert.equal(second.storePeriodStart, iso(end));
  assert.equal(first.storePeriodStart, iso(start));
  assert.notEqual(second.eventId, first.eventId);
  assert.deepEqual(renewed.calls, [customerRead, transactionRead]);
});

Deno.test('incomplete or invalid provider responses never follow caller-controlled pagination', async () => {
  for (const options of [
    { subscriptions: list([subscription()], 'https://untrusted.example.test/credentials') },
    { subscriptions: list(Array.from({ length: 101 }, () => subscription())) },
    { subscriptions: { ...list([subscription()]), object: 'customer' } },
    { httpStatus: 401 }, { httpStatus: 429 },
  ]) {
    const worker = fixture(options);
    await assert.rejects(worker.verifier.verify(subject, 'apple'), /verify the store record/);
    assert.deepEqual(worker.calls, [customerRead]);
  }
  const missing = fixture({ transactions: list([], 'https://untrusted.example.test/transactions') });
  await assert.rejects(missing.verifier.verify(subject, 'apple'), /verify the store record/);
  assert.deepEqual(missing.calls, [customerRead, transactionRead]);
});


Deno.test('a fully paid successor carries only one supported expired predecessor', async () => {
  for (const source of ['apple', 'google'] as const) {
    const predecessor = subscription(source, 'annual', {
      id: 'sub_fixture_previous', starts_at: start - 365 * DAY, current_period_starts_at: start - 365 * DAY,
      current_period_ends_at: start, status: 'expired', gives_access: false, auto_renewal_status: 'will_not_renew',
    });
    const current = subscription(source);
    const valid = fixture({ subscriptions: list([predecessor, current]), transactions: list([transaction(source)]) });
    assert.equal((await valid.verifier.verify(subject, source))?.storeTerm?.predecessor, predecessor.id);
    for (const rows of [
      [{ ...predecessor, pending_payment: true }, current],
      [{ ...predecessor, original_customer_id: 'another-customer' }, current],
      [{ ...predecessor, current_period_ends_at: start + 1 }, current],
      [{ ...predecessor, auto_renewal_status: 'will_renew' }, current],
      [predecessor, { ...predecessor, id: 'sub_fixture_ambiguous' }, current],
    ]) {
      const refused = fixture({ subscriptions: list(rows), transactions: list([transaction(source)]) });
      assert.equal((await refused.verifier.verify(subject, source))?.storeTerm?.predecessor, undefined);
    }
    const twoActive = fixture({ subscriptions: list([{ ...predecessor, gives_access: true }, current]),
      transactions: list([transaction(source)]) });
    await assert.rejects(twoActive.verifier.verify(subject, source), /verify the store record/);
  }
});

Deno.test('Apple refund reversal evidence needs the authenticated notice and its exact live paid transaction', async () => {
  const occurredAt = checkedAt - 1000;
  const notice = storeNotice(environment(), event('apple', 'monthly', {
    type: 'REFUND_REVERSED', event_timestamp_ms: occurredAt,
  }));
  assert.ok(notice);
  const worker = fixture();
  const proof = await worker.verifier.verify(subject, 'apple', notice);
  assert.equal(proof?.status, 'active');
  assert.equal(proof?.storePeriodStart, iso(start));
  assert.equal(proof?.storeTerm?.signal, 'reversal');
  assert.equal(proof?.storeTerm?.signalAt, occurredAt);
  assert.match(proof?.storeTerm?.transaction ?? '', /^[a-f0-9]{64}$/);
  assert.equal((await worker.verifier.verify(subject, 'apple'))?.storeTerm?.signal, undefined);
  for (const options of [{ transactionId: 'old-order' }, { occurredAt: undefined }, { occurredAt: checkedAt + 1 }]) {
    await assert.rejects(worker.verifier.verify(subject, 'apple', { ...notice, ...options }), /verify the store record/);
  }
  const inactive = fixture({ subscriptions: list([subscription('apple', 'monthly', { gives_access: false, status: 'expired' })]) });
  await assert.rejects(inactive.verifier.verify(subject, 'apple', notice), /verify the store record/);
});
