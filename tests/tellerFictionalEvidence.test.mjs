import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyFictionalTellerEvidence } from './fixtures/bank-feed/teller-evidence.ts';

const origin = 'https://api.teller.io';
const accountId = 'acc_fixture';
const institutionId = 'fixture_bank';
const enrollmentId = 'enr_fixture';
const accountPath = `/accounts/${accountId}`;
const transactionsPath = `${accountPath}/transactions`;
const account = {
  id: accountId, enrollment_id: enrollmentId, institution: { id: institutionId }, currency: 'USD',
  status: 'open', type: 'depository', subtype: 'checking', links: { transactions: origin + transactionsPath },
};
const debit = { id: 'txn_withdrawal', date: '2024-02-16', amountCents: 1203 };
const credit = { id: 'txn_deposit', date: '2024-02-15', amountCents: 407 };
const mark = 'fictional-token-in-diagnostic';

function row({ id, date }, amount, extras = {}) {
  return { id, date, account_id: accountId, status: 'posted', amount, description: 'Fictional evidence ' + mark, ...extras };
}

function mock(pages, metadata = account) {
  const calls = [];
  let index = 0;
  return {
    calls,
    async verify(options = {}) {
      return verifyFictionalTellerEvidence({
        accountId, institutionId, enrollmentId, firstDate: credit.date, throughDate: debit.date, reportingDay: debit.date, debit, credit,
        async mockTransport(url, init) {
          assert.equal(url.origin, origin);
          assert.equal(init.method, 'GET');
          calls.push(url.pathname + url.search);
          if (url.pathname === accountPath) return Response.json(metadata);
          assert.equal(url.pathname, transactionsPath);
          const reply = pages[index++];
          return typeof reply === 'function' ? reply() : Response.json(reply);
        },
        ...options,
      });
    },
  };
}

test('fictional Teller evidence verifies both amount conventions only after the empty page', async () => {
  for (const [debitAmount, creditAmount, positiveAmount] of [
    ['-12.03', '4.07', 'inflow'], ['12.03', '-4.07', 'outflow'],
  ]) {
    const fake = mock([[row(debit, debitAmount)], [row(credit, creditAmount)], []]);
    assert.deepEqual(await fake.verify(), { verified: true, positiveAmount });
    const query = `${transactionsPath}?start_date=2024-02-15&end_date=2024-02-16&count=1`;
    assert.deepEqual(fake.calls, [accountPath, query, `${query}&from_id=${debit.id}`, `${query}&from_id=${credit.id}`]);
  }
});

test('fictional Teller evidence rejects ambiguous or unmatched movements and repeated identities', async () => {
  const validDebit = row(debit, '-12.03');
  const validCredit = row(credit, '4.07');
  assert.deepEqual(await mock([[validDebit], [row(credit, '-4.07')], []]).verify(),
    { verified: false, reason: 'direction_unverified' });
  for (const differentCredit of [
    { ...validCredit, amount: '4.70' },
    { ...validCredit, id: 'txn_unrelated' },
    { ...validCredit, date: debit.date },
    { ...validCredit, status: 'pending' },
  ]) {
    assert.deepEqual(await mock([[validDebit], [differentCredit], []]).verify(),
      { verified: false, reason: 'posting_mismatch' });
  }
  assert.deepEqual(await mock([[validDebit], [validDebit], [validCredit], []]).verify(),
    { verified: false, reason: 'read_failed' });
  const invalid = mock([]);
  assert.deepEqual(await invalid.verify({ credit: { ...credit, id: debit.id } }),
    { verified: false, reason: 'invalid_evidence' });
  assert.deepEqual(await invalid.verify({ debit: { ...debit, amountCents: -1203 } }),
    { verified: false, reason: 'invalid_evidence' });
  assert.deepEqual(invalid.calls, []);
});

test('fictional Teller evidence omits credentials and diagnostics on a failed or unverified read', async () => {
  const accountMismatch = mock([], { ...account, enrollment_id: 'enr_other' });
  assert.deepEqual(await accountMismatch.verify(), { verified: false, reason: 'read_failed' });
  assert.deepEqual(accountMismatch.calls, [accountPath]);

  const terminalFailures = [
    () => { throw new Error(mark, { cause: { Authorization: 'Basic ' + mark } }); },
    () => Response.json({ error: mark }, { status: 503, headers: { 'X-Fictional-Authorization': mark } }),
  ];
  for (const fail of terminalFailures) {
    const fake = mock([[row(debit, '-12.03')], [row(credit, '4.07')], fail]);
    const result = await fake.verify();
    assert.deepEqual(result, { verified: false, reason: 'read_failed' });
    assert.doesNotMatch(JSON.stringify(result), new RegExp(mark));
    assert.equal(fake.calls.length, 4);
  }
});
