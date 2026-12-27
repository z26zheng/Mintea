import assert from 'node:assert/strict';
import test from 'node:test';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

test('changing readers cancels a query even if its transport ignores abort', async () => {
  const reader = new AbortController();
  let received;
  const read = () => withQueryDeadline(reader.signal, (signal) => {
    assert.equal(received, undefined, 'no new request may start after cancellation');
    received = signal;
    return new Promise(() => {});
  }, 'Could not check.');
  const pending = read();
  assert.equal(received.aborted, false);
  reader.abort();
  await assert.rejects(pending, /Could not check/);
  assert.equal(received.aborted, true);
  await assert.rejects(read(), /Could not check/);
});

test('a stalled transport cannot keep the screen busy or return a late response', async () => {
  let resolve, signal;
  const pending = withRequestDeadline((current) => {
    signal = current;
    return new Promise((done) => { resolve = done; });
  }, 'Check whether your edit was saved.', 10);
  await assert.rejects(pending, /Check whether your edit was saved/);
  assert.ok(signal.aborted);
  resolve('late result');
  await assert.rejects(pending, /Check whether your edit was saved/);
});

test('cancelling an outstanding read retires its result and refuses another launch', async () => {
  const controller = new AbortController();
  let calls = 0;
  const read = () => withRequestDeadline(async () => { calls++; return 'late'; }, 'Stopped', 10_000, controller);
  const pending = read();
  controller.abort();
  await assert.rejects(pending, /Stopped/);
  await assert.rejects(read(), /Stopped/);
  assert.equal(calls, 1);
});

test('normal results and specific server errors pass through unchanged', async () => {
  assert.equal(await withRequestDeadline(async () => 'saved', 'Timed out'), 'saved');
  const reason = new Error('Stale revision');
  await assert.rejects(withRequestDeadline(async () => { throw reason; }, 'Timed out'), (error) => error === reason);
});
