import assert from 'node:assert/strict';
import { HttpError } from '../_shared/http.ts';
import { billingAction } from './actions.ts';
import type { BillingDatabase } from './repository.ts';
import type { StripeAdapter } from './stripe.ts';

const household = '584a122a-4918-4bf8-82e4-2d17e91cc0dc';
const subject = '95db645f-9a3a-427b-a703-1301a54d1d31';
const checkoutId = 'a295632a-c003-4489-91fc-3da72efda13e';
const restoreId = 'ace73710-8190-4832-94dc-2a0d21629ebf';
const other = 'e9c4b051-6d96-495a-9e09-ff4fc013c2c9';
const expiresAt = '2099-02-02T02:02:02.000Z';

Deno.test('the release holds all new sales and Stripe continuation with legacy funding and flags enabled', async () => {
  const fail = () => assert.fail('The sales hold must not reserve a purchase or contact its provider.');
  const stripe = { verifyPrices: fail, checkout: fail, resume: fail } as unknown as StripeAdapter;
  let waiting = false;
  const reads: string[] = [];
  const send = (action: 'status' | 'checkout' | 'resume', source: string) =>
    billingAction(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({
        action, source, householdId: household,
        ...(action === 'checkout' ? { cadence: 'monthly', confirmed: true } : {}),
        ...(action === 'resume' ? { confirmed: true } : {}),
      }),
    }), {
      scope: { p_household_id: household, p_user_id: subject, p_session_id: other, p_aal: 'aal1' },
      stripe, get: name => name === 'MINTEA_CONNECT_COST_MODEL' ? 'a'.repeat(64) : 'true',
      stores: { available: () => true, verify: fail },
      db: {
        check: fail,
        one: <T>(name: Parameters<BillingDatabase['one']>[0]) => {
          reads.push(name);
          const saved = {
            read_connect_billing: {
              status: waiting ? 'checkout_pending' : 'free', checkout_available: true, coverage_ends_at: null,
            },
            read_connect_pending_checkout: {
              can_resume: true, stripe_session: 'fixture-open-session', billing_subject: subject,
              source: 'stripe', cadence: 'annual', expires_at: expiresAt,
            },
            read_connect_billing_owner: { billing_subject: subject },
          };
          assert.ok(name in saved);
          return Promise.resolve(saved[name as keyof typeof saved] as T);
        },
      },
    });
  for (const source of ['stripe', 'apple', 'google']) {
    const before = reads.length;
    const checkout = await send('checkout', source);
    assert.equal(checkout.status, 503);
    assert.equal(checkout.headers.get('Cache-Control'), 'private, no-store');
    assert.match((await checkout.json()).error, /Connect purchases are paused/);
    assert.equal(reads.length, before);
    const status = await (await send('status', source)).json();
    assert.equal(status.available, false);
    assert.equal(status.canResume, false);
    assert.equal(status.canRestore, source !== 'stripe');
    assert.equal(status.prices, undefined);
    assert.equal(status.subject, undefined);
  }
  waiting = true;
  const before = reads.length;
  assert.equal((await send('resume', 'stripe')).status, 503);
  assert.equal(reads.length, before);
  const pending = await (await send('status', 'stripe')).json();
  assert.equal(pending.status, 'checkout_pending');
  assert.equal(pending.canResume, false);
  assert.equal(pending.term, 'annual');
});

for (const store of ['apple', 'google'] as const) {
  Deno.test(store + ' advertises and grants restore only for the exact pending payer and store', async () => {
    let pendingOwner = true;
    let accountSubject = subject;
    let beginRestore = 0;
    const db: BillingDatabase = {
      one: <T>(name: Parameters<BillingDatabase['one']>[0], args: Parameters<BillingDatabase['one']>[1]) => {
        assert.equal(args.p_household_id, household);
        assert.equal(args.p_user_id, subject);
        const responses = {
          read_connect_billing: {
            status: 'checkout_pending', checkout_available: false, is_billing_owner: false, coverage_ends_at: null,
          },
          read_connect_pending_checkout: pendingOwner ? {
            billing_subject: subject, checkout_id: checkoutId, source: store, cadence: 'monthly', can_resume: false,
            expires_at: '2021-02-02T02:02:02.000Z',
          } : null,
          read_connect_billing_owner: { billing_subject: accountSubject, source_reference: null },
          begin_connect_restore: { billing_subject: subject, restore_id: restoreId, expires_at: expiresAt },
        };
        if (name === 'begin_connect_restore') {
          assert.equal(args.p_source, store);
          beginRestore++;
        }
        assert.ok(name in responses, name);
        return Promise.resolve(responses[name as keyof typeof responses] as T | null);
      },
      check: (name) => {
        assert.equal(name, 'reserve_connect_billing_request');
        return Promise.resolve(true);
      },
    };
    const send = (action: string, source: string = store, householdId = household) =>
      billingAction(new Request('http://localhost', {
        method: 'POST', body: JSON.stringify({ action, source, householdId }),
      }), {
        scope: { p_household_id: household, p_user_id: subject, p_session_id: other, p_aal: 'aal1' },
        db, stripe: null, get: () => undefined,
        stores: { available: () => true, verify: () => Promise.resolve(null) },
      }).then(response => response.json());
    const check = (code: number) => (error: unknown) => error instanceof HttpError && error.status === code;

    const waiting = await send('status');
    assert.equal(waiting.status, 'checkout_pending');
    assert.equal(waiting.isBillingOwner, true);
    assert.equal(waiting.source, store);
    assert.equal(waiting.canRestore, true);
    assert.equal(waiting.canResume, false);
    assert.equal(waiting.available, false);
    assert.equal(waiting.subject, undefined);
    assert.deepEqual(await send('restore'), { subject, restoreId, expiresAt });

    const otherStore = store === 'apple' ? 'google' : 'apple';
    assert.equal((await send('status', otherStore)).canRestore, false);
    await assert.rejects(send('restore', otherStore), check(409));
    await assert.rejects(send('restore', 'stripe'), check(409));
    await assert.rejects(send('restore', store, other), check(400));

    pendingOwner = false;
    const family = await send('status');
    assert.equal(family.canRestore, false);
    assert.equal(family.source, null);
    assert.equal(family.subject, undefined);
    await assert.rejects(send('restore'), check(409));

    pendingOwner = true;
    accountSubject = other;
    assert.equal((await send('status')).canRestore, false);
    await assert.rejects(send('restore'), check(409));
    assert.equal(beginRestore, 1);
  });
}

Deno.test('paid status preserves the current term and only quotes a renewal amount for a Stripe purchase', async () => {
  for (const origin of ['stripe', 'apple', 'google']) {
    const response = await billingAction(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ action: 'status', source: 'stripe', householdId: household }),
    }), {
      scope: { p_household_id: household, p_user_id: subject, p_session_id: other, p_aal: 'aal1' },
      stripe: null,
      get: () => undefined,
      stores: { available: () => false, verify: () => assert.fail('Status reads the saved period') },
      db: {
        one: <T>(name: Parameters<BillingDatabase['one']>[0]) => {
          if (name === 'read_connect_balance_quota') return Promise.resolve(null);
          assert.equal(name, 'read_connect_billing');
          return Promise.resolve({
            status: 'active', checkout_available: false, is_billing_owner: true, purchase_source: origin,
            cadence: 'monthly', coverage_ends_at: expiresAt, provider_open: true,
          } as T);
        },
        check: () => assert.fail('Status does not authorize another payment'),
      },
    });
    const body = await response.json();
    assert.equal(body.source, origin);
    assert.equal(body.term, 'monthly');
    assert.equal(body.endsAt, expiresAt);
    assert.equal(body.renewalAmountCents, origin === 'stripe' ? 499 : undefined);
  }
});

Deno.test('checkout submits the configured model and stops when the transactional review no longer qualifies', async () => {
  const model = 'a'.repeat(64);
  const scope = { p_household_id: household, p_user_id: subject, p_session_id: other, p_aal: 'aal1' };
  let rechecked = false;
  const response = billingAction(new Request('http://localhost', {
    method: 'POST',
    body: JSON.stringify({ action: 'checkout', source: 'apple', householdId: household, cadence: 'annual', confirmed: true }),
  }), {
    scope, stripe: null, salesOpen: true,
    get: name => name === 'MINTEA_CONNECT_COST_MODEL' ? model : 'true',
    stores: { available: () => true, verify: () => assert.fail('Checkout never calls the verifier') },
    db: {
      one: <T>(name: Parameters<BillingDatabase['one']>[0], args: Parameters<BillingDatabase['one']>[1]) => {
        if (name === 'read_connect_billing') return Promise.resolve({ status: 'free', checkout_available: true } as T);
        assert.equal(name, 'begin_connect_checkout');
        assert.deepEqual(args, { ...scope, p_source: 'apple', p_cadence: 'annual', p_model: model });
        rechecked = true;
        return Promise.resolve(null);
      },
      check: (name, args) => {
        if (name === 'connect_sales_funded') assert.deepEqual(args, { ...scope, p_model: model });
        else assert.equal(name, 'reserve_connect_billing_request');
        return Promise.resolve(true);
      },
    },
  });
  await assert.rejects(response, (error: unknown) => error instanceof HttpError && error.status === 409);
  assert.equal(rechecked, true);
});
