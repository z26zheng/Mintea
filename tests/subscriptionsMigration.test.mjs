// P12.1: household entitlement, grandfathering, and join-time seat limits.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');

const ids = {
  alice: '41000000-0000-4000-8000-000000000001',
  bob: '41000000-0000-4000-8000-000000000002',
  carol: '41000000-0000-4000-8000-000000000003',
};

async function applyMigrations(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    grant usage on schema auth to anon, authenticated;

    create table auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb not null default '{}'::jsonb
    );

    create function auth.uid()
    returns uuid
    language sql
    stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

    alter default privileges in schema public
      grant all on tables to anon, authenticated;
    alter default privileges in schema public
      grant all on sequences to anon, authenticated;
  `);

  const names = (await readdir(MIGRATIONS))
    .filter((name) => name.endsWith('.sql'))
    .sort();

  for (const name of names) {
    let sql = await readFile(join(MIGRATIONS, name), 'utf8');

    if (name === '20260727000100_initial_schema.sql') {
      sql = sql
        .replace(/create extension if not exists pgcrypto;\s*/g, '')
        .replace(/create extension if not exists pg_trgm;\s*/g, '')
        .replace(
          /create index transactions_description_trgm_idx[\s\S]*?;\s*/g,
          '',
        );
    }

    await db.exec(sql);
  }
}

async function asUser(db, userId, fn) {
  await db.exec(
    `set request.jwt.claim.sub = '${userId}'; set role authenticated;`,
  );
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; reset request.jwt.claim.sub;`);
  }
}

async function withDb(run) {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await db.exec(`
      insert into auth.users (id, email) values
        ('${ids.alice}', 'alice@example.com'),
        ('${ids.bob}', 'bob@example.com'),
        ('${ids.carol}', 'carol@example.com');
    `);

    const { rows } = await db.query(
      `select user_id, household_id
         from household_members
        where user_id in ($1, $2, $3)
        order by user_id`,
      [ids.alice, ids.bob, ids.carol],
    );
    const households = Object.fromEntries(
      rows.map((row) => [row.user_id, row.household_id]),
    );

    await run(db, households);
  } finally {
    await db.close();
  }
}

async function applyRevenueCatEvent(
  db,
  {
    id,
    type = 'INITIAL_PURCHASE',
    userId = ids.alice,
    productId = 'com.mintea.app.premium.monthly',
    entitlementIds = ['premium'],
    store = 'app_store',
    environment = 'sandbox',
    customerId = 'customer-alice',
    subscriptionId = 'subscription-1',
    periodType = 'NORMAL',
    periodStart = '2030-01-01T00:00:00.000Z',
    periodEnd = '2030-02-01T00:00:00.000Z',
    eventAt = '2030-01-01T00:00:00.000Z',
    cancelReason = null,
    expirationReason = null,
    payload = { event: { id, type } },
  },
) {
  const { rows } = await db.query(
    `select * from apply_revenuecat_event(
       $1::text, $2::text, $3::uuid, $4::text, $5::text[], $6::text,
       $7::text, $8::text, $9::text, $10::text, $11::timestamptz,
       $12::timestamptz, $13::timestamptz, $14::text, $15::text, $16::jsonb
     )`,
    [
      id,
      type,
      userId,
      productId,
      entitlementIds,
      store,
      environment,
      customerId,
      subscriptionId,
      periodType,
      periodStart,
      periodEnd,
      eventAt,
      cancelReason,
      expirationReason,
      JSON.stringify(payload),
    ],
  );
  return rows[0];
}

async function applyStripeEvent(
  db,
  {
    id,
    type = 'customer.subscription.created',
    userId = ids.alice,
    customerId = 'cus-alice',
    subscriptionId = 'stripe-subscription-1',
    productId = 'price_monthly',
    stripeStatus = 'active',
    periodStart = '2030-01-01T00:00:00.000Z',
    periodEnd = '2030-02-01T00:00:00.000Z',
    cancelAtPeriodEnd = false,
    eventAt = '2030-01-01T00:00:00.000Z',
    payload = { id, type },
  },
) {
  const { rows } = await db.query(
    `select * from apply_stripe_event(
       $1::text, $2::text, $3::uuid, $4::text, $5::text, $6::text,
       $7::text, $8::timestamptz, $9::timestamptz, $10::boolean,
       $11::timestamptz, $12::jsonb
     )`,
    [
      id,
      type,
      userId,
      customerId,
      subscriptionId,
      productId,
      stripeStatus,
      periodStart,
      periodEnd,
      cancelAtPeriodEnd,
      eventAt,
      JSON.stringify(payload),
    ],
  );
  return rows[0];
}

test('plans are seeded at the chosen prices with unlimited seats', async () => {
  await withDb(async (db) => {
    const { rows } = await db.query(
      `select identifier, billing_period, price_cents, currency, seat_limit
         from subscription_plans
        order by identifier`,
    );

    assert.deepEqual(rows, [
      {
        identifier: 'premium_annual',
        billing_period: 'annual',
        price_cents: 5000,
        currency: 'USD',
        seat_limit: null,
      },
      {
        identifier: 'premium_monthly',
        billing_period: 'monthly',
        price_cents: 700,
        currency: 'USD',
        seat_limit: null,
      },
    ]);
  });
});
test('new households start free while pre-cutover households are grandfathered indefinitely', async () => {
  await withDb(async (db, households) => {
    const { rows: settings } = await db.query(
      `select billing_cutover_at from subscription_settings where id = true`,
    );
    const cutover = settings[0].billing_cutover_at;
    const oldHousehold = '51000000-0000-4000-8000-000000000001';

    await db.query(
      `insert into households (id, name, created_at)
       values ($1, 'Grandfathered family', $2::timestamptz - interval '1 second')`,
      [oldHousehold, cutover],
    );

    const { rows: oldEntitlement } = await db.query(
      `select household_id, status, source, plan_id, period_end
         from household_entitlements
        where household_id = $1`,
      [oldHousehold],
    );
    assert.deepEqual(oldEntitlement, [{
      household_id: oldHousehold,
      status: 'active',
      source: 'grandfathered',
      plan_id: null,
      period_end: null,
    }]);

    const { rows: newEntitlement } = await db.query(
      `select status, source, plan_id, period_end
         from household_entitlements
        where household_id = $1`,
      [households[ids.alice]],
    );
    assert.deepEqual(newEntitlement, [{
      status: 'free',
      source: 'system',
      plan_id: null,
      period_end: null,
    }]);

    // Simulate the existing household being a pre-cutover household and prove
    // that the single server-side helper is the authorization predicate.
    await db.query(
      `update household_entitlements
          set status = 'active', source = 'grandfathered'
        where household_id = $1`,
      [households[ids.alice]],
    );

    const { rows: entitled } = await asUser(db, ids.alice, () =>
      db.query(`select * from current_entitled_household_ids()`),
    );
    assert.deepEqual(entitled, [{ current_entitled_household_ids: households[ids.alice] }]);

    await db.query(
      `update household_entitlements
          set status = 'active', period_end = now() - interval '1 second'
        where household_id = $1`,
      [households[ids.alice]],
    );
    const { rows: expired } = await asUser(db, ids.alice, () =>
      db.query(`select * from current_entitled_household_ids()`),
    );
    assert.deepEqual(expired, []);
  });
});

test('free, lapsed, and refunded households are not entitled while active grace states are', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];

    for (const status of ['free', 'lapsed', 'refunded']) {
      await db.query(
        `update household_entitlements
            set status = $1, source = 'manual', period_start = now(), period_end = now() + interval '1 day'
          where household_id = $2`,
        [status, householdId],
      );
      const { rows } = await asUser(db, ids.alice, () =>
        db.query(`select * from current_entitled_household_ids()`),
      );
      assert.deepEqual(rows, [], `status ${status} must not be entitled`);
    }

    for (const status of ['trialing', 'active', 'cancelling', 'past_due']) {
      await db.query(
        `update household_entitlements
            set status = $1, source = 'manual', period_start = now(), period_end = now() + interval '1 day'
          where household_id = $2`,
        [status, householdId],
      );
      const { rows } = await asUser(db, ids.alice, () =>
        db.query(`select * from current_entitled_household_ids()`),
      );
      assert.deepEqual(rows, [{ current_entitled_household_ids: householdId }],
        `status ${status} must be entitled during its period`);
    }
  });
});

test('seat limits block only the next invitation or acceptance and evict nobody', async () => {
  await withDb(async (db, households) => {
    const targetHousehold = households[ids.alice];

    const { rows: created } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );
    await asUser(db, ids.bob, () =>
      db.query(`select * from accept_family_invitation($1)`, [created[0].token]),
    );

    // Create the next invitation while unlimited, then lower the override.
    // This proves acceptance has its own transition check as well.
    const { rows: nextInvite } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('carol@example.com')`),
    );

    await db.query(
      `update household_entitlements
          set seat_limit_override = 1
        where household_id = $1`,
      [targetHousehold],
    );

    const { rows: membersBefore } = await db.query(
      `select count(*)::integer as count
         from household_members
        where household_id = $1`,
      [targetHousehold],
    );
    assert.deepEqual(membersBefore, [{ count: 2 }]);

    await assert.rejects(
      asUser(db, ids.alice, () =>
        db.query(`select * from create_family_invitation('new@example.com')`),
      ),
      /reached its member limit/i,
    );

    await assert.rejects(
      asUser(db, ids.carol, () =>
        db.query(`select * from accept_family_invitation($1)`, [nextInvite[0].token]),
      ),
      /reached its member limit/i,
    );

    const { rows: membersAfter } = await db.query(
      `select count(*)::integer as count
         from household_members
        where household_id = $1`,
      [targetHousehold],
    );
    assert.deepEqual(membersAfter, [{ count: 2 }]);
  });
});

test('authenticated clients can read entitlements but cannot write them', async () => {
  await withDb(async (db, households) => {
    await asUser(db, ids.alice, async () => {
      const { rows } = await db.query(
        `select household_id from household_entitlements where household_id = $1`,
        [households[ids.alice]],
      );
      assert.deepEqual(rows, [{ household_id: households[ids.alice] }]);

      await assert.rejects(
        db.query(
          `update household_entitlements
              set status = 'active'
            where household_id = $1`,
          [households[ids.alice]],
        ),
        /permission denied|new row violates row-level security/i,
      );
    });
  });
});

test('RevenueCat events apply only to the household environment and mapped entitlement', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];

    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    const applied = await applyRevenueCatEvent(db, { id: 'rc-event-1' });
    assert.deepEqual(applied, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'active',
    });

    const { rows: entitlement } = await db.query(
      `select status, source, provider, provider_subscription_id,
              provider_product_id
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(entitlement, [{
      status: 'active',
      source: 'revenuecat',
      provider: 'revenuecat',
      provider_subscription_id: 'subscription-1',
      provider_product_id: 'com.mintea.app.premium.monthly',
    }]);

    const { rows: entitled } = await asUser(db, ids.alice, () =>
      db.query(`select * from current_entitled_household_ids()`),
    );
    assert.deepEqual(entitled, [{ current_entitled_household_ids: householdId }]);

    const wrongEnvironment = await applyRevenueCatEvent(db, {
      id: 'rc-event-wrong-environment',
      subscriptionId: 'subscription-wrong-environment',
      environment: 'production',
    });
    assert.deepEqual(wrongEnvironment, {
      result: 'ignored',
      household_id: householdId,
      entitlement_status: null,
    });

    const unknownProduct = await applyRevenueCatEvent(db, {
      id: 'rc-event-unknown-product',
      productId: 'com.mintea.app.premium.unknown',
      subscriptionId: 'subscription-unknown-product',
    });
    assert.deepEqual(unknownProduct, {
      result: 'ignored',
      household_id: householdId,
      entitlement_status: null,
    });
  });
});

test('RevenueCat event ids are idempotent and older events cannot undo a newer state', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    await applyRevenueCatEvent(db, {
      id: 'rc-newer-renewal',
      type: 'RENEWAL',
      eventAt: '2030-02-01T00:00:00.000Z',
      periodStart: '2030-02-01T00:00:00.000Z',
      periodEnd: '2030-03-01T00:00:00.000Z',
    });

    const stale = await applyRevenueCatEvent(db, {
      id: 'rc-older-cancellation',
      type: 'CANCELLATION',
      eventAt: '2030-01-15T00:00:00.000Z',
      periodEnd: '2030-02-01T00:00:00.000Z',
    });
    assert.deepEqual(stale, {
      result: 'stale',
      household_id: householdId,
      entitlement_status: 'active',
    });

    const duplicate = await applyRevenueCatEvent(db, {
      id: 'rc-newer-renewal',
      type: 'EXPIRATION',
      eventAt: '2030-03-01T00:00:00.000Z',
      periodEnd: '2030-03-01T00:00:00.000Z',
    });
    assert.deepEqual(duplicate, {
      result: 'duplicate',
      household_id: householdId,
      entitlement_status: 'active',
    });

    const { rows } = await db.query(
      `select status,
              to_char(period_end at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as period_end,
              provider_event_id
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(rows, [{
      status: 'active',
      period_end: '2030-03-01 00:00:00',
      provider_event_id: 'rc-newer-renewal',
    }]);
  });
});

test('a second live subscription survives the first subscription expiring or being refunded', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    await applyRevenueCatEvent(db, {
      id: 'rc-subscription-one-start',
      subscriptionId: 'subscription-one',
      periodEnd: '2030-02-01T00:00:00.000Z',
    });
    await applyRevenueCatEvent(db, {
      id: 'rc-subscription-two-start',
      subscriptionId: 'subscription-two',
      periodEnd: '2030-03-01T00:00:00.000Z',
      eventAt: '2030-01-02T00:00:00.000Z',
    });

    await applyRevenueCatEvent(db, {
      id: 'rc-subscription-one-expired',
      type: 'EXPIRATION',
      subscriptionId: 'subscription-one',
      periodEnd: '2030-02-01T00:00:00.000Z',
      eventAt: '2030-02-01T00:00:00.000Z',
    });

    let { rows } = await db.query(
      `select status, provider_subscription_id
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(rows, [{
      status: 'active',
      provider_subscription_id: 'subscription-two',
    }]);

    const refunded = await applyRevenueCatEvent(db, {
      id: 'rc-subscription-two-refunded',
      type: 'REFUND',
      subscriptionId: 'subscription-two',
      eventAt: '2030-02-02T00:00:00.000Z',
      periodEnd: '2030-03-01T00:00:00.000Z',
    });
    assert.deepEqual(refunded, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'refunded',
    });

    ({ rows } = await db.query(
      `select status from household_entitlements where household_id = $1`,
      [householdId],
    ));
    assert.deepEqual(rows, [{ status: 'refunded' }]);
  });
});

test('provider refunds cannot revoke an indefinite grandfathered entitlement', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );
    await db.query(
      `update household_entitlements
          set status = 'active', source = 'grandfathered'
        where household_id = $1`,
      [householdId],
    );

    const result = await applyRevenueCatEvent(db, {
      id: 'rc-grandfathered-refund',
      type: 'REFUND',
      subscriptionId: 'grandfathered-subscription',
    });
    assert.deepEqual(result, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'active',
    });

    const { rows } = await db.query(
      `select status, source, period_end
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(rows, [{
      status: 'active',
      source: 'grandfathered',
      period_end: null,
    }]);
  });
});

test('Stripe web billing maps checkout prices, records provider state, and is idempotent', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    const { rows: mapped } = await db.query(
      `select * from configure_stripe_price_mapping('premium_monthly', 'price_monthly')`,
    );
    assert.equal(mapped[0].product_identifier, 'price_monthly');

    const started = await applyStripeEvent(db, {
      id: 'stripe-subscription-started',
      payload: {
        id: 'stripe-subscription-started',
        type: 'customer.subscription.created',
        data: { object: { metadata: { household_id: householdId } } },
      },
    });
    assert.deepEqual(started, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'active',
    });

    const duplicate = await applyStripeEvent(db, {
      id: 'stripe-subscription-started',
      type: 'customer.subscription.deleted',
      stripeStatus: 'canceled',
    });
    assert.deepEqual(duplicate, {
      result: 'duplicate',
      household_id: householdId,
      entitlement_status: 'active',
    });

    const billingIssue = await applyStripeEvent(db, {
      id: 'stripe-invoice-failed',
      type: 'invoice.payment_failed',
      userId: null,
      productId: null,
      stripeStatus: null,
      eventAt: '2030-01-02T00:00:00.000Z',
      periodStart: null,
      periodEnd: null,
    });
    assert.deepEqual(billingIssue, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'past_due',
    });

    const { rows: pastDue } = await db.query(
      `select status, source
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(pastDue, [{ status: 'past_due', source: 'stripe' }]);

    const paid = await applyStripeEvent(db, {
      id: 'stripe-invoice-paid',
      type: 'invoice.paid',
      userId: null,
      productId: null,
      stripeStatus: null,
      eventAt: '2030-01-03T00:00:00.000Z',
      periodStart: null,
      periodEnd: null,
    });
    assert.deepEqual(paid, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'active',
    });
  });
});

test('Stripe subscription updates change plans and carry cancellation through the entitlement', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `select configure_stripe_price_mapping('premium_monthly', 'price_monthly')`,
    );
    await db.query(
      `select configure_stripe_price_mapping('premium_annual', 'price_annual')`,
    );
    await applyStripeEvent(db, { id: 'stripe-plan-start' });

    const changed = await applyStripeEvent(db, {
      id: 'stripe-plan-change',
      type: 'customer.subscription.updated',
      productId: 'price_annual',
      eventAt: '2030-01-15T00:00:00.000Z',
      periodEnd: '2031-01-15T00:00:00.000Z',
    });
    assert.equal(changed.entitlement_status, 'active');

    const { rows: annual } = await db.query(
      `select plan.identifier, entitlement.status
         from household_entitlements as entitlement
         join subscription_plans as plan on plan.id = entitlement.plan_id
        where entitlement.household_id = $1`,
      [householdId],
    );
    assert.deepEqual(annual, [{ identifier: 'premium_annual', status: 'active' }]);

    const cancelled = await applyStripeEvent(db, {
      id: 'stripe-cancel-at-period-end',
      type: 'customer.subscription.updated',
      productId: null,
      cancelAtPeriodEnd: true,
      eventAt: '2030-01-16T00:00:00.000Z',
    });
    assert.equal(cancelled.entitlement_status, 'cancelling');

    const lapsed = await applyStripeEvent(db, {
      id: 'stripe-subscription-ended',
      type: 'customer.subscription.deleted',
      productId: null,
      stripeStatus: 'canceled',
      eventAt: '2031-01-16T00:00:00.000Z',
      periodEnd: '2031-01-15T00:00:00.000Z',
    });
    assert.equal(lapsed.entitlement_status, 'lapsed');
  });
});

test('a RevenueCat event cannot revoke a longer-lived Stripe entitlement', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );
    await db.query(
      `select configure_stripe_price_mapping('premium_monthly', 'price_monthly')`,
    );

    await applyStripeEvent(db, {
      id: 'stripe-longer-lived',
      periodEnd: '2030-04-01T00:00:00.000Z',
    });
    await applyRevenueCatEvent(db, {
      id: 'revenuecat-shorter-lived',
      periodEnd: '2030-02-01T00:00:00.000Z',
    });

    const { rows } = await db.query(
      `select source, provider, provider_subscription_id, status
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(rows, [{
      source: 'stripe',
      provider: 'stripe',
      provider_subscription_id: 'stripe-subscription-1',
      status: 'active',
    }]);
  });
});
