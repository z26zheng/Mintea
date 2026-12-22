import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { MAX_SECURE_CHUNK_BYTES, utf8ByteLength } from '../packages/core/src/domain/secureChunks.ts';

const moduleUrl = new URL('../apps/mintea/lib/planningStorage.ts', import.meta.url).href;
const helpers = new URL('../packages/core/src/domain/secureChunks.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === moduleUrl && specifier === '@mintea/core' ? helpers : specifier, context);
} });
const { readDevicePlanningValue, removeDevicePlanningValue, writeDevicePlanningValue } = await import(moduleUrl);
hook.deregister();

const key = 'mintea.plans.personal';
const fixture = (fill) => JSON.stringify({ scenarios: [fill.repeat(1_800)], goals: ['local'] });

function memory() {
  const data = new Map();
  return {
    data,
    read: async (key) => data.get(key) ?? null,
    write: async (key, value) => {
      assert.ok(utf8ByteLength(value) <= MAX_SECURE_CHUNK_BYTES);
      data.set(key, value);
    },
    remove: async (key) => { data.delete(key); },
  };
}

test('large native planning values preserve multibyte text, read prior raw values, and clean up after replacement', async () => {
  const store = memory();
  const large = fixture('語');
  const small = '{"goals":[],"scenario":null,"remember":true}';
  store.data.set(key, small);
  assert.equal(await readDevicePlanningValue(store, key), small);
  await writeDevicePlanningValue(store, key, large);
  assert.equal(await readDevicePlanningValue(store, key), large);
  assert.ok(store.data.size > 1);
  await writeDevicePlanningValue(store, key, small);
  assert.equal(await readDevicePlanningValue(store, key), small);
  assert.equal(store.data.size, 1);
});

test('a failed chunk or manifest write leaves the previous saved catalog readable', async () => {
  const store = memory();
  const previous = fixture('🙂');
  const changed = fixture('冬');
  await writeDevicePlanningValue(store, key, previous);
  for (const failingKey of [`${key}.b.chunk.1`, key]) {
    const interrupted = { ...store, write: async (key, value) => {
      if (key === failingKey) throw new Error('interrupted');
      await store.write(key, value);
    } };
    await assert.rejects(writeDevicePlanningValue(interrupted, key, changed), /interrupted/);
    assert.equal(await readDevicePlanningValue(store, key), previous);
  }
  await writeDevicePlanningValue(store, key, changed);
  assert.equal(await readDevicePlanningValue(store, key), changed);
  assert.ok([...store.data.keys()].every((entry) => !entry.includes('.a.chunk.')));
  store.data.set(`${key}.a.chunk.7`, 'inactive fragment');
  await removeDevicePlanningValue(store, key);
  assert.equal(await readDevicePlanningValue(store, key), null);
  assert.equal(store.data.size, 0);
});
