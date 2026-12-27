import assert from 'node:assert/strict';
import test from 'node:test';

import { isInvestmentSaleHolding, reviewInvestmentSaleLots } from '../packages/core/src/domain/investmentDisposals.ts';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const saleId = '598c0000-0000-4000-8000-000000000001';
const otherSaleId = '598c0000-0000-4000-8000-000000000002';
const first = { id: 'c5850000-0000-4000-8000-000000000001', purchased_on: '2020-02-10', quantity_micros: 2000001,
  purchase_cost_cents: 12400, fees_cents: 99 };
const second = { id: 'c5850000-0000-4000-8000-000000000002', purchased_on: '2020-03-10', quantity_micros: 1,
  purchase_cost_cents: 301, fees_cents: 0 };
const late = { id: 'c5850000-0000-4000-8000-000000000003', purchased_on: '2020-06-20', quantity_micros: 5,
  purchase_cost_cents: 101, fees_cents: 1 };
const original = [late, second, first];
const sale = { trade_date: '2020-05-20', quantity_micros: 1000001, cost_basis_cents: 6471 };
const picks = [
  { lot_id: first.id, quantity_micros: 1000000, purchase_cost_cents: 6100, fees_cents: 70 },
  { lot_id: second.id, quantity_micros: 1, purchase_cost_cents: 301, fees_cents: 0 },
];
const after = [late, { ...first, quantity_micros: 1000001, purchase_cost_cents: 6300, fees_cents: 29 }];

test('specific lot evidence reconciles exact quantities, purchase costs and fees', () => {
  const result = reviewInvestmentSaleLots(sale, original, picks);
  assert.deepEqual([result.matches, result.soldQuantity, result.soldBasis, result.remainingQuantity, result.remainingBasis],
    [true, 1000001n, 6471n, 1000006n, 6431n]);
  assert.equal(reviewInvestmentSaleLots({ ...sale, cost_basis_cents: null }, original, picks).unassignedBasis, null);
  assert.equal(reviewInvestmentSaleLots({ ...sale, cost_basis_cents: 6472 }, original, picks).matches, false);
  assert.equal(reviewInvestmentSaleLots(sale, original, [...picks, picks[0]]), null);
  assert.equal(reviewInvestmentSaleLots(sale, original, [{ ...picks[1], purchase_cost_cents: 300 }]), null);
  assert.equal(reviewInvestmentSaleLots(sale, original, [{ ...picks[1], lot_id: late.id }]), null);
  const security = { account_id: 'one', currency: 'USD', ticker: 'EXM', security_name: 'Broker label' };
  assert.equal(isInvestmentSaleHolding(security, { ...security, name: 'Holding label' }), true);
  assert.equal(isInvestmentSaleHolding(security, { ...security, name: 'Holding label', account_id: 'two' }), false);
  assert.equal(isInvestmentSaleHolding(security, { ...security, currency: 'EUR', name: 'Holding label' }), false);
  assert.equal(isInvestmentSaleHolding({ ...security, ticker: null }, { ...security, name: 'broker  label' }), true);
});

test('the private reconciliation applies once, supports reviewed undo and release, and preserves the ledger', () => scenario(async (db) => {
  const [account, otherAccount] = await rows(db, 'insert into accounts(household_id,owner_user_id,name,type,is_asset,visibility,currency,current_balance_cents) '
    + "values ($1,$2,'Brokerage','investment',true,'family','USD',65000), ($1,$2,'Another account','investment',true,'private','USD',22300) "
    + 'returning id,updated_at::text', [home, owner]);
  const addHolding = (id, name, ticker, nonce) => rows(db,
    'insert into investment_holdings(account_id,create_request_id,name,ticker,asset_class,quantity_micros,unit_price_micros,price_as_of,cost_basis_cents) '
    + "values ($1,$2,$3,$4,'fund',2000007,12000000,'2020-08-01',12902) returning id,updated_at::text", [id, nonce, name, ticker]);
  const [holding, other, different] = await asUser(db, owner, async () => ([
    ...await addHolding(account.id, 'Example Holding', 'EXM', 'sale-reconciliation-1'),
    ...await addHolding(otherAccount.id, 'Example Holding', 'EXM', 'sale-reconciliation-2'),
    ...await addHolding(account.id, 'Another Holding', 'DIFF', 'sale-reconciliation-3'),
  ]));
  const saveJournal = (rev, lots, target = holding) => rows(db, 'select revision,lots from save_investment_open_lots($1,$2,$3,$4,$5)',
    [home, target.id, target.updated_at, rev, JSON.stringify(lots)]);
  const writeSale = (overrides = {}) => {
    const input = { id: saleId, rev: 0, quantity: sale.quantity_micros, basis: sale.cost_basis_cents, void: false, ...overrides };
    return rows(db, "select * from save_investment_disposal($1,$2,$3,$4,$5,'USD','2020-05-20','Broker Fund','EXM',$6,7500,200,$7,$8)",
      [home, account.id, account.updated_at, input.id, input.rev, input.quantity, input.basis, input.void]);
  };
  const reconcile = (overrides = {}) => {
    const input = { household: home, account: account.id, accountVersion: account.updated_at, sale: saleId, saleRevision: 1,
      action: 'apply', holding: holding.id, holdingVersion: holding.updated_at, journalRevision: 1, allocations: picks, ...overrides };
    return rows(db, 'select revision,lot_reconciliation,cost_basis_cents from reconcile_investment_sale_lots($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [input.household, input.account, input.accountVersion, input.sale, input.saleRevision, input.action,
        input.holding, input.holdingVersion, input.journalRevision, JSON.stringify(input.allocations)]);
  };
  const list = (household = home) => rows(db, 'select id,lot_reconciliation from list_investment_disposals($1,null,null,20)', [household]);
  const read = () => rows(db, 'select revision,lots from investment_open_lot_journals where holding_id=$1', [holding.id]);
  const position = await rows(db, 'select to_jsonb(h) as value from investment_holdings h where id=$1', [holding.id]);
  const undo = { action: 'undo', allocations: null };
  const release = { action: 'release', allocations: null, holding: null, holdingVersion: null, journalRevision: null };

  await asUser(db, owner, async () => {
    await saveJournal(0, original);
    await saveJournal(0, original, different);
    await writeSale();
    await assert.rejects(reconcile({ holding: other.id, holdingVersion: other.updated_at }), { code: '42501' });
    await assert.rejects(reconcile({ holding: different.id, holdingVersion: different.updated_at }), { code: '22023' });
    for (const stale of [{ saleRevision: 2 }, { accountVersion: '2020-01-01' }, { holdingVersion: '2020-01-01' }, { journalRevision: 0 }]) {
      await assert.rejects(reconcile(stale), { code: '40001' });
    }
    for (const bad of [
      [], [picks[0]], [...picks, picks[0]], [picks[0], { ...picks[1], purchase_cost_cents: 300 }],
      [{ ...picks[0], purchase_cost_cents: 1 }, picks[1]], [picks[0], { ...picks[1], lot_id: late.id }],
    ]) await assert.rejects(reconcile({ allocations: bad }), { code: '22023' });
    assert.deepEqual(await read(), [{ revision: 1, lots: original }]);

    const [applied] = await reconcile();
    assert.equal(applied.revision, 2);
    assert.equal(applied.lot_reconciliation.status, 'applied');
    assert.equal(applied.lot_reconciliation.selected_basis_cents, '6471');
    assert.equal(applied.lot_reconciliation.open_basis_after_cents, '6431');
    assert.equal(applied.lot_reconciliation.open_quantity_after_micros, '1000006');
    assert.deepEqual(await read(), [{ revision: 2, lots: after }]);
    assert.deepEqual(await reconcile({ allocations: [...picks].reverse() }), [applied]);
    await assert.rejects(reconcile({ saleRevision: 2, journalRevision: 2 }), { code: '40001' });
    await assert.rejects(writeSale({ rev: 2, quantity: 1 }), { code: '40001' });
    await assert.rejects(writeSale({ rev: 2, void: true }), { code: '40001' });
  });

  await asUser(db, member, async () => {
    assert.deepEqual(await list(), []);
    assert.deepEqual(await read(), []);
    await assert.rejects(reconcile(), { code: '42501' });
  });
  const [familyExit] = await asUser(db, owner, () => rows(db, 'select status,blockers from preview_family_exit($1)', [home]));
  assert.equal(familyExit.status, 'blocked');
  assert.ok(familyExit.blockers.includes('accounts') && familyExit.blockers.includes('activity_records'));
  await asUser(db, outsider, () => assert.rejects(reconcile({ household: otherHome }), { code: '42501' }));
  await db.query("insert into auth.mfa_factors values ($1, 'verified')", [owner]);
  await asUser(db, owner, async () => {
    await assert.rejects(reconcile({ ...undo, saleRevision: 2, journalRevision: 2 }), { code: '42501' });
    await assert.rejects(reconcile({ ...release, saleRevision: 2 }), { code: '42501' });
    await assert.rejects(list(), { code: '42501' });
  });
  await db.query('delete from auth.mfa_factors where user_id=$1', [owner]);

  await asUser(db, owner, async () => {
    const undoInput = { ...undo, saleRevision: 2, journalRevision: 2 };
    const [undone] = await reconcile(undoInput);
    assert.equal(undone.lot_reconciliation.status, 'undone');
    assert.deepEqual(await read(), [{ revision: 3, lots: original }]);
    assert.deepEqual(await reconcile(undoInput), [undone]);
    await reconcile({ saleRevision: 3, journalRevision: 3 });
    const newer = [late, { ...after[1], purchase_cost_cents: 6305 }];
    await saveJournal(4, newer);
    await assert.rejects(reconcile({ ...undo, saleRevision: 4, journalRevision: 5 }), { code: '40001' });
    const releaseInput = { ...release, saleRevision: 4 };
    const [released] = await reconcile(releaseInput);
    assert.equal(released.lot_reconciliation.status, 'released');
    assert.deepEqual(await reconcile(releaseInput), [released]);
    assert.deepEqual(await read(), [{ revision: 5, lots: newer }]);
    await assert.rejects(reconcile({ saleRevision: 5, journalRevision: 5 }), { code: '40001' });
    const [corrected] = await writeSale({ rev: 5, quantity: 1000000, basis: null });
    assert.equal(corrected.lot_reconciliation.quantity_micros, '1000001');
    const [voided] = await writeSale({ rev: 6, void: true });
    assert.ok(voided.voided_at);

    await writeSale({ id: otherSaleId, quantity: 1000001, basis: null });
    const [unknown] = await reconcile({ sale: otherSaleId, journalRevision: 5,
      allocations: [{ lot_id: first.id, quantity_micros: 1000001, purchase_cost_cents: 6305, fees_cents: 29 }] });
    assert.equal(unknown.cost_basis_cents, null);
    assert.equal(unknown.lot_reconciliation.statement_basis_cents, null);
  });
  assert.deepEqual(await rows(db, 'select to_jsonb(h) as value from investment_holdings h where id=$1', [holding.id]), position);
  assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id=$1', [account.id]), [{ current_balance_cents: 65000 }]);
  assert.deepEqual(await rows(db, 'select id from transactions where account_id=$1', [account.id]), []);
  assert.deepEqual(await rows(db, 'select id from investment_cash_flows where account_id=$1', [account.id]), []);
  await asUser(db, owner, () => rows(db, 'delete from investment_holdings where id=$1', [holding.id]));
  await asUser(db, owner, async () => {
    await assert.rejects(reconcile({ ...undo, sale: otherSaleId, saleRevision: 2, journalRevision: 6 }), { code: '42501' });
    const [released] = await reconcile({ ...release, sale: otherSaleId, saleRevision: 2 });
    assert.equal(released.lot_reconciliation.holding_id, holding.id);
    assert.equal(released.lot_reconciliation.status, 'released');
  });
  await db.query('update accounts set deleted_at=now() where id=$1', [account.id]);
  await asUser(db, owner, async () => {
    assert.equal((await list()).length, 2);
    await assert.rejects(reconcile({ ...release, sale: otherSaleId, saleRevision: 3 }), { code: '42501' });
  });
  await db.exec('reset request.jwt.claim.sub');
  await db.query('update accounts set household_id=$2 where id=$1', [account.id, otherHome]);
  await asUser(db, owner, async () => assert.deepEqual(await list(), []));
  await asUser(db, outsider, async () => assert.deepEqual(await list(otherHome), []));
  await db.query("insert into household_members (user_id,household_id,role) values ($1,$2,'member')", [owner, otherHome]);
  await db.query('update profiles set household_id=$2 where id=$1', [owner, otherHome]);
  await asUser(db, owner, async () => assert.equal((await list(otherHome)).length, 2));
  await db.exec('reset request.jwt.claim.sub');
  await db.query('delete from accounts where id=$1', [account.id]);
  assert.deepEqual(await rows(db, 'select id from investment_disposals where account_id=$1', [account.id]), []);
}));
