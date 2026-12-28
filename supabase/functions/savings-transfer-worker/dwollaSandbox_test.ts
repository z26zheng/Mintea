import { createDwollaSandboxProcessor } from './dwollaSandbox.ts';
import type { TransferIntent } from './processor.ts';

import { deepStrictEqual as equal } from 'node:assert/strict';
const authorizeBy = '2026-12-19T15:20:20.000Z';
const uuid = (n: number) => 'aaaaaaaa-0000-4000-8000-' + String(n).padStart(12, '0');
const origin = 'https://api-sandbox.dwolla.com';
const item = (path: string) => ({ href: origin + path });
const customer = '/customers/' + uuid(2);
const funding = (n: number) => '/funding-sources/' + uuid(n);
const wallet = funding(10);
const leg = (n: number) => '/transfers/' + uuid(n);
const instant = '2026-12-19T15:20:00.000Z';
const amount = { value: '3.07', currency: 'USD' };
const intent: TransferIntent = {
  provider: 'dwolla-sandbox',
  id: uuid(1),
  currency: 'USD',
  customerReference: uuid(2),
  source: { reference: uuid(3), verificationId: uuid(30) },
  destination: { reference: uuid(4), verificationId: uuid(40) },
  amountCents: 307,
  reserveCents: 2500,
  scheduledOn: '2026-12-19',
};
const first = {
  id: uuid(5),
  status: 'processed',
  amount,
  correlationId: intent.id,
  _links: {
    self: item(leg(5)),
    source: item(customer),
    'source-funding-source': item(funding(3)),
    destination: item(customer),
    'destination-funding-source': item(wallet),
    'funded-transfer': item(leg(6)),
  },
};
const second = {
  id: uuid(6),
  status: 'processed',
  amount,
  correlationId: intent.id,
  _links: {
    self: item(leg(6)),
    source: item(customer),
    'source-funding-source': item(wallet),
    destination: item(customer),
    'destination-funding-source': item(funding(4)),
    'funding-transfer': item(leg(5)),
  },
};
// Dwolla's Me-to-Me guide also shows earlier responses that link the
// bank directly and represent the Balance by the owning customer URL.
const legacyFirst = {
  ...first,
  _links: { self: item(leg(5)), source: item(funding(3)), destination: item(customer), 'funded-transfer': item(leg(6)) },
};
const legacySecond = {
  ...second,
  _links: { self: item(leg(6)), source: item(customer), destination: item(funding(4)), 'funding-transfer': item(leg(5)) },
};
const walletAccount = {
  id: uuid(10), type: 'balance', status: 'verified', removed: false,
  _links: { self: item(wallet), customer: item(customer) },
};
const account = (n: number) => ({
  id: uuid(n),
  status: 'verified',
  type: 'bank',
  channels: ['ach'],
  bankAccountType: n === 3 ? 'checking' : 'savings',
  removed: false,
  fingerprint: 'fixture-bank-' + n,
  _links: { self: item(funding(n)), customer: item(customer) },
});
const available = {
  _links: { self: item(funding(3) + '/balance'), 'funding-source': item(funding(3)) },
  lastUpdated: instant,
  available: { value: '28.07', currency: 'USD' },
};
const owner = { id: uuid(2), type: 'personal', status: 'verified', _links: { self: item(customer) } };
const list = customer + '/funding-sources?removed=false';
const history = customer + '/transfers?correlationId=' + intent.id;
const funds = (...entries: unknown[]) => ({
  _links: { self: item(list), customer: item(customer) },
  _embedded: { 'funding-sources': entries },
});
const ledger = (...entries: unknown[]) => ({ total: entries.length, _embedded: { transfers: entries } });
const response = (path: string) => new Response(null, { status: 201, headers: { Location: path } });
function mock(changes: Record<string, unknown> = {}, now: () => number = () => Date.parse(instant)) {
  const calls: { path: string; init: RequestInit }[] = [];
  const routes: Record<string, unknown> = {
    '/token': { access_token: 'fake-sandbox-token', token_type: 'Bearer', expires_in: 3600 },
    [customer]: owner,
    [list]: funds(walletAccount, account(3), account(4)),
    [funding(3) + '/balance']: available,
    '/transfers': response(origin + leg(5)),
    [history]: ledger(second, first),
    [leg(5)]: first,
    [leg(6)]: second,
    [leg(5) + '/failure']: { code: 'R03' },
    ...changes,
  };
  const violations: string[] = [];
  const processor = createDwollaSandboxProcessor({
    key: 'fixture',
    secret: 'secret',
    now,
    request: (url, init) => {
      const path = url.slice(origin.length);
      calls.push({ path, init });
      if (
        !url.startsWith(origin + '/') || !(path in routes) || !init.signal || init.redirect !== 'error' ||
        init.cache !== 'no-store' ||
        (init.method ?? 'GET') !== (['/token', '/transfers'].includes(path) ? 'POST' : 'GET') ||
        new Headers(init.headers).get('Authorization') !==
          (path === '/token' ? 'Basic ' + btoa('fixture:secret') : 'Bearer fake-sandbox-token')
      ) violations.push(path);
      const value = routes[path];
      if (value instanceof Error) return Promise.reject(value);
      return Promise.resolve(value instanceof Response ? value : Response.json(value));
    },
  });
  return { processor, calls, violations, posts: () => calls.filter((c) => c.path === '/transfers') };
}

Deno.test('a checked session reuses its verified token for correlation recovery and never posts a transfer', async () => {
  const { processor, calls, violations } = mock({
    '/': Response.json({ _links: { account: item('/accounts/' + uuid(20)) } }, {
      headers: { 'Content-Type': 'application/vnd.dwolla.v1.hal+json' },
    }),
  });
  equal(await processor.verifyAccess(uuid(20)), { environment: 'sandbox', status: 'verified' });
  equal(await processor.lookup(intent, null), { state: 'settled', transferId: uuid(5) });
  equal(calls.map(({ path }) => path), ['/token', '/', list, history, leg(5), leg(6)]);
  equal(violations, []);
});

Deno.test('Dwolla OAuth bearer token types are case insensitive, with a canonical authorization header', async () => {
  for (const token_type of ['bearer', 'Bearer', 'BEARER', 'bEaReR']) {
    const { processor, violations, posts } = mock({ '/token': { access_token: 'fake-sandbox-token', token_type, expires_in: 3600 } });
    equal(await processor.verifyCustomer(intent.customerReference), true);
    equal(await processor.verifyEnrollment(intent), { status: 'verified' });
    equal(await processor.lookup(intent, uuid(5)), { state: 'settled', transferId: uuid(5) });
    equal(violations, []);
    equal(posts(), []);
  }
});
Deno.test('Malformed OAuth types and other schemes stop at the token endpoint', async () => {
  for (const token_type of [undefined, null, 1, ['Bearer'], 'Basic', ' bearer', 'Bearer ', 'Bearer Extra']) {
    const { processor, calls } = mock({ '/token': { access_token: 'fake-sandbox-token', token_type, expires_in: 3600 } });
    equal(await processor.verifyCustomer(intent.customerReference), false);
    equal(calls.map(({ path }) => path), ['/token']);
  }
});
Deno.test('Dwolla verifies two distinct same-customer banks and the available reserve before a cent-exact submission', async () => {
  const { processor, calls, violations, posts } = mock();
  equal(await processor.readAvailability(intent), { availableCents: 2807, observedAt: instant });
  equal(await processor.submit(intent, authorizeBy, instant), { state: 'pending', transferId: uuid(5), linkedCreditSeen: true });
  equal(violations, []);
  equal(calls[0].init.body, 'grant_type=client_credentials');
  equal(posts().length, 1);
  const payload = posts()[0].init;
  equal(new Headers(payload.headers).get('Idempotency-Key'), intent.id);
  equal(JSON.parse(String(payload.body)), {
    _links: { source: item(funding(3)), destination: item(funding(4)) },
    amount,
    correlationId: intent.id,
  });
});
Deno.test('The documented Me-to-Me response with direct bank links also validates across all paths', async () => {
  const { processor, posts, violations } = mock({
    [history]: ledger(legacySecond, legacyFirst),
    [leg(5)]: legacyFirst,
    [leg(6)]: legacySecond,
  });
  equal(await processor.submit(intent, authorizeBy, instant), { state: 'pending', transferId: uuid(5), linkedCreditSeen: true });
  equal(await processor.lookup(intent, null), { state: 'settled', transferId: uuid(5) });
  equal(await processor.lookup(intent, uuid(5)), { state: 'settled', transferId: uuid(5) });
  equal(posts().length, 1);
  equal(violations, []);
});

Deno.test('Correlation can return only the modern debit while retrieval reports the older linked pair', async () => {
  const { processor, posts, violations } = mock({
    [history]: ledger(first),
    [leg(5)]: legacyFirst,
    [leg(6)]: { ...legacySecond, correlationId: undefined },
  });
  equal(await processor.lookup(intent, null), { state: 'settled', transferId: uuid(5) });
  equal(posts(), []);
  equal(violations, []);
});

Deno.test('An explicit funding route requires customer, bank and Balance links to agree before a debit is bound', async () => {
  const { 'destination-funding-source': _balanceLink, ...missingModernBalance } = first._links;
  const { 'source-funding-source': _bankLink, ...missingModernBank } = first._links;
  for (const links of [
    { ...first._links, source: item('/customers/' + uuid(8)) },
    { ...first._links, destination: item('/customers/' + uuid(8)) },
    { ...first._links, 'source-funding-source': item(funding(4)) },
    { ...first._links, 'destination-funding-source': item(funding(9)) },
    { ...first._links, 'source-funding-source': { href: 'https://outside.invalid' + funding(3) } },
    { ...first._links, 'funded-transfer': { href: 'https://outside.invalid' + leg(6) } },
    { ...first._links, 'funded-transfer': item(leg(5)) },
    { ...first._links, 'funding-transfer': item(leg(8)) },
    { ...first._links, self: item(leg(8)) },
    missingModernBalance,
    missingModernBank,
    { ...legacyFirst._links, 'source-funding-source': item(funding(4)) },
    { ...legacyFirst._links, 'destination-funding-source': null },
  ]) {
    const maliciousDebit = { ...first, _links: links };
    const { processor, posts, calls, violations } = mock({
      [history]: ledger(maliciousDebit, second),
      [leg(5)]: maliciousDebit,
    });
    equal(await processor.submit(intent, authorizeBy, instant), { state: 'unknown', transferId: null });
    equal(await processor.lookup(intent, null), { state: 'unknown', transferId: null });
    equal(await processor.lookup(intent, uuid(5)), { state: 'unknown', transferId: uuid(5) });
    equal(posts().length, 1);
    equal(calls.some(({ path }) => path === leg(6)), false);
    equal(violations, []);
  }
});

Deno.test('Neither correlation recovery nor direct lookup accepts a mismatched credit party, Balance or bank', async () => {
  const { 'destination-funding-source': _bankLink, ...missingModernBank } = second._links;
  const { 'source-funding-source': _balanceLink, ...missingModernBalance } = second._links;
  for (const links of [
    { ...second._links, source: item('/customers/' + uuid(8)) },
    { ...second._links, destination: item('/customers/' + uuid(8)) },
    { ...second._links, 'source-funding-source': item(funding(9)) },
    { ...second._links, 'destination-funding-source': item(funding(3)) },
    { ...second._links, 'destination-funding-source': { href: 'https://api-sandbox.dwolla.com.evil.test' + funding(4) } },
    { ...second._links, 'funded-transfer': item(leg(7)) },
    { ...second._links, 'funding-transfer': item(leg(7)) },
    { ...second._links, self: item(leg(7)) },
    missingModernBank,
    missingModernBalance,
    { ...legacySecond._links, 'destination-funding-source': item(funding(3)) },
  ]) {
    const maliciousCredit = { ...second, _links: links };
    const { processor, posts, violations } = mock({
      [history]: ledger(first, maliciousCredit),
      [leg(6)]: maliciousCredit,
    });
    equal(await processor.lookup(intent, null), { state: 'unknown', transferId: null });
    equal(await processor.lookup(intent, uuid(5)), {
      state: 'unknown', transferId: uuid(5), requiresReview: true, linkedCreditSeen: true,
    });
    equal(posts(), []);
    equal(violations, []);
  }
});

Deno.test('A missing, ambiguous or foreign Balance blocks submission and recovery without trusting its URL', async () => {
  for (const page of [
    funds(account(3), account(4)),
    funds(walletAccount, { ...walletAccount, id: uuid(9), _links: { ...walletAccount._links, self: item(funding(9)) } }, account(3), account(4)),
    funds(walletAccount, { ...account(4), id: walletAccount.id }, account(3), account(4)),
    funds({ ...walletAccount, status: 'unverified' }, account(3), account(4)),
    funds({ ...walletAccount, removed: true }, account(3), account(4)),
    funds({ ...walletAccount, _links: { ...walletAccount._links, customer: item('/customers/' + uuid(8)) } }, account(3), account(4)),
    funds({ ...walletAccount, _links: { ...walletAccount._links, self: { href: 'https://outside.invalid' + wallet } } }, account(3), account(4)),
    { ...funds(walletAccount, account(3), account(4)), _links: { customer: item('/customers/' + uuid(8)) } },
  ]) {
    const { processor, posts, calls, violations } = mock({ [list]: page });
    equal(await processor.submit(intent, authorizeBy, instant), { state: 'failed', transferId: null });
    equal(await processor.lookup(intent, uuid(5)), { state: 'unknown', transferId: uuid(5) });
    equal(posts(), []);
    equal(calls.some(({ path }) => path === leg(5) || path === wallet), false);
    equal(violations, []);
  }
});

Deno.test('Malformed, overlapping, oversized and live intents cannot reach any HTTP endpoint', async () => {
  const { processor, calls } = mock();
  for (
    const patch of [
      { id: 'bad/path' },
      { currency: 'CAD' },
      { provider: 'dwolla' },
      { reserveCents: 2499 },
      { amountCents: 0 },
      { reserveCents: 10000001 },
      { amountCents: 100001 },
      { amountCents: 3.07 },
      { amountCents: NaN },
      { customerReference: './' },
      { source: { ...intent.source, reference: intent.destination.reference } },
      { source: { ...intent.source, verificationId: intent.destination.verificationId } },
    ]
  ) {
    const invalid = { ...intent, ...patch } as TransferIntent;
    equal(await processor.readAvailability(invalid), null);
    equal(await processor.submit(invalid, authorizeBy, instant), { state: 'unknown', transferId: null });
    equal(await processor.lookup(invalid, null), { state: 'unknown', transferId: null });
  }
  equal(await processor.lookup(intent, 'unexpected'), { state: 'unknown', transferId: null });
  equal(calls, []);
});
Deno.test('Unverified, revoked, duplicate and substituted banks fail closed before a transfer is sent', async () => {
  for (
    const patch of [
      { '/token': new Response(null, { status: 403 }) },
      { '/token': { access_token: 'fixture token', token_type: 'Bearer', expires_in: 3600 } },
      { [customer]: { ...owner, status: 'unverified' } },
      { [customer]: { ...owner, type: 'business' } },
      { [customer]: { ...owner, id: uuid(12) } },
      { [list]: funds(walletAccount, account(3), account(4), account(4)) },
      { [list]: funds(walletAccount, account(3), account(4), { ...account(9), fingerprint: account(3).fingerprint }) },
      { [list]: { ...funds(walletAccount, account(3), account(4)), total: 4 } },
      { [list]: {
        ...funds(walletAccount, account(3), account(4)),
        _links: { customer: item(customer), next: item(list + '&offset=3') },
      } },
      { [list]: funds(walletAccount, account(4)) },
      {
        [list]: funds(walletAccount, account(3), {
          ...account(4),
          _links: { self: item(funding(4)), customer: item('/customers/' + uuid(9)) },
        }),
      },
      ...[
        { status: 'unverified' },
        { channels: ['wire'] },
        { removed: true },
        { type: 'balance' },
        { bankUsageType: 'card-network' },
        { bankAccountType: 'checking' },
        { fingerprint: ' ' },
        { fingerprint: account(3).fingerprint },
        { _links: { self: item(funding(3)), customer: item(customer) } },
      ].map((fields) => ({ [list]: funds(walletAccount, account(3), { ...account(4), ...fields }) })),
    ]
  ) {
    const { processor, posts, violations } = mock(patch);
    equal(await processor.readAvailability(intent), null);
    equal(await processor.submit(intent, authorizeBy, instant), { state: 'failed', transferId: null });
    equal(posts(), []);
    equal(violations, []);
  }
});
Deno.test('Stale, future, missing, impossible or malformed available balances and a one-cent reserve gap block submission', async () => {
  for (
    const fields of [
      ...['2026-12-19T15:14:59.999Z', '2026-12-19T15:19:59Z', '2026-12-19T15:20:00.001Z', '2026-12-19T15:19:60Z', '2026-12-19', 'bad'].map(
        (lastUpdated) => ({ lastUpdated }),
      ),
      { _links: { ...available._links, 'funding-source': item(funding(4)) } },
      { available: null },
      { available: { currency: 'CAD', value: '30.00' } },
      ...['28.06', '28.070', '10000000000.01', '-50', 'NaN', '2e3', '1,000.00', 40].map((value) => ({
        available: { currency: 'USD', value },
      })),
    ]
  ) {
    const { processor, posts } = mock({ [funding(3) + '/balance']: { ...available, ...fields } });
    equal(await processor.submit(intent, authorizeBy, instant), { state: 'failed', transferId: null });
    equal(posts(), []);
  }
});
Deno.test('Ambiguous POST, redirects or foreign resource URLs require read-only recovery by correlation', async () => {
  for (
    const result of [
      new Error('lost response'),
      new Response(null, { status: 409 }),
      new Response(null, { status: 503 }),
      response('https://api.dwolla.com' + leg(5)),
      response(origin + leg(5) + '?redirect=1'),
      response(origin + funding(3)),
    ]
  ) {
    const { processor, posts, violations } = mock({ '/transfers': result });
    equal(await processor.submit(intent, authorizeBy, instant), { state: 'unknown', transferId: null });
    equal(await processor.lookup(intent, null), { state: 'settled', transferId: uuid(5) });
    equal(posts().length, 1);
    equal(violations, []);
  }
});
Deno.test('Reconciliation rejects conflicting, duplicate, unbound, incorrectly paged or missing results', async () => {
  for (
    const page of [
      ledger(),
      ledger(second),
      ledger(first, first),
      ledger(first, second, first),
      { ...ledger(first), total: 2 },
      { ...ledger(first), _links: { next: item(history + '&offset=1') } },
      ledger(first, { ...second, id: uuid(7) }),
      ledger(first, { ...second, correlationId: uuid(9) }),
      ledger({ ...first, amount: { value: '3.70', currency: 'USD' } }),
      ledger(first, { ...second, _links: { ...second._links, 'destination-funding-source': item(funding(3)) } }),
    ]
  ) {
    const { processor, posts } = mock({ [history]: page });
    equal(await processor.lookup(intent, null), { state: 'unknown', transferId: null });
    equal(posts(), []);
  }
});
Deno.test('Only reciprocal processed legs for the authorized amount, currency, customer and banks can settle', async () => {
  const { 'funded-transfer': _creditLink, ...debitOnly } = first._links;
  for (
    const [status, changes, linkedCreditSeen, requiresReview] of [
      ['settled', {}],
      ['settled', { [leg(6)]: { ...second, correlationId: undefined } }],
      ['pending', { [leg(5)]: { ...first, status: 'pending', _links: debitOnly } }],
      ['pending', { [leg(5)]: { ...first, _links: debitOnly } }],
      ['pending', { [leg(6)]: { ...second, status: 'pending' } }, true],
      ['failed', { [leg(5)]: { ...first, status: 'cancelled', _links: debitOnly } }],
      ['returned', { [leg(5)]: { ...first, status: 'failed', _links: debitOnly } }],
      ['unknown', {
        [leg(5)]: { ...first, status: 'failed', _links: debitOnly },
        [leg(5) + '/failure']: { code: 'Unknown' },
      }],
      ['unknown', {
        [leg(5)]: {
          ...first,
          _links: { ...first._links, 'funded-transfer': { href: 'https://outside.invalid/' + uuid(6) } },
        },
      }],
      ['unknown', { [leg(5)]: { ...first, correlationId: uuid(7) } }],
      ...[
        { id: uuid(5) },
        { correlationId: uuid(9) },
        { amount: { value: '3.08', currency: 'USD' } },
        { amount: { value: '3.07', currency: 'EUR' } },
        ...[{ source: item(funding(3)) }, { destination: item(funding(3)) }, { 'funding-transfer': item(leg(7)) }].map(
          (links) => ({ _links: { ...second._links, ...links } }),
        ),
      ]
        .map((patch) => ['unknown', { [leg(6)]: { ...second, ...patch } }, true, true] as const),
    ] as const
  ) {
    const { processor, posts, violations } = mock(changes);
    equal(await processor.lookup(intent, uuid(5)), {
      state: status, transferId: uuid(5), ...(linkedCreditSeen ? { linkedCreditSeen } : {}),
      ...(requiresReview ? { requiresReview } : {}),
    });
    equal(violations, []);
    equal(posts(), []);
  }
});

Deno.test('A verified linked debit remains pending when credit evidence is unavailable', async () => {
  const missing = () => new Response(null, { status: 503 });
  const pending = { state: 'pending', transferId: uuid(5), linkedCreditSeen: true };
  for (const creditReply of [
    new Error('timeout'),
    missing(),
    Response.json({ ...second, padded: 'x'.repeat(64 * 1024) }),
    Response.json({ ...second, status: 'unexpected' }),
  ]) {
    const { processor, posts } = mock({ [leg(6)]: creditReply });
    equal(await processor.lookup(intent, null), pending);
    equal(posts(), []);
  }
  const { 'funded-transfer': _creditLink, ...debitOnly } = first._links;
  for (const debitReply of [missing(), { ...first, _links: debitOnly }]) {
    const { processor, posts } = mock({ [leg(5)]: debitReply });
    equal(await processor.lookup(intent, null), pending);
    equal(posts(), []);
  }
});

Deno.test('A return without the linked credit in the debit detail conflicts with a verified correlation result', async () => {
  const { 'funded-transfer': _creditLink, ...debitOnly } = first._links;
  const { processor, posts, calls } = mock({ [leg(5)]: { ...first, status: 'failed', _links: debitOnly } });
  equal(await processor.lookup(intent, null), {
    state: 'unknown', transferId: uuid(5), requiresReview: true, linkedCreditSeen: true,
  });
  equal(calls.some(({ path }) => path.endsWith('/failure')), false);
  equal(posts(), []);
});

Deno.test('Read-only reconciliation does not need active bank funding sources or checking availability', async () => {
  const { processor, calls, posts } = mock({
    [list]: funds(walletAccount),
    [funding(3) + '/balance']: Response.json({ code: 'InvalidScope' }, { status: 403 }),
  });
  equal(await processor.lookup(intent, null), { state: 'settled', transferId: uuid(5) });
  equal(calls.map(({ path }) => path), ['/token', list, history, leg(5), leg(6)]);
  equal(posts(), []);
});

Deno.test('Submission authorization must still be valid after verification finishes', async () => {
  const refused = { state: 'failed', transferId: null };
  const { processor, calls } = mock();
  for (const expiry of [undefined, instant, 'bad', '2026-12-20', '2026-12-19T15:19:59Z']) {
    equal(await processor.submit(intent, expiry, instant), refused);
  }
  equal(calls, []);
  let tick = 0;
  const delayed = mock({}, () => Date.parse(++tick <= 2 ? instant : authorizeBy));
  equal(await delayed.processor.submit(intent, authorizeBy, instant), refused);
  equal(delayed.posts(), []);
  equal(delayed.calls.some((c) => c.path.endsWith('/balance')), true);
});

Deno.test('A failed linked leg requires review even after initial settlement', async () => {
  for (const status of ['failed', 'cancelled']) {
    for (const changes of [{ [leg(5)]: { ...first, status } }, { [leg(6)]: { ...second, status } }]) {
      const { processor, posts } = mock(changes);
      equal(await processor.lookup(intent, uuid(5)), {
        state: 'unknown',
        transferId: uuid(5),
        requiresReview: true,
        linkedCreditSeen: true,
      });
      equal(posts(), []);
    }
  }
});

Deno.test('An unbound Location is never treated as the known debit and legacy hints are repaired by correlation', async () => {
  const foreign = mock({
    '/transfers': response(origin + leg(9)),
    [leg(9)]: { ...first, id: uuid(9), correlationId: uuid(11) },
  });
  equal(await foreign.processor.submit(intent, authorizeBy, instant), { state: 'unknown', transferId: null });
  equal(await foreign.processor.lookup(intent, uuid(9), false), { state: 'settled', transferId: uuid(5) });
  equal(foreign.posts().length, 1);
  equal(foreign.calls.filter(({ path }) => path === leg(9)).length, 1);
  equal(foreign.violations, []);
});
