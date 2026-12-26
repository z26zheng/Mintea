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
  if (cached !== null || platform === 'android') return cached;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Expo's cache and live events are the primary paths. A delayed legacy
    // link must not hold or replace a clean launch after the fallback expires.
    const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 5_000); });
    return await Promise.race([links.getInitialURL(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export type SocialProvider = 'google' | 'apple';

export function socialProviders(platform: string, flags?: {
  androidGoogle?: unknown;
  iosGoogleAndApple?: unknown;
  webGoogle?: boolean;
}): readonly SocialProvider[] {
  if (platform === 'web') return flags?.webGoogle === false ? [] : ['google'];
  if (platform === 'android' && flags?.androidGoogle === true) return ['google'];
  if (platform === 'ios' && flags?.iosGoogleAndApple === true) return ['google', 'apple'];
  return [];
}

export const NATIVE_OAUTH_CALLBACK = 'mintea://auth/native-callback';
export const NATIVE_OAUTH_TTL_MS = 10 * 60_000;
const ATTEMPT_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Expo Router can receive either spelling, or a path without its scheme. The
// raw OS URL is handled by AuthProvider and must stay out of navigation state.
export function isNativeOAuthPath(url: string): boolean {
  return /^(?:mintea:\/\/\/?|\/)auth\/native-callback\/?(?:[?#].*)?$/i.test(url);
}

export function readNativeOAuthReturn(url: string) {
  if (!isNativeOAuthPath(url) || !url.startsWith('mintea://')) return null;
  const { searchParams, hash } = new URL(url);
  const attempts = searchParams.getAll('attempt');
  const flows = searchParams.getAll('flow');
  if (attempts.length !== 1 || !ATTEMPT_ID.test(attempts[0]!) || flows.length !== 1 || flows[0] !== 'oauth') return null;

  const fragment = new URLSearchParams(hash.slice(1));
  if (fragment.has('attempt') || fragment.has('flow')) return null;
  const has = (key: string) => searchParams.has(key) || fragment.has(key);
  const codes = searchParams.getAll('code');
  const valid = codes.length === 1 && codes[0] && !fragment.has('code') && ![
    'error', 'error_code', 'error_description', 'access_token', 'refresh_token',
    'provider_token', 'provider_refresh_token', 'type',
  ].some(has);
  return { attempt: attempts[0]!, code: valid ? codes[0]! : null };
}

/** Expo reports an Android Activity resume as dismissal before its URL event can arrive. */
export function watchAndroidAuthReturn(attempt: string, readCached: () => string | null) {
  let received: string | null = null;
  let stopWaiting: ((url: string | null) => void) | undefined;
  let remainingTime: (() => number) | undefined;
  let canceled = false;
  const matches = (url: string | null) => Boolean(url && readNativeOAuthReturn(url)?.attempt === attempt);
  const cached = () => {
    const url = readCached();
    return matches(url) ? url : null;
  };

  return {
    receive(url: string) {
      if (!matches(url)) return true;
      if (canceled) return false;
      if (received) return url === received;
      // Android can suspend JS timers when the app stops being active again.
      if (remainingTime && remainingTime() <= 0) {
        stopWaiting?.(null);
        return false;
      }
      received = url;
      stopWaiting?.(url);
      return true;
    },
    afterDismiss() {
      if (canceled) return Promise.resolve(null);
      const known = received ?? cached();
      if (known) return Promise.resolve(known);
      const windowMs = 750;
      const expires = performance.now() + windowMs;
      const wallExpires = Date.now() + windowMs;
      const remaining = () => Math.min(expires - performance.now(), wallExpires - Date.now());
      remainingTime = remaining;
      return new Promise<string | null>((resolve) => {
        // Expo's native intent cache and React Native's URL event are independent.
        // Read the cache during the window in case the event is never delivered.
        function readWhileOpen() {
          const url = remaining() >= 0 ? cached() : null;
          return remaining() >= 0 ? url : null;
        }

        function checkCache() {
          const url = readWhileOpen();
          if (url || remaining() <= 0) stopWaiting?.(url);
          else poll = setTimeout(checkCache, 100);
        }

        let poll = setTimeout(checkCache, 100);
        const cutoff = setTimeout(() => stopWaiting?.(readWhileOpen()), windowMs);
        stopWaiting = (url) => {
          clearTimeout(poll);
          clearTimeout(cutoff);
          stopWaiting = undefined;
          received = url;
          resolve(url);
        };
      });
    },
    cancel() {
      canceled = true;
      received = null;
      stopWaiting?.(null);
    },
  };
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

/** Retire a callback's UI and continuation while its isolated request winds down. */
export function createNativeReturnScopes() {
  const active = new Map<AbortController, string | null>();
  return {
    run(attempt: string | null, work: (signal: AbortSignal) => Promise<void>) {
      const controller = new AbortController();
      const { signal } = controller;
      active.set(controller, attempt);
      let retire: (() => void) | undefined;
      const canceled = new Promise<void>((resolve) => {
        retire = resolve;
        signal.addEventListener('abort', retire, { once: true });
      });
      return Promise.race([work(signal), canceled]).finally(() => {
        if (retire) signal.removeEventListener('abort', retire);
        active.delete(controller);
      });
    },
    cancel(attempt?: string) {
      for (const [controller, id] of active) {
        if (!attempt || id === attempt) controller.abort();
      }
    },
  };
}

/**
 * Startup Linking.getInitialURL and the running-app event can deliver the same
 * one-time code. Remember short-lived fingerprints of completed links. The
 * caller owns the one-time verifier and consumes it before sending the exchange.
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
