import assert from 'node:assert/strict';
import test from 'node:test';
import { connectBillingController, hostedDestination } from '../apps/mintea/lib/connectBillingController.ts';

const subject = '95db645f-9a3a-427b-a703-1301a54d1d31';
const other = 'ace73710-8190-4832-94dc-2a0d21629ebf';
const expired = '2021-02-02T02:02:02.000Z';
const future = '2099-02-02T02:02:02.000Z';
const checkout = 'https://checkout.stripe.com/c/pay/cs_live_fixture#test';
const portal = 'https://billing.stripe.com/p/session/example';
const tick = () => new Promise(resolve => setImmediate(resolve));
const free = { status: 'free', available: false, source: null, isBillingOwner: false };
const usd = { monthly: 499, annual: 4999, currency: 'USD' };
const offered = { ...free, available: true, prices: usd, subject, canRestore: true };
const pending = source => ({ status: 'checkout_pending', isBillingOwner: true, source, term: 'annual', canResume: true });
const paid = source => ({ status: 'active', source, term: 'annual', isBillingOwner: true, endsAt: future,
  renewalAmountCents: 4999, canManage: true, canRestore: true, balanceStatus: 'available',
  balanceResetAt: '2099-02-01T00:00:00.000Z' });

async function setup(t, source, responses, overrides) {
  let live = true, visible = true;
  const requests = [], actions = [];
  const session = {
    current: () => live, visible: () => live && visible,
    async send(endpoint, body, guard) {
      assert.equal(endpoint, 'connect-billing');
      if (guard && !guard()) throw new Error('No longer current');
      requests.push(body);
      const result = responses.shift();
      if (typeof result === 'function') return result();
      return result;
    },
  };
  const controller = connectBillingController(session, {
    source, configured: true,
    async verify(id, allowed) { actions.push(['verify', id]); return allowed(); },
    async buy(id, term, allowed) {
      if (allowed()) actions.push(['buy', id, term]);
      return 'submitted';
    },
    async restore(id, allowed) { if (allowed()) actions.push(['restore', id]); },
    async manage(allowed) { if (allowed()) actions.push(['manage']); },
    open(url) { actions.push(['open', url]); },
    ...overrides,
  });
  const stop = controller.subscribe(() => {});
  t.after(stop);
  await tick();
  return { ...controller, requests, actions, stop, hide: () => { visible = false; }, retire: () => { live = false; } };
}

test('web only follows approved hosted destinations and rejects common lookalike redirects', () => {
  assert.equal(hostedDestination(checkout, 'checkout'), checkout);
  assert.equal(hostedDestination(portal, 'manage'), portal);
  for (const url of [undefined, null, '', 'javascript://checkout.stripe.com/c/pay/cs_live_x', portal,
    'https://billing.stripe.com/c/pay/cs_live_test', 'https://checkout.stripe.com.evil.invalid/c/pay/cs_live_test',
    'https://evil@checkout.stripe.com/c/pay/cs_live_test', 'https://checkout.stripe.com/c/pay/cs_test_fixture',
    'https://checkout.stripe.com/c/pay/cs_live_a/../../example', 'https://checkout.stripe.com:444/c/pay/cs_live_test',
    'https://checkout.stripe.com/c/pay/cs_live_x%2fa', 'https://checkout.stripe.com/checkout?session_id=cs_live_a']) {
    assert.throws(() => hostedDestination(url, 'checkout'));
  }
});

test('a verified web plan opens a single selected Checkout and cannot credit a browser return', async t => {
  const f = await setup(t, 'stripe', [offered, { url: checkout, expiresAt: future }, pending('stripe'),
    pending('stripe'), paid('stripe'), { url: portal }, paid('stripe')]);
  assert.equal(f.read().source, 'stripe');
  const { checkout: begin, state: { offer } } = f.read();
  begin('forged-plan');
  assert.equal(f.requests.length, 1);
  begin(offer.annual.id);
  begin(offer.monthly.id);
  assert.equal(f.read().action, 'checkout');
  await tick();
  assert.deepEqual(f.requests.map(x => x.action), ['status', 'checkout', 'status']);
  assert.deepEqual(f.requests[1], { action: 'checkout', source: 'stripe', cadence: 'annual', confirmed: true });
  assert.equal(f.read().state.kind, 'pending');
  assert.equal(typeof f.read().resume, 'function');
  assert.equal(f.read().checkout, undefined);
  assert.deepEqual(f.actions, [['open', checkout]]);
  f.read().refresh();
  await tick();
  assert.equal(f.read().state.kind, 'active');
  assert.equal(f.read().renewalAmountCents, 4999);
  assert.equal(f.read().remainingBalanceChecks, 1);
  assert.equal(f.read().resume, undefined);
  f.read().manage();
  await tick();
  assert.deepEqual(f.actions.at(-1), ['open', portal]);
  assert.doesNotMatch(JSON.stringify(f.read()), /cs_live|https:|95db645f/);
});

test('pending Stripe recovery only resumes on explicit action and never creates another checkout', async t => {
  const f = await setup(t, 'stripe', [pending('stripe'), pending('stripe'), { url: checkout, expiresAt: future }, pending('stripe')]);
  assert.equal(f.actions.length, 0);
  f.read().resume();
  await tick();
  assert.deepEqual(f.requests.map(x => x.action), ['status', 'confirm', 'resume', 'status']);
  assert.deepEqual(f.actions, [['open', checkout]]);
  assert.equal(f.read().state.kind, 'pending');
});

for (const source of ['apple', 'google']) {
  test(source + ' verifies both native prices and binds one purchase to the original owner before server confirmation', async t => {
    const f = await setup(t, source, [offered, { subject, expiresAt: future }, pending(source), pending(source), paid(source)]);
    const { checkout: begin, state: { offer } } = f.read();
    begin(offer.monthly.id);
    begin(offer.monthly.id);
    await tick();
    assert.equal(f.read().state.kind, 'pending');
    assert.equal(f.read().resume, undefined);
    assert.deepEqual(f.actions, [['verify', subject], ['buy', subject, 'monthly']]);
    assert.deepEqual(f.requests.map(x => x.action), ['status', 'checkout', 'confirm']);
    f.read().refresh();
    await tick();
    assert.equal(f.read().state.kind, 'active');
    assert.equal(typeof f.read().manage, 'function');
  });

  test(source + ' declines changed identities, prices and expired native handoffs', async t => {
    for (const item of [{ ...offered, subject: 'anonymous' }, { ...offered, prices: { ...usd, currency: 'CAD' } },
      { ...offered, prices: { ...usd, monthly: 4999 } }]) {
      const f = await setup(t, source, [item]);
      assert.equal(f.read().state.kind, 'unavailable');
      assert.equal(f.read().checkout, undefined);
      assert.deepEqual(f.actions, []);
    }
    for (const grant of [{ subject: other, expiresAt: future }, { subject, expiresAt: expired }]) {
      const f = await setup(t, source, [offered, grant]);
      f.read().checkout('connect-annual');
      await tick();
      assert.deepEqual(f.actions, [['verify', subject]]);
      assert.equal(f.read().state.kind, 'pending');
    }
  });

  test(source + ' identifies a free household with store restore available during a sales pause', async t => {
    const permitted = { ...free, canRestore: true };
    const f = await setup(t, source, [permitted, { subject, expiresAt: future, restoreId: other }, permitted]);
    assert.equal(f.read().state.kind, 'free');
    assert.equal(f.read().checkout, undefined);
    assert.deepEqual(f.actions, []);
    f.read().restore();
    await tick();
    assert.deepEqual(f.actions, [['restore', subject]]);
    assert.equal(f.read().state.kind, 'free');
    assert.match(f.read().feedback.message, /No verified purchase/);
    const unconfigured = await setup(t, source, [permitted], { configured: false });
    assert.equal(unconfigured.read().state.kind, 'off');
    assert.equal(unconfigured.read().restore, undefined);
  });

  test(source + ' restores only the scoped pending purchase and never opens another checkout', async t => {
    const scoped = { ...pending(source), canRestore: true };
    const grant = { subject, expiresAt: future, restoreId: other };
    const f = await setup(t, source, [scoped, scoped, grant, paid(source)]);
    assert.equal(f.read().checkout, undefined);
    assert.equal(f.read().resume, undefined);
    f.read().restore();
    await tick();
    assert.deepEqual(f.actions, [['restore', subject]]);
    assert.deepEqual(f.requests.map(input => input.action), ['status', 'confirm', 'restore', 'confirm']);
    assert.deepEqual(f.requests.at(-1), { source, action: 'confirm', restoreId: other });
    assert.equal(f.read().state.kind, 'active');

    const otherSource = source === 'apple' ? 'google' : 'apple';
    for (const plan of [{ ...scoped, isBillingOwner: false }, { ...scoped, source: otherSource }]) {
      const denied = await setup(t, source, [plan]);
      assert.equal(denied.read().restore, undefined);
      assert.equal(denied.read().checkout, undefined);
    }
    let reply;
    const switched = await setup(t, source, [scoped, scoped, () => new Promise(resolve => { reply = resolve; })]);
    switched.read().restore();
    switched.retire();
    reply(grant);
    await tick();
    assert.deepEqual(switched.actions, []);
    assert.equal(switched.requests.at(-1).action, 'restore');
  });

  test(source + ' keeps Restore when native offer verification fails', async t => {
    for (const verify of [async () => false, async () => { throw new Error('private provider data'); }]) {
      const f = await setup(t, source, [offered, { subject, expiresAt: future, restoreId: other }, paid(source)], { verify });
      assert.equal(f.read().state.kind, 'unavailable');
      assert.equal(f.read().checkout, undefined);
      assert.doesNotMatch(JSON.stringify(f.read()), /private provider data/);
      f.read().restore();
      await tick();
      assert.deepEqual(f.actions, [['restore', subject]]);
      assert.equal(f.read().state.kind, 'active');
    }
    const ended = { ...paid(source), ...offered, isBillingOwner: true, source, status: 'lapsed', endsAt: null };
    const f = await setup(t, source, [ended], { verify: async () => false });
    assert.equal(f.read().state.kind, 'ended');
    assert.equal(f.read().checkout, undefined);
    assert.equal(typeof f.read().restore, 'function');
  });

  test(source + ' restore and management recheck identity, and the SDK alone cannot reinstate access', async t => {
    const f = await setup(t, source, [{ ...paid(source), status: 'lapsed', endsAt: null },
      { subject, expiresAt: future, restoreId: other }, { ...paid(source), status: 'cancelling' },
      { source }, { ...paid(source), status: 'refunded', canManage: false, endsAt: null }]);
    assert.equal(f.read().state.kind, 'ended');
    f.read().restore();
    await tick();
    assert.deepEqual(f.actions, [['restore', subject]]);
    assert.deepEqual(f.requests.at(-1), { source, action: 'confirm', restoreId: other });
    assert.equal(f.read().state.kind, 'cancelled');
    f.read().manage();
    await tick();
    assert.deepEqual(f.actions.at(-1), ['manage']);
    assert.equal(f.read().state.kind, 'ended');
    assert.equal(f.read().manage, undefined);
    assert.equal(f.read().remainingBalanceChecks, undefined);
  });
}

test('free, non-payer, cross-store, grace and expired coverage have separate capabilities', async t => {
  const disabled = await setup(t, 'stripe', [free]);
  assert.equal(disabled.read().state.kind, 'off');
  const family = await setup(t, 'apple', [{ ...paid('apple'), isBillingOwner: false, balanceStatus: 'used' }]);
  assert.equal(family.read().state.kind, 'active');
  assert.equal(family.read().remainingBalanceChecks, 0);
  for (const key of ['source', 'renewalAmountCents', 'restore', 'checkout', 'manage']) assert.equal(family.read()[key], undefined);
  const elsewhere = await setup(t, 'google', [{ ...paid('stripe'), status: 'past_due', balanceStatus: 'in_progress' }]);
  assert.equal(elsewhere.read().state.kind, 'grace');
  assert.equal(elsewhere.read().source, 'stripe');
  assert.equal(elsewhere.read().balanceStatus, 'in_progress');
  assert.equal(elsewhere.read().manage, undefined);
  assert.equal(elsewhere.read().restore, undefined);
  const stale = await setup(t, 'apple', [{ ...paid('apple'), endsAt: expired }]);
  assert.equal(stale.read().state.kind, 'unavailable');
  assert.equal(stale.read().manage, undefined);
});

test('stale scope and a lost reply cannot open Stripe, retry checkout, reveal another account or authorize payment', async t => {
  for (const invalidate of ['stop', 'retire', 'hide']) {
    let reply;
    const f = await setup(t, 'stripe', [offered, () => new Promise(resolve => { reply = resolve; })]);
    f.read().checkout('connect-monthly');
    f[invalidate]();
    reply({ url: checkout, expiresAt: future });
    await tick();
    assert.equal(f.actions.length, 0);
    assert.equal(f.requests.length, 2);
  }
  const lost = await setup(t, 'stripe', [offered, () => Promise.reject(new Error('private error')), pending('stripe'), pending('stripe')]);
  lost.read().checkout('connect-annual');
  await tick();
  assert.equal(lost.read().state.kind, 'pending');
  assert.equal(lost.read().checkout, undefined);
  assert.doesNotMatch(JSON.stringify(lost.read()), /private error/);
  lost.read().refresh();
  await tick();
  assert.deepEqual(lost.requests.map(x => x.action), ['status', 'checkout', 'status', 'confirm']);
  assert.equal(lost.actions.length, 0);
});

for (const source of ['stripe', 'apple', 'google']) {
  test(source + ' lets the original payer recheck a missed cancellation and manage even after access lapses', async t => {
    const plan = paid(source);
    const ended = { ...plan, status: 'lapsed', endsAt: null };
    const f = await setup(t, source, [plan, plan, plan, { ...plan, status: 'cancelling' }, ended, ended]);
    f.refresh();
    await tick();
    assert.deepEqual(f.requests.map(input => input.action), ['status', 'status']);
    f.read().refresh();
    await tick();
    assert.equal(f.read().state.kind, 'cancelled');
    assert.equal(f.requests.at(-1).action, 'confirm');
    f.read().refresh();
    await tick();
    assert.equal(f.read().state.kind, 'ended');
    assert.equal(typeof f.read().manage, 'function');
    assert.equal(f.read().checkout, undefined);
  });

  test(source + ' keeps management available when provider evidence is incomplete and hides unverified amounts', async t => {
    const f = await setup(t, source, [paid(source), paid(source), () => Promise.reject(new Error('internal'))]);
    f.read().refresh();
    await tick();
    assert.equal(f.read().feedback.kind, 'error');
    assert.equal(f.read().renewalAmountCents, undefined);
    assert.equal(typeof f.read().manage, 'function');
    assert.equal(f.read().checkout, undefined);
    assert.doesNotMatch(JSON.stringify(f.read()), /internal/);
  });
}

test('household members can see the plan without learning the purchase term', async t => {
  const plan = { ...paid('apple'), source: null, term: null, isBillingOwner: false };
  const f = await setup(t, 'google', [plan, plan]);
  f.read().refresh();
  await tick();
  assert.equal(f.read().state.kind, 'active');
  assert.equal(f.read().state.term, undefined);
  assert.equal(f.read().source, undefined);
  assert.equal(f.read().manage, undefined);
  assert.deepEqual(f.requests.map(input => input.action), ['status', 'status']);
});

test('foreground refresh waits for the native purchase and coalesces into one status-only request', async t => {
  let finishPurchase;
  const f = await setup(t, 'apple', [offered, { subject, expiresAt: future }, pending('apple'), pending('apple')], {
    buy: () => new Promise(resolve => { finishPurchase = resolve; }),
  });
  f.read().checkout('connect-monthly');
  await tick();
  f.refresh();
  f.refresh();
  assert.equal(f.read().action, 'checkout');
  assert.deepEqual(f.requests.map(input => input.action), ['status', 'checkout']);
  finishPurchase('cancelled');
  await tick();
  assert.deepEqual(f.requests.map(input => input.action), ['status', 'checkout', 'confirm', 'status']);
  assert.equal(f.read().state.kind, 'pending');
  assert.match(f.read().feedback.message, /store closed/);
});

test('queued foreground status picks up a newer plan only for the live scope', async t => {
  const plan = paid('apple');
  const ended = { ...plan, status: 'lapsed', endsAt: null };
  for (const invalidate of [undefined, 'retire', 'stop']) {
    let reply;
    const f = await setup(t, 'apple', [() => new Promise(resolve => { reply = resolve; }), ended]);
    f.refresh();
    f.refresh();
    if (invalidate) f[invalidate]();
    reply(plan);
    await tick();
    assert.deepEqual(f.requests.map(input => input.action), invalidate ? ['status'] : ['status', 'status']);
    if (!invalidate) assert.equal(f.read().state.kind, 'ended');
  }
});

test('queued foreground status reuses catalog evidence only for the same subject and prices', async t => {
  for (const updated of [offered, { ...offered, subject: other }, { ...offered, prices: { ...usd, annual: 5999 } }]) {
    let reply;
    const f = await setup(t, 'apple', [() => new Promise(resolve => { reply = resolve; }), updated]);
    f.refresh();
    reply(offered);
    await tick();
    assert.deepEqual(f.requests.map(input => input.action), ['status', 'status']);
    assert.deepEqual(f.actions, [['verify', subject]]);
    assert.equal(f.read().state.kind, updated === offered ? 'available' : 'unavailable');
    assert.equal(typeof f.read().restore, 'function');
  }
});
