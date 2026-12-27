import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readFinicitySandboxTransactions } from '../scripts/bank-feed/finicity-sandbox.ts';
import { fixtureFeedSql, fixtureFeedStore } from './fixtures/bank-feed/database.mjs';
import { stageFinBankFixtureReview } from './fixtures/bank-feed/finbank-review.ts';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const uuid = n => `f1bafeed-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [destination, otherAccount, connection, session, secondSession, familySession, outsideSession] =
  Array.from({ length: 7 }, (_, index) => uuid(index + 1));
const source = { provider: 'finicity', environment: 'sandbox', ownerId: '101', connectionId: '102',
  accountId: '103', institutionId: '104', currency: 'USD' };
const firstDate = '2024-02-29';
const postedDate = '2024-03-01';
const dayStart = Date.parse(firstDate + 'T00:00:00Z') / 1000;
const dayEnd = dayStart + 86_399;
const scope = [owner, home, session, 'aal1', connection];
const expected = [
  { date: postedDate, transactionDate: firstDate, amountCents: -1203, currency: 'USD',
    description: 'Corner store ••••', status: 'new' },
  { date: firstDate, transactionDate: null, amountCents: 2456, currency: 'USD',
    description: 'Fictional deposit', status: 'new' },
];

function readOptions({ debit = -12.03, debitId = 201, debitPostedAt = dayEnd + 1200, repeatDebit = false,
  incomplete = false, onLastAccountRead } = {}) {
  const testUsername = 'fictional-finbank-reader';
  let accountReads = 0;
  const transaction = { accountId: 103, customerId: 101, status: 'active', postedDate: dayEnd + 1200, transactionDate: dayEnd };
  const observed = [
    { ...transaction, id: debitId, amount: debit, postedDate: debitPostedAt, description: 'Corner store 1234567890' },
    { ...transaction, id: 202, amount: -17.21, description: 'Fictional cafe' },
    { ...transaction, id: 203, status: 'shadow', amount: -77, description: 'Removed from source' },
    { ...transaction, id: 204, amount: 0, description: 'Zero value' },
    { ...transaction, id: 205, amount: 24.56, description: 'Fictional deposit', transactionDate: undefined, postedDate: dayEnd },
    { ...transaction, id: 206, amount: -1.44, description: 'Unselected purchase' },
  ];
  if (repeatDebit) observed.splice(1, 0, { ...observed[0], id: 207 });
  return {
    customerId: '101', institutionLoginId: '102', accountId: '103', institutionId: '104', testUsername,
    firstDate, throughDate: firstDate, pageSize: 2,
    async transport(url, init) {
      assert.equal(url.origin, 'https://api.finicity.com');
      assert.equal(init.method, 'GET');
      if (url.pathname === '/aggregation/v1/customers') {
        assert.equal(url.searchParams.get('type'), 'testing');
        return Response.json({ displaying: 1, moreAvailable: false, customers: [{ id: '101', type: 'testing', username: testUsername }] });
      }
      if (url.pathname === '/aggregation/v2/customers/101/accounts/103') {
        accountReads++;
        if (accountReads === 2) await onLastAccountRead?.();
        return Response.json({ id: '103', customerId: '101', institutionId: '104', institutionLoginId: 102,
          type: 'checking', status: 'active', currency: 'USD', aggregationStatusCode: 0, aggregationSuccessDate: dayEnd + 7200 });
      }
      assert.equal(url.pathname, '/aggregation/v4/customers/101/accounts/103/transactions');
      assert.equal(url.searchParams.get('includePending'), 'false');
      assert.equal(url.searchParams.get('fromDate'), String(dayStart));
      assert.equal(url.searchParams.get('toDate'), String(dayEnd));
      const start = Number(url.searchParams.get('start')) - 1;
      const limit = Number(url.searchParams.get('limit'));
      const transactions = observed.slice(start, start + limit);
      return Response.json({ fromDate: String(dayStart), toDate: String(dayEnd), sort: 'desc',
        found: observed.length + (incomplete && start > 0 ? 1 : 0), displaying: transactions.length,
        moreAvailable: String(start + transactions.length < observed.length), transactions });
    },
  };
}

async function install(db) {
  for (const file of ['pilot.sql', 'finbank-review.sql']) {
    await db.exec(await readFile(new URL(`./fixtures/bank-feed/${file}`, import.meta.url), 'utf8'));
  }
  await db.query("update households set plaid_environment = 'sandbox' where id = $1", [home]);
  await db.query(`insert into auth.sessions (id, user_id, aal) values
    ($1,$5,'aal1'),($2,$5,'aal1'),($3,$6,'aal1'),($4,$7,'aal1')`, [session, secondSession, familySession, outsideSession, owner, member, outsider]);
  await db.query(`insert into accounts (id, household_id, owner_user_id, name, visibility, type, is_manual, is_asset,
    current_balance_cents, currency) values ($1,$3,$4,'Fictional checking','private','depository',true,true,9900,'USD'),
    ($2,$3,$4,'Fictional card','private','credit',true,false,-5000,'USD')`, [destination, otherAccount, home, owner]);
  await db.query("insert into account_balances (household_id, account_id, date, balance_cents) values ($1,$2,$3,9750)",
    [home, destination, firstDate]);
  await db.query(`insert into mintea_bank_pilot.connections
    (id, provider, environment, owner_id, household_id, membership_token, account_id, external_account_id, currency,
     consent_expires_at, finbank_source)
    select $1,'fixture','sandbox',$2,$3,membership_token,$4,'103','USD',clock_timestamp() + interval '1 day',$5
    from household_members where user_id = $2 and household_id = $3`, [connection, owner, home, destination, JSON.stringify(source)]);
  return fixtureFeedStore(db, scope);
}

const review = (store, selected, options) => stageFinBankFixtureReview(store, destination, readOptions(options), () => selected);
const ledger = db => rows(db, `select date::text, description, amount_cents::integer as cents,
  currency::text, is_pending, needs_review from transactions where account_id = $1 order by date`, [destination]);
const balanceState = db => rows(db, `select account.current_balance_cents::integer as balance, account.updated_at::text as revision,
  (select jsonb_agg(jsonb_build_object('date', date, 'cents', balance_cents) order by date)
    from account_balances where account_id = account.id) as snapshots
  from accounts account where account.id = $1`, [destination]);

test('FinBank imports exactly the reviewed posted selection atomically and keeps an owner-only receipt', () => scenario(async db => {
  const store = await install(db);
  const balance = await balanceState(db);
  assert.equal(balance[0].balance, 9900);
  assert.deepEqual(balance[0].snapshots, [{ date: firstDate, cents: 9750 }]);
  const peer = fixtureFeedStore(db, [member, home, familySession, 'aal1', connection]);
  const outside = fixtureFeedStore(db, [outsider, otherHome, outsideSession, 'aal1', connection]);
  const second = fixtureFeedStore(db, [owner, home, secondSession, 'aal1', connection]);
  await assert.rejects(review(store, [1], { incomplete: true }), { code: 'incomplete' });
  for (const pick of [[], [1, 1], [5], [1.5]]) {
    await assert.rejects(review(store, pick), /Choose specific observed FinBank rows/);
  }
  await assert.rejects(review(peer, [1]), { code: '42501' });
  await assert.rejects(review(outside, [1]), { code: '42501' });

  // A tipped pending hold on a different account blocks the matching original
  // purchase day even when FinBank settles it the next day at a new amount.
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description, currency, is_pending)
    values ($1,$2,$3,$4,-1500,'Fictional cafe','USD',true)`, [uuid(20), home, otherAccount, firstDate]);
  await assert.rejects(review(store, [2]), /may already be in the ledger/);
  const preview = await stageFinBankFixtureReview(store, destination, readOptions(), ({ destinationName, rows: candidates }) => {
    assert.equal(destinationName, 'Fictional checking');
    assert.deepEqual(candidates.map(({ row, description }) => [row, description]), [
      [1, 'Corner store ••••'], [2, 'Fictional cafe'], [3, 'Fictional deposit'], [4, 'Unselected purchase'],
    ]);
    assert.equal(candidates.some(candidate => 'id' in candidate), false);
    return [3, 1];
  });
  assert.equal(preview.coverage, 'observed');
  assert.equal(preview.startDate, firstDate);
  assert.equal(preview.throughDate, firstDate);
  assert.deepEqual(preview.destination, { id: destination, name: 'Fictional checking', currency: 'USD' });
  assert.deepEqual(preview.rows, expected);
  assert.equal(await second.check(preview.reviewId), null);
  assert.deepEqual(await ledger(db), []);

  // A new same-day overlap after staging prevents the entire save.
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description, currency)
    values ($1,$2,$3,$4,2456,'Another deposit','USD')`, [uuid(21), home, otherAccount, firstDate]);
  await assert.rejects(store.confirm(preview.reviewId), /may already be in the ledger/);
  assert.deepEqual(await ledger(db), []);
  await db.query('delete from transactions where id = $1', [uuid(21)]);

  // Fail after the ledger and posting inserts and before the receipt is saved.
  await db.exec(`create function reject_finbank_receipt() returns trigger language plpgsql as $$
    begin raise exception 'Simulated receipt failure'; end; $$;
    create trigger reject_finbank_receipt before insert on mintea_bank_pilot.batches
    for each row execute function reject_finbank_receipt()`);
  await assert.rejects(store.confirm(preview.reviewId), /Simulated receipt failure/);
  assert.deepEqual(await ledger(db), []);
  assert.deepEqual(await rows(db, 'select external_id from mintea_bank_pilot.postings'), []);
  assert.equal(await store.check(preview.reviewId), null);
  await db.exec('drop trigger reject_finbank_receipt on mintea_bank_pilot.batches');

  async function dropReply() {
    await store.confirm(preview.reviewId);
    throw new Error('Simulated lost confirmation reply');
  }
  await assert.rejects(dropReply, /lost confirmation reply/);
  assert.deepEqual(await second.check(preview.reviewId), { inserted: 2 });
  assert.equal(await peer.check(preview.reviewId), null);
  assert.equal(await outside.check(preview.reviewId), null);
  await assert.rejects(second.confirm(preview.reviewId), { code: '40001' });
  assert.deepEqual(await store.confirm(preview.reviewId), { inserted: 2, replayed: true });
  assert.deepEqual(await ledger(db), [
    { date: firstDate, description: 'Fictional deposit', cents: 2456, currency: 'USD', is_pending: false, needs_review: true },
    { date: postedDate, description: 'Corner store ••••', cents: -1203, currency: 'USD', is_pending: false, needs_review: true },
  ]);
  for (const reader of [member, outsider]) assert.deepEqual(await asUser(db, reader, () => ledger(db)), []);
  assert.equal((await store.open()).checkpoint, null);
  assert.deepEqual(await rows(db, 'select next_checkpoint from mintea_bank_pilot.batches'), [{ next_checkpoint: null }]);
  assert.deepEqual(await rows(db, 'select id from mintea_bank_pilot.reviews'), []);

  // A later read never restores a deleted entry or overwrites the reader's edit.
  await db.query("update transactions set description = 'My edited memo', amount_cents = -1204 where account_id = $1 and date = $2",
    [destination, postedDate]);
  await db.query('delete from transactions where account_id = $1 and date = $2', [destination, firstDate]);
  await assert.rejects(review(store, [1, 4], { debit: -12.20 }), /needs correction review/);
  const reopened = await review(store, [1, 3]);
  assert.deepEqual(reopened.rows, expected.map(row => ({ ...row, status: 'already-recorded' })));
  assert.deepEqual(await store.confirm(reopened.reviewId), { inserted: 0, replayed: false });
  assert.deepEqual(await ledger(db), [
    { date: postedDate, description: 'My edited memo', cents: -1204, currency: 'USD', is_pending: false, needs_review: true },
  ]);
  assert.deepEqual(await balanceState(db), balance);
  assert.equal((await store.open()).checkpoint, null);
  assert.equal(await store.revoke(), true);
  assert.deepEqual(await second.check(preview.reviewId), { inserted: 2 });
  await assert.rejects(store.confirm(preview.reviewId), /consent is unavailable/);
}));

test('FinBank reviews expire and reject changed source, reader, destination or consent', () => scenario(async db => {
  const store = await install(db);
  const wrongSession = fixtureFeedStore(db, [owner, home, familySession, 'aal1', connection]);
  const second = fixtureFeedStore(db, [owner, home, secondSession, 'aal1', connection]);
  const current = await store.open();
  const observed = await readFinicitySandboxTransactions(readOptions());
  const staging = [...scope, JSON.stringify(current), JSON.stringify(source), firstDate, firstDate, JSON.stringify(observed.postings), [1]];
  await asUser(db, owner, async () => {
    await assert.rejects(db.query(fixtureFeedSql.stageFinBank, staging), { code: '42501' });
    await assert.rejects(db.query('select * from mintea_bank_pilot.reviews'), { code: '42501' });
  });
  await assert.rejects(store.stageFinBank(current, { ...observed, source: { ...source, institutionId: '105' } }, [1]), { code: '40001' });
  await assert.rejects(store.stageFinBank(current, { ...observed, transactionStart: '2024-01-01' }, [1]), { code: '22023' });
  await assert.rejects(store.stageFinBank(current, observed, [1, 1]), { code: '22023' });
  await assert.rejects(store.stageFinBank(current, { ...observed, postings: [{ ...observed.postings[0], posted: false }] }, [1]), { code: '22023' });
  await assert.rejects(store.stage({ source: current, startDate: firstDate, throughDate: firstDate,
    postings: [], complete: true, nextCheckpoint: 'unverified' }), { code: '40001' });
  await assert.rejects(db.query("update mintea_bank_pilot.connections set checkpoint = 'unverified'"), { code: '23514' });
  await assert.rejects(stageFinBankFixtureReview(store, otherAccount, readOptions(), () => [1]), /does not match the fixture/);

  const first = await review(store, [1]);
  await assert.rejects(wrongSession.confirm(first.reviewId), { code: '42501' });
  await assert.rejects(second.confirm(first.reviewId), { code: '40001' });
  const replacement = await review(store, [3]);
  await assert.rejects(store.confirm(first.reviewId), { code: '40001' });
  await db.query("update mintea_bank_pilot.reviews set expires_at = clock_timestamp() - interval '1 second'");
  await assert.rejects(store.confirm(replacement.reviewId), { code: '40001' });

  const renamed = await review(store, [1]);
  await db.query("update accounts set name = 'Renamed' where id = $1", [destination]);
  await db.query("update accounts set name = 'Fictional checking' where id = $1", [destination]);
  await assert.rejects(store.confirm(renamed.reviewId), { code: '40001' });

  const changeConsent = () => db.query("update mintea_bank_pilot.connections set consent_expires_at = clock_timestamp() + interval '2 days'");
  await assert.rejects(review(store, [1], { onLastAccountRead: changeConsent }), { code: '40001' });
  const shortened = await review(store, [1]);
  await db.query("update mintea_bank_pilot.connections set consent_expires_at = clock_timestamp() - interval '1 day'");
  await assert.rejects(store.confirm(shortened.reviewId), /consent is unavailable/);
  await changeConsent();
  const shared = await review(store, [1]);
  await db.query("update accounts set visibility = 'family' where id = $1", [destination]);
  await assert.rejects(store.confirm(shared.reviewId), /destination changed/);
  await db.query("update accounts set visibility = 'private' where id = $1", [destination]);
  await assert.rejects(store.confirm(shared.reviewId), /consent is unavailable/);
  assert.equal(await store.check(shared.reviewId), null);
  assert.deepEqual(await ledger(db), []);
  assert.deepEqual(await rows(db, 'select checkpoint from mintea_bank_pilot.connections'), [{ checkpoint: null }]);
}));

test('FinBank holds indistinguishable postings with different IDs for reconciliation', () => scenario(async db => {
  const store = await install(db);
  await assert.rejects(review(store, [1, 2], { repeatDebit: true }), /needs duplicate review/);
  assert.deepEqual(await ledger(db), []);
  const staged = await review(store, [1]);
  assert.deepEqual(await store.confirm(staged.reviewId), { inserted: 1, replayed: false });
  await assert.rejects(review(store, [1], { debitId: 207 }), /needs duplicate review/);
  await assert.rejects(review(store, [1], { debitId: 207, debitPostedAt: dayEnd + 90_000 }), /may already be in the ledger/);

  await db.query("update transactions set description = 'Reader edit', amount_cents = -1337 where account_id = $1", [destination]);
  await assert.rejects(review(store, [1], { debitId: 207 }), /needs duplicate review/);
  assert.equal((await ledger(db))[0].cents, -1337);
  await db.query('delete from transactions where account_id = $1', [destination]);
  await assert.rejects(review(store, [1], { debitId: 207 }), /needs duplicate review/);
  assert.deepEqual(await ledger(db), []);
  assert.deepEqual(await rows(db, 'select external_id from mintea_bank_pilot.postings'), [{ external_id: '201' }]);
}));
