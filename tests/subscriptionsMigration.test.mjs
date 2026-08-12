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
    ownershipType = null,
    payload = { event: { id, type } },
  },
) {
  const values = [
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
  ];
  const { rows } = ownershipType
    ? await db.query(
        `select * from apply_revenuecat_event(
           $1::text, $2::text, $3::uuid, $4::text, $5::text[], $6::text,
           $7::text, $8::text, $9::text, $10::text, $11::timestamptz,
           $12::timestamptz, $13::timestamptz, $14::text, $15::text,
           $16::text, $17::jsonb
         )`,
        [...values, ownershipType, JSON.stringify(payload)],
      )
    : await db.query(
        `select * from apply_revenuecat_event(
           $1::text, $2::text, $3::uuid, $4::text, $5::text[], $6::text,
           $7::text, $8::text, $9::text, $10::text, $11::timestamptz,
           $12::timestamptz, $13::timestamptz, $14::text, $15::text, $16::jsonb
         )`,
        [...values, JSON.stringify(payload)],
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
    // P12.4 credits the remaining paid time from the first subscription rather
    // than refunding/losing it when the second provider subscription is
    // refunded.
    assert.deepEqual(rows, [{ status: 'active' }]);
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

test('Apple Family Sharing grants the member entitlement without making them the payer', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    const result = await applyRevenueCatEvent(db, {
      id: 'rc-family-shared',
      store: 'app_store',
      ownershipType: 'family_shared',
      payload: {
        event: {
          id: 'rc-family-shared',
          type: 'INITIAL_PURCHASE',
          product_id: 'com.mintea.app.premium.monthly',
          ownership_type: 'FAMILY_SHARED',
        },
      },
    });
    assert.deepEqual(result, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'active',
    });

    const { rows } = await db.query(
      `select entitlement.provider_ownership,
              entitlement.billing_owner_user_id,
              subscription.ownership_type,
              subscription.billing_owner_user_id as provider_owner
         from household_entitlements as entitlement
         join subscription_provider_subscriptions as subscription
           on subscription.provider_subscription_id = entitlement.provider_subscription_id
        where entitlement.household_id = $1`,
      [householdId],
    );
    assert.deepEqual(rows, [{
      provider_ownership: 'family_shared',
      billing_owner_user_id: null,
      ownership_type: 'family_shared',
      provider_owner: null,
    }]);
  });
});

test('lifecycle settings govern grace access, retries, and the scheduler transition', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    const { rows: settings } = await db.query(
      `select grace_period_days, billing_retry_schedule_hours
         from subscription_lifecycle_settings
        where id = true`,
    );
    assert.deepEqual(settings, [{
      grace_period_days: 7,
      billing_retry_schedule_hours: [0, 24, 72, 120],
    }]);

    const billingIssue = await applyRevenueCatEvent(db, {
      id: 'rc-billing-issue',
      type: 'BILLING_ISSUE',
      periodEnd: null,
      eventAt: '2030-01-02T00:00:00.000Z',
    });
    assert.deepEqual(billingIssue, {
      result: 'applied',
      household_id: householdId,
      entitlement_status: 'past_due',
    });

    const { rows: grace } = await db.query(
      `select status, billing_retry_count,
              grace_period_started_at is not null as has_grace_start
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(grace, [{
      status: 'past_due',
      billing_retry_count: 1,
      has_grace_start: true,
    }]);

    const { rows: entitledDuringGrace } = await asUser(db, ids.alice, () =>
      db.query(`select * from current_entitled_household_ids()`),
    );
    assert.deepEqual(entitledDuringGrace, [
      { current_entitled_household_ids: householdId },
    ]);

    const { rows: billingNotifications } = await db.query(
      `select notification_kind, severity, title
         from notifications
        where household_id = $1
          and notification_kind = 'subscription-billing'`,
      [householdId],
    );
    assert.deepEqual(billingNotifications, [{
      notification_kind: 'subscription-billing',
      severity: 'warning',
      title: 'Payment needs attention',
    }]);

    await db.query(
      `update household_entitlements
          set grace_period_started_at = now() - interval '8 days'
        where household_id = $1`,
      [householdId],
    );

    const { rows: due } = await db.query(
      `select household_id, provider_subscription_id, retry_number
         from subscription_billing_retries_due()`,
    );
    assert.deepEqual(due, [{
      household_id: householdId,
      provider_subscription_id: 'subscription-1',
      retry_number: 2,
    }]);

    const changed = await db.query(`select advance_subscription_lifecycle() as changed`);
    assert.deepEqual(changed.rows, [{ changed: 1 }]);

    const { rows: lapsed } = await db.query(
      `select status from household_entitlements where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(lapsed, [{ status: 'lapsed' }]);
  });
});

test('overlapping live subscriptions credit the surviving entitlement instead of refunding the overlap', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    const now = Date.now();
    const start = new Date(now).toISOString();
    const firstEnd = new Date(now + 2 * 24 * 60 * 60 * 1000).toISOString();
    const secondEnd = new Date(now + 10 * 24 * 60 * 60 * 1000).toISOString();

    await applyRevenueCatEvent(db, {
      id: 'rc-credit-one-start',
      subscriptionId: 'credit-subscription-one',
      eventAt: start,
      periodStart: start,
      periodEnd: firstEnd,
    });
    await applyRevenueCatEvent(db, {
      id: 'rc-credit-two-start',
      subscriptionId: 'credit-subscription-two',
      eventAt: new Date(now + 1000).toISOString(),
      periodStart: start,
      periodEnd: secondEnd,
    });

    const { rows: credits } = await db.query(
      `select provider_subscription_id, credited_seconds > 0 as has_credit
         from subscription_reconciliation_credits`,
    );
    assert.deepEqual(credits, [{
      provider_subscription_id: 'credit-subscription-one',
      has_credit: true,
    }]);

    const { rows: extended } = await db.query(
      `select status, period_end > $2::timestamptz as is_extended
         from household_entitlements
        where household_id = $1`,
      [householdId, secondEnd],
    );
    assert.deepEqual(extended, [{ status: 'active', is_extended: true }]);

    await applyRevenueCatEvent(db, {
      id: 'rc-credit-two-expired',
      type: 'EXPIRATION',
      subscriptionId: 'credit-subscription-two',
      eventAt: new Date(now + 2000).toISOString(),
      periodStart: start,
      periodEnd: secondEnd,
    });
    await applyRevenueCatEvent(db, {
      id: 'rc-credit-one-expired',
      type: 'EXPIRATION',
      subscriptionId: 'credit-subscription-one',
      eventAt: new Date(now + 3000).toISOString(),
      periodStart: start,
      periodEnd: firstEnd,
    });

    const { rows: after } = await db.query(
      `select status, reconciliation_credit_seconds_applied > 0 as credit_applied
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(after, [{ status: 'active', credit_applied: true }]);
  });
});

test('trial eligibility is per store account while the household receives the trial entitlement', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    const { rows: before } = await asUser(db, ids.alice, () =>
      db.query(`select subscription_trial_eligible('app_store', 'mintea-premium') as eligible`),
    );
    assert.deepEqual(before, [{ eligible: true }]);

    await applyRevenueCatEvent(db, {
      id: 'rc-trial-start',
      type: 'INITIAL_PURCHASE',
      periodType: 'TRIAL',
      payload: {
        event: {
          id: 'rc-trial-start',
          type: 'INITIAL_PURCHASE',
          product_id: 'com.mintea.app.premium.monthly',
          period_type: 'TRIAL',
        },
      },
    });

    const { rows: after } = await asUser(db, ids.alice, () =>
      db.query(`select subscription_trial_eligible('app_store', 'mintea-premium') as eligible`),
    );
    assert.deepEqual(after, [{ eligible: false }]);

    const { rows: uses } = await db.query(
      `select store, user_id, subscription_group
         from subscription_trial_uses`,
    );
    assert.deepEqual(uses, [{
      store: 'app_store',
      user_id: ids.alice,
      subscription_group: 'mintea-premium',
    }]);
  });
});

test('plan changes retain provider proration metadata instead of recalculating it', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    await applyRevenueCatEvent(db, {
      id: 'rc-product-change',
      type: 'PRODUCT_CHANGE',
      productId: 'com.mintea.app.premium.annual',
      eventAt: '2030-02-01T00:00:00.000Z',
      periodStart: '2030-02-01T00:00:00.000Z',
      periodEnd: '2031-02-01T00:00:00.000Z',
      payload: {
        event: {
          id: 'rc-product-change',
          type: 'PRODUCT_CHANGE',
          product_id: 'com.mintea.app.premium.annual',
          subscription_id: 'subscription-1',
          price_increase_amount_micros: '4300',
          currency: 'USD',
          effective_at_ms: '1896134400000',
        },
      },
    });

    const { rows: changes } = await db.query(
      `select household_id, provider_subscription_id, to_product_identifier,
              to_plan_id is not null as has_plan, provider_amount_micros,
              proration_currency
         from subscription_plan_change_events`,
    );
    assert.deepEqual(changes, [{
      household_id: householdId,
      provider_subscription_id: 'subscription-1',
      to_product_identifier: 'com.mintea.app.premium.annual',
      has_plan: true,
      provider_amount_micros: 4300,
      proration_currency: 'USD',
    }]);

    const { rows: entitlement } = await db.query(
      `select plan.identifier
         from household_entitlements as entitlement
         join subscription_plans as plan on plan.id = entitlement.plan_id
        where entitlement.household_id = $1`,
      [householdId],
    );
    assert.deepEqual(entitlement, [{ identifier: 'premium_annual' }]);
  });
});

test('price-change events retain provider consent metadata for later P13 presentation', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    const result = await applyRevenueCatEvent(db, {
      id: 'rc-price-change',
      type: 'PRICE_CHANGE',
      eventAt: '2030-04-01T00:00:00.000Z',
      payload: {
        event: {
          id: 'rc-price-change',
          type: 'PRICE_CHANGE',
          product_id: 'com.mintea.app.premium.monthly',
          subscription_id: 'subscription-1',
          price_increase_amount_micros: '1000000',
          currency: 'USD',
          price_change_status: 'pending',
          effective_at_ms: '1896134400000',
        },
      },
    });
    assert.deepEqual(result, {
      result: 'ignored',
      household_id: householdId,
      entitlement_status: null,
    });

    const { rows: changes } = await db.query(
      `select household_id, provider_subscription_id,
              provider_amount_micros, currency, consent_status
         from subscription_price_change_events`,
    );
    assert.deepEqual(changes, [{
      household_id: householdId,
      provider_subscription_id: 'subscription-1',
      provider_amount_micros: 1000000,
      currency: 'USD',
      consent_status: 'pending',
    }]);
  });
});

test('a billing owner departure starts a grace window and leaves the data accessible', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [householdId],
    );

    const { rows: invitation } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );
    await asUser(db, ids.bob, () =>
      db.query(`select * from accept_family_invitation($1)`, [invitation[0].token]),
    );
    await applyRevenueCatEvent(db, {
      id: 'rc-owner-departure',
      userId: ids.alice,
      subscriptionId: 'departure-subscription',
    });

    await db.query(
      `delete from household_members
        where household_id = $1 and user_id = $2`,
      [householdId, ids.alice],
    );

    const { rows: departed } = await db.query(
      `select status, billing_owner_user_id,
              billing_owner_departed_at is not null as has_departure
         from household_entitlements
        where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(departed, [{
      status: 'past_due',
      billing_owner_user_id: null,
      has_departure: true,
    }]);

    const { rows: stillEntitled } = await asUser(db, ids.bob, () =>
      db.query(`select * from current_entitled_household_ids()`),
    );
    assert.deepEqual(stillEntitled, [
      { current_entitled_household_ids: householdId },
    ]);

    await db.query(
      `update household_entitlements
          set billing_owner_departed_at = now() - interval '8 days'
        where household_id = $1`,
      [householdId],
    );
    await db.query(`select advance_subscription_lifecycle()`);

    const { rows: lapsed } = await db.query(
      `select status from household_entitlements where household_id = $1`,
      [householdId],
    );
    assert.deepEqual(lapsed, [{ status: 'lapsed' }]);
  });
});

test('a moved provider subscription follows the payer into their new household', async () => {
  await withDb(async (db, households) => {
    const oldHouseholdId = households[ids.alice];
    const newHouseholdId = '52000000-0000-4000-8000-000000000001';
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [oldHouseholdId],
    );
    await applyRevenueCatEvent(db, {
      id: 'rc-moved-subscription',
      subscriptionId: 'moved-subscription',
      userId: ids.alice,
    });
    await db.query(
      `insert into households (id, name, created_at)
       values ($1, 'Alice new family', now())`,
      [newHouseholdId],
    );
    await db.query(
      `insert into household_members (household_id, user_id, role)
       values ($1, $2, 'owner')`,
      [newHouseholdId, ids.alice],
    );
    await db.query(
      `update profiles set household_id = $1 where id = $2`,
      [newHouseholdId, ids.alice],
    );

    await db.query(
      `update subscription_provider_subscriptions
          set household_id = $1
        where provider_subscription_id = 'moved-subscription'`,
      [newHouseholdId],
    );

    const { rows: oldEntitlement } = await db.query(
      `select status, source from household_entitlements where household_id = $1`,
      [oldHouseholdId],
    );
    const { rows: newEntitlement } = await db.query(
      `select status, source, provider_subscription_id
         from household_entitlements
        where household_id = $1`,
      [newHouseholdId],
    );
    assert.deepEqual(oldEntitlement, [{ status: 'lapsed', source: 'system' }]);
    assert.deepEqual(newEntitlement, [{
      status: 'active',
      source: 'revenuecat',
      provider_subscription_id: 'moved-subscription',
    }]);
  });
});

test('webhook failures and entitlement drift become operator alerts', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];
    await db.query(
      `select record_subscription_webhook_failure(
         'revenuecat', 'failed-event', 'provider event could not be applied',
         jsonb_build_object('event_type', 'RENEWAL')
       )`,
    );

    const { rows: webhookAlerts } = await db.query(
      `select kind, provider_event_id, status
         from subscription_observability_alerts
        where alert_key = 'webhook-failure:revenuecat:failed-event'`,
    );
    assert.deepEqual(webhookAlerts, [{
      kind: 'webhook_failure',
      provider_event_id: 'failed-event',
      status: 'open',
    }]);

    await db.query(
      `update household_entitlements
          set source = 'revenuecat', status = 'lapsed',
              provider = 'revenuecat', provider_subscription_id = 'missing-subscription'
        where household_id = $1`,
      [householdId],
    );
    const { rows: changed } = await db.query(
      `select reconcile_subscription_entitlement_drift() as changed`,
    );
    assert.deepEqual(changed, [{ changed: 1 }]);

    const { rows: driftAlerts } = await db.query(
      `select kind, household_id, status
         from subscription_observability_alerts
        where alert_key = $1`,
      [`entitlement-drift:${householdId}`],
    );
    assert.deepEqual(driftAlerts, [{
      kind: 'entitlement_drift',
      household_id: householdId,
      status: 'open',
    }]);
  });
});

test('billing ownership transfers to an existing family member and survives later provider events', async () => {
  await withDb(async (db, households) => {
    const targetHousehold = households[ids.alice];
    await db.query(
      `update households set subscription_environment = 'sandbox' where id = $1`,
      [targetHousehold],
    );

    const { rows: invitation } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );
    await asUser(db, ids.bob, () =>
      db.query(`select * from accept_family_invitation($1)`, [invitation[0].token]),
    );

    await applyRevenueCatEvent(db, {
      id: 'rc-owner-transfer-start',
      userId: ids.alice,
      subscriptionId: 'transfer-subscription',
    });

    const { rows: transferred } = await asUser(db, ids.alice, () =>
      db.query(`select * from transfer_subscription_billing_owner($1)`, [ids.bob]),
    );
    assert.deepEqual(transferred, [{
      household_id: targetHousehold,
      billing_owner_user_id: ids.bob,
    }]);

    await applyRevenueCatEvent(db, {
      id: 'rc-owner-transfer-renewal',
      type: 'RENEWAL',
      userId: ids.alice,
      subscriptionId: 'transfer-subscription',
      eventAt: '2030-02-01T00:00:00.000Z',
      periodStart: '2030-02-01T00:00:00.000Z',
      periodEnd: '2030-03-01T00:00:00.000Z',
    });

    const { rows: owner } = await db.query(
      `select entitlement.billing_owner_user_id,
              subscription.billing_owner_user_id as provider_owner
         from household_entitlements as entitlement
         join subscription_provider_subscriptions as subscription
           on subscription.provider_subscription_id = entitlement.provider_subscription_id
        where entitlement.household_id = $1`,
      [targetHousehold],
    );
    assert.deepEqual(owner, [{
      billing_owner_user_id: ids.bob,
      provider_owner: ids.bob,
    }]);
  });
});
