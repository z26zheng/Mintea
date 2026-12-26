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
      return typeof scope === 'function' ? scope() : scope;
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
  const disconnect = linkTabRefresh(monitor, connect ?? (() => channel), 0);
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

test('an unconfirmed opted-in write nudges another tab to read again without sending error or purchase details', async (t) => {
  const sender = await setup(t);
  const receiver = await setup(t);
  const ledger = ['transactions'];
  receiver.cache.setQueryData(ledger, ['before']);
  sender.channel.postMessage = (hint) => {
    sender.sent.push(hint);
    receiver.receive(hint);
  };
  const write = (meta) => sender.cache.getMutationCache().build(sender.cache, {
    meta, mutationKey: ['bank', 'private'], mutationFn: async () => { throw new Error('Private purchase'); },
  }).execute({ cents: -1925 });
  await assert.rejects(write({ refreshOnError: true, shareChanges: false }));
  await assert.rejects(write({}));
  assert.deepEqual(sender.sent, []);
  await assert.rejects(write({ refreshOnError: true }));
  assert.deepEqual(sender.sent, ['refresh']);
  await wait(15);
  assert.equal(receiver.cache.getQueryState(ledger).isInvalidated, true);
  assert.deepEqual(receiver.sent, []);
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
      assert.deepEqual(sender.sent, ['refresh']);
      await sender.cache.invalidateQueries();
      await check;
    },
  });
  await write.execute(undefined);
  assert.notEqual(sender.monitor.getSnapshot().cache, sender.cache);
  assert.equal(sender.channel.closed, false);
  assert.deepEqual(sender.sent, ['refresh']);
  await wait(10);
  assert.notEqual(receiver.monitor.getSnapshot().cache, receiver.cache);
  assert.deepEqual(receiver.monitor.getSnapshot().cache.getQueryData(accountKey), accounts);
  assert.equal(receiver.cache.getQueryState(accountKey).isInvalidated, false);
  assert.deepEqual(receiver.sent, []);
});

test('a save that finishes after a cache rotation refreshes the same viewer and other tabs', async (t) => {
  const sender = await setup(t);
  const receiver = await setup(t);
  sender.channel.postMessage = (event) => {
    sender.sent.push(event);
    receiver.receive(event);
  };
  const ledger = ['transactions', 'fictional-reader'];
  const draft = ['personal-plans', 'fictional-reader'];
  const response = Promise.withResolvers();
  const started = Promise.withResolvers();
  let rows = ['old'];
  const write = sender.cache.getMutationCache().build(sender.cache, {
    mutationFn: async () => {
      started.resolve();
      return response.promise;
    },
    onSuccess: () => sender.cache.invalidateQueries(),
  }).execute(undefined);
  await started.promise;
  sender.setScope('an unrelated account changed');
  await sender.monitor.verify();
  const current = sender.monitor.getSnapshot().cache;
  assert.notEqual(current, sender.cache);

  for (const cache of [current, receiver.cache]) {
    cache.setQueryData(ledger, rows);
    cache.setQueryData(draft, ['editing']);
    const observer = new QueryObserver(cache, { queryKey: ledger, staleTime: Infinity, queryFn: async () => rows });
    t.after(observer.subscribe(() => {}));
  }

  rows = ['updated'];
  response.resolve('saved');
  assert.equal(await write, 'saved');
  await wait(20);
  assert.deepEqual(sender.sent, ['refresh']);
  for (const cache of [current, receiver.cache]) {
    assert.deepEqual(cache.getQueryData(ledger), ['updated']);
    assert.equal(cache.getQueryState(draft).isInvalidated, false);
    assert.deepEqual(cache.getQueryData(draft), ['editing']);
  }
  assert.equal(sender.monitor.getSnapshot().cache, current);
  assert.deepEqual(receiver.sent, []);

  await current.getMutationCache().build(current, { mutationFn: async () => 'saved again' }).execute();
  assert.deepEqual(sender.sent, ['refresh', 'refresh']);
});

test('a second save arriving during the recipient’s cache replacement refreshes the new cache', { timeout: 3000 }, async (t) => {
  const sender = await setup(t);
  const receiver = await setup(t);
  const ledger = ['transactions'];
  const firstCheck = Promise.withResolvers();
  const secondCheck = Promise.withResolvers();
  const firstStarted = Promise.withResolvers();
  const secondStarted = Promise.withResolvers();
  const secondQueued = Promise.withResolvers();
  const refreshed = Promise.withResolvers();
  let reads = 0;
  let verifications = 0;
  let transactions = [];

  receiver.cache.setQueryData(ledger, []);
  receiver.setScope(() => {
    if (++reads === 1) {
      firstStarted.resolve();
      return firstCheck.promise;
    }
    secondStarted.resolve();
    return secondCheck.promise;
  });
  const verifyAfterReturn = receiver.monitor.verifyAfterReturn;
  receiver.monitor.verifyAfterReturn = (...args) => {
    if (++verifications === 2) secondQueued.resolve();
    return verifyAfterReturn(...args);
  };
  sender.channel.postMessage = (event) => {
    sender.sent.push(event);
    receiver.receive(event);
  };
  t.after(receiver.monitor.subscribe(() => {
    const { cache } = receiver.monitor.getSnapshot();
    if (cache === receiver.cache || cache.getQueryData(ledger)) return;
    cache.setQueryData(ledger, []);
    const observer = new QueryObserver(cache, { queryKey: ledger, staleTime: Infinity, queryFn: async () => transactions });
    t.after(observer.subscribe(({ data }) => { if (data?.length) refreshed.resolve(data); }));
  }));
  const save = (mutationFn) => sender.cache.getMutationCache().build(sender.cache, { mutationFn }).execute();
  await save(async () => 'first account saved');
  await firstStarted.promise;
  await save(async () => { transactions = ['posted after account']; });
  await secondQueued.promise;
  firstCheck.resolve('account added');
  await secondStarted.promise;
  assert.equal(receiver.channel.closed, false);
  assert.equal(receiver.cache.getQueryState(ledger).isInvalidated, false);
  const current = receiver.monitor.getSnapshot().cache;
  assert.notEqual(current, receiver.cache);
  assert.deepEqual(current.getQueryData(ledger), []);
  assert.equal(current.getQueryState(ledger).isInvalidated, false);

  secondCheck.resolve('account added');
  assert.deepEqual(await refreshed.promise, transactions);
  assert.equal(receiver.monitor.getSnapshot().cache, current);
  assert.deepEqual(sender.sent, ['refresh', 'refresh']);
  assert.deepEqual(receiver.sent, []);
});

test('retired saves cannot refresh a different auth monitor', async (t) => {
  const sender = await setup(t);
  const otherViewer = await setup(t);
  const response = Promise.withResolvers();
  const started = Promise.withResolvers();
  const write = sender.cache.getMutationCache().build(sender.cache, {
    mutationFn: async () => { started.resolve(); return response.promise; },
  }).execute(undefined);
  await started.promise;
  sender.setScope('account changed before sign-out');
  await sender.monitor.verify();
  sender.monitor.pause();
  sender.disconnect();
  const ledger = ['transactions', 'different-fictional-reader'];
  otherViewer.cache.setQueryData(ledger, ['other ledger']);
  response.resolve('saved before sign-out');
  await write;
  await wait(10);
  assert.equal(otherViewer.cache.getQueryState(ledger).isInvalidated, false);
  assert.deepEqual(otherViewer.sent, []);
  assert.deepEqual(sender.sent, []);
});

test('a queued read completing after sign-out does not refresh either reader’s cache', { timeout: 3000 }, async (t) => {
  const retired = await setup(t);
  const reading = Promise.withResolvers();
  const result = Promise.withResolvers();
  const ledger = ['transactions'];
  retired.cache.setQueryData(ledger, ['old reader']);
  retired.setScope(() => { reading.resolve(); return result.promise; });
  retired.receive();
  await reading.promise;
  retired.monitor.pause();
  retired.disconnect();

  const replacement = await setup(t);
  replacement.cache.setQueryData(ledger, ['new reader']);
  result.resolve('retired reader');
  await wait(10);
  for (const tab of [retired, replacement]) {
    assert.equal(tab.cache.getQueryState(ledger).isInvalidated, false);
    assert.deepEqual(tab.sent, []);
  }
  assert.deepEqual(replacement.cache.getQueryData(ledger), ['new reader']);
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
  assert.equal(writes[0][1], 'refresh:');
  await wait(10);
  assert.deepEqual(receiver.cache.getQueryData(ledger), ['updated']);
  assert.deepEqual(receiver.cache.getQueryData(draft), ['editing']);
  assert.equal(receiver.cache.getQueryState(draft).isInvalidated, false);
  assert.equal(writes.length, 1);
  receiver.disconnect();
  assert.equal(listeners[1], null);
});

test('a blocked or disposed channel cannot break a local session', async (t) => {
  const { cache, monitor, disconnect, receive, setScope } = await setup(t);
  const blocked = { get localStorage() { throw new Error('Unavailable'); } };
  cache.setQueryData(['bills'], ['mine']);
  receive();
  disconnect();
  await wait(10);
  assert.equal(cache.getQueryState(['bills']).isInvalidated, false);

  const full = {
    localStorage: { setItem() { throw new Error('Quota exceeded'); } },
    addEventListener() {}, removeEventListener() {},
  };
  const unlink = linkTabRefresh(monitor, () => connectTabRefreshChannel(full, unavailableBroadcast));
  t.after(unlink);
  const write = cache.getMutationCache().build(cache, { mutationFn: async () => 'Saved' });
  assert.equal(await write.execute(undefined), 'Saved');
  unlink();

  const unlinkBlocked = linkTabRefresh(monitor, () => connectTabRefreshChannel(blocked, unavailableBroadcast), 0);
  t.after(unlinkBlocked);

  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const delayed = cache.getMutationCache().build(cache, {
    mutationFn: async () => { started.resolve(); return response.promise; },
  }).execute(undefined);
  await started.promise;
  setScope('another account changed');
  await monitor.verify();
  const current = monitor.getSnapshot().cache;
  assert.notEqual(current, cache);
  current.setQueryData(['bills'], ['earlier bill']);
  response.resolve('Saved');
  await delayed;
  await wait(20);
  assert.equal(current.getQueryState(['bills']).isInvalidated, true);
});
