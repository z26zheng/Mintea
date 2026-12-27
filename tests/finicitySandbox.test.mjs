import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FinicityReadError, finicityReadErrorCode, readFinicitySandboxTransactions } from '../scripts/bank-feed/finicity-sandbox.ts';
import { summarizeFinBankAccounts, summarizeFinBankActivity } from '../scripts/check-finicity-sandbox.mjs';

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
const env = {
  MINTEA_FINICITY_SANDBOX_QA: '1', MINTEA_FINICITY_SANDBOX_APP_KEY: 'fictional-key',
  MINTEA_FINICITY_SANDBOX_APP_TOKEN: 'fictional-token', MINTEA_FINICITY_TEST_CUSTOMER: customer.id,
  MINTEA_FINICITY_TEST_INSTITUTION: account.institutionId, MINTEA_FINICITY_TEST_USERNAME: customer.username,
  MINTEA_FINICITY_TEST_LOGIN: '551',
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
  const last = page([debit, credit], { found: 2 });
  const { transport, calls } = scripted([customer, account, first, last, last, first, account]);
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
    '/aggregation/v4/customers/123/accounts/456/transactions', '/aggregation/v4/customers/123/accounts/456/transactions',
    '/aggregation/v2/customers/123/accounts/456',
  ]);
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { type: 'testing', username: customer.username, limit: '1' });
  assert.deepEqual(calls.slice(2, -1).map(call => Object.fromEntries(call.url.searchParams)),
    ['1', '2', '2', '1'].map(limit => ({ fromDate: String(start), toDate: String(end), start: '1', limit, sort: 'desc', includePending: 'false' })));
});

test('FinBank excludes shadow rows and keeps a late posting in its original transaction window', async () => {
  const result = await read([customer, account, page([
    { ...debit, id: 21, status: 'shadow', postedDate: undefined, amount: -1.217 },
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
  const zero = { ...debit, amount: 0, postedDate: end + 1, description: undefined };
  const first = page([zero], { found: 2, moreAvailable: 'true' });
  const second = page([zero, credit], { found: 2 });
  const { transport, calls } = scripted([customer, account, first, second, second, first, account]);
  const observed = await readFinicitySandboxTransactions({ ...options, transport, pageSize: 1 });
  assert.deepEqual(observed.postings.map(({ id }) => id), ['12']);
  assert.equal(observed.zeroAmounts, 1);
  assert.equal(observed.outsideWindow, 0);
  assert.deepEqual(calls.slice(2, -1).map(({ url }) => url.searchParams.get('start')), ['1', '1', '1', '1']);
  await assert.rejects(read([customer, account, first, page([zero, zero], { found: 2 })]), expect('invalid_response'));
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
  for (const bad of [expired, { ...expired, authorizationExpires: false }, { authorizationExpires: true }, { authorizationExpires: 'false' },
    { authorizationEndDate: '2024-01-01' }, { authorizationStartDate: '2999-01-01T00:00:00Z' },
    { authorizationExpires: true, authorizationEndDate: '2999-02-29T00:00:00Z' }]) {
    const { calls, transport } = scripted([customer, { ...account, ...bad }]);
    await assert.rejects(readFinicitySandboxTransactions({ ...options, transport }), expect('account_changed'));
    assert.equal(calls.length, 2);
  }
  await assert.rejects(read([customer, current, page([debit]), { ...account, ...expired }]), expect('account_changed'));
  await assert.rejects(read([customer, current, page([debit]), account]), expect('account_changed'));
  await assert.rejects(read([customer, current, page([debit]), { ...current, authorizationExpires: false }]), expect('account_changed'));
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

test('FinBank considers a UTC transaction day open through its last millisecond', async t => {
  t.mock.method(Date, 'now', () => end * 1000 + 999);
  const { calls, transport } = scripted([]);
  await assert.rejects(readFinicitySandboxTransactions({ ...options, transport }), expect('invalid_request'));
  assert.equal(calls.length, 0);
});

test('FinBank rejects inconsistent pages, changing totals, repeated rows and out-of-order dates', async () => {
  for (const bad of [{ found: 2 }, { found: '1' }, { moreAvailable: true }, { sort: 'asc' },
    { displaying: 0 }, { fromDate: '0' }, { toDate: String(end + 1) }]) {
    await assert.rejects(read([customer, account, page([debit], bad)]), expect('incomplete'));
  }
  const first = page([debit], { found: 2, moreAvailable: 'true' });
  await assert.rejects(read([customer, account, first, page([credit])]), expect('incomplete'));
  await assert.rejects(read([customer, account, first, page([debit, debit], { found: 2 })]), expect('invalid_response'));
  await assert.rejects(read([customer, account, page([credit, debit])]), expect('incomplete'));
  await assert.rejects(read([customer, account, page([{ ...debit, transactionDate: end + 1 }])]), expect('incomplete'));
  await assert.rejects(read([customer, account, page([debit], { found: 501, moreAvailable: 'true' })]), expect('too_large'));
});

test('FinBank rejects moving or changed page boundaries even if provider counts still agree', async () => {
  const first = page([debit], { found: 3, moreAvailable: 'true' });
  const second = page([debit, credit], { found: 3, moreAvailable: 'true' });
  const third = { ...credit, id: 13, description: 'Other refund' };
  const last = page([credit, third], { found: 3 });
  const { transport, calls } = scripted([customer, account, first, second, last, last, second, first, account]);
  const result = await readFinicitySandboxTransactions({ ...options, pageSize: 1, transport });
  assert.deepEqual(result.postings.map(({ id }) => id), ['11', '12', '13']);
  assert.deepEqual(calls.slice(2, -1).map(({ url }) => url.searchParams.get('start')), ['1', '1', '2', '2', '1', '1']);
  for (const boundary of [{ ...credit, id: 14 }, { ...credit, amount: 1.18 }, { ...credit, pending: true }]) {
    await assert.rejects(read([customer, account, first, second, page([boundary, third], { found: 3 })]),
      expect('incomplete'));
  }
  await assert.rejects(read([customer, account, first, page([debit], { found: 3, moreAvailable: 'true' })]), expect('incomplete'));
});

test('FinBank rejects an interior posting change when every page boundary and the account version agree', async () => {
  const rows = Array.from({ length: 6 }, (_, index) => ({ ...debit, id: index + 1, transactionDate: end - index }));
  for (const changes of [{ id: 100 }, { amount: 12.03 }, { accountId: 457 }, { pending: null }, { status: 'shadow' }]) {
    let requestedPages = 0;
    const transport = async url => {
      if (url.pathname.endsWith('/customers')) return Response.json(lookup);
      if (url.pathname.endsWith('/accounts/456')) return Response.json(account);
      assert.equal(url.pathname, '/aggregation/v4/customers/123/accounts/456/transactions');
      const offset = Number(url.searchParams.get('start')) - 1;
      const limit = Number(url.searchParams.get('limit'));
      const snapshot = ++requestedPages >= 3 ? rows.map((row, index) => index === 2 ? { ...row, ...changes } : row) : rows;
      const transactions = snapshot.slice(offset, offset + limit);
      return Response.json(page(transactions, { found: rows.length, moreAvailable: String(offset + limit < rows.length) }));
    };
    await assert.rejects(readFinicitySandboxTransactions({ ...options, pageSize: 2, transport }), expect('incomplete'));
  }
});

test('FinBank returns no observation if the second pass is interrupted or exceeds the shared budget', async () => {
  const padding = ' '.repeat(350_000);
  const first = page([debit], { found: 2, moreAvailable: 'true', padding });
  const last = page([debit, credit], { padding });
  for (const [recheck, code] of [[() => new Response(null, { status: 503 }), 'unavailable'], [last, 'too_large']]) {
    const { calls, transport } = scripted([customer, account, first, last, recheck]);
    await assert.rejects(readFinicitySandboxTransactions({ ...options, pageSize: 1, transport }), expect(code));
    assert.equal(calls.length, 5);
  }
});

test('the default FinBank page size includes the overlap without exceeding the provider limit', async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({ ...debit, id: index + 1, transactionDate: end - index }));
  const first = page(rows.slice(0, 100), { found: 101, moreAvailable: 'true' });
  const last = page(rows.slice(99), { found: 101 });
  const { transport, calls } = scripted([customer, account, first, last, last, first, account]);
  const result = await readFinicitySandboxTransactions({ ...options, transport });
  assert.deepEqual(result.postings.map(({ id }) => id), rows.map(({ id }) => String(id)));
  assert.deepEqual(calls.slice(2, -1).map(({ url }) => [url.searchParams.get('start'), url.searchParams.get('limit')]), [
    ['1', '100'], ['100', '100'], ['100', '100'], ['1', '100'],
  ]);
});

test('FinBank verifies posted status, wire precision, ownership, description and currency', async () => {
  for (const bad of [{ amount: -12.034 }, { amount: '1203' }, { id: 1e18 }, { currency: 'CAD' }, { postedDate: undefined },
    { amount: undefined }, { amount: null }, { status: 'pending' }, { status: 'other' }, { pending: true }, { isPending: true },
    { pending: 'false' }, { customerId: 999 }, { accountId: 100 }, { description: '\u200b' },
    { description: 'private\ntext' }, { description: '0'.repeat(513) }]) {
    await assert.rejects(read([customer, account, page([{ ...debit, ...bad }])]), expect('invalid_response'));
  }
  const wire = token => () => new Response(JSON.stringify(page([debit])).replace('-12.03', token));
  await assert.rejects(read([customer, account, wire('1.00000000000000001')]), expect('invalid_response'));
  const [posted] = (await read([customer, account, wire('-12.0300'), account])).postings;
  assert.equal(posted.amountCents, -1203);
});

test('FinBank verifies integer evidence before JSON rounding', async () => {
  function replaceNumber(body, key, wire) {
    return () => new Response(JSON.stringify(body).replace(`"${key}":${body[key]}`, `"${key}":${wire}`));
  }
  for (const key of ['id', 'accountId', 'customerId', 'postedDate', 'transactionDate']) {
    const fractional = () => new Response(JSON.stringify(page([debit]))
      .replace(`"${key}":${debit[key]}`, `"${key}":${debit[key]}.00000000000000001`));
    await assert.rejects(read([customer, account, fractional]), expect(key === 'transactionDate' ? 'incomplete' : 'invalid_response'));
  }
  await assert.rejects(read([customer, replaceNumber(account, 'institutionLoginId', '551.00000000000000001')]),
    expect('account_changed'));
  await assert.rejects(read([customer, account, replaceNumber(page([debit]), 'found', '1.00000000000000001')]),
    expect('incomplete'));
  await assert.rejects(read([replaceNumber(lookup, 'displaying', '1.00000000000000001')]), expect('wrong_environment'));
  await assert.rejects(summarizeFinBankAccounts(env, scripted([customer,
    () => new Response(JSON.stringify({ accounts: [account] }).replace('551', '551.00000000000000001')),
  ]).transport), expect('invalid_response'));
});

test('FinBank refuses duplicate identity and amount fields, including escaped spellings', async () => {
  const body = JSON.stringify(page([debit]));
  for (const [key, duplicate] of [
    ['"amount":-12.03', '"amount":-6.17,"amount":-12.03'],
    ['"amount":-12.03', '"am\\u006funt":-6.17,"amount":-12.03'],
    ['"accountId":456', '"accountId":789,"accountId":456'],
  ]) {
    await assert.rejects(read([customer, account, () => new Response(body.replace(key, duplicate))]), expect('invalid_response'));
  }
  const quoted = { ...debit, description: 'Cafe said "amount": {kept} [as text]' };
  assert.equal((await read([customer, account, page([quoted, credit]), account])).postings[0].description, quoted.description);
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

test('FinBank counts account types for one reviewed login without an account ID or transaction window', async () => {
  const { calls, transport } = scripted([customer, { accounts: [
    account,
    { ...account, id: '457', type: 'savings', balance: 1234.56 },
    { ...account, id: '458', type: 'creditCard', name: 'private description' },
    { ...account, id: '459', type: 'cd' },
    { ...account, id: '460', type: 'moneyMarket' },
    { ...account, id: '461', type: 'lineOfCredit' },
    { ...account, id: '462', type: 'studentLoanAccount' },
    { ...account, id: '463', type: '401k' },
    { ...account, id: '464', type: 'constructor' },
    { ...account, id: '465', type: 'savings', currency: 'CAD' },
    { ...account, id: '466', type: 'loan', status: 'pending' },
    { ...account, id: '467', type: 'loan', aggregationStatusCode: 1 },
    { ...account, id: '468', type: 'loan', authorizationExpires: true, authorizationEndDate: '2024-03-01T00:00:00Z' },
  ] }]);
  assert.deepEqual(await summarizeFinBankAccounts(env, transport), {
    observedAccounts: 13, accountTypes: { checking: 1, savings: 1, 'credit-card': 1, 'other-depository': 2,
      'line-of-credit': 1, loan: 1, investment: 1 }, unclassified: 1, nonUsd: 1, notReady: 3,
  });
  assert.deepEqual(calls.map(({ url }) => [url.origin, url.pathname, Object.fromEntries(url.searchParams)]), [
    ['https://api.finicity.com', '/aggregation/v1/customers', { type: 'testing', username: customer.username, limit: '1' }],
    ['https://api.finicity.com', '/aggregation/v1/customers/123/institutionLogins/551/accounts', {}],
  ]);
  for (const { init } of calls) {
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.body, undefined);
  }
  assert.deepEqual(await summarizeFinBankAccounts(env, scripted([customer, { accounts: [] }]).transport), {
    observedAccounts: 0, accountTypes: {}, unclassified: 0, nonUsd: 0, notReady: 0,
  });
});

test('FinBank account inspection refuses out-of-scope, repeated and malformed accounts', async () => {
  const unverified = scripted([{ ...lookup, customers: [{ ...customer, type: 'active' }] }]);
  await assert.rejects(summarizeFinBankAccounts(env, unverified.transport), expect('wrong_environment'));
  assert.equal(unverified.calls.length, 1);
  for (const bad of [{ customerId: '999' }, { institutionId: '101' }, { institutionLoginId: 888 },
    { id: 457 }, { currency: undefined }, { type: 4 }]) {
    const { transport } = scripted([customer, { accounts: [account, { ...account, id: '457', ...bad }] }]);
    await assert.rejects(summarizeFinBankAccounts(env, transport), expect('invalid_response'));
  }
  for (const [accounts, code] of [[null, 'invalid_response'], [[account, account], 'invalid_response'],
    [Array(101).fill(account), 'too_large']]) {
    const { transport } = scripted([customer, { accounts }]);
    await assert.rejects(summarizeFinBankAccounts(env, transport), expect(code));
  }
  const disabled = scripted([]);
  await assert.rejects(summarizeFinBankAccounts({ ...env, MINTEA_FINICITY_SANDBOX_QA: '0' }, disabled.transport), expect('invalid_request'));
  assert.equal(disabled.calls.length, 0);
});

test('opt-in command uses only pinned read routes, discards all details and never prints credentials', async () => {
  const activityEnv = { ...env, MINTEA_FINICITY_TEST_ACCOUNT: account.id,
    MINTEA_FINICITY_FIRST_DATE: '2024-02-01', MINTEA_FINICITY_THROUGH_DATE: '2024-02-29',
  };
  const { calls, transport } = scripted([customer, account, page([debit, { ...debit, id: 42, amount: 0 }, credit]), account]);
  for (const bad of [{ MINTEA_FINICITY_SANDBOX_QA: '' }, { MINTEA_FINICITY_SANDBOX_APP_TOKEN: '' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' }]) {
    await assert.rejects(summarizeFinBankActivity({ ...activityEnv, ...bad }, transport), expect('invalid_request'));
  }
  assert.equal(calls.length, 0);
  const result = await summarizeFinBankActivity(activityEnv, transport);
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

test('FinBank --accounts prints only counts with a fictional operator environment', () => {
  const command = fileURLToPath(new URL('../scripts/check-finicity-sandbox.mjs', import.meta.url));
  const preload = `
    const fixtures = new Map([
      ['https://api.finicity.com/aggregation/v1/customers?type=testing&username=mock-user-1&limit=1', ${JSON.stringify(lookup)}],
      ['https://api.finicity.com/aggregation/v1/customers/123/institutionLogins/551/accounts', ${JSON.stringify({ accounts: [account] })}],
    ]);
    globalThis.fetch = async (url, init) => {
      if (init.method !== 'GET' || !fixtures.has(url)) throw new Error('Unexpected fixture request.');
      const body = fixtures.get(url);
      fixtures.delete(url);
      return Response.json(body);
    };
  `;
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    '--import', `data:text/javascript,${encodeURIComponent(preload)}`, command, '--accounts'], { env, encoding: 'utf8', timeout: 2000 });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'Observed account types for one fictional login. ' +
    '{"observedAccounts":1,"accountTypes":{"checking":1},"unclassified":0,"nonUsd":0,"notReady":0}\n');
});
