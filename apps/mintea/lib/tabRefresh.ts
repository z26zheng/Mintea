import { MutationCache, type QueryClient } from '@tanstack/react-query';
import type { createAccountAccessMonitor } from './accountAccess';

type Monitor = ReturnType<typeof createAccountAccessMonitor<QueryClient>>;
type Channel = {
  postMessage: (data: string) => void;
  close: () => void;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
};
type Browser = Pick<Window, 'localStorage' | 'addEventListener' | 'removeEventListener'>;

const signal = 'refresh';
const channelName = 'mintea:changes:v1';
const mutationOwners = new WeakMap<MutationCache, Monitor>();
const relays = new WeakMap<Monitor, { publish: () => void; queueRefresh: () => void }>();

function announceChange(cache: MutationCache) {
  const monitor = mutationOwners.get(cache);
  if (!monitor) return;
  const relay = relays.get(monitor);
  if (!relay) return;
  // Publish before the mutation's own handler can invalidate its cache.
  relay.publish();
  if (monitor.getSnapshot().cache.getMutationCache() !== cache) {
    // Another write can replace the cache while this save is in flight.
    // The retired cache's handler cannot invalidate the current one.
    relay.queueRefresh();
  }
}

export function createTabRefreshMutationCache() {
  const cache: MutationCache = new MutationCache({
    onSuccess: (_result, _inputs, _context, mutation) => {
      if (mutation.meta?.shareChanges !== false) announceChange(cache);
    },
    onError: (_error, _inputs, _context, mutation) => {
      // A disconnected response does not say whether the server committed.
      // Opt in only for writes whose reader must check even after failure.
      if (mutation.meta?.refreshOnError === true && mutation.meta.shareChanges !== false) announceChange(cache);
    },
  });
  return cache;
}

export function connectTabRefreshChannel(browser: Browser = window, open: () => Channel = () => new BroadcastChannel(channelName)): Channel {
  try {
    return open();
  } catch {
    // Some browsers and embedded contexts support storage events only.
  }

  const storage = browser.localStorage;
  const prefix = signal + ':';
  function receive(event: StorageEvent) {
    if (event.storageArea === storage && event.key === channelName && event.newValue?.startsWith(prefix)) {
      channel.onmessage?.(new MessageEvent('message', { data: signal }));
    }
  }
  const channel: Channel = {
    onmessage: null,
    postMessage() {
      // A fixed, temporary marker also works if an interrupted tab left it behind.
      storage.removeItem(channelName);
      storage.setItem(channelName, prefix);
      storage.removeItem(channelName);
    },
    close() { browser.removeEventListener('storage', receive); },
  };
  browser.addEventListener('storage', receive);
  return channel;
}

/**
 * Another tab can edit a ledger without changing the viewer's access. Send a
 * hint only. No identifiers, credentials, results, inputs or cache keys leave
 * this tab. Each recipient reads its own data under the current RLS policies.
 */
export function linkTabRefresh(
  monitor: Monitor,
  connect: () => Channel = connectTabRefreshChannel,
  delayMs = 180,
) {
  let channel: Channel | undefined;
  try {
    channel = connect();
  } catch {
    // Local revalidation still works when the browser disables both transports.
  }
  let queued = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function registerCache() {
    // A save can finish on a retired cache. Map each cache to its original
    // monitor, and register replacements before React renders.
    mutationOwners.set(monitor.getSnapshot().cache.getMutationCache(), monitor);
  }
  registerCache();
  const publish = () => {
    if (disposed) return;
    try {
      channel?.postMessage(signal);
    } catch {
      // A closed transport must not turn a successful save into a failed one.
    }
  };
  const flush = () => {
    if (!queued || disposed || timer !== undefined) return;
    const { cache, status } = monitor.getSnapshot();
    // A hidden or disconnected tab waits for its next successful access check.
    if (status !== 'ready') return;
    queued = false;
    void cache.invalidateQueries({
      predicate: ({ queryKey: [resource] }) =>
        resource !== 'personal-plans' && resource !== 'initial-reporting-zone',
    });
  };
  const queueRefresh = () => {
    if (disposed) return;
    queued = true;
    clearTimeout(timer);
    const latest = setTimeout(async () => {
      if (disposed) return;
      // Coalesce messages and recheck access before asking mounted screens
      // to refetch. A successful check with an unchanged scope is silent.
      // An older in-flight check may have missed this write even if it
      // changes the cache. Verify again before refreshing the current scope.
      await monitor.verifyAfterReturn({ repeatAfterRotation: true });
      if (latest !== timer) return;
      timer = undefined;
      flush();
    }, delayMs);
    timer = latest;
  };
  const relay = { publish, queueRefresh };
  relays.set(monitor, relay);
  const detachAccess = monitor.subscribe(() => {
    registerCache();
    flush();
  });
  if (channel) channel.onmessage = (event) => {
    if (event.data === signal) queueRefresh();
  };
  return () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    detachAccess();
    if (relays.get(monitor) === relay) relays.delete(monitor);
    channel?.close();
  };
}
