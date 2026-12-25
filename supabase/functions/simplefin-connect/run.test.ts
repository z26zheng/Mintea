import { HttpError } from '../_shared/http.ts';
import { SimplefinBridgeError } from '../_shared/simplefinBridge.ts';
import { execute, inputBody, type Operation, parseInput, type Store } from './run.ts';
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
      refreshAfter: operation.action === 'verify' ? refreshAfter : null,
      envelope: finish?.envelope, secret: 'unsafe-extra',
    });
  };
  const linked = await execute(scope, claim, store, key, { fetch, now });
  check(network === 1 && linked.connectionId === connectionId && !('snapshot' in linked));
  const result = await execute(scope, read, store, key, { fetch, now });
  check('snapshot' in result && result.snapshot.accounts.length === 1);
  const account = result.snapshot.accounts[0];
  check(account.transactions.length === 1 && account.transactions[0].amountCents === -49);
  check(account.balanceCents === 540 && result.snapshot.skippedPendingCount === 1);
  check(result.snapshot.warnings.join() === 'account_incomplete,unsupported_currency' && result.refreshAfter === refreshAfter);
  const status = await execute(scope, { action: 'status' }, store, null, { fetch, now });
  const forgotten = await execute(scope, { action: 'forget', connectionId }, store, null, { fetch, now });
  check(!status.enabled && status.connectionId === connectionId && forgotten.connectionId === null);
  check(Number(network) === 2 && calls.map(({ action }) => action).join() === 'begin,finish,read,verify,status,forget');
  check(!JSON.stringify(calls).includes('fixture-secret') && !JSON.stringify(calls).includes(token));
  check(!/unsafe-|123456789|envelope|fixture-secret|fixture-owner|Authorization/.test(JSON.stringify([linked, status, result, forgotten])));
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
