import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

import { mailReviewId, notificationMailReviewSql } from './support/notificationMailCapacity.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const migrationName = '20260809000700_scope_budget_notifications.sql';
const controlsMigration = '20261221001600_private_alert_controls.sql';
const id = (n) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [alice, bob, outsider, household, shared, alicePrivate, bobPrivate, deleted, food, pay, moves,
  foodGroup, payGroup, movesGroup, excluded] = Array.from({ length: 15 }, (_, index) => id(index + 1));
const rows = async (db, sql) => (await db.query(sql)).rows;

async function withDb(run, beforeMigration, beforeName = migrationName) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      grant usage on schema auth to authenticated;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb,
        email_confirmed_at timestamptz default now(), deleted_at timestamptz, banned_until timestamptz);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
    `);
    for (const name of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
      if (name === migrationName) await seed(db);
      if (name === beforeName && beforeMigration) await beforeMigration(db);
      let sql = await readFile(new URL(name, migrations), 'utf8');
      if (name === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await run(db);
  } finally {
    await db.close();
  }
}

const q = (value) => `'${value}'`;
const today = "(now() at time zone 'UTC')::date";
const month = "date_trunc('month', now() at time zone 'UTC')::date";
const lastMonth = `(${month} - interval '1 month')::date`;

async function seed(db) {
  await db.exec(`
    alter table auth.users disable trigger on_auth_user_created;
    insert into auth.users (id, email) values
      ('${alice}', 'alice@example.test'), ('${bob}', 'bob@example.test'), ('${outsider}', 'outsider@example.test');
    insert into public.households (id, name, timezone) values ('${household}', 'Household', 'UTC');
    insert into public.household_members (household_id, user_id, role) values
      ('${household}', '${alice}', 'owner'), ('${household}', '${bob}', 'member');
    insert into public.accounts (id, household_id, name, owner_user_id, visibility, deleted_at) values
      ('${shared}', '${household}', 'Shared', '${alice}', 'family', null),
      ('${alicePrivate}', '${household}', 'Alice private', '${alice}', 'private', null),
      ('${bobPrivate}', '${household}', 'Bob private', '${bob}', 'private', null),
      ('${deleted}', '${household}', 'Deleted', '${alice}', 'family', now());
    insert into public.category_groups (id, household_id, name, type) values
      ('${foodGroup}', '${household}', 'Food', 'expense'),
      ('${payGroup}', '${household}', 'Pay', 'income'),
      ('${movesGroup}', '${household}', 'Transfers', 'transfer');
    insert into public.categories (id, household_id, group_id, name, exclude_from_budget) values
      ('${food}', '${household}', '${foodGroup}', 'Groceries', false),
      ('${pay}', '${household}', '${payGroup}', 'Payroll', false),
      ('${moves}', '${household}', '${movesGroup}', 'Movement', false),
      ('${excluded}', '${household}', '${foodGroup}', 'Excluded', true);
    insert into public.budget_category_plans (household_id, category_id, month, planned_cents) values
      ('${household}', '${food}', ${month}, 12000),
      ('${household}', '${excluded}', ${month}, 99999);
    delete from public.notifications;
  `);
}

async function seedActivity(db) {
  const activity = [
    // The shared net is 12,500 cents after refunds and the valid split child.
    { amount: -12000 }, { amount: 2500 },
    { amount: -10000, id: id(101), splits: true },
    { amount: -3000, parent: id(101) },
    { amount: -7000, parent: id(101), category: null },
    { amount: -2000, account: alicePrivate }, { amount: -40000, account: bobPrivate },
    { amount: 90000, category: pay }, { amount: -15000, category: pay },
    { amount: 200000, category: pay, account: alicePrivate },
    // Cases that must not affect the result.
    { amount: -900000, account: deleted }, { amount: -900000, hidden: true },
    { amount: -900000, pending: true }, { amount: -900000, deleted: true },
    { amount: -900000, currency: 'CAD' }, { amount: 900000, category: moves },
    { amount: -900000, category: excluded },
    { amount: -900000, day: `${today} + 1` }, { amount: -900000, day: lastMonth },
    { amount: -900000, id: id(102), splits: true, hidden: true },
    { amount: -900000, parent: id(102) },
    { amount: -900000, id: id(103), splits: true, category: moves },
    { amount: -900000, parent: id(103) },
    { amount: -900000, id: id(104), transfer: id(105) },
    { amount: 900000, id: id(105), transfer: id(104), category: pay, account: bobPrivate },
  ].map((tx, index) => `(
    '${tx.id ?? id(200 + index)}', '${household}', '${tx.account ?? shared}', ${tx.day ?? today},
    ${tx.amount}, 'Synthetic transaction', '${tx.currency ?? 'USD'}', ${tx.category === null ? 'null' : q(tx.category ?? food)},
    ${Boolean(tx.hidden)}, ${Boolean(tx.pending)}, ${Boolean(tx.splits)},
    ${tx.deleted ? 'now()' : 'null'}, ${tx.parent ? q(tx.parent) : 'null'}, ${tx.transfer ? q(tx.transfer) : 'null'}
  )`).join(',');
  await db.exec(`insert into public.transactions (
    id, household_id, account_id, date, amount_cents, description, currency, category_id,
    is_hidden, is_pending, has_splits, deleted_at, parent_id, transfer_pair_id
  ) values ${activity}`);
}

async function asAuthenticated(db, user, run) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false)`);
  try {
    return await run();
  } finally {
    await db.exec('reset role');
  }
}

async function enableTopic(db, reader, kind) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ session_id: reader, aal: 'aal1' }),
  ]);
  await db.query(`select public.set_alert_email_preference($1, $2, $3, true,
      (select email_choice_version from public.notification_preferences
        where user_id = $1 and notification_kind = $3))`, [reader, household, kind]);
}

async function optIntoBudgetEmail(db) {
  await db.exec(`insert into public.notification_preferences (user_id, notification_kind, email_enabled)
    values ('${alice}', 'budget', true), ('${bob}', 'budget', true)`);
}

function refresh(db, user) {
  return rows(db, `select month::text, upserted, resolved from public.refresh_budget_notifications('${household}', '${user}')`);
}

async function activeBudget(db, user) {
  return asAuthenticated(db, user, () => rows(db, `
    select notification_key as key, payload, budget_account_ids as accounts
      from public.notifications where notification_kind = 'budget' order by notification_key
  `));
}

async function insertBudget(db, user, key, scopeColumns = '', scopeValues = '') {
  const [record] = await rows(db, `insert into public.notifications (
    household_id, recipient_user_id, notification_key, notification_class, notification_kind,
    severity, icon, title, message, action_label, href, payload${scopeColumns}
  ) values ('${household}', '${user}', '${key}', 'condition', 'budget', 'warning', 'budget',
    'Old alert title', 'Old alert amount', 'Review budget', '/budget', '{"spent_cents":900000}'${scopeValues}
  ) returning id`);
  return record.id;
}

test('budget evaluation shares posted ledger rules and attributes totals to exactly one recipient', async () => {
  await withDb(async (db) => {
    await seedActivity(db);
    await optIntoBudgetEmail(db);
    const [result] = await refresh(db, alice);
    assert.equal(result.upserted, 2);
    assert.equal((await activeBudget(db, bob)).length, 0);
    const [aliceOver, aliceIncome] = await activeBudget(db, alice);
    assert.deepEqual(aliceOver.payload, { category_id: food, month: result.month, planned_cents: 12000, spent_cents: 14500 });
    assert.equal(aliceIncome.payload.income_cents, 275000);
    assert.equal(aliceIncome.payload.planned_expense_cents, 12000);
    assert.deepEqual(aliceOver.accounts, [shared, alicePrivate]);
    assert.equal((await refresh(db, bob))[0].upserted, 2);
    const [bobOver, bobIncome] = await activeBudget(db, bob);
    assert.equal(bobOver.payload.spent_cents, 52500);
    assert.equal(bobIncome.payload.income_cents, 75000);
    assert.deepEqual(bobOver.accounts, [shared, bobPrivate]);
    await assert.rejects(refresh(db, outsider), /not in this household/);
    await asAuthenticated(db, bob, async () => {
      await assert.rejects(refresh(db, alice), /permission denied/);
      await assert.rejects(rows(db, `select public.notification_delivery_is_current('${id(900)}', '${alice}', 1, 1)`), /permission denied/);
    });
    assert.equal((await rows(db, 'select count(*)::int as count from public.notification_deliveries'))[0].count, 4);
  });
});

test('a generated credit reducing a split purchase does not create unallocated income', async () => {
  await withDb(async (db) => {
    const purchase = id(501);
    await db.exec(`
      delete from public.budget_category_plans where household_id = '${household}';
      insert into public.transactions (id, household_id, account_id, date, amount_cents, description, category_id)
      values ('${purchase}', '${household}', '${shared}', ${today}, -900, 'Bank purchase', null);
      insert into public.transactions (
        id, household_id, account_id, date, amount_cents, description, category_id, parent_id, plaid_split_adjustment
      ) values
        ('${id(502)}', '${household}', '${shared}', ${today}, -700, 'Groceries', '${food}', '${purchase}', false),
        ('${id(503)}', '${household}', '${shared}', ${today}, -300, 'Other part', null, '${purchase}', false),
        ('${id(504)}', '${household}', '${shared}', ${today}, 100, 'Bank amount adjustment', null, '${purchase}', true);
    `);
    await refresh(db, alice);
    assert.deepEqual(await activeBudget(db, alice), []);
    // A bank can zero the total without removing the purchase allocations.
    await db.exec(`
      update public.transactions set amount_cents = 0 where id = '${purchase}';
      update public.transactions set amount_cents = 1000 where id = '${id(504)}';
    `);
    await refresh(db, alice);
    assert.deepEqual(await activeBudget(db, alice), []);
    // An explicit allocation category takes precedence over the default.
    await db.exec(`update public.transactions set category_id = '${pay}' where id = '${id(504)}'`);
    await refresh(db, alice);
    assert.equal((await activeBudget(db, alice))[0].payload.income_cents, 1000);
  });
});

test('a bank reduction of split pay lowers only the owner’s unallocated income and retires obsolete notices', async () => {
  await withDb(async (db) => {
    const deposit = id(510);
    await optIntoBudgetEmail(db);
    await db.exec(`
      delete from public.budget_category_plans where household_id = '${household}';
      insert into public.transactions (id, household_id, account_id, date, amount_cents, description, category_id)
      values ('${deposit}', '${household}', '${alicePrivate}', ${today}, 900, 'Deposit', '${pay}');
      insert into public.transactions (
        id, household_id, account_id, date, amount_cents, description, category_id, parent_id, plaid_split_adjustment
      ) values
        ('${id(511)}', '${household}', '${alicePrivate}', ${today}, 700, 'Pay', '${pay}', '${deposit}', false),
        ('${id(512)}', '${household}', '${alicePrivate}', ${today}, 300, 'Other part', null, '${deposit}', false),
        ('${id(513)}', '${household}', '${alicePrivate}', ${today}, -100, 'Bank amount adjustment', null, '${deposit}', true);
    `);
    await db.exec('set role service_role');
    try {
      await refresh(db, alice);
      await refresh(db, bob);
    } finally { await db.exec('reset role'); }
    const [income] = await activeBudget(db, alice);
    assert.equal(income.payload.income_cents, 900);
    assert.deepEqual(income.accounts, [alicePrivate]);
    assert.deepEqual(await activeBudget(db, bob), []);
    await db.exec(`
      update public.transactions set amount_cents = 0, category_id = null where id = '${deposit}';
      update public.transactions set amount_cents = -1000 where id = '${id(513)}';
    `);
    assert.equal((await refresh(db, alice))[0].resolved, 1);
    assert.deepEqual(await activeBudget(db, alice), []);
    assert.deepEqual(await rows(db, `select status from public.notification_deliveries where recipient_user_id = '${alice}'`),
      [{ status: 'suppressed' }]);
  });
});

// Re-sharing is possible only in the earlier schema. Exercise both the
// deployed restriction and the upgrade of a formerly restored share.
async function checkSharingHistory(t, review) {
  await t.test('with sharing paused', () => withDb(async (db) => {
    const verify = await review(db, false);
    await verify();
  }));
  await t.test('after pre-pause re-sharing', async () => {
    let verify;
    await withDb(() => verify(), async (db) => {
      verify = await review(db, true);
    }, '20261228085600_hold_new_family_access.sql');
  });
}

async function tryRestoringShare(db, beforeHold) {
  const restore = () => asAuthenticated(db, alice, () =>
    db.exec(`update public.accounts set visibility = 'family' where id = '${shared}'`));
  if (beforeHold) await restore();
  else await assert.rejects(restore(), { code: '42501', message: /sharing is paused/ });
}

test('current scope hides revoked and prior-month alerts and closes their old delivery attempts', async (t) => {
  await checkSharingHistory(t, async (db, beforeHold) => {
    await seedActivity(db);
    await optIntoBudgetEmail(db);
    const [{ month: currentMonth }] = await refresh(db, bob);
    const [{ id: deliveryId }] = await rows(db, `
      select delivery.id from public.notification_deliveries as delivery
      join public.notifications as notification on notification.id = delivery.notification_id
      where notification.notification_key like 'condition:budget-over:%' and delivery.recipient_user_id = '${bob}'
    `);
    const canDeliver = async (user = bob, attempt = 1) => (await rows(db, `
      select public.notification_delivery_is_current('${deliveryId}', '${user}', 1, ${attempt}) as ok
    `))[0].ok;
    await db.exec(`update public.notification_deliveries set status = 'sending', attempts = 1 where id = '${deliveryId}'`);
    assert.equal(await canDeliver(), true);
    assert.equal(await canDeliver(bob, 2), false);
    assert.equal(await canDeliver(alice), false);

    const historical = await insertBudget(db, bob, 'historical-budget', ', budget_month, budget_account_ids',
      `, ${lastMonth}, array['${bobPrivate}'::uuid]`);
    assert.ok((await activeBudget(db, bob)).every((row) => row.payload.month === currentMonth));
    await asAuthenticated(db, alice, () => db.exec(`update public.accounts set visibility = 'private' where id = '${shared}'`));
    assert.deepEqual(await activeBudget(db, bob), []);
    assert.equal(await canDeliver(), false);
    const [updated] = await refresh(db, bob);
    assert.equal(updated.resolved, 2);
    const [stillOver] = await activeBudget(db, bob);
    assert.equal(stillOver.payload.spent_cents, 40000);
    assert.deepEqual(stillOver.accounts, [bobPrivate]);
    assert.equal((await rows(db, `select status from public.notification_deliveries where id = '${deliveryId}'`))[0].status, 'suppressed');
    assert.equal((await rows(db, `select status from public.notification_deliveries where notification_id = '${historical}'`))[0].status, 'suppressed');
    await tryRestoringShare(db, beforeHold);
    return async () => {
      await refresh(db, bob);
      assert.equal((await rows(db, `select status from public.notification_deliveries where id = '${deliveryId}'`))[0].status, 'suppressed');
    };
  });
});

test('migration retires legacy content and keeps completed delivery history', async () => {
  let pendingId;
  let sentId;
  await withDb(async (db) => {
    assert.deepEqual(await activeBudget(db, bob), []);
    const migrated = await rows(db, `
      select notification.id, notification.title, notification.payload, notification.resolved_at, delivery.status
      from public.notifications as notification
      join public.notification_deliveries as delivery on notification.id = delivery.notification_id
      order by notification.notification_key
    `);
    assert.deepEqual(migrated.map((row) => [row.id, row.status]), [[pendingId, 'suppressed'], [sentId, 'sent']]);
    assert.ok(migrated.every((row) => row.title === 'Budget alert' && row.resolved_at));
    assert.deepEqual(migrated.map((row) => row.payload), [{}, {}]);
    await assert.rejects(insertBudget(db, alice, 'legacy-writer'), /notifications_budget_scope_required/);
  }, async (db) => {
    pendingId = await insertBudget(db, bob, 'legacy-pending');
    sentId = await insertBudget(db, bob, 'legacy-sent');
    await db.exec(`update public.notification_deliveries set status = 'sent' where notification_id = '${sentId}'`);
  });
});


async function insertAlert(db, user, kind, key, title = 'Synthetic alert') {
  const [record] = await rows(db, `insert into public.notifications (
    household_id, recipient_user_id, notification_key, notification_class, notification_kind,
    severity, icon, title, message, action_label, href, payload
  ) values ('${household}', '${user}', '${key}', 'event', '${kind}', 'info', 'wallet',
    '${title}', 'Synthetic private detail', 'Review', '/notifications', '{"name":"private"}')
    returning id`);
  return record.id;
}

test('controls retire legacy connection copy and require fresh opt-in for email', async () => {
  let legacy;
  await withDb(async (db) => {
    const [old] = await rows(db, `
      select notification.title, notification.payload, notification.resolved_at, delivery.status
        from public.notifications notification join public.notification_deliveries delivery
          on delivery.notification_id = notification.id where notification.id = '${legacy}'
    `);
    assert.equal(old.title, 'Review your connections');
    assert.deepEqual(old.payload, {});
    assert.ok(old.resolved_at);
    assert.equal(old.status, 'suppressed');
    assert.equal((await rows(db, `select email_enabled from public.notification_preferences where user_id = '${alice}'`))[0].email_enabled, false);

    await insertAlert(db, alice, 'family-membership', 'event:before-opt-in');
    const canRead = (user) => asAuthenticated(db, user, () => rows(db,
      "select notification_key from public.notifications order by notification_key"));
    assert.deepEqual(await canRead(alice), [{ notification_key: 'event:before-opt-in' }]);
    assert.deepEqual(await canRead(bob), []);
    assert.equal((await rows(db, 'select count(*)::int as count from public.notification_deliveries'))[0].count, 1);

    await db.exec(`
      insert into public.profiles (id, household_id) values ('${alice}', '${household}');
      insert into auth.sessions (id, user_id, aal) values ('${alice}', '${alice}', 'aal1');
      -- A historical unsupported topic still must not produce mail.
      insert into public.notification_preferences (user_id, notification_kind, in_app_enabled, email_enabled)
        values ('${alice}', 'bill-due', true, true)
    `);
    await asAuthenticated(db, alice, async () => {
      await db.exec(`insert into public.notification_preferences (user_id, notification_kind, in_app_enabled)
        values ('${alice}', 'family-membership', false)`);
      await enableTopic(db, alice, 'family-membership');
    });
    assert.deepEqual(await canRead(alice), []);
    assert.deepEqual(await asAuthenticated(db, bob, () => rows(db, 'select * from public.notification_preferences')), []);
    await assert.rejects(asAuthenticated(db, bob, () => db.exec(`
      insert into public.notification_preferences (user_id, notification_kind)
        values ('${alice}', 'budget')
    `)), /row-level security/);
    const recent = await insertAlert(db, alice, 'family-membership', 'event:after-opt-in');
    const bill = await insertAlert(db, alice, 'bill-due', 'event:in-app-only');
    assert.deepEqual(await rows(db, `select id from public.notification_deliveries where notification_id = '${bill}'`), []);
    const [delivery] = await rows(db, `update public.notification_deliveries set status = 'sending', attempts = 1
      where notification_id = '${recent}' returning id`);
    const deliverable = () => rows(db, `select public.notification_delivery_is_current('${delivery.id}', '${alice}', 1, 1) as ok`);
    assert.deepEqual(await deliverable(), [{ ok: true }]);
    await asAuthenticated(db, alice, () => db.exec(`
      update public.notification_preferences set email_enabled = false
       where notification_kind = 'family-membership'
    `));
    assert.deepEqual(await deliverable(), [{ ok: false }]);
    assert.deepEqual(await rows(db, `select status from public.notification_deliveries where id = '${delivery.id}'`), [{ status: 'suppressed' }]);
    await asAuthenticated(db, alice, async () => {
      await assert.rejects(db.exec("update public.notification_preferences set email_enabled = true where notification_kind = 'family-membership'"),
        { code: '42501' });
      await enableTopic(db, alice, 'family-membership');
    });
    const deletedOptIn = await insertAlert(db, alice, 'family-membership', 'event:before-preference-delete');
    await assert.rejects(asAuthenticated(db, alice, () => db.exec(
      "delete from public.notification_preferences where notification_kind = 'family-membership'")), { code: '42501' });
    await db.exec("delete from public.notification_preferences where notification_kind = 'family-membership'");
    assert.deepEqual(await rows(db, `select status from public.notification_deliveries where notification_id = '${deletedOptIn}'`), [{ status: 'suppressed' }]);
  }, async (db) => {
    await db.exec(`insert into public.notification_preferences (user_id, notification_kind)
      values ('${alice}', 'connection-health')`);
    legacy = await insertAlert(db, alice, 'connection-health', 'legacy-connection', 'Private institution name');
  }, controlsMigration);
});

test('account alerts and rules follow current ownership, visibility, currency and posted ledger state', async () => {
  await withDb(async (db) => {
    await db.exec(`
      insert into public.profiles (id, household_id) values ('${alice}', '${household}'), ('${bob}', '${household}');
      update public.accounts set current_balance_cents = 250, is_manual = true where id = '${shared}';
    `);
    await asAuthenticated(db, alice, () => db.exec(`
      insert into public.account_alert_rules values ('${shared}', '${alice}', 'USD', 500, 1000)
    `));
    await assert.rejects(asAuthenticated(db, bob, () => db.exec(`
      insert into public.account_alert_rules values ('${shared}', '${bob}', 'USD', 600, 1000)
    `)), /row-level security/);
    await assert.rejects(asAuthenticated(db, alice, () => db.exec(`
      insert into public.account_alert_rules values ('${alicePrivate}', '${alice}', 'EUR', 600, 1000)
    `)), /row-level security/);

    const qualifying = id(910);
    const tests = [
      [qualifying, 'USD', today, -1000, false, false, 'null', 'null'],
      [id(911), 'CAD', today, -1000, false, false, 'null', 'null'],
      [id(912), 'USD', `${today} - 7`, -1000, false, false, 'null', 'null'],
      [id(913), 'USD', today, -1000, true, false, 'null', 'null'],
      [id(914), 'USD', today, -1000, false, true, 'null', 'null'],
      [id(915), 'USD', today, -1000, false, false, 'now()', 'null'],
      [id(916), 'USD', today, -1000, false, false, 'null', q(moves)],
      [id(917), 'USD', today, 1000, false, false, 'null', 'null'],
    ];
    await db.exec(`insert into public.transactions
      (id, household_id, account_id, currency, date, amount_cents, is_hidden, is_pending, deleted_at, category_id, description)
      values ${tests.map(([tx, currency, date, value, hidden, pending, deletion, category]) =>
        `('${tx}', '${household}', '${shared}', '${currency}', ${date}, ${value}, ${hidden}, ${pending}, ${deletion}, ${category}, 'Synthetic detail')`).join(',')}
    `);

    await db.exec(`insert into public.transactions
      (id, household_id, account_id, currency, date, amount_cents, description, plaid_category)
      values ('${id(918)}', '${household}', '${shared}', 'USD', ${today}, -10000, 'Provider transfer', '{"primary":"TRANSFER_OUT"}')`);
    const alerts = (user) => asAuthenticated(db, user, () => rows(db,
      'select * from public.current_account_alerts() order by kind'));
    const expected = [
      { kind: 'large-transaction', source_id: qualifying },
      { kind: 'low-balance', source_id: shared },
    ];
    assert.deepEqual(await alerts(alice), expected);
    assert.deepEqual(await alerts(bob), []);
    const details = (user) => asAuthenticated(db, user, () => rows(db,
      'select kind, account_name, amount_cents, threshold_cents, currency from public.current_account_alert_details() order by kind'));
    assert.deepEqual(await details(alice), [
      { kind: 'large-transaction', account_name: 'Shared', amount_cents: -1000, threshold_cents: 1000, currency: 'USD' },
      { kind: 'low-balance', account_name: 'Shared', amount_cents: 250, threshold_cents: 500, currency: 'USD' },
    ]);
    assert.deepEqual(await details(bob), []);
    const item = id(919);
    await db.exec(`insert into public.plaid_items (id, household_id, owner_user_id, plaid_item_id, plaid_environment)
      select '${item}', id, '${alice}', 'threshold-balance', plaid_environment from public.households where id = '${household}';
      update public.accounts set is_manual = false, plaid_item_id = '${item}', plaid_account_id = 'threshold-account' where id = '${shared}';
      insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
      values ('${household}', '${shared}', ${today} - 5, 250, 'USD')`);
    assert.deepEqual(await alerts(alice), expected.slice(0, 1));
    await db.exec(`insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
      values ('${household}', '${shared}', ${today} - 1, 250, 'USD')`);
    assert.deepEqual(await alerts(alice), expected);
    await db.exec(`insert into public.account_balances (household_id, account_id, date, balance_cents)
      values ('${household}', '${shared}', ${today}, 250)`);
    assert.deepEqual(await alerts(alice), expected.slice(0, 1));
    await db.exec(`update public.account_balances set balance_currency = 'CAD' where account_id = '${shared}' and date = ${today}`);
    assert.deepEqual(await alerts(alice), expected.slice(0, 1));
    await db.exec(`update public.account_balances set balance_currency = 'USD' where account_id = '${shared}' and date = ${today}`);
    assert.deepEqual(await alerts(alice), expected);
    await db.exec(`update public.accounts set is_manual = true, plaid_item_id = null, plaid_account_id = null where id = '${shared}'`);

    assert.deepEqual(await asAuthenticated(db, bob, () => rows(db, 'select * from public.account_alert_rules')), []);

    await asAuthenticated(db, alice, () => db.exec(`update public.accounts set is_hidden = true where id = '${shared}'`));
    assert.deepEqual(await alerts(alice), []);
    await asAuthenticated(db, alice, () => db.exec(`update public.accounts set is_hidden = false where id = '${shared}'`));
    assert.deepEqual(await alerts(alice), expected);

    await db.exec(`select set_config('request.jwt.claim.sub', '', false);
      update public.accounts set owner_user_id = '${bob}' where id = '${shared}'`);
    assert.deepEqual(await alerts(alice), []);
    assert.deepEqual(await alerts(bob), []);
    assert.deepEqual(await rows(db, 'select * from public.account_alert_rules'), []);
    await asAuthenticated(db, bob, () => db.exec(`
      insert into public.account_alert_rules values ('${shared}', '${bob}', 'USD', 500, 1000)
    `));
    assert.deepEqual(await alerts(bob), expected);
    await db.exec(`
      update public.transactions set is_hidden = true where id = '${qualifying}';
      select set_config('request.jwt.claim.sub', '', false);
      update public.accounts set current_balance_cents = 800 where id = '${shared}'
    `);
    assert.deepEqual(await alerts(bob), []);
    assert.deepEqual(await rows(db, "select id from public.notifications where notification_kind in ('low-balance', 'large-transaction')"), []);
  });
});

test('bill reminders recheck schedule revisions, overrides, preference, and live account access', async (t) => {
  await checkSharingHistory(t, async (db, beforeHold) => {
    const plan = id(950);
    await db.exec(`
      insert into public.profiles (id, household_id) values ('${alice}', '${household}'), ('${bob}', '${household}');
      insert into public.notification_preferences (user_id, notification_kind, in_app_enabled)
        values ('${bob}', 'bill-due', true);
      insert into public.recurring_bill_plans
        (id,household_id,user_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification)
        values ('${plan}','${household}','${bob}','${shared}','Synthetic subscription',1500,'USD','monthly',${today},'subscription');
    `);
    const snapshot = async () => (await rows(db, `
      select jsonb_build_object('plan_id', plan.id, 'plan_revision', plan.updated_at, 'nominal_date', plan.anchor_date,
        'due_date', coalesce(occurrence.moved_date, plan.anchor_date), 'occurrence_revision', occurrence.updated_at) as candidate
      from public.recurring_bill_plans plan left join public.recurring_bill_occurrences occurrence
        on occurrence.bill_id = plan.id and occurrence.nominal_date = plan.anchor_date
      where plan.id = '${plan}'
    `))[0].candidate;
    const hasReminder = async (candidate, user = bob) => asAuthenticated(db, user, async () => {
      const { rows: confirmed } = await db.query('select * from public.confirm_bill_reminder_candidates($1)', [JSON.stringify([candidate])]);
      return confirmed.length === 1;
    });
    const initial = await snapshot();
    assert.equal(await hasReminder(initial), true);
    assert.equal(await hasReminder(initial, alice), false);
    const nextDay = (await rows(db, `select (${today} + 1)::text as date`))[0].date;
    assert.equal(await hasReminder({ ...initial, nominal_date: nextDay, due_date: nextDay }), false);
    assert.equal(await hasReminder({ ...initial, reporting_date: nextDay }), false);

    await db.exec(`update public.recurring_bill_plans set amount_cents = 1800 where id = '${plan}'`);
    assert.equal(await hasReminder(initial), false);
    const resized = await snapshot();
    assert.equal(await hasReminder(resized), true);
    await db.exec(`insert into public.recurring_bill_occurrences (bill_id, nominal_date, moved_date)
      values ('${plan}', ${today}, ${today} + 2)`);
    assert.equal(await hasReminder(resized), false);
    const moved = await snapshot();
    assert.equal(await hasReminder(moved), true);
    await db.exec(`update public.recurring_bill_occurrences set status = 'paid' where bill_id = '${plan}'`);
    assert.equal(await hasReminder(await snapshot()), false);
    await db.exec(`update public.recurring_bill_occurrences set status = 'expected', moved_date = ${today} + 4 where bill_id = '${plan}'`);
    assert.equal(await hasReminder(await snapshot()), false);
    await db.exec(`update public.recurring_bill_occurrences set moved_date = ${today} - 1 where bill_id = '${plan}'`);
    assert.equal(await hasReminder(await snapshot()), false);
    await db.exec(`update public.recurring_bill_occurrences set moved_date = ${today} + 2 where bill_id = '${plan}'`);
    await db.exec(`update public.recurring_bill_plans set cancellation_effective_date = ${today} + 1 where id = '${plan}'`);
    assert.equal(await hasReminder(moved), false);
    assert.equal(await hasReminder(await snapshot()), false);

    await db.exec(`update public.recurring_bill_plans set cancellation_effective_date = null where id = '${plan}'`);
    const active = await snapshot();
    assert.equal(await hasReminder(active), true);
    await asAuthenticated(db, alice, () => db.exec(`update public.accounts set visibility = 'private' where id = '${shared}'`));
    assert.equal(await hasReminder(active), false);
    await tryRestoringShare(db, beforeHold);
    return async () => {
      assert.equal(await hasReminder(active), beforeHold);
      await db.exec(`update public.notification_preferences set in_app_enabled = false where user_id = '${bob}'`);
      assert.equal(await hasReminder(active), false);
    };
  });
});

test('a reopened connection gets one fresh opted-in delivery and rechecks live ownership and health', async () => {
  await withDb(async (db) => {
    const key = 'condition:connection-reconnect';
    const item = id(960);
    await db.exec(`insert into public.plaid_items (id,household_id,owner_user_id,plaid_item_id,status,plaid_environment)
      select '${item}', id, '${alice}', 'test-connection', 'login_required', plaid_environment from public.households where id = '${household}';
      insert into public.notification_preferences (user_id, notification_kind, email_enabled) values ('${alice}', 'connection-health', true)`);
    const notification = await insertAlert(db, alice, 'connection-health', key);
    await db.exec(`update public.notifications set notification_class = 'condition' where id = '${notification}';
      insert into public.notification_states (household_id,user_id,notification_key,read_at)
      values ('${household}','${alice}','${key}',now())`);
    const [first] = await rows(db, `update public.notification_deliveries set status = 'sending', attempts = 1
      where notification_id = '${notification}' returning id, idempotency_key`);
    const deliverable = async (version) => (await rows(db, `select public.notification_delivery_is_current(
      '${first.id}', '${alice}', ${version}, 1) as ok`))[0].ok;
    assert.equal(await deliverable(1), false);
    await db.exec(`update public.notifications set resolved_at = now() where id = '${notification}'`);
    await db.exec(`update public.notifications set resolved_at = null, occurred_at = clock_timestamp() where id = '${notification}'`);
    await db.exec(`update public.notifications set resolved_at = null, occurred_at = clock_timestamp() where id = '${notification}'`);
    assert.deepEqual(await rows(db, `select notification_key from public.notification_states where user_id = '${alice}'`), []);
    const [second] = await rows(db, `update public.notification_deliveries set status = 'sending', attempts = 1
      where notification_id = '${notification}' returning id, notification_version, idempotency_key`);
    assert.equal(second.id, first.id);
    assert.equal(second.notification_version, 2);
    assert.notEqual(second.idempotency_key, first.idempotency_key);
    assert.equal(await deliverable(1), false);
    assert.equal(await deliverable(2), true);
    await db.exec(`update public.plaid_items set status = 'good' where id = '${item}'`);
    assert.equal(await deliverable(2), false);
    await db.exec(`update public.plaid_items set status = 'login_required', disconnect_requested_at = now() where id = '${item}'`);
    assert.equal(await deliverable(2), false);
    await db.exec(`update public.notification_preferences set email_enabled = false where user_id = '${alice}';
      update public.notifications set resolved_at = now() where id = '${notification}'`);
    await db.exec(`update public.notifications set resolved_at = null where id = '${notification}'`);
    assert.deepEqual(await rows(db, `select status, notification_version from public.notification_deliveries where id = '${first.id}'`),
      [{ status: 'suppressed', notification_version: 2 }]);
  });
});

test('scheduled delivery uses only opted-in members and rechecks address, quiet hours, and suppression', async () => {
  await withDb(async (db) => {
    await db.exec(`
      insert into public.profiles (id, household_id) values ('${alice}', '${household}'), ('${bob}', '${household}');
      insert into public.notification_preferences (user_id, notification_kind, email_enabled) values
        ('${bob}', 'bill-due', true);
      insert into auth.sessions (id, user_id, aal) values ('${alice}', '${alice}', 'aal1');
      ${notificationMailReviewSql()}
    `);
    await db.query("select set_config('request.jwt.claims', $1, false)", [
      JSON.stringify({ session_id: alice, aal: 'aal1' }),
    ]);
    const consent = (email, expected) => asAuthenticated(db, alice, () => db.query(
      `select public.consent_optional_notification_email($1,$2,'family-membership',$3,'optional-alerts-v1',$4,$5)`,
      [alice, household, expected, mailReviewId, email],
    ));
    const claim = async (key) => {
      const notice = await insertAlert(db, alice, 'family-membership', `event:family-membership:${key}`);
      const [delivery] = await rows(db, `
        update public.notification_deliveries set status = 'sending', attempts = 1
        where notification_id = '${notice}' returning id
      `);
      return async (email = 'alice@example.test') => (await db.query(
        'select public.notification_dispatch_status($1,$2,1,1,$3) as status', [delivery.id, alice, email],
      )).rows[0].status;
    };
    await consent('alice@example.test', null);
    const status = await claim('dispatch-test');

    const welcomeBlocked = async (email = 'alice@example.test') => (await db.query(
      'select public.welcome_email_is_suppressed($1,$2) as suppressed', [alice, email],
    )).rows[0].suppressed;
    await asAuthenticated(db, alice, async () => {
      await assert.rejects(welcomeBlocked(), /permission denied/);
      await assert.rejects(rows(db, 'select * from public.notification_dispatch_recipients(null, 2)'), /permission denied/);
      await assert.rejects(status(), /permission denied/);
    });
    await db.exec('set role service_role');
    assert.deepEqual(await rows(db, 'select * from public.notification_dispatch_recipients(null, 1)'), [
      { user_id: alice, household_id: household },
    ]);
    assert.deepEqual(await rows(db, `select * from public.notification_dispatch_recipients('${alice}', 10)`), []);
    await assert.rejects(status(), /permission denied/, 'legacy workers cannot skip the shared mail limit');
    assert.equal(await welcomeBlocked(), false);
    assert.equal(await welcomeBlocked('bob@example.test'), true);
    assert.equal(await welcomeBlocked(''), true);
    assert.equal(await welcomeBlocked(null), true);
    await db.exec('reset role');
    assert.equal(await status(), 'ready');
    assert.equal(await status('previous@example.test'), 'suppressed');

    await db.exec(`update public.notification_preferences
      set timezone = 'Pacific/Auckland',
          quiet_hours_start = ((now() at time zone 'Pacific/Auckland') - interval '1 hour')::time,
          quiet_hours_end = ((now() at time zone 'Pacific/Auckland') + interval '1 hour')::time
      where user_id = '${alice}' and notification_kind = 'family-membership'`);
    assert.equal(await status(), 'quiet');
    await db.exec(`update public.notification_preferences set timezone = 'Unknown/Timezone'
      where user_id = '${alice}' and notification_kind = 'family-membership'`);
    assert.equal(await status(), 'quiet');
    await db.exec(`update public.notification_preferences set quiet_hours_start = null, quiet_hours_end = null
      where user_id = '${alice}' and notification_kind = 'family-membership'`);
    await db.exec("insert into public.notification_email_suppressions (email, reason) values ('alice@example.test', 'test')");
    assert.equal(await status(), 'suppressed');
    assert.equal(await welcomeBlocked(), true);
    await db.exec("delete from public.notification_email_suppressions where email = 'alice@example.test'");
    assert.equal(await status(), 'ready');

    // The account address check is independent of permission for optional alerts.
    await db.exec(`update auth.users set email = 'updated@example.test' where id = '${alice}'`);
    assert.equal(await welcomeBlocked(), true);
    assert.equal(await welcomeBlocked('updated@example.test'), false);
    assert.equal(await status(), 'suppressed');
    assert.equal(await status('updated@example.test'), 'suppressed');
    const [choice] = await rows(db, `select email_enabled, email_choice_version
      from public.notification_preferences where user_id = '${alice}' and notification_kind = 'family-membership'`);
    assert.equal(choice.email_enabled, false);
    assert.deepEqual(await rows(db, `select ended_at is not null as retired from mintea_mail.optional_consent
      where recipient_id = '${alice}' and topic = 'family-membership'`), [{ retired: true }]);
    assert.deepEqual(await rows(db, 'select * from public.notification_dispatch_recipients(null, 10)'), []);

    // Fresh consent may release a new alert, never the claim from the previous inbox.
    await consent('updated@example.test', choice.email_choice_version);
    assert.equal(await status('updated@example.test'), 'suppressed');
    const nextStatus = await claim('new-address');
    assert.equal(await nextStatus(), 'suppressed');
    assert.equal(await nextStatus('updated@example.test'), 'ready');
    await asAuthenticated(db, alice, () => db.query(
      "select public.set_alert_email_preference($1,$2,'family-membership',false,null)", [alice, household],
    ));
    assert.equal(await nextStatus('updated@example.test'), 'suppressed');
  });
});

test('weekly reminders start once per household-local ISO week and preserve private delivery decisions', async () => {
  await withDb(async (db) => {
    await db.exec(`
      insert into public.profiles (id, household_id) values ('${alice}', '${household}'), ('${bob}', '${household}');
      insert into auth.sessions (id, user_id, aal) values ('${alice}', '${alice}', 'aal1'), ('${bob}', '${bob}', 'aal1');
      update public.households set timezone = case
        when extract(isodow from now() at time zone 'UTC') = 1 and (now() at time zone 'UTC')::time < '09:00'
        then 'Pacific/Kiritimati' else 'UTC' end where id = '${household}'
    `);
    const boundary = await rows(db, `select
      (select available from public.weekly_review_reminder_window('Pacific/Auckland', '2026-12-20 19:59:59Z')) as early,
      (select available from public.weekly_review_reminder_window('Pacific/Auckland', '2026-12-20 20:00:00Z')) as ready,
      (select week_start::text from public.weekly_review_reminder_window('Pacific/Auckland', '2026-12-21 02:00Z')) as nz,
      (select week_start::text from public.weekly_review_reminder_window('America/Los_Angeles', '2026-12-21 02:00Z')) as la
    `);
    assert.deepEqual(boundary, [{ early: false, ready: true, nz: '2026-12-21', la: '2026-12-14' }]);
    const refresh = async (user, extra = '') => (await rows(db,
      `select public.refresh_weekly_review_notification('${household}', '${user}'${extra}) as count`))[0].count;
    const notice = async (user) => (await rows(db, `
      select id, household_id, notification_key, notification_class, notification_kind, href, payload
      from public.notifications where recipient_user_id = '${user}' and notification_kind = 'weekly-review'
      and resolved_at is null order by occurred_at desc limit 1
    `))[0];
    const delivery = async (sourceId) => (await rows(db,
      `select id, status, idempotency_key from public.notification_deliveries where notification_id = '${sourceId}'`))[0];

    assert.equal(await refresh(alice), 0);
    await asAuthenticated(db, alice, async () => {
      await assert.rejects(rows(db, `select public.refresh_weekly_review_notification('${household}', '${bob}')`), /permission denied/);
      await assert.rejects(rows(db, 'select public.set_weekly_review_preference(null, true)'), { code: '42501' });
      await enableTopic(db, alice, 'weekly-review');
      assert.deepEqual(await rows(db, "select in_app_enabled,email_enabled from public.notification_preferences where notification_kind = 'weekly-review'"),
        [{ in_app_enabled: false, email_enabled: true }]);
    });
    await asAuthenticated(db, bob, async () => {
      await rows(db, 'select public.set_weekly_review_preference(true, null)');
      await enableTopic(db, bob, 'weekly-review');
    });
    await db.exec('set role service_role');
    try {
      assert.deepEqual(await rows(db, 'select user_id, household_id from public.notification_dispatch_recipients(null,10)'), [
        { user_id: alice, household_id: household }, { user_id: bob, household_id: household },
      ]);
      assert.equal(await refresh(alice), 1);
      assert.equal(await refresh(bob), 1);
      assert.equal(await refresh(bob), 0);
    } finally {
      await db.exec('reset role');
    }
    const aliceNotice = await notice(alice);
    const bobNotice = await notice(bob);
    for (const source of [aliceNotice, bobNotice]) {
      assert.match(source.notification_key, /^weekly-review:[0-9a-f-]+:\d{4}-\d{2}-\d{2}$/);
      assert.deepEqual([source.notification_class, source.href, source.payload], ['condition', '/review', {}]);
    }
    await asAuthenticated(db, alice, async () => assert.equal(await notice(alice), undefined));
    await asAuthenticated(db, bob, async () => {
      assert.equal(await notice(alice), undefined);
      assert.equal((await notice(bob)).id, bobNotice.id);
      await rows(db, 'select public.refresh_my_weekly_review_notification()');
    });
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [bob]);
    await asAuthenticated(db, bob, async () => {
      assert.equal(await notice(bob), undefined);
      await assert.rejects(rows(db, 'select public.set_weekly_review_preference(null, false)'), /Verify your account/);
    });
    await db.query('delete from auth.mfa_factors where user_id = $1', [bob]);

    const bobDelivery = await delivery(bobNotice.id);
    await db.exec(`update public.notification_deliveries set status = 'sending', attempts = 1 where id = '${bobDelivery.id}'`);
    const status = async () => (await rows(db, `select public.notification_dispatch_status(
      '${bobDelivery.id}', '${bob}', 1, 1, 'bob@example.test') as status`))[0].status;
    assert.equal(await status(), 'ready');
    await db.exec(`update public.notification_preferences set timezone = 'UTC',
      quiet_hours_start = ((now() at time zone 'UTC') - interval '1 hour')::time,
      quiet_hours_end = ((now() at time zone 'UTC') + interval '1 hour')::time
      where user_id = '${bob}' and notification_kind = 'weekly-review'`);
    assert.equal(await status(), 'quiet');
    const handoff = async () => (await rows(db, `select public.begin_weekly_review_email_handoff(
      '${bobDelivery.id}', '${bob}', 1, 1, 'bob@example.test') as status`))[0].status;
    const handoffTime = async () => (await rows(db, `select weekly_first_handoff_at::text as stamp
      from public.notification_deliveries where id = '${bobDelivery.id}'`))[0].stamp;
    assert.equal(await handoff(), 'quiet');
    assert.equal(await handoffTime(), null);
    await db.exec(`update public.notification_preferences set quiet_hours_start = null, quiet_hours_end = null
      where user_id = '${bob}' and notification_kind = 'weekly-review'`);
    assert.equal(await handoff(), 'ready');
    const firstHandoff = await handoffTime();
    assert.ok(firstHandoff);
    assert.equal(await handoff(), 'ready');
    assert.equal(await handoffTime(), firstHandoff);
    await db.exec(`update public.notification_deliveries set weekly_first_handoff_at = now() - interval '24 hours'
      where id = '${bobDelivery.id}'`);
    assert.equal(await handoff(), 'suppressed');
    await asAuthenticated(db, bob, async () => {
      await db.query(`insert into public.notification_states (user_id, household_id, notification_key, dismissed_until)
        values ($1,$2,$3,now() + interval '1 day')`, [bob, household, bobNotice.notification_key]);
      await db.query('update public.notification_states set dismissed_until = null where notification_key = $1', [bobNotice.notification_key]);
    });
    assert.equal(await status(), 'suppressed');
    assert.equal((await delivery(bobNotice.id)).status, 'suppressed');

    await asAuthenticated(db, alice, async () => {
      await rows(db, 'select public.set_weekly_review_preference(null, false)');
      await enableTopic(db, alice, 'weekly-review');
    });
    assert.equal(await refresh(alice), 0);
    assert.equal((await delivery(aliceNotice.id)).status, 'suppressed');
    // Eight days from Sunday morning can still be before Monday's opening.
    // Use the start of the next window in this household's reporting zone.
    const nextOpening = `, (select (n.weekly_review_week + 7 + time '09:00') at time zone h.timezone
      from public.notifications n join public.households h on h.id = n.household_id
      where n.id = '${aliceNotice.id}')`;
    assert.equal(await refresh(alice, nextOpening), 1);
    const next = await notice(alice);
    assert.notEqual(next.id, aliceNotice.id);
    assert.notEqual((await delivery(next.id)).idempotency_key, (await delivery(aliceNotice.id)).idempotency_key);

    await db.exec(`delete from public.household_members where household_id = '${household}' and user_id = '${bob}'`);
    assert.equal(await refresh(bob), 0);
    await asAuthenticated(db, bob, async () => assert.equal(await notice(bob), undefined));
    assert.deepEqual(await rows(db, 'select user_id from public.notification_dispatch_recipients(null, 10)'), [{ user_id: alice }]);
  });
});

test('native push binds consent to an active MFA session and isolates the delivery queue', async () => {
  await withDb(async (db) => {
    const [project, device, nextDevice, install, aliceSession, otherAliceSession, bobSession, lateDevice] =
      Array.from({ length: 8 }, (_, index) => id(450 + index));
    const proof = 'ab'.repeat(32);
    const token = 'ExpoPushToken[Synthetic123]';
    await db.exec(`
      alter table auth.sessions add column not_after timestamptz;
      insert into public.profiles (id, household_id) values ('${alice}', '${household}'), ('${bob}', '${household}');
      insert into auth.sessions(id, user_id, aal) values
        ('${aliceSession}', '${alice}', 'aal2'), ('${otherAliceSession}', '${alice}', 'aal2'), ('${bobSession}', '${bob}', 'aal1');
      insert into auth.mfa_factors (user_id, status) values ('${alice}', 'verified');
      insert into public.native_push_projects (id) values ('${project}');
    `);
    const reader = (user, session_id, aal, operation) => asAuthenticated(db, user, async () => {
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id, aal })]);
      return operation();
    });
    const asAlice = (operation) => reader(alice, aliceSession, 'aal2', operation);
    const asService = async (run) => {
      await db.exec('set role service_role');
      try { return await run(); } finally { await db.exec('reset role'); }
    };
    const reserve = async (binding = device) => (await db.query(
      'select public.reserve_native_push_device($1,$2,$3,$4) as ok', [binding, install, project, proof],
    )).rows[0].ok;
    const activate = async (binding = device) => (await db.query(
      'select public.activate_native_push_device($1,$2) as ok', [binding, token],
    )).rows[0].ok;
    const source = async (kind, key) => {
      if (kind !== 'weekly-review') return insertAlert(db, alice, kind, key);
      await db.query("select public.refresh_weekly_review_notification($1, $2)", [household, alice]);
      return (await db.query("select id from public.notifications where recipient_user_id = $1 and notification_kind = 'weekly-review' and resolved_at is null", [alice])).rows[0].id;
    };
    const enqueue = async () => (await rows(db, `select public.enqueue_native_push_deliveries('${alice}', '${household}') as n`))[0].n;
    const claim = () => rows(db, `select * from public.begin_native_push_handoff('${alice}', '${household}')`);
    const open = async (delivery, binding = device) => (await db.query(
      'select public.open_native_push_delivery($1,$2) as target', [delivery, binding],
    )).rows[0].target;
    const queued = (notification) => db.query(
      'select id, status from public.native_push_deliveries where notification_id = $1', [notification],
    ).then(({ rows: items }) => items[0]);

    await asAlice(async () => {
      await assert.rejects(rows(db, 'select * from public.native_push_devices'), /permission denied/);
      await assert.rejects(claim(), /permission denied/);
      assert.equal(await reserve(), false);
    });
    await db.exec("update public.native_push_projects set enabled = true");
    assert.equal(await reader(alice, aliceSession, 'aal1', reserve), false);
    assert.equal(await reader(alice, id(999), 'aal2', reserve), false);
    const old = await source('family-membership', 'event:family-membership:before-push');
    assert.equal(await asAlice(reserve), true);
    assert.equal(await reader(alice, otherAliceSession, 'aal2', activate), false);
    assert.equal(await asAlice(activate), true);

    const recent = await source('family-membership', 'event:family-membership:push');
    await asService(async () => {
      assert.equal(await enqueue(), 1);
      assert.equal(await enqueue(), 0);
    });
    assert.equal(await queued(old), undefined);
    const delivery = (await queued(recent)).id;
    assert.equal(await asAlice(() => open(delivery)), null);

    await db.exec(`
      insert into public.notification_preferences (user_id, notification_kind, timezone, quiet_hours_start, quiet_hours_end)
      values ('${alice}', 'family-membership', 'UTC',
        ((now() at time zone 'UTC') - interval '1 hour')::time, ((now() at time zone 'UTC') + interval '1 hour')::time)
    `);
    assert.deepEqual(await asService(claim), []);
    assert.equal((await queued(recent)).status, 'pending');
    await db.exec("update public.notification_preferences set quiet_hours_start = null, quiet_hours_end = null");
    await db.exec('update public.native_push_deliveries set available_at = now()');
    await asService(async () => {
      assert.deepEqual(await claim(), [{ id: delivery, token, attempt: 1 }]);
      assert.deepEqual(await claim(), []);
    });
    assert.equal(await reader(bob, bobSession, 'aal1', () => open(delivery)), null);
    assert.equal(await reader(alice, otherAliceSession, 'aal2', () => open(delivery)), null);
    assert.equal(await asAlice(() => open(delivery)), 'alerts');

    await db.query("update auth.sessions set not_after = now() - interval '1 second' where id = $1", [aliceSession]);
    assert.equal(await asAlice(() => open(delivery)), null);
    await db.query('update auth.sessions set not_after = null where id = $1', [aliceSession]);
    await db.query("update auth.sessions set aal = 'aal1' where id = $1", [aliceSession]);
    assert.equal(await asAlice(() => open(delivery)), null);
    await db.query("update auth.sessions set aal = 'aal2' where id = $1", [aliceSession]);

    const handled = await source('family-membership', 'event:family-membership:push-read');
    assert.equal(await asService(enqueue), 1);
    await db.query("insert into public.notification_states (household_id,user_id,notification_key,read_at) values ($1,$2,$3,now())",
      [household, alice, 'event:family-membership:push-read']);
    assert.deepEqual(await asService(claim), []);
    assert.equal((await queued(handled)).status, 'suppressed');

    await asService(() => db.query(
      "select public.finish_native_push_handoff($1,1,'retry',null)", [delivery],
    ));
    for (const attempt of [2, 3]) {
      await db.query('update public.native_push_deliveries set available_at = now() where id = $1', [delivery]);
      assert.deepEqual(await asService(claim), [{ id: delivery, token, attempt }]);
      await asService(() => db.query(
        "select public.finish_native_push_handoff($1,$2,'retry',null)", [delivery, attempt],
      ));
    }
    assert.equal((await queued(recent)).status, 'suppressed');

    await db.query(`update public.households set timezone = case
      when (select available from public.weekly_review_reminder_window('UTC', now())) then 'UTC' else 'Etc/GMT+12' end
      where id = $1`, [household]);
    await db.query("insert into public.notification_preferences(user_id,notification_kind,in_app_enabled) values ($1,'weekly-review',true)", [alice]);
    const weekly = await source('weekly-review');
    assert.equal(await asService(enqueue), 1);
    const weeklyDelivery = (await queued(weekly)).id;
    assert.deepEqual(await asService(claim), [{ id: weeklyDelivery, token, attempt: 1 }]);
    assert.equal(await asAlice(() => open(weeklyDelivery)), 'review');
    await db.query(`update public.notifications set weekly_review_week = weekly_review_week - 7,
      notification_key = 'weekly-review:' || household_id::text || ':' || to_char(weekly_review_week - 7, 'YYYY-MM-DD')
      where id = $1`, [weekly]);
    assert.equal(await asAlice(() => open(weeklyDelivery)), null);
    await asService(() => db.query("select public.finish_native_push_handoff($1,1,'ticketed','synthetic-ticket')", [weeklyDelivery]));
    await asService(() => db.query("select public.finish_native_push_receipt($1,'synthetic-ticket','unregistered')", [weeklyDelivery]));
    assert.deepEqual(await rows(db, 'select token, revoked_at is not null as revoked from public.native_push_devices'),
      [{ token: null, revoked: true }]);

    assert.equal(await asAlice(() => reserve(nextDevice)), true);
    await db.exec('set role anon');
    try {
      await assert.rejects(rows(db, 'select * from public.native_push_devices'), /permission denied/);
      await db.query('select public.revoke_native_push_device($1,$2)', [lateDevice, proof]);
      await db.query('select public.revoke_native_push_device($1,$2)', [nextDevice, '00'.repeat(32)]);
    } finally { await db.exec('reset role'); }
    assert.equal(await asAlice(() => activate(nextDevice)), true);
    assert.equal(await asAlice(() => reserve(lateDevice)), true);
    await db.exec('set role anon');
    try { await db.query('select public.revoke_native_push_device($1,$2)', [lateDevice, proof]); }
    finally { await db.exec('reset role'); }
    assert.equal(await asAlice(() => activate(lateDevice)), false);
    assert.deepEqual(await asService(() => rows(db, 'select * from public.native_push_recipients(null, 10)')),
      [{ user_id: alice, household_id: household }]);
    const signedOutSource = await source('family-membership', 'event:family-membership:push-sign-out');
    assert.equal(await asService(enqueue), 1);
    assert.equal((await queued(signedOutSource)).status, 'pending');
    await db.query('delete from auth.sessions where id = $1', [aliceSession]);
    assert.deepEqual(await asService(() => rows(db, 'select * from public.native_push_recipients(null, 10)')), []);
    assert.deepEqual(await asService(claim), []);
    assert.equal((await queued(signedOutSource)).status, 'suppressed');
    const replacement = id(500);
    assert.equal(await reader(bob, bobSession, 'aal1', () => reserve(replacement)), true);
    assert.equal(await reader(bob, bobSession, 'aal1', () => activate(replacement)), true);
    assert.deepEqual(await rows(db, 'select id from public.native_push_devices where token is not null'), [{ id: replacement }]);
    assert.deepEqual(await asService(() => rows(db, 'select * from public.native_push_recipients(null, 10)')),
      [{ user_id: bob, household_id: household }]);
  });
});

test('notification connection eligibility covers all Items and shares exact boundaries across channels', async () => {
  await withDb(async (db) => {
    await db.exec(`
      insert into public.profiles (id, household_id) values ('${alice}', '${household}');
      insert into public.plaid_items (
        household_id, owner_user_id, plaid_item_id, status, plaid_environment, last_synced_at
      )
      select h.id, '${alice}', 'connection-' || number, 'good', h.plaid_environment, now() - interval '1 hour'
      from public.households h cross join generate_series(1, 1005) number where h.id = '${household}';
      insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, status, plaid_environment)
      select id, '${bob}', 'another-owner', 'login_required', plaid_environment
      from public.households where id = '${household}';
      insert into public.notification_preferences (user_id, notification_kind, in_app_enabled, email_enabled)
      values ('${alice}', 'connection-health', true, true), ('${alice}', 'budget', false, false);
    `);
    const asService = async (run) => {
      await db.exec('set role service_role');
      try { return await run(); } finally { await db.exec('reset role'); }
    };
    const condition = async (user = alice) => (await db.query(
      'select * from public.notification_connection_conditions($1,$2,statement_timestamp())', [household, user],
    )).rows[0];
    const push = async (notice, send = true) => (await db.query(
      'select public.native_push_source_status($1,1,$2,$3,$4) as status', [notice, alice, household, send],
    )).rows[0].status;
    assert.deepEqual(await asService(condition), { reconnect: false, critical: false, stale: false });
    assert.deepEqual(await asService(() => condition(bob)), { reconnect: true, critical: true, stale: false });
    await asAuthenticated(db, alice, () => assert.rejects(condition(), /permission denied/));

    const stale = await insertAlert(db, alice, 'connection-health', 'condition:connection-stale');
    const reconnect = await insertAlert(db, alice, 'connection-health', 'condition:connection-reconnect');
    const email = async (notice) => (await db.query(`
      select public.notification_dispatch_status(delivery.id, $1, 1, 1, 'alice@example.test') as status
      from public.notification_deliveries delivery where notification_id = $2
    `, [alice, notice])).rows[0].status;
    await db.exec("update public.notification_deliveries set status = 'sending', attempts = 1");
    await db.exec(`update public.plaid_items set last_synced_at = now() - interval '120 hours',
      consent_expires_at = now() + interval '348 hours' where plaid_item_id = 'connection-1005'`);
    assert.deepEqual(await asService(condition), { reconnect: false, critical: false, stale: true });
    assert.equal(await email(stale), 'ready');
    // Legacy synthetic events use informational severity. A push must
    // correspond to the actual warning produced by the condition worker.
    assert.equal(await push(stale), 'suppressed');
    await db.query(`update public.notifications set severity = 'warning', notification_class = 'condition'
      where id in ($1,$2)`, [stale, reconnect]);
    assert.equal(await push(stale), 'ready');
    assert.equal(await email(reconnect), 'suppressed');
    assert.equal(await push(reconnect), 'suppressed');

    await db.exec(`update public.plaid_items set consent_expires_at = now() + interval '336 hours'
      where plaid_item_id = 'connection-1005'`);
    assert.deepEqual(await asService(condition), { reconnect: true, critical: false, stale: false });
    assert.equal(await email(stale), 'suppressed');
    assert.equal(await push(stale), 'suppressed');
    assert.equal(await email(reconnect), 'ready');
    assert.equal(await push(reconnect), 'ready');

    await db.query(`update public.notification_preferences set in_app_enabled = false
      where user_id = $1 and notification_kind = 'connection-health'`, [alice]);
    assert.equal(await email(reconnect), 'ready');
    assert.equal(await push(reconnect), 'suppressed');
    await db.query(`update public.notification_preferences set email_enabled = false
      where user_id = $1 and notification_kind = 'connection-health'`, [alice]);
    assert.equal(await email(reconnect), 'suppressed');
    assert.equal(await push(reconnect), 'suppressed');

    await db.query(`update public.notification_preferences set in_app_enabled = true,
      quiet_hours_start = '22:00', quiet_hours_end = '02:00', timezone = (
        select name from pg_catalog.pg_timezone_names where (now() at time zone name)::time >= '23:00'
          or (now() at time zone name)::time < '01:00' order by name limit 1
      ) where user_id = $1 and notification_kind = 'connection-health'`, [alice]);
    assert.equal(await email(reconnect), 'suppressed');
    assert.equal(await push(reconnect), 'quiet');
    assert.equal(await push(reconnect, false), 'ready');
    await db.exec(`update public.plaid_items set disconnect_requested_at = now()
      where plaid_item_id = 'connection-1005'`);
    assert.deepEqual(await asService(condition), { reconnect: false, critical: false, stale: false });
    assert.equal(await push(reconnect), 'suppressed');

    await seedActivity(db);
    await refresh(db, alice);
    const [budget] = await rows(db, `select id from public.notifications
      where recipient_user_id = '${alice}' and notification_kind = 'budget' and resolved_at is null limit 1`);
    assert.ok(budget);
    assert.equal(await push(budget.id), 'suppressed');
    await db.query(`update public.notification_preferences set in_app_enabled = true
      where user_id = $1 and notification_kind = 'budget'`, [alice]);
    assert.equal(await push(budget.id), 'ready');
    await db.query('update public.notifications set budget_month = (budget_month - interval \'1 month\')::date where id = $1', [budget.id]);
    assert.equal(await push(budget.id), 'suppressed');
  });
});
