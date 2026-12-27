import { useLayoutEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { useAccountAccess } from './accountAccessBoundary';
import { useAuth } from './auth';
import { guardWebBeforeUnload } from './webSignInRecovery';

export function useWebDraftReloadGuard(active: boolean) {
  const { authTask, mfaStatus, queryViewer, sessionScope } = useAuth();
  const access = useAccountAccess();
  const monitor = access?.managed ? access.monitor : undefined;
  const revision = access?.revision;
  const accessReady = !monitor || access?.status === 'ready';
  const openedFor = useRef({ reader: queryViewer, sessionScope, monitor, revision });

  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !active || !accessReady || !queryViewer || mfaStatus !== 'ready') return;
    const original = openedFor.current;
    if (queryViewer !== original.reader || sessionScope !== original.sessionScope ||
        monitor !== original.monitor || revision !== original.revision) return;

    const epoch = authTask.getEpoch();
    return guardWebBeforeUnload(window, () => {
      // Sign-out and access checks can finish before React removes the old form.
      if (!authTask.isUser(queryViewer) || authTask.getEpoch() !== epoch) return false;
      const current = monitor?.getSnapshot();
      return !current || (current.status === 'ready' && current.revision === revision);
    });
  }, [accessReady, active, authTask, mfaStatus, monitor, queryViewer, revision, sessionScope]);
}
