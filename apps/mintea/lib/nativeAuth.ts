/** Supabase starts a timer outside the browser. Restrict it to the foreground. */
type Renewal = {
  startAutoRefresh(): Promise<void>;
  stopAutoRefresh(): Promise<void>;
};
type Visibility = {
  currentState: string | null;
  addEventListener(event: 'change', change: (state: string) => void): { remove(): void };
};

export function watchNativeTokenRefresh(auth: Renewal, app: Visibility) {
  let pending = Promise.resolve();
  let requested: boolean | null = null;
  let generation = 0;
  function update(state: string | null) {
    const active = state === 'active';
    if (requested === active) return;
    requested = active;
    const ticket = ++generation;
    pending = pending.then(async () => {
      if (generation !== ticket) return;
      if (active) await auth.startAutoRefresh();
      else await auth.stopAutoRefresh();
    }).catch(() => {
      // A later visibility change should retry, even for the same state.
      if (generation === ticket) requested = null;
    });
  }
  const subscription = app.addEventListener('change', update);
  update(app.currentState);
  return () => {
    subscription.remove();
    update('background');
    return pending;
  };
}

/** Expo caches the Activity intent or UIKit scene URL before Mintea starts. */
export async function initialNativeUrl(platform: string, links: {
  getInitialURL(): Promise<string | null>;
  getLinkingURL(): string | null;
}): Promise<string | null> {
  const cached = links.getLinkingURL();
  // React Native's Android initial URL waits for an Activity; an ordinary
  // launch with no link must still restore the session if that read stalls.
  return cached ?? (platform === 'android' ? null : links.getInitialURL());
}

type MobileCrypto = {
  getRandomValues?: (values: Uint32Array<ArrayBuffer>) => Uint32Array<ArrayBuffer>;
  randomUUID?: () => string;
  subtle?: { digest?: (algorithm: AlgorithmIdentifier, data: BufferSource) => Promise<ArrayBuffer> };
};

/**
 * Hermes may lack Web Crypto. Supply the three operations used by Mintea and
 * Supabase PKCE with Expo's OS-backed implementation. Preserve browser and
 * device implementations and reject unsupported digests explicitly.
 */
export function installNativeAuthPrimitives(
  target: { crypto?: MobileCrypto },
  native: {
    getRandomValues(values: Uint32Array<ArrayBuffer>): Uint32Array<ArrayBuffer>;
    randomUUID(): string;
    sha256(data: BufferSource): Promise<ArrayBuffer>;
  },
) {
  const crypto = target.crypto ??= {};
  crypto.getRandomValues ??= native.getRandomValues;
  crypto.randomUUID ??= native.randomUUID;
  const subtle = crypto.subtle ??= {};
  subtle.digest ??= async (algorithm, data) => {
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    if (name.toUpperCase() !== 'SHA-256') throw new Error('Unsupported digest on this device.');
    return native.sha256(data);
  };
}

/**
 * Startup Linking.getInitialURL and the running-app event can deliver the same
 * one-time code. Serialize exchanges, retaining only short-lived fingerprints
 * of completed links. An interrupted exchange may be retried.
 */
export function createNativeLinkQueue(now = Date.now) {
  const seen = new Map<string, number>();
  let pending = Promise.resolve();
  return (fingerprint: () => Promise<string>, exchange: () => Promise<boolean>, isCurrent = () => true) => {
    const result = pending.then(async () => {
      if (!isCurrent()) return;
      const key = await fingerprint();
      if (!isCurrent()) return;
      const time = now();
      for (const [id, until] of seen) if (until <= time) seen.delete(id);
      if (seen.has(key)) return;
      if (await exchange()) {
        if (seen.size >= 8) seen.delete(seen.keys().next().value!);
        seen.set(key, now() + 60_000);
      }
    });
    pending = result.catch(() => {});
    return result;
  };
}
