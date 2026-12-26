import assert from 'node:assert/strict';
import test from 'node:test';

import { formatHoldingMoney } from '../packages/core/src/domain/holdings.ts';
import { investmentDisposalAmounts, summarizeInvestmentDisposals } from '../packages/core/src/domain/investmentDisposals.ts';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const first = '9610c6d0-466e-40fa-b81a-800000000001';
const second = '9610c6d0-466e-40fa-b81a-800000000002';

test('recorded sales total exact cents in one currency and keep unknown basis and voided sales out of gains', () => {
  const sale = { gross_proceeds_cents: 15500, selling_fees_cents: 225, cost_basis_cents: 10000, currency: 'USD', voided_at: null };
  assert.deepEqual(investmentDisposalAmounts(sale), { netProceeds: 15275n, gain: 5275n });
  assert.equal(investmentDisposalAmounts({ ...sale, cost_basis_cents: 0 }).gain, 15275n);
  assert.deepEqual(summarizeInvestmentDisposals([
    sale, { ...sale, gross_proceeds_cents: 500, selling_fees_cents: 15, cost_basis_cents: null },
    { ...sale, currency: 'EUR' }, { ...sale, voided_at: '2026-12-15' },
  ], 'USD'), { netProceeds: 15760n, knownGain: 5275n, knownCount: 1, unknownCount: 1 });
  const extreme = { ...sale, gross_proceeds_cents: 0, selling_fees_cents: Number.MAX_SAFE_INTEGER, cost_basis_cents: Number.MAX_SAFE_INTEGER };
  assert.equal(formatHoldingMoney(investmentDisposalAmounts(extreme).gain, 'USD'), '-$180,143,985,094,819.82');
  assert.equal(summarizeInvestmentDisposals([{ ...sale, cost_basis_cents: null }], 'USD').knownGain, null);
});

test('statement-backed sales are reviewed exactly once, owner-only, and retained after soft removal', () => scenario(async (db) => {
  const [originalAccount] = await rows(db, `
    insert into accounts(household_id, owner_user_id, name, type, is_asset, visibility, currency, current_balance_cents)
    values ($1,$2,'Brokerage','investment',true,'family','USD',65000) returning id,updated_at::text
  `, [home, owner]);
  const position = await asUser(db, owner, () => rows(db, `
    insert into investment_holdings (account_id,create_request_id,name,ticker,asset_class,quantity_micros,unit_price_micros,price_as_of,cost_basis_cents)
    values ($1,'disposal-tests-00001','Fund','FND','fund',12000000,12000000,'2025-12-10',10000) returning id,quantity_micros,cost_basis_cents
  `, [originalAccount.id]));
  const defaultInput = {
    account: originalAccount.id, version: originalAccount.updated_at, household: home, id: first, revision: 0, currency: 'USD',
    date: '2025-12-03', name: ' Fund ', ticker: 'fnd', quantity: 10500001, gross: 15500, fees: 225, basis: null, voided: false,
  };
  const write = (changes) => {
    const { account, version, household, id, revision, currency, date, name, ticker, quantity, gross, fees, basis, voided } = { ...defaultInput, ...changes };
    return rows(db, `
      select id, account_name, currency, trade_date::text, security_name, ticker, quantity_micros, gross_proceeds_cents, selling_fees_cents,
        cost_basis_cents, revision, voided_at is not null as voided from save_investment_disposal($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    `, [household, account, version, id, revision, currency, date, name, ticker, quantity, gross, fees, basis, voided]);
  };
  const list = (household = home, account = null, cursor = null, limit = 500) => rows(db, `
    select id, currency, cost_basis_cents, revision, voided_at is not null as voided
    from list_investment_disposals($1,$2,$3,$4)
  `, [household, account, cursor, limit]);

  const [reviewed] = await asUser(db, owner, async () => {
    for (const invalid of [{ date: '2099-01-01' }, { date: 'infinity' }, { gross: -1 }, { quantity: 0 }, { currency: 'EUR' }, { ticker: 'x*' }]) {
      await assert.rejects(write(invalid), { code: '22023' });
    }
    assert.deepEqual(await list(), []);
    await assert.rejects(write({ version: '2020-01-01' }), { code: '40001' });
    const [saved] = await write();
    assert.equal(saved.quantity_micros, 10500001);
    assert.equal(saved.security_name, 'Fund');
    assert.equal(saved.ticker, 'FND');
    assert.equal(saved.cost_basis_cents, null);
    assert.equal(saved.trade_date, '2025-12-03');
    assert.equal(saved.account_name, 'Brokerage');
    assert.deepEqual(await write(), [saved]);
    assert.deepEqual(await list(home, originalAccount.id), [{ id: first, currency: 'USD', cost_basis_cents: null, revision: 1, voided: false }]);
    await assert.rejects(write({ gross: 10 }), { code: '40001' });
    const [corrected] = await write({ revision: 1, basis: 10000 });
    assert.equal(corrected.cost_basis_cents, 10000);
    assert.equal(corrected.revision, 2);
    assert.deepEqual(await write({ revision: 1, basis: 10000 }), [corrected]);
    await assert.rejects(write({ revision: 1, basis: 20000 }), { code: '40001' });
    await assert.rejects(rows(db, 'select * from investment_disposals'), { code: '42501' });
    return [corrected];
  });

  await asUser(db, member, async () => {
    assert.deepEqual(await list(), []);
    await assert.rejects(write(), { code: '42501' });
  });
  await asUser(db, outsider, async () => {
    await assert.rejects(list(), { code: '42501' });
    assert.deepEqual(await list(otherHome), []);
    await assert.rejects(write({ household: otherHome }), { code: '42501' });
  });
  assert.deepEqual(await rows(db, 'select id,quantity_micros,cost_basis_cents from investment_holdings where account_id=$1', [originalAccount.id]), position);
  assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id=$1', [originalAccount.id]), [{ current_balance_cents: 65000 }]);
  assert.deepEqual(await rows(db, 'select id from transactions where account_id=$1', [originalAccount.id]), []);
  assert.deepEqual(await rows(db, 'select id from investment_cash_flows where account_id=$1', [originalAccount.id]), []);

  await db.query("insert into auth.mfa_factors values ($1, 'verified')", [owner]);
  await asUser(db, owner, async () => {
    await assert.rejects(list(), { code: '42501' });
    await assert.rejects(write({ id: second }), { code: '42501' });
  });
  await db.query('delete from auth.mfa_factors where user_id=$1', [owner]);

  const [revisedAccount] = await rows(db, "update accounts set currency='EUR',name='Renamed' where id=$1 returning updated_at::text", [originalAccount.id]);
  await asUser(db, owner, async () => {
    const [saved] = await write({ id: second, currency: 'EUR', version: revisedAccount.updated_at, basis: 0 });
    assert.equal(saved.cost_basis_cents, 0);
    assert.equal(saved.currency, 'EUR');
    assert.deepEqual((await list(home, null, null, 1)).map(({ id }) => id), [first]);
    assert.deepEqual((await list(home, null, first, 1)).map(({ id }) => id), [second]);
    const [voided] = await write({ revision: reviewed.revision, version: revisedAccount.updated_at, voided: true });
    assert.equal(voided.currency, 'USD');
    assert.equal(voided.account_name, 'Brokerage');
    assert.equal(voided.voided, true);
    assert.deepEqual(await write({ revision: reviewed.revision, version: revisedAccount.updated_at, voided: true }), [voided]);
    await assert.rejects(write({ revision: 0 }), { code: '40001' });
  });

  for (const inactive of ['is_hidden = true', 'is_hidden = false, deleted_at = statement_timestamp()']) {
    await db.query(`update accounts set ${inactive} where id=$1`, [originalAccount.id]);
    await asUser(db, owner, async () => {
      assert.deepEqual((await list()).map(({ id, voided }) => [id, voided]), [[first, true], [second, false]]);
      await assert.rejects(write({ id: '7495eacf-4c13-45cc-aaff-e2a2917ee960' }), { code: '42501' });
    });
  }

  await db.query('update accounts set household_id=$2 where id=$1', [originalAccount.id, otherHome]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await list(home), []);
    await assert.rejects(list(otherHome), { code: '42501' });
  });
  await db.query("insert into household_members (user_id,household_id,role) values ($1,$2,'member')", [owner, otherHome]);
  await db.query('update profiles set household_id=$2 where id=$1', [owner, otherHome]);
  await asUser(db, owner, async () => assert.deepEqual((await list(otherHome)).map(({ id }) => id), [first, second]));
  await asUser(db, outsider, async () => assert.deepEqual(await list(otherHome), []));
  await db.exec('reset request.jwt.claim.sub');
  await db.query('update accounts set owner_user_id=$2 where id=$1', [originalAccount.id, outsider]);
  await asUser(db, owner, async () => assert.deepEqual(await list(otherHome), []));
  await asUser(db, outsider, async () => assert.deepEqual(await list(otherHome), []));
  await db.query('delete from accounts where id=$1', [originalAccount.id]);
  assert.deepEqual(await rows(db, 'select id from investment_disposals'), []);
}));
