import assert from 'node:assert/strict';
import test from 'node:test';
import { previewBankFeedFixture } from './fixtures/bank-feed/runner.ts';

const source = {
  revision: '0117feed-0000-4000-8000-000000000001', externalAccountId: 'fixture-checking',
  destinationId: '0117feed-0000-4000-8000-000000000002', destinationName: 'Fixture checking',
  calendar: 'UTC', currency: 'CAD', checkpoint: 'checkpoint-0', reportingDay: '2024-02-29',
};
const reviewId = '0117feed-0000-4000-8000-000000000010';
const expiresAt = '2024-03-01T00:00:00Z';
const posting = { id: 'posting-1', date: '2024-02-29', amountCents: -1650, currency: 'CAD', description: 'Fixture purchase', posted: true };
const page = (overrides = {}) => ({ externalAccountId: source.externalAccountId, currency: source.currency,
  pageCursor: null, postings: [posting], ...overrides });
const first = () => page({ complete: false, nextPageCursor: 'page-1' });
const last = (overrides = {}) => page({ pageCursor: 'page-1', complete: true, checkpoint: 'checkpoint-1', startDate: '2024-02-01', throughDate: '2024-02-29', postings: [], ...overrides });

function fixture(replies) {
  const cursors = [];
  const staged = [];
  return {
    cursors, staged,
    async open() { return source; },
    async page(request) {
      cursors.push(request);
      const reply = replies.shift();
      return typeof reply === 'function' ? reply() : reply;
    },
    async stage(batch) {
      staged.push(batch);
      return { reviewId, expiresAt, startDate: batch.startDate, throughDate: batch.throughDate,
        destination: { id: source.destinationId, name: source.destinationName, currency: source.currency },
        rows: batch.postings.map(({ date, amountCents, currency, description }) => ({
          date, amountCents, currency, description, status: 'new',
        })) };
    },
  };
}

test('the fixture runner stages one complete batch and preserves distinct equal postings', async () => {
  const second = { ...posting, id: 'posting-2' };
  const feed = fixture([first(), last({ checkpoint: 'page-1', postings: [second] })]);
  const review = await previewBankFeedFixture(feed);
  assert.equal(review.kind, 'preview');
  assert.equal(review.reviewId, reviewId);
  assert.equal(review.rows.length, 2);
  assert.ok(review.rows.every((row) => row.status === 'new' && !Object.hasOwn(row, 'id')));
  assert.deepEqual(feed.cursors, [
    { checkpoint: 'checkpoint-0', pageCursor: null, reportingDay: source.reportingDay },
    { checkpoint: 'checkpoint-0', pageCursor: 'page-1', reportingDay: source.reportingDay },
  ]);
  assert.deepEqual(feed.staged, [{ source, nextCheckpoint: 'page-1', startDate: '2024-02-01',
    throughDate: '2024-02-29', complete: true, postings: [posting, second] }]);
});

test('the fixture runner rejects incomplete and inconsistent pages without staging anything', async () => {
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
    await assert.rejects(previewBankFeedFixture(feed));
    assert.deepEqual(feed.staged, []);
  }
});

test('empty refreshes may keep a checkpoint and completed empty windows may advance it', async () => {
  const unchanged = fixture([last({ pageCursor: null, checkpoint: source.checkpoint })]);
  assert.deepEqual(await previewBankFeedFixture(unchanged), { kind: 'unchanged', checkpoint: source.checkpoint });
  assert.deepEqual(unchanged.staged, []);
  const next = fixture([last({ pageCursor: null })]);
  const review = await previewBankFeedFixture(next);
  assert.equal(review.kind, 'preview');
  assert.equal(review.reviewId, reviewId);
  assert.deepEqual(review.rows, []);
  assert.equal(next.staged.length, 1);
});

test('an empty or nonempty window cannot outrun the trusted reporting day and end date', async () => {
  for (const feed of [
    fixture([last({ pageCursor: null, throughDate: '2024-03-01' })]),
    fixture([last({ pageCursor: null, throughDate: '2024-03-01', checkpoint: source.checkpoint })]),
    fixture([first(), last({ throughDate: '2024-02-28' })]),
  ]) {
    await assert.rejects(previewBankFeedFixture(feed), /completed fixture feed checkpoint/);
    assert.deepEqual(feed.staged, []);
  }
});

test('page, posting, and combined response byte limits stop the fixture preview', async () => {
  const feed = fixture(Array.from({ length: 20 }, (_, index) => page({ pageCursor: index ? `page-${index}` : null,
    nextPageCursor: `page-${index + 1}`, complete: false, postings: [] })));
  await assert.rejects(previewBankFeedFixture(feed), /page limit/);
  assert.deepEqual(feed.staged, []);

  const excessive = fixture([last({ pageCursor: null, postings: Array(501).fill(posting) })]);
  await assert.rejects(previewBankFeedFixture(excessive), /complete fixture feed page/);
  assert.deepEqual(excessive.staged, []);

  const filler = 'x'.repeat(550_000);
  const oversized = fixture([{ ...first(), unused: filler }, { ...last(), unused: filler }]);
  await assert.rejects(previewBankFeedFixture(oversized), /response size limit/);
  assert.deepEqual(oversized.staged, []);
});

test('an abort during the last page prevents the fixture preview', async () => {
  const controller = new AbortController();
  const feed = fixture([first(), () => {
    controller.abort();
    return last();
  }]);
  await assert.rejects(previewBankFeedFixture(feed, { signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(feed.staged, []);
});

test('the deadline releases a stalled fixture adapter and ignores its late page', async () => {
  const reply = Promise.withResolvers();
  const feed = fixture([first(), () => reply.promise]);
  await assert.rejects(previewBankFeedFixture(feed, { timeoutMs: 20 }), /refresh timed out/);
  reply.resolve(last());
  await new Promise(setImmediate);
  assert.deepEqual(feed.staged, []);
});
