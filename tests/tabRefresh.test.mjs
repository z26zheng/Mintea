import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { setTimeout as wait } from 'node:timers/promises';
import { createAccountAccessMonitor } from '../apps/mintea/lib/accountAccess.ts';
import { linkTabRefresh } from '../apps/mintea/lib/tabRefresh.ts';

async function setup(t) {
  const cache = new QueryClient();
  let scope = 'original';
  const monitor = createAccountAccessMonitor({
    initialCache: cache,
    read: async () => {
      if (scope instanceof Error) throw scope;
      return scope;
    },
    replaceCache: () => new QueryClient(),
  });
  await monitor.activate();
  const sent = [];
  const channel = {
    postMessage: (event) => sent.push(event),
    close: () => { channel.closed = true; },
    closed: false,
  };
  const disconnect = linkTabRefresh(monitor, cache, () => channel, 0);
  t.after(() => {
    disconnect();
    cache.clear();
    monitor.getSnapshot().cache.clear();
  });
  return {
    cache, channel, monitor, sent, disconnect,
    setScope: (value) => { scope = value; },
    receive: (data = 'refresh') => channel.onmessage({ data }),
  };
}

test('successful saves send only a constant, with no inputs, keys, or results', async (t) => {
  const { cache, sent, channel, disconnect } = await setup(t);
  const write = (options = {}) => cache.getMutationCache().build(cache, {
    mutationKey: ['private', 'user-1'], mutationFn: async () => ({ secret: 'receipt' }), ...options,
  }).execute({ id: 'entry-1', amount: 49 });
  await write();
  await write({ meta: { shareChanges: false } });
  await assert.rejects(write({ mutationFn: async () => { throw new Error('Rejected'); } }));
  assert.deepEqual(sent, ['refresh']);
  disconnect();
  assert.equal(channel.closed, true);
  await write();
  assert.deepEqual(sent, ['refresh']);
});

test('a burst of changes refreshes visible server data once, preserves local plans, and never echoes', async (t) => {
  const { cache, sent, receive } = await setup(t);
  const key = ['bills', 'scope'];
  const plans = ['personal-plans', 'viewer'];
  cache.setQueryData(key, ['first']);
  cache.setQueryData(plans, ['draft']);
  cache.setQueryData(['historical-report'], [1]);
  let refetches = 0;
  const observer = new QueryObserver(cache, { queryKey: key, staleTime: Infinity, queryFn: async () => {
    refetches++;
    return ['first', 'new'];
  } });
  const unsubscribe = observer.subscribe(() => {});
  t.after(unsubscribe);
  receive({ mutation: 'forged' });
  await wait(10);
  assert.equal(refetches, 0);
  receive();
  receive();
  receive();
  await wait(10);
  assert.equal(refetches, 1);
  assert.deepEqual(cache.getQueryData(key), ['first', 'new']);
  assert.equal(cache.getQueryState(['historical-report']).isInvalidated, true);
  assert.equal(cache.getQueryState(plans).isInvalidated, false);
  assert.deepEqual(cache.getQueryData(plans), ['draft']);
  assert.deepEqual(sent, []);
});

test('hidden, failed and rotated access never refetch data for an obsolete scope', async (t) => {
  const { cache, monitor, receive, setScope } = await setup(t);
  const key = ['accounts'];
  cache.setQueryData(key, ['old account']);
  monitor.pause();
  receive();
  await wait(10);
  assert.equal(cache.getQueryState(key).isInvalidated, false);
  setScope(new Error('Network'));
  await monitor.activate();
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  assert.equal(cache.getQueryState(key).isInvalidated, false);
  setScope('original');
  await monitor.verify();
  assert.equal(cache.getQueryState(key).isInvalidated, true);
  cache.setQueryData(key, ['old account']);
  setScope('reduced');
  receive();
  await wait(10);
  assert.notEqual(monitor.getSnapshot().cache, cache);
  assert.equal(cache.getQueryState(key).isInvalidated, false);
  assert.equal(monitor.getSnapshot().cache.getQueryData(key), undefined);
});

test('a blocked or disposed channel cannot break a local session', async (t) => {
  const { cache, monitor, disconnect, receive } = await setup(t);
  assert.equal(linkTabRefresh(monitor, cache, () => { throw new Error('Unavailable'); }), undefined);
  cache.setQueryData(['bills'], ['mine']);
  receive();
  disconnect();
  await wait(10);
  assert.equal(cache.getQueryState(['bills']).isInvalidated, false);
});
