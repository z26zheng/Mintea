import assert from 'node:assert/strict';
import type Stripe from 'npm:stripe@23.4.0';

import { stripeClosureAdapter, type StripeClosureInput } from './stripeClosure.ts';
import { metadataFor } from './stripeEvidence.ts';

const subject = 'a1111111-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const checkoutId = 'b2222222-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const otherSubject = 'c3333333-cccc-4ccc-cccc-cccccccccccc';
const originalSession = 'cs_live_closure_fixture';
const originalSubscription = 'sub_closure_fixture';
const originalCustomer = 'cus_closure_fixture';
const binding = { subject, checkoutId, cadence: 'monthly' } as const;
const checkoutInput = { ...binding, sessionId: originalSession };
const subscriptionInput = { ...binding, subscriptionId: originalSubscription };
const review = { kind: 'review' };
const checkoutClosed = { kind: 'confirmed', target: 'checkout' };
const subscriptionClosed = { kind: 'confirmed', target: 'subscription' };
const expireCall = ['expire', originalSession, {}, { idempotencyKey: 'mintea-withdrawal:' + checkoutId }];
const cancelCall = ['cancel', originalSubscription, { invoice_now: false, prorate: false }];

function fixture() {
  const session = {
    id: originalSession,
    mode: 'subscription',
    status: 'open',
    livemode: true,
    metadata: metadataFor(binding),
    client_reference_id: checkoutId,
    recovered_from: null as string | null,
    created: 1_800_001_000,
    expires_at: 1_800_004_600,
    subscription: null as string | null,
    customer: null as string | null,
  };
  const subscription = {
    id: originalSubscription,
    livemode: true,
    test_clock: null as string | null,
    metadata: metadataFor(binding),
    start_date: 1_800_001_120,
    status: 'active',
    customer: originalCustomer,
    // A withdrawn subscription does not need to keep the launch SKU or price.
    items: { data: [{ quantity: 3, price: { id: 'price_changed_fixture', unit_amount: 1500 } }] },
  };
  function attach() {
    session.status = 'complete';
    session.subscription = originalSubscription;
    session.customer = originalCustomer;
  }

  const calls: Array<readonly unknown[]> = [];
  let list = () => ({ has_more: false, data: [session] });
  let readCheckout = () => session;
  let readSubscription = () => subscription;
  let expire: () => typeof session | void = () => {
    session.status = 'expired';
  };
  let cancel: () => typeof subscription | void = () => {
    subscription.status = 'canceled';
  };
  const client = {
    checkout: {
      sessions: {
        list: (filter: Stripe.Checkout.SessionListParams) => {
          calls.push(['list sessions', filter]);
          return Promise.resolve(structuredClone(list()));
        },
        retrieve: (id: string) => {
          calls.push(['read session', id]);
          return Promise.resolve(structuredClone(readCheckout()));
        },
        expire: (
          id: string,
          params: Stripe.Checkout.SessionExpireParams,
          options: Stripe.RequestOptions,
        ) => {
          calls.push(['expire', id, params, options]);
          return Promise.resolve(structuredClone(expire() ?? session));
        },
      },
    },
    subscriptions: {
      retrieve: (id: string) => {
        calls.push(['read subscription', id]);
        return Promise.resolve(structuredClone(readSubscription()));
      },
      cancel: (id: string, params: Stripe.SubscriptionCancelParams) => {
        calls.push(['cancel', id, params]);
        return Promise.resolve(structuredClone(cancel() ?? subscription));
      },
    },
  };
  const adapter = stripeClosureAdapter(
    (name) => name === 'MINTEA_STRIPE_SECRET_KEY' ? 'sk_live_local_closure_fixture' : undefined,
    { client: client as unknown as Stripe },
  );
  assert.ok(adapter);
  return {
    attach,
    calls,
    session,
    subscription,
    close: (input: StripeClosureInput = checkoutInput) => adapter.close(input),
    writes: () => calls.filter(([name]) => name === 'expire' || name === 'cancel'),
    list: (fake: typeof list) => {
      list = fake;
    },
    readCheckout: (fake: typeof readCheckout) => {
      readCheckout = fake;
    },
    readSubscription: (fake: typeof readSubscription) => {
      readSubscription = fake;
    },
    expire: (fake: typeof expire) => {
      expire = fake;
    },
    cancel: (fake: typeof cancel) => {
      cancel = fake;
    },
  };
}

Deno.test('closure is unavailable without a live Stripe credential', () => {
  for (const key of [undefined, 'pk_live_fixture', 'sk_test_fixture']) {
    assert.equal(stripeClosureAdapter(() => key), null);
  }
});

Deno.test('expires one exact open checkout and verifies terminal state even if the mutation reply is lost', async () => {
  const view = fixture();
  view.expire(() => {
    view.session.status = 'expired';
    throw new Error('fictional lost reply');
  });
  assert.deepEqual(await view.close(), checkoutClosed);
  assert.deepEqual(view.calls, [
    ['read session', originalSession],
    ['read session', originalSession],
    expireCall,
    ['read session', originalSession],
  ]);
  assert.deepEqual(await view.close(), checkoutClosed);
  assert.equal(view.writes().length, 1, 'a replay only checks the existing expired session');
});

Deno.test('the expiry response cannot confirm closure while the fresh read is still open or unavailable', async () => {
  for (const disappears of [false, true]) {
    const view = fixture();
    view.expire(() => {
      if (disappears) {
        view.readCheckout(() => {
          throw new Error('fictional resource missing');
        });
      }
      return { ...view.session, status: 'expired' };
    });
    assert.deepEqual(await view.close(), review);
    assert.equal(view.writes().length, 1);
  }
});

Deno.test('malformed, cross-subject, test-mode, or customer-mismatched checkouts never mutate', async () => {
  for (
    const damage of [
      (view: ReturnType<typeof fixture>) => {
        view.session.mode = 'payment';
      },
      (view: ReturnType<typeof fixture>) => {
        view.session.livemode = false;
      },
      (view: ReturnType<typeof fixture>) => {
        view.session.metadata.mintea_subject = otherSubject;
      },
      (view: ReturnType<typeof fixture>) => {
        view.session.metadata.mintea_checkout = otherSubject;
      },
      (view: ReturnType<typeof fixture>) => {
        view.session.metadata.mintea_cadence = 'annual';
      },
      (view: ReturnType<typeof fixture>) => {
        view.session.client_reference_id = otherSubject;
      },
      (view: ReturnType<typeof fixture>) => {
        view.session.recovered_from = 'cs_live_different_fixture';
      },
      (view: ReturnType<typeof fixture>) => {
        view.session.subscription = originalSubscription;
      },
    ]
  ) {
    const view = fixture();
    damage(view);
    assert.deepEqual(await view.close(), review);
    assert.deepEqual(view.writes(), []);
  }
  const opted = fixture();
  assert.deepEqual(await opted.close({ ...checkoutInput, customerId: 'cus_other_fixture' }), review);
  assert.deepEqual(await opted.close({ ...checkoutInput, subscriptionId: 'sub_' }), review);
  assert.deepEqual(await opted.close(binding), review);
  assert.deepEqual(opted.writes(), []);
});

Deno.test('cancels only the exact prior subscription without proration or a final invoice despite price drift', async () => {
  const view = fixture();
  view.attach();
  view.cancel(() => {
    view.subscription.status = 'canceled';
    throw new Error('fictional lost cancellation reply');
  });
  assert.deepEqual(await view.close(subscriptionInput), subscriptionClosed);
  assert.deepEqual(view.writes(), [cancelCall]);
  assert.deepEqual(view.calls.find(([name]) => name === 'list sessions'), [
    'list sessions',
    { subscription: originalSubscription, limit: 2 },
  ]);
  assert.ok(view.calls.slice(-2).some(([name, id]) => name === 'read subscription' && id === originalSubscription));
  assert.ok(view.calls.slice(-2).some(([name, id]) => name === 'read session' && id === originalSession));
  assert.deepEqual(
    await view.close({ ...subscriptionInput, sessionId: originalSession, customerId: originalCustomer }),
    subscriptionClosed,
  );
  assert.equal(view.writes().length, 1);
  view.subscription.status = 'incomplete_expired';
  assert.deepEqual(await view.close(subscriptionInput), subscriptionClosed);
  assert.equal(view.writes().length, 1);
});

Deno.test('a cancellation reply alone, a missing subscription, or a still unpaid subscription cannot close the queue', async () => {
  for (const finalState of ['active', 'unpaid', 'missing', 'changed customer']) {
    const view = fixture();
    view.attach();
    view.cancel(() => {
      if (finalState === 'missing') {
        view.readSubscription(() => {
          throw new Error('fictional resource missing');
        });
      } else if (finalState === 'changed customer') {
        view.subscription.status = 'canceled';
        view.subscription.customer = 'cus_other_fixture';
        view.session.customer = 'cus_other_fixture';
      } else view.subscription.status = finalState;
      return { ...view.subscription, status: 'canceled' };
    });
    assert.deepEqual(await view.close(subscriptionInput), review);
    assert.deepEqual(view.writes(), [cancelCall]);
  }
});

Deno.test('ambiguous original sessions and changes in the checked customer prevent cancellation', async () => {
  for (
    const scenario of [
      'two originals',
      'truncated',
      'source mismatch',
      'customer mismatch',
      'changed customer',
      'test clock',
      'different prior reference',
    ]
  ) {
    const view = fixture();
    view.attach();
    let input: StripeClosureInput = subscriptionInput;
    if (scenario === 'two originals') {
      view.list(() => ({ has_more: false, data: [view.session, { ...view.session, id: 'cs_live_other_fixture' }] }));
    } else if (scenario === 'truncated') {
      view.list(() => ({ has_more: true, data: [view.session] }));
    } else if (scenario === 'source mismatch') {
      view.subscription.metadata.mintea_subject = otherSubject;
    } else if (scenario === 'customer mismatch') {
      view.session.customer = 'cus_other_fixture';
    } else if (scenario === 'changed customer') {
      let reads = 0;
      view.readSubscription(() =>
        ++reads === 1 ? view.subscription : { ...view.subscription, customer: 'cus_other_fixture' }
      );
    } else if (scenario === 'test clock') {
      view.subscription.test_clock = 'clock_fixture';
    } else {
      input = { ...input, sessionId: 'cs_live_different_fixture', customerId: originalCustomer };
    }
    assert.deepEqual(await view.close(input), review, scenario);
    assert.deepEqual(view.writes(), [], scenario);
  }
});

Deno.test('the exact known checkout can finish while expiring and closes only its newly verified subscription', async () => {
  const view = fixture();
  view.expire(() => {
    view.attach();
    throw new Error('fictional session completed during the expire call');
  });
  assert.deepEqual(await view.close(), subscriptionClosed);
  assert.deepEqual(view.writes(), [expireCall, cancelCall]);
  assert.deepEqual(await view.close(), subscriptionClosed);
  assert.equal(view.writes().length, 2);
});

Deno.test('a completion race with an invalid subscription/customer binding goes to review', async () => {
  const view = fixture();
  view.expire(() => {
    view.attach();
    view.subscription.customer = 'cus_other_fixture';
    throw new Error('fictional session completed during the expire call');
  });
  assert.deepEqual(await view.close(), review);
  assert.deepEqual(view.writes(), [expireCall]);
});
