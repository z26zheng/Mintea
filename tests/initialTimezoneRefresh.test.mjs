import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import ts from 'typescript';

import { accountAccessFingerprint, createAccountAccessMonitor, keepPersonalPlans } from '../apps/mintea/lib/accountAccess.ts';
import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const file = new URL('../apps/mintea/lib/useAdoptDeviceTimezone.ts', import.meta.url);
const newYear = new Date('2027-01-01T00:30:00Z');
const code = ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function loadHook(cache, reader, adoptDeviceTimezoneForNewHousehold) {
  const dependencies = {
    react: { useEffect: run => run() },
    '@tanstack/react-query': { useQueryClient: () => cache },
    './auth': { useAuth: () => ({ client: {}, session: { user: { id: reader() } } }) },
    '@mintea/core': {
      queryKeys: { profile: ['profile'] },
      getDeviceTimeZone: () => 'America/Los_Angeles',
      adoptDeviceTimezoneForNewHousehold,
    },
  };
  const hook = {};
  new Function('require', 'exports', code)(name => dependencies[name], hook);
  return hook;
}

test('one initial reporting zone update refreshes mounted data only once across concurrent and later visits', async t => {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  const result = Promise.withResolvers();
  const changes = [];
  const refreshes = [];
  let userId = 'first';
  const invalidate = cache.invalidateQueries.bind(cache);
  cache.invalidateQueries = filters => { refreshes.push(filters); return invalidate(filters); };
  const hook = loadHook(cache, () => userId, (_client, zone) => {
    changes.push([userId, zone]);
    return userId === 'first' ? result.promise : Promise.resolve(false);
  });
  const key = ['notifications', 'preferences', userId];
  cache.setQueryData(key, []);
  hook.useAdoptDeviceTimezone();
  hook.useAdoptDeviceTimezone();
  result.resolve(true);
  await settle();
  assert.ok(cache.getQueryState(key).isInvalidated);
  assert.equal(cache.getQueryState(['initial-reporting-zone', userId]).isInvalidated, false);
  cache.setQueryData(key, []);
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.equal(cache.getQueryState(key).isInvalidated, false, 'returning to Preferences must not replay the old change');
  userId = 'second';
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.deepEqual(changes, [['first', 'America/Los_Angeles'], ['second', 'America/Los_Angeles']]);
  assert.equal(refreshes.length, 1);
});

for (const reply of ['acknowledged', 'lost']) {
  test(`an older first profile read cannot undo an initial calendar change when the reply is ${reply}`, async t => {
    const cache = new QueryClient();
    const slow = Promise.withResolvers();
    let writes = 0;
    let reads = 0;
    let saved = 'UTC';
    const hook = loadHook(cache, () => 'first', async (_client, zone) => {
      writes++;
      saved = zone;
      if (reply === 'lost') throw new Error('Disconnected');
      return true;
    });
    const profile = ['profile'];
    const viewer = ['profile', 'first'];
    const other = ['profile', 'second'];
    const calendar = ['budget', 'month'];
    for (const key of [viewer, other]) cache.setQueryData(key, { id: key[1], timezone: saved });
    cache.setQueryData(calendar, 100);
    const observer = new QueryObserver(cache, {
      queryKey: profile, retry: false, staleTime: 300_000,
      queryFn: async () => {
        const snapshot = { id: 'first', timezone: saved };
        if (++reads === 1) await slow.promise;
        return snapshot;
      },
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); });
    assert.equal(reads, 1);
    hook.useAdoptDeviceTimezone();
    hook.useAdoptDeviceTimezone();
    await settle();
    slow.resolve();
    await settle();
    assert.equal(writes, 1);
    assert.equal(cache.getQueryData(profile)?.timezone, 'America/Los_Angeles');
    assert.equal(tryToIsoDateInTimeZone(newYear, cache.getQueryData(profile).timezone), '2026-12-31');
    assert.equal(reads, 2);
    assert.equal(cache.getQueryState(viewer).isInvalidated, true);
    assert.equal(cache.getQueryState(other).isInvalidated, false);
    assert.equal(cache.getQueryState(calendar).isInvalidated, reply === 'acknowledged');
  });

  test(`a previous session’s ${reply} response cannot refresh a replacement reader`, async t => {
    const cache = new QueryClient();
    t.after(() => cache.clear());
    const pending = Promise.withResolvers();
    const hook = loadHook(cache, () => 'first', () => pending.promise);
    hook.useAdoptDeviceTimezone();
    cache.clear();
    const key = ['profile'];
    cache.setQueryData(key, { id: 'second', timezone: 'UTC' });
    if (reply === 'lost') pending.reject(new Error('Disconnected'));
    else pending.resolve(true);
    await settle();
    assert.equal(cache.getQueryState(key).isInvalidated, false);
    assert.equal(cache.getQueryData(key).id, 'second');
  });
}

test('an interrupted request rechecks the saved zone without assuming the device won', async t => {
  const cache = new QueryClient();
  const key = ['profile'];
  let writes = 0;
  let reads = 0;
  cache.setQueryData(key, { id: 'first', timezone: 'UTC' });
  const observer = new QueryObserver(cache, {
    queryKey: key, retry: false, staleTime: 300_000,
    queryFn: async () => {
      reads++;
      return { id: 'first', timezone: 'Asia/Tokyo' };
    },
  });
  const stop = observer.subscribe(() => {});
  t.after(() => { stop(); cache.clear(); });
  const hook = loadHook(cache, () => 'first', async () => {
    writes++;
    throw new Error('Disconnected');
  });
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.equal(cache.getQueryData(key).timezone, 'Asia/Tokyo');
  assert.equal(tryToIsoDateInTimeZone(newYear, cache.getQueryData(key).timezone), '2027-01-01');
  assert.equal(writes, 1);
  assert.equal(reads, 1);
});

test('a lost reply refreshes a pending reader profile without cancelling another reader’s lookup', async t => {
  const cache = new QueryClient();
  const original = Promise.withResolvers();
  const pending = Promise.withResolvers();
  let reads = 0;
  const active = ['profile', 'first'];
  const other = ['profile', 'second'];
  const observer = new QueryObserver(cache, {
    queryKey: active, retry: false, staleTime: 300_000,
    queryFn: async () => ++reads === 1 ? original.promise : { id: 'first', timezone: 'Europe/London' },
  });
  const stop = observer.subscribe(() => {});
  t.after(() => { stop(); cache.clear(); });
  const lookup = cache.fetchQuery({ queryKey: other, queryFn: () => pending.promise, retry: false });
  loadHook(cache, () => 'first', async () => { throw new Error('Disconnected'); }).useAdoptDeviceTimezone();
  await settle();
  original.resolve({ id: 'first', timezone: 'UTC' });
  pending.resolve({ id: 'second', timezone: 'Asia/Tokyo' });
  await lookup;
  await settle();
  assert.equal(reads, 2);
  assert.equal(cache.getQueryData(active).timezone, 'Europe/London');
  assert.equal(cache.getQueryData(other).timezone, 'Asia/Tokyo');
  assert.equal(cache.getQueryState(other).isInvalidated, false);
});

test('a lost calendar reply cannot restore a household after membership changes', async t => {
  const original = new QueryClient();
  const key = ['profile'];
  const viewer = 'first';
  const reply = Promise.withResolvers();
  const recheck = Promise.withResolvers();
  let members = [{ user_id: viewer, household_id: 'original', role: 'owner' }];
  const monitor = createAccountAccessMonitor({
    initialCache: original,
    read: async () => accountAccessFingerprint(viewer, members, []),
    replaceCache: prior => keepPersonalPlans(prior, new QueryClient(), viewer),
  });
  await monitor.activate();
  original.setQueryData(key, { id: viewer, household_id: 'original', timezone: 'UTC' });
  let reads = 0;
  const observer = new QueryObserver(original, {
    queryKey: key, retry: false, staleTime: 300_000,
    queryFn: () => { reads++; return recheck.promise; },
  });
  const stop = observer.subscribe(() => {});
  t.after(() => { stop(); monitor.pause(); original.clear(); monitor.getSnapshot().cache.clear(); });
  loadHook(original, () => viewer, () => reply.promise).useAdoptDeviceTimezone();
  reply.reject(new Error('Disconnected'));
  await settle();
  assert.equal(reads, 1);
  // The replacement read is in flight when the current membership disappears.
  members = [];
  await monitor.verify({ block: true });
  assert.equal(monitor.verifiedScope(), undefined);
  assert.equal(monitor.getSnapshot().status, 'unavailable');
  stop();
  members = [{ user_id: viewer, household_id: 'replacement', role: 'owner' }];
  await monitor.verify({ block: true });
  const current = monitor.getSnapshot().cache;
  assert.notEqual(current, original);
  original.clear();
  recheck.resolve({ id: viewer, household_id: 'original', timezone: 'America/Los_Angeles' });
  await settle();
  assert.equal(monitor.lastVerifiedHousehold(), 'replacement');
  assert.equal(current.getQueryData(key), undefined);
  assert.equal(original.getQueryData(key), undefined);
});
