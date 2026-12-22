import assert from 'node:assert/strict';
import test from 'node:test';
import { readExportPages } from '../packages/core/src/domain/exportPages.ts';

const records = Array.from({ length: 2200 }, (_, index) => ({ id: String(index + 1).padStart(4, '0') }));

test('stable keyset pages read beyond 1000 even when the server returns shorter pages', async () => {
  const progress = [];
  const result = await readExportPages(async (cursor, requested) =>
    records.filter((row) => !cursor || row.id > cursor).slice(0, Math.min(requested, 800)),
  (loaded) => progress.push(loaded));
  assert.deepEqual(result, records);
  assert.deepEqual(progress, [800, 1600, 2200]);
});

test('export never returns a partial result after a later page fails or the limit is exceeded', async () => {
  await assert.rejects(readExportPages(async (cursor) => {
    if (cursor) throw new Error('page unavailable');
    return records.slice(0, 1000);
  }), /page unavailable/);
  const load = async (cursor, size) => records.filter((row) => !cursor || row.id > cursor).slice(0, size);
  await assert.rejects(readExportPages(load, undefined, { limit: 2000 }), /shorter date range/);
  assert.equal((await readExportPages(async (cursor, size) => (await load(cursor, size)).filter((row) => row.id <= '2000'),
    undefined, { limit: 2000 })).length, 2000);
});
