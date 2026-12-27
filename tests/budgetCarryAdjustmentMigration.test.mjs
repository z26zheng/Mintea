import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, cash, home, member, outsider, owner, rows, scenario } from './support/household.mjs';

const grocery = '92c00000-0000-4000-8000-000000000001';
const utilities = '92c00000-0000-4000-8000-000000000002';
const sourceMonth = '2024-01-01';
const destinationMonth = '2024-02-01';
const conflict = (error) => error.code === '40001';
const denied = (error) => error.code === '42501';

test('reviewed carry updates an early copy, preserves its base and replaces carry on later reviews', () => scenario(async (db) => {
  const [group] = await rows(db, 'insert into category_groups (household_id, name, type) values ($1, $2, $3) returning id',
    [home, 'Household spending', 'expense']);
  await db.query(`insert into categories (id, household_id, group_id, name, rollover_enabled)
    values ($1, $3, $4, 'Groceries', true), ($2, $3, $4, 'Utilities', true)`, [grocery, utilities, home, group.id]);
  await db.query(`insert into budget_category_plans (household_id, category_id, month, planned_cents, bucket_type)
    values ($1, $2, $4, 10000, 'flexible'), ($1, $3, $4, 8000, 'fixed')`, [home, grocery, utilities, sourceMonth]);
  const sourcePlans = await rows(db, `select category.id as category_id, category.updated_at::text as category_updated_at,
    plan.id as source_id, plan.updated_at::text as source_updated_at, plan.planned_cents
    from budget_category_plans plan join categories category on plan.category_id = category.id
    where plan.household_id = $1 and plan.month = $2 order by category.id`, [home, sourceMonth]);
  const baseCopies = sourcePlans.map((plan) => ({ ...plan, carry_forward_cents: 0, include_carry: false }));
  const copy = () => rows(db, 'select public.apply_reviewed_budget_copy($1, $2, $3, null) as changed',
    [home, destinationMonth, JSON.stringify(baseCopies)]);
  assert.deepEqual(await asUser(db, member, copy), [{ changed: 2 }]);

  const [[family], [privateAccount]] = await Promise.all([
    rows(db, `insert into accounts (household_id, owner_user_id, name, visibility, is_manual)
      values ($1, $2, 'Family USD', 'family', true) returning id`, [home, owner]),
    rows(db, `insert into accounts (household_id, owner_user_id, name, visibility, is_manual)
      values ($1, $2, 'Private USD', 'private', true) returning id`, [home, member]),
  ]);
  const post = async (amount, { account = family.id, currency = 'USD', pending = false, parent = null } = {}) => (await rows(db, `
    insert into transactions (household_id, account_id, category_id, date, description, amount_cents, currency, is_pending, parent_id)
    values ($1, $2, $3, '2024-01-15', 'Synthetic entry', $4, $5, $6, $7) returning id`,
  [home, account, grocery, amount, currency, pending, parent]))[0].id;
  const purchase = await post(-5000);
  const splitParent = await post(-1500);
  await post(-1500, { parent: splitParent });
  await post(500); // Categorized refund.
  await post(-2200, { account: cash, currency: 'CAD' });
  await post(-1000, { account: privateAccount.id });
  await post(-2500, { pending: true });

  const readRevision = (reader = member) => asUser(db, reader, async () => (await rows(db,
    'select public.read_budget_source_revision($1, $2, $3) as revision', [home, sourceMonth, '2024-01-31']))[0].revision);
  const review = async (category, plannedCents) => (await rows(db, `select c.id as category_id,
      c.updated_at::text as category_updated_at, src.id as source_id, src.updated_at::text as source_updated_at,
      dst.id as destination_id, dst.updated_at::text as destination_updated_at, $4::bigint as planned_cents
    from categories c join budget_category_plans src on src.category_id = c.id and src.month = $2
    join budget_category_plans dst on dst.category_id = c.id and dst.month = $3 where c.id = $1`,
  [category, sourceMonth, destinationMonth, plannedCents]))[0];
  const apply = (entries, revision, month = destinationMonth) => rows(db,
    'select public.apply_reviewed_budget_carry($1, $2, $3, $4) as changed', [home, month, JSON.stringify(entries), revision]);
  const plan = async (category) => (await rows(db, `select planned_cents, carry_forward_cents, bucket_type, updated_at::text as updated_at
    from budget_category_plans where category_id = $1 and month = $2`, [category, destinationMonth]))[0];

  const signature = 'public.apply_reviewed_budget_carry(uuid,date,jsonb,text)';
  assert.deepEqual(await rows(db, `select has_function_privilege('anon', $1, 'execute') as anon,
    has_function_privilege('service_role', $1, 'execute') as service,
    has_function_privilege('authenticated', $1, 'execute') as authenticated`, [signature]),
  [{ anon: false, service: false, authenticated: true }]);
  const [openMonth] = await asUser(db, member, () => rows(db,
    "select (public.budget_review_current_month($1) + interval '1 month')::date::text as month", [home]));
  let token = await readRevision();
  let reviewed = await review(grocery, 14000);
  await asUser(db, outsider, () => assert.rejects(apply([reviewed], token), denied));
  await db.query("insert into auth.mfa_factors values ($1, 'verified')", [member]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), denied));
  await db.query('delete from auth.mfa_factors where user_id = $1', [member]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token, openMonth.month), /previous month closes/));
  await asUser(db, member, () => assert.rejects(apply([reviewed, reviewed], token), /distinct existing limits/));
  await asUser(db, member, () => assert.rejects(apply([{ ...reviewed, planned_cents: 15000 }], token), conflict));
  const wrongSecond = await review(utilities, 14200);
  await asUser(db, member, () => assert.rejects(apply([reviewed, wrongSecond], token), conflict));
  assert.equal((await plan(grocery)).planned_cents, 10000, 'a later conflict rolls back earlier writes');

  // Private and foreign-currency entries cannot contribute to or invalidate this review.
  await post(-900, { account: cash, currency: 'CAD' });
  await post(-900, { account: privateAccount.id });
  assert.equal(await readRevision(), token);
  await db.query("update accounts set visibility = 'family' where id = $1", [privateAccount.id]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), conflict));
  await db.query("update accounts set visibility = 'private' where id = $1", [privateAccount.id]);
  await db.query("update categories set name = 'Weekly groceries' where id = $1", [grocery]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), conflict));
  reviewed = await review(grocery, 14000);
  await db.query("update budget_category_plans set bucket_type = 'fixed' where id = $1", [reviewed.destination_id]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), conflict));
  reviewed = await review(grocery, 14000);
  await db.query('update budget_category_plans set planned_cents = 11000 where id = $1', [reviewed.source_id]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), conflict));
  await db.query('update budget_category_plans set planned_cents = 10000 where id = $1', [reviewed.source_id]);
  reviewed = await review(grocery, 14000);
  await db.query('update transactions set amount_cents = -4900 where id = $1', [purchase]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), conflict));
  await db.query('update transactions set amount_cents = -5000 where id = $1', [purchase]);
  assert.equal(await readRevision(), token);

  await db.query(`insert into budget_irregular_targets (household_id, category_id, start_month, due_month, target_cents)
    values ($1, $2, $3, $3, 1000)`, [home, grocery, destinationMonth]);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), conflict));
  await db.query('delete from budget_irregular_targets where category_id = $1', [grocery]);
  assert.deepEqual(await asUser(db, member, () => apply([reviewed], token)), [{ changed: 1 }]);
  const applied = await plan(grocery);
  assert.deepEqual(applied, { planned_cents: 14000, carry_forward_cents: 4000, bucket_type: 'fixed', updated_at: applied.updated_at });
  assert.equal((await plan(utilities)).planned_cents, 8000);
  await asUser(db, member, () => assert.rejects(apply([reviewed], token), conflict));
  reviewed = await review(grocery, 14000);
  assert.deepEqual(await asUser(db, member, () => apply([reviewed], token)), [{ changed: 0 }]);
  assert.deepEqual(await plan(grocery), applied, 'a fresh no-op review leaves the revision unchanged');

  await db.query('update transactions set amount_cents = -4500 where id = $1', [purchase]);
  token = await readRevision();
  reviewed = await review(grocery, 14500);
  assert.deepEqual(await asUser(db, owner, () => apply([reviewed], token)), [{ changed: 1 }]);
  assert.deepEqual(await rows(db, `select planned_cents, carry_forward_cents from budget_category_plans where id = $1`,
    [reviewed.destination_id]), [{ planned_cents: 14500, carry_forward_cents: 4500 }]);

  // An independent edit sets a new February base. A later carry review preserves it.
  await db.query('update budget_category_plans set planned_cents = 12000 where id = $1', [reviewed.destination_id]);
  reviewed = await review(grocery, 16500);
  assert.deepEqual(await asUser(db, owner, () => apply([reviewed], token)), [{ changed: 1 }]);
  assert.deepEqual(await rows(db, `select planned_cents, carry_forward_cents from budget_category_plans where id = $1`,
    [reviewed.destination_id]), [{ planned_cents: 16500, carry_forward_cents: 4500 }]);

  await db.query('update transactions set amount_cents = -30000 where id = $1', [purchase]);
  token = await readRevision();
  reviewed = await review(grocery, 0);
  assert.deepEqual(await asUser(db, owner, () => apply([reviewed], token)), [{ changed: 1 }]);
  assert.deepEqual(await rows(db, `select planned_cents, carry_forward_cents from budget_category_plans where id = $1`,
    [reviewed.destination_id]), [{ planned_cents: 0, carry_forward_cents: -12000 }]);
}));
