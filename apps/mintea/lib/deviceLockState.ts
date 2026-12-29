export type DeviceLockAction = 'unlock' | 'enable' | 'disable';
export type DeviceAppState = 'active' | 'inactive' | 'background' | 'unknown';
type Preference = 'loading' | 'off' | 'on' | 'unavailable';
type Authentication = { success: true } | { success: false; error: string };

export type DeviceLockSnapshot = {
  userId: string | null;
  preference: Preference;
  locked: boolean;
  privacyReady: boolean;
  canAuthenticate: boolean | null;
  appState: DeviceAppState;
  nativeResumeGeneration?: number;
  busy: DeviceLockAction | null;
  savingPreference: boolean;
  error: string | null;
};

export type DeviceLockControls = DeviceLockSnapshot & {
  getSnapshot: () => DeviceLockSnapshot;
  action: (action: DeviceLockAction) => Promise<void>;
  lockNow: (userId: string) => boolean;
  cancelUnlock: () => void;
  retry: () => Promise<void>;
};

const RESUME_AFTER_PROMPT_MS = 3_000;

function authenticationMessage(code: string): string {
  switch (code) {
    case 'user_cancel':
    case 'app_cancel':
    case 'system_cancel': return 'Device authentication was canceled.';
    case 'not_available':
    case 'not_enrolled':
    case 'passcode_not_set': return 'Set up a device passcode or supported biometric in system settings, then try again.';
    case 'lockout': return 'Device authentication is temporarily locked. Use your device passcode or try again later.';
    default: return 'Could not verify your device. Try again.';
  }
}

/** Navigation never grants access. Only the active identity and local lock state do. */
export function deviceLockCoversSession(state: DeviceLockSnapshot, userId: string | null): boolean {
  if (!userId) return false;
  if (userId !== state.userId || state.preference === 'loading' || state.preference === 'unavailable') return true;
  if (state.busy === 'enable' && state.locked) return true;
  return state.preference === 'on' && (state.locked || !state.privacyReady || state.appState === 'background');
}

export function canLockDeviceNow(state: DeviceLockSnapshot, userId: string) {
  return state.userId === userId && state.appState === 'active' && state.preference === 'on' &&
    state.privacyReady && state.canAuthenticate === true && state.busy !== 'enable' && state.busy !== 'disable';
}

export function canExitLockedSession(state: DeviceLockSnapshot, userId: string) {
  return state.userId === userId && state.appState === 'active' &&
    (state.savingPreference || (state.busy !== 'enable' && state.busy !== 'disable'));
}

export function createDeviceLock({
  appState, readPreference, writePreference, supported, authenticate, privacy,
  usesSeparateCredentialActivity = false, synchronizePrivacyOnStart = false, now = () => performance.now(),
}: {
  appState: DeviceAppState;
  readPreference: (userId: string) => Promise<boolean>;
  writePreference: (userId: string, enabled: boolean) => Promise<void>;
  supported: () => Promise<boolean>;
  authenticate: (action: DeviceLockAction) => Promise<Authentication>;
  privacy: (enabled: boolean) => Promise<void>;
  usesSeparateCredentialActivity?: boolean;
  synchronizePrivacyOnStart?: boolean;
  now?: () => number;
}) {
  let state: DeviceLockSnapshot = {
    userId: null, preference: 'off', locked: false, privacyReady: !synchronizePrivacyOnStart,
    canAuthenticate: null, appState, busy: null, savingPreference: false, error: null,
  };
  let identityRevision = 0;
  let backgroundRevision = 0;
  let resumeUntil: number | null = null;
  let pendingPrompt: object | null = null;
  let cancelPendingUnlock: (() => void) | null = null;
  let protectionApplied: boolean | null = synchronizePrivacyOnStart ? null : false;
  let protectionQueue = Promise.resolve();
  const preferenceWrites = new Map<string, Promise<void>>();
  const listeners = new Set<() => void>();

  function publish(patch: Partial<DeviceLockSnapshot>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function configurePrivacy(enabled: boolean, revision: number): Promise<void> {
    const next = protectionQueue.catch(() => {}).then(async () => {
      if (revision !== identityRevision || protectionApplied === enabled) return;
      try {
        await privacy(enabled);
        protectionApplied = enabled;
      } catch (error) {
        protectionApplied = null;
        throw error;
      }
    });
    protectionQueue = next;
    return next;
  }

  async function persistPreference(userId: string, enabled: boolean) {
    const write = writePreference(userId, enabled);
    preferenceWrites.set(userId, write);
    try {
      await write;
    } finally {
      if (preferenceWrites.get(userId) === write) preferenceWrites.delete(userId);
    }
  }

  async function load(userId: string | null) {
    const revision = ++identityRevision;
    resumeUntil = null;
    publish({
      userId, preference: userId ? 'loading' : 'off', locked: Boolean(userId), privacyReady: !userId && !synchronizePrivacyOnStart,
      canAuthenticate: null, busy: null, savingPreference: false, error: null,
    });
    if (!userId) {
      await syncSignedOutPrivacy(revision);
      return;
    }
    try {
      // A switch back to this reader must not expose a preference older
      // than a write already submitted to the keystore on their behalf.
      const pendingWrite = preferenceWrites.get(userId);
      if (pendingWrite) {
        await pendingWrite.catch(() => {});
        if (revision !== identityRevision) return;
      }
      const enabled = await readPreference(userId);
      if (revision !== identityRevision) return;
      const canAuthenticate = await supported().catch(() => null);
      if (revision !== identityRevision) return;
      try {
        await configurePrivacy(enabled, revision);
      } catch {
        if (revision === identityRevision) {
          publish({
            preference: enabled ? 'on' : 'off', locked: enabled, privacyReady: false, canAuthenticate,
            error: 'Could not update screen privacy. Try again.',
          });
        }
        return;
      }
      if (revision === identityRevision) {
        publish({ preference: enabled ? 'on' : 'off', locked: enabled, privacyReady: true, canAuthenticate });
      }
    } catch {
      if (revision === identityRevision) {
        publish({ preference: 'unavailable', error: 'Could not read your device lock setting. Try again.' });
      }
    }
  }

  async function syncSignedOutPrivacy(revision: number) {
    try {
      await configurePrivacy(false, revision);
      if (synchronizePrivacyOnStart && revision === identityRevision) publish({ privacyReady: true });
    } catch {
      // The native cover remains in place until a later sync succeeds.
    }
  }

  function updateAppState(next: DeviceAppState) {
    if (next === state.appState) return;
    if (next === 'background') {
      backgroundRevision += 1;
      resumeUntil = null;
      // An enable operation can still be saving when the app returns.
      const shouldLock = state.preference === 'on' || state.busy === 'enable';
      publish({ appState: next, ...(shouldLock ? { locked: true } : {}) });
    } else if (next === 'active') {
      const resumeVerified = resumeUntil !== null && now() <= resumeUntil && state.preference === 'on';
      resumeUntil = null;
      publish({ appState: next, ...(resumeVerified ? { locked: false } : {}) });
    } else {
      publish({ appState: next });
    }
  }

  function observeNativeResume(generation: number) {
    if (!Number.isSafeInteger(generation) || generation <= (state.nativeResumeGeneration ?? 0)) return;
    // UIKit reports a real background even if AppState delivery was suspended.
    // A biometric result from before it cannot release this generation's lock.
    backgroundRevision += 1;
    resumeUntil = null;
    const shouldLock = state.preference === 'on' || state.busy === 'enable';
    publish({ nativeResumeGeneration: generation, ...(shouldLock ? { locked: true } : {}) });
  }

  function cancelUnlock() {
    resumeUntil = null;
    cancelPendingUnlock?.();
  }

  async function action(kind: DeviceLockAction) {
    const { userId, preference, locked, privacyReady } = state;
    const allowed = kind === 'enable' ? preference === 'off'
      : preference === 'on' && (kind === 'unlock' ? privacyReady && locked : !locked || !privacyReady);
    if (!userId || state.appState !== 'active' || !allowed || state.busy || pendingPrompt) return;
    const revision = identityRevision;
    const requestedBackground = backgroundRevision;
    let canceled = false;
    const cancel = kind === 'unlock' ? () => { canceled = true; } : null;
    if (cancel) cancelPendingUnlock = cancel;
    const prompt = {};
    pendingPrompt = prompt;
    const releasePrompt = () => {
      if (pendingPrompt === prompt) pendingPrompt = null;
    };
    publish({ busy: kind, error: null });
    try {
      const capable = await supported();
      if (canceled || revision !== identityRevision || state.appState !== 'active' || requestedBackground !== backgroundRevision) return;
      publish({ canAuthenticate: capable });
      if (!capable) {
        publish({ error: authenticationMessage('not_enrolled') });
        return;
      }
      const verification = await authenticate(kind);
      releasePrompt();
      if (canceled || revision !== identityRevision) return;
      if (!verification.success) {
        publish({ error: authenticationMessage(verification.error) });
        return;
      }
      // Android 10 and earlier can open a separate device-credential
      // activity. A second background, or any on other systems, interrupts
      // the original request even if a stale positive result later arrives.
      if (backgroundRevision - requestedBackground > (usesSeparateCredentialActivity ? 1 : 0)) {
        publish({ error: 'Device authentication was interrupted. Try again.' });
        return;
      }
      const authenticatedAt = now();
      const authenticatedBackground = backgroundRevision;

      // The system prompt has closed. Saving a lock setting can take longer
      // than local sign-out, and a replacement reader can use their own prompt.
      if (kind !== 'unlock') publish({ savingPreference: true });
      if (kind === 'enable') {
        await configurePrivacy(true, revision);
        if (revision !== identityRevision) return;
        try {
          await persistPreference(userId, true);
        } catch (error) {
          await configurePrivacy(false, revision).catch(() => {});
          throw error;
        }
      } else if (kind === 'disable') {
        await persistPreference(userId, false);
        if (revision !== identityRevision) return;
        try {
          await configurePrivacy(false, revision);
        } catch {
          if (revision === identityRevision) {
            publish({
              preference: 'off', locked: false, privacyReady: false,
              error: 'Device lock is off. Screen privacy could not be reset. Try again.',
            });
          }
          return;
        }
      }
      if (revision !== identityRevision) return;
      const staysLocked = kind !== 'disable' &&
        (authenticatedBackground !== backgroundRevision || state.appState !== 'active');
      resumeUntil = staysLocked && authenticatedBackground === backgroundRevision
        ? authenticatedAt + RESUME_AFTER_PROMPT_MS : null;
      publish({ preference: kind === 'disable' ? 'off' : 'on', privacyReady: true, locked: staysLocked });
    } catch {
      if (!canceled && revision === identityRevision) {
        publish({ error: kind === 'unlock' ? 'Could not verify your device. Try again.'
          : 'Could not change the device lock setting. Try again.' });
      }
    } finally {
      if (cancel && cancelPendingUnlock === cancel) cancelPendingUnlock = null;
      releasePrompt();
      if (revision === identityRevision) {
        publish({ busy: null, savingPreference: false, ...(state.preference === 'off' ? { locked: false } : {}) });
      }
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setUser(userId: string | null) {
      if (userId !== state.userId) return load(userId);
      if (!userId && synchronizePrivacyOnStart && !state.privacyReady) {
        return syncSignedOutPrivacy(identityRevision);
      }
      return Promise.resolve();
    },
    updateAppState,
    observeNativeResume,
    action,
    cancelUnlock,
    lockNow(userId: string) {
      if (!canLockDeviceNow(state, userId)) return false;
      cancelUnlock();
      publish({ locked: true, error: null });
      return true;
    },
    retry() {
      return state.busy ? Promise.resolve() : load(state.userId);
    },
  };
}
