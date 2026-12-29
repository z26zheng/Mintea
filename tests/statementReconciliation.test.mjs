import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

import { canExcludeStatementDuplicate, filterStatementRows, formatStatementCents, isStatementDuplicateExcluded,
  statementComparison, statementMovementCents } from '../packages/core/src/domain/statementReconciliation.ts';
import { asUser, card, cash, home, linked, member, outsider, owner, rows, scenario } from './support/household.mjs';

const source = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.startsWith(source) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });
const { canReconcileManualAccount, isStatementDate, readStatementLedger } = await import(`${source}db/statementReconciliation.ts`);
hooks.deregister();

const range = { start: '2026-01-01', end: '2026-01-31' };
const balances = { openingCents: 50000, endingCents: 59000 };

test('statement arithmetic is exact for large ledger amounts, overdrafts and either sign of discrepancy', () => {
  const result = statementComparison([
    { is_pending: false, amount_cents: '9223372036854775807', currency: 'CAD', is_hidden: true },
    { is_pending: false, amount_cents: '-9007199254740991', currency: 'CAD' },
    { is_pending: true, amount_cents: '111', currency: 'EUR' },
  ], { openingCents: -10099, endingCents: 42 }, 'CAD');
  assert.deepEqual(result, {
    pendingCount: 1, postedCount: 2, otherCurrencies: [],
    totals: {
      movementCents: 9214364837600034816n, expectedEndingCents: 9214364837600024717n,
      differenceCents: -9214364837600024675n,
    },
  });
  assert.equal(formatStatementCents(result.totals.differenceCents, 'CAD', true), 'CAD −92,143,648,376,000,246.75');
  assert.equal(formatStatementCents(17n, 'CAD', true), 'CAD +0.17');
  assert.equal(statementComparison([], { openingCents: -1, endingCents: 0 }, 'CAD').totals.differenceCents, 1n);
  assert.equal(isStatementDate('2024-02-29'), true);
  assert.equal(isStatementDate('2026-02-29'), false);
  assert.equal(isStatementDate('0000-01-01'), false);
  assert.equal(statementMovementCents('-9223372036854775808', false), 9223372036854775808n);
});

test('a duplicate exclusion applies to the selected hidden posting and its exact revision', () => {
  const kept = { id: 'kept', updated_at: 'original', currency: 'CAD', amount_cents: '-5100', is_hidden: false, is_pending: false };
  const extra = { ...kept, id: 'duplicate', is_hidden: true };
  const fee = { ...extra, id: 'hidden-fee', amount_cents: '-500' };
  const pending = { ...extra, id: 'pending', is_pending: true };
  const ledger = [kept, extra, fee, pending];
  const amounts = { openingCents: 10000, endingCents: 4400 };
  const baseline = statementComparison(ledger, amounts, 'CAD');
  assert.equal(baseline.totals.differenceCents, 5100n);

  const exclusions = new Map([[extra.id, extra.updated_at], [pending.id, pending.updated_at], [kept.id, kept.updated_at]]);
  assert.equal(canExcludeStatementDuplicate(extra), true);
  assert.equal(canExcludeStatementDuplicate(kept), false);
  assert.equal(canExcludeStatementDuplicate(pending), false);
  assert.equal(isStatementDuplicateExcluded(fee, exclusions), false);
  const compared = statementComparison(ledger, amounts, 'CAD', true, exclusions);
  assert.deepEqual(compared, {
    pendingCount: 1, postedCount: 2, otherCurrencies: [],
    totals: { movementCents: -5600n, expectedEndingCents: 4400n, differenceCents: 0n },
  });
  const reread = ledger.map((row) => row === extra ? { ...row, updated_at: 'edited' } : row);
  assert.deepEqual(statementComparison(reread, amounts, 'CAD', true, exclusions), baseline);
  exclusions.delete(extra.id);
  assert.deepEqual(statementComparison(ledger, amounts, 'CAD', true, exclusions), baseline);
});

/** Exercise the SDK query against PGlite with a deliberately smaller response cap. */
function localLedgerClient(db, requests, beforeRevisionPage = () => {}) {
  return createClient('https://mintea.example.test', 'local-fixture', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const { pathname, searchParams: query } = new URL(input);
      assert.equal(init.method, 'GET');
      const value = (key, operator) => {
        const filter = query.get(key);
        assert.ok(filter?.startsWith(`${operator}.`), `Expected ${operator} for ${key}`);
        return filter.slice(operator.length + 1);
      };
      let result;
      if (pathname.endsWith('/accounts')) {
        result = await rows(db, `
          select id,household_id,owner_user_id,type,is_asset,is_manual,plaid_item_id,plaid_account_id,currency,deleted_at,merged_into_account_id
          from accounts where id=$1 and household_id=$2 and owner_user_id=$3
        `, [value('id', 'eq'), value('household_id', 'eq'), value('owner_user_id', 'eq')]);
      } else {
        assert.ok(pathname.endsWith('/transactions'));
        assert.equal(query.get('parent_id'), 'is.null');
        assert.equal(query.get('deleted_at'), 'is.null');
        assert.equal(query.get('order'), 'id.asc');
        assert.equal(query.get('limit'), '500');
        const dates = query.getAll('date');
        assert.deepEqual(dates, [`gte.${range.start}`, `lte.${range.end}`]);
        const cursor = query.has('id') ? value('id', 'gt') : null;
        const revisions = query.get('select') === 'id,updated_at';
        requests.push({ revisions, cursor });
        if (revisions && !cursor) await beforeRevisionPage();
        const projection = revisions ? 'id,updated_at' :
          'id,updated_at,date::text,description,currency,amount_cents::text,is_pending,is_hidden,has_splits,transfer_pair_id';
        assert.equal(query.get('select'), projection.replace('date::text', 'date'));
        result = await rows(db, `
          select ${projection} from transactions
          where household_id=$1 and account_id=$2 and date between $3 and $4
            and parent_id is null and deleted_at is null and ($5::uuid is null or id > $5)
          order by id limit 2
        `, [value('household_id', 'eq'), value('account_id', 'eq'), range.start, range.end, cursor]);
      }
      return Response.json(result);
    } },
  });
}

test('statement read uses both dates, whole entries, exact keyset pages, account ownership and RLS', () => scenario(async (db) => {
  await asUser(db, owner, () => db.query("update accounts set visibility='private' where id=$1", [cash]));
  const [account] = await rows(db, 'select * from accounts where id=$1', [cash]);
  const add = (date, amount, description, currency = 'CAD', hidden = false, pending = false) => rows(db, `
    insert into transactions(household_id,account_id,date,amount_cents,description,currency,is_hidden,is_pending)
    values ($1,$2,$3,$4,$5,$6,$7,$8) returning id,updated_at
  `, [home, cash, date, amount, description, currency, hidden, pending]);
  await add('2025-12-31', 1000, 'Too early');
  await add('2026-01-01', 20000, 'Deposit');
  const [hidden] = await add('2026-01-03', -1250, 'Hidden fee', 'CAD', true);
  const [parent] = await add('2026-01-04', -5000, 'Split purchase');
  await asUser(db, owner, () => rows(db, 'select * from save_transaction_split_edit($1,$2,$3,$4)', [
    parent.id, parent.updated_at, '[]', '[{"amount_cents":-2000},{"amount_cents":-3000}]',
  ]));
  await add('2026-01-05', -3000, 'Pending item', 'EUR', false, true);
  const [removed] = await add('2026-01-09', -999, 'Removed');
  await asUser(db, owner, () => rows(db, 'select soft_delete_transaction($1)', [removed.id]));
  await asUser(db, owner, () => rows(db, `
    select * from capture_manual_transaction($1,'statement-fixture-transfer','transfer',$2,'CAD',
      '2026-01-10',4000,'Card payment',null,null,'{}',$3,'private','private')
  `, [home, cash, card]));
  await add('2026-01-31', -250, 'Closing fee');
  await add('2026-02-01', 1000, 'Too late');

  const requests = [];
  const client = localLedgerClient(db, requests);
  const read = (client, viewerId = owner, target = account) =>
    readStatementLedger(client, target, viewerId, range, new AbortController().signal);
  const ledger = await asUser(db, owner, () => read(client));
  assert.deepEqual(ledger.map(({ description, amount_cents }) => [description, amount_cents]), [
    ['Closing fee', '-250'], ['Card payment', '-4000'], ['Pending item', '-3000'],
    ['Split purchase', '-5000'], ['Hidden fee', '-1250'], ['Deposit', '20000'],
  ]);
  assert.deepEqual(requests.map(({ revisions, cursor }) => [revisions, Boolean(cursor)]),
    [[false, false], [false, true], [false, true], [false, true],
      [true, false], [true, true], [true, true], [true, true]]);
  assert.deepEqual(statementComparison(ledger, balances, 'CAD'), {
    pendingCount: 1, postedCount: 5, otherCurrencies: [],
    totals: { movementCents: 9500n, expectedEndingCents: 59500n, differenceCents: -500n },
  });
  assert.equal(filterStatementRows(ledger, 'transfers', '', 'CAD')[0].description, 'Card payment');
  assert.equal(filterStatementRows(ledger, 'otherCurrency', 'Pending', 'CAD').length, 1);
  assert.equal(filterStatementRows(ledger, 'posted', 'pending', 'CAD').length, 0);
  assert.equal(filterStatementRows(ledger, 'hidden', 'FEE', 'CAD')[0].description, 'Hidden fee');
  assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id=$1', [cash]), [{ current_balance_cents: 90000 }]);
  assert.equal((await rows(db, 'select count(*)::int from account_balances where account_id=$1', [cash]))[0].count, 1);

  await add('2026-01-15', -300, 'Posted in EUR', 'EUR');
  const mixed = statementComparison(await asUser(db, owner, () => read(client)), balances, 'CAD');
  assert.deepEqual(mixed.otherCurrencies, ['EUR']);
  assert.equal(mixed.totals, null);

  const concurrent = localLedgerClient(db, [], () => db.query('update transactions set amount_cents=-1251 where id=$1', [hidden.id]));
  await asUser(db, owner, () => assert.rejects(read(concurrent), /ledger changed/));
  await assert.rejects(readStatementLedger(client, account, owner, range, AbortSignal.abort()), { name: 'AbortError' });
  for (const user of [member, outsider]) {
    await asUser(db, user, async () => {
      assert.deepEqual(await rows(db, 'select id from transactions where account_id=$1', [cash]), []);
      await assert.rejects(read(client, user), /unavailable/);
      await assert.rejects(read(client), /unavailable/);
    });
  }
  const [bankAccount] = await rows(db, 'select * from accounts where id=$1', [linked]);
  assert.equal(canReconcileManualAccount(bankAccount, owner), false);
  await db.query("insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, () => assert.rejects(read(client), /unavailable/));
}));

test('a manual card statement adds purchases and subtracts refunds and payments from the amount owed', () => scenario(async (db) => {
  const [account] = await rows(db, 'select * from accounts where id=$1', [card]);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency,is_pending)
    values ($1,$2,'2026-01-11',-4000,'Purchase','CAD',false),
      ($1,$2,'2026-01-16',1000,'Refund','CAD',false),
      ($1,$2,'2026-01-17',-2000,'Pending','EUR',true)`, [home, card]);
  await asUser(db, owner, () => rows(db, `
    select * from capture_manual_transaction($1,'statement-card-payment','transfer',$2,'CAD',
      '2026-01-20',3000,'Card payment',null,null,'{}',$3,'family','private')
  `, [home, cash, card]));
  const transactions = () => rows(db, 'select id,updated_at from transactions where account_id=$1 order by id', [card]);
  const before = await transactions();
  const snapshots = () => rows(db, 'select date,balance_cents from account_balances where account_id=$1 order by date', [card]);
  const beforeSnapshots = await snapshots();
  const client = localLedgerClient(db, []);
  const read = (viewer = owner, target = account) => readStatementLedger(client, target, viewer, range, new AbortController().signal);
  const statement = await asUser(db, owner, () => read());
  assert.deepEqual(statement.map(({ description, amount_cents }) => [description, statementMovementCents(amount_cents, false)]), [
    ['Card payment', -3000n], ['Pending', 2000n], ['Refund', -1000n], ['Purchase', 4000n],
  ]);
  assert.deepEqual(statementComparison(statement, { openingCents: 7500, endingCents: 7500 }, 'CAD', false), {
    pendingCount: 1, postedCount: 3, otherCurrencies: [],
    totals: { movementCents: 0n, expectedEndingCents: 7500n, differenceCents: 0n },
  });
  const compareCredit = (endingCents) => statementComparison(statement, { openingCents: -2500, endingCents }, 'CAD', false).totals;
  assert.equal(compareCredit(-2500).expectedEndingCents, -2500n);
  assert.equal(compareCredit(-2400).differenceCents, 100n);
  assert.equal(compareCredit(-2600).differenceCents, -100n);
  assert.deepEqual(await transactions(), before);
  assert.deepEqual(await snapshots(), beforeSnapshots);
  assert.equal((await rows(db, 'select current_balance_cents from accounts where id=$1', [card]))[0].current_balance_cents,
    account.current_balance_cents);

  await db.query("update accounts set visibility='family' where id=$1", [card]);
  await asUser(db, member, async () => {
    assert.equal((await transactions()).length, 4);
    await assert.rejects(read(member), /unavailable/);
  });
  for (const changes of [{ plaid_account_id: 'linked-card' }, { is_asset: true }, { currency: 'JPY' }, { type: 'loan' }]) {
    assert.equal(canReconcileManualAccount({ ...account, ...changes }, owner), false);
  }
}));
