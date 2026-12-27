import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const journalMigration = '20261221010900_investment_cash_flow_journal.sql';
const holdingCurrencyMigration = '20261221045500_validate_holding_entry_currency.sql';
const alice = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const bob = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';
const carol = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3';

async function asUser(db, user, run) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set role authenticated;`);
  try {
    return await run();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub;');
  }
}

test('holdings and cash flows inherit account visibility, stay owner-editable, and leave net worth unchanged', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      grant usage on schema auth to anon, authenticated;
      create table auth.users (
        id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
    `);
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql') && name < journalMigration).sort()) {
      const sql = await readFile(new URL(file, migrations), 'utf8');
      await db.exec(file === '20260727000100_initial_schema.sql' ? sql
        .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '') : sql);
    }

    await db.query(`insert into auth.users (id, email)
      values ($1, 'alice@example.com'), ($2, 'bob@example.com'), ($3, 'carol@example.com')`,
    [alice, bob, carol]);
    const { rows: [profile] } = await db.query('select household_id from profiles where id = $1', [alice]);
    const household = profile.household_id;
    const { rows: [invitation] } = await asUser(db, alice, () => db.query(
      `select token from create_family_invitation('bob@example.com')`,
    ));
    await asUser(db, bob, () => db.query('select * from accept_family_invitation($1)', [invitation.token]));

    const { rows: [shared, cash] } = await db.query(
      `insert into accounts (household_id, owner_user_id, name, type, visibility, current_balance_cents)
       values ($1, $2, 'Brokerage', 'investment', 'family', 25000),
              ($1, $2, 'Cash', 'depository', 'family', 0)
       returning id`,
      [household, alice],
    );
    await db.query(
      `insert into account_balances (household_id, account_id, date, balance_cents)
       values ($1, $2, '2025-03-02', 25000)`,
      [household, shared.id],
    );
    const { rows: [manual] } = await db.query(`insert into accounts (household_id, owner_user_id, name, type, visibility, is_manual)
      values ($1, $2, 'Manual brokerage', 'investment', 'private', true) returning id`, [household, alice]);
    await db.query(`insert into account_balances (household_id, account_id, date, balance_cents)
      values ($1, $2, '2025-03-02', 19000)`, [household, manual.id]);
    await db.exec(await readFile(new URL(journalMigration, migrations), 'utf8'));
    const { rows: provenance } = await db.query('select account_id, investment_currency from account_balances');
    assert.equal(provenance.find(({ account_id }) => account_id === manual.id).investment_currency, 'USD');
    assert.equal(provenance.find(({ account_id }) => account_id === shared.id).investment_currency, null);
    await db.query(`insert into account_balances (household_id, account_id, date, balance_cents)
      select id, $2, (now() at time zone timezone)::date, 25000 from households where id = $1`, [household, shared.id]);
    const { rows: [observed] } = await db.query('select investment_currency from account_balances where account_id = $1 order by date desc limit 1', [shared.id]);
    assert.equal(observed.investment_currency, 'USD');

    async function insertFlow(accountId, request, direction = 'deposit', date = '2025-03-01', amount = 2537, currency = 'USD') {
      return (await db.query(`insert into investment_cash_flows(account_id, create_request_id, direction, flow_date, amount_cents, currency)
        values ($1,$2,$3,$4,$5,$6) on conflict (account_id, create_request_id) do nothing
        returning id, amount_cents, currency, updated_at::text`, [accountId, request, direction, date, amount, currency])).rows;
    }
    const [deposit] = await asUser(db, alice, () => insertFlow(shared.id, 'flow-deposit-request-01'));
    assert.equal(deposit.amount_cents, 2537);
    await asUser(db, alice, async () => {
      assert.deepEqual(await insertFlow(shared.id, 'flow-deposit-request-01'), []);
      await assert.rejects(insertFlow(shared.id, 'flow-duplicate-request'), /duplicate key/);
      assert.equal((await insertFlow(shared.id, 'flow-withdraw-request', 'withdrawal')).length, 1);
      await assert.rejects(insertFlow(cash.id, 'flow-cash-account-request'), /account is unavailable/);
      await assert.rejects(insertFlow(shared.id, 'flow-future-request', 'deposit', '9998-01-01'), /today or an earlier date/);
      await assert.rejects(insertFlow(shared.id, 'flow-zero-request', 'deposit', '2025-03-02', 0), /check constraint/);
      await assert.rejects(insertFlow(shared.id, 'flow-cad-request', 'deposit', '2025-03-02', 100, 'CAD'), /currency changed/);
      await db.query('update investment_cash_flows set amount_cents = 2538 where id = $1', [deposit.id]);
      assert.deepEqual((await db.query('delete from investment_cash_flows where id = $1 and updated_at = $2 returning id', [deposit.id, deposit.updated_at])).rows, []);
      assert.equal((await db.query('select count(*)::int as n from transactions')).rows[0].n, 0);
    });
    await asUser(db, bob, async () => {
      assert.equal((await db.query('select id from investment_cash_flows')).rows.length, 2);
      assert.deepEqual((await db.query('update investment_cash_flows set amount_cents = 1 returning id')).rows, []);
      assert.deepEqual((await db.query('delete from investment_cash_flows returning id')).rows, []);
      await assert.rejects(insertFlow(shared.id, 'flow-non-owner-request'), /account is unavailable/);
    });
    assert.deepEqual((await asUser(db, carol, () => db.query('select id from investment_cash_flows'))).rows, []);

    await db.exec(await readFile(new URL(holdingCurrencyMigration, migrations), 'utf8'));
    async function insert(accountId, requestId, priceDate = '2025-03-01', quantity = 1250000, price = 10005000, currency) {
      const { rows } = await db.query(
        `insert into investment_holdings (
          account_id, create_request_id, name, ticker, asset_class, quantity_micros,
          unit_price_micros, price_as_of, cost_basis_cents${currency === undefined ? '' : ', currency'}
        ) values ($1, $2, 'Index fund', 'sample', 'fund', $3, $4, $5, 1000${currency === undefined ? '' : ', $6'})
        on conflict (account_id, create_request_id) do nothing
        returning id, currency, ticker, quantity_micros, cost_basis_cents`,
        currency === undefined ? [accountId, requestId, quantity, price, priceDate] : [accountId, requestId, quantity, price, priceDate, currency],
      );
      return rows;
    }

    const [position] = await asUser(db, alice, () =>
      insert(shared.id, 'holding-create-request-01', '2025-03-01', 1250000, 10005000, 'USD'));
    assert.deepEqual(position, {
      id: position.id, currency: 'USD', ticker: 'SAMPLE', quantity_micros: 1250000, cost_basis_cents: 1000,
    });
    assert.deepEqual(await asUser(db, alice, () => insert(shared.id, 'holding-create-request-01')), []);
    await asUser(db, alice, async () => {
      await assert.rejects(insert(cash.id, 'holding-create-cash-ref'), /account is unavailable/);
      await assert.rejects(insert(shared.id, 'holding-future-date-ref', '9998-01-01'), /today or an earlier date/);
      await assert.rejects(insert(shared.id, 'holding-negative-qty-ref', '2025-03-01', -1), /check constraint/);
      await db.query('update investment_holdings set unit_price_micros = 15500000 where id = $1', [position.id]);
      const { rows: [balance] } = await db.query(
        'select current_balance_cents from accounts where id = $1', [shared.id],
      );
      assert.equal(balance.current_balance_cents, 25000);
      const { rows: [netWorth] } = await db.query(
        `select net_cents from net_worth_series('2025-03-02', '2025-03-02')`,
      );
      assert.equal(netWorth.net_cents, 44000);
    });

    await asUser(db, bob, async () => {
      assert.deepEqual((await db.query('select id from investment_holdings')).rows, [{ id: position.id }]);
      assert.deepEqual((await db.query(
        'update investment_holdings set cost_basis_cents = 9000 where id = $1 returning id', [position.id],
      )).rows, []);
      assert.deepEqual((await db.query(
        'delete from investment_holdings where id = $1 returning id', [position.id],
      )).rows, []);
      await assert.rejects(insert(shared.id, 'holding-non-owner-ref'), /row-level security/);
    });
    assert.deepEqual((await asUser(db, carol, () => db.query('select id from investment_holdings'))).rows, []);
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [alice]);
    assert.deepEqual((await asUser(db, alice, () => db.query('select id from investment_holdings'))).rows, []);
    assert.deepEqual((await asUser(db, alice, () => db.query('select id from investment_cash_flows'))).rows, []);
    await db.query('delete from auth.mfa_factors where user_id = $1', [alice]);

    await asUser(db, alice, () => db.query(
      `update accounts set visibility = 'private' where id = $1`, [shared.id],
    ));
    assert.deepEqual((await asUser(db, bob, () => db.query('select id from investment_holdings'))).rows, []);
    assert.deepEqual((await asUser(db, bob, () => db.query('select id from investment_cash_flows'))).rows, []);
    assert.deepEqual((await asUser(db, alice, () => db.query('select id from investment_holdings'))).rows, [{ id: position.id }]);

    await asUser(db, alice, () => db.query('update accounts set is_hidden = true where id = $1', [shared.id]));
    assert.deepEqual((await asUser(db, alice, () => db.query('select id from investment_holdings'))).rows, []);
    assert.deepEqual((await asUser(db, alice, () => db.query('select id from investment_cash_flows'))).rows, []);
    await asUser(db, alice, () => db.query(
      `update accounts set is_hidden = false, currency = 'CAD' where id = $1`, [shared.id],
    ));
    await asUser(db, alice, async () => {
      const { rows: [old] } = await db.query(
        'update investment_holdings set unit_price_micros = 12000100 where id = $1 returning currency', [position.id],
      );
      assert.equal(old.currency, 'USD');
      await assert.rejects(insert(shared.id, 'holding-new-currency-ref', '2025-03-01', 1250000, 10005000, 'USD'),
        { code: 'MTH01', message: /account currency changed/i });
      await assert.rejects(db.query("update investment_holdings set currency = 'CAD' where id = $1", [position.id]), /permission denied/);
      const [newer] = await insert(shared.id, 'holding-new-currency-ref');
      assert.equal(newer.currency, 'CAD');
      await db.query("update account_balances set investment_currency = 'CAD' where account_id = $1", [shared.id]);
      const { rows: [retained] } = await db.query('select investment_currency from account_balances where account_id = $1 order by date desc limit 1', [shared.id]);
      assert.equal(retained.investment_currency, 'USD');
      const { rows: [correction] } = await db.query('update investment_cash_flows set amount_cents = 3000 where id = $1 returning currency', [deposit.id]);
      assert.equal(correction.currency, 'USD');
      await db.query(`update accounts set deleted_at = '2025-03-02' where id = $1`, [shared.id]);
      assert.deepEqual((await db.query('select id from investment_holdings')).rows, []);
    });

    assert.equal((await db.query('select id from investment_holdings')).rows.length, 2);
    await db.query('delete from accounts where id = $1', [shared.id]);
    assert.deepEqual((await db.query('select id from investment_holdings')).rows, []);
    assert.deepEqual((await db.query('select id from investment_cash_flows')).rows, []);
  } finally {
    await db.close();
  }
});
