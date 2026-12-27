import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { QueryClient, QueryObserver, onlineManager } from '@tanstack/query-core';
import { MAX_SECURE_CHUNK_BYTES, utf8ByteLength } from '../packages/core/src/domain/secureChunks.ts';

const moduleUrl = new URL('../apps/mintea/lib/planningStorage.ts', import.meta.url).href;
const workspaceUrl = new URL('../apps/mintea/lib/usePlanningWorkspace.ts', import.meta.url).href;
const editorUrl = new URL('../apps/mintea/lib/useSyncedGoalEditor.ts', import.meta.url).href;
const helpers = new URL('../packages/core/src/domain/secureChunks.ts', import.meta.url).href;
const planning = new URL('../packages/core/src/domain/planning.ts', import.meta.url).href;
const native = { sessionScope: {} };
globalThis.minteaPlanDevice = native;
const workspaceModules = {
  '@tanstack/react-query': `export const onlineManager = { isOnline: () => device.online !== false };
    export const useMutation = ({ mutationFn }) => ({ mutateAsync: mutationFn });
    export const useQuery = (options) => {
      device.captureQuery?.(options);
      return { data: options.queryKey[0] === 'profile' ? device.profile
          : options.queryKey[0] === 'budget-device-goals' ? device.client?.getQueryData(options.queryKey) : undefined,
        isSuccess: options.queryKey[0] === 'unread-savings-contributions' && device.verifiedReceipts };
    };
    export const useQueryClient = () => device.client;`,
  react: 'export const useCallback = (callback) => callback, useSyncExternalStore = (_subscribe, read) => read();',
  'expo-secure-store': `export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 1;
    export const getItemAsync = (key) => device.storage.read(key);
    export const setItemAsync = (key, value) => device.storage.write(key, value);
    export const deleteItemAsync = (key) => device.storage.remove(key);`,
  'react-native': 'export const Platform = { get OS() { return device.platform; } };',
  '@mintea/core': `export { isPlanningAmount, readCashFlowScenarios, RECENT_SAVINGS_CONTRIBUTION_MS } from ${JSON.stringify(planning)};
    export const acknowledgeSavingsContribution = null, checkSavingsContribution = null,
    fetchProfile = null, fetchSyncedSavingsGoals = null, fetchReviewedSavingsContributions = (...args) => device.history(...args),
    isSavingsSyncUnavailable = null, listUnreadSavingsContributions = null, recordReviewedSavingsContribution = null,
    verifySavingsGoalWorkspace = (...args) => device.verifyGoalScope(...args),
    checkSyncedSavingsGoal = (...args) => device.checkGoal(...args),
    saveSyncedSavingsGoal = (...args) => device.saveGoal(...args),
    deleteSyncedSavingsGoal = (...args) => device.deleteGoal(...args),
    reverseReviewedSavingsContribution = (...args) => device.reverse(...args),
    isValidIsoDate = () => true, queryKeys = { profile: ['profile'] }, syncedSavingsGoalsKey = () => ['synced'];`,
  './auth': `export const useAuth = () => {
    const sessionScope = device.sessionScope;
    return { session: { user: { id: device.profile.id } }, sessionScope,
      isCurrentSession: () => sessionScope === device.sessionScope };
  };`,
  './accountAccessBoundary': 'export const useAccountAccess = () => device.access ?? null;',
  './householdCalendar': 'export const useHouseholdCalendar = () => device.calendar ?? null, useRequireHouseholdCalendar = () => () => {};',
};
const moduleHooks = { resolve(specifier, context, nextResolve) {
  if (context.parentURL?.split('?')[0] === workspaceUrl || context.parentURL === editorUrl) {
    if (specifier === './requestDeadline') return nextResolve('./requestDeadline.ts', context);
    if (specifier === './planningStorage') return nextResolve('./planningStorage.ts', context);
    if (specifier === './useSyncedGoalEditor') return nextResolve('./useSyncedGoalEditor.ts', context);
    if (Object.hasOwn(workspaceModules, specifier)) {
      const code = 'const device = globalThis.minteaPlanDevice;\n' + workspaceModules[specifier];
      return { url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true };
    }
  }
  return nextResolve(context.parentURL === moduleUrl && specifier === '@mintea/core' ? helpers : specifier, context);
} };
const hook = registerHooks(moduleHooks);
const { readDevicePlanningValue, removeDevicePlanningValue, writeDevicePlanningValue } = await import(moduleUrl);
const { beginDevicePlanRemoval, clearUnconfirmedDeviceRemoval, finishDevicePlanRemoval, getUnconfirmedDeviceRemovalGeneration,
  hasUnconfirmedDeviceRemoval, preparePlanningForFamilyJoin, rememberDevicePlanCleanup, removeDevicePlans, restoreDevicePlanPause,
  useBudgetDeviceGoals, usePlanningWorkspace } = await import(workspaceUrl);
hook.deregister();
delete globalThis.minteaPlanDevice;

let workspaceBoot = 0;
async function restartPlanModule() {
  globalThis.minteaPlanDevice = native;
  const hook = registerHooks(moduleHooks);
  try {
    return await import(`${workspaceUrl}?boot=${++workspaceBoot}`);
  } finally {
    hook.deregister();
    delete globalThis.minteaPlanDevice;
  }
}

const key = 'mintea.plans.personal';
const fixture = (fill) => JSON.stringify({ scenarios: [fill.repeat(1_800)], goals: ['local'] });

const goalDraft = {
  id: 'goal-original-request', name: 'Emergency fund', targetCents: 10_000, savedCents: 500,
  monthlyCents: 1_000, targetDate: null,
};

function syncedEditor(t) {
  const verify = [];
  const refresh = [];
  const client = new QueryClient();
  Object.assign(native, {
    client, platform: 'web', profile: { id: 'goal-owner', household_id: 'goal-household' }, sessionScope: {},
    verifyGoalScope: async (_client, scope, signal) => {
      assert.equal(signal.aborted, false);
      verify.push(scope);
    },
  });
  native.calendar = { ready: true, profile: { data: native.profile, isSuccess: true } };
  client.invalidateQueries = (filter, options) => {
    refresh.push([filter.queryKey[0], options]);
    return Promise.resolve();
  };
  t.after(() => {
    client.clear();
    for (const key of ['client', 'calendar', 'verifyGoalScope', 'checkGoal', 'saveGoal', 'deleteGoal', 'access']) delete native[key];
  });
  return { use: () => usePlanningWorkspace().sync, client, verify, refresh };
}

test('a stalled goal creation requires a fresh read and retries only the original request and values', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { use, verify, refresh } = syncedEditor(t);
  const saving = Promise.withResolvers();
  const late = Promise.withResolvers();
  const changes = [];
  native.saveGoal = async (_client, draft, signal, scope) => {
    changes.push({ draft, signal, scope });
    if (changes.length === 1) {
      saving.resolve();
      await late.promise;
    }
  };
  const goal = { ...goalDraft };
  const submission = use().mutate({ kind: 'save', goal });
  const timedOut = assert.rejects(submission, /Check goal status/);
  await saving.promise;
  await assert.rejects(use().mutate({ kind: 'save', goal }), /Check goal status/);
  t.mock.timers.tick(15_000);
  await timedOut;
  assert.equal(changes[0].signal.aborted, true);
  assert.equal(use().goalEditor.pending.phase, 'uncertain');
  assert.equal(await use().goalEditor.retry(), false);
  assert.deepEqual(refresh, []);

  const reads = [];
  native.checkGoal = async (_client, scope, identity) => {
    reads.push({ scope, identity });
    return null;
  };
  assert.equal(await use().goalEditor.check(), false);
  assert.equal(use().goalEditor.pending.phase, 'retry');
  const checked = use().goalEditor;
  assert.equal(checked.stopRetrying(), true);
  assert.equal(use().goalEditor.pending.phase, 'uncertain');
  assert.deepEqual(use().goalEditor.pending.change.goal, goalDraft);
  assert.equal(await checked.retry(), false);
  await assert.rejects(use().mutate({ kind: 'save', goal: { ...goal, id: 'another-request' } }), /Check goal status/);
  goal.name = 'Different submission';
  assert.equal(await use().goalEditor.check(), false);
  assert.equal(await use().goalEditor.retry(), true);
  assert.deepEqual(changes.map(({ draft }) => draft), [goalDraft, goalDraft]);
  const scope = { userId: 'goal-owner', householdId: 'goal-household' };
  const originalRead = { scope, identity: { id: goalDraft.id, created: true } };
  assert.deepEqual(reads, [originalRead, originalRead]);
  assert.deepEqual(verify, [scope, scope, scope, scope, scope, scope]);
  late.resolve();
  assert.equal(use().goalEditor.pending, undefined);
  assert.equal(use().goalEditor.notice, 'Goal created.');
});

test('stopping a checked edit or removal releases it without replaying a write', async (t) => {
  const { use } = syncedEditor(t);
  const edited = { ...goalDraft, id: 'saved-goal', revision: 3 };
  const changes = [{ kind: 'save', goal: edited }, { kind: 'remove', id: edited.id, revision: edited.revision }];
  let writes = 0;
  native.saveGoal = native.deleteGoal = async () => { writes++; throw new Error('Response lost'); };
  native.checkGoal = async () => ({ ...edited, name: 'Previous goal' });

  for (const change of changes) {
    await assert.rejects(use().mutate(change), /Check goal status/);
    assert.equal(use().goalEditor.stopRetrying(), false);
    assert.equal(await use().goalEditor.check(), false);
    const olderReview = use().goalEditor;
    assert.equal(await olderReview.check(), false);
    assert.equal(olderReview.stopRetrying(), false);
    assert.equal(await olderReview.retry(), false);
    const checked = use().goalEditor;
    const sessionScope = native.sessionScope;
    native.sessionScope = {};
    assert.equal(checked.stopRetrying(), false);
    assert.equal(use().goalEditor.pending, undefined);
    native.sessionScope = sessionScope;
    assert.equal(use().goalEditor.pending.phase, 'retry');
    assert.equal(checked.stopRetrying(), true);
    assert.equal(use().goalEditor.pending, undefined);
    assert.match(use().goalEditor.notice, /earlier request could still finish/);
    assert.equal(await checked.retry(), false);
  }
  assert.equal(writes, changes.length);
});

test('a lost edit or removal response can be confirmed without replaying its write', async (t) => {
  const { use } = syncedEditor(t);
  const lost = async () => { throw new Error('Response lost'); };
  const edited = { ...goalDraft, id: 'saved-goal', revision: 3 };
  let writes = 0;
  native.saveGoal = native.deleteGoal = () => { writes++; return lost(); };
  await assert.rejects(use().mutate({ kind: 'save', goal: edited }), /Check goal status/);
  native.checkGoal = async (_client, _scope, identity) => {
    assert.deepEqual(identity, { id: 'saved-goal', created: false });
    return { ...edited, revision: 4 };
  };
  assert.equal(await use().goalEditor.check(), true);
  assert.equal(use().goalEditor.notice, 'The goal has the values you reviewed.');
  await assert.rejects(use().mutate({ kind: 'remove', id: edited.id, revision: 4 }), /Check goal status/);
  native.checkGoal = async () => null;
  assert.equal(await use().goalEditor.check(), true);
  assert.equal(use().goalEditor.notice, 'This goal is no longer in your workspace.');
  assert.equal(writes, 2);
});

test('an acknowledged goal change stays successful while refreshing stalls and then fails', async (t) => {
  const { use, client } = syncedEditor(t);
  const refresh = Promise.withResolvers();
  client.invalidateQueries = ({ queryKey }) => queryKey[0] === 'synced' ? refresh.promise : Promise.resolve();
  native.deleteGoal = async () => {};
  await use().mutate({ kind: 'remove', id: 'saved-goal', revision: 4 });
  assert.equal(use().goalEditor.pending, undefined);
  assert.equal(use().goalEditor.notice, 'Goal removed.');
  refresh.reject(new Error('Could not reload'));
  await new Promise(setImmediate);
  assert.match(use().goalEditor.notice, /Goal removed.*Couldn’t refresh/);
});

test('a stalled removal status check keeps the original review and ignores a late result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { use } = syncedEditor(t);
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  const removed = { kind: 'remove', id: 'saved-goal', revision: 3 };
  const deletes = [];
  native.deleteGoal = async (_client, id, revision, signal, scope) => {
    assert.equal(signal.aborted, false);
    assert.deepEqual(scope, { userId: 'goal-owner', householdId: 'goal-household' });
    deletes.push({ id, revision });
    if (deletes.length === 1) throw new Error('Lost removal reply');
  };
  await assert.rejects(use().mutate(removed), /Check goal status/);
  native.checkGoal = async (_client, _scope, _identity, signal) => {
    started.resolve(signal);
    return late.promise;
  };
  const checking = use().goalEditor.check();
  const signal = await started.promise;
  t.mock.timers.tick(15_000);
  assert.equal(await checking, false);
  assert.equal(signal.aborted, true);
  assert.equal(use().goalEditor.pending.phase, 'uncertain');
  late.resolve(null);
  assert.equal(await use().goalEditor.retry(), false);

  native.checkGoal = async () => ({ id: 'saved-goal', revision: 3 });
  assert.equal(await use().goalEditor.check(), false);
  assert.equal(use().goalEditor.pending.phase, 'retry');
  assert.equal(await use().goalEditor.retry(), true);
  assert.deepEqual(deletes, [{ id: 'saved-goal', revision: 3 }, { id: 'saved-goal', revision: 3 }]);
});

test('a definitive goal rejection permits correcting the draft', async (t) => {
  const { use } = syncedEditor(t);
  native.saveGoal = async () => { throw Object.assign(new Error('Invalid goal'), { code: '22023' }); };
  await assert.rejects(use().mutate({ kind: 'save', goal: goalDraft }), /declined this goal change/);
  assert.equal(use().goalEditor.pending, undefined);
  native.saveGoal = async () => {};
  await use().mutate({ kind: 'save', goal: { ...goalDraft, name: 'Corrected goal' } });
  assert.equal(use().goalEditor.notice, 'Goal created.');
});

test('a settled transfer return check gives definite removal guidance without an uncertain write', async (t) => {
  const { use } = syncedEditor(t);
  const removal = { kind: 'remove', id: 'saved-goal', revision: 3 };
  native.deleteGoal = async () => { throw Object.assign(new Error('Scheduled provider return check'), { code: 'MT423' }); };
  await assert.rejects(use().mutate(removal), /return checks.*Revoke.*try removing the goal/i);
  assert.equal(use().goalEditor.pending, undefined);
  native.deleteGoal = async () => {};
  await use().mutate(removal);
  assert.equal(use().goalEditor.notice, 'Goal removed.');
});

test('a new session, household or access cache cannot accept an old goal response', async (t) => {
  const { use } = syncedEditor(t);
  const writing = Promise.withResolvers();
  const reply = Promise.withResolvers();
  let revision = 1;
  const monitor = { getSnapshot: () => ({ status: 'ready', revision, cache: native.client }) };
  native.access = { managed: true, monitor };
  native.saveGoal = async () => { writing.resolve(); return reply.promise; };
  const failed = assert.rejects(use().mutate({ kind: 'save', goal: goalDraft }), /Check goal status/);
  await writing.promise;
  revision++;
  reply.resolve();
  await failed;
  assert.equal(use().goalEditor.pending.phase, 'uncertain');
  assert.equal(use().goalEditor.notice, undefined);
  native.profile = { ...native.profile, household_id: 'other-household' };
  native.calendar.profile.data = native.profile;
  assert.equal(use().goalEditor.pending, undefined);
  native.profile = { ...native.profile, household_id: 'goal-household' };
  native.calendar.profile.data = native.profile;
  assert.equal(use().goalEditor.pending.phase, 'uncertain');
  native.sessionScope = {};
  assert.equal(use().goalEditor.pending, undefined);
});

test('a change of login during workspace verification stops a goal write before dispatch', async (t) => {
  const { use } = syncedEditor(t);
  const checking = Promise.withResolvers();
  const workspace = Promise.withResolvers();
  let writes = 0;
  native.verifyGoalScope = async () => { checking.resolve(); return workspace.promise; };
  native.saveGoal = async () => { writes++; };
  const failed = assert.rejects(use().mutate({ kind: 'save', goal: goalDraft }), /verify your savings workspace/);
  await checking.promise;
  native.sessionScope = {};
  workspace.resolve();
  await failed;
  assert.equal(writes, 0);
  assert.equal(use().goalEditor.pending, undefined);
});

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
  const request = { kind: 'reverse-contribution', id: 'goal', revision: 3, contributionId: 'addition', cents: 225, dueOn: '2026-12-18' };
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
  assert.deepEqual(writes, [{ goal: { householdId: 'home', id: 'goal', revision: 3 },
    entry: { id: 'addition', amount_cents: 225, dueOn: '2026-12-18' } }]);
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

test('a remembered deletion scope clears only that reader’s legacy plans during an Auth-only resume', async () => {
  const store = memory();
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const legacyKey = 'mintea.plans.v1.auth-only-reader.' + household;
  const unrelatedKey = 'mintea.plans.v1.other-reader.' + household;
  store.data.set(legacyKey, 'legacy plan');
  store.data.set(unrelatedKey, 'another reader’s legacy plan');
  store.data.set('mintea.plans.v2.auth-only-reader', 'current plan');
  native.platform = 'ios';
  native.storage = store;

  await rememberDevicePlanCleanup('auth-only-reader', household);
  assert.equal(store.data.get(legacyKey), 'legacy plan');
  await removeDevicePlans('auth-only-reader');
  assert.deepEqual([...store.data], [[unrelatedKey, 'another reader’s legacy plan']]);
});

test('a stalled cleanup marker write releases deletion and cannot leave a late marker', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = memory();
  const reader = 'stalling-cleanup-writer';
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const marker = 'mintea.plans.cleanup.' + reader;
  const current = 'mintea.plans.v2.' + reader;
  const legacy = 'mintea.plans.v1.' + reader + '.' + household;
  const nextReader = 'mintea.plans.v2.new-cleanup-reader';
  const writeStarted = Promise.withResolvers();
  const releaseWrite = Promise.withResolvers();
  store.data.set(current, 'current plan');
  store.data.set(legacy, 'legacy plan');
  store.data.set(nextReader, 'another reader’s new plan');
  native.platform = 'ios';
  native.storage = { ...store, async write(key, value) {
    if (key === marker) {
      writeStarted.resolve();
      await releaseWrite.promise;
    }
    await store.write(key, value);
  } };

  const saving = rememberDevicePlanCleanup(reader, household).catch((error) => error);
  await writeStarted.promise;
  const cleanup = removeDevicePlans(reader, household);
  t.mock.timers.tick(3_000);
  const timedOut = await Promise.race([saving, new Promise((resolve) => setImmediate(resolve, 'still pending'))]);
  assert.match(timedOut?.message ?? timedOut, /Could not save the cleanup details/);
  await cleanup;
  assert.deepEqual([...store.data.keys()], [nextReader]);

  releaseWrite.resolve();
  await new Promise(setImmediate);
  assert.deepEqual([...store.data.keys()], [nextReader]);
});

test('a late marker remains available until deletion is confirmed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = memory();
  const reader = 'late-marker-before-deletion';
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const marker = 'mintea.plans.cleanup.' + reader;
  const legacy = 'mintea.plans.v1.' + reader + '.' + household;
  const writeStarted = Promise.withResolvers();
  const releaseWrite = Promise.withResolvers();
  store.data.set(legacy, 'legacy plan');
  native.platform = 'ios';
  native.storage = { ...store, async write(key, value) {
    writeStarted.resolve();
    await releaseWrite.promise;
    await store.write(key, value);
  } };

  const timedOut = assert.rejects(rememberDevicePlanCleanup(reader, household), /Could not save the cleanup details/);
  await writeStarted.promise;
  t.mock.timers.tick(3_000);
  await timedOut;

  releaseWrite.resolve();
  await new Promise(setImmediate);
  assert.deepEqual([...store.data], [[legacy, 'legacy plan'], [marker, household]]);
  await removeDevicePlans(reader);
  assert.equal(store.data.size, 0);
});

test('an unreadable cleanup marker still allows known plans to be removed and remaining cleanup to be retried', async () => {
  const store = memory();
  const prior = 'f7778205-f00e-4750-9abe-851b70ffa7f0';
  const reader = 'cleanup-test';
  const marker = 'mintea.plans.cleanup.' + reader;
  const oldPlan = 'mintea.plans.v1.' + reader + '.' + prior;
  native.platform = 'android';
  native.storage = store;
  await rememberDevicePlanCleanup(reader, prior);
  store.data.set(oldPlan, 'older');
  store.data.set('mintea.plans.v1.' + reader + '.current', 'legacy');
  store.data.set('mintea.plans.v2.' + reader, 'current');
  native.storage = { ...store, read: async (key) => {
    if (key === marker) throw new Error('Temporarily unavailable');
    return store.read(key);
  } };
  await assert.rejects(removeDevicePlans(reader, 'current'), /Temporarily unavailable/);
  assert.deepEqual([...store.data], [[marker, prior], [oldPlan, 'older']]);
  native.storage = store;
  await removeDevicePlans(reader);
  assert.equal(store.data.size, 0);
});

test('a stalled cleanup marker read cannot block known keys or a cleanup retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = memory();
  const prior = 'f7778205-f00e-4750-9abe-851b70ffa7f0';
  const reader = 'stalling-cleanup-reader';
  const marker = 'mintea.plans.cleanup.' + reader;
  const oldPlan = 'mintea.plans.v1.' + reader + '.' + prior;
  native.platform = 'android';
  native.storage = store;
  await rememberDevicePlanCleanup(reader, prior);
  store.data.set(oldPlan, 'older');
  store.data.set('mintea.plans.v1.' + reader + '.current', 'legacy');
  store.data.set('mintea.plans.v2.' + reader, 'current');
  const readStarted = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  native.storage = { ...store, async read(key) {
    if (key === marker) {
      readStarted.resolve();
      await releaseRead.promise;
      return prior;
    }
    return store.read(key);
  } };

  const removing = removeDevicePlans(reader, 'current').catch((error) => error);
  await readStarted.promise;
  await new Promise(setImmediate);
  assert.deepEqual([...store.data], [[marker, prior], [oldPlan, 'older']]);
  t.mock.timers.tick(10_000);
  const timedOut = await Promise.race([removing, new Promise((resolve) => setImmediate(resolve, 'still pending'))]);
  assert.match(timedOut?.message ?? timedOut, /Saved plan cleanup could not be confirmed/);

  native.storage = store;
  await removeDevicePlans(reader);
  releaseRead.resolve();
  await new Promise(setImmediate);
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

test('consented removal drains a prior write, sweeps known copies and rejects stale saves', async () => {
  const store = memory();
  const user = 'deleting-with-device-consent';
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const prior = 'f7778205-f00e-4750-9abe-851b70ffa7f0';
  const personal = 'mintea.plans.v2.' + user;
  const otherUser = 'mintea.plans.v2.someone-else';
  store.data.set('mintea.plans.v1.' + user + '.' + household, 'current legacy plan');
  store.data.set('mintea.plans.v1.' + user + '.' + prior, 'prior legacy plan');
  store.data.set('mintea.plans.cleanup.' + user, prior);
  store.data.set(otherUser, 'other plan');
  await writeDevicePlanningValue(store, personal, fixture('a'));
  const started = Promise.withResolvers();
  const completeSave = Promise.withResolvers();
  const client = new QueryClient();
  native.client = client;
  native.platform = 'android';
  native.profile = { id: user, household_id: household };
  native.storage = { ...store, async write(key, value) {
    if (key === personal) {
      started.resolve();
      await completeSave.promise;
    }
    await store.write(key, value);
  } };
  const save = (state) => ({ ...state, remember: true });
  const key = ['personal-plans', user];
  const oldWorkspace = usePlanningWorkspace();
  const inProgress = oldWorkspace.update(save);
  await started.promise;
  const removal = beginDevicePlanRemoval(client, user, household, async () => {});
  const duringRemoval = usePlanningWorkspace();
  const outdated = assert.rejects(oldWorkspace.update(save), /Device plan saving changed/);
  await assert.rejects(duringRemoval.update(save), /Device plan saving changed/);
  completeSave.resolve();
  await Promise.all([inProgress, removal.cleared, outdated]);
  assert.deepEqual([...store.data], [[otherUser, 'other plan']]);
  assert.equal(client.getQueryData(key).remember, false);
  await assert.rejects(usePlanningWorkspace().update(save), /Device plan saving changed/);

  removal.release(false);
  await assert.rejects(oldWorkspace.update(save), /Device plan saving changed/);
  await usePlanningWorkspace().update(save);
  assert.equal(client.getQueryData(key).remember, true);
  assert.ok(store.data.has(personal));
  client.clear();
});

test('a timed-out native removal settles before a later save can reuse the same keys', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = memory();
  const user = 'late-native-plan-removal';
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const personal = 'mintea.plans.v2.' + user;
  const started = Promise.withResolvers();
  const finishDelete = Promise.withResolvers();
  const client = new QueryClient();
  native.client = client;
  native.profile = { id: user, household_id: household };
  native.platform = 'ios';
  native.storage = { ...store, async remove(key) {
    if (key === personal) {
      started.resolve();
      await finishDelete.promise;
    }
    await store.remove(key);
  } };
  store.data.set(personal, 'prior copy');

  const removal = beginDevicePlanRemoval(client, user, household, async () => {});
  const timedOut = assert.rejects(removal.cleared, /Saved plan cleanup could not be confirmed/);
  await started.promise;
  t.mock.timers.tick(10_000);
  await timedOut;
  removal.release(false);
  const saving = usePlanningWorkspace().update((previous) => ({ ...previous, remember: true }));
  assert.equal(store.data.get(personal), 'prior copy');
  finishDelete.resolve();
  await saving;
  assert.equal(JSON.parse(store.data.get(personal)).remember, true);
  client.clear();
});

function removalFixture(t, user, store = memory()) {
  const household = 'eb33e23b-7ce4-4890-91fb-9510988f9551';
  const personal = 'mintea.plans.v2.' + user;
  const workspaceKey = ['personal-plans', user];
  const budgetKey = ['budget-device-goals', user, household];
  const client = new QueryClient();
  Object.assign(native, { client, platform: 'ios', profile: { id: user, household_id: household }, sessionScope: {}, storage: store });
  t.after(() => client.clear());
  return { household, personal, workspaceKey, budgetKey, client, store,
    begin: (verify = async () => {}) => beginDevicePlanRemoval(client, user, household, verify),
    save: () => usePlanningWorkspace().update((previous) => ({ ...previous, remember: true })) };
}

test('React Native signals allow plan reads, cleanup and recovery and still stop cancelled work', async (t) => {
  // Use the polyfill resolved by React Native's setUpXHR, not Node's richer implementation.
  const requireNative = createRequire(import.meta.resolve('react-native'));
  const { AbortController: MobileController } = requireNative('abort-controller/dist/abort-controller');
  const original = globalThis.AbortController;
  t.after(() => { globalThis.AbortController = original; delete native.captureQuery; });
  globalThis.AbortController = MobileController;
  const user = 'mobile-device-signal';
  const { begin, save, store, personal, household } = removalFixture(t, user);
  native.platform = 'android';
  const plan = { goals: [goalDraft], scenarios: [], remember: true };
  await store.write(personal, JSON.stringify(plan));
  let load;
  native.captureQuery = (options) => { if (options.queryKey[0] === 'personal-plans') load = options.queryFn; };
  usePlanningWorkspace();
  delete native.captureQuery;
  const request = new MobileController();
  assert.deepEqual(await load({ signal: request.signal }), plan);
  request.abort();
  await assert.rejects(load({ signal: request.signal }), { name: 'AbortError' });
  assert.equal(store.data.get(personal), JSON.stringify(plan));

  await rememberDevicePlanCleanup(user, household);
  assert.equal(store.data.get('mintea.plans.cleanup.' + user), household);
  const removal = begin();
  await removal.cleared;
  await removal.prepareDispatch(() => {});
  removal.release('unconfirmed');
  assert.equal(store.data.has(personal), false);
  assert.equal(store.data.get('mintea.plans.paused.' + user), '1');
  await assert.rejects(save(), /Device plan saving changed/);
  await clearUnconfirmedDeviceRemoval(user, getUnconfirmedDeviceRemovalGeneration(user), () => true);
  assert.equal(store.data.has('mintea.plans.paused.' + user), false);
  await save();
  assert.equal(JSON.parse(store.data.get(personal)).remember, true);
});

test('an unconfirmed deletion allows retries and blocks saves until the current status is verified', async (t) => {
  const user = 'unconfirmed-removal';
  const { begin, save, store, personal } = removalFixture(t, user);
  const old = usePlanningWorkspace();
  const attempt = begin();
  await attempt.cleared;
  await attempt.prepareDispatch(() => {});
  attempt.release('unconfirmed');
  assert.equal(hasUnconfirmedDeviceRemoval(user), true);
  const firstGeneration = getUnconfirmedDeviceRemovalGeneration(user);
  assert.equal(typeof firstGeneration, 'symbol');
  assert.match(usePlanningWorkspace().savingBlocked, /Check your account deletion status/);
  await assert.rejects(save(), /Device plan saving changed/);

  const failed = begin(async () => { throw new Error('Review changed'); });
  await clearUnconfirmedDeviceRemoval(user, firstGeneration, () => true);
  await assert.rejects(failed.cleared, /Review changed/);
  failed.release(false);
  attempt.release(false);
  await clearUnconfirmedDeviceRemoval(user, firstGeneration, () => true);
  await clearUnconfirmedDeviceRemoval(user, undefined, () => true);
  assert.equal(hasUnconfirmedDeviceRemoval(user), true);
  assert.equal(store.data.has(personal), false);
  await assert.rejects(save(), /Device plan saving changed/);

  await clearUnconfirmedDeviceRemoval(user, getUnconfirmedDeviceRemovalGeneration(user), () => true);
  assert.equal(hasUnconfirmedDeviceRemoval(user), false);
  assert.equal(usePlanningWorkspace().savingBlocked, undefined);
  await assert.rejects(old.update((previous) => ({ ...previous, remember: true })), /Device plan saving changed/);
  await save();
  assert.equal(JSON.parse(store.data.get(personal)).remember, true);
});

test('a cold native restart preserves only the original reader’s deletion pause', async (t) => {
  for (const platform of ['ios', 'android']) {
    const owner = `cold-plan-removal-${platform}`;
    const other = `another-plan-reader-${platform}`;
    const { begin, client, household, personal, store } = removalFixture(t, owner);
    const pause = 'mintea.plans.paused.' + owner;
    native.platform = platform;
    const otherPlan = { goals: [goalDraft], scenarios: [], remember: true };
    await store.write('mintea.plans.v2.' + other, JSON.stringify(otherPlan));

    const attempt = begin();
    await attempt.cleared;
    await attempt.prepareDispatch(() => {});
    assert.equal(store.data.get(pause), '1');
    // A process can end while the server request is still in flight.
    if (platform === 'android') attempt.release('unconfirmed');

    client.clear();
    native.sessionScope = {};
    const restarted = await restartPlanModule();
    const remember = (previous) => ({ ...previous, remember: true });
    let readWorkspace;
    native.captureQuery = (options) => { if (options.queryKey[0] === 'personal-plans') readWorkspace = options.queryFn; };
    const beforePause = restarted.usePlanningWorkspace();
    delete native.captureQuery;
    assert.deepEqual(await readWorkspace({ signal: new AbortController().signal }), { goals: [], scenarios: [], remember: false });
    await assert.rejects(beforePause.update(remember), /Device plan saving changed/);
    assert.match(restarted.usePlanningWorkspace().savingBlocked, /Check your account deletion status/);
    assert.equal(store.data.has(personal), false);
    const ownerGeneration = restarted.getUnconfirmedDeviceRemovalGeneration(owner);

    native.profile = { id: other, household_id: household };
    native.sessionScope = {};
    await restarted.restoreDevicePlanPause(other);
    assert.equal(restarted.usePlanningWorkspace().savingBlocked, undefined);
    await restarted.clearUnconfirmedDeviceRemoval(owner, ownerGeneration, () => false);
    assert.equal(store.data.get(pause), '1');
    assert.deepEqual(JSON.parse(store.data.get('mintea.plans.v2.' + other)), otherPlan);

    native.profile = { id: owner, household_id: household };
    native.sessionScope = {};
    const newer = restarted.beginDevicePlanRemoval(client, owner, household, async () => {});
    await newer.cleared;
    await newer.prepareDispatch(() => {});
    newer.release('unconfirmed');
    await restarted.clearUnconfirmedDeviceRemoval(owner, ownerGeneration, () => true);
    assert.equal(store.data.get(pause), '1');
    await assert.rejects(restarted.usePlanningWorkspace().update(remember), /Device plan saving changed/);

    const current = restarted.getUnconfirmedDeviceRemovalGeneration(owner);
    await restarted.clearUnconfirmedDeviceRemoval(owner, current, () => true);
    assert.equal(store.data.has(pause), false);
    const recovered = await restartPlanModule();
    await recovered.restoreDevicePlanPause(owner);
    assert.equal(recovered.usePlanningWorkspace().savingBlocked, undefined);
    await recovered.usePlanningWorkspace().update(remember);
    assert.equal(JSON.parse(store.data.get(personal)).remember, true);
  }
});

test('an abandoned dispatch clears only its unverified marker and confirmed cleanup removes the pause', async (t) => {
  const user = 'abandoned-plan-dispatch';
  const { begin, client, store, personal } = removalFixture(t, user);
  const pause = 'mintea.plans.paused.' + user;
  const started = Promise.withResolvers();
  const settled = Promise.withResolvers();
  native.storage = { ...store, async write(key, value) {
    if (key === pause) { started.resolve(); await settled.promise; }
    await store.write(key, value);
  } };
  const attempt = begin();
  await attempt.cleared;
  const pending = attempt.prepareDispatch(() => {});
  const abandoned = assert.rejects(pending, /Device plan saving changed/);
  await started.promise;
  attempt.release(false);
  settled.resolve();
  await abandoned;
  await restoreDevicePlanPause(user);
  assert.equal(store.data.has(pause), false);

  const confirmed = begin();
  await confirmed.cleared;
  await confirmed.prepareDispatch(() => {});
  confirmed.release(true);
  await finishDevicePlanRemoval(user);
  assert.equal(store.data.has(pause), false);
  assert.equal(store.data.has(personal), false);
  assert.equal(client.getQueryData(['personal-plans', user]), undefined);
});

test('an unreadable pause on cold start keeps saved plans hidden and blocks writes until storage is readable', async (t) => {
  const user = 'locked-device-plan-pause';
  const { personal, store } = removalFixture(t, user);
  const pause = 'mintea.plans.paused.' + user;
  await store.write(personal, JSON.stringify({ goals: [goalDraft], scenarios: [], remember: true }));
  await store.write(pause, '1');

  let locked = true;
  const reads = [];
  native.storage = { ...store, async read(key) {
    reads.push(key);
    if (key === pause && locked) throw new Error('Device is locked');
    return store.read(key);
  } };
  const restarted = await restartPlanModule();
  let load;
  native.captureQuery = (options) => { if (options.queryKey[0] === 'personal-plans') load = options.queryFn; };
  const workspace = restarted.usePlanningWorkspace();
  delete native.captureQuery;
  await assert.rejects(load({ signal: new AbortController().signal }), /Device is locked/);
  await assert.rejects(workspace.update((previous) => previous), /Device is locked/);
  assert.deepEqual(reads, [pause, pause]);

  locked = false;
  await restarted.restoreDevicePlanPause(user);
  assert.match(restarted.usePlanningWorkspace().savingBlocked, /Check your account deletion status/);
  assert.equal(store.data.get(pause), '1');
});

test('confirmed deletion without a removal handle also clears the owner’s web session plans', async (t) => {
  const user = 'confirmed-web-cleanup';
  const { client, budgetKey, household, workspaceKey } = removalFixture(t, user);
  native.platform = 'web';
  const otherWorkspace = ['personal-plans', 'other-web-user'];
  const workspace = { goals: [goalDraft], scenarios: [], remember: false };
  client.setQueryData(workspaceKey, workspace);
  client.setQueryData(budgetKey, workspace.goals);
  client.setQueryData(otherWorkspace, workspace);

  await removeDevicePlans(user, household, client);
  assert.equal(client.getQueryData(workspaceKey), undefined);
  assert.equal(client.getQueryData(budgetKey), undefined);
  assert.deepEqual(client.getQueryData(otherWorkspace), workspace);
  await assert.rejects(usePlanningWorkspace().update((previous) => previous), /account was deleted/);
});

test('overlapping attempts keep each other’s fences and confirmed deletion clears only the owner', async (t) => {
  const user = 'overlapping-removal';
  const { begin, save, client, household, workspaceKey, budgetKey } = removalFixture(t, user);
  const anotherWorkspace = ['personal-plans', 'another-reader'];
  const anotherBudget = ['budget-device-goals', 'another-reader', household];
  const ownerSession = { goals: [goalDraft], scenarios: [], remember: true };
  client.setQueryData(workspaceKey, ownerSession);
  client.setQueryData(anotherWorkspace, ownerSession);
  client.setQueryData(anotherBudget, ownerSession.goals);
  const first = begin();
  const second = begin();
  await Promise.all([first.cleared, second.cleared]);
  first.release('unconfirmed');
  first.release(false);
  await clearUnconfirmedDeviceRemoval(user, getUnconfirmedDeviceRemovalGeneration(user), () => true);
  assert.equal(getUnconfirmedDeviceRemovalGeneration(user), undefined);
  await assert.rejects(save(), /Device plan saving changed/);
  second.release(false);
  assert.equal(hasUnconfirmedDeviceRemoval(user), true);
  const retry = begin();
  await retry.cleared;
  client.setQueryData(budgetKey, ownerSession.goals);
  native.sessionScope = {};
  native.profile = { id: 'another-reader', household_id: household };
  retry.release(true);
  assert.equal(client.getQueryData(workspaceKey), undefined);
  assert.equal(client.getQueryData(budgetKey), undefined);
  assert.deepEqual(client.getQueryData(anotherWorkspace), ownerSession);
  assert.deepEqual(client.getQueryData(anotherBudget), ownerSession.goals);
});

test('a failed erase keeps the cached remember setting until a successful retry', async (t) => {
  const { begin, client, personal, workspaceKey, store } = removalFixture(t, 'partial-device-erase');
  client.setQueryData(workspaceKey, { goals: [goalDraft], scenarios: [], remember: true });
  native.storage = { ...store, async remove(key) {
    if (key === personal) throw new Error('Device locked');
    await store.remove(key);
  } };
  const failed = begin();
  await assert.rejects(failed.cleared, /Device locked/);
  assert.equal(client.getQueryData(workspaceKey).remember, true);
  failed.release(false);
  native.storage = store;
  const retry = begin();
  await retry.cleared;
  assert.deepEqual(client.getQueryData(workspaceKey), { goals: [goalDraft], scenarios: [], remember: false });
  retry.release(false);
});

test('a late cleanup marker settles before consented removal can report success', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const user = 'late-marker-before-consented-removal';
  const { begin, household, personal, store } = removalFixture(t, user);
  const marker = 'mintea.plans.cleanup.' + user;
  const legacyKey = 'mintea.plans.v1.' + user + '.' + household;
  store.data.set(personal, 'current');
  store.data.set(legacyKey, 'legacy');
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  native.storage = { ...store, async write(key, value) {
    started.resolve();
    await finish.promise;
    await store.write(key, value);
  } };
  const saving = assert.rejects(rememberDevicePlanCleanup(user, household), /Could not save the cleanup details/);
  await started.promise;
  const removal = begin();
  t.mock.timers.tick(2_000);
  await saving;
  await new Promise(setImmediate);
  assert.equal(store.data.has(personal), true);
  finish.resolve();
  await removal.cleared;
  await removal.prepareDispatch(() => {});
  removal.release('unconfirmed');
  assert.equal(store.data.has(marker), false);
  assert.deepEqual([...store.data], [['mintea.plans.paused.' + user, '1']]);
});

test('Budget discards cached and in-flight device goals without clearing another reader', async (t) => {
  const user = 'budget-device-removal';
  const { begin, budgetKey, client, household, personal, store } = removalFixture(t, user);
  const other = ['budget-device-goals', 'other-budget-owner', household];
  const otherHousehold = ['budget-device-goals', user, 'other-household'];
  client.setQueryData(other, [goalDraft]);
  client.setQueryData(otherHousehold, [goalDraft]);
  client.setQueryData(budgetKey, [goalDraft]);
  await store.write(personal, JSON.stringify({ goals: [goalDraft], scenarios: [], remember: true }));
  const reading = Promise.withResolvers();
  const finish = Promise.withResolvers();
  native.storage = { ...store, async read(key) {
    const value = await store.read(key);
    if (key === personal) {
      reading.resolve();
      await finish.promise;
    }
    return value;
  } };
  let options;
  native.captureQuery = (value) => { options = value; };
  t.after(() => { delete native.captureQuery; });
  useBudgetDeviceGoals(user, household);
  const observer = new QueryObserver(client, options);
  const stop = observer.subscribe(() => {});
  t.after(stop);
  await reading.promise;
  const removal = begin();
  assert.deepEqual(useBudgetDeviceGoals(user, household).goals, []);
  finish.resolve();
  await removal.cleared;
  removal.release('unconfirmed');
  assert.equal(client.getQueryData(budgetKey), undefined);
  assert.equal(client.getQueryData(otherHousehold), undefined);
  assert.deepEqual(client.getQueryData(other), [goalDraft]);
});

test('a replaced login cannot commit a queued or interrupted device save', async (t) => {
  const { client, personal, store, workspaceKey, save } = removalFixture(t, 'replaced-login-plan');
  const reading = Promise.withResolvers();
  const finish = Promise.withResolvers();
  native.storage = { ...store, async read(key) {
    if (key === personal) {
      reading.resolve();
      await finish.promise;
    }
    return store.read(key);
  } };
  const interrupted = assert.rejects(save(), /Your sign-in changed/);
  await reading.promise;
  const queued = assert.rejects(save(), /Your sign-in changed/);
  native.sessionScope = {};
  finish.resolve();
  await Promise.all([interrupted, queued]);
  assert.equal(client.getQueryData(workspaceKey), undefined);
  assert.equal(store.data.size, 0);
  await save();
  assert.equal(client.getQueryData(workspaceKey).remember, true);
});
