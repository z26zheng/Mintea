import assert from 'node:assert/strict';
import test from 'node:test';
import { refreshBankFeedFixture } from './fixtures/bank-feed/runner.ts';

const source = { externalAccountId: 'fixture-checking', currency: 'CAD', checkpoint: 'checkpoint-0', reportingDay: '2024-02-29' };
const batchId = '0117feed-0000-4000-8000-000000000010';
const posting = { id: 'posting-1', date: '2024-02-29', amountCents: -1650, currency: 'CAD', description: 'Fixture purchase', posted: true };
const page = (overrides = {}) => ({ externalAccountId: source.externalAccountId, currency: source.currency,
  pageCursor: null, postings: [posting], ...overrides });
const first = () => page({ complete: false, nextPageCursor: 'page-1' });
const last = (overrides = {}) => page({ pageCursor: 'page-1', complete: true, checkpoint: 'checkpoint-1', throughDate: '2024-02-29', postings: [], ...overrides });

function fixture(replies) {
  const cursors = [];
  const writes = [];
  return {
    cursors, writes,
    async open() { return source; },
    async page(request) {
      cursors.push(request);
      const reply = replies.shift();
      return typeof reply === 'function' ? reply() : reply;
    },
    async commit(batch) {
      writes.push(batch);
      return { inserted: batch.postings.length, replayed: false };
    },
  };
}

test('the fixture runner sends one complete batch and preserves distinct equal postings', async () => {
  const second = { ...posting, id: 'posting-2' };
  const feed = fixture([first(), last({ checkpoint: 'page-1', postings: [second] })]);
  assert.deepEqual(await refreshBankFeedFixture(feed, batchId), { kind: 'applied', checkpoint: 'page-1', inserted: 2, replayed: false });
  assert.deepEqual(feed.cursors, [
    { checkpoint: 'checkpoint-0', pageCursor: null, reportingDay: source.reportingDay },
    { checkpoint: 'checkpoint-0', pageCursor: 'page-1', reportingDay: source.reportingDay },
  ]);
  assert.deepEqual(feed.writes, [{ id: batchId, externalAccountId: source.externalAccountId, expectedCheckpoint: source.checkpoint,
    nextCheckpoint: 'page-1', throughDate: '2024-02-29', complete: true, postings: [posting, second] }]);
});

test('the fixture runner rejects incomplete and inconsistent pages without committing anything', async () => {
  for (const second of [
    () => { throw new Error('Provider was interrupted'); },
    page({ pageCursor: 'page-1', nextPageCursor: 'page-1', complete: false, postings: [] }),
    page({ pageCursor: 'page-1', nextPageCursor: 'page-2', checkpoint: 'unexpected', complete: false, postings: [] }),
    last({ checkpoint: 'checkpoint-0' }),
    last({ nextPageCursor: 'unexpected' }),
    last({ postings: [posting] }),
    last({ postings: [{ ...posting, id: 'two', currency: 'USD' }] }),
    last({ postings: [{ ...posting, id: 'two', posted: false }] }),
    last({ postings: [{ ...posting, id: 'two', date: '2025-02-29' }] }),
    last({ postings: [{ ...posting, id: 'two', amountCents: 1.5 }] }),
    last({ externalAccountId: 'other' }),
  ]) {
    const feed = fixture([first(), second]);
    await assert.rejects(refreshBankFeedFixture(feed, batchId));
    assert.deepEqual(feed.writes, []);
  }
});

test('empty refreshes may keep a checkpoint and completed empty windows may advance it', async () => {
  const unchanged = fixture([last({ pageCursor: null, checkpoint: source.checkpoint })]);
  assert.deepEqual(await refreshBankFeedFixture(unchanged, batchId), { kind: 'unchanged', checkpoint: source.checkpoint });
  assert.deepEqual(unchanged.writes, []);
  const next = fixture([last({ pageCursor: null })]);
  assert.deepEqual(await refreshBankFeedFixture(next, batchId), { kind: 'applied', checkpoint: 'checkpoint-1', inserted: 0, replayed: false });
  assert.equal(next.writes.length, 1);
});

test('an empty or nonempty window cannot outrun the trusted reporting day and end date', async () => {
  for (const feed of [
    fixture([last({ pageCursor: null, throughDate: '2024-03-01' })]),
    fixture([last({ pageCursor: null, throughDate: '2024-03-01', checkpoint: source.checkpoint })]),
    fixture([first(), last({ throughDate: '2024-02-28' })]),
  ]) {
    await assert.rejects(refreshBankFeedFixture(feed, batchId), /completed fixture feed checkpoint/);
    assert.deepEqual(feed.writes, []);
  }
});

test('page, posting, and combined response byte limits stop the fixture commit', async () => {
  const feed = fixture(Array.from({ length: 20 }, (_, index) => page({ pageCursor: index ? `page-${index}` : null,
    nextPageCursor: `page-${index + 1}`, complete: false, postings: [] })));
  await assert.rejects(refreshBankFeedFixture(feed, batchId), /page limit/);
  assert.deepEqual(feed.writes, []);

  const excessive = fixture([last({ pageCursor: null, postings: Array(501).fill(posting) })]);
  await assert.rejects(refreshBankFeedFixture(excessive, batchId), /complete fixture feed page/);
  assert.deepEqual(excessive.writes, []);

  const filler = 'x'.repeat(550_000);
  const oversized = fixture([{ ...first(), unused: filler }, { ...last(), unused: filler }]);
  await assert.rejects(refreshBankFeedFixture(oversized, batchId), /response size limit/);
  assert.deepEqual(oversized.writes, []);
});

test('an abort during the last page prevents the fixture commit', async () => {
  const controller = new AbortController();
  const feed = fixture([first(), () => {
    controller.abort();
    return last();
  }]);
  await assert.rejects(refreshBankFeedFixture(feed, batchId, { signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(feed.writes, []);
});

test('the deadline releases a stalled fixture adapter and ignores its late page', async () => {
  const reply = Promise.withResolvers();
  const feed = fixture([first(), () => reply.promise]);
  await assert.rejects(refreshBankFeedFixture(feed, batchId, { timeoutMs: 20 }), /refresh timed out/);
  reply.resolve(last());
  await new Promise(setImmediate);
  assert.deepEqual(feed.writes, []);
});
