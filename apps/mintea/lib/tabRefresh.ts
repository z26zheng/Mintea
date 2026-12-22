import type { QueryClient } from '@tanstack/react-query';
import type { createAccountAccessMonitor } from './accountAccess';

type Monitor = ReturnType<typeof createAccountAccessMonitor<QueryClient>>;
type Channel = Pick<BroadcastChannel, 'postMessage' | 'close' | 'onmessage'>;

const signal = 'refresh';

/**
 * Another tab can edit a ledger without changing the viewer's access. Send a
 * hint only. No identifiers, credentials, results, inputs or cache keys leave
 * this tab. Each recipient reads its own data under the current RLS policies.
 */
export function linkTabRefresh(
  monitor: Monitor,
  cache: QueryClient,
  connect: () => Channel = () => new BroadcastChannel('mintea:changes:v1'),
  delayMs = 180,
) {
  let channel: Channel;
  try {
    channel = connect();
  } catch {
    // Private browsing and embedded contexts may disallow BroadcastChannel.
    return;
  }
  let queued = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const detachMutations = cache.getMutationCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success'
        || event.mutation.meta?.shareChanges === false) return;
    try {
      channel.postMessage(signal);
    } catch {
      // A closed transport must not turn a successful save into a failed one.
    }
  });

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
      await monitor.verify();
      if (latest !== timer) return;
      timer = undefined;
      flush();
    }, delayMs);
    timer = latest;
  };

  return () => {
    disposed = true;
    clearTimeout(timer);
    detachAccess();
    detachMutations();
    channel.close();
  };
}
