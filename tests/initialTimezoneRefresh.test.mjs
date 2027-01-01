import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import ts from 'typescript';

import { accountAccessFingerprint, createAccountAccessMonitor, keepPersonalPlans } from '../apps/mintea/lib/accountAccess.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const file = new URL('../apps/mintea/lib/useAdoptDeviceTimezone.ts', import.meta.url);
const newYear = new Date('2027-01-01T00:30:00Z');
const code = ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function loadHook(cache, reader, adopt, readChoice, monitor = {
  lastVerifiedHousehold: () => 'home',
  getSnapshot: () => ({ cache, status: 'ready' }),
  verifiedScope: () => 'verified',
}, sessionScope = {}) {
  const started = new Set();
  const dependencies = {
    react: { useEffect: run => run() },
    './requestDeadline': deadlines,
    '@tanstack/react-query': { useQueryClient: () => cache },
    './accountAccessBoundary': { useAccountAccess: () => ({ managed: true, status: 'ready', monitor }) },
    './auth': { useAuth: () => {
      const id = reader();
      return { client: {}, session: { user: { id } }, sessionScope, isCurrentSession: () => reader() === id };
    } },
    '@mintea/core': {
      queryKeys: { profile: ['profile'] },
      getDeviceTimeZone: () => 'America/Los_Angeles',
      readInitialReportingZone: async (_, household, signal) => readChoice
        ? readChoice(household, signal)
        : { timezone: 'UTC', initial_timezone_pending: !started.has(reader()) },
      async adoptDeviceTimezoneForNewHousehold(...args) {
        started.add(reader());
        return adopt(...args);
      },
    },
  };
  const hook = {};
  new Function('require', 'exports', code)(name => dependencies[name], hook);
  return hook;
}

test('an unrelated refetch cannot keep calendar initialization open', async t => {
  const cache = new QueryClient();
  const pending = Promise.withResolvers();
  const observer = new QueryObserver(cache, {
    queryKey: ['activity'], queryFn: () => pending.promise, retry: false,
  });
  const stop = observer.subscribe(() => {});
  t.after(() => { stop(); cache.clear(); });
  loadHook(cache, () => 'reader', async () => true).useAdoptDeviceTimezone();
  await settle();
  assert.equal(cache.getQueryState(['initial-reporting-zone', 'reader', 'home']).status, 'success');
  assert.equal(cache.getQueryState(['activity']).fetchStatus, 'fetching');
  pending.resolve('complete');
  await settle();
  assert.equal(cache.getQueryData(['activity']), 'complete');
});

for (const cached of [true, false]) {
  test(`a stalled replacement profile releases the check with ${cached ? 'old' : 'no'} cached data`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const cache = new QueryClient();
    const key = ['profile', 'reader'];
    const pending = Promise.withResolvers();
    const saved = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' };
    const earlier = { ...saved, timezone: 'UTC' };
    let writes = 0;
    let reads = 0;
    const signals = [];
    const stalledReads = cached ? 1 : 2;
    if (cached) cache.setQueryData(key, earlier);
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: 1, staleTime: 300_000,
      queryFn: async ({ signal }) => {
        if (++reads > stalledReads) return saved;
        signals.push(signal);
        return pending.promise;
      },
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); });
    const hook = loadHook(cache, () => 'reader', async () => { writes++; return true; },
      () => ({ timezone: writes ? saved.timezone : earlier.timezone, initial_timezone_pending: !writes }));
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.equal(reads, stalledReads);
    t.mock.timers.tick(15_000);
    await settle();
    assert.equal(cache.getQueryState(['initial-reporting-zone', 'reader', 'home']).fetchStatus, 'idle');
    assert.equal(signals.length, stalledReads);
    assert.ok(signals.every(signal => signal.aborted));
    assert.equal(observer.getCurrentResult().isPending, false);
    assert.equal(observer.getCurrentResult().isError, true);
    assert.equal(observer.getCurrentResult().isRefetchError, cached);
    if (cached) assert.deepEqual(observer.getCurrentResult().data, earlier);
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.deepEqual(cache.getQueryData(key), saved);
    pending.resolve(earlier);
    await settle();
    assert.deepEqual(cache.getQueryData(key), saved);
    assert.deepEqual([writes, reads], [1, stalledReads + 1]);
  });
}

test('a failed replacement profile leaves the same sign-in free to confirm the calendar', async t => {
  const cache = new QueryClient();
  const key = ['profile'];
  const saved = { id: 'reader', household_id: 'home', timezone: 'Europe/Paris' };
  const earlier = { ...saved, timezone: 'UTC' };
  cache.setQueryData(key, earlier);
  let reads = 0;
  let writes = 0;
  const observer = new QueryObserver(cache, {
    queryKey: key, retry: false, staleTime: 300_000,
    queryFn: async () => {
      if (++reads === 1) throw new Error('Connection interrupted');
      return saved;
    },
  });
  const stop = observer.subscribe(() => {});
  t.after(() => { stop(); cache.clear(); });
  const hook = loadHook(cache, () => 'reader', async () => { writes++; return true; },
    () => ({ timezone: writes ? saved.timezone : earlier.timezone, initial_timezone_pending: !writes }));
  const check = ['initial-reporting-zone', 'reader', 'home'];
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.equal(cache.getQueryState(check).status, 'error');
  assert.equal(observer.getCurrentResult().isRefetchError, true);
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.equal(cache.getQueryState(check).status, 'success');
  assert.deepEqual(cache.getQueryData(key), saved);
  assert.deepEqual([writes, reads], [1, 2]);
});

for (const fails of [true, false]) {
  test(`when Overview replaces a profile read and ${fails ? 'fails' : 'succeeds'}, the saved calendar stays recoverable`, async t => {
    const cache = new QueryClient();
    const key = ['profile'];
    const check = ['initial-reporting-zone', 'reader', 'home'];
    const saved = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' };
    const old = { ...saved, timezone: 'UTC' };
    const original = Promise.withResolvers();
    const focus = Promise.withResolvers();
    let writes = 0;
    let reads = 0;
    cache.setQueryData(key, old);
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: async () => [original.promise, focus.promise, saved][reads++],
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); });
    const hook = loadHook(cache, () => 'reader', async () => { writes++; return true; },
      () => ({ timezone: writes ? saved.timezone : old.timezone, initial_timezone_pending: !writes }));
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.equal(reads, 1);
    const returning = observer.refetch();
    await settle();
    assert.equal(reads, 2);
    assert.equal(cache.getQueryState(key).fetchStatus, 'fetching');
    if (fails) focus.reject(new Error('Connection interrupted'));
    else focus.resolve(saved);
    await returning;
    await settle();
    assert.equal(observer.getCurrentResult().isRefetchError, fails);
    if (fails) assert.equal(cache.getQueryState(check).status, 'error');
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.equal(cache.getQueryState(check).status, 'success');
    original.resolve(old);
    await settle();
    assert.deepEqual(cache.getQueryData(key), saved);
    assert.deepEqual([writes, reads], [1, fails ? 3 : 2]);
  });
}

test('a calendar deadline leaves a newer manual profile refresh running', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cache = new QueryClient();
  const global = ['profile'];
  const personal = ['profile', 'reader'];
  const old = { id: 'reader', household_id: 'home', timezone: 'UTC' };
  const saved = { ...old, timezone: 'Europe/Paris' };
  const first = Promise.withResolvers();
  const manual = Promise.withResolvers();
  let reads = 0;
  const observe = (key, read) => {
    cache.setQueryData(key, old);
    const observer = new QueryObserver(cache, {
      queryKey: key, queryFn: read, retry: false, staleTime: 300_000,
    });
    const stop = observer.subscribe(() => {});
    t.after(stop);
    return observer;
  };
  observe(global, () => first.promise);
  const inSettings = observe(personal, () => ++reads === 1 ? first.promise : manual.promise);
  t.after(() => cache.clear());
  loadHook(cache, () => 'reader', async () => true).useAdoptDeviceTimezone();
  await settle();
  assert.equal(reads, 1);
  const refresh = inSettings.refetch();
  await settle();
  assert.equal(reads, 2);
  t.mock.timers.tick(15_000);
  await settle();
  assert.equal(cache.getQueryState(global).fetchStatus, 'idle');
  assert.equal(cache.getQueryState(personal).fetchStatus, 'fetching');
  manual.resolve(saved);
  assert.deepEqual((await refresh).data, saved);
  first.resolve(old);
  await settle();
  assert.deepEqual(cache.getQueryData(personal), saved);
});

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
  assert.equal(cache.getQueryState(['initial-reporting-zone', userId, 'home']).isInvalidated, false);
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
    await settle();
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
  loadHook(original, () => viewer, () => reply.promise, undefined, monitor).useAdoptDeviceTimezone();
  await settle();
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

// The network can close while the server is still finishing the write. A
// second device can also claim the same first-use choice between two reads.
for (const outcome of ['late commit', 'another device saved first', 'lost success then resume']) {
  test(`the mounted calendar follows the household after ${outcome}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const cache = new QueryClient();
    const key = ['profile'];
    let saved = 'UTC';
    let pending = true;
    let writes = 0;
    let reads = 0;
    const current = () => ({ id: 'first', household_id: 'home', timezone: saved });
    cache.setQueryData(key, current());
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: async () => { reads++; return current(); },
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); });

    const commit = () => {
      // The winning device is not necessarily this one.
      saved = outcome === 'another device saved first' ? 'America/New_York' : 'America/Los_Angeles';
      pending = false;
    };
    const hook = loadHook(cache, () => 'first', async () => {
      writes++;
      if (outcome !== 'late commit') commit();
      if (outcome === 'another device saved first') return false;
      throw new Error('Disconnected');
    }, () => ({ timezone: saved, initial_timezone_pending: pending }));
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.equal(writes, 1);
    if (outcome === 'late commit') {
      assert.equal(cache.getQueryData(key).timezone, 'UTC');
      commit();
    }
    if (outcome === 'lost success then resume') hook.useAdoptDeviceTimezone();
    for (let i = 0; i < 4; i++) {
      t.mock.timers.tick(3000);
      await settle();
    }
    assert.equal(cache.getQueryData(key).timezone, saved);
    assert.equal(tryToIsoDateInTimeZone(newYear, cache.getQueryData(key).timezone), '2026-12-31');
    assert.equal(writes, 1, 'a new visit must not resend an already committed choice');
    assert.ok(reads > 0 && reads <= 3);
  });
}

for (const zone of ['UTC', 'Europe/Paris']) {
  test(`a saved ${zone} choice makes no write or duplicate profile read on a normal launch`, async t => {
    const cache = new QueryClient();
    let writes = 0;
    let checks = 0;
    let reads = 0;
    const key = ['profile'];
    const first = Promise.withResolvers();
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: () => { reads++; return first.promise; },
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); });
    const hook = loadHook(cache, () => 'reader', () => { writes++; }, (household, signal) => {
      checks++;
      assert.equal(household, 'home');
      assert.equal(signal.aborted, false);
      return { timezone: zone, initial_timezone_pending: false };
    });
    hook.useAdoptDeviceTimezone();
    await settle();
    first.resolve({ id: 'reader', household_id: 'home', timezone: zone });
    await settle();
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.deepEqual({ writes, checks, reads }, { writes: 0, checks: 1, reads: 1 });
    assert.equal(cache.getQueryData(key).timezone, zone);
  });
}

for (const outcome of [
  'success', 'error', 'second key stalled', 'stale focus during replacement', 'during cancellation',
  'delayed status', 'delayed save', 'lost save',
]) {
  test(`a calendar check leaves the newer Overview request alone on ${outcome}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const cache = new QueryClient();
    const key = ['profile'];
    const check = ['initial-reporting-zone', 'reader', 'home'];
    const old = { id: 'reader', household_id: 'home', timezone: 'UTC' };
    const saving = outcome === 'delayed save' || outcome === 'lost save';
    const saved = { ...old, timezone: saving ? 'America/Los_Angeles' : 'Europe/Paris' };
    const reply = Promise.withResolvers();
    const first = Promise.withResolvers();
    const focus = Promise.withResolvers();
    const signals = [];
    let writes = 0;
    let checks = 0;
    cache.setQueryData(key, old);
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: ({ signal }) => {
        signals.push(signal);
        return [first.promise, focus.promise, saved][signals.length - 1];
      },
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); first.resolve(old); focus.resolve(saved); });
    const hook = loadHook(cache, () => 'reader', async () => {
      writes++;
      await reply.promise;
      if (outcome === 'lost save') throw new Error('Reply lost');
      return true;
    }, async () => {
      checks++;
      if (outcome === 'delayed status') await reply.promise;
      if (saving && !writes) return { timezone: old.timezone, initial_timezone_pending: true };
      return { timezone: saved.timezone, initial_timezone_pending: false };
    });
    const personal = ['profile', 'reader'];
    const stalled = Promise.withResolvers();
    const replacing = outcome === 'stale focus during replacement';
    const replacement = Promise.withResolvers();
    if (outcome === 'second key stalled' || replacing) {
      let calls = 0;
      const stopPersonal = new QueryObserver(cache, {
        queryKey: personal, retry: false,
        queryFn: () => ++calls === 1 ? stalled.promise : replacement.promise,
      }).subscribe(() => {});
      if (!replacing) replacement.resolve(saved);
      t.after(() => { stopPersonal(); stalled.resolve(old); replacement.resolve(saved); });
    }

    void observer.refetch();
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.equal(signals.length, 1);
    let returning;
    if (outcome === 'during cancellation') {
      const cancel = cache.cancelQueries.bind(cache);
      cache.cancelQueries = async (...args) => {
        await cancel(...args);
        cache.cancelQueries = cancel;
        returning = observer.refetch();
      };
      first.resolve(old);
    } else {
      returning = observer.refetch();
    }
    await settle();
    reply.resolve();
    await settle();
    const timedOut = outcome === 'second key stalled' || outcome === 'delayed status' || replacing;
    if (timedOut) {
      t.mock.timers.tick(15_000);
      await settle();
      if (outcome === 'second key stalled') assert.deepEqual(cache.getQueryData(personal), saved);
    }
    assert.equal(signals.length, 2, 'do not restart an independent focus read');
    assert.equal(signals[1].aborted, false);
    if (replacing) {
      focus.resolve(old);
      await returning;
      assert.equal(cache.getQueryState(personal).fetchStatus, 'fetching');
      replacement.resolve(saved);
      await settle();
      assert.deepEqual(cache.getQueryData(key), saved);
      assert.deepEqual(cache.getQueryData(personal), saved);
      assert.equal(cache.getQueryState(check).status, 'success');
      assert.deepEqual([checks, writes, signals.length], [1, 0, 3]);
      return;
    }
    assert.equal(cache.getQueryState(check).status, timedOut ? 'error' : 'pending');
    assert.equal(cache.getQueryState(key).fetchStatus, 'fetching');
    // Even a late first response cannot make this navigation lose its request.
    first.resolve(old);
    if (outcome === 'error') focus.reject(new Error('Connection lost'));
    else focus.resolve(saved);
    await returning;
    await settle();
    const retry = timedOut || outcome === 'error';
    assert.equal(cache.getQueryState(check).status, retry ? 'error' : 'success');
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.deepEqual(cache.getQueryData(key), saved);
    assert.equal(cache.getQueryState(check).status, 'success');
    assert.equal(writes, Number(saving));
    assert.equal(checks, 1 + Number(outcome === 'lost save') + Number(retry));
    assert.equal(signals.length, outcome === 'error' ? 3 : 2);
  });
}

for (const outcome of ['confirmed', 'lost', 'competing']) {
  test(`a first profile mounted during a ${outcome} save cannot hold the previous month`, async t => {
    const cache = new QueryClient();
    const key = ['profile', 'reader'];
    const reply = Promise.withResolvers();
    const first = Promise.withResolvers();
    const old = { id: 'reader', household_id: 'home', timezone: 'UTC' };
    const saved = { ...old, timezone: 'America/Los_Angeles' };
    let writes = 0;
    let reads = 0;
    const hook = loadHook(cache, () => 'reader', async () => {
      writes++;
      await reply.promise;
      if (outcome === 'lost') throw new Error('Disconnected');
      return outcome === 'confirmed';
    }, () => ({ timezone: writes ? saved.timezone : old.timezone, initial_timezone_pending: !writes }));
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.equal(writes, 1);
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: () => ++reads === 1 ? first.promise : saved,
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); first.resolve(old); });
    assert.equal(reads, 1);
    reply.resolve();
    await settle();
    assert.deepEqual(cache.getQueryData(key), saved, 'a post-save read must not depend on the initial reply');
    first.resolve(old);
    await settle();
    assert.equal(tryToIsoDateInTimeZone(newYear, cache.getQueryData(key).timezone), '2026-12-31');
    assert.deepEqual([writes, reads], [1, 2]);
  });

  test(`a late focus snapshot from before a ${outcome} save is reconciled without remounting`, async t => {
    const cache = new QueryClient();
    const key = ['profile'];
    const reply = Promise.withResolvers();
    const focus = Promise.withResolvers();
    const old = { id: 'reader', household_id: 'home', timezone: 'UTC' };
    const saved = { ...old, timezone: 'America/Los_Angeles' };
    const signals = [];
    let writes = 0;
    cache.setQueryData(key, old);
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: ({ signal }) => { signals.push(signal); return signals.length === 1 ? focus.promise : saved; },
    });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); focus.resolve(old); });
    loadHook(cache, () => 'reader', async () => {
      writes++;
      await reply.promise;
      if (outcome === 'lost') throw new Error('Disconnected');
      return outcome === 'confirmed';
    }, () => ({ timezone: writes ? saved.timezone : old.timezone, initial_timezone_pending: !writes }))
      .useAdoptDeviceTimezone();
    await settle();
    assert.equal(writes, 1);
    const returning = observer.refetch();
    await settle();
    reply.resolve();
    await settle();
    assert.equal(signals.length, 1);
    assert.equal(signals[0].aborted, false);
    focus.resolve(old);
    await returning;
    await settle();
    assert.deepEqual(cache.getQueryData(key), saved);
    assert.deepEqual([writes, signals.length], [1, 2]);
  });
}

for (const outcome of ['stale', 'current', 'stalled', 'reader changed']) {
  test(`a first profile started during a saved calendar check is ${outcome}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const cache = new QueryClient();
    const key = outcome === 'current' ? ['profile', 'reader'] : ['profile'];
    const check = ['initial-reporting-zone', 'reader', 'home'];
    const status = Promise.withResolvers();
    const first = Promise.withResolvers();
    const saved = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' };
    const old = { ...saved, timezone: 'UTC' };
    let reader = saved.id;
    let writes = 0;
    let checks = 0;
    const signals = [];
    const hook = loadHook(cache, () => reader, () => { writes++; }, () => {
      checks++;
      return status.promise;
    });
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.equal(checks, 1);
    const stop = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: ({ signal }) => {
        signals.push(signal);
        return signals.length === 1 ? first.promise : saved;
      },
    }).subscribe(() => {});
    t.after(() => { stop(); cache.clear(); first.resolve(old); });
    status.resolve({ timezone: saved.timezone, initial_timezone_pending: false });
    await settle();
    assert.equal(signals.length, 1);
    assert.equal(signals[0].aborted, false);
    if (outcome === 'reader changed') {
      assert.equal(cache.getQueryState(check).status, 'pending');
      reader = 'replacement';
    }
    if (outcome === 'stalled') {
      t.mock.timers.tick(15_000);
      await settle();
      assert.equal(signals[0].aborted, true);
    }
    first.resolve(outcome === 'current' ? saved : old);
    await settle();
    assert.equal(writes, 0);
    if (outcome === 'reader changed') {
      assert.equal(cache.getQueryState(check).status, 'error');
      assert.equal(signals.length, 1, 'the old check must not refetch for a replacement reader');
      return;
    }
    assert.equal(tryToIsoDateInTimeZone(newYear, cache.getQueryData(key).timezone), '2026-12-31');
    assert.equal(cache.getQueryState(check).status, 'success');
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.deepEqual([checks, writes, signals.length], [1, 0, outcome === 'current' ? 1 : 2]);
  });
}

test('a first profile snapshot from before another device saved is checked even when the choice is already final', async t => {
  const cache = new QueryClient();
  const key = ['profile'];
  const first = Promise.withResolvers();
  const profile = timezone => ({ id: 'reader', household_id: 'home', timezone });
  let writes = 0;
  let reads = 0;
  const observer = new QueryObserver(cache, {
    queryKey: key, retry: false,
    queryFn: async () => ++reads === 1 ? first.promise : profile('America/New_York'),
  });
  const stop = observer.subscribe(() => {});
  t.after(() => { stop(); cache.clear(); });
  loadHook(cache, () => 'reader', () => { writes++; }, () => ({
    timezone: 'America/New_York', initial_timezone_pending: false,
  })).useAdoptDeviceTimezone();
  await settle();
  first.resolve(profile('UTC'));
  await settle();
  assert.equal(writes, 0);
  assert.equal(reads, 2);
  assert.equal(cache.getQueryData(key).timezone, 'America/New_York');
});

test('a still-pending choice after the last check remains read-only on a later visit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cache = new QueryClient();
  t.after(() => cache.clear());
  const events = [];
  let pending = true;
  const key = ['profile'];
  cache.setQueryData(key, { id: 'reader', household_id: 'home', timezone: 'UTC' });
  const stop = new QueryObserver(cache, {
    queryKey: key, retry: false, staleTime: 300_000,
    queryFn: async () => ({ id: 'reader', household_id: 'home', timezone: pending ? 'UTC' : 'America/Los_Angeles' }),
  }).subscribe(() => {});
  t.after(stop);
  const hook = loadHook(cache, () => 'reader', async () => {
    events.push('write');
    throw new Error('Request dropped');
  }, () => {
    events.push('read');
    return { timezone: pending ? 'UTC' : 'America/Los_Angeles', initial_timezone_pending: pending };
  });
  hook.useAdoptDeviceTimezone();
  await settle();
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(10_000);
    await settle();
  }
  assert.deepEqual(events, ['read', 'write', 'read', 'read', 'read', 'read', 'read']);
  hook.useAdoptDeviceTimezone();
  await settle();
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(10_000);
    await settle();
  }
  assert.deepEqual(events.slice(7), ['read'], 'a later visit must not restart the full status loop');
  pending = false;
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.deepEqual(events.slice(7), ['read', 'read']);
  assert.equal(cache.getQueryData(key).timezone, 'America/Los_Angeles');
  assert.equal(events.filter(event => event === 'write').length, 1);
});

test('a transient status read failure still allows the next bounded check', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cache = new QueryClient();
  t.after(() => cache.clear());
  const key = ['profile'];
  const saved = { id: 'reader', household_id: 'home', timezone: 'Asia/Tokyo' };
  cache.setQueryData(key, { ...saved, timezone: 'UTC' });
  const stop = new QueryObserver(cache, {
    queryKey: key, staleTime: 300_000, retry: false, queryFn: async () => saved,
  }).subscribe(() => {});
  t.after(stop);
  let writes = 0;
  let reads = 0;
  const hook = loadHook(cache, () => 'reader', async () => {
    writes++;
    throw new Error('Lost');
  }, async () => {
    if (++reads === 2) throw new Error('Temporarily unavailable');
    return { timezone: reads === 1 ? 'UTC' : saved.timezone, initial_timezone_pending: reads === 1 };
  });
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.equal(cache.getQueryData(key).timezone, 'UTC');
  t.mock.timers.tick(350);
  await settle();
  assert.deepEqual(cache.getQueryData(key), saved);
  assert.deepEqual([writes, reads], [1, 3]);
});

for (const step of ['initial read', 'save', 'recheck', 'old profile']) {
  test(`a stalled ${step} cannot block checking the saved calendar on the same login`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const cache = new QueryClient();
    const profile = ['profile'];
    const pending = Promise.withResolvers();
    const saved = { id: 'reader', household_id: 'home', timezone: 'America/New_York' };
    let stale = step === 'old profile';
    let writes = 0;
    let reads = 0;
    let stuck;
    const observer = new QueryObserver(cache, {
      queryKey: profile, staleTime: 300_000, retry: false,
      queryFn: async () => {
        if (stale) {
          stale = false;
          return pending.promise;
        }
        return saved;
      },
    });
    if (!stale) cache.setQueryData(profile, { ...saved, timezone: 'UTC' });
    const stop = observer.subscribe(() => {});
    t.after(() => { stop(); cache.clear(); });
    const hook = loadHook(cache, () => 'reader', async (_client, _zone, signal) => {
      writes++;
      if (step === 'save') {
        stuck = signal;
        return pending.promise;
      }
      throw new Error('Interrupted');
    }, (_, signal) => {
      reads++;
      if ((step === 'initial read' && reads === 1) || (step === 'recheck' && reads === 2)) {
        stuck = signal;
        return pending.promise;
      }
      if (reads === 1 && step !== 'old profile') return { timezone: 'UTC', initial_timezone_pending: true };
      return { timezone: saved.timezone, initial_timezone_pending: false };
    });
    hook.useAdoptDeviceTimezone();
    await settle();
    t.mock.timers.tick(15_000);
    await settle();
    if (step !== 'old profile') assert.equal(stuck?.aborted, true);
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.deepEqual(cache.getQueryData(profile), saved);
    assert.equal(writes, Number(step === 'save' || step === 'recheck'));
    assert.equal(reads, step === 'old profile' ? 1 : step === 'recheck' ? 3 : 2);
    // Even an ignored abort can deliver a result later.
    pending.resolve(step === 'old profile' ? { ...saved, timezone: 'UTC' } : true);
    await settle();
    assert.deepEqual(cache.getQueryData(profile), saved);
  });
}

test('a real pause and resume before the first commit can recheck but cannot resend the zone', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cache = new QueryClient();
  const key = ['profile'];
  const monitor = createAccountAccessMonitor({
    initialCache: cache,
    read: async () => accountAccessFingerprint('reader', [
      { user_id: 'reader', household_id: 'home', role: 'owner' },
    ], []),
    replaceCache: () => new QueryClient(),
  });
  await monitor.activate();
  const reply = Promise.withResolvers();
  let saved = 'UTC';
  let writes = 0;
  let checks = 0;
  const profile = () => ({ id: 'reader', household_id: 'home', timezone: saved });
  cache.setQueryData(key, profile());
  const stop = new QueryObserver(cache, {
    queryKey: key, retry: false, staleTime: 300_000, queryFn: async () => profile(),
  }).subscribe(() => {});
  t.after(() => { stop(); monitor.pause(); cache.clear(); });
  const scope = {};
  const hook = loadHook(cache, () => 'reader', () => {
    writes++;
    return reply.promise;
  }, () => {
    checks++;
    return { timezone: saved, initial_timezone_pending: saved === 'UTC' };
  }, monitor, scope);
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.equal(writes, 1);
  monitor.pause();
  reply.reject(new Error('Interrupted'));
  await settle();
  assert.equal(checks, 1);
  await monitor.activate();
  assert.equal(monitor.getSnapshot().cache, cache);
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.ok(checks > 1);
  assert.equal(writes, 1);
  saved = 'America/Los_Angeles';
  t.mock.timers.tick(500);
  await settle();
  assert.deepEqual(cache.getQueryData(key), profile());
  assert.equal(writes, 1);
});

for (const change of ['reader', 'household', 'access paused', 'retired cache']) {
  test(`a delayed calendar recheck stops on a change of ${change}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const cache = new QueryClient();
    const other = new QueryClient();
    t.after(() => { cache.clear(); other.clear(); });
    let reader = 'first';
    let scope = 'first-home';
    let home = 'home';
    let active = cache;
    const monitor = {
      lastVerifiedHousehold: () => home,
      getSnapshot: () => ({ cache: active, status: scope ? 'ready' : 'checking' }),
      verifiedScope: () => scope,
    };
    const key = ['profile'];
    const replacement = { id: 'second', household_id: 'replacement', timezone: 'Asia/Tokyo' };
    let reads = 0;
    let posts = 0;
    const hook = loadHook(cache, () => reader, async () => {
      posts++;
      throw new Error('Lost');
    }, () => {
      reads++;
      return { timezone: 'UTC', initial_timezone_pending: true };
    }, monitor);
    hook.useAdoptDeviceTimezone();
    await settle();
    assert.deepEqual([posts, reads], [1, 2]);
    if (change === 'reader') reader = 'second';
    if (change === 'household') { scope = 'second-home'; home = 'replacement'; }
    if (change === 'access paused') scope = undefined;
    if (change === 'retired cache') { active = other; cache.clear(); }
    active.setQueryData(key, replacement);
    for (let i = 0; i < 5; i++) {
      t.mock.timers.tick(10_000);
      await settle();
    }
    assert.deepEqual([posts, reads], [1, 2]);
    assert.equal(active.getQueryState(key).isInvalidated, false);
    assert.deepEqual(active.getQueryData(key), replacement);
  });
}
