import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHoldingCents, parseHoldingMicros, summarizeInvestmentOpenLots } from '../packages/core/src/domain/holdings.ts';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const first = { id: '0deb0000-0000-4000-8000-000000000001', purchased_on: '2020-01-30', quantity_micros: 1300001,
  purchase_cost_cents: 8000, fees_cents: 25 };
const second = { id: '0deb0000-0000-4000-8000-000000000002', purchased_on: '2020-12-05', quantity_micros: 1,
  purchase_cost_cents: 150, fees_cents: 1 };
const position = { name: 'Example fund', ticker: 'EXM', asset_class: 'fund', currency: 'USD', quantity_micros: 1300002, cost_basis_cents: 8176 };

test('exact open-unit quantity and purchase fees reconcile without supplying a missing basis', () => {
  assert.equal(parseHoldingMicros('1.300001'), first.quantity_micros);
  assert.equal(parseHoldingMicros('1.3000001'), null);
  assert.equal(parseHoldingCents('90,071,992,547,409.91'), Number.MAX_SAFE_INTEGER);
  assert.equal(parseHoldingCents('90,071,992,547,409.92'), null);
  assert.deepEqual(summarizeInvestmentOpenLots(position, [first, second], position), {
    quantityMicros: 1300002, costCents: 8176, purchaseCostCents: 8150, feesCents: 26, quantityDifferenceMicros: 0,
    costDifferenceCents: 0, holdingChanged: false,
  });
  const drift = summarizeInvestmentOpenLots({ ...position, name: 'Different security', cost_basis_cents: null }, [first], position);
  assert.equal(drift.quantityDifferenceMicros, -1);
  assert.equal(drift.costDifferenceCents, null);
  assert.equal(drift.holdingChanged, true);
  assert.equal(summarizeInvestmentOpenLots(position, [{ ...first, purchase_cost_cents: Number.MAX_SAFE_INTEGER }]), null);
});

test('open lot writes use current owner, household, MFA and revisions, and preserve the holding and ledger', () => scenario(async (db) => {
  const [account] = await rows(db, `insert into accounts(household_id, owner_user_id, name, type, visibility, currency, current_balance_cents)
    values ($1,$2,'Brokerage','investment','family','USD',90100) returning id`, [home, owner]);
  const [holding] = await asUser(db, owner, () => rows(db, `insert into investment_holdings
    (account_id,create_request_id,name,ticker,asset_class,quantity_micros,unit_price_micros,price_as_of,cost_basis_cents)
    values ($1,'open-lot-demo-holding','Example fund','EXM','fund',1300002,72000000,'2021-01-02',8176)
    returning id,updated_at::text`, [account.id]));
  const read = () => rows(db, 'select holding_id,revision,reviewed_position,lots from investment_open_lot_journals');
  const save = (revision, lots, version = holding.updated_at, household = home) => rows(db, `select revision,reviewed_position,lots
    from save_investment_open_lots($1,$2,$3,$4,$5)`, [household, holding.id, version, revision, JSON.stringify(lots)]);
  const before = await rows(db, 'select to_jsonb(holding) as snapshot from investment_holdings holding where id=$1', [holding.id]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await read(), []);
    const [created] = await save(0, [first, second]);
    assert.deepEqual(created, { revision: 1, reviewed_position: position, lots: [second, first] });
    assert.deepEqual(await save(0, [second, first]), [created]);
    assert.equal((await read()).length, 1);
    await assert.rejects(save(0, [first]), { code: '40001' });
    for (const invalid of [
      [first, first], [{ ...first, quantity_micros: 0 }], [{ ...first, fees_cents: -1 }],
      [{ ...first, purchase_cost_cents: Number.MAX_SAFE_INTEGER }], [{ ...first, purchased_on: '2099-01-01' }],
      [{ ...first, account_id: account.id }],
    ]) await assert.rejects(save(1, invalid), { code: '22023' });
    await assert.rejects(rows(db, 'update investment_open_lot_journals set revision=10'), { code: '42501' });
  });
  assert.deepEqual(await rows(db, 'select to_jsonb(holding) as snapshot from investment_holdings holding where id=$1', [holding.id]), before);
  assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id=$1', [account.id]), [{ current_balance_cents: 90100 }]);
  assert.deepEqual(await rows(db, 'select count(*)::integer as n from transactions where account_id=$1', [account.id]), [{ n: 0 }]);

  for (const nonowner of [member, outsider]) await asUser(db, nonowner, async () => {
    if (nonowner === member) assert.deepEqual(await rows(db, 'select id from investment_holdings where id=$1', [holding.id]), [{ id: holding.id }]);
    assert.deepEqual(await read(), []);
    await assert.rejects(save(1, []), { code: '42501' });
  });

  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await read(), []);
    await assert.rejects(save(1, []), { code: '42501' });
  });
  await db.query('delete from auth.mfa_factors where user_id=$1', [owner]);

  await db.query('update accounts set is_hidden=true where id=$1', [account.id]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await read(), []);
    await assert.rejects(save(1, []), { code: '42501' });
  });
  await db.query('update accounts set is_hidden=false, deleted_at=now() where id=$1', [account.id]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await read(), []);
    await assert.rejects(save(1, []), { code: '42501' });
  });
  await db.query('update accounts set deleted_at=null, household_id=$2 where id=$1', [account.id, otherHome]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await read(), []);
    await assert.rejects(save(1, []), { code: '42501' });
  });
  assert.deepEqual(await asUser(db, outsider, read), []);

  await db.exec('reset request.jwt.claim.sub');
  await db.query('update accounts set owner_user_id=$2 where id=$1', [account.id, outsider]);
  await asUser(db, outsider, async () => {
    assert.deepEqual(await read(), []);
    assert.equal((await save(0, [first], holding.updated_at, otherHome))[0].revision, 1);
  });
  await db.exec('reset request.jwt.claim.sub');
  await db.query('update accounts set owner_user_id=$2 where id=$1', [account.id, owner]);
  assert.deepEqual(await asUser(db, outsider, read), []);

  await db.query("insert into household_members (household_id, user_id, role) values ($1,$2,'member')", [otherHome, owner]);
  await db.query('update profiles set household_id=$1 where id=$2', [otherHome, owner]);
  await asUser(db, owner, async () => {
    assert.equal((await read())[0].revision, 1);
    await assert.rejects(save(1, []), { code: '42501' });
    const [changed] = await rows(db, 'update investment_holdings set quantity_micros=1300003 where id=$1 returning updated_at::text', [holding.id]);
    await assert.rejects(save(1, [first], holding.updated_at, otherHome), { code: '40001' });
    const [reviewed] = await save(1, [first], changed.updated_at, otherHome);
    assert.equal(reviewed.reviewed_position.quantity_micros, 1300003);
    assert.equal(reviewed.revision, 2);
    const [cleared] = await save(2, [], changed.updated_at, otherHome);
    assert.deepEqual(cleared, { revision: 3, reviewed_position: null, lots: [] });
    assert.deepEqual(await save(2, [], changed.updated_at, otherHome), [cleared]);
    await assert.rejects(save(1, [first], changed.updated_at, otherHome), { code: '40001' });
    await rows(db, 'delete from investment_holdings where id=$1', [holding.id]);
  });
  assert.deepEqual(await read(), []);
}));
