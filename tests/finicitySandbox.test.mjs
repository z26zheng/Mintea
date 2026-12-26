import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FinicityReadError, finicityReadErrorCode, readFinicitySandboxTransactions } from '../scripts/bank-feed/finicity-sandbox.ts';
import { summarizeFinBankActivity } from '../scripts/check-finicity-sandbox.mjs';

const customer = { id: '123', username: 'mock-user-1', type: 'testing' };
const lookup = { customers: [customer], moreAvailable: false, displaying: 1 };
const account = {
  id: '456', customerId: customer.id, institutionId: '789', institutionLoginId: 551,
  status: 'active', type: 'checking', currency: 'USD', aggregationStatusCode: 0,
  aggregationSuccessDate: 1709424000, number: 'fictional-mask',
};
const options = {
  customerId: customer.id, testUsername: customer.username, accountId: account.id, institutionId: account.institutionId,
  institutionLoginId: '551', firstDate: '2024-02-01', throughDate: '2024-02-29',
};
const start = Date.parse('2024-02-01T00:00:00Z') / 1000;
const end = Date.parse('2024-03-01T00:00:00Z') / 1000 - 1;
const debit = { id: 11, amount: -12.03, status: 'active', accountId: 456, customerId: 123,
  description: 'Cafe １２３４\u200b—5678', postedDate: end, transactionDate: end - 86_400 };
const credit = { ...debit, id: 12, amount: 0.29, description: 'Refund', postedDate: start, transactionDate: undefined };
const page = (transactions, extra = {}) => ({
  fromDate: String(start), toDate: String(end), sort: 'desc', found: transactions.length,
  displaying: transactions.length, moreAvailable: 'false', transactions, ...extra,
});
const expect = code => error => error instanceof FinicityReadError && error.code === code &&
  !/private|fictional-mask|123|456/.test(error.message);
function scripted(responses) {
  const calls = [];
  return {
    calls,
    transport: async (url, init) => {
      calls.push({ url: new URL(url), init });
      const value = responses[calls.length - 1];
      if (value === customer) return Response.json(lookup);
      if (typeof value === 'function') return value();
      return Response.json(value);
    },
  };
}
function read(responses, changes = {}) {
  const { transport } = scripted(responses);
  return readFinicitySandboxTransactions({ ...options, transport, ...changes });
}

test('FinBank binds one testing account, traverses one-based pages, and keeps cents and posted dates', async () => {
  const first = page([debit], { found: 2, moreAvailable: 'true' });
  const last = page([credit], { found: 2 });
  const { transport, calls } = scripted([customer, account, first, last, account]);
  const observed = await readFinicitySandboxTransactions({ ...options, pageSize: 1, transport });
  assert.deepEqual(observed, {
    coverage: 'observed', source: { provider: 'finicity', environment: 'sandbox', ownerId: '123', connectionId: '551',
      accountId: '456', institutionId: '789', currency: 'USD' }, transactionStart: '2024-02-01', transactionThrough: '2024-02-29',
    postings: [
      { id: '11', transactionDate: '2024-02-28', date: '2024-02-29', amountCents: -1203, currency: 'USD', description: 'Cafe ••••', posted: true },
      { id: '12', transactionDate: null, date: '2024-02-01', amountCents: 29, currency: 'USD', description: 'Refund', posted: true },
    ], pending: null, shadows: 0, unsupported: 0, zeroAmounts: 0, outsideWindow: 0,
  });
  assert.deepEqual(calls.map(call => call.url.pathname), [
    '/aggregation/v1/customers', '/aggregation/v2/customers/123/accounts/456',
    '/aggregation/v4/customers/123/accounts/456/transactions', '/aggregation/v4/customers/123/accounts/456/transactions',
    '/aggregation/v2/customers/123/accounts/456',
  ]);
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { type: 'testing', username: customer.username, limit: '1' });
  assert.deepEqual(calls.slice(2, 4).map(call => Object.fromEntries(call.url.searchParams)),
    ['1', '2'].map(index => ({ fromDate: String(start), toDate: String(end), start: index, limit: '1', sort: 'desc', includePending: 'false' })));
});

test('FinBank excludes shadow rows and keeps a late posting in its original transaction window', async () => {
  const result = await read([customer, account, page([
    { ...debit, id: 21, status: 'shadow', postedDate: undefined },
    { ...debit, id: 22, postedDate: end + 1 },
    credit,
  ]), account]);
  assert.deepEqual(result.postings.map(p => [p.id, p.date]), [['22', '2024-03-01'], ['12', '2024-02-01']]);
  assert.equal(result.shadows, 1);
  assert.equal(result.outsideWindow, 1);
  assert.equal('checkpoint' in result, false);
  assert.deepEqual((await read([customer, account, page([]), account])).postings, []);
});

test('FinBank counts zero amounts separately and includes them in pagination and identity checks', async () => {
  const zero = { ...debit, amount: 0, postedDate: end + 1 };
  const first = page([zero], { found: 2, moreAvailable: 'true' });
  const second = page([credit], { found: 2 });
  const { transport, calls } = scripted([customer, account, first, second, account]);
  const observed = await readFinicitySandboxTransactions({ ...options, transport, pageSize: 1 });
  assert.deepEqual(observed.postings.map(({ id }) => id), ['12']);
  assert.equal(observed.zeroAmounts, 1);
  assert.equal(observed.outsideWindow, 0);
  assert.deepEqual(calls.slice(2, 4).map(({ url }) => url.searchParams.get('start')), ['1', '2']);
  await assert.rejects(read([customer, account, first, page([zero], { found: 2 })]), expect('invalid_response'));
  for (const status of ['active', 'shadow']) {
    const undated = { ...zero, status, postedDate: undefined, transactionDate: undefined };
    await assert.rejects(read([customer, account, page([undated])]), expect('incomplete'));
  }
});

test('no account is read for an active, mismatched or unknown customer', async () => {
  for (const bad of [{ type: 'active' }, { id: '999' }, { type: 'Testing' }, { type: undefined }, { username: 'mock-user-2' }]) {
    const { calls, transport } = scripted([{ ...lookup, customers: [{ ...customer, ...bad }] }]);
    await assert.rejects(readFinicitySandboxTransactions({ ...options, transport }), expect('wrong_environment'));
    assert.equal(calls.length, 1);
  }
  for (const bad of [{ displaying: 0 }, { customers: [customer, customer] }, { moreAvailable: true }, { found: 2 }]) {
    await assert.rejects(read([{ ...lookup, ...bad }]), expect('wrong_environment'));
  }
  for (const bad of [{ aggregationSuccessDate: end - 1 }, { id: '111' }, { customerId: '999' }, { currency: 'EUR' }, { status: 'pending' }, { type: 'savings' },
    { institutionId: '000' }, { institutionLoginId: 888 }, { aggregationStatusCode: 1 }, { aggregationSuccessDate: undefined }]) {
    await assert.rejects(read([customer, { ...account, ...bad }]), expect('account_changed'));
  }
  for (const bad of [{ aggregationSuccessDate: account.aggregationSuccessDate + 1 }, { institutionLoginId: 900 }]) {
    await assert.rejects(read([customer, account, page([credit]), { ...account, ...bad }]), expect('account_changed'));
  }
});

test('FinBank requires unexpired and unchanged authorization before and after the transaction read', async () => {
  const expired = { authorizationExpires: true, authorizationEndDate: '2024-03-01T00:00:00Z' };
  const current = { ...account, authorizationExpires: true, authorizationEndDate: '2999-03-01T00:00:00.000+03:00' };
  for (const bad of [expired, { authorizationExpires: true }, { authorizationExpires: 'false' },
    { authorizationEndDate: '2024-01-01' }, { authorizationStartDate: '2999-01-01T00:00:00Z' },
    { authorizationExpires: true, authorizationEndDate: '2999-02-29T00:00:00Z' }]) {
    const { calls, transport } = scripted([customer, { ...account, ...bad }]);
    await assert.rejects(readFinicitySandboxTransactions({ ...options, transport }), expect('account_changed'));
    assert.equal(calls.length, 2);
  }
  await assert.rejects(read([customer, current, page([debit]), { ...account, ...expired }]), expect('account_changed'));
  await assert.rejects(read([customer, current, page([debit]), account]), expect('account_changed'));
  assert.equal((await read([customer, current, page([debit]), current])).postings.length, 1);
});

test('FinBank rejects invalid identifiers and unclosed or unbounded dates before transport', async () => {
  for (const changes of [{ testUsername: 'person@example.test' }, { testUsername: '' }, { customerId: '1/2' }, { accountId: '0001' }, { institutionLoginId: 551 },
    { institutionId: '9007199254740992' }, { firstDate: '2024-02-30' }, { firstDate: '2024-01-01' },
    { throughDate: '2024-01-31' }, { firstDate: '2999-01-01', throughDate: '2999-01-02' },
    { pageSize: 0 }, { pageSize: 101 }, { timeoutMs: 0 }]) {
    const { calls, transport } = scripted([]);
    await assert.rejects(readFinicitySandboxTransactions({ ...options, ...changes, transport }), expect('invalid_request'));
    assert.equal(calls.length, 0);
  }
});

test('FinBank rejects inconsistent pages, changing totals, repeated rows and out-of-order dates', async () => {
  for (const bad of [{ found: 2 }, { found: '1' }, { moreAvailable: true }, { sort: 'asc' },
    { displaying: 0 }, { fromDate: '0' }, { toDate: String(end + 1) }]) {
    await assert.rejects(read([customer, account, page([debit], bad)]), expect('incomplete'));
  }
  const first = page([debit], { found: 2, moreAvailable: 'true' });
  await assert.rejects(read([customer, account, first, page([credit])]), expect('incomplete'));
  await assert.rejects(read([customer, account, first, page([debit], { found: 2 })]), expect('invalid_response'));
  await assert.rejects(read([customer, account, page([credit, debit])]), expect('incomplete'));
  await assert.rejects(read([customer, account, page([{ ...debit, transactionDate: end + 1 }])]), expect('incomplete'));
  await assert.rejects(read([customer, account, page([debit], { found: 501, moreAvailable: 'true' })]), expect('too_large'));
});

test('FinBank verifies posted status, wire precision, ownership, description and currency', async () => {
  for (const bad of [{ amount: -12.034 }, { amount: '1203' }, { id: 1e18 }, { currency: 'CAD' }, { postedDate: undefined },
    { status: 'pending' }, { status: 'other' }, { customerId: 999 }, { accountId: 100 }, { description: '\u200b' },
    { description: 'private\ntext' }, { description: '0'.repeat(513) }]) {
    await assert.rejects(read([customer, account, page([{ ...debit, ...bad }])]), expect('invalid_response'));
  }
  const wire = token => () => new Response(JSON.stringify(page([debit])).replace('-12.03', token));
  await assert.rejects(read([customer, account, wire('1.00000000000000001')]), expect('invalid_response'));
  const [posted] = (await read([customer, account, wire('-12.0300'), account])).postings;
  assert.equal(posted.amountCents, -1203);
});

test('FinBank suppresses diagnostics, redirects, stalled requests and excessive reads', async () => {
  await assert.rejects(read([() => { throw new Error('private response'); }]), expect('unavailable'));
  await assert.rejects(read([() => Response.redirect('https://example.test/')]), expect('invalid_response'));
  await assert.rejects(read([() => new Response('private diagnostic', { status: 401 })]), expect('access_denied'));
  await assert.rejects(read([() => new Response('private diagnostic', { status: 429 })]), expect('rate_limited'));
  await assert.rejects(read([() => new Promise(() => {})], { timeoutMs: 12 }), expect('timeout'));
  await assert.rejects(read([customer, account, () => new Response(' '.repeat(1048576))]), expect('too_large'));
  await assert.rejects(read([], { signal: AbortSignal.abort(new Error('private reason')) }), expect('cancelled'));
});

test('opt-in command uses only pinned read routes, discards all details and never prints credentials', async () => {
  const env = {
    MINTEA_FINICITY_SANDBOX_QA: '1', MINTEA_FINICITY_SANDBOX_APP_KEY: 'fictional-key',
    MINTEA_FINICITY_SANDBOX_APP_TOKEN: 'fictional-token', MINTEA_FINICITY_TEST_CUSTOMER: '123',
    MINTEA_FINICITY_TEST_ACCOUNT: '456', MINTEA_FINICITY_TEST_INSTITUTION: '789',
    MINTEA_FINICITY_TEST_USERNAME: customer.username, MINTEA_FINICITY_TEST_LOGIN: '551', MINTEA_FINICITY_FIRST_DATE: '2024-02-01', MINTEA_FINICITY_THROUGH_DATE: '2024-02-29',
  };
  const { calls, transport } = scripted([customer, account, page([debit, { ...debit, id: 42, amount: 0 }, credit]), account]);
  for (const bad of [{ MINTEA_FINICITY_SANDBOX_QA: '' }, { MINTEA_FINICITY_SANDBOX_APP_TOKEN: '' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' }]) {
    await assert.rejects(summarizeFinBankActivity({ ...env, ...bad }, transport), expect('invalid_request'));
  }
  assert.equal(calls.length, 0);
  const result = await summarizeFinBankActivity(env, transport);
  assert.deepEqual(result, { posted: 2, credits: 1, debits: 1, shadows: 0, zeroAmounts: 1, outsideWindow: 0 });
  assert.equal(calls.length, 4);
  for (const { url, init } of calls) {
    assert.equal(url.origin, 'https://api.finicity.com');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.headers['Finicity-App-Token'], 'fictional-token');
    assert.equal(init.headers['Finicity-App-Key'], 'fictional-key');
    assert.ok(!url.toString().includes('fictional'));
    assert.ok(!init.body);
  }
});

test('FinBank command diagnostics use only allowlisted codes', () => {
  assert.equal(finicityReadErrorCode(new FinicityReadError('wrong_environment')), 'wrong_environment');
  assert.equal(finicityReadErrorCode(new FinicityReadError('fictional private code')), 'unavailable');
  assert.equal(finicityReadErrorCode(Object.assign(new Error('fictional private detail'), { code: 'invalid_request' })), 'unavailable');

  const command = fileURLToPath(new URL('../scripts/check-finicity-sandbox.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', command], {
    env: { MINTEA_FINICITY_SANDBOX_QA: '0' }, encoding: 'utf8', timeout: 2000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), { error: 'invalid_request' });
});
