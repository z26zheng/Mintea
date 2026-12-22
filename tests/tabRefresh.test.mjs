import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { setTimeout as wait } from 'node:timers/promises';
import { createAccountAccessMonitor } from '../apps/mintea/lib/accountAccess.ts';
import { connectTabRefreshChannel, createTabRefreshMutationCache, linkTabRefresh } from '../apps/mintea/lib/tabRefresh.ts';

async function setup(t, connect) {
  const cache = new QueryClient({ mutationCache: createTabRefreshMutationCache() });
  let scope = 'original';
  const monitor = createAccountAccessMonitor({
    initialCache: cache,
    read: async () => {
      if (scope instanceof Error) throw scope;
      return scope;
    },
    replaceCache: () => new QueryClient({ mutationCache: createTabRefreshMutationCache() }),
  });
  await monitor.activate();
  const sent = [];
  const channel = {
    postMessage: (event) => sent.push(event),
    close: () => { channel.closed = true; },
    closed: false,
  };
  const disconnect = linkTabRefresh(monitor, cache, connect ?? (() => channel), 0);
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
  let attempts = 0;
  await write({ retry: 1, retryDelay: 0, mutationFn: async () => {
    if (++attempts === 1) throw new Error('Retry');
  } });
  assert.equal(attempts, 2);
  assert.deepEqual(sent, ['refresh', 'refresh']);
  disconnect();
  assert.equal(channel.closed, true);
  await write();
  assert.deepEqual(sent, ['refresh', 'refresh']);
});

test('a confirmed first account reaches another tab before the saving tab replaces its cache', async (t) => {
  const sender = await setup(t);
  const receiver = await setup(t);
  const accountKey = ['accounts'];
  let accounts = [];
  for (const tab of [sender, receiver]) tab.cache.setQueryData(accountKey, []);
  t.after(receiver.monitor.subscribe(() => {
    const { cache } = receiver.monitor.getSnapshot();
    if (cache !== receiver.cache) void cache.fetchQuery({ queryKey: accountKey, queryFn: async () => accounts });
  }));
  sender.channel.postMessage = (payload) => {
    sender.sent.push(payload);
    receiver.receive(payload);
  };
  const stopAccess = sender.monitor.subscribe(() => {
    if (sender.monitor.getSnapshot().cache !== sender.cache) sender.disconnect();
  });
  t.after(stopAccess);
  let check;
  const stopQueries = sender.cache.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'invalidate') check = sender.monitor.verify();
  });
  t.after(stopQueries);
  const write = sender.cache.getMutationCache().build(sender.cache, {
    mutationFn: async () => {
      accounts = [{ name: 'Private first account' }];
      sender.setScope('first account');
      receiver.setScope('first account');
      return accounts[0];
    },
    onSuccess: async () => {
      await sender.cache.invalidateQueries();
      await check;
    },
  });
  await write.execute(undefined);
  assert.notEqual(sender.monitor.getSnapshot().cache, sender.cache);
  assert.equal(sender.channel.closed, true);
  assert.deepEqual(sender.sent, ['refresh']);
  await wait(10);
  assert.notEqual(receiver.monitor.getSnapshot().cache, receiver.cache);
  assert.deepEqual(receiver.monitor.getSnapshot().cache.getQueryData(accountKey), accounts);
  assert.equal(receiver.cache.getQueryState(accountKey).isInvalidated, false);
  assert.deepEqual(receiver.sent, []);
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

test('a hint arriving during an earlier access read waits for a fresh check', async (t) => {
  const { cache, monitor, receive, setScope } = await setup(t);
  const previous = Promise.withResolvers();
  const key = ['accounts'];
  cache.setQueryData(key, ['old account']);
  setScope(previous.promise);
  const checking = monitor.verify();
  await Promise.resolve();
  setScope('reduced');
  receive();
  await wait(10);
  assert.equal(cache.getQueryState(key).isInvalidated, false);
  previous.resolve('original');
  await checking;
  await wait(10);
  assert.notEqual(monitor.getSnapshot().cache, cache);
  assert.equal(cache.getQueryState(key).isInvalidated, false);
});

const unavailableBroadcast = () => { throw new Error('Unavailable'); };

test('without BroadcastChannel, a temporary storage pulse makes the other tab verify and refresh', async (t) => {
  const values = new Map();
  const writes = [];
  const listeners = [null, null];
  const browsers = listeners.map((_, index) => ({
    localStorage: {
      setItem(key, newValue) {
        writes.push([key, newValue]);
        values.set(key, newValue);
        emit(index, key, newValue);
      },
      removeItem(key) {
        values.delete(key);
        emit(index, key, null);
      },
    },
    addEventListener(type, listener) {
      assert.equal(type, 'storage');
      listeners[index] = listener;
    },
    removeEventListener(type, listener) {
      assert.equal(type, 'storage');
      if (listeners[index] === listener) listeners[index] = null;
    },
  }));
  const [sender, receiver] = await Promise.all(browsers.map((browser) =>
    setup(t, () => connectTabRefreshChannel(browser, unavailableBroadcast))));
  function emit(senderIndex, key, newValue) {
    for (const [index, listener] of listeners.entries()) {
      if (index !== senderIndex) listener?.({ key, newValue, storageArea: browsers[index].localStorage });
    }
  }
  const ledger = ['bills', 'scope'];
  const draft = ['personal-plans', 'viewer'];
  receiver.cache.setQueryData(ledger, ['old']);
  receiver.cache.setQueryData(draft, ['editing']);
  const observer = new QueryObserver(receiver.cache, { queryKey: ledger, staleTime: Infinity, queryFn: async () => ['updated'] });
  t.after(observer.subscribe(() => {}));
  await sender.cache.getMutationCache().build(sender.cache, {
    mutationKey: ['bill', 'private-reader'], mutationFn: async () => ({ title: 'Private bill' }),
  }).execute({ amount: 4_200 });
  assert.deepEqual([...values], []);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], 'mintea:changes:v1');
  assert.match(writes[0][1], /^refresh:[a-z0-9]+$/);
  await wait(10);
  assert.deepEqual(receiver.cache.getQueryData(ledger), ['updated']);
  assert.deepEqual(receiver.cache.getQueryData(draft), ['editing']);
  assert.equal(receiver.cache.getQueryState(draft).isInvalidated, false);
  assert.equal(writes.length, 1);
  receiver.disconnect();
  assert.equal(listeners[1], null);
});

test('a blocked or disposed channel cannot break a local session', async (t) => {
  const { cache, monitor, disconnect, receive } = await setup(t);
  const blocked = { get localStorage() { throw new Error('Unavailable'); } };
  assert.equal(linkTabRefresh(monitor, cache, () => connectTabRefreshChannel(blocked, unavailableBroadcast)), undefined);
  cache.setQueryData(['bills'], ['mine']);
  receive();
  disconnect();
  await wait(10);
  assert.equal(cache.getQueryState(['bills']).isInvalidated, false);

  const full = {
    localStorage: { setItem() { throw new Error('Quota exceeded'); } },
    addEventListener() {}, removeEventListener() {},
  };
  const unlink = linkTabRefresh(monitor, cache, () => connectTabRefreshChannel(full, unavailableBroadcast));
  t.after(unlink);
  const write = cache.getMutationCache().build(cache, { mutationFn: async () => 'Saved' });
  assert.equal(await write.execute(undefined), 'Saved');
});
