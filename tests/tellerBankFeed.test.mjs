import assert from 'node:assert/strict';
import test from 'node:test';
import { readTellerPostedTransactions, TellerReadError, verifyTellerAccount } from '../scripts/bank-feed/teller.ts';

const origin = 'https://api.teller.io';
const accountId = 'acc_fixture';
const institutionId = 'fixture_bank';
const enrollmentId = 'enr_fixture';
const base = `/accounts/${accountId}`;
const transactions = `${base}/transactions`;
const account = {
  id: accountId, enrollment_id: enrollmentId, institution: { id: institutionId }, currency: 'USD', status: 'open',
  type: 'depository', subtype: 'checking', links: { transactions: `${origin}${transactions}` },
};
const posting = (id, date, amount, extra = {}) => ({ id, date, amount, account_id: accountId, description: 'Fixture posting',
  status: 'posted', ...extra });

function mock(pages, metadata = account) {
  const calls = [];
  const read = (extra = {}) => readTellerPostedTransactions({ accountId, institutionId, enrollmentId, positiveAmount: 'inflow',
    firstDate: '2024-02-01', throughDate: '2024-02-29', reportingDay: '2024-03-02', pageSize: 3,
    transport: async (url, init) => {
      assert.equal(url.origin, origin);
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Accept, 'application/json');
      assert.equal(init.signal.aborted, false);
      calls.push(url.pathname + url.search);
      if (url.pathname === base) return Response.json(metadata);
      assert.equal(url.pathname, transactions);
      const reply = pages.shift();
      return typeof reply === 'function' ? reply() : Response.json(reply);
    }, ...extra });
  return { read, calls };
}

const code = (expected) => (error) => error instanceof TellerReadError && error.code === expected;

test('Teller reads the reviewed USD checking account and advances only exclusive page IDs inside the inclusive window', async () => {
  const fake = mock([
    [posting('txn_debit', '2024-02-29', '-12.03', { details: { processing_status: 'pending' } }),
      posting('txn_hold', '2024-02-28', '0.00', { status: 'pending', details: { processing_status: 'complete' } })],
    [posting('txn_credit', '2024-02-03', '+4.1', { description: 'Fixture credit 💵' })],
    [],
  ]);
  assert.deepEqual(await fake.read(), { coverage: 'observed', externalAccountId: accountId, currency: 'USD', startDate: '2024-02-01', throughDate: '2024-02-29', postings: [
    { id: 'txn_debit', date: '2024-02-29', amountCents: -1203, currency: 'USD', description: 'Fixture posting', posted: true },
    { id: 'txn_credit', date: '2024-02-03', amountCents: 410, currency: 'USD', description: 'Fixture credit 💵', posted: true },
  ] });
  assert.deepEqual(fake.calls, [base, `${transactions}?start_date=2024-02-01&end_date=2024-02-29&count=3`,
    `${transactions}?start_date=2024-02-01&end_date=2024-02-29&count=3&from_id=txn_hold`,
    `${transactions}?start_date=2024-02-01&end_date=2024-02-29&count=3&from_id=txn_credit`]);

  const reversed = mock([[posting('txn_positive', '2024-02-29', '0.01'), posting('txn_negative', '2024-02-29', '-0.09')], []]);
  const lookup = await reversed.read({ positiveAmount: 'outflow', firstDate: '2024-02-15' });
  assert.equal(lookup.startDate, '2024-02-15');
  assert.deepEqual(lookup.postings.map(({ amountCents }) => amountCents), [-1, 9]);
  await assert.rejects(mock([]).read({ positiveAmount: undefined }), code('invalid_request'));
});

test('Teller rejects unreviewed account data and capability links without contacting their targets', async () => {
  for (const change of [
    { id: 'acc_other' }, { enrollment_id: 'enr_other' }, { institution: { id: 'other_bank' } }, { currency: 'CAD' },
    { status: 'closed' }, { type: 'credit' }, { subtype: 'savings' }, { links: undefined }, { links: {} },
    { links: { transactions: 'not a URL' } },
    { links: { transactions: 'https://attacker.example/account' } },
    { links: { transactions: `${origin}${transactions}?from_id=unreviewed` } },
  ]) {
    const fake = mock([], { ...account, ...change });
    await assert.rejects(fake.read(), code('account_changed'));
    assert.deepEqual(fake.calls, [base]);
  }
  await assert.rejects(mock([]).read({ accountId: '../elsewhere' }), code('invalid_request'));
  await assert.rejects(mock([]).read({ throughDate: '2025-02-29' }), code('invalid_request'));
  const tooWide = mock([]);
  await assert.rejects(tooWide.read({ throughDate: '2024-03-03', reportingDay: '2024-03-03' }), code('invalid_request'));
  assert.deepEqual(tooWide.calls, []);
  const future = mock([[]]);
  await assert.rejects(future.read({ firstDate: '2024-03-01', throughDate: '2024-03-03' }), code('invalid_request'));
  await assert.rejects(future.read({ reportingDay: '2024-02-30' }), code('invalid_request'));
  assert.deepEqual(future.calls, []);
  assert.equal((await mock([[]]).read({ throughDate: '2024-03-02' })).throughDate, '2024-03-02');
});

test('Teller rejects incomplete windows, changed identities and invalid monetary values', async () => {
  for (const invalid of [
    posting('txn_invalid', '2024-01-31', '-15.30'), posting('txn_invalid', '2024-03-01', '-15.30'),
    posting('txn_invalid', '2024-02-30', '-15.30'), posting('txn_invalid', '2024-02-29', '-15.30', { account_id: 'acc_other' }),
  ]) await assert.rejects(mock([[invalid]]).read(), code('incomplete'));
  for (const invalid of [1.23, '1.234', '1e2', '10000000000.01', '-0.00', ' 12.34', '12.34 USD']) {
    await assert.rejects(mock([[posting('txn_invalid', '2024-02-29', invalid)]]).read(), code('invalid_response'));
  }
  await assert.rejects(mock([[posting('txn_invalid', '2024-02-29', '1.00', { currency: 'CAD' })]]).read(), code('invalid_response'));
  await assert.rejects(mock([[posting('txn_invalid', '2024-02-29', '1.00', { status: 'removed' })]]).read(), code('invalid_response'));
  for (const description of ['Fictional\u0000text', 'Fictional\ud800text', 'Fictional\udc00text']) {
    await assert.rejects(mock([[posting('txn_invalid', '2024-02-29', '1.00', { description })]]).read(), code('invalid_response'));
  }
  const boundary = posting('txn_boundary', '2024-02-26', '-2.50');
  const first = [posting('txn_first', '2024-02-29', '-2.00'), boundary];
  for (const second of [[boundary], [posting('txn_newer', '2024-02-27', '1.00')]]) {
    await assert.rejects(mock([first, second]).read(), code('incomplete'));
  }
  const full = Array.from({ length: 20 }, (_, index) => [posting(`txn_${index}`, '2024-02-29', '1.00')]);
  const capped = mock(full);
  await assert.rejects(capped.read({ pageSize: 1 }), code('incomplete'));
  assert.equal(capped.calls.length, 21);
  const finishesAtCap = mock(Array.from({ length: 19 }, (_, index) => [posting(`txn_${index}`, '2024-02-29', '1.00')]).concat([[]]));
  assert.equal((await finishesAtCap.read({ pageSize: 1 })).postings.length, 19);
});

test('Teller returns observed coverage when a newer posting arrives before the active cursor', async () => {
  const postings = [posting('txn_first', '2024-02-29', '-2.00'), posting('txn_second', '2024-02-27', '1.00')];
  const found = await mock([]).read({
    pageSize: 1,
    async transport(url) {
      if (url.pathname === base) return Response.json(account);
      const cursor = url.searchParams.get('from_id');
      if (!cursor) {
        const first = postings.slice(0, 1);
        postings.unshift(posting('txn_late_head', '2024-02-29', '-9.00'));
        return Response.json(first);
      }
      const offset = postings.findIndex(({ id }) => id === cursor) + 1;
      return Response.json(postings.slice(offset, offset + 1));
    },
  });
  assert.equal(found.coverage, 'observed');
  assert.deepEqual(found.postings.map(({ id }) => id), ['txn_first', 'txn_second']);
  assert.equal(postings[0].id, 'txn_late_head');
});

test('Teller masks account references and drops format controls before returning observed postings', async () => {
  const result = await mock([[posting('txn_transfer', '2024-02-29', '-2.00', {
    description: 'Transfer 42 from １２３４\u200b\u00a0٥٦٧٨\u202f९०१२\u2011𝟛𝟜 ref １２３４－５６７８－９０１２',
  })], []]).read();
  assert.equal(result.postings[0].description, 'Transfer 42 from •••• ref ••••');
});

test('the account-only verification shares the Teller response budget, deadline and cancellation', async () => {
  const verify = (transport, options = {}) => verifyTellerAccount({ accountId, institutionId, enrollmentId, transport, ...options });
  assert.equal(await verify(async (url) => {
    assert.equal(url.href, `${origin}${base}`);
    return Response.json({ ...account, links: undefined });
  }), undefined);
  await assert.rejects(verify(async () => Response.json({ ...account, status: 'closed' })), code('account_changed'));
  await assert.rejects(verify(async () => new Response('x'.repeat(1_048_577))), code('too_large'));
  await assert.rejects(verify(() => new Promise(() => {}), { timeoutMs: 15 }), code('timeout'));
  const controller = new AbortController();
  await assert.rejects(verify(async () => {
    controller.abort(new Error('private cancellation reason'));
    return Response.json(account);
  }, { signal: controller.signal }), (error) => code('cancelled')(error) && !error.message.includes('private'));
});

test('Teller discards redirects, provider diagnostics, stalled requests and oversized responses', async () => {
  await assert.rejects(mock([() => Response.redirect('https://attacker.example', 302)]).read(), code('invalid_response'));
  await assert.rejects(mock([() => new Response('private provider detail', { status: 403 })]).read(),
    (error) => code('access_denied')(error) && !error.message.includes('private'));
  await assert.rejects(mock([() => new Response('private provider detail', { status: 429 })]).read(), code('rate_limited'));
  const transportError = Object.assign(new TellerReadError('unavailable'), { message: 'private transport detail' });
  await assert.rejects(mock([() => { throw transportError; }]).read(),
    (error) => code('unavailable')(error) && !error.message.includes('private'));
  await assert.rejects(mock([() => new Response('x'.repeat(1_048_577))]).read(), code('too_large'));
  await assert.rejects(mock([() => new Promise(() => {})]).read({ timeoutMs: 15 }), code('timeout'));
  const controller = new AbortController();
  await assert.rejects(mock([() => { controller.abort(new Error('private cancellation reason')); return Response.json([]); }])
    .read({ signal: controller.signal }), (error) => code('cancelled')(error) && !error.message.includes('private'));
});
