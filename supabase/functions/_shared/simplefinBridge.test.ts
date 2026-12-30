import {
  claimSimplefinSetupToken, parseSimplefinAccess, readSimplefinAccounts, SimplefinBridgeError,
  type SimplefinErrorCode,
} from './simplefinBridge.ts';

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Unexpected test result');
}

async function rejects(operation: () => unknown, code: SimplefinErrorCode) {
  try {
    await operation();
  } catch (error) {
    if (error instanceof SimplefinBridgeError && error.code === code && !error.cause &&
        !/simplefin\.org|synthetic-secret|bank detail/.test(error.message)) return;
    throw new Error('Unexpected SimpleFIN error');
  }
  throw new Error('Expected a SimpleFIN error');
}

const access = { host: 'bridge.simplefin.org', username: 'synthetic-user', password: 'synthetic-secret' } as const;
const tokenFor = (url: string) => btoa(url);
const claimUrl = 'https://bridge.simplefin.org/simplefin/claim/synthetic-token';
const now = new Date('2026-03-10T07:30:00Z');
const at = (date: string) => Date.parse(date) / 1000;
const posted = at('2026-03-09T06:30:00Z');
const sample = () => ({
  id: 'account-a', conn_id: 'connection-a', name: 'Checking 1111-2222-3333', currency: 'USD',
  balance: '-12.3400', 'available-balance': '0.02', 'balance-date': posted,
  extra: { routing: 'secret routing', number: 'secret account' },
  transactions: [
    { id: 'payment', amount: '-3.01000', posted, description: 'Grocer', extra: { note: 'secret metadata' } },
    { id: 'pending', amount: '-2', posted: 0, description: 'Pending', pending: true },
    { id: 'deposit', amount: '0.01', posted, description: 'Deposit' },
    { id: 'outside', amount: '1', posted: at('2026-02-09T07:59:59Z'), description: 'Outside the window' },
  ],
});
const response = (accounts: unknown[], errlist: unknown[] = [], errors: string[] = []) =>
  Response.json({ accounts, errlist, errors, connections: [{ extra: 'secret' }] });

Deno.test('claims a setup token exactly once and puts decoded access credentials in Basic Auth', async () => {
  const claimed = await claimSimplefinSetupToken(tokenFor(claimUrl), { fetch: (input, init) => {
    equal(String(input), claimUrl);
    equal([init?.method, init?.redirect, init?.cache, init?.body], ['POST', 'error', 'no-store', '']);
    equal(new Headers(init?.headers).get('authorization'), null);
    return Promise.resolve(new Response('https://synthetic-user:synthetic-secret%3Avalue@bridge.simplefin.org/simplefin/\n'));
  } });
  equal(claimed, { ...access, password: 'synthetic-secret:value' });
  await readSimplefinAccounts(claimed, { timeZone: 'America/Los_Angeles', now, fetch: (input, init) => {
    const url = new URL(String(input));
    equal([url.origin, url.pathname, url.username, url.password, init?.method, init?.redirect],
      ['https://bridge.simplefin.org', '/simplefin/accounts', '', '', 'GET', 'error']);
    equal([...url.searchParams], [
      ['version', '2'], ['start-date', String(at('2026-02-09T08:00:00Z'))], ['end-date', String(at('2026-03-10T07:30:01Z'))],
    ]);
    equal(new Headers(init?.headers).get('authorization'), 'Basic ' + btoa('synthetic-user:synthetic-secret:value'));
    return Promise.resolve(response([]));
  } });
});

Deno.test('rejects unapproved hosts, paths, userinfo, ports, query and fragment before calling fetch', async () => {
  let calls = 0;
  const fetch: typeof globalThis.fetch = () => { calls++; return Promise.resolve(new Response()); };
  for (const url of [
    'http://bridge.simplefin.org/simplefin/claim/token',
    'https://bridge.simplefin.org.evil.test/simplefin/claim/token',
    'https://beta-bridge.simplefin.org.evil.test/simplefin/claim/token',
    'https://bridge.simplefin.org@evil.test/simplefin/claim/token',
    'https://other@bridge.simplefin.org/simplefin/claim/token',
    'https://bridge.simplefin.org:443/simplefin/claim/token',
    'https://bridge.simplefin.org./simplefin/claim/token',
    'https://bridge.simplefin.org/simplefin/claim/%2e%2e',
    'https://bridge.simplefin.org/simplefin/claim/token?other=1',
    'https://bridge.simplefin.org/simplefin/claim/token#other',
    'https://bridge.simplefin.org/simplefin/claim/token\n',
    'https://bridge.simplefin.org/simplefin/claim/token/other',
  ]) await rejects(() => claimSimplefinSetupToken(tokenFor(url), { fetch }), 'invalid_setup_token');
  for (const value of [{ ...access, host: 'evil.test' }, { ...access, username: 'colon:user' }, { ...access, password: '\n' }]) {
    await rejects(() => parseSimplefinAccess(value), 'invalid_access');
  }
  equal(calls, 0);
});

Deno.test('never follows redirects or accepts a claimed URL on an unintended root', async () => {
  for (const url of [
    'https://synthetic-user:synthetic-secret@bridge.simplefin.org/elsewhere',
    'https://synthetic-user:synthetic-secret@bridge.simplefin.org.evil.test/simplefin',
    'https://synthetic-user:synthetic-secret@bridge.simplefin.org/simplefin?elsewhere',
    'https://synthetic-user:synthetic-secret@bridge.simplefin.org/simplefin#elsewhere',
    'https://synthetic-user:synthetic-secret@bridge.simplefin.org:443/simplefin',
    'https://synthetic-user:synthetic-secret@bridge.simplefin.org/other/../simplefin',
  ]) await rejects(() => claimSimplefinSetupToken(tokenFor(claimUrl), {
    fetch: () => Promise.resolve(new Response(url)),
  }), 'invalid_response');
  await rejects(() => readSimplefinAccounts(access, { timeZone: 'UTC', now, fetch: (_input, init) => {
    equal(init?.redirect, 'error');
    return Promise.resolve(Response.redirect('https://evil.test/other'));
  } }), 'unavailable');
  const beta = 'https://beta-bridge.simplefin.org/simplefin';
  const claimed = await claimSimplefinSetupToken(tokenFor(beta + '/claim/synthetic-token'), {
    fetch: () => Promise.resolve(new Response(beta.replace('https://', 'https://synthetic-user:synthetic-secret@'))),
  });
  equal(claimed.host, 'beta-bridge.simplefin.org');
});

Deno.test('normalizes signed exact cents, timezone, pending, duplicate records and private warnings', async () => {
  const duplicate = sample();
  const raw = sample();
  raw.transactions.push({ ...raw.transactions[0] });
  const result = await readSimplefinAccounts(access, { timeZone: 'America/Los_Angeles', now, fetch: () => Promise.resolve(response([
    raw, duplicate, { ...sample(), conn_id: 'connection-b', transactions: [] },
  ], [
    { code: 'con.auth', msg: 'bank detail', conn_id: 'secret' },
    { code: 'act.missingdata', msg: 'bank detail', account_id: 'secret' },
    { code: 'act.future', msg: 'bank detail' }, { code: 'act.future', msg: 'bank detail' },
  ], ['Approaching quota for bank detail'])) });
  const account = {
    id: 'account-a', connectionId: 'connection-a', name: 'Checking ••••', currency: 'USD',
    balanceCents: -1234, availableBalanceCents: 2, balanceDate: '2026-03-08',
    transactions: [
      { id: 'payment', posted, date: '2026-03-08', amountCents: -301, description: 'Grocer' },
      { id: 'deposit', posted, date: '2026-03-08', amountCents: 1, description: 'Deposit' },
    ],
  };
  equal(result, { accounts: [account, { ...account, connectionId: 'connection-b', transactions: [] }],
    warnings: ['connection_authentication', 'account_incomplete', 'account', 'rate_limited'], skippedPendingCount: 1 });
});

Deno.test('masks long transaction references and preserves distinct partial references', async () => {
  const raw = sample();
  const descriptions = [
    'Cedar Utility\u200BAUTOPAY 12345678',
    'Cedar Utility AUTOPAY ١٢٣-٤٥٦-٧٨٩',
    'Cedar Utility AUTOPAY 123456',
    'Cedar Utility AUTOPAY 123457',
  ];
  const transactions = descriptions.map((description, index) => ({ ...raw.transactions[0], id: 'posted-' + index, description }));
  const result = await readSimplefinAccounts(access, { timeZone: 'UTC', now,
    fetch: () => Promise.resolve(response([{ ...raw, transactions }])) });
  equal(result.accounts[0].transactions.map(({ description }) => description), [
    'Cedar Utility AUTOPAY ••••',
    'Cedar Utility AUTOPAY ••••',
    'Cedar Utility AUTOPAY 123456',
    'Cedar Utility AUTOPAY 123457',
  ]);
});

Deno.test('withholds grouped payment numbers before staging without losing amounts or suffixes', async () => {
  const raw = sample();
  const groups = Array(4).fill(String(42).repeat(2));
  raw.name = 'Fictional ' + groups.join('—');
  raw.transactions[0].description = 'Fictional ' + groups.join('−');
  raw.transactions[2].description = 'Fictional ending 1234';
  const result = await readSimplefinAccounts(access, { timeZone: 'America/Los_Angeles', now, fetch: () => Promise.resolve(response([raw])) });
  equal(result.accounts[0].name, '••••');
  equal(result.accounts[0].transactions.map(({ amountCents, description }) => [amountCents, description]),
    [[-301, '••••'], [1, 'Fictional ending 1234']]);
});

Deno.test('omits unsupported currencies before reading their amounts and still returns supported accounts', async () => {
  const raw = sample();
  const unsupported = [
    { ...raw, currency: 'KWD', balance: '1.234', 'available-balance': '0.001',
      transactions: [{ ...raw.transactions[0], amount: '0.005' }] },
    { ...raw, currency: 'JPY', balance: '1234', transactions: [] },
  ];
  const preview = (accounts: unknown[]) => readSimplefinAccounts(access, { timeZone: 'UTC', now,
    fetch: () => Promise.resolve(response(accounts)) });
  const supported = await preview([raw]);
  equal(await preview([unsupported[0], raw, unsupported[1]]), { ...supported, warnings: ['unsupported_currency'] });
  equal(await preview(unsupported), { accounts: [], warnings: ['unsupported_currency'], skippedPendingCount: 0 });
});

Deno.test('rejects inconsistent source IDs, unsafe amounts, unknown currencies and invalid dates', async () => {
  const raw = sample();
  for (const accounts of [
    [raw, { ...raw, balance: '-1' }],
    [{ ...raw, transactions: [...raw.transactions, { ...raw.transactions[0], amount: '-4' }] }],
    [{ ...raw, balance: '90071992547409.92' }],
    [{ ...raw, balance: '0.001' }],
    [{ ...raw, balance: 12.34 }],
    [{ ...raw, currency: 'QQQ' }],
    [{ ...raw, currency: 'https://evil.test/custom' }],
    [{ ...raw, 'balance-date': 253402300800 }],
    [{ ...raw, transactions: [{ ...raw.transactions[0], posted: 123.45 }] }],
  ]) await rejects(() => readSimplefinAccounts(access, { timeZone: 'UTC', now,
    fetch: () => Promise.resolve(response(accounts)) }), 'invalid_response');
  await rejects(() => readSimplefinAccounts(access, { timeZone: 'nowhere', now }), 'invalid_calendar');
  await rejects(() => readSimplefinAccounts(access, { timeZone: 'UTC', now: new Date(NaN) }), 'invalid_calendar');
});

Deno.test('discards upstream error bodies and bounds streaming, cancellation and deadlines', async () => {
  let calls = 0;
  await rejects(() => claimSimplefinSetupToken(tokenFor(claimUrl), {
    fetch: () => { calls++; return Promise.resolve(new Response('synthetic-secret bank detail', { status: 403 })); },
  }), 'claim_denied');
  equal(calls, 1);
  for (const [status, code] of [[403, 'access_denied'], [402, 'payment_required'], [429, 'rate_limited']] as const) {
    await rejects(() => readSimplefinAccounts(access, { timeZone: 'UTC', now,
      fetch: () => Promise.resolve(new Response('synthetic-secret bank detail', { status })) }), code);
  }
  await rejects(() => claimSimplefinSetupToken(tokenFor(claimUrl), { fetch: () => Promise.resolve(new Response('x'.repeat(4097))) }),
    'response_too_large');
  const cancelled = new AbortController();
  cancelled.abort(new Error('synthetic-secret'));
  await rejects(() => claimSimplefinSetupToken(tokenFor(claimUrl), {
    signal: cancelled.signal, fetch: () => { calls++; return Promise.resolve(new Response()); },
  }), 'cancelled');
  equal(calls, 1);
  await rejects(() => claimSimplefinSetupToken(tokenFor(claimUrl), { timeoutMs: 20,
    fetch: () => new Promise<Response>(() => {}) }), 'timeout');
  let streamCancelled = false;
  await rejects(() => claimSimplefinSetupToken(tokenFor(claimUrl), { timeoutMs: 20,
    fetch: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      cancel() { streamCancelled = true; },
    }))) }), 'timeout');
  equal(streamCancelled, true);
});
