import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { MAX_SECURE_CHUNK_BYTES, splitIntoChunks, utf8ByteLength } from '../packages/core/src/domain/secureChunks.ts';

const storageUrl = new URL('../apps/mintea/lib/nativeSessionStorage.ts', import.meta.url).href;
const helpersUrl = new URL('../packages/core/src/domain/secureChunks.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === storageUrl && specifier === '@mintea/core' ? helpersUrl : specifier, context);
} });
const { createNativeSessionStorage } = await import(storageUrl);
hook.deregister();

const key = 'synthetic-auth-token';
const oldValue = JSON.stringify({ metadata: 'Café 👩🏽‍💻 記録'.repeat(400) });
const newValue = JSON.stringify({ metadata: '冬 🍵'.repeat(500) });
const retiredKey = `${key}.session-v2.legacy-retired`;
const bankPrefix = (bank) => `${key}.session-v2.${bank}`;

function memory() {
  const data = new Map();
  const operations = [];
  const store = { data, operations, before: async () => {} };
  store.getItem = async (key) => {
    operations.push(['get', key]);
    await store.before('get', key);
    return data.get(key) ?? null;
  };
  store.setItem = async (key, value) => {
    operations.push(['set', key]);
    assert.ok(utf8ByteLength(value) <= MAX_SECURE_CHUNK_BYTES);
    await store.before('set', key);
    data.set(key, value);
  };
  store.removeItem = async (key) => {
    operations.push(['remove', key]);
    await store.before('remove', key);
    data.delete(key);
  };
  return store;
}

function fixture() {
  const secure = memory();
  const legacy = memory();
  const open = () => createNativeSessionStorage(secure, legacy);
  return { secure, legacy, open, storage: open() };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('older numeric chunks remain readable and the next write retires them and plaintext', async () => {
  const { secure, legacy, storage, open } = fixture();
  const chunks = splitIntoChunks(oldValue);
  secure.data.set(key, String(chunks.length));
  for (const [index, chunk] of chunks.entries()) secure.data.set(`${key}.chunk.${index}`, chunk);
  legacy.data.set(key, 'stale plaintext');
  assert.equal(await storage.getItem(key), oldValue);
  assert.equal(legacy.data.has(key), false);
  await storage.setItem(key, newValue);
  assert.equal(await open().getItem(key), newValue);
  assert.ok([...secure.data.keys()].every((entry) => !entry.startsWith(`${key}.chunk.`)));
});

test('legacy adoption is committed before retirement, and its marker prevents re-adoption after keystore loss', async () => {
  const { secure, legacy, storage, open } = fixture();
  legacy.data.set(key, oldValue);
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) throw new Error('unavailable');
  };
  assert.equal(await storage.getItem(key), null);
  assert.equal(legacy.data.get(key), oldValue);
  assert.equal(legacy.data.has(retiredKey), false);

  secure.before = async () => {};
  legacy.before = async (action, name) => {
    if (action === 'remove' && name === key) throw new Error('cleanup interrupted');
  };
  assert.equal(await open().getItem(key), oldValue);
  assert.equal(legacy.data.get(retiredKey), '1');
  assert.equal(legacy.data.get(key), oldValue);
  secure.data.clear();
  assert.equal(await open().getItem(key), null);
  assert.equal(secure.data.has(key), false);
});

test('invalid, oversized and incomplete secure manifests never fall back to plaintext', async () => {
  for (const raw of ['2', '01', '1e4', '999999999999999999999999', 'session-v2:a:65', 'session-v2:b:2']) {
    const { secure, legacy, storage } = fixture();
    secure.data.set(key, raw);
    legacy.data.set(key, oldValue);
    assert.equal(await storage.getItem(key), null);
    assert.ok(secure.operations.filter(([action]) => action === 'get').length <= 3, raw);
    assert.ok(!legacy.operations.some(([action, name]) => action === 'get' && name === key), raw);
  }

  const { secure, legacy, storage } = fixture();
  legacy.data.set(key, oldValue);
  secure.before = async (action) => { if (action === 'get') throw new Error('keystore locked'); };
  assert.equal(await storage.getItem(key), null);
  assert.deepEqual(legacy.operations, []);
});

test('large Unicode is lossless, oversized writes are bounded, and an empty stored value survives', async () => {
  const { storage, open } = fixture();
  const maximum = '🙂'.repeat(MAX_SECURE_CHUNK_BYTES / 4 * 64);
  await storage.setItem(key, maximum);
  assert.equal(await open().getItem(key), maximum);
  await assert.rejects(storage.setItem(key, maximum + 'x'), /exceeds the supported secure storage size/);
  assert.equal(await open().getItem(key), maximum);
  await storage.setItem(key, '');
  assert.equal(await open().getItem(key), '');
});

test('interrupting a chunk write or final manifest preserves the previous commit across a restart', async () => {
  for (const fault of [`${bankPrefix('b')}.chunk.1`, key]) {
    const { secure, storage, open } = fixture();
    await storage.setItem(key, oldValue);
    secure.before = async (action, name) => {
      if (action === 'set' && name === fault) throw new Error('interrupted');
    };
    await assert.rejects(storage.setItem(key, newValue), /interrupted/);
    assert.ok(secure.data.has(bankPrefix('b')));
    secure.before = async () => {};
    const restarted = open();
    assert.equal(await restarted.getItem(key), oldValue);
    assert.ok([...secure.data.keys()].every((entry) => !entry.startsWith(bankPrefix('b'))));
    await restarted.setItem(key, newValue);
    assert.equal(await restarted.getItem(key), newValue);
    assert.ok([...secure.data.keys()].every((entry) => !entry.startsWith(bankPrefix('a'))));
  }
});

test('canceling a conditional credential publication during the pointer write preserves the old commit', async () => {
  const { secure, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  const entered = deferred();
  const resume = deferred();
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) {
      entered.resolve();
      await resume.promise;
    }
  };
  let current = true;
  const publish = storage.updateIfCurrent(key, (raw) => current && raw === oldValue,
    [[key, newValue]], [], () => assert.fail('Canceled credentials must not be published.'));
  await entered.promise;
  current = false;
  resume.resolve();
  assert.equal(await publish, false);
  assert.equal(await open().getItem(key), oldValue);
});

test('a failed shorter-value cleanup does not fail the committed save, and sign-out retries it', async () => {
  const { secure, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  secure.before = async (action, name) => {
    if (action === 'remove' && name.startsWith(bankPrefix('a'))) throw new Error('cleanup paused');
  };
  await storage.setItem(key, 'new');
  assert.equal(await storage.getItem(key), 'new');
  assert.ok(secure.data.has(bankPrefix('a')));
  secure.before = async () => {};
  await storage.removeItem(key);
  assert.equal(await open().getItem(key), null);
  assert.deepEqual([...secure.data.keys()], [key]);
});

test('removal persists across restart even if chunk and plaintext cleanup are interrupted', async () => {
  const { secure, legacy, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  // Model an old plaintext copy and a partial write in the inactive bank.
  legacy.data.delete(retiredKey);
  legacy.data.set(key, 'stale plaintext');
  secure.data.set(bankPrefix('b'), '2');
  secure.data.set(`${bankPrefix('b')}.chunk.1`, 'unfinished');
  secure.before = async (action) => { if (action === 'remove') throw new Error('interrupted'); };
  legacy.before = async (action) => { if (action === 'remove') throw new Error('interrupted'); };
  // A new instance ensures the retirement cache is cold as it is on startup.
  await open().removeItem(key);
  assert.equal(await open().getItem(key), null);
  assert.equal(secure.data.get(key), 'session-v2:removed');

  secure.before = async () => {};
  legacy.before = async () => {};
  assert.equal(await open().getItem(key), null);
  assert.deepEqual([...secure.data.keys()], [key]);
  assert.equal(legacy.data.has(key), false);

  await storage.setItem(key, newValue);
  assert.equal(await open().getItem(key), newValue);
});

test('failed tombstone write falls back to deleting the pointer after retiring legacy', async () => {
  const { secure, legacy, storage, open } = fixture();
  await storage.setItem(key, oldValue);
  legacy.data.set(key, 'stale plaintext');
  secure.before = async (action, name) => {
    if (action === 'set' && name === key) throw new Error('could not write');
  };
  await storage.removeItem(key);
  assert.equal(await open().getItem(key), null);
  assert.equal(secure.data.has(key), false);
  assert.equal(legacy.data.has(key), false);
});

test('an unavailable keystore makes removal reject and suppresses reads until a later write', async () => {
  const { secure, storage } = fixture();
  await storage.setItem(key, oldValue);
  secure.before = async () => { throw new Error('locked'); };
  await assert.rejects(storage.removeItem(key), /locked/);
  secure.before = async () => {};
  assert.equal(await storage.getItem(key), null);
  await storage.setItem(key, newValue);
  assert.equal(await storage.getItem(key), newValue);
});

test('conditional removal distinguishes a failed durable read and preserves replacement credentials', async () => {
  const { secure, storage, open } = fixture();
  const verifier = `${key}-code-verifier`;
  await storage.setItem(key, oldValue);
  await storage.setItem(verifier, 'verifier');
  secure.before = async (action, name) => {
    if (action === 'get' && name === key) throw new Error('locked');
  };
  assert.equal(await storage.getItem(key), null);
  await assert.rejects(storage.removeIfCurrent(key, () => assert.fail('Storage read did not succeed'), [verifier]), /locked/);

  secure.before = async () => {};
  await storage.setItem(key, newValue);
  assert.equal(await storage.removeIfCurrent(key, (value) => value === oldValue, [verifier]), false);
  assert.equal(await open().getItem(key), newValue);
  assert.equal(await open().getItem(verifier), 'verifier');
});

test('removal fences an in-flight read and an earlier staged write', async () => {
  for (const operation of ['get', 'set']) {
    const { secure, storage, open } = fixture();
    await storage.setItem(key, oldValue);
    const reached = deferred();
    const resume = deferred();
    secure.before = async (action, name) => {
      if (action === operation && name.endsWith('.chunk.0')) {
        reached.resolve();
        await resume.promise;
      }
    };
    const before = operation === 'get' ? storage.getItem(key) : storage.setItem(key, newValue);
    await reached.promise;
    const removed = storage.removeItem(key);
    resume.resolve();
    assert.equal(await before, operation === 'get' ? null : undefined);
    await removed;
    assert.equal(await open().getItem(key), null);
    assert.deepEqual([...secure.data.keys()], [key]);
  }
});

test('writes serialize per key and a queued failure does not delay unrelated keys or poison later writes', async () => {
  const { secure, storage, open } = fixture();
  const reached = deferred();
  const resume = deferred();
  let first = true;
  secure.before = async (action, name) => {
    if (first && action === 'set' && name === `${bankPrefix('a')}.chunk.0`) {
      first = false;
      reached.resolve();
      await resume.promise;
      throw new Error('first writer failed');
    }
  };
  const earlier = assert.rejects(storage.setItem(key, oldValue), /first writer failed/);
  await reached.promise;
  const later = storage.setItem(key, newValue);
  const readAfter = storage.getItem(key);
  await storage.setItem('another-key', 'independent');
  assert.equal(await storage.getItem('another-key'), 'independent');
  resume.resolve();
  await earlier;
  await later;
  assert.equal(await readAfter, newValue);
  assert.equal(await open().getItem(key), newValue);
});

test('two successful writes and intervening reads are ordered for the same key', async () => {
  const { storage, open } = fixture();
  const first = storage.setItem(key, oldValue);
  const during = storage.getItem(key);
  const second = storage.setItem(key, newValue);
  assert.equal(await during, oldValue);
  await Promise.all([first, second]);
  assert.equal(await open().getItem(key), newValue);
});
