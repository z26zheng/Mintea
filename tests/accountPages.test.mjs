import assert from 'node:assert/strict';
import test from 'node:test';
import { readAccountPages } from '../packages/core/src/domain/accountPages.ts';

const accounts = Array.from({ length: 2201 }, (_, index) => ({
  id: 'c9830000-0000-4000-8000-' + String(2201 - index).padStart(12, '0'),
  display_order: index < 850 ? -1 : index < 2100 ? 0 : 1,
  name: index < 1300 ? 'Checking' : 'Savings',
  current_balance_cents: index === 2200 ? 500 : 1,
})).sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

test('account pages preserve database order even below the requested response cap', async () => {
  const offsets = [];
  const result = await readAccountPages(async (offset, requested) => {
    offsets.push(offset);
    return { rows: accounts.slice(offset, offset + Math.min(requested, 700)), count: accounts.length };
  }, (row) => row.id);
  assert.deepEqual(offsets, [0, 700, 1400, 2100]);
  assert.deepEqual(result, accounts);
  assert.equal(result.reduce((total, account) => total + account.current_balance_cents, 0), 2700);
});

test('an account name is never a paging argument and one page needs one request', async () => {
  const account = { ...accounts[0], name: 'Savings, Inc. ("A") \\ West' };
  const requests = [];
  const result = await readAccountPages(async (...paging) => {
    requests.push(paging);
    return { rows: [account], count: 1 };
  }, (row) => row.id);
  assert.deepEqual(requests, [[0, 1000]]);
  assert.deepEqual(result, [account]);
});

test('account paging rejects incomplete, duplicate, changed or failed pages without returning a partial total', async () => {
  const [row, next] = accounts;
  await assert.rejects(readAccountPages(async (offset) => ({
    rows: offset ? [] : [row], count: 2,
  }), (account) => account.id), /changed while loading/);
  await assert.rejects(readAccountPages(async () => ({
    rows: [row], count: 2,
  }), (account) => account.id), /changed while loading/);
  await assert.rejects(readAccountPages(async (offset) => ({
    rows: [offset ? next : row], count: offset ? 3 : 2,
  }), (account) => account.id), /changed while loading/);
  await assert.rejects(readAccountPages(async () => ({ rows: [row, next], count: 1 }), (account) => account.id),
    /changed while loading/);
  await assert.rejects(readAccountPages(async (offset) => {
    if (offset) throw new Error('Page unavailable');
    return { rows: [row], count: 2 };
  }, (account) => account.id), /Page unavailable/);
  await assert.rejects(readAccountPages(async () => ({ rows: [row], count: null }), (account) => account.id),
    /Could not verify/);
  assert.deepEqual(await readAccountPages(async () => ({ rows: [], count: 0 }), (account) => account.id), []);
});
