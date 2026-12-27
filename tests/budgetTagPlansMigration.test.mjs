import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

async function save(db, household, tag, month, cap, prior) {
  const [plan] = await rows(db, 'select * from save_budget_tag_plan($1,$2,$3,$4,$5,$6)',
    [household, tag, month, cap, prior?.id ?? null, prior?.revision ?? null]);
  return plan;
}

const remove = (db, plan) => rows(db, 'select remove_budget_tag_plan($1,$2,$3)', [home, plan.id, plan.revision]);

test('tag caps are private, scoped to the current household and MFA, and require the current revision', () => scenario(async (db) => {
  const [tag, foreignTag] = await rows(db, "insert into tags (household_id,name) values ($1,'Vacation'),($2,'Other') returning id", [home, otherHome]);
  const month = '2027-02-01';
  let original;
  let updated;

  await asUser(db, owner, async () => {
    original = await save(db, home, tag.id, month, 25_000);
    assert.equal(original.revision, 1);
    assert.equal(original.cap_cents, 25_000);
    assert.equal(original.owner_user_id, owner);
    await assert.rejects(save(db, home, tag.id, month, 20_000), (error) => error.code === '40001');
    await assert.rejects(save(db, home, foreignTag.id, month, 10_000), /tag is unavailable/);
    await assert.rejects(save(db, home, tag.id, '2027-02-02', 10_000), /check constraint/);
    await assert.rejects(save(db, home, tag.id, '2027-03-01', -500), /check constraint/);
    updated = await save(db, home, tag.id, month, 30_000, original);
    assert.equal(updated.revision, 2);
    assert.equal(updated.cap_cents, 30_000);
    await assert.rejects(save(db, home, tag.id, month, 40_000, original), (error) => error.code === '40001');
    await assert.rejects(remove(db, original), (error) => error.code === '40001');
    await assert.rejects(rows(db, 'update budget_tag_plans set cap_cents = 5'), /permission denied/);
    await assert.rejects(rows(db, 'delete from budget_tag_plans'), /permission denied/);
    assert.equal((await save(db, home, tag.id, '2027-03-01', 0)).cap_cents, 0);
    assert.deepEqual(await rows(db, 'select * from budget_month_caps'), []);
    assert.deepEqual(await rows(db, 'select * from budget_category_plans'), []);
  });

  await asUser(db, member, async () => {
    assert.deepEqual(await rows(db, 'select * from budget_tag_plans'), []);
    await assert.rejects(save(db, home, tag.id, month, 25_000, updated), (error) => error.code === '40001');
    await assert.rejects(remove(db, updated), (error) => error.code === '40001');
    const own = await save(db, home, tag.id, month, 18_000);
    assert.deepEqual(await rows(db, 'select id from budget_tag_plans'), [{ id: own.id }]);
  });
  await asUser(db, outsider, async () => {
    assert.deepEqual(await rows(db, 'select * from budget_tag_plans'), []);
    await assert.rejects(save(db, home, tag.id, month, 20_000), (error) => error.code === '42501');
  });

  await db.query('insert into auth.mfa_factors(user_id,status) values ($1,$2)', [owner, 'verified']);
  await asUser(db, owner, async () => {
    assert.deepEqual(await rows(db, 'select * from budget_tag_plans'), []);
    await assert.rejects(save(db, home, tag.id, month, 50_000, updated), (error) => error.code === '42501');
  });
  await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);

  await db.query('delete from tags where id = $1', [tag.id]);
  await asUser(db, owner, async () => {
    const [archived] = await rows(db, 'select * from budget_tag_plans where id = $1', [updated.id]);
    assert.equal(archived.tag_id, null);
    assert.equal(archived.cap_cents, 30_000);
    assert.equal(archived.revision, 3);
    await assert.rejects(remove(db, updated), (error) => error.code === '40001');
    await remove(db, archived);
    assert.deepEqual(await rows(db, 'select * from budget_tag_plans where id = $1', [updated.id]), []);
  });
}));
