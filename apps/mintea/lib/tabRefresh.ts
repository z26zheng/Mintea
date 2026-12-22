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
const relays = new WeakMap<Monitor, { cache: QueryClient; publish: () => void; queueRefresh: () => void }>();
const pendingSuccesses = new WeakSet<Monitor>();

function relayPendingSuccess(monitor: Monitor) {
  const { cache, status } = monitor.getSnapshot();
  const relay = relays.get(monitor);
  if (status !== 'ready' || relay?.cache !== cache || !pendingSuccesses.delete(monitor)) return;
  relay.publish();
  relay.queueRefresh();
}

export function createTabRefreshMutationCache() {
  const cache = new MutationCache({
    onSuccess: (_result, _inputs, _context, mutation) => {
      if (mutation.meta?.shareChanges === false) return;
      const monitor = mutationOwners.get(cache);
      if (!monitor) return;
      const current = monitor.getSnapshot().cache;
      if (current.getMutationCache() === cache) {
        // Publish before the mutation's own success handler can replace the cache.
        relays.get(monitor)?.publish();
      } else {
        // A different write can replace the cache while this save is in flight.
        // Its old success handler invalidates the retired cache, so the current
        // monitor must recheck access and refresh its own queries.
        pendingSuccesses.add(monitor);
        relayPendingSuccess(monitor);
      }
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
      // A unique pulse also works if an interrupted tab left the key in storage.
      storage.setItem(channelName, prefix + Math.random().toString(36).slice(2));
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
  cache: QueryClient,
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
  const mutations = cache.getMutationCache();
  // An in-flight mutation can outlive this listener. The weak key retains
  // only the original monitor, which is replaced on an auth scope change.
  mutationOwners.set(mutations, monitor);
  const publish = () => {
    if (disposed || monitor.getSnapshot().cache !== cache) return;
    try {
      channel?.postMessage(signal);
    } catch {
      // A closed transport must not turn a successful save into a failed one.
    }
  };
  const flush = () => {
    if (!queued || disposed || timer !== undefined) return;
    const state = monitor.getSnapshot();
    // A hidden or disconnected tab waits for its next successful access
    // check. A replacement cache loads the new scope from scratch.
    if (state.cache !== cache || state.status !== 'ready') return;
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
      await monitor.verifyAfterReturn();
      if (latest !== timer) return;
      timer = undefined;
      flush();
    }, delayMs);
    timer = latest;
  };
  const relay = { cache, publish, queueRefresh };
  relays.set(monitor, relay);
  const detachAccess = monitor.subscribe(() => {
    relayPendingSuccess(monitor);
    flush();
  });
  if (channel) channel.onmessage = (event) => {
    if (event.data === signal) queueRefresh();
  };
  relayPendingSuccess(monitor);

  return () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    detachAccess();
    if (relays.get(monitor) === relay) relays.delete(monitor);
    channel?.close();
  };
}
