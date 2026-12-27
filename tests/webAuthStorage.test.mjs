import assert from 'node:assert/strict';
import test from 'node:test';

import { createWebAuthStorage, writeWithIndexedDB } from '../apps/mintea/lib/webAuthStorage.ts';

const waitMs = 5_000;
const key = 'fixture-session';
const unavailable = /Couldn’t access sign-in storage/;

function store(exclusive) {
  const values = new Map([[key, 'previous sign-in']]);
  const storage = createWebAuthStorage(() => ({
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name),
  }), exclusive);
  return { storage, values };
}

function webLocks(t, honorsAbort = true) {
  const requests = [];
  t.mock.getter(globalThis, 'navigator', () => ({
    locks: {
      request(name, { mode, signal }, run) {
        assert.equal(name, 'mintea:auth-storage:v1');
        assert.equal(mode, 'exclusive');
        const result = Promise.withResolvers();
        const request = {
          signal,
          grant(lock = { name, mode }) {
            try { return Promise.resolve(run(lock)).then(result.resolve, result.reject); }
            catch (error) { result.reject(error); }
          },
        };
        if (honorsAbort) signal.addEventListener('abort', () => result.reject(new DOMException('aborted', 'AbortError')), { once: true });
        requests.push(request);
        return result.promise;
      },
    },
  }));
  return requests;
}

function indexedDB() {
  const requests = [];
  const database = { open(name, version) {
    assert.equal(name, 'mintea:auth-storage:v1');
    assert.equal(version, 1);
    const request = { closes: 0, aborts: 0, transactions: 0, upgradeWrites: 0 };
    const acquired = {};
    const transaction = {
      objectStore(name) {
        assert.equal(name, 'writes');
        return { get(value) { assert.equal(value, 'turn'); return acquired; } };
      },
      abort() { request.aborts++; transaction.onabort?.(); },
    };
    request.result = {
      createObjectStore() { request.upgradeWrites++; },
      close() { request.closes++; },
      transaction(name, mode) {
        assert.equal(name, 'writes');
        assert.equal(mode, 'readwrite');
        request.transactions++;
        return transaction;
      },
    };
    request.transaction = transaction;
    request.acquired = acquired;
    requests.push(request);
    return request;
  } };
  return { database, requests };
}

test('Web Locks writes wait for the exclusive grant and acknowledge a timely write', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = webLocks(t);
  const { storage, values } = store();
  const saved = storage.setItem(key, 'new sign-in');
  await Promise.resolve();
  assert.equal(values.get(key), 'previous sign-in');
  t.mock.timers.tick(waitMs - 1);
  requests[0].grant();
  t.mock.timers.tick(waitMs * 2);
  await saved;
  assert.equal(requests[0].signal.aborted, false);
  assert.equal(values.get(key), 'new sign-in');
});

test('Web Locks rejects a missing grant without writing', async (t) => {
  const requests = webLocks(t);
  const { storage, values } = store();
  const removal = assert.rejects(storage.removeItem(key), unavailable);
  await Promise.resolve();
  requests[0].grant(null);
  await removal;
  assert.equal(values.get(key), 'previous sign-in');
});

test('a Web Lock grant after the deadline leaves storage alone when the timer is delayed', async (t) => {
  const clock = t.mock.method(performance, 'now', () => 1_000);
  const requests = webLocks(t, false);
  const { storage, values } = store();
  const removal = assert.rejects(storage.removeItem(key), unavailable);
  await Promise.resolve();
  clock.mock.mockImplementation(() => 1_000 + waitMs);
  requests[0].grant();
  await removal;
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(values.get(key), 'previous sign-in');
});

for (const honorsAbort of [true, false]) {
  test(`a timed-out Web Lock request leaves a subsequent sign-in intact (abort acknowledged: ${honorsAbort})`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const requests = webLocks(t, honorsAbort);
    const { storage, values } = store();
    const removal = assert.rejects(storage.removeItem(key), unavailable);
    await Promise.resolve();
    t.mock.timers.tick(waitMs);
    await removal;
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(values.get(key), 'previous sign-in');

    const replacement = storage.setItem(key, 'replacement sign-in');
    await Promise.resolve();
    requests[1].grant();
    await replacement;
    if (!honorsAbort) await requests[0].grant();
    assert.equal(values.get(key), 'replacement sign-in');
  });
}

test('IndexedDB waits for the transaction and preserves a timely write while acknowledgement is pending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { database, requests } = indexedDB();
  const { storage, values } = store((run) => writeWithIndexedDB(database, run));
  let acknowledged = false;
  const saved = storage.setItem(key, 'new sign-in').then(() => { acknowledged = true; });
  await Promise.resolve();
  const [request] = requests;
  request.onsuccess();
  assert.equal(values.get(key), 'previous sign-in');
  t.mock.timers.tick(waitMs - 1);
  request.acquired.onsuccess();
  assert.equal(values.get(key), 'new sign-in');
  t.mock.timers.tick(waitMs * 2);
  await Promise.resolve();
  assert.equal(acknowledged, false);
  assert.equal(request.aborts, 0);
  request.transaction.oncomplete();
  await saved;
  assert.equal(acknowledged, true);
  assert.equal(request.closes, 1);
});

for (const state of ['blocked database', 'late database', 'late transaction', 'aborted transaction']) {
  test(`IndexedDB leaves a subsequent sign-in intact after failure (${state})`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { database, requests } = indexedDB();
    const { storage, values } = store((run) => writeWithIndexedDB(database, run));
    const removal = assert.rejects(storage.removeItem(key), unavailable);
    await Promise.resolve();
    const [old] = requests;
    if (state === 'blocked database') old.onblocked();
    if (state === 'late transaction' || state === 'aborted transaction') old.onsuccess();
    if (state === 'aborted transaction') old.transaction.abort();
    else t.mock.timers.tick(waitMs);
    await removal;
    assert.equal(values.get(key), 'previous sign-in');

    const replacement = storage.setItem(key, 'replacement sign-in');
    await Promise.resolve();
    requests[1].onsuccess();
    requests[1].acquired.onsuccess();
    requests[1].transaction.oncomplete();
    await replacement;
    if (state === 'late database' || state === 'blocked database') {
      old.onupgradeneeded();
      old.onsuccess();
      assert.equal(old.transactions, 0);
      assert.equal(old.upgradeWrites, 0);
    } else old.acquired.onsuccess();
    assert.equal(old.closes, 1);
    assert.equal(old.aborts, 1);
    assert.equal(values.get(key), 'replacement sign-in');
  });
}
