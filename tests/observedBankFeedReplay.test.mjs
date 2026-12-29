import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readFinicitySandboxTransactions } from '../scripts/bank-feed/finicity-sandbox.ts';
import { observeMxIntegrationTransactions } from '../scripts/bank-feed/mx-integration.ts';
import { exactFeedCents } from '../scripts/bank-feed/observed-activity.ts';
import { fixtureFeedStore } from './fixtures/bank-feed/database.mjs';
import { replayObservedBankFixture } from './fixtures/bank-feed/observed-replay.ts';
import { asUser, home, member, outsider, owner, rows, scenario } from './support/household.mjs';

const uuid = (n) => `0117feed-0000-4000-8000-${String(n).padStart(12, '0')}`;
const transactionDay = '2024-02-29';
const postingDay = '2024-03-01';
const transactionStart = Date.parse(transactionDay + 'T00:00:00Z') / 1000;
const postingStart = Date.parse(postingDay + 'T00:00:00Z') / 1000;
const window = { firstDate: transactionDay, throughDate: transactionDay };
const usd = 'USD';
const mxSource = { provider: 'mx', environment: 'integration', ownerId: `USR-${uuid(1)}`, connectionId: `MBR-${uuid(2)}`,
  accountId: `ACT-${uuid(3)}`, institutionId: 'INS-fictional-bank', currency: usd };
const finicitySource = { provider: 'finicity', environment: 'sandbox', ownerId: '101', connectionId: '102', accountId: '103',
  institutionId: '104', currency: usd };

function observeMx(status = 'POSTED') {
  const userPath = `/users/${mxSource.ownerId}`;
  const memberPath = `${userPath}/members/${mxSource.connectionId}`;
  const accountPath = `${memberPath}/accounts/${mxSource.accountId}`;
  const institution = { guid: mxSource.institutionId, code: 'mxbank', self: `/institutions/${mxSource.institutionId}` };
  const connection = { guid: mxSource.connectionId, self: memberPath, institution, details: { is_manual: false },
    member_status: { status: 'CONNECTED', self: `${memberPath}/status`, is_being_aggregated: false, error: null } };
  const account = { guid: mxSource.accountId, self: accountPath, type: 'CHECKING', details: { is_manual: false, imported_at: '2024-03-02T00:00:00Z' },
    feed: { currency_code: usd } };
  const guid = `TRN-${uuid(4)}`;
  return observeMxIntegrationTransactions({ userGuid: mxSource.ownerId, memberGuid: mxSource.connectionId,
    institutionCode: institution.code, accountGuid: mxSource.accountId, ...window, async transport(url) {
      assert.equal(url.origin, 'https://int-api.mx.com');
      if (url.pathname === memberPath) return Response.json({ member: connection });
      if (url.pathname === accountPath) return Response.json({ account });
      assert.equal(url.pathname, accountPath + '/transactions');
      assert.equal(url.searchParams.get('to_date'), postingDay);
      return Response.json({ pagination: { current_page: 1, per_page: 25, total_pages: 1, total_entries: 1 }, transactions: [
        { guid, self: `${userPath}/transactions/${guid}`, account, date: transactionDay, status, type: 'CREDIT', amount: -0.29,
          currency_code: usd, description: 'Fictional refund 123456789012', details: { posted_at: '2024-02-29T23:20:00-02:00',
            is_manual: false, has_been_split: false } },
      ] });
    } });
}

function observeFinicity({ status = 'active', amount = -12.03, partial = false } = {}) {
  const testUsername = 'fixture-banking-user';
  const { ownerId: customerId, accountId, institutionId, connectionId: institutionLoginId } = finicitySource;
  const accountPath = `/aggregation/v2/customers/${customerId}/accounts/${accountId}`;
  return readFinicitySandboxTransactions({ customerId, testUsername, accountId, institutionId, institutionLoginId,
    ...window, pageSize: 1, async transport(url) {
      assert.equal(url.origin, 'https://api.finicity.com');
      if (url.pathname === '/aggregation/v1/customers') return Response.json({ displaying: 1, moreAvailable: false,
        customers: [{ id: customerId, type: 'testing', username: testUsername }] });
      if (url.pathname === accountPath) return Response.json({ id: accountId, customerId, institutionId, institutionLoginId: 102,
        type: 'checking', status: 'active', currency: usd, aggregationStatusCode: 0, aggregationSuccessDate: postingStart + 3600 });
      assert.equal(url.pathname, `/aggregation/v4/customers/${customerId}/accounts/${accountId}/transactions`);
      const firstPage = url.searchParams.get('start') === '1';
      return Response.json({ fromDate: String(transactionStart), toDate: String(postingStart - 1), sort: 'desc',
        found: partial ? 2 : 1, displaying: firstPage ? 1 : 0, moreAvailable: partial ? 'true' : 'false',
        transactions: firstPage ? [{ id: 201, accountId: 103, customerId: 101, status, amount, currency: usd,
          transactionDate: postingStart - 1, postedDate: postingStart + 1800, description: 'Fictional purchase' }] : [],
      });
    } });
}

test('the observed cents conversion accepts only bounded decimal dollars on the wire', () => {
  for (const [wire, cents] of [['-0.0000', 0], ['0.2900', 29], ['-12.03', -1203], ['10000000000.00', 1_000_000_000_000]]) {
    assert.equal(exactFeedCents(wire), cents);
  }
  for (const wire of [undefined, '1\n', '1e-300', '001.2', '1.00000000000000001', '0.001', '10000000000.01']) {
    assert.equal(exactFeedCents(wire), null);
  }
});

test('fictional MX and Finicity observations replay only against separately verified postings and an approved destination', () => scenario(async db => {
  await db.exec(await readFile(new URL('./fixtures/bank-feed/pilot.sql', import.meta.url), 'utf8'));
  await db.query("update households set plaid_environment = 'sandbox' where id = $1", [home]);
  const session = uuid(11);
  const memberSession = uuid(12);
  await db.query("insert into auth.sessions (id, user_id, aal) values ($1,$2,'aal1'),($3,$4,'aal1')", [session, owner, memberSession, member]);
  async function provision(n, source) {
    const destinationId = uuid(n);
    const connection = uuid(n + 1);
    await db.query(`insert into accounts (id, household_id, owner_user_id, name, visibility, type, is_manual, is_asset,
      current_balance_cents, currency) values ($1,$2,$3,'Fictional destination','private','depository',true,true,9900,'USD')`,
      [destinationId, home, owner]);
    await db.query(`insert into mintea_bank_pilot.connections
      (id, provider, environment, owner_id, household_id, membership_token, account_id, external_account_id, currency, consent_expires_at)
      select $1,'fixture','sandbox',$2,$3,membership_token,$4,$5,'USD', clock_timestamp() + interval '1 day'
      from household_members where user_id = $2 and household_id = $3`, [connection, owner, home, destinationId, source.accountId]);
    return { connection, destinationId, store: fixtureFeedStore(db, [owner, home, session, 'aal1', connection]) };
  }
  const mx = await provision(21, mxSource);
  const finicity = await provision(31, finicitySource);
  const { observation: mxObserved, summary } = await observeMx();
  const finicityObserved = await observeFinicity();
  assert.equal(summary.postedOutsideWindow, 1);
  assert.equal(finicityObserved.outsideWindow, 1);
  assert.equal(finicityObserved.pending, null);
  for (const observation of [mxObserved, finicityObserved]) {
    assert.equal(observation.coverage, 'observed');
    assert.equal('checkpoint' in observation || 'complete' in observation, false);
  }
  const verified = (source, destinationId, expectedPostings) => ({ source, destinationId, expectedPostings,
    transactionStart: transactionDay, transactionThrough: transactionDay, postingStart: postingDay, postingThrough: postingDay,
    previousCheckpoint: null, nextCheckpoint: 'fictional-reconciled-posting-day' });
  const mxEvidence = verified(mxSource, mx.destinationId, [{ id: 'trn-' + uuid(4), date: postingDay, transactionDate: transactionDay,
    amountCents: 29, currency: usd, description: 'Fictional refund ••••', posted: true }]);
  const finicityEvidence = verified(finicitySource, finicity.destinationId, [{ id: '201', date: postingDay, transactionDate: transactionDay,
    amountCents: -1203, currency: usd, description: 'Fictional purchase', posted: true }]);
  const saved = () => rows(db, `select account_id, date::text, amount_cents::integer as cents, description from transactions
    where account_id in ($1,$2) order by account_id`, [mx.destinationId, finicity.destinationId]);

  assert.throws(() => replayObservedBankFixture(mx.store, finicityObserved, mxEvidence), /fictional source/);
  assert.throws(() => replayObservedBankFixture(mx.store, mxObserved, { ...mxEvidence,
    source: { ...mxSource, ownerId: `USR-${uuid(9)}` } }), /fictional source/);
  assert.throws(() => replayObservedBankFixture(mx.store, mxObserved, { ...mxEvidence,
    expectedPostings: [{ ...mxEvidence.expectedPostings[0], transactionDate: postingDay }] }), /verified fixture postings/);
  assert.throws(() => replayObservedBankFixture(mx.store, { ...mxObserved, postings: [] }, mxEvidence), /verified fixture postings/);
  await assert.rejects(replayObservedBankFixture(mx.store, mxObserved, { ...mxEvidence,
    postingStart: transactionDay, postingThrough: transactionDay }), /completed fixture feed checkpoint/);
  await assert.rejects(replayObservedBankFixture(finicity.store, mxObserved, mxEvidence), /destination or checkpoint/);
  const memberStore = fixtureFeedStore(db, [member, home, memberSession, 'aal1', mx.connection]);
  await assert.rejects(replayObservedBankFixture(memberStore, mxObserved, mxEvidence), /fixture feed owner/);
  await assert.rejects(observeFinicity({ partial: true }), { code: 'incomplete' });
  const shadow = await observeFinicity({ status: 'shadow' });
  assert.throws(() => replayObservedBankFixture(finicity.store, shadow, finicityEvidence), /unresolved fixture activity/);
  const { observation: pending } = await observeMx('PENDING');
  assert.throws(() => replayObservedBankFixture(mx.store, pending, mxEvidence), /unresolved fixture activity/);
  assert.deepEqual(await saved(), []);

  const mxPreview = await replayObservedBankFixture(mx.store, mxObserved, mxEvidence);
  assert.deepEqual(mxPreview.rows, [{ date: postingDay, amountCents: 29, currency: usd, description: 'Fictional refund ••••', status: 'new' }]);
  assert.equal((await mx.store.open()).checkpoint, null);
  assert.deepEqual(await saved(), []);
  assert.deepEqual(await mx.store.confirm(mxPreview.reviewId), { inserted: 1, replayed: false });
  await assert.rejects(replayObservedBankFixture(mx.store, mxObserved, mxEvidence), /destination or checkpoint/);

  const overlap = await observeFinicity({ amount: 0.29 });
  await assert.rejects(replayObservedBankFixture(finicity.store, overlap, { ...finicityEvidence,
    expectedPostings: [{ ...finicityEvidence.expectedPostings[0], amountCents: 29 }] }), /may already be in the ledger/);
  assert.equal((await finicity.store.open()).checkpoint, null);
  const finicityPreview = await replayObservedBankFixture(finicity.store, finicityObserved, finicityEvidence);
  assert.deepEqual(await finicity.store.confirm(finicityPreview.reviewId), { inserted: 1, replayed: false });
  assert.deepEqual(await finicity.store.confirm(finicityPreview.reviewId), { inserted: 1, replayed: true });
  assert.deepEqual(await saved(), [
    { account_id: mx.destinationId, date: postingDay, cents: 29, description: 'Fictional refund ••••' },
    { account_id: finicity.destinationId, date: postingDay, cents: -1203, description: 'Fictional purchase' },
  ]);
  for (const viewer of [member, outsider]) assert.deepEqual(await asUser(db, viewer, saved), []);
  assert.deepEqual(await rows(db, 'select current_balance_cents::integer as cents from accounts where id in ($1,$2)',
    [mx.destinationId, finicity.destinationId]), [{ cents: 9900 }, { cents: 9900 }]);
}));
