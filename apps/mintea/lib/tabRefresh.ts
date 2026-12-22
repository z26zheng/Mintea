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
const publishers = new WeakMap<MutationCache, () => void>();

export function createTabRefreshMutationCache() {
  const cache = new MutationCache({
    onSuccess: (_result, _inputs, _context, mutation) => {
      // A local onSuccess can invalidate account access and replace this cache
      // before TanStack emits its final success event.
      if (mutation.meta?.shareChanges !== false) publishers.get(cache)?.();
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
  let channel: Channel;
  try {
    channel = connect();
  } catch {
    // The browser may disable both transports.
    return;
  }
  let queued = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const mutations = cache.getMutationCache();
  const publish = () => {
    if (disposed || monitor.getSnapshot().cache !== cache) return;
    try {
      channel.postMessage(signal);
    } catch {
      // A closed transport must not turn a successful save into a failed one.
    }
  };
  publishers.set(mutations, publish);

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
  const detachAccess = monitor.subscribe(flush);
  channel.onmessage = (event) => {
    if (event.data !== signal || disposed) return;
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

  return () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    detachAccess();
    if (publishers.get(mutations) === publish) publishers.delete(mutations);
    channel.close();
  };
}
