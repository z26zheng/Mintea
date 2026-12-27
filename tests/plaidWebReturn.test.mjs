import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL?.endsWith('/plaidWebReturn.ts') &&
      (specifier === './webAuthStorage' || specifier === './plaidWebCallback')
      ? `${specifier}.ts` : specifier, context);
  },
});
const { createPlaidWebReturn, plaidReceivedUri } = await import('../apps/mintea/lib/plaidWebReturn.ts')
  .finally(() => hooks.deregister());

const origin = 'https://app.example.com';
const scope = { userId: 'fixture-reader', householdId: 'fixture-family', sessionId: 'fixture-login', origin };
const initial = Date.UTC(2026, 0, 1);
const minute = 60_000;
const link = (minutes = 30) => ({
  token: 'link-sandbox-fixture-start', expiration: new Date(initial + minutes * minute).toISOString(),
});

function memoryStorage(entries = []) {
  const data = new Map(entries);
  const denied = new Set();
  function authorized(operation) {
    if (denied.has(operation)) throw new Error('Storage denied');
  }
  return {
    data, denied,
    getItem(key) { authorized('read'); return data.get(key) ?? null; },
    setItem(key, value) { authorized('write'); data.set(key, value); },
    removeItem(key) { authorized('remove'); data.delete(key); },
  };
}

function fixture() {
  const shared = memoryStorage();
  let currentTime = initial;
  let pending = Promise.resolve();
  const lock = (operation) => {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  };
  const tab = (local = memoryStorage(), browserLock = lock) => {
    const browser = { location: { origin }, localStorage: shared, sessionStorage: local };
    const helper = createPlaidWebReturn(() => browser, browserLock, () => currentTime);
    return { local, browser, ...helper };
  };
  return { shared, tab, advance: (ms) => { currentTime += ms; } };
}

test('return URI preserves one exact OAuth state on the same project origin', () => {
  const state = '96cb347e-3426-4295-a561-27806d0ccb50';
  const callback = `${origin}/link/oauth?oauth_state_id=${state}`;
  assert.equal(plaidReceivedUri(callback, origin), callback);
  const local = 'http://127.0.0.1:8081';
  const localCallback = `${local}/link/oauth?oauth_state_id=${state}`;
  assert.equal(plaidReceivedUri(localCallback, local), null);
  for (const href of [
    callback.replace(origin, 'https://other.example.com'), callback.replace(origin, origin + ':443'),
    callback.replace(origin, 'https://APP.example.com'), callback.replace('/link/oauth', '/link/./oauth'),
    callback.replace('/link/oauth', '/link/oauth/'), callback.replace('/link/oauth', '/help'),
    callback.replace(state, ''), callback.replace(state, 'a'.repeat(129)), callback.replace(state, '%61'),
    callback + '#', callback + '#private', callback + '&x=1', callback + '&oauth_state_id=other',
    callback.replace('?', '?q=one&'), 'not a url',
  ]) assert.equal(plaidReceivedUri(href, origin), null);
});

test('a reload recovers once and persists only the exact attempt and one opaque shared marker', async () => {
  const { shared, tab } = fixture();
  const launch = tab();
  const { id, expiresAt } = await launch.savePlaidWebAttempt({ ...scope, accessToken: 'private-credential' }, {
    ...link(3), itemId: 'fixture-item', phoneNumber: 'private-phone', publicToken: 'private-public-token',
  });
  assert.deepEqual([...shared.data.values()], [id]);
  assert.equal(expiresAt, initial + 3 * minute);
  assert.equal(launch.local.data.size, 1);
  const persisted = JSON.parse([...launch.local.data.values()][0]);
  assert.deepEqual(persisted, {
    ...scope, id, token: link().token, itemId: 'fixture-item', expiresAt: initial + 3 * minute,
  });
  const reloaded = tab(launch.local);
  assert.deepEqual(await reloaded.claimPlaidWebAttempt(scope), persisted);
  assert.equal(await reloaded.claimPlaidWebAttempt(scope), null);
  assert.equal(shared.data.size, 0);
  assert.equal(launch.local.data.size, 0);
});

test('a second independent tab cannot claim and simultaneous cloned tabs succeed once', async () => {
  const { shared, tab } = fixture();
  const first = tab();
  await first.savePlaidWebAttempt(scope, link());
  const independent = tab();
  assert.equal(await independent.claimPlaidWebAttempt(scope), null);
  await independent.clearPlaidWebAttempt();
  const cloned = tab(memoryStorage(first.local.data));
  const results = await Promise.all([first.claimPlaidWebAttempt(scope), cloned.claimPlaidWebAttempt(scope)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(first.local.data.size + cloned.local.data.size + shared.data.size, 0);
});

test('a changed reader, household or login retires the previously saved attempt', async () => {
  for (const change of [{ userId: 'new-reader' }, { householdId: 'new-family' }, { sessionId: 'new-login' }]) {
    const { shared, tab } = fixture();
    const first = tab();
    await first.savePlaidWebAttempt(scope, link());
    assert.equal(await first.claimPlaidWebAttempt({ ...scope, ...change }), null);
    assert.equal(await first.claimPlaidWebAttempt(scope), null);
    assert.equal(first.local.data.size + shared.data.size, 0);
  }
});

test('provider expiry and the local cap are enforced and malformed tokens cannot be saved', async () => {
  for (const minutes of [2, 30]) {
    const { shared, tab, advance } = fixture();
    const first = tab();
    const { expiresAt } = await first.savePlaidWebAttempt(scope, link(minutes));
    assert.equal(expiresAt, initial + Math.min(15, minutes) * minute);
    advance(Math.min(15, minutes) * minute);
    assert.equal(await first.claimPlaidWebAttempt(scope), null);
    assert.equal(first.local.data.size + shared.data.size, 0);
  }
  const { shared, tab } = fixture();
  const first = tab();
  for (const input of [link(0), { ...link(), expiration: '2031' }, { ...link(), token: 'public-sandbox-fixture' },
    { ...link(), token: 'link-production-fixture' }, { ...link(), token: 'link-development-fixture' },
    { ...link(), token: 'access-sandbox-fixture' }]) {
    await assert.rejects(first.savePlaidWebAttempt(scope, input), /Could not save Plaid Link/);
  }
  await assert.rejects(first.savePlaidWebAttempt({ ...scope, origin: 'https://other.example.com' }, link()),
    /Could not save Plaid Link/);
  assert.equal(first.local.data.size + shared.data.size, 0);
});

test('fenced clears and another tab’s cleanup leave a later attempt available', async () => {
  const { shared, tab } = fixture();
  const first = tab();
  const { id: earlier } = await first.savePlaidWebAttempt(scope, link());
  const { id: replacement } = await first.savePlaidWebAttempt(scope, link());
  await first.clearPlaidWebAttempt(earlier);
  assert.deepEqual([...shared.data.values()], [replacement]);

  const second = tab();
  const { id: next } = await second.savePlaidWebAttempt(scope, link());
  await first.clearPlaidWebAttempt();
  assert.equal(await first.claimPlaidWebAttempt(scope), null);
  assert.deepEqual([...shared.data.values()], [next]);
  assert.equal((await second.claimPlaidWebAttempt(scope)).id, next);
});

test('an absent or unreadable return cannot claim an attempt added after the initial read', async () => {
  const { tab } = fixture();
  const first = tab();
  const absent = first.readPlaidWebAttemptId();
  assert.equal(absent, null);
  const { id } = await first.savePlaidWebAttempt(scope, link());
  assert.equal(first.readPlaidWebAttemptId(), id);
  first.local.denied.add('read');
  const denied = first.readPlaidWebAttemptId();
  assert.equal(denied, null);
  first.local.denied.clear();
  for (const pin of [absent, denied, 'other']) {
    assert.equal(await first.claimPlaidWebAttempt(scope, () => true, pin), null);
  }
  assert.equal((await first.claimPlaidWebAttempt(scope)).id, id);
});

test('denied tab storage, shared storage or locking cannot hand a token to the SDK', async () => {
  const { shared, tab } = fixture();
  const first = tab();
  shared.denied.add('write');
  await assert.rejects(first.savePlaidWebAttempt(scope, link()), /Could not save Plaid Link/);
  assert.equal(first.local.data.size, 0);
  shared.denied.clear();
  first.local.denied.add('write');
  await assert.rejects(first.savePlaidWebAttempt(scope, link()), /Could not save Plaid Link/);
  assert.equal(shared.data.size, 0);
  first.local.denied.clear();

  await first.savePlaidWebAttempt(scope, link());
  const blocked = tab(first.local, async () => { throw new Error('Sign-in storage unavailable'); });
  assert.equal(await blocked.claimPlaidWebAttempt(scope), null);
  const clone = tab(memoryStorage(first.local.data));
  first.local.denied.add('remove');
  assert.equal(await first.claimPlaidWebAttempt(scope), null);
  assert.equal(await clone.claimPlaidWebAttempt(scope), null);
  first.local.denied.clear();
  await first.clearPlaidWebAttempt();
  assert.equal(first.local.data.size + shared.data.size, 0);
});
