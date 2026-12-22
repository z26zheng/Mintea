import { createDwollaSandboxProcessor } from './dwollaSandbox.ts';
import type { TransferIntent } from './processor.ts';

import { deepStrictEqual as equal } from 'node:assert/strict';
const authorizeBy = '2026-12-19T15:20:20.000Z';
const uuid = (n: number) => 'aaaaaaaa-0000-4000-8000-' + String(n).padStart(12, '0');
const origin = 'https://api-sandbox.dwolla.com';
const item = (path: string) => ({ href: origin + path });
const customer = '/customers/' + uuid(2);
const bank = (n: number) => '/funding-sources/' + uuid(n);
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
    source: item(bank(3)),
    destination: item(customer),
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
    destination: item(bank(4)),
    'funding-transfer': item(leg(5)),
  },
};
const account = (n: number) => ({
  id: uuid(n),
  status: 'verified',
  type: 'bank',
  channels: ['ach'],
  bankAccountType: n === 3 ? 'checking' : 'savings',
  removed: false,
  fingerprint: 'fixture-bank-' + n,
  _links: { self: item(bank(n)), customer: item(customer) },
});
const available = {
  _links: { self: item(bank(3) + '/balance'), 'funding-source': item(bank(3)) },
  lastUpdated: instant,
  available: { value: '28.07', currency: 'USD' },
};
const owner = { id: uuid(2), type: 'personal', status: 'verified', _links: { self: item(customer) } };
const list = customer + '/funding-sources?removed=false';
const history = customer + '/transfers?correlationId=' + intent.id;
const funds = (...entries: unknown[]) => ({ _embedded: { 'funding-sources': entries } });
const ledger = (...entries: unknown[]) => ({ total: entries.length, _embedded: { transfers: entries } });
const response = (path: string) => new Response(null, { status: 201, headers: { Location: path } });
function mock(changes: Record<string, unknown> = {}, now: () => number = () => Date.parse(instant)) {
  const calls: { path: string; init: RequestInit }[] = [];
  const routes: Record<string, unknown> = {
    '/token': { access_token: 'fake-sandbox-token', token_type: 'Bearer' },
    [customer]: owner,
    [list]: funds(account(3), account(4)),
    [bank(3) + '/balance']: available,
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
    _links: { source: item(bank(3)), destination: item(bank(4)) },
    amount,
    correlationId: intent.id,
  });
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
      { '/token': { access_token: 'fixture token', token_type: 'Bearer' } },
      { [customer]: { ...owner, status: 'unverified' } },
      { [customer]: { ...owner, type: 'business' } },
      { [customer]: { ...owner, id: uuid(12) } },
      { [list]: funds(account(3), account(4), account(4)) },
      { [list]: funds(account(4)) },
      {
        [list]: funds(account(3), {
          ...account(4),
          _links: { self: item(bank(4)), customer: item('/customers/' + uuid(9)) },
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
        { _links: { self: item(bank(3)), customer: item(customer) } },
      ].map((fields) => ({ [list]: funds(account(3), { ...account(4), ...fields }) })),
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
      { _links: { ...available._links, 'funding-source': item(bank(4)) } },
      { available: null },
      { available: { currency: 'CAD', value: '30.00' } },
      ...['28.06', '28.070', '10000000000.01', '-50', 'NaN', '2e3', '1,000.00', 40].map((value) => ({
        available: { currency: 'USD', value },
      })),
    ]
  ) {
    const { processor, posts } = mock({ [bank(3) + '/balance']: { ...available, ...fields } });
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
      response(origin + bank(3)),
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
      ledger(first, { ...second, id: uuid(7) }),
      ledger(first, { ...second, correlationId: uuid(9) }),
      ledger({ ...first, amount: { value: '3.70', currency: 'USD' } }),
      ledger(first, { ...second, _links: { ...second._links, destination: item(bank(3)) } }),
    ]
  ) {
    const { processor, posts } = mock({ [history]: page });
    equal(await processor.lookup(intent, null), { state: 'unknown', transferId: null });
    equal(posts(), []);
  }
});
Deno.test('Only reciprocal processed legs for the authorized amount, currency, customer and banks can settle', async () => {
  const debitOnly = { self: item(leg(5)), source: item(bank(3)), destination: item(customer) };
  for (
    const [status, changes, linkedCreditSeen] of [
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
      ['unknown', { [leg(6)]: new Error('timeout') }],
      ...[
        { id: uuid(5) },
        { correlationId: uuid(9) },
        { amount: { value: '3.08', currency: 'USD' } },
        { amount: { value: '3.07', currency: 'EUR' } },
        ...[{ source: item(bank(3)) }, { destination: item(bank(3)) }, { 'funding-transfer': item(leg(7)) }].map(
          (links) => ({ _links: { ...second._links, ...links } }),
        ),
      ]
        .map((patch) => ['unknown', { [leg(6)]: { ...second, ...patch } }] as const),
    ] as const
  ) {
    const { processor, posts, violations } = mock(changes);
    equal(await processor.lookup(intent, uuid(5)), {
      state: status, transferId: uuid(5), ...(linkedCreditSeen ? { linkedCreditSeen } : {}),
    });
    equal(violations, []);
    equal(posts(), []);
  }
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
