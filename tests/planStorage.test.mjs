import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { QueryClient, QueryObserver, onlineManager } from '@tanstack/query-core';
import { MAX_SECURE_CHUNK_BYTES, utf8ByteLength } from '../packages/core/src/domain/secureChunks.ts';

const moduleUrl = new URL('../apps/mintea/lib/planningStorage.ts', import.meta.url).href;
const workspaceUrl = new URL('../apps/mintea/lib/usePlanningWorkspace.ts', import.meta.url).href;
const helpers = new URL('../packages/core/src/domain/secureChunks.ts', import.meta.url).href;
const planning = new URL('../packages/core/src/domain/planning.ts', import.meta.url).href;
const native = {};
globalThis.minteaPlanDevice = native;
const workspaceModules = {
  '@tanstack/react-query': `export const onlineManager = { isOnline: () => device.online !== false };
    export const useMutation = ({ mutationFn }) => ({ mutateAsync: mutationFn });
    export const useQuery = (options) => {
      device.captureQuery?.(options);
      return { data: options.queryKey[0] === 'profile' ? device.profile : undefined,
        isSuccess: options.queryKey[0] === 'unread-savings-contributions' && device.verifiedReceipts };
    };
    export const useQueryClient = () => device.client;`,
  react: 'export const useCallback = null, useSyncExternalStore = null;',
  'expo-secure-store': `export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 1;
    export const getItemAsync = (key) => device.storage.read(key);
    export const setItemAsync = (key, value) => device.storage.write(key, value);
    export const deleteItemAsync = (key) => device.storage.remove(key);`,
  'react-native': 'export const Platform = { get OS() { return device.platform; } };',
  '@mintea/core': `export { isPlanningAmount, readCashFlowScenarios } from ${JSON.stringify(planning)};
    export const acknowledgeSavingsContribution = null, checkSavingsContribution = null, deleteSyncedSavingsGoal = null,
    fetchProfile = null, fetchSyncedSavingsGoals = null, fetchReviewedSavingsContributions = (...args) => device.history(...args),
    isSavingsSyncUnavailable = null, listUnreadSavingsContributions = null, recordReviewedSavingsContribution = null, saveSyncedSavingsGoal = null,
    reverseReviewedSavingsContribution = (...args) => device.reverse(...args),
    isValidIsoDate = () => true, queryKeys = { profile: ['profile'] }, syncedSavingsGoalsKey = () => ['synced'];`,
  './auth': 'export const useAuth = () => ({ session: { user: { id: device.profile.id } } });',
  './householdCalendar': 'export const useHouseholdCalendar = () => device.calendar ?? null, useRequireHouseholdCalendar = () => () => {};',
};
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === workspaceUrl) {
    if (specifier === './requestDeadline') return nextResolve('./requestDeadline.ts', context);
    if (specifier === './planningStorage') return nextResolve('./planningStorage.ts', context);
    if (Object.hasOwn(workspaceModules, specifier)) {
      const code = 'const device = globalThis.minteaPlanDevice;\n' + workspaceModules[specifier];
      return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
    }
  }
  return nextResolve(context.parentURL === moduleUrl && specifier === '@mintea/core' ? helpers : specifier, context);
} });
const { readDevicePlanningValue, removeDevicePlanningValue, writeDevicePlanningValue } = await import(moduleUrl);
const { preparePlanningForFamilyJoin, removeDevicePlans, usePlanningWorkspace } = await import(workspaceUrl);
hook.deregister();
delete globalThis.minteaPlanDevice;

const key = 'mintea.plans.personal';
const fixture = (fill) => JSON.stringify({ scenarios: [fill.repeat(1_800)], goals: ['local'] });

function memory() {
  const data = new Map();
  return {
    data,
    read: async (key) => data.get(key) ?? null,
    write: async (key, value) => {
      assert.ok(utf8ByteLength(value) <= MAX_SECURE_CHUNK_BYTES);
      data.set(key, value);
    },
    remove: async (key) => { data.delete(key); },
  };
}

test('large native planning values preserve multibyte text, read prior raw values, and clean up after replacement', async () => {
  const store = memory();
  const large = fixture('語');
  const small = '{"goals":[],"scenario":null,"remember":true}';
  store.data.set(key, small);
  assert.equal(await readDevicePlanningValue(store, key), small);
  await writeDevicePlanningValue(store, key, large);
  assert.equal(await readDevicePlanningValue(store, key), large);
  assert.ok(store.data.size > 1);
  await writeDevicePlanningValue(store, key, small);
  assert.equal(await readDevicePlanningValue(store, key), small);
  assert.equal(store.data.size, 1);
});

test('a failed chunk or manifest write leaves the previous saved catalog readable', async () => {
  const store = memory();
  const previous = fixture('🙂');
  const changed = fixture('冬');
  await writeDevicePlanningValue(store, key, previous);
  for (const failingKey of [`${key}.b.chunk.1`, key]) {
    const interrupted = { ...store, write: async (key, value) => {
      if (key === failingKey) throw new Error('interrupted');
      await store.write(key, value);
    } };
    await assert.rejects(writeDevicePlanningValue(interrupted, key, changed), /interrupted/);
    assert.equal(await readDevicePlanningValue(store, key), previous);
  }
  await writeDevicePlanningValue(store, key, changed);
  assert.equal(await readDevicePlanningValue(store, key), changed);
  assert.ok([...store.data.keys()].every((entry) => !entry.includes('.a.chunk.')));
  store.data.set(`${key}.a.chunk.7`, 'inactive fragment');
  await removeDevicePlanningValue(store, key);
  assert.equal(await readDevicePlanningValue(store, key), null);
  assert.equal(store.data.size, 0);
});

test('a first device-plan read runs offline with a verified calendar while synced goals wait for connection', async (t) => {
  const userId = 'offline-planner';
  const goal = { id: 'goal', name: 'Emergency savings', targetCents: 100_000, savedCents: 500, monthlyCents: 200, targetDate: null };
  const store = memory();
  const workspace = { goals: [goal], scenarios: [], remember: true };
  store.data.set('mintea.plans.v2.' + userId, JSON.stringify(workspace));
  native.platform = 'ios';
  native.storage = store;
  native.profile = { id: userId, household_id: 'household' };
  native.calendar = { ready: true, profile: { data: native.profile, isSuccess: true } };
  const queries = new Map();
  native.captureQuery = (options) => queries.set(options.queryKey[0], options);
  const wasOnline = onlineManager.isOnline();
  const client = new QueryClient();
  onlineManager.setOnline(false);
  t.after(() => {
    client.clear();
    onlineManager.setOnline(wasOnline);
    delete native.calendar;
    delete native.captureQuery;
  });

  usePlanningWorkspace();
  const local = new QueryObserver(client, queries.get('personal-plans'));
  const synced = new QueryObserver(client, queries.get('synced'));
  const stopLocal = local.subscribe(() => {});
  const stopSynced = synced.subscribe(() => {});
  try {
    await new Promise(setImmediate);
    assert.deepEqual(local.getCurrentResult().data, workspace);
    assert.equal(synced.getCurrentResult().fetchStatus, 'paused');
  } finally {
    stopLocal();
    stopSynced();
  }

  native.calendar.ready = false;
  usePlanningWorkspace();
  assert.equal(queries.get('personal-plans').enabled, false);
});

test('the repeat check reads a verified goal revision and drops old entries without saving amounts locally', async (t) => {
  native.platform = 'web';
  native.profile = { id: 'current', household_id: 'household' };
  native.calendar = { ready: true, profile: { data: native.profile, isSuccess: true } };
  t.after(() => { delete native.calendar; delete native.history; });
  const { recentContributions } = usePlanningWorkspace().sync;
  const entry = { id: 'one', goal_id: 'goal', amount_cents: 1250, created_at: new Date().toISOString() };
  const older = { ...entry, id: 'two', created_at: new Date(Date.now() - 86401000).toISOString() };
  const controller = new AbortController();
  let reads = 0;
  native.history = async (_client, scope, goal, signal) => {
    reads++;
    assert.deepEqual(scope, { userId: 'current', householdId: 'household' });
    assert.deepEqual(goal, { id: 'goal', revision: 3 });
    assert.equal(signal.aborted, false);
    return [entry, older];
  };
  assert.deepEqual(await recentContributions('goal', 3, controller.signal), [entry]);
  controller.abort();
  await assert.rejects(recentContributions('goal', 3, controller.signal), /Couldn’t check/);
  assert.equal(reads, 1);
  native.calendar.profile.data = { id: 'another', household_id: 'household' };
  await assert.rejects(usePlanningWorkspace().sync.recentContributions('goal', 3, new AbortController().signal),
    /Verify your savings workspace/);
  assert.equal(reads, 1);
});

test('a contribution correction needs the same owner, current balance, verified receipts and a live connection', async (t) => {
  native.platform = 'web';
  native.profile = { id: 'person', household_id: 'home' };
  native.calendar = { ready: true, profile: { data: native.profile, isSuccess: true } };
  native.client = new QueryClient();
  native.verifiedReceipts = true;
  t.after(() => {
    native.client.clear();
    for (const key of ['client', 'calendar', 'verifiedReceipts', 'reverse', 'online']) delete native[key];
  });
  const writes = [];
  native.reverse = async (_client, goal, entry, signal) => {
    assert.equal(signal.aborted, false);
    writes.push({ goal, entry });
    return true;
  };
  const request = { kind: 'reverse-contribution', id: 'goal', revision: 3, contributionId: 'addition', cents: 225 };
  const mutate = () => usePlanningWorkspace({ reviewContributions: true }).sync.mutate(request);
  const set = (overrides = {}) => native.client.setQueryData(['synced'], [
    { id: 'goal', revision: 3, savedCents: 525, ...overrides },
  ]);
  await assert.rejects(mutate(), { code: '40001' });
  for (const change of [{ revision: 4 }, { id: 'another' }, { funding: {} }, { savedCents: 200 }]) {
    set(change);
    await assert.rejects(mutate(), { code: '40001' });
  }
  set();
  native.verifiedReceipts = false;
  await assert.rejects(mutate(), { code: '40001' });
  native.verifiedReceipts = true;
  native.online = false;
  await assert.rejects(mutate(), /Connect/);
  native.online = true;
  native.calendar.profile.data = { ...native.profile, id: 'other' };
  await assert.rejects(mutate(), /workspace/);
  assert.equal(writes.length, 0);
  native.calendar.profile.data = native.profile;
  await mutate();
  assert.deepEqual(writes, [{ goal: { householdId: 'home', id: 'goal', revision: 3 }, entry: { id: 'addition', amount_cents: 225 } }]);
});

test('deleting an account clears plans even when a legacy copy was being loaded', async () => {
  const store = memory();
  const legacyKey = 'mintea.plans.v1.deleting-legacy.household';
  const privateGoal = { id: 'goal', name: 'Private savings goal', targetCents: 100_000, savedCents: 500, monthlyCents: 200, targetDate: null };
  const legacy = JSON.stringify({ goals: [privateGoal], scenario: null, remember: true });
  store.data.set(legacyKey, legacy);
  const readStarted = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  native.platform = 'ios';
  native.storage = { ...store, async read(key) {
    const value = await store.read(key);
    if (key === legacyKey) {
      readStarted.resolve();
      await releaseRead.promise;
    }
    return value;
  } };
  const preparing = preparePlanningForFamilyJoin({ getQueryData: () => undefined }, 'deleting-legacy', 'household');
  await readStarted.promise;
  const deleting = removeDevicePlans('deleting-legacy', 'household');
  await new Promise(setImmediate);
  releaseRead.resolve();
  await Promise.all([preparing, deleting]);
  assert.equal(store.data.size, 0);
});

test('account cleanup cannot finish ahead of an interrupted remembered plan save', async () => {
  const store = memory();
  const userId = 'deleting-current';
  const storageKey = 'mintea.plans.v2.' + userId;
  const writeStarted = Promise.withResolvers();
  const releaseWrite = Promise.withResolvers();
  native.platform = 'android';
  native.storage = { ...store, async write(key, value) {
    if (key.startsWith(storageKey + '.')) {
      writeStarted.resolve();
      await releaseWrite.promise;
    }
    await store.write(key, value);
  } };
  native.profile = { id: userId, household_id: 'household' };
  native.client = {
    getQueryData: () => ({ goals: [], scenarios: [], remember: false }),
    setQueryData() {},
  };
  const workspace = usePlanningWorkspace();
  const scenarios = Array.from({ length: 5 }, (_, index) => ({
    id: 'plan-' + index, name: '茶'.repeat(38) + index,
    assumptions: {
      incomeCents: 300_000, spendingCents: 250_000, incomeChangeCents: 1_200,
      spendingChangeCents: -5_000, oneTimeCostCents: 80_000, oneTimeMonth: 5, months: 12,
    },
  }));
  const saving = workspace.update((previous) => ({
    ...previous, remember: true, scenarios,
  }));
  await writeStarted.promise;
  const deleting = removeDevicePlans(userId, 'household');
  const resumeOldSave = workspace.update((previous) => ({ ...previous, remember: true }));
  const rejected = assert.rejects(resumeOldSave, /account was deleted/);
  native.profile = { id: 'next-reader', household_id: 'other-household' };
  const nextReader = usePlanningWorkspace();
  await nextReader.update((previous) => ({ ...previous, remember: true }));
  await new Promise(setImmediate);
  releaseWrite.resolve();
  await Promise.all([saving, deleting, rejected]);
  assert.deepEqual([...store.data.keys()], ['mintea.plans.v2.next-reader']);
});
