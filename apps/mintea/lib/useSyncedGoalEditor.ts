import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import {
  checkSyncedSavingsGoal, deleteSyncedSavingsGoal, saveSyncedSavingsGoal, verifySavingsGoalWorkspace,
  type EditableSavingsGoal, type MinteaClient, type SyncedSavingsGoal,
} from '@mintea/core';
import { useAccountAccess } from './accountAccessBoundary';
import { withRequestDeadline } from './requestDeadline';

export type SyncedGoalChange =
  | { kind: 'save'; goal: EditableSavingsGoal }
  | { kind: 'remove'; id: string; revision: number };

type Attempt = {
  change: SyncedGoalChange;
  phase: 'writing' | 'uncertain' | 'checking' | 'retry';
  message?: string;
};
type EditorState = { attempt?: Attempt; notice?: string };
type Scope = { userId: string; householdId: string };

const CHECK_FIRST = 'Couldn’t confirm this change. Check goal status before trying again.';
const CHECK_FAILED = 'Couldn’t check this goal. Check its status again before retrying.';
const CHANGED = 'Your savings workspace changed. Reopen your goals before continuing.';
const DECLINED = 'The server declined this goal change. Check the goal details or refresh before trying again.';
const RETURN_CHECKS = 'This goal still has test transfer return checks. Revoke any active schedule to stop future transfers, and try removing the goal again after the checks finish.';

function editorStore() {
  let state: EditorState = {};
  const listeners = new Set<() => void>();
  return {
    read: () => state,
    store(next: EditorState) {
      state = next;
      for (const listener of listeners) listener();
      return next;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

// Keep an interrupted request if this login's query cache rotates. A new
// login or a different household gets a separate editor.
const unscoped = editorStore();
const editors = new WeakMap<object, Map<string, ReturnType<typeof editorStore>>>();
function scopedEditor(sessionScope: object, scope: Scope | null) {
  if (!scope) return unscoped;
  let scopes = editors.get(sessionScope);
  if (!scopes) editors.set(sessionScope, scopes = new Map());
  const key = JSON.stringify([scope.userId, scope.householdId]);
  let editor = scopes.get(key);
  if (!editor) scopes.set(key, editor = editorStore());
  return editor;
}

function status(change: SyncedGoalChange, goal: SyncedSavingsGoal | null) {
  const revision = change.kind === 'remove' ? change.revision : change.goal.revision;
  if (goal && revision !== undefined && goal.revision < revision) throw new Error(CHECK_FAILED);
  if (change.kind === 'remove') {
    return goal === null ? 'gone' : goal.revision === change.revision ? 'retry' : 'changed';
  }
  const saved = change.goal;
  if (saved.revision === undefined) return goal ? 'created' : 'retry';
  if (!goal) return 'gone';
  if (goal.revision === saved.revision) return 'retry';
  if (goal.revision > saved.revision && goal.name === saved.name && goal.targetCents === saved.targetCents &&
      goal.savedCents === saved.savedCents && goal.monthlyCents === saved.monthlyCents && goal.targetDate === saved.targetDate) return 'updated';
  return 'changed';
}

export function useSyncedGoalEditor({
  client, scope, sessionScope, isCurrentSession, requireCalendar, refresh,
}: {
  client: MinteaClient;
  scope: Scope | null;
  sessionScope: object;
  isCurrentSession: () => boolean;
  requireCalendar: () => void;
  refresh: () => Promise<unknown>;
}) {
  const cache = useQueryClient();
  const access = useAccountAccess();
  const { read, store, subscribe } = scopedEditor(sessionScope, scope);
  const visible = useSyncExternalStore(subscribe, read, read);

  function currentAttempt() {
    const attempt = visible.attempt;
    return read().attempt === attempt && isCurrentSession() ? attempt : undefined;
  }

  function openWorkspace() {
    if (!scope || !onlineManager.isOnline()) throw new Error('Connect to verify your savings workspace.');
    const monitor = access?.managed ? access.monitor : undefined;
    const opened = monitor?.getSnapshot();
    function assertCurrent() {
      requireCalendar();
      const current = monitor?.getSnapshot();
      if (!isCurrentSession() || (current && (current.status !== 'ready' ||
          current.cache !== cache || current.revision !== opened?.revision))) throw new Error(CHANGED);
    }
    assertCurrent();
    return { scope, assertCurrent };
  }

  function finish(message: string) {
    const confirmed = store({ notice: message });
    // Refresh is separate from the acknowledged write.
    void Promise.resolve().then(refresh).catch(() => {
      if (read() === confirmed && isCurrentSession()) {
        store({ notice: `${message} Couldn’t refresh the goal list. Check it again from Goals.` });
      }
    });
  }

  const request = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: ({ change, workspace, onDispatch }: {
      change: SyncedGoalChange;
      workspace: ReturnType<typeof openWorkspace>;
      onDispatch: () => void;
    }) => withRequestDeadline(async (signal) => {
      workspace.assertCurrent();
      await verifySavingsGoalWorkspace(client, workspace.scope, signal);
      if (signal.aborted) throw new Error(CHANGED);
      workspace.assertCurrent();
      onDispatch();
      if (change.kind === 'save') await saveSyncedSavingsGoal(client, change.goal, signal, workspace.scope);
      else await deleteSyncedSavingsGoal(client, change.id, change.revision, signal, workspace.scope);
      workspace.assertCurrent();
    }, CHECK_FIRST),
  });

  async function send(change: SyncedGoalChange, retry?: Attempt) {
    const pending = read()?.attempt;
    if (pending !== retry || (retry && retry.phase !== 'retry')) throw new Error(CHECK_FIRST);
    const workspace = openWorkspace();
    const captured = change.kind === 'save' ? { ...change, goal: { ...change.goal } } : { ...change };
    const writing = store({ attempt: { change: captured, phase: 'writing' } });
    let dispatched = false;
    try {
      await request.mutateAsync({ change: captured, workspace, onDispatch: () => { dispatched = true; } });
      workspace.assertCurrent();
      if (read() !== writing) throw new Error(CHANGED);
      finish(captured.kind === 'remove' ? 'Goal removed.' : captured.goal.revision === undefined ? 'Goal created.' : 'Goal updated.');
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
      // A server rejection from the first request cannot have committed. If
      // this was a retry, its earlier outcome may still need verification.
      const returnChecks = captured.kind === 'remove' && code === 'MT423';
      const rejected = dispatched && !retry && (returnChecks || typeof code === 'string' &&
        ['22023', '23514', '42501', '55000', 'PGRST202'].includes(code));
      if (read() === writing) {
        if (dispatched && !rejected) store({ attempt: { change: captured, phase: 'uncertain', message: CHECK_FIRST } });
        else store({ attempt: retry });
      }
      if (rejected) throw new Error(returnChecks ? RETURN_CHECKS : DECLINED);
      throw new Error(dispatched ? CHECK_FIRST : 'Couldn’t verify your savings workspace. Try again.');
    }
  }

  async function check(): Promise<boolean> {
    const pending = currentAttempt();
    if (pending?.phase !== 'uncertain' && pending?.phase !== 'retry') return false;
    const { change } = pending;
    const checking = store({ attempt: { change, phase: 'checking' } });
    try {
      const workspace = openWorkspace();
      const goal = await withRequestDeadline(async (signal) => {
        await verifySavingsGoalWorkspace(client, workspace.scope, signal);
        if (signal.aborted) throw new Error(CHECK_FAILED);
        workspace.assertCurrent();
        const found = await checkSyncedSavingsGoal(client, workspace.scope, change.kind === 'save'
          ? { id: change.goal.id, created: change.goal.revision === undefined } : { id: change.id, created: false }, signal);
        if (signal.aborted) throw new Error(CHECK_FAILED);
        await verifySavingsGoalWorkspace(client, workspace.scope, signal);
        return found;
      }, CHECK_FAILED);
      workspace.assertCurrent();
      if (read() !== checking) return false;
      const result = status(change, goal);
      if (result === 'retry') {
        store({ attempt: { change, phase: 'retry', message: goal
          ? 'The last check showed the previous goal. The earlier request could still finish.'
          : 'The last check found no goal for this request. Retry the same save or check again later.' } });
        return false;
      }
      finish(result === 'created' ? 'This goal is saved.' : result === 'updated' ? 'The goal has the values you reviewed.'
        : result === 'gone' ? 'This goal is no longer in your workspace.' : 'This goal changed. Review the current goal before editing again.');
      return true;
    } catch {
      if (read() === checking) store({ attempt: { change, phase: 'uncertain', message: CHECK_FAILED } });
      return false;
    }
  }

  function stopRetrying() {
    const pending = currentAttempt();
    if (pending?.phase !== 'retry') return false;
    try {
      openWorkspace();
    } catch {
      return false;
    }
    const { change } = pending;
    if (change.kind === 'save' && change.goal.revision === undefined) {
      // A read can finish before the original create commits. Keep its idempotency key and exact values.
      store({ attempt: { change, phase: 'uncertain', message: 'Your original save is kept. Check goal status before creating another goal.' } });
    } else {
      finish('Stopped retrying. The earlier request could still finish.');
    }
    return true;
  }

  return {
    pending: visible.attempt,
    notice: visible.notice,
    saving: visible.attempt?.phase === 'writing',
    mutate: (change: SyncedGoalChange) => send(change),
    check,
    stopRetrying,
    retry: async () => {
      const pending = currentAttempt();
      if (pending?.phase !== 'retry') return false;
      try {
        await send(pending.change, pending);
        return true;
      } catch {
        // The attempt remains available if access or the connection changed.
        return false;
      }
    },
  };
}
