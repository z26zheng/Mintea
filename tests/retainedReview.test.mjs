import assert from 'node:assert/strict';
import test from 'node:test';

import { createAccountAccessMonitor } from '../apps/mintea/lib/accountAccess.ts';
import { retainedReview } from '../apps/mintea/lib/retainedReview.ts';

test('a same-scope foreground check hides an open draft and resumes it with the current record', async () => {
  const opened = { id: 'position', revision: 1 };
  const refreshed = { id: opened.id, revision: 2 };
  let finishCheck;
  const monitor = createAccountAccessMonitor({
    initialCache: {},
    read: () => new Promise((resolve) => { finishCheck = resolve; }),
    replaceCache: () => ({}),
  });
  const initial = monitor.activate();
  await Promise.resolve();
  finishCheck('same household and accounts');
  await initial;
  assert.deepEqual(retainedReview(opened, true, opened), { record: opened, visible: true });

  monitor.pause();
  const check = monitor.activate();
  const checking = monitor.getSnapshot();
  assert.equal(checking.status, 'checking');
  assert.deepEqual(retainedReview(opened, false, undefined), { record: opened, visible: false });
  assert.deepEqual(retainedReview(opened, false, refreshed), { record: opened, visible: false });

  await Promise.resolve();
  finishCheck('same household and accounts');
  await check;
  const verified = monitor.getSnapshot();
  assert.equal(verified.revision, checking.revision);
  assert.equal(verified.cache, checking.cache);
  assert.deepEqual(retainedReview(opened, verified.status === 'ready', refreshed), {
    record: refreshed, visible: true,
  });
});

test('a verified missing or different record cannot reopen a suspended review', () => {
  const opened = { id: 'goal', revision: 1 };
  assert.equal(retainedReview(opened, true, undefined), null);
  assert.equal(retainedReview(opened, true, { id: 'different goal', revision: 1 }), null);
  assert.equal(retainedReview(null, true, opened), null);
});
