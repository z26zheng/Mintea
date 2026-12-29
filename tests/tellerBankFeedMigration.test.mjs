import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { readTellerPostedTransactions } from '../scripts/bank-feed/teller.ts';
import { fixtureFeedStore } from './fixtures/bank-feed/database.mjs';
import { previewBankFeedFixture } from './fixtures/bank-feed/runner.ts';
import { home, owner, rows, scenario } from './support/household.mjs';

const uuid = (value) => `0117feed-0000-4000-8000-${String(value).padStart(12, '0')}`;
const destination = uuid(21);
const connection = uuid(22);
const session = uuid(23);
const accountId = 'acc_fixture';
const institutionId = 'fixture_bank';
const enrollmentId = 'enr_fixture';
const accountPath = `/accounts/${accountId}`;
const transactionsPath = `${accountPath}/transactions`;
const account = {
  id: accountId, enrollment_id: enrollmentId, institution: { id: institutionId }, currency: 'USD',
  status: 'open', type: 'depository', subtype: 'checking',
  links: { transactions: `https://api.teller.io${transactionsPath}` },
};

const transaction = (id, date, amount, description, status = 'posted') => ({
  id, account_id: accountId, date, amount, description, status,
});

test('mocked Teller previews add late postings only after approval and leave failed reads out of the ledger', () => scenario(async (db) => {
  await db.exec(await readFile(new URL('./fixtures/bank-feed/pilot.sql', import.meta.url), 'utf8'));
  await db.query("update households set plaid_environment = 'sandbox' where id = $1", [home]);
  await db.query("insert into auth.sessions (id, user_id, aal) values ($1,$2,'aal1')", [session, owner]);
  await db.query(`insert into accounts (id, household_id, owner_user_id, name, visibility, type, is_manual, is_asset,
    current_balance_cents, currency) values ($1,$2,$3,'Fictional Teller destination','private','depository',true,true,9900,'USD')`,
    [destination, home, owner]);
  await db.query(`insert into mintea_bank_pilot.connections
    (id, provider, environment, owner_id, household_id, membership_token, account_id, external_account_id, currency, consent_expires_at)
    select $1,'fixture','sandbox',$2,$3,membership_token,$4,$5,'USD', clock_timestamp() + interval '1 day'
    from household_members where user_id = $2 and household_id = $3`, [connection, owner, home, destination, accountId]);

  const store = fixtureFeedStore(db, [owner, home, session, 'aal1', connection]);
  const saved = () => rows(db, `select posting.external_id as id, entry.date::text, entry.amount_cents::integer as cents,
    entry.currency from mintea_bank_pilot.postings posting join transactions entry on entry.id = posting.transaction_id
    where posting.connection_id = $1 order by entry.date, posting.external_id`, [connection]);

  const firstDate = '2024-02-01';
  const debit = transaction('txn_debit', '2024-02-18', '-12.03', 'Fictional debit 123456789012');
  const credit = transaction('txn_credit', '2024-02-05', '4.10', 'Fictional credit');
  const hold = transaction('txn_hold', '2024-02-09', '-7.45', 'Fictional purchase', 'pending');
  const settled = transaction('txn_settled', '2024-02-10', '-7.45', 'Fictional purchase');
  const backdated = transaction('txn_backdated', '2024-02-08', '-5.21', 'Fictional delayed debit');
  const late = transaction('txn_late', '2024-02-28', '-9.00', 'Fictional late debit');
  async function preview(sequence, throughDate, pages) {
    let pageIndex = 0;
    return previewBankFeedFixture({
      open: store.open,
      async page({ pageCursor, reportingDay }, signal) {
        const result = await readTellerPostedTransactions({
          accountId, institutionId, enrollmentId, positiveAmount: 'inflow', firstDate, throughDate, reportingDay, pageSize: 2, signal,
          async transport(url) {
            assert.equal(url.origin, 'https://api.teller.io');
            if (url.pathname === accountPath) return Response.json(account);
            assert.equal(url.pathname, transactionsPath);
            assert.equal(url.searchParams.get('start_date'), firstDate);
            assert.equal(url.searchParams.get('end_date'), throughDate);
            assert.equal(url.searchParams.get('count'), '2');
            assert.equal(url.searchParams.get('from_id'), pages[pageIndex - 1]?.at(-1)?.id ?? null);
            const reply = pages[pageIndex++];
            assert.ok(reply);
            if (typeof reply === 'function') return reply();
            return Response.json(reply);
          },
        });
        assert.equal(pageIndex, pages.length);
        return { ...result, pageCursor, complete: true, checkpoint: `${throughDate}:${sequence}` };
      },
      stage: store.stage,
    });
  }

  const savedCredit = { id: credit.id, date: credit.date, cents: 410, currency: 'USD' };
  const savedDebit = { id: debit.id, date: debit.date, cents: -1203, currency: 'USD' };
  const first = await preview(1, '2024-02-20', [[debit, hold], [credit], []]);
  assert.equal(first.kind, 'preview');
  assert.equal(first.startDate, firstDate);
  assert.equal(first.throughDate, '2024-02-20');
  assert.deepEqual(first.rows.map(({ amountCents, status }) => [amountCents, status]), [[-1203, 'new'], [410, 'new']]);
  assert.deepEqual(await saved(), []);
  assert.equal((await store.open()).checkpoint, null);
  assert.deepEqual(await store.confirm(first.reviewId), { inserted: 2, replayed: false });
  assert.deepEqual(await saved(), [savedCredit, savedDebit]);
  assert.deepEqual(await rows(db, `select entry.description, entry.original_description
    from mintea_bank_pilot.postings posting join transactions entry on entry.id = posting.transaction_id
    where posting.connection_id = $1 and posting.external_id = $2`, [connection, debit.id]),
    [{ description: 'Fictional debit ••••', original_description: 'Fictional debit ••••' }]);

  // Both new postings predate the ten days ending with the previous through-date.
  const expected = [
    savedCredit,
    { id: backdated.id, date: backdated.date, cents: -521, currency: 'USD' },
    { id: settled.id, date: settled.date, cents: -745, currency: 'USD' },
    savedDebit,
  ];
  const second = await preview(2, '2024-02-22', [[debit, settled], [backdated, credit], []]);
  assert.deepEqual(second.rows.map(({ status }) => status), ['already-recorded', 'new', 'new', 'already-recorded']);
  assert.deepEqual(await saved(), [savedCredit, savedDebit]);
  assert.deepEqual(await store.confirm(second.reviewId), { inserted: 2, replayed: false });
  assert.deepEqual(await saved(), expected);

  let reachedFailedContinuation = false;
  const failContinuation = () => {
    reachedFailedContinuation = true;
    return new Response(null, { status: 503 });
  };
  await assert.rejects(preview(3, '2024-02-29', [[late], failContinuation]), { code: 'unavailable' });
  assert.equal(reachedFailedContinuation, true);
  assert.deepEqual(await saved(), expected);
  assert.equal((await store.open()).checkpoint, '2024-02-22:2');

  await assert.rejects(preview(4, '2024-02-29', [[late, { ...debit, amount: '-12.04' }], []]),
    /needs correction review/);
  assert.deepEqual(await saved(), expected);

  const abandoned = await preview(5, '2024-02-29', [[late], []]);
  assert.equal(await store.revoke(), true);
  await assert.rejects(store.confirm(abandoned.reviewId), /consent is unavailable/);
  assert.equal(await store.check(abandoned.reviewId), null);
  assert.deepEqual(await store.check(second.reviewId), { inserted: 2 });
  assert.deepEqual(await saved(), expected);
  assert.deepEqual(await rows(db, 'select checkpoint from mintea_bank_pilot.connections where id = $1', [connection]),
    [{ checkpoint: '2024-02-22:2' }]);
  assert.deepEqual(await rows(db, 'select count(*)::integer as count from transactions where account_id = $1', [destination]),
    [{ count: expected.length }]);
}));
