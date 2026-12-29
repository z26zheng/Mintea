import { onlineManager, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import {
  acknowledgeSavingsContribution,
  checkSavingsContribution,
  fetchProfile,
  fetchReviewedSavingsContributions,
  fetchSyncedSavingsGoals,
  isPlanningAmount,
  isSavingsSyncUnavailable,
  isValidIsoDate,
  listUnreadSavingsContributions,
  queryKeys,
  readCashFlowScenarios,
  RECENT_SAVINGS_CONTRIBUTION_MS,
  recordReviewedSavingsContribution,
  reverseReviewedSavingsContribution,
  syncedSavingsGoalsKey,
  type SavingsGoal,
  type SavedCashFlowScenario,
} from '@mintea/core';

import { useAuth } from './auth';
import { withQueryDeadline, withRequestDeadline } from './requestDeadline';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from './householdCalendar';
import { readDevicePlanningValue, removeDevicePlanningValue, writeDevicePlanningValue, type PlanStorage } from './planningStorage';
import { useSyncedGoalEditor, type SyncedGoalChange } from './useSyncedGoalEditor';

export const MAX_LOCAL_GOALS = 5;

type PlanningWorkspace = {
  goals: SavingsGoal[];
  scenarios: SavedCashFlowScenario[];
  remember: boolean;
};

type ContributionChange =
  | { kind: 'contribution'; id: string; revision: number; cents: number; requestId: string }
  | { kind: 'reverse-contribution'; id: string; revision: number; cents: number; contributionId: string; dueOn: string | null }
  | { kind: 'acknowledge-contribution'; id: string; contributionId: string };

const EMPTY_WORKSPACE: PlanningWorkspace = { goals: [], scenarios: [], remember: false };
const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};
const deviceStorage: PlanStorage = {
  read: (key) => SecureStore.getItemAsync(key, KEYCHAIN_OPTIONS),
  write: (key, value) => SecureStore.setItemAsync(key, value, KEYCHAIN_OPTIONS),
  remove: (key) => SecureStore.deleteItemAsync(key, KEYCHAIN_OPTIONS),
};

// The AbortSignal supplied by React Native may only expose aborted.
function checkPlanRequest(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? Object.assign(new Error('Plan request cancelled.'), { name: 'AbortError' });
}

function guardDevicePlanWrites(requireCurrent: () => void): PlanStorage {
  return {
    ...deviceStorage,
    write: async (key, value) => {
      requireCurrent();
      return deviceStorage.write(key, value);
    },
    remove: async (key) => {
      requireCurrent();
      return deviceStorage.remove(key);
    },
  };
}

function readGoal(value: unknown): value is SavingsGoal {
  if (!value || typeof value !== 'object') return false;
  const goal = value as Partial<SavingsGoal>;
  return typeof goal.id === 'string' && goal.id.length <= 40 &&
    typeof goal.name === 'string' && goal.name.trim().length > 0 && goal.name.length <= 40 &&
    isPlanningAmount(goal.targetCents ?? -1) && (goal.targetCents ?? 0) > 0 &&
    isPlanningAmount(goal.savedCents ?? -1) && isPlanningAmount(goal.monthlyCents ?? -1) &&
    (goal.targetDate === null || (typeof goal.targetDate === 'string' && isValidIsoDate(goal.targetDate)));
}

const planningKey = (userId?: string) => ['personal-plans', userId] as const;
const personalStorageKey = (userId: string) => `mintea.plans.v2.${userId}`;
const oldStorageKey = (userId: string, householdId: string) => `mintea.plans.v1.${userId}.${householdId}`;
const pendingCleanupKey = (userId: string) => `mintea.plans.cleanup.${userId}`;
const devicePauseKey = (userId: string) => `mintea.plans.paused.${userId}`;
const restoredDevicePauses = new Set<string>();
const preparedDevicePauses = new Set<string>();
const householdIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const deviceOperations = new Map<string, Promise<void>>();
const cleanupMarkerWrites = new Map<string, Promise<void>>();
type PlanRemoval = { active: ReadonlySet<symbol>; unconfirmed?: symbol; deleted?: true };
const NO_PLAN_REMOVAL: PlanRemoval = { active: new Set() };
const planRemovals = new Map<string, PlanRemoval>();
const removalListeners = new Set<() => void>();
const CLEANUP_STORAGE_TIMEOUT_MS = 2_000;
const CLEANUP_STORAGE_ERROR = 'Saved plan cleanup could not be confirmed.';
const PAUSE_STORAGE_ERROR = 'Could not check device plan saving. Try again.';
const PLAN_REMOVAL_ERROR = 'Device plan saving changed. Review your plans again.';
const SESSION_CHANGED_ERROR = 'Your sign-in changed. Reopen Plan before saving.';

function setPlanRemoval(userId: string, removal: PlanRemoval) {
  planRemovals.set(userId, removal);
  for (const listener of removalListeners) listener();
}

function subscribeToPlanRemovals(listener: () => void) {
  removalListeners.add(listener);
  return () => { removalListeners.delete(listener); };
}

function usePlanRemoval(userId?: string) {
  const read = () => userId ? planRemovals.get(userId) : undefined;
  return useSyncExternalStore(subscribeToPlanRemovals, read, read);
}

function planSavingBlocked(removal?: PlanRemoval) {
  return !!removal && (removal.active.size > 0 || !!removal.unconfirmed || !!removal.deleted);
}

function cancelPlanReads(queries: QueryClient, userId: string) {
  void queries.cancelQueries({ queryKey: planningKey(userId), exact: true });
  void queries.cancelQueries({ queryKey: ['budget-device-goals', userId] });
}

function markDevicePlanOwnerDeleted(userId: string, queries?: QueryClient) {
  if (!planRemovals.get(userId)?.deleted) setPlanRemoval(userId, { ...NO_PLAN_REMOVAL, deleted: true });
  if (!queries) return;
  cancelPlanReads(queries, userId);
  queries.removeQueries({ queryKey: planningKey(userId), exact: true });
  queries.removeQueries({ queryKey: ['budget-device-goals', userId] });
}

// Serialize reads, migrations, saves and account deletion across query caches.
function inDevicePlanOrder<T>(userId: string, operation: () => Promise<T>): Promise<T> {
  const result = (deviceOperations.get(userId) ?? Promise.resolve()).then(operation);
  const tail = result.then(() => {}, () => {});
  deviceOperations.set(userId, tail);
  void tail.then(() => {
    if (deviceOperations.get(userId) === tail) deviceOperations.delete(userId);
  });
  return result;
}

async function restoreDevicePauseInOrder(userId: string, signal?: AbortSignal) {
  checkPlanRequest(signal);
  if (Platform.OS === 'web' || restoredDevicePauses.has(userId)) return;
  const stored = await withRequestDeadline(() => deviceStorage.read(devicePauseKey(userId)),
    PAUSE_STORAGE_ERROR, CLEANUP_STORAGE_TIMEOUT_MS);
  checkPlanRequest(signal);
  const removal = planRemovals.get(userId) ?? NO_PLAN_REMOVAL;
  if (stored !== null && !removal.deleted && !removal.unconfirmed) {
    setPlanRemoval(userId, { ...removal, unconfirmed: Symbol() });
  }
  restoredDevicePauses.add(userId);
}

export async function restoreDevicePlanPause(userId: string) {
  if (Platform.OS === 'web' || restoredDevicePauses.has(userId)) return;
  await withRequestDeadline((signal) => inDevicePlanOrder(userId, () => restoreDevicePauseInOrder(userId, signal)),
    PAUSE_STORAGE_ERROR, CLEANUP_STORAGE_TIMEOUT_MS);
}

async function removeDevicePauseInOrder(userId: string, signal?: AbortSignal) {
  await deviceStorage.remove(devicePauseKey(userId));
  checkPlanRequest(signal);
  preparedDevicePauses.delete(userId);
}

export function finishDevicePlanRemoval(userId: string) {
  return withRequestDeadline((signal) => inDevicePlanOrder(userId, () => {
    checkPlanRequest(signal);
    if (!planRemovals.get(userId)?.deleted) throw new Error(PLAN_REMOVAL_ERROR);
    return removeDevicePauseInOrder(userId, signal);
  }), CLEANUP_STORAGE_ERROR, CLEANUP_STORAGE_TIMEOUT_MS);
}

export async function rememberDevicePlanCleanup(userId: string, householdId: string) {
  if (Platform.OS === 'web' || !householdIdPattern.test(householdId)) return;
  const removal = planRemovals.get(userId);
  await inDevicePlanOrder(userId, async () => {
    if (removal !== planRemovals.get(userId) || removal?.deleted || removal?.active.size) return;
    await withRequestDeadline((signal) => {
      const previous = cleanupMarkerWrites.get(userId) ?? Promise.resolve();
      const write = previous.catch(() => {}).then(() => {
        checkPlanRequest(signal);
        if (removal !== planRemovals.get(userId)) return;
        return deviceStorage.write(pendingCleanupKey(userId), householdId);
      });
      cleanupMarkerWrites.set(userId, write);
      const settled = () => {
        if (cleanupMarkerWrites.get(userId) === write) cleanupMarkerWrites.delete(userId);
        // Confirmed cleanup can proceed after a marker deadline. Sweep again if the native write finishes later.
        if (signal.aborted && planRemovals.get(userId)?.deleted) {
          void removeDevicePlans(userId, householdId).catch(() => {});
        }
      };
      void write.then(settled, settled);
      return write;
    }, 'Could not save the cleanup details for this device.', CLEANUP_STORAGE_TIMEOUT_MS);
  });
}

export async function readDevicePlanCleanup(userId: string) {
  if (Platform.OS === 'web') return undefined;
  const householdId = await withRequestDeadline(() => deviceStorage.read(pendingCleanupKey(userId)),
    CLEANUP_STORAGE_ERROR, CLEANUP_STORAGE_TIMEOUT_MS);
  return householdId && householdIdPattern.test(householdId) ? householdId : undefined;
}

async function clearDevicePlanStorage(userId: string, householdId: string | undefined, remove: PlanStorage['remove']) {
  // Start known removals even while the marker is unreadable. Leave the
  // marker available for a retry if any read or removal fails.
  const removals = await Promise.allSettled([
    readDevicePlanCleanup(userId).then((id) => {
      if (id && id !== householdId) return remove(oldStorageKey(userId, id));
    }),
    removeDevicePlanningValue({ ...deviceStorage, remove }, personalStorageKey(userId)),
    ...(householdId ? [remove(oldStorageKey(userId, householdId))] : []),
  ]);
  const failure = removals.find((item) => item.status === 'rejected');
  if (failure) throw failure.reason;
  await remove(pendingCleanupKey(userId));
}

export async function removeDevicePlans(userId: string, householdId?: string, queries?: QueryClient) {
  markDevicePlanOwnerDeleted(userId, queries);
  if (Platform.OS === 'web') return;
  const remove = (key: string) => withRequestDeadline(() => deviceStorage.remove(key),
    CLEANUP_STORAGE_ERROR, CLEANUP_STORAGE_TIMEOUT_MS);
  await inDevicePlanOrder(userId, async () => {
    await clearDevicePlanStorage(userId, householdId, remove);
    await remove(devicePauseKey(userId));
    preparedDevicePauses.delete(userId);
  });
}

export function hasUnconfirmedDeviceRemoval(userId: string) {
  return !!planRemovals.get(userId)?.unconfirmed;
}

export function getUnconfirmedDeviceRemovalGeneration(userId: string) {
  const removal = planRemovals.get(userId);
  return removal && removal.active.size === 0 ? removal.unconfirmed : undefined;
}

/** Pass the generation captured before starting an asynchronous status check. */
export function clearUnconfirmedDeviceRemoval(userId: string, generation: symbol, isCurrent: () => boolean) {
  return withRequestDeadline((signal) => inDevicePlanOrder(userId, async () => {
    checkPlanRequest(signal);
    if (!generation || !isCurrent() || getUnconfirmedDeviceRemovalGeneration(userId) !== generation) return;
    await removeDevicePauseInOrder(userId, signal);
    if (getUnconfirmedDeviceRemovalGeneration(userId) === generation) setPlanRemoval(userId, { ...NO_PLAN_REMOVAL });
  }), PAUSE_STORAGE_ERROR, CLEANUP_STORAGE_TIMEOUT_MS);
}

export function beginDevicePlanRemoval(
  queries: QueryClient,
  userId: string,
  householdId: string,
  verifyReview: () => Promise<void>,
) {
  const prior = planRemovals.get(userId) ?? NO_PLAN_REMOVAL;
  const attempt = Symbol();
  if (!prior.deleted) setPlanRemoval(userId, { ...prior, active: new Set([...prior.active, attempt]) });
  cancelPlanReads(queries, userId);
  const cleared = withRequestDeadline((signal) => inDevicePlanOrder(userId, async () => {
    const requireRemoval = () => {
      checkPlanRequest(signal);
      if (!planRemovals.get(userId)?.active.has(attempt)) throw new Error(PLAN_REMOVAL_ERROR);
    };
    requireRemoval();
    await restoreDevicePauseInOrder(userId, signal);
    requireRemoval();
    const markerWrite = cleanupMarkerWrites.get(userId);
    if (markerWrite) await withQueryDeadline(signal, () => markerWrite.catch(() => {}), CLEANUP_STORAGE_ERROR);
    requireRemoval();
    await withQueryDeadline(signal, verifyReview, CLEANUP_STORAGE_ERROR);
    requireRemoval();
    // Keep the queue occupied until native deletes settle, even if the screen
    // stops waiting. A late SecureStore delete must not race a fresh save.
    await clearDevicePlanStorage(userId, householdId, deviceStorage.remove);
    if (!planRemovals.get(userId)?.deleted) {
      queries.setQueryData<PlanningWorkspace>(planningKey(userId), (previous) => previous && { ...previous, remember: false });
      queries.removeQueries({ queryKey: ['budget-device-goals', userId] });
    }
    requireRemoval();
  }), CLEANUP_STORAGE_ERROR, 10_000);

  return {
    cleared,
    prepareDispatch(verifyCurrent: () => void) {
      return withRequestDeadline((signal) => inDevicePlanOrder(userId, async () => {
        const requireAttempt = () => {
          checkPlanRequest(signal);
          if (!planRemovals.get(userId)?.active.has(attempt)) throw new Error(PLAN_REMOVAL_ERROR);
          verifyCurrent();
        };
        requireAttempt();
        // Store only that a status check is needed. The server request can
        // outlive the app, including when termination happens before the reply.
        preparedDevicePauses.add(userId);
        await deviceStorage.write(devicePauseKey(userId), '1');
        requireAttempt();
      }), 'Could not save the deletion status on this device. Try again.', CLEANUP_STORAGE_TIMEOUT_MS);
    },
    release(outcome: boolean | 'unconfirmed') {
      const current = planRemovals.get(userId);
      if (!current?.active.has(attempt)) return;
      if (outcome === true) { markDevicePlanOwnerDeleted(userId, queries); return; }
      const active = new Set(current.active);
      active.delete(attempt);
      // A status check started before this attempt ended cannot release its fence.
      const next = { active, unconfirmed: outcome === 'unconfirmed' || current.unconfirmed ? Symbol() : undefined };
      setPlanRemoval(userId, next);
      if (active.size || next.unconfirmed || !preparedDevicePauses.has(userId)) return;
      // A newer attempt will check the old fence and write its own marker
      // before dispatch. Serialize with any native write still settling.
      void withRequestDeadline((signal) => inDevicePlanOrder(userId, async () => {
        checkPlanRequest(signal);
        if (planRemovals.get(userId) !== next) return;
        await removeDevicePauseInOrder(userId, signal);
      }), PAUSE_STORAGE_ERROR, CLEANUP_STORAGE_TIMEOUT_MS).catch(() => {
        if (planRemovals.get(userId) === next) setPlanRemoval(userId, { ...next, unconfirmed: Symbol() });
      });
    },
  };
}

async function loadWorkspace(userId: string, householdId: string, options: {
  migrate?: boolean; signal?: AbortSignal; isCurrentSession?: () => boolean;
} = {}): Promise<PlanningWorkspace> {
  if (Platform.OS === 'web') return EMPTY_WORKSPACE;
  const removal = planRemovals.get(userId);
  const canRead = () => {
    checkPlanRequest(options.signal);
    return (options.isCurrentSession?.() ?? true) && removal === planRemovals.get(userId) && !planSavingBlocked(removal);
  };
  return inDevicePlanOrder(userId, async () => {
    await restoreDevicePauseInOrder(userId, options.signal);
    if (!canRead()) return EMPTY_WORKSPACE;
    const storageKey = personalStorageKey(userId);
    const previousKey = oldStorageKey(userId, householdId);
    const storedPersonal = await readDevicePlanningValue(deviceStorage, storageKey);
    const raw = storedPersonal ?? await deviceStorage.read(previousKey);
    if (!raw || !canRead()) return EMPTY_WORKSPACE;

    let stored: PlanningWorkspace;
    try {
      const decoded = JSON.parse(raw) as Partial<PlanningWorkspace> & { scenario?: unknown };
      const scenarios = readCashFlowScenarios(decoded.scenarios, decoded.scenario);
      if (decoded.remember !== true || !Array.isArray(decoded.goals)
          || decoded.goals.length > MAX_LOCAL_GOALS || !decoded.goals.every(readGoal) || !scenarios) {
        throw new Error('Invalid plan');
      }
      stored = { goals: decoded.goals, scenarios, remember: true };
    } catch {
      throw new Error('Saved plans could not be read.');
    }

    if (storedPersonal === null && options.migrate !== false) {
      // Persist the copy before removing the old household key. If writing
      // fails, invite acceptance stops while the original plans remain readable.
      const storage = guardDevicePlanWrites(() => {
        if (!canRead()) throw new Error(PLAN_REMOVAL_ERROR);
      });
      await writeDevicePlanningValue(storage, storageKey, raw);
      await storage.remove(previousKey);
    }
    return canRead() ? stored : EMPTY_WORKSPACE;
  });
}

/** Read the active session or the device copy without migrating or saving anything. */
export function useBudgetDeviceGoals(userId: string, householdId: string) {
  const client = useQueryClient();
  const removal = usePlanRemoval(userId);
  const subscribe = useCallback((onChange: () => void) => client.getQueryCache().subscribe(onChange), [client]);
  const snapshot = useCallback(() => client.getQueryData<PlanningWorkspace>(planningKey(userId)), [client, userId]);
  const active = useSyncExternalStore(subscribe, snapshot, snapshot);
  const calendar = useHouseholdCalendar();
  const stored = useQuery({
    queryKey: ['budget-device-goals', userId, householdId],
    queryFn: async ({ signal }) => (await loadWorkspace(userId, householdId, { migrate: false, signal })).goals,
    enabled: (calendar?.ready ?? true) && !active && !planSavingBlocked(removal),
    networkMode: 'always',
    gcTime: 0,
  });
  const sessionWorkspace = removal?.deleted ? EMPTY_WORKSPACE : active;
  return sessionWorkspace || planSavingBlocked(removal)
    ? { goals: sessionWorkspace?.goals ?? EMPTY_WORKSPACE.goals, loading: false, error: null, retry: stored.refetch }
    : { goals: stored.data, loading: stored.isPending, error: stored.error, retry: stored.refetch };
}

/** Preserve only this user's device plans when the household query cache is cleared. */
export async function preparePlanningForFamilyJoin(
  queryClient: QueryClient,
  userId: string,
  householdId: string,
): Promise<() => void> {
  const key = planningKey(userId);
  const removal = planRemovals.get(userId);
  const workspace = queryClient.getQueryData<PlanningWorkspace>(key)
    ?? await loadWorkspace(userId, householdId);
  return () => {
    if (removal === planRemovals.get(userId) && !planSavingBlocked(removal)) {
      queryClient.setQueryData(key, workspace);
    }
  };
}

/**
 * Device-only plans belong to the user. Synced goals remain household scoped.
 * The browser uses memory only and native writes require an explicit opt-in.
 */
export function usePlanningWorkspace({ reviewContributions = false } = {}) {
  const { client, session, sessionScope, isCurrentSession } = useAuth();

  const calendar = useHouseholdCalendar();
  const requireCalendar = useRequireHouseholdCalendar();
  const calendarReady = calendar?.ready ?? true;
  const userId = session?.user.id;
  const planRemoval = usePlanRemoval(userId);
  const workspaceProfile = useQuery({
    queryKey: [...queryKeys.profile, userId],
    queryFn: () => fetchProfile(client),
    enabled: !calendar && !!userId,
    staleTime: 5 * 60 * 1000,
  });
  const profile = calendar?.profile ?? workspaceProfile;
  const householdId = userId && profile.data?.id === userId ? profile.data.household_id : undefined;
  const key = planningKey(userId);
  const storageKey = userId && householdId ? personalStorageKey(userId) : undefined;
  const workspace = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => loadWorkspace(userId!, householdId!, { signal, isCurrentSession }),
    enabled: calendarReady && !!storageKey && !planSavingBlocked(planRemoval),
    networkMode: 'always',
    staleTime: 'static',
    // Category edits and other shell-wide invalidations should never reset an
    // active in-memory workspace. Native data is loaded at first access.
    refetchOnMount: false,
    refetchOnReconnect: false,
    // This is the only copy of unsaved web plans. The session cache is
    // destroyed at sign-out, a change of user or a failed assurance check.
    gcTime: Infinity,
  });

  const queryClient = useQueryClient();
  type UpdateWorkspace = (previous: PlanningWorkspace) => PlanningWorkspace;
  const change = useMutation({
    meta: { shareChanges: false },
    scope: { id: storageKey ?? 'unscoped-plans' },
    mutationFn: async ({ update, removal, owner, household, sessionIsCurrent }: {
      update: UpdateWorkspace; removal: typeof planRemoval; owner?: string; household?: string; sessionIsCurrent: () => boolean;
    }) => {
      if (!owner || !household) throw new Error('Your workspace is still loading.');
      const requireSession = () => {
        if (!sessionIsCurrent()) throw new Error(SESSION_CHANGED_ERROR);
      };
      const apply = async () => {
        requireSession();
        requireCalendar();
        if (Platform.OS !== 'web') {
          await restoreDevicePauseInOrder(owner);
          requireSession();
          requireCalendar();
        }
        const current = planRemovals.get(owner);
        if (current?.deleted) throw new Error('This account was deleted.');
        if (removal !== current || planSavingBlocked(current)) throw new Error(PLAN_REMOVAL_ERROR);
        const ownerKey = planningKey(owner);
        const deviceKey = personalStorageKey(owner);
        const previous = queryClient.getQueryData<PlanningWorkspace>(ownerKey) ?? EMPTY_WORKSPACE;
        const next = update(previous);
        if (Platform.OS !== 'web') {
          const storage = guardDevicePlanWrites(requireSession);
          if (next.remember) {
            const compatible = { ...next, scenario: next.scenarios[0]?.assumptions ?? null };
            await writeDevicePlanningValue(storage, deviceKey, JSON.stringify(compatible));
          } else if (previous.remember) {
            await storage.remove(oldStorageKey(owner, household));
            await removeDevicePlanningValue(storage, deviceKey);
          }
        }
        requireSession();
        if (!planRemovals.get(owner)?.deleted) queryClient.setQueryData<PlanningWorkspace>(ownerKey, next);
        return next;
      };
      return Platform.OS === 'web' ? apply() : inDevicePlanOrder(owner, apply);
    },
  });

  const syncedKey = syncedSavingsGoalsKey(userId, householdId);
  const syncScope = userId && householdId && (calendar || (profile.isSuccess && !profile.isPaused)) ? `${userId}:${householdId}` : null;
  const synced = useQuery({
    queryKey: syncedKey,
    queryFn: ({ signal }) => withQueryDeadline(signal,
      (timeout) => fetchSyncedSavingsGoals(client, householdId!, timeout), 'Couldn’t refresh your savings goals. Try again.'),
    enabled: calendarReady && !!syncScope,
    retry: (attempt, error) => attempt < 1 && !isSavingsSyncUnavailable(error),
    refetchOnWindowFocus: true,
  });
  const receiptsKey = ['unread-savings-contributions', userId, householdId] as const;
  const receipts = useQuery({
    queryKey: receiptsKey,
    queryFn: ({ signal }) => {
      requireCalendar();
      return withQueryDeadline(signal, (timeout) => listUnreadSavingsContributions(client, householdId!, timeout),
        'Couldn’t check contribution status. Try again.');
    },
    enabled: reviewContributions && calendarReady && !!syncScope && synced.isSuccess,
    retry: false,
    refetchOnWindowFocus: 'always',
  });
  const goalEditor = useSyncedGoalEditor({
    client, sessionScope, isCurrentSession, requireCalendar,
    scope: syncScope && userId && householdId ? { userId, householdId } : null,
    refresh: () => {
      void queryClient.invalidateQueries({ queryKey: receiptsKey }).catch(() => {});
      return queryClient.invalidateQueries({ queryKey: syncedKey }, { throwOnError: true });
    },
  });
  const syncChange = useMutation({
    networkMode: 'always',
    scope: { id: `${storageKey}.synced-goals` },
    mutationFn: async (change: ContributionChange) => {
      requireCalendar();
      if (!syncScope) throw new Error('Your workspace is still loading.');
      if (!onlineManager.isOnline()) throw new Error('Connect to update your synced savings goals.');
      if (change.kind === 'contribution') {
        if (!receipts.isSuccess || receipts.isPaused) throw new Error('Check contribution status before saving.');
        return withRequestDeadline((signal) => recordReviewedSavingsContribution(client,
          { householdId: householdId!, id: change.id, revision: change.revision }, change.cents, change.requestId, signal),
        'Check your contribution before trying again.');
      }
      if (change.kind === 'reverse-contribution') {
        const goal = queryClient.getQueryData<typeof synced.data>(syncedKey)?.find(({ id }) => id === change.id);
        if (!receipts.isSuccess || receipts.isPaused || !goal || goal.funding ||
            goal.revision !== change.revision || change.cents > goal.savedCents) {
          throw Object.assign(new Error('Review the latest goal before undoing this contribution.'), { code: '40001' });
        }
        await withRequestDeadline((signal) => reverseReviewedSavingsContribution(client,
          { householdId: householdId!, id: change.id, revision: change.revision },
          { id: change.contributionId, amount_cents: change.cents, ...(change.dueOn !== null ? { dueOn: change.dueOn } : {}) }, signal),
        'Check goal activity to see whether the contribution was undone.');
        return null;
      }
      const acknowledged = await withRequestDeadline((signal) =>
        acknowledgeSavingsContribution(client, householdId!, change.id, change.contributionId, signal),
      'Check whether this receipt was reviewed.');
      if (!acknowledged) throw new Error('This contribution receipt changed. Check its status and try again.');
      return null;
    },
    onMutate: () => Promise.all([
      queryClient.cancelQueries({ queryKey: syncedKey }),
      queryClient.cancelQueries({ queryKey: receiptsKey }),
    ]),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: syncedKey }),
      queryClient.invalidateQueries({ queryKey: receiptsKey }),
    ]),
  });
  const data = planRemoval?.deleted ? EMPTY_WORKSPACE : workspace.data;
  const localGoals = data?.goals ?? [];
  const syncedGoals = synced.data ?? [];

  return {
    ...workspace,
    data: data ? {
      ...data,
      goals: [...localGoals, ...syncedGoals],
      scenario: data.scenarios[0]?.assumptions ?? null,
    } : undefined,
    localGoals,
    sync: {
      goals: syncedGoals,
      scope: syncScope,
      available: !!syncScope && synced.data !== undefined,
      loading: !!userId && (profile.isPending || (!!syncScope && synced.isPending)),
      paused: profile.isPaused || synced.isPaused,
      loadError: (calendar ? null : profile.error) ?? synced.error,
      reload: synced.refetch,
      receipts: receipts.data,
      receiptsReady: receipts.isSuccess && !receipts.isPaused && !receipts.isFetching,
      receiptsError: receipts.error,
      recentContributions: async (id: string, revision: number, signal: AbortSignal) => {
        requireCalendar();
        if (!syncScope || !userId || !householdId) throw new Error('Verify your savings workspace.');
        const entries = await withQueryDeadline(signal, (timeout) =>
          fetchReviewedSavingsContributions(client, { userId, householdId }, { id, revision }, timeout),
        'Couldn’t check recent contributions.');
        requireCalendar();
        const cutoff = Date.now() - RECENT_SAVINGS_CONTRIBUTION_MS;
        return entries.filter((entry) => Date.parse(entry.created_at) >= cutoff);
      },
      findContribution: async (id: string, cents: number, request: string) => {
        requireCalendar();
        if (!syncScope || !householdId || !onlineManager.isOnline()) throw new Error('Connect to check your contribution.');
        const receiptId = await withRequestDeadline((signal) =>
          checkSavingsContribution(client, { householdId, id }, cents, request, signal),
        'Couldn’t verify your contribution. Try again.');
        requireCalendar();
        return receiptId;
      },
      reloadReceipts: receipts.refetch,
      mutate: (change: ContributionChange | SyncedGoalChange) => change.kind === 'save' || change.kind === 'remove'
        ? goalEditor.mutate(change) : syncChange.mutateAsync(change),
      saving: syncChange.isPending || goalEditor.saving,
      goalEditor,
    },
    isPending: !!session && (profile.isPending || workspace.isPending),
    error: (calendar ? null : profile.error) ?? workspace.error,
    retry: () => profile.isError ? profile.refetch() : workspace.refetch(),
    todayTimezone: profile.data?.timezone ?? 'UTC',
    canRemember: Platform.OS !== 'web',
    update: (update: UpdateWorkspace) => {
      const current = userId ? planRemovals.get(userId) : undefined;
      if (current?.deleted) return Promise.reject(new Error('This account was deleted.'));
      if (planRemoval !== current || planSavingBlocked(current)) return Promise.reject(new Error(PLAN_REMOVAL_ERROR));
      return change.mutateAsync({ update, removal: planRemoval, owner: userId, household: householdId, sessionIsCurrent: isCurrentSession });
    },
    isSaving: change.isPending,
    saveError: change.error,
    savingBlocked: planRemoval?.unconfirmed
      ? 'Saving plans on this device is paused. Check your account deletion status in Settings.'
      : planRemoval?.active.size ? 'Saving plans on this device is paused during account deletion.' : undefined,
  };
}
