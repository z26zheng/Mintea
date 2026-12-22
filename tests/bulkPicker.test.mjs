import assert from 'node:assert/strict';
import test from 'node:test';
import { closedBulkPicker, transitionBulkPicker } from '../apps/mintea/lib/bulkPicker.ts';

const open = (state, picker) => transitionBulkPicker(state, { type: 'open', picker });
const queue = (state, picker) => transitionBulkPicker(state, { type: 'dismiss-first', picker });
const dismissed = (state) => transitionBulkPicker(state, { type: 'dismissed' });

test('iOS keeps the outgoing bulk menu alive until its dismissal callback', () => {
  const menu = open(closedBulkPicker, 'actions');
  for (const destination of ['category', 'tag', 'untag', 'hide', 'merchant', 'merchant-account']) {
    const closing = queue(menu, destination);
    assert.deepEqual(closing, { picker: 'actions', nextPicker: destination });
    assert.strictEqual(queue(closing, 'untag'), closing);
    assert.deepEqual(dismissed(closing), { picker: destination, nextPicker: null });
  }
  const account = dismissed(queue(menu, 'merchant-account'));
  assert.deepEqual(queue(account, 'merchant'), { picker: 'merchant-account', nextPicker: 'merchant' });
});

test('losing the selection cancels a queued destination and ignores a subsequent dismissal', () => {
  const closing = queue(open(closedBulkPicker, 'actions'), 'tag');
  const cancelled = open(closing, null);
  assert.strictEqual(cancelled, closedBulkPicker);
  assert.strictEqual(dismissed(cancelled), closedBulkPicker);
});

test('detaching a closing menu restores the source and ignores a stray dismissal', () => {
  for (const source of ['actions', 'merchant-account']) {
    const menu = open(closedBulkPicker, source);
    const closing = queue(menu, 'merchant');
    const restored = transitionBulkPicker(closing, { type: 'cancel-dismissal' });
    assert.deepEqual(restored, menu);
    assert.strictEqual(dismissed(restored), restored);
    assert.strictEqual(transitionBulkPicker(restored, { type: 'cancel-dismissal' }), restored);
    assert.deepEqual(dismissed(queue(restored, 'merchant')), { picker: 'merchant', nextPicker: null });
  }
});

test('Android and web can present the next drawer directly', () => {
  const menu = open(closedBulkPicker, 'actions');
  assert.deepEqual(open(menu, 'category'), { picker: 'category', nextPicker: null });
});
