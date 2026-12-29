export const PUSH_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const PUSH_CHANNEL = 'mintea-alerts';
export const PUSH_TAP_TTL_MS = 60_000;

export type PushReader = { userId: string; sessionId: string };
export type PushBinding = PushReader & { id: string; proof: string; phase: 'pending' | 'active' | 'revoking' };
type PushSnapshot = {
  binding: PushBinding | null;
  busy: boolean;
  loaded: boolean;
  enrollmentError: { reader: PushReader; message: string } | null;
  removalFailed: boolean;
  permissionDeniedFor: PushReader | null;
};
type Registration = {
  waitForPermissionReturn?: () => Promise<boolean>;
  reserve: (id: string, installationId: string, proof: string) => Promise<boolean>;
  activate: (id: string, token: string) => Promise<boolean>;
};

export function samePushReader(a: PushReader | null, b: PushReader | null): boolean {
  return Boolean(a && b && a.userId === b.userId && a.sessionId === b.sessionId);
}

export function pushDeliveryId(data: unknown): string | null {
  if (!data || typeof data !== 'object' || !('deliveryId' in data)) return null;
  return typeof data.deliveryId === 'string' && PUSH_ID.test(data.deliveryId) ? data.deliveryId : null;
}

/** The system permission prompt can temporarily suspend the account access check. */
export function waitForPushPermissionReturn(
  status: () => 'ready' | 'waiting' | 'canceled',
  subscribe: (update: () => void) => () => void,
  timeoutMs = 10_000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), timeoutMs);
    const unsubscribe = subscribe(update);
    update();

    function finish(ready: boolean) {
      clearTimeout(timer);
      unsubscribe();
      resolve(ready);
    }

    function update() {
      const next = status();
      if (next !== 'waiting') finish(next === 'ready');
    }
  });
}

export function createPushEnrollment({
  load, save, identifiers, requestPermission, getToken, revokeRemote, registrationAllowed,
}: {
  load: () => Promise<PushBinding | null>;
  save: (binding: PushBinding | null) => Promise<void>;
  identifiers: () => Promise<{ id: string; installationId: string; proof: string }>;
  requestPermission: () => Promise<boolean>;
  getToken: () => Promise<string>;
  revokeRemote: (binding: PushBinding) => Promise<void>;
  registrationAllowed: boolean;
}) {
  let state: PushSnapshot = {
    binding: null, busy: false, loaded: false, enrollmentError: null, removalFailed: false, permissionDeniedFor: null,
  };
  let storage = Promise.resolve<unknown>(undefined);
  let generation = 0;
  let revocation: Promise<boolean> | null = null;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<PushSnapshot>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = storage.then(work);
    storage = next.catch(() => {});
    return next;
  }

  async function ready() {
    if (state.loaded) return;
    await serialize(async () => {
      if (state.loaded) return;
      const binding = await load();
      publish({ binding, loaded: true, removalFailed: binding !== null && state.removalFailed });
    });
  }

  async function change(binding: PushBinding | null) {
    await save(binding);
    publish({ binding, removalFailed: binding !== null && state.removalFailed });
  }

  function revoke() {
    generation += 1;
    if (state.enrollmentError || state.permissionDeniedFor) {
      publish({ enrollmentError: null, permissionDeniedFor: null });
    }
    if (revocation) return revocation;
    const operation = async () => {
      try {
        await ready();
        const binding = await serialize(async () => {
          const current = state.binding;
          if (!current) return null;
          const pending: PushBinding = { ...current, phase: 'revoking' };
          // Block routing immediately, even if the device keystore write fails.
          publish({ binding: pending });
          try { await save(pending); } catch { /* Continue to server revocation. */ }
          return pending;
        });
        if (!binding) return true;
        await revokeRemote(binding);
        await serialize(async () => {
          if (state.binding?.id === binding.id) await change(null);
        });
        return true;
      } catch {
        publish({ removalFailed: true });
        return false;
      }
    };
    revocation = operation().finally(() => { revocation = null; });
    return revocation;
  }

  async function enable(reader: PushReader, registration: Registration, stillCurrent: () => boolean) {
    if (!registrationAllowed || state.busy || revocation || !stillCurrent()) return;
    const request = ++generation;
    const current = () => request === generation && stillCurrent();
    publish({ busy: true, enrollmentError: null, permissionDeniedFor: null });
    let binding: PushBinding | null = null;
    try {
      await ready();
      if (!current() || state.binding) return;
      const { id, installationId, proof } = await identifiers();
      binding = { ...reader, id, proof, phase: 'pending' };
      await serialize(async () => {
        if (current()) await change(binding);
      });
      if (!current()) return;
      if (!await registration.reserve(id, installationId, proof)) {
        if (current()) {
          publish({ enrollmentError: { reader, message: 'Phone notifications are unavailable for this build or session.' } });
        }
        return;
      }
      if (!current()) return;
      if (!await requestPermission()) {
        if (request === generation) publish({ permissionDeniedFor: reader });
        return;
      }
      if (request !== generation ||
          (registration.waitForPermissionReturn && !await registration.waitForPermissionReturn()) || !current()) return;
      const token = await getToken();
      if (!current()) return;
      if (!await registration.activate(id, token)) throw new Error('Device registration did not complete');
      await serialize(async () => {
        if (current() && state.binding?.id === id) await change({ ...reader, id, proof, phase: 'active' });
      });
    } catch {
      if (current()) publish({ enrollmentError: { reader, message: 'Could not enable phone notifications. Try again.' } });
    } finally {
      const { enrollmentError, permissionDeniedFor } = state;
      if (binding && state.binding?.id === binding.id &&
          (state.binding.phase !== 'active' || !current()) && !revocation) {
        const cleanupGeneration = generation + 1;
        const removed = await revoke();
        // Sign-out can join this cleanup while the remote revocation is pending.
        if (removed && generation === cleanupGeneration && (enrollmentError || permissionDeniedFor)) {
          publish({ enrollmentError, permissionDeniedFor });
        }
      }
      publish({ busy: false });
    }
  }

  async function reconcile({
    reader, userId, identityKnown, available, canReconcile, canRenew, getPermission, renew,
  }: {
    reader: PushReader | null;
    userId: string | null;
    identityKnown: boolean;
    available: boolean;
    canReconcile: () => boolean;
    canRenew: () => boolean;
    getPermission: () => Promise<boolean>;
    renew: (id: string) => Promise<boolean>;
  }) {
    try {
      await ready();
      const binding = state.binding;
      if (!binding || !canReconcile()) return;
      if (binding.phase === 'revoking' || !registrationAllowed || !available || (userId && binding.userId !== userId) ||
          (identityKnown && !samePushReader(reader, binding))) {
        // Reconnection can arrive before the earlier offline removal fails.
        const pending = revocation;
        if (pending && (await pending || state.binding?.id !== binding.id || !canReconcile())) return;
        await revoke();
        return;
      }
      if (state.busy) return;
      if (binding.phase === 'pending') {
        await revoke();
        return;
      }
      if (!canRenew() || !samePushReader(reader, binding)) return;
      const request = generation;
      const allowed = await getPermission();
      if (request !== generation || !canRenew()) return;
      if (!allowed || (!await renew(binding.id) && request === generation && canRenew())) await revoke();
    } catch {
      // A transient read failure is retried on the next foreground. The server
      // still checks the live session and the current device lease.
    }
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    enable, reconcile, revoke,
  };
}
