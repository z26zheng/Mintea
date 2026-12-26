import { useEffect, useMemo } from 'react';

// Import only the route module. Asking the navigator to preload a screen
// would mount its queries and effects before the reader actually opened it.
const pages = new Map<string, () => Promise<unknown>>([
  ['dashboard', () => import('../../app/(tabs)/dashboard')],
  ['accounts', () => import('../../app/(tabs)/accounts')],
  ['transactions', () => import('../../app/(tabs)/transactions')],
  ['budget', () => import('../../app/(tabs)/budget')],
  ['bills', () => import('../../app/(tabs)/bills')],
  ['plan', () => import('../../app/(tabs)/plan')],
  ['reports', () => import('../../app/(tabs)/reports')],
  ['credit', () => import('../../app/credit')],
  ['help', () => import('../../app/help')],
  ['notifications', () => import('../../app/(tabs)/notifications')],
  ['settings', () => import('../../app/(tabs)/settings')],
  ['more', () => import('../../app/(tabs)/more')],
  ['family', () => import('../../app/family/index')],
  ['holdings', () => import('../../app/holdings/index')],
]);

function mayPrepare() {
  if (document.visibilityState !== 'visible' || !navigator.onLine) return false;
  const network = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  return !network?.saveData && !['slow-2g', '2g'].includes(network?.effectiveType ?? '');
}

/** Wait for a deliberate hover or keyboard stop, and cancel on departure.
 * A press gets a head start on the download immediately. Metro shares the
 * request with the router and evicts a failed request so navigation can retry.
 */
export function usePageIntent(current: string | undefined) {
  const intent = useMemo(() => {
    let pending: { route: string; timer: ReturnType<typeof setTimeout> } | undefined;
    function cancel() {
      if (pending) clearTimeout(pending.timer);
      pending = undefined;
    }
    function forPage(route: string) {
      const load = pages.get(route);
      if (!load || route === current) return {};
      const prepare = () => {
        cancel();
        if (mayPrepare()) void load().catch(() => {});
      };
      function enter() {
        cancel();
        pending = { route, timer: setTimeout(prepare, 100) };
      }
      function leave() {
        if (pending?.route === route) cancel();
      }
      return { onFocus: enter, onBlur: leave, onHoverIn: enter, onHoverOut: leave, onPressIn: prepare };
    }
    return { forPage, cancel };
  }, [current]);
  useEffect(() => intent.cancel, [intent]);
  return intent.forPage;
}
