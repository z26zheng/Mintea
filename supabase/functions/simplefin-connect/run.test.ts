import { HttpError } from '../_shared/http.ts';
import { SimplefinBridgeError } from '../_shared/simplefinBridge.ts';
import { execute, inputBody, type Operation, parseInput, rolloutKey, type Store } from './run.ts';
import { connectionKey, open, seal } from './vault.ts';

const scope = { ownerId: crypto.randomUUID(), householdId: crypto.randomUUID() };
const connectionId = crypto.randomUUID();
const token = btoa('https://bridge.simplefin.org/simplefin/claim/fixture');
const grant = { username: 'fixture-owner', password: 'fixture-secret', host: 'bridge.simplefin.org' } as const;
const now = new Date('2026-11-05T15:03:00Z');
const refreshAfter = '2026-11-05T16:03:00Z';
const claim = { action: 'claim', setupToken: token } as const;
const read = { action: 'read', connectionId } as const;
const requestKey = async () => {
  const key = await connectionKey(btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))));
  if (!key) throw new Error('Test key was not accepted');
  return key;
};

function check(value: unknown): asserts value {
  if (!value) throw new Error('Unexpected connection result');
}

async function rejects(run: () => unknown, code: string | number) {
  try {
    await run();
  } catch (error) {
    if ((error instanceof SimplefinBridgeError && error.code === code) ||
        (error instanceof HttpError && error.status === code)) return;
    throw new Error('Unexpected connection error');
  }
  throw new Error('Expected a failed connection request');
}

Deno.test('Bridge key and scope bind one saved grant to one session owner, household and connection', async () => {
  const key = await requestKey();
  check(!key.extractable);
  for (const value of [undefined, '', 'not valid', btoa('short value'), 'A'.repeat(42) + 'B=']) {
    check(await connectionKey(value) === null);
  }
  const saved = await seal(key, scope, connectionId, grant);
  check(!saved.includes(grant.password) && !saved.includes(grant.username));
  check(saved !== await seal(key, scope, connectionId, grant));
  check((await open(key, scope, connectionId, saved)).password === grant.password);
  await rejects(() => open(key, scope, crypto.randomUUID(), saved), 'invalid_access');
  await rejects(() => open(key, { ...scope, ownerId: crypto.randomUUID() }, connectionId, saved), 'invalid_access');
  await rejects(() => open(key, { ...scope, householdId: crypto.randomUUID() }, connectionId, saved), 'invalid_access');
  await rejects(async () => open(await requestKey(), scope, connectionId, saved), 'invalid_access');
  await rejects(() => open(key, scope, connectionId, saved.slice(0, -4)), 'invalid_access');
});

Deno.test('Bridge rollout requires a valid pilot or an explicit all scope without a tester', async () => {
  const otherReader = crypto.randomUUID();
  const validKey = btoa('\0'.repeat(32));
  const cases = [
    { name: 'disabled', enabled: 'false', mode: 'all' },
    { name: 'implicit enablement', mode: 'all' },
    { name: 'invalid enablement', enabled: 'True', mode: 'all' },
    { name: 'legacy missing tester', enabled: 'true' },
    { name: 'legacy empty tester', enabled: 'true', tester: '' },
    { name: 'legacy pilot', enabled: 'true', tester: scope.ownerId, allowed: true },
    { name: 'different pilot reader', enabled: 'true', tester: otherReader },
    { name: 'explicit pilot', enabled: 'true', mode: 'pilot', tester: scope.ownerId.toUpperCase(), allowed: true },
    { name: 'explicit pilot without a tester', enabled: 'true', mode: 'pilot' },
    { name: 'malformed tester', enabled: 'true', mode: 'pilot', tester: 'bad-id' },
    { name: 'explicit all', enabled: 'true', mode: 'all', allowed: true },
    { name: 'explicit all with empty tester', enabled: 'true', mode: 'all', tester: '', allowed: true },
    { name: 'conflicting all and own tester', enabled: 'true', mode: 'all', tester: scope.ownerId },
    { name: 'conflicting all and other tester', enabled: 'true', mode: 'all', tester: otherReader },
    { name: 'conflicting all and malformed tester', enabled: 'true', mode: 'all', tester: ' ' },
    { name: 'invalid scope', enabled: 'true', mode: 'al', tester: scope.ownerId },
    { name: 'empty scope', enabled: 'true', mode: '', tester: scope.ownerId },
  ];
  for (const { name, enabled, mode, tester, allowed = false } of cases) {
    const env: Record<string, string | undefined> = {
      MINTEA_SIMPLEFIN_ENABLED: enabled,
      MINTEA_SIMPLEFIN_SCOPE: mode,
      MINTEA_SIMPLEFIN_TESTER_ID: tester,
    };
    let reads = 0;
    const key = await rolloutKey(scope.ownerId, (name) => {
      if (name === 'MINTEA_SIMPLEFIN_ENCRYPTION_KEY') { reads++; return validKey; }
      return env[name];
    });
    if (Boolean(key) !== allowed || reads !== Number(allowed)) throw new Error(`Unexpected rollout result for ${name}`);
  }
  for (const secret of [undefined, 'malformed']) {
    const env: Record<string, string | undefined> = {
      MINTEA_SIMPLEFIN_ENABLED: 'true', MINTEA_SIMPLEFIN_SCOPE: 'all', MINTEA_SIMPLEFIN_ENCRYPTION_KEY: secret,
    };
    check(await rolloutKey(scope.ownerId, (name) => env[name]) === null);
  }
});

Deno.test('Bridge limits input and checks the signed-in owner before contacting a provider', async () => {
  const request = (body: unknown, type = 'application/json') => new Request('https://example.test/', {
    method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body),
  });
  const parsed = parseInput(await inputBody(request({ ...scope, ...read })), scope);
  check(parsed.action === 'read' && parsed.connectionId === connectionId);
  await rejects(() => inputBody(request('a'.repeat(4096))), 400);
  await rejects(() => inputBody(request(claim, 'text/plain')), 400);
  await rejects(() => parseInput({ ...scope, ...claim, ownerId: crypto.randomUUID() }, scope), 403);
  await rejects(() => parseInput({ ...scope, ...read, householdId: crypto.randomUUID() }, scope), 403);
  await rejects(() => parseInput({ ...scope, ...claim, url: 'https://example.test/' }, scope), 400);
  await rejects(() => parseInput({ ...scope, ...read, calendar: 'UTC' }, scope), 400);
  await rejects(() => parseInput({ ...scope, ...read, action: 'finish' }, scope), 400);
  const never = (): never => { throw new Error('Unexpected access'); };
  const key = await requestKey();
  await rejects(() => execute(scope, { ...claim, setupToken: 'wrong' }, never, key, { fetch: never }), 'invalid_setup_token');
  await rejects(() => execute(scope, claim, never, null, { fetch: never }), 503);
  await rejects(() => execute(scope, read, never, null, { fetch: never }), 503);
});

Deno.test('An interrupted Bridge setup returns only its recovery state, even after a rollout pause', async () => {
  for (const state of ['pending', 'unconfirmed']) {
    const result = await execute(scope, { action: 'status' }, () =>
      Promise.resolve({ eligible: true, connectionId: null, refreshAfter: null, claimState: state, envelope: 'hidden' }), null);
    check(!result.enabled && 'claimState' in result && result.claimState === state && !('envelope' in result));
  }
  for (const record of [{ connectionId, claimState: 'pending' }, { connectionId: null, claimState: 'unknown' }]) {
    await rejects(() => execute(scope, { action: 'status' }, () =>
      Promise.resolve({ ...record, eligible: true, refreshAfter: null }), null), 409);
  }
});

Deno.test('Bridge claims once, previews only on demand, and permits forget while disabled', async () => {
  const key = await requestKey();
  const reviewId = crypto.randomUUID();
  const calls: Operation[] = [];
  let network = 0;
  const fetch = () => {
    network++;
    if (network === 1) return Promise.resolve(new Response('https://fixture-owner:fixture-secret@bridge.simplefin.org/simplefin'));
    return Promise.resolve(Response.json({
      errlist: [{ code: 'act.missingdata', message: 'unsafe-warning' }],
      accounts: [{
        id: 'unsafe-account', conn_id: 'unsafe-connection', currency: 'USD', name: 'Checking 123456789',
        'balance-date': +now / 1000, balance: '5.40', transactions: [
          { id: 'unsafe-transaction', posted: +now / 1000, amount: '-0.49', description: 'Coffee' },
          { id: 'unsafe-authorization', posted: 0, pending: true, amount: '-1', description: 'Authorization' },
        ],
      }, {
        id: 'unsafe-foreign-account', conn_id: 'unsafe-connection', currency: 'KWD', name: 'unsafe-foreign-name',
        'balance-date': +now / 1000, balance: '1.234', transactions: [],
      }],
    }));
  };
  const store: Store = (operation) => {
    calls.push(operation);
    const finish = calls.find((request) => request.action === 'finish');
    if (operation.action === 'read') {
      return Promise.resolve({ envelope: finish?.envelope, calendar: 'America/Los_Angeles' });
    }
    return Promise.resolve({
      eligible: true,
      connectionId: operation.action === 'forget' ? null : connectionId,
      refreshAfter: operation.action === 'stage' ? refreshAfter : null,
      ...(operation.action === 'stage' ? { reviewIds: [reviewId] } : {}),
      envelope: finish?.envelope, secret: 'unsafe-extra',
    });
  };
  const linked = await execute(scope, claim, store, key, { fetch, now });
  check(network === 1 && linked.connectionId === connectionId && !('snapshot' in linked));
  const result = await execute(scope, read, store, key, { fetch, now });
  check('snapshot' in result && result.snapshot.accounts.length === 1);
  const account = result.snapshot.accounts[0];
  check(account.reviewId === reviewId);
  check(account.transactions.length === 1 && account.transactions[0].amountCents === -49);
  check(account.balanceCents === 540 && result.snapshot.skippedPendingCount === 1);
  check(result.snapshot.warnings.join() === 'account_incomplete,unsupported_currency' && result.refreshAfter === refreshAfter);
  const conflict: Record<string, string> = {
    MINTEA_SIMPLEFIN_ENABLED: 'true', MINTEA_SIMPLEFIN_SCOPE: 'all', MINTEA_SIMPLEFIN_TESTER_ID: scope.ownerId,
  };
  const blockedKey = await rolloutKey(scope.ownerId, (name) => conflict[name]);
  await rejects(() => execute(scope, claim, store, blockedKey, { fetch, now }), 503);
  await rejects(() => execute(scope, read, store, blockedKey, { fetch, now }), 503);
  const status = await execute(scope, { action: 'status' }, store, blockedKey, { fetch, now });
  const forgotten = await execute(scope, { action: 'forget', connectionId }, store, blockedKey, { fetch, now });
  check(!status.enabled && status.connectionId === connectionId && forgotten.connectionId === null);
  check(Number(network) === 2 && calls.map(({ action }) => action).join() === 'begin,finish,read,stage,status,forget');
  check(!JSON.stringify(calls).includes('fixture-secret') && !JSON.stringify(calls).includes(token));
  const response = JSON.stringify([linked, status, result, forgotten]);
  check(!/unsafe-|123456789|envelope|fixture-secret|fixture-owner|Authorization|MINTEA_SIMPLEFIN/.test(response));
  check(!response.includes(scope.ownerId));
});

Deno.test('Bridge stages stable private identities and rejects an unbound preview response', async () => {
  const key = await requestKey();
  const envelope = await seal(key, scope, connectionId, grant);
  const staged: Extract<Operation, { action: 'stage' }>[] = [];
  let validReview = true;
  let amount = '-4.00';
  const fetch = () => Promise.resolve(Response.json({ errlist: [], accounts: [{
    id: 'private-account', conn_id: 'private-connection', currency: 'USD', name: 'Fictional checking',
    'balance-date': +now / 1000, balance: '50.00', transactions: [
      { id: 'private-first', posted: +now / 1000, amount, description: 'Fictional bakery' },
      { id: 'private-second', posted: +now / 1000, amount: '-4.00', description: 'Fictional bakery' },
    ],
  }] }));
  const store: Store = (operation) => {
    if (operation.action === 'read') return Promise.resolve({ envelope, calendar: 'UTC' });
    if (operation.action !== 'stage') throw new Error('Unexpected operation');
    staged.push(operation);
    return Promise.resolve({ eligible: true, connectionId, refreshAfter, reviewIds: [validReview ? crypto.randomUUID() : null] });
  };
  const result = await execute(scope, read, store, key, { fetch, now });
  check(!/private-|posting_digest|source_digest/.test(JSON.stringify(result)));
  check(!/private-|fixture-secret/.test(JSON.stringify(staged)));
  const before = staged[0].accounts[0];
  check(before && before.postings[0].posting_digest !== before.postings[1].posting_digest);
  amount = '-5.00';
  await execute(scope, read, store, key, { fetch, now });
  const after = staged[1].accounts[0];
  check(after && before.source_digest === after.source_digest && before.postings[0].posting_digest === after.postings[0].posting_digest);
  check(before.postings[0].amount_cents === -400 && after.postings[0].amount_cents === -500);
  validReview = false;
  await rejects(() => execute(scope, read, store, key, { fetch, now }), 409);
});

Deno.test('Bridge stages the same provider posting time in each reporting zone and returns only the local date', async () => {
  const key = await requestKey();
  const envelope = await seal(key, scope, connectionId, grant);
  const posted = Date.parse('2026-11-05T01:15:00Z') / 1000;
  const fetch = () => Promise.resolve(Response.json({ errlist: [], accounts: [{
    id: 'private-account', conn_id: 'private-connection', currency: 'USD', name: 'Fictional checking',
    'balance-date': +now / 1000, balance: '50.00', transactions: [
      { id: 'private-posting', posted, amount: '-4.00', description: 'Fictional bakery' },
    ],
  }] }));
  for (const [calendar, date] of [['America/Los_Angeles', '2026-11-04'], ['UTC', '2026-11-05']]) {
    const reviewId = crypto.randomUUID();
    const staged: Extract<Operation, { action: 'stage' }>[] = [];
    const store: Store = (operation) => {
      if (operation.action === 'read') return Promise.resolve({ envelope, calendar });
      if (operation.action !== 'stage') throw new Error('Unexpected operation');
      staged.push(operation);
      return Promise.resolve({ eligible: true, connectionId, refreshAfter, reviewIds: [reviewId] });
    };

    const result = await execute(scope, read, store, key, { fetch, now });
    check(staged.length === 1 && staged[0].calendar === calendar);
    const account = staged[0].accounts[0];
    check(account && account.postings.length === 1);
    check(account.postings[0].posted === posted && account.postings[0].date === date);
    check('snapshot' in result && result.snapshot.accounts[0].reviewId === reviewId);
    check(JSON.stringify(result.snapshot.accounts[0].transactions) === JSON.stringify([
      { date, amountCents: -400, description: 'Fictional bakery' },
    ]));
    const publicData = JSON.stringify(result);
    check(!publicData.includes(String(posted)) && !/private-|posting_digest|source_digest/.test(publicData));
  }
});

Deno.test('A forgotten connection or expired session suppresses an in-flight preview', async () => {
  const key = await requestKey();
  const envelope = await seal(key, scope, connectionId, grant);
  const fetch = () => Promise.resolve(Response.json({ errlist: [], accounts: [] }));
  for (const replacement of [null, crypto.randomUUID()]) {
    const store: Store = ({ action }) => Promise.resolve(action === 'read'
      ? { envelope, calendar: 'UTC' } : { eligible: true, connectionId: replacement, refreshAfter: null });
    await rejects(() => execute(scope, read, store, key, { fetch, now }), 409);
  }
  const signedOut: Store = ({ action }) => action === 'read'
    ? Promise.resolve({ envelope, calendar: 'UTC' }) : Promise.reject(new HttpError(403, 'Check sign-in.'));
  await rejects(() => execute(scope, read, signedOut, key, { fetch, now }), 403);
});
