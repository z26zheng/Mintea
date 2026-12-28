import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const mainLast = '20260809000600_notification_delivery.sql';
const contributionHistory = '20261221005200_savings_contribution_history.sql';
const merchantRescope = '20261221001000_account_scoped_merchants_and_rules.sql';
const subscriptionPriceHistory = '20261221046300_manual_subscription_price_history.sql';
const reviewedBillPayments = '20261224070000_review_private_bill_payments.sql';
const chronologicalActivity = '20261224080000_order_activity_by_recorded_time.sql';
const splitActivity = '20261224090000_preserve_purchase_time_for_splits.sql';
const monthlyPropertyConsent = '20261228074000_version_rentcast_monthly_consent.sql';
const id = (value) => `86200000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const ids = Object.fromEntries([
  'owner', 'member', 'household', 'item', 'checking', 'privateAccount', 'removedAccount',
  'home', 'incompleteHome', 'manualCredit', 'group', 'editedCategory', 'bankCategory',
  'soleMerchant', 'sharedMerchant', 'soleRule', 'ambiguousRule', 'soleMatch', 'sharedMatch', 'privateMatch',
  'editedPending', 'tag', 'notification', 'alreadySent', 'splitParent', 'splitFirst', 'splitSecond', 'untouchedPending',
  'providerMerchant', 'providerPending1', 'providerPending2', 'providerPending3', 'learnedCategory', 'subscription',
  'billPlan', 'billPayment', 'billPaymentRequest',
].map((key, index) => [key, id(index + 1)]));
const providerPending = [ids.providerPending1, ids.providerPending2, ids.providerPending3];
const providerMerchantName = 'Legacy provider market';
const providerBankDescription = 'LEGACY PROVIDER MARKET';

async function rows(db, sql, parameters = []) {
  return (await db.query(sql, parameters)).rows;
}

async function applyMigrations(db, files) {
  for (const file of files) {
    const sql = await readFile(new URL(file, migrations), 'utf8');
    try {
      await db.exec(sql);
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
    }
  }
}

async function asRole(db, role, user, run) {
  const claims = user ? { sub: user, aal: 'aal1' } : {};
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${role}`);
  try { return await run(); }
  finally { await db.exec('reset role; reset request.jwt.claims'); }
}

async function setUpSupabaseTables(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create role authenticator;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.users (
      id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb
    );
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
    create function auth.uid() returns uuid language sql stable as
    $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;

    create schema storage;
    create table storage.buckets (
      id text primary key, name text not null, public boolean not null,
      file_size_limit bigint, allowed_mime_types text[]
    );
    create table storage.objects (
      bucket_id text not null references storage.buckets(id), name text not null,
      primary key (bucket_id, name)
    );
    alter table storage.buckets enable row level security;
    alter table storage.objects enable row level security;
  `);
}

async function seedLegacyRecords(db) {
  await db.exec(`
    alter table auth.users disable trigger on_auth_user_created;
    insert into auth.users (id, email) values
      ('${ids.owner}', 'upgrade-owner@example.test'), ('${ids.member}', 'upgrade-member@example.test');
    alter table auth.users enable trigger on_auth_user_created;
    insert into households (id, name, timezone, plaid_environment)
      values ('${ids.household}', 'Synthetic family', 'America/Toronto', 'sandbox');
    insert into profiles (id, household_id, currency, timezone) values
      ('${ids.owner}', '${ids.household}', 'CAD', 'America/Toronto'),
      ('${ids.member}', '${ids.household}', 'USD', 'America/Toronto');
    insert into household_members (household_id, user_id, role) values
      ('${ids.household}', '${ids.owner}', 'owner'), ('${ids.household}', '${ids.member}', 'member');

    insert into plaid_items (id, household_id, owner_user_id, plaid_item_id, plaid_environment, transactions_cursor)
      values ('${ids.item}', '${ids.household}', '${ids.owner}', 'synthetic-item', 'sandbox', 'legacy-cursor');
    insert into accounts (id, household_id, owner_user_id, visibility, plaid_item_id, plaid_account_id,
                          name, type, currency, current_balance_cents, is_manual, is_asset, deleted_at)
    values
      ('${ids.checking}', '${ids.household}', '${ids.owner}', 'family', '${ids.item}', 'shared-checking',
        'Shared checking', 'depository', 'CAD', 350001, false, true, null),
      ('${ids.privateAccount}', '${ids.household}', '${ids.owner}', 'private', '${ids.item}', 'private-checking',
        'Private checking', 'depository', 'CAD', 5075, false, true, null),
      ('${ids.removedAccount}', '${ids.household}', '${ids.owner}', 'private', '${ids.item}', 'removed-checking',
        'Removed checking', 'depository', 'CAD', 4600, false, true, '2026-11-20'),
      ('${ids.home}', '${ids.household}', '${ids.owner}', 'private', null, null,
        'Synthetic home', 'real_estate', 'USD', 48005001, true, true, null),
      ('${ids.incompleteHome}', '${ids.household}', '${ids.owner}', 'private', null, null,
        'Incomplete home', 'real_estate', 'USD', 9350000, true, true, null),
      ('${ids.manualCredit}', '${ids.household}', '${ids.owner}', 'private', null, null,
        'Manual credit', 'credit', 'CAD', -4234, true, false, null);
    insert into property_details
      (account_id, household_id, address_line, city, state, postal_code, valuation_source,
       last_valuation_cents, last_valuation_low_cents, last_valuation_high_cents, last_valued_at)
    values ('${ids.home}', '${ids.household}', '1 Synthetic Avenue', 'Example', 'WA', '98000',
      'rentcast', 48005001, 47000000, 49000000, '2026-10-15T12:00:00Z');
    insert into account_balances (household_id, account_id, date, balance_cents) values
      ('${ids.household}', '${ids.home}', '2026-10-15', 48005001),
      ('${ids.household}', '${ids.checking}', '2026-11-10', 350001);

    insert into category_groups (id, household_id, name, type)
      values ('${ids.group}', '${ids.household}', 'Fixture expenses', 'expense');
    insert into categories (id, household_id, group_id, name) values
      ('${ids.editedCategory}', '${ids.household}', '${ids.group}', 'User choice'),
      ('${ids.bankCategory}', '${ids.household}', '${ids.group}', 'Provider category'),
      ('${ids.learnedCategory}', '${ids.household}', '${ids.group}', 'New user correction');
    insert into merchants (id, household_id, name, default_category_id, logo_url) values
      ('${ids.soleMerchant}', '${ids.household}', 'Verified merchant', '${ids.editedCategory}', null),
      ('${ids.sharedMerchant}', '${ids.household}', 'Ambiguous merchant', '${ids.editedCategory}', 'https://example.test/icon'),
      ('${ids.providerMerchant}', '${ids.household}', '${providerMerchantName}', null, null);
    insert into transactions
      (id, household_id, account_id, date, amount_cents, currency, description, original_description, merchant_id,
       merchant_overridden, category_id, plaid_transaction_id, is_pending, needs_review, created_at, updated_at)
    values
      ('${ids.soleMatch}', '${ids.household}', '${ids.checking}', '2026-10-11', -1250, 'CAD',
       'Customized description', 'SINGLE  MERCHANT', '${ids.soleMerchant}', true, '${ids.editedCategory}', 'sole-old', false, false, '2026-10-11', '2026-10-12'),
      ('${ids.sharedMatch}', '${ids.household}', '${ids.checking}', '2026-10-12', -2250, 'CAD',
       'Shared record', 'AMBIGUOUS MERCHANT', '${ids.sharedMerchant}', true, '${ids.editedCategory}', 'ambiguous-shared', false, false, '2026-10-12', '2026-10-13'),
      ('${ids.privateMatch}', '${ids.household}', '${ids.privateAccount}', '2026-10-12', -3250, 'CAD',
       'Private record', 'AMBIGUOUS MERCHANT', '${ids.sharedMerchant}', true, '${ids.editedCategory}', 'ambiguous-private', false, false, '2026-10-12', '2026-10-13'),
      ('${ids.editedPending}', '${ids.household}', '${ids.checking}', '2026-11-19', -4250, 'CAD',
       'Reviewed pending record', 'SINGLE MERCHANT', '${ids.soleMerchant}', false, null, 'pending-edited', true, false, '2026-11-19', '2026-11-20'),
      ('${ids.untouchedPending}', '${ids.household}', '${ids.checking}', '2026-11-19', -4250, 'CAD',
       'Provider text', 'SINGLE MERCHANT', '${ids.sharedMerchant}', false, null, 'pending-untouched', true, true, '2026-11-19', '2026-11-19');
    insert into transaction_rules
      (id, household_id, name, match_description, merchant_id, category_id, historical_application_count, last_applied_at) values
      ('${ids.soleRule}', '${ids.household}', 'Legacy verified', 'single merchant',
        '${ids.soleMerchant}', '${ids.editedCategory}', 4, '2026-10-12'),
      ('${ids.ambiguousRule}', '${ids.household}', 'Legacy ambiguous', 'ambiguous merchant',
        '${ids.sharedMerchant}', '${ids.editedCategory}', 7, '2026-10-13');

    insert into tags (id, household_id, name) values ('${ids.tag}', '${ids.household}', 'Legacy tag');
    insert into transaction_tags (household_id, transaction_id, tag_id)
      values ('${ids.household}', '${ids.editedPending}', '${ids.tag}');
    insert into transactions (id, household_id, account_id, date, amount_cents, currency, description)
      values ('${ids.splitParent}', '${ids.household}', '${ids.checking}', '2026-11-21', -21563, 'CAD', 'Split parent');
    insert into transactions (id, household_id, account_id, date, amount_cents, currency, description,
                              parent_id, category_id, notes)
    values
      ('${ids.splitFirst}', '${ids.household}', '${ids.checking}', '2026-11-21', -15000, 'CAD',
        'Split first', '${ids.splitParent}', '${ids.editedCategory}', 'Keep this note'),
      ('${ids.splitSecond}', '${ids.household}', '${ids.checking}', '2026-11-21', -6563, 'CAD',
        'Split second', '${ids.splitParent}', '${ids.bankCategory}', null);

    insert into notification_preferences (user_id, notification_kind, quiet_hours_start, quiet_hours_end, timezone)
      values ('${ids.owner}', 'connection-health', '21:00', '07:00', 'America/Toronto'),
        ('${ids.owner}', 'budget', null, null, 'America/Toronto');
    insert into notifications (id, household_id, recipient_user_id, notification_key, notification_class,
                               notification_kind, severity, icon, title, message, action_label, href, payload)
    values
      ('${ids.notification}', '${ids.household}', '${ids.owner}', 'legacy-bank', 'condition',
        'connection-health', 'warning', 'bank', 'Synthetic bank name', 'Reauthorize synthetic link',
        'View', '/accounts', '{"institution":"Synthetic bank name"}'),
      ('${ids.alreadySent}', '${ids.household}', '${ids.owner}', 'legacy-budget', 'condition',
        'budget', 'warning', 'wallet', 'Budget alert', 'Synthetic budget reached', 'View', '/budget', '{}');
    update notification_deliveries set status = 'sent', provider_id = 'synthetic-delivery'
      where notification_id = '${ids.alreadySent}';
  `);

  await db.query(`
    insert into transactions
      (id, household_id, account_id, date, amount_cents, currency, description, original_description,
       merchant_id, category_id, plaid_transaction_id, is_pending, needs_review, created_at, updated_at)
    select charge.id, $2::uuid, $3::uuid, current_date - 7 * charge.ordinality::int, -4200, 'CAD', $4, $5,
           $6::uuid, $7::uuid, charge.id::text, true, true, current_date - 30, current_date - 30
    from unnest($1::uuid[]) with ordinality charge(id, ordinality)
  `, [providerPending, ids.household, ids.privateAccount, providerMerchantName, providerBankDescription,
    ids.providerMerchant, ids.bankCategory]);
  // The old Plaid sync advances the normal revision when it changes bank fields.
  // Neither category nor review was touched by these provider-only updates.
  await db.query('update transactions set amount_cents = -4250, authorized_date = date where id = any($1::uuid[])', [providerPending]);
}

const posted = (fields) => ({
  operation: 'added',
  plaid_account_id: 'shared-checking',
  date: '2026-11-23',
  amount_cents: -4280,
  currency: 'CAD',
  original_description: 'SINGLE MERCHANT',
  merchant_name: 'Provider merchant',
  bank_category_id: ids.bankCategory,
  is_pending: false,
  ...fields,
});

async function syncPostedRecords(db, cursor, nextCursor, records) {
  return asRole(db, 'service_role', null, () => rows(db,
    'select * from apply_plaid_transaction_sync($1,$2,$3,$4,statement_timestamp(),$5,$6,$7)',
    [ids.item, ids.household, cursor, nextCursor, '[]', JSON.stringify(records), []],
  ));
}

test('a populated main database upgrades through every branch migration', async (t) => {
  const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
  try {
    await setUpSupabaseTables(db);
    const files = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort();
    const baseline = files.filter((name) => name <= mainLast);
    const upgrade = files.filter((name) => name > mainLast);
    const contributionIndex = upgrade.indexOf(contributionHistory);
    assert.equal(baseline.length, 19);
    assert.equal(baseline.at(-1), mainLast);
    assert.ok(contributionIndex > 0);
    await applyMigrations(db, baseline);
    await seedLegacyRecords(db);
    assert.deepEqual(await rows(db, 'select enabled, count(*)::int as rules from transaction_rules group by enabled'),
      [{ enabled: true, rules: 2 }]);
    assert.deepEqual(await rows(db, 'select status from notification_deliveries where notification_id = $1', [ids.notification]),
      [{ status: 'pending' }]);
    const rescopeIndex = upgrade.indexOf(merchantRescope);
    assert.ok(rescopeIndex > 0);
    await applyMigrations(db, upgrade.slice(0, rescopeIndex));
    await t.test('the temporary guard still records ordinary edits', async () => {
      const edit = (sql) => rows(db, sql, [ids.untouchedPending]);
      const statement = 'update transactions set merchant_id = null where id = $1 returning updated_at > created_at as advanced';
      await db.exec('begin; savepoint ordinary_edit');
      try {
        assert.deepEqual(await edit(statement), [{ advanced: true }]);
        await db.exec('rollback to ordinary_edit; create temporary table merchant_account_map (id uuid) on commit drop');
        await db.exec('savepoint other_data_changed');
        assert.deepEqual(await edit(
          "update transactions set merchant_id = null, notes = 'Synthetic edit' where id = $1 returning updated_at > created_at as advanced",
        ), [{ advanced: true }]);
        await db.exec('rollback to other_data_changed');
        assert.deepEqual(await asRole(db, 'authenticated', ids.owner, () => edit(statement)), [{ advanced: true }]);
      } finally {
        await db.exec('rollback');
      }
    });
    await applyMigrations(db, upgrade.slice(rescopeIndex, contributionIndex));
    const contributionRequest = 'upgrade-contribution-001';
    const goal = await asRole(db, 'authenticated', ids.owner, async () => {
      const [saved] = await rows(db, 'select id from save_savings_goal(null,null,$1,$2,$3,$4,$5,null)',
        ['upgrade-goal-request-001', 'Legacy savings', 10000, 500, 0]);
      await db.query('select * from record_savings_goal_contribution($1,$2,$3)',
        [saved.id, 215, contributionRequest]);
      return saved;
    });
    const subscriptionPriceIndex = upgrade.indexOf(subscriptionPriceHistory);
    assert.ok(subscriptionPriceIndex > contributionIndex);
    await applyMigrations(db, upgrade.slice(contributionIndex, subscriptionPriceIndex));
    const [subscription] = await rows(db, `
      insert into recurring_bill_plans (
        id, household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date, classification
      ) values ($1, $2, $3, $4, 'Legacy subscription', 1500, 'CAD', 'monthly', '2026-03-19', 'subscription')
      returning amount_cents::int, updated_at::text as revision
    `, [ids.subscription, ids.household, ids.owner, ids.checking]);
    const billPaymentIndex = upgrade.indexOf(reviewedBillPayments);
    assert.ok(billPaymentIndex > subscriptionPriceIndex);
    assert.equal(upgrade[billPaymentIndex - 1], '20261224060000_reverse_private_goal_contribution.sql');
    await applyMigrations(db, upgrade.slice(subscriptionPriceIndex, billPaymentIndex));
    await db.exec(`
      update mintea_deploy.backend set revision = repeat('9', 40);
      insert into notification_preferences (user_id, notification_kind, in_app_enabled, timezone)
        values ('${ids.owner}', 'bill-due', true, 'America/Toronto');
      insert into transactions (id, household_id, account_id, date, amount_cents, currency, description)
        select '${ids.billPayment}', id, '${ids.privateAccount}', (now() at time zone timezone)::date,
          -2450, 'CAD', 'Synthetic bill' from households where id = '${ids.household}';
      insert into recurring_bill_plans (id, household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date)
        select '${ids.billPlan}', id, '${ids.owner}', '${ids.privateAccount}', 'Synthetic bill',
          2450, 'CAD', 'weekly', (now() at time zone timezone)::date - 7 from households where id = '${ids.household}';
      insert into recurring_bill_occurrences (bill_id, nominal_date, status, moved_date, ignored_payment_ids)
        select id, anchor_date, 'paid', null, array['${ids.privateMatch}'::uuid] from recurring_bill_plans where id = '${ids.billPlan}'
        union all select id, anchor_date + 7, 'expected', anchor_date + 8, '{}'::uuid[]
          from recurring_bill_plans where id = '${ids.billPlan}';
    `);
    const storedSchedule = () => rows(db, `
      select status, nominal_date::text, moved_date::text, ignored_payment_ids, updated_at::text
      from recurring_bill_occurrences where bill_id = $1 order by nominal_date
    `, [ids.billPlan]);
    const storedPayment = () => rows(db, 'select to_jsonb(payment) as ledger from transactions payment where id = $1', [ids.billPayment]);
    const nextReminder = async () => (await rows(db, `
      select plan.id as plan_id, mark.nominal_date::text, mark.moved_date::text as due_date,
        plan.updated_at::text as plan_revision, mark.updated_at::text as occurrence_revision
      from recurring_bill_plans plan join recurring_bill_occurrences mark on mark.bill_id = plan.id
      where plan.id = $1 and mark.status = 'expected'
    `, [ids.billPlan]))[0];
    const confirmReminder = (candidate) => rows(db,
      'select plan_id, nominal_date::text, due_date::text from confirm_bill_reminder_candidates($1)', [JSON.stringify([candidate])]);
    const previousSchedule = await storedSchedule();
    const previousPayment = await storedPayment();
    const queuedReminder = await nextReminder();
    const confirmedReminder = { plan_id: ids.billPlan, nominal_date: queuedReminder.nominal_date, due_date: queuedReminder.due_date };
    assert.deepEqual(await asRole(db, 'authenticated', ids.owner, () => confirmReminder(queuedReminder)), [confirmedReminder]);
    assert.deepEqual(await rows(db, 'select public.mintea_release_version() as value'), [{ value: `20261224060000@${'9'.repeat(40)}` }]);
    const activityIndex = upgrade.indexOf(chronologicalActivity);
    assert.equal(activityIndex, billPaymentIndex + 1);
    await applyMigrations(db, upgrade.slice(billPaymentIndex, activityIndex));

    await t.test('the bill match upgrade preserves paid, ignored and moved marks without creating a payment link', async () => {
      assert.deepEqual(await rows(db, 'select public.mintea_release_version() as value'), [{ value: '20261224070000' }]);
      assert.deepEqual(await storedSchedule(), previousSchedule);
      assert.deepEqual(await storedPayment(), previousPayment);
      const linkedPayments = () => rows(db, 'select bill_id, payment_id from read_reviewed_bill_payment_matches($1)', [ids.household]);
      assert.deepEqual(await asRole(db, 'authenticated', ids.owner, linkedPayments), []);
      const reviewed = await asRole(db, 'authenticated', ids.owner, async () => {
        assert.deepEqual(await confirmReminder(queuedReminder), [confirmedReminder]);
        return rows(db, `
          select bill_id, payment_id, plan_revision::text, occurrence_revision::text,
            payment_revision::text, review_token from list_reviewed_bill_payment_candidates($1,$2,$3,20)
        `, [ids.household, ids.billPlan, queuedReminder.nominal_date]);
      });
      assert.deepEqual(reviewed.map(({ bill_id, payment_id }) => [bill_id, payment_id]), [[ids.billPlan, ids.billPayment]]);
      const [payment] = reviewed;
      await asRole(db, 'authenticated', ids.owner, async () => {
        const receipt = await rows(db, `
          select bill_id, payment_id from save_reviewed_bill_payment_match($1,$2,$3,$4,$5,$6,$7,$8,false,$9)
        `, [ids.household, ids.billPlan, queuedReminder.nominal_date, payment.plan_revision,
          payment.occurrence_revision, payment.payment_id, payment.payment_revision, payment.review_token, ids.billPaymentRequest]);
        assert.deepEqual(receipt, [{ bill_id: ids.billPlan, payment_id: ids.billPayment }]);
        assert.deepEqual(await linkedPayments(), receipt);
        assert.deepEqual(await confirmReminder(queuedReminder), []);
        assert.deepEqual(await confirmReminder(await nextReminder()), []);
      });
      assert.deepEqual(await asRole(db, 'authenticated', ids.member, linkedPayments), []);
      assert.deepEqual(await storedSchedule(), previousSchedule);
      assert.deepEqual(await storedPayment(), previousPayment);
      await db.query('update transactions set is_hidden = true where id = $1', [ids.billPayment]);
      assert.deepEqual(await asRole(db, 'authenticated', ids.owner, linkedPayments), []);
      const reminderAfterCorrection = await nextReminder();
      assert.deepEqual(await asRole(db, 'authenticated', ids.owner, () => confirmReminder(reminderAfterCorrection)), [confirmedReminder]);
    });

    await t.test('the Activity upgrade clears the previously verified bill payment release revision', async () => {
      const previousRevision = '9'.repeat(40);
      await db.query('update mintea_deploy.backend set revision = $1', [previousRevision]);
      assert.deepEqual(await rows(db, 'select public.mintea_release_version() as value'),
        [{ value: `20261224070000@${previousRevision}` }]);
      await applyMigrations(db, [chronologicalActivity]);
      assert.deepEqual(await rows(db, 'select public.mintea_release_version() as value'), [{ value: '20261224080000' }]);
    });
    const splitIndex = upgrade.indexOf(splitActivity);
    assert.equal(splitIndex, activityIndex + 1);
    await t.test('split ordering retires the earlier Activity client revision', async () => {
      await db.query('update mintea_deploy.backend set revision = $1', ['1'.repeat(40)]);
      await applyMigrations(db, [splitActivity]);
      assert.deepEqual(await rows(db, 'select public.mintea_release_version() as value'), [{ value: '20261224090000' }]);
      assert.deepEqual(await storedSchedule(), previousSchedule);
    });
    const monthlyConsentIndex = upgrade.indexOf(monthlyPropertyConsent);
    assert.ok(monthlyConsentIndex > splitIndex);
    await applyMigrations(db, upgrade.slice(splitIndex + 1, monthlyConsentIndex));
    const [legacyConsent] = await rows(db, `
      update property_details set rentcast_consent_at = last_valued_at where account_id = $1
      returning rentcast_consent_at
    `, [ids.home]);
    assert.equal(legacyConsent.rentcast_consent_at.toISOString(), '2026-10-15T12:00:00.000Z');
    await applyMigrations(db, upgrade.slice(monthlyConsentIndex));

    await t.test('existing manual subscriptions keep their revision and can retain previous prices', async () => {
      const [upgraded] = await rows(db, `
        select amount_cents::int, updated_at::text as revision, subscription_price_history as history
        from recurring_bill_plans where id = $1
      `, [ids.subscription]);
      assert.deepEqual(upgraded, { ...subscription, history: [] });
      const [{ today }] = await rows(db, "select (now() at time zone 'America/Toronto')::date::text as today");
      const [edited] = await asRole(db, 'authenticated', ids.owner, () => rows(db, `
        update recurring_bill_plans set amount_cents = 2000
        where id = $1 and updated_at = $2 returning subscription_price_history as history
      `, [ids.subscription, upgraded.revision]));
      assert.deepEqual(edited.history, [{ before: today, amount_cents: 1500 }]);
    });

    await t.test('migrated rules stay active only with a corroborated account, and sync honors that scope', async () => {
      assert.deepEqual(await rows(db, `
        select id, account_id, enabled, historical_application_count, last_applied_at, match_direction
        from transaction_rules order by id
      `), [
        { id: ids.soleRule, account_id: ids.checking, enabled: true, historical_application_count: 0, last_applied_at: null, match_direction: 'any' },
        { id: ids.ambiguousRule, account_id: null, enabled: false, historical_application_count: 0, last_applied_at: null, match_direction: 'any' },
      ]);
      const scoped = await rows(db, `
        select t.account_id, m.account_id as merchant_account_id, m.id as merchant_id, m.logo_url, m.default_category_id
        from transactions t join merchants m on m.id = t.merchant_id where t.id in ($1,$2)
        order by t.account_id
      `, [ids.sharedMatch, ids.privateMatch]);
      assert.equal(scoped.length, 2);
      assert.notEqual(scoped[0].merchant_id, scoped[1].merchant_id);
      for (const merchant of scoped) {
        assert.equal(merchant.account_id, merchant.merchant_account_id);
        assert.equal(merchant.logo_url, null);
        assert.equal(merchant.default_category_id, null);
      }
      await asRole(db, 'authenticated', ids.member, async () => {
        assert.deepEqual(await rows(db, 'select id from transaction_rules'), [{ id: ids.soleRule }]);
        assert.deepEqual(await rows(db, 'select id from transactions where id in ($1,$2)', [ids.sharedMatch, ids.privateMatch]),
          [{ id: ids.sharedMatch }]);
        assert.deepEqual(await rows(db, 'select account_id from property_details'), []);
      });

      assert.deepEqual(await syncPostedRecords(db, 'legacy-cursor', 'upgraded-cursor', [
        posted({ plaid_transaction_id: 'sole-after-upgrade' }),
        posted({ plaid_transaction_id: 'ambiguous-after-upgrade', original_description: 'AMBIGUOUS MERCHANT' }),
        posted({ plaid_transaction_id: 'posted-edited', pending_transaction_id: 'pending-edited' }),
        posted({ plaid_transaction_id: 'posted-untouched', pending_transaction_id: 'pending-untouched' }),
        posted({ plaid_transaction_id: 'removed-after-upgrade', plaid_account_id: 'removed-checking' }),
      ]), [
        { applied: true, added: 2, modified: 2, removed: 0, accounts_imported: 0 },
      ]);
      assert.deepEqual(await rows(db, `
        select plaid_transaction_id, category_id, needs_review, merchant_overridden
        from transactions where plaid_transaction_id in ('sole-after-upgrade', 'ambiguous-after-upgrade')
        order by plaid_transaction_id
      `), [
        { plaid_transaction_id: 'ambiguous-after-upgrade', category_id: ids.bankCategory, needs_review: true, merchant_overridden: false },
        { plaid_transaction_id: 'sole-after-upgrade', category_id: ids.editedCategory, needs_review: false, merchant_overridden: true },
      ]);
      assert.deepEqual(await rows(db, `
        select plaid_transaction_id, is_pending, category_id, needs_review, category_overridden, review_overridden
        from transactions where id = $1
      `, [ids.editedPending]), [{
        plaid_transaction_id: 'posted-edited', is_pending: false, category_id: null,
        needs_review: false, category_overridden: true, review_overridden: true,
      }]);
      assert.deepEqual(await rows(db, 'select tag_id from transaction_tags where transaction_id = $1', [ids.editedPending]), [{ tag_id: ids.tag }]);
      assert.deepEqual(await rows(db, "select id from transactions where plaid_transaction_id = 'removed-after-upgrade'"), []);
      assert.deepEqual(await rows(db, 'select transactions_cursor from plaid_items where id = $1', [ids.item]),
        [{ transactions_cursor: 'upgraded-cursor' }]);
    });

    await t.test('merchant rescoping does not mark untouched pending records as user overrides', async () => {
      assert.deepEqual(await rows(db, `
        select count(*)::int as remaining_triggers from pg_trigger
        where tgrelid = 'transactions'::regclass and tgname = 'zz_preserve_pending_merchant_rescope_revision'
      `), [{ remaining_triggers: 0 }]);
      assert.deepEqual(await rows(db, `
        select to_regprocedure('public.preserve_pending_merchant_rescope_revision()') as remaining_function
      `), [{ remaining_function: null }]);
      assert.deepEqual(await rows(db, `
        select plaid_transaction_id, is_pending, category_id, needs_review, category_overridden, review_overridden
        from transactions where id = $1
      `, [ids.untouchedPending]), [{
        plaid_transaction_id: 'posted-untouched', is_pending: false, category_id: ids.editedCategory,
        needs_review: false, category_overridden: false, review_overridden: false,
      }]);
    });

    await t.test('legacy bank edits preserve an ambiguous pending category without teaching it', async () => {
      const pending = await rows(db, 'select id, date::text from transactions where id = any($1::uuid[])', [providerPending]);
      const [{ today }] = await rows(db, 'select current_date::text as today');
      const matchingPurchase = (fields) => posted({
        plaid_account_id: 'private-checking', original_description: providerBankDescription,
        merchant_name: providerMerchantName, bank_category_id: ids.editedCategory, ...fields,
      });
      const targetPlaidId = 'legacy-provider-comparison';
      assert.deepEqual(await syncPostedRecords(db, 'upgraded-cursor', 'provider-comparison-cursor', [
        ...pending.map(({ id, date }) => matchingPurchase({ date, pending_transaction_id: id, plaid_transaction_id: `posted-${id}` })),
        matchingPurchase({ date: today, plaid_transaction_id: targetPlaidId }),
      ]), [{ applied: true, added: 1, modified: 3, removed: 0, accounts_imported: 0 }]);

      const preserved = await rows(db, `
        select id, updated_at::text, category_id, category_overridden, needs_review, review_overridden, merchant_overridden, is_pending
        from transactions where id = any($1::uuid[]) order by id
      `, [providerPending]);
      assert.deepEqual(preserved.map(({ updated_at: _revision, ...row }) => row), providerPending.map((id) => ({
        id, category_id: ids.bankCategory, category_overridden: true, needs_review: true,
        review_overridden: true, merchant_overridden: false, is_pending: false,
      })));
      assert.deepEqual(await rows(db, 'select * from transaction_category_corrections where transaction_id = any($1::uuid[])',
        [providerPending]), []);

      const [candidate] = await rows(db, 'select id, updated_at::text from transactions where plaid_transaction_id = $1', [targetPlaidId]);
      await asRole(db, 'authenticated', ids.owner, async () => {
        const suggest = () => rows(db, 'select * from transaction_category_suggestion($1,$2)', [candidate.id, candidate.updated_at]);
        assert.deepEqual(await suggest(), []);
        assert.deepEqual(await rows(db, 'select * from transaction_rule_suggestions() where bank_description = $1',
          [providerBankDescription]), []);

        for (const entry of preserved) {
          await rows(db, "select * from save_transaction_edit($1,$2,jsonb_build_object('category_id',$3::uuid))",
            [entry.id, entry.updated_at, ids.learnedCategory]);
        }
        assert.deepEqual(await suggest(), [{ category_id: ids.learnedCategory, correction_count: 3 }]);
      });
    });

    await t.test('legacy automated property estimates keep history and require current consent', async () => {
      const [existing] = await rows(db, `
        select valuation_source, last_valuation_cents, last_valuation_low_cents, last_valuation_high_cents,
               last_valued_at, rentcast_consent_at, updated_at::text from property_details where account_id = $1
      `, [ids.home]);
      assert.equal(existing.valuation_source, 'rentcast');
      assert.equal(existing.last_valuation_cents, 48005001);
      assert.equal(existing.last_valuation_low_cents, 47000000);
      assert.equal(existing.last_valuation_high_cents, 49000000);
      assert.equal(existing.last_valued_at.toISOString(), '2026-10-15T12:00:00.000Z');
      assert.equal(existing.rentcast_consent_at, null);
      assert.deepEqual(await rows(db, 'select date::text, balance_cents from account_balances where account_id = $1', [ids.home]),
        [{ date: '2026-10-15', balance_cents: 48005001 }]);
      const save = (bulk, revision = existing.updated_at) => asRole(db, 'service_role', null, () => db.query(
        'select save_rentcast_property_value($1,$2,$3,$4,$5,$6,$7,true,$8)',
        [ids.household, ids.home, ids.owner, revision, 48200201, 47200000, 49200000, bulk],
      ));
      await assert.rejects(save(true), { code: '40001' });
      assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id = $1', [ids.home]),
        [{ current_balance_cents: 48005001 }]);
      await save(false);
      const storedValue = () => rows(db, `
        select a.current_balance_cents, p.rentcast_consent_at, p.updated_at::text
        from property_details p join accounts a on a.id = p.account_id where a.id = $1
      `, [ids.home]);
      const [saved] = await storedValue();
      assert.equal(saved.current_balance_cents, 48200201);
      assert.equal(saved.rentcast_consent_at, null);
      assert.deepEqual(await rows(db, 'select id from mintea_property_estimates.monthly_consents where account_id = $1', [ids.home]), []);
      await assert.rejects(save(true, saved.updated_at), { code: '40001' });
      assert.deepEqual(await storedValue(), [saved]);
      assert.deepEqual(await rows(db, `
        select address_line, last_valuation_cents, valuation_source, rentcast_consent_at from property_details where account_id = $1
      `, [ids.incompleteHome]), [{ address_line: '', last_valuation_cents: 9350000, valuation_source: 'manual', rentcast_consent_at: null }]);
    });

    await t.test('balances, reporting settings and split metadata carry over', async () => {
      assert.deepEqual(await rows(db, 'select default_currency, timezone from households where id = $1', [ids.household]),
        [{ default_currency: 'CAD', timezone: 'America/Toronto' }]);
      assert.deepEqual(await rows(db, 'select date::text, balance_cents from account_balances where account_id = $1', [ids.checking]),
        [{ date: '2026-11-10', balance_cents: 350001 }]);
      assert.deepEqual(await rows(db, `
        select a.name, s.balance_cents, s.date = (s.created_at at time zone h.timezone)::date as reporting_today
        from account_balances s join accounts a on a.id = s.account_id join households h on h.id = a.household_id
        where a.id in ($1,$2) order by a.name
      `, [ids.incompleteHome, ids.manualCredit]), [
        { name: 'Incomplete home', balance_cents: 9350000, reporting_today: true },
        { name: 'Manual credit', balance_cents: -4234, reporting_today: true },
      ]);
      assert.deepEqual(await rows(db, 'select has_splits from transactions where id = $1', [ids.splitParent]),
        [{ has_splits: true }]);
      assert.deepEqual(await rows(db, 'select amount_cents, currency, category_id, notes from transactions where parent_id = $1 order by id', [ids.splitParent]), [
        { amount_cents: -15000, currency: 'CAD', category_id: ids.editedCategory, notes: 'Keep this note' },
        { amount_cents: -6563, currency: 'CAD', category_id: ids.bankCategory, notes: null },
      ]);
    });

    await t.test('existing contribution requests get stable, private history IDs', async () => {
      const history = () => rows(db, 'select * from list_savings_contributions($1,null,50,$2)', [ids.household, goal.id]);
      const [previous] = await asRole(db, 'authenticated', ids.owner, history);
      assert.deepEqual(Object.keys(previous).sort(), ['amount_cents', 'created_at', 'goal_id', 'id']);
      assert.equal(previous.goal_id, goal.id);
      assert.equal(previous.amount_cents, 215);
      assert.match(previous.id, /^[a-f0-9-]{36}$/);
      const check = () => rows(db, 'select check_savings_contribution($1,$2,$3,$4) as id',
        [ids.household, goal.id, contributionRequest, 215]);
      await asRole(db, 'authenticated', ids.owner, async () => {
        const receipts = () => rows(db, 'select * from list_unread_savings_contributions($1)', [ids.household]);
        assert.deepEqual(await receipts(), [], 'Earlier contributions do not acquire new unread receipts.');
        assert.deepEqual(await check(), [{ id: previous.id }]);
        assert.deepEqual(await rows(db, 'select saved_cents from record_savings_goal_contribution($1,$2,$3)',
          [goal.id, 215, contributionRequest]), [{ saved_cents: 715 }]);
        assert.deepEqual(await rows(db, 'select saved_cents from record_reviewed_savings_contribution($1,$2,$3,$4,$5)',
          [ids.household, goal.id, 1, 215, contributionRequest]), [{ saved_cents: 715 }]);
        assert.deepEqual(await receipts(), []);
        assert.deepEqual(await history(), [previous]);
      });
      assert.deepEqual(await asRole(db, 'authenticated', ids.member, history), []);
      assert.deepEqual(await asRole(db, 'authenticated', ids.member, check), [{ id: null }]);
    });

    await t.test('unconsented queued mail is suppressed and completed delivery history is retained', async () => {
      assert.deepEqual(await rows(db, `
        select notification_kind, email_enabled, in_app_enabled, quiet_hours_start::text, quiet_hours_end::text, timezone
        from notification_preferences order by notification_kind
      `), [
        { notification_kind: 'bill-due', email_enabled: false, in_app_enabled: true, quiet_hours_start: null, quiet_hours_end: null, timezone: 'America/Toronto' },
        { notification_kind: 'budget', email_enabled: false, in_app_enabled: true, quiet_hours_start: null, quiet_hours_end: null, timezone: 'America/Toronto' },
        { notification_kind: 'connection-health', email_enabled: false, in_app_enabled: true, quiet_hours_start: '21:00:00', quiet_hours_end: '07:00:00', timezone: 'America/Toronto' },
      ]);
      assert.deepEqual(await rows(db, `
        select notification_id, status, provider_id from notification_deliveries
        where notification_id in ($1,$2) order by notification_id
      `, [ids.notification, ids.alreadySent]), [
        { notification_id: ids.notification, status: 'suppressed', provider_id: null },
        { notification_id: ids.alreadySent, status: 'sent', provider_id: 'synthetic-delivery' },
      ]);
      assert.deepEqual(await rows(db, "select id from notification_deliveries where status in ('pending', 'sending', 'failed')"), []);
      assert.deepEqual(await rows(db, 'select title, payload, resolved_at is not null as resolved from notifications where id = $1', [ids.notification]),
        [{ title: 'Review your connections', payload: {}, resolved: true }]);
    });
  } finally {
    await db.close();
  }
});
