import type { ImperativeRouter } from 'expo-router';
import type { NavigationAction } from 'expo-router/react-navigation';

type Destination = '/(tabs)/notifications' | {
  pathname: '/(tabs)/transactions' | '/(tabs)/bills';
  params: Record<string, string | undefined>;
};
type Scope = { userId: string; monitor: object; revision: number };
type Stack = {
  key?: string;
  index?: number;
  routes: readonly { key?: string; name: string; state?: Stack }[];
};
type TabRouter = Pick<ImperativeRouter, 'navigate' | 'dismissTo'>;

const editors = new Set([
  'transaction/new', 'transaction/[id]', 'account/new', 'account/[id]',
  'account/history', 'account/reconcile', 'account/new-property', 'import', 'import/index',
]);
const removalToken = Symbol('native tab handoff');
export type NativeTabRemoval = NavigationAction & { [removalToken]: object };
type Step = { routeKey: string; token: object; priorRoute?: string; terminal: boolean; confirmed?: NativeTabRemoval };
type Handoff = { destination: Destination; scope: Scope; expiresAt: number; origin: string; step?: Step };

function activeRoute(stack: Stack) {
  return stack.routes[stack.index ?? stack.routes.length - 1];
}

function appStack(root: Stack) {
  const route = activeRoute(root);
  return route?.name === '__root' ? route.state : root;
}

function hasEditor(stack: Stack) {
  const active = stack.routes.slice(0, (stack.index ?? stack.routes.length - 1) + 1);
  const tabs = active.findLastIndex(({ name }) => name === '(tabs)');
  return active.slice(tabs + 1).some(({ name }) => editors.has(name));
}

export function isNativeTabRemoval(action: NavigationAction): action is NativeTabRemoval {
  return removalToken in action;
}

export function createNativeTabHandoff(now = Date.now) {
  let handoff: Handoff | null = null;
  const listeners = new Set<() => void>();
  const connectedGuards = new Set<string>();
  function publish(next: Handoff | null) {
    handoff = next;
    listeners.forEach((listener) => listener());
  }

  function isCurrent(action: NativeTabRemoval) {
    return !!handoff && handoff.expiresAt > now() && handoff.step?.token === action[removalToken];
  }

  return {
    getSnapshot: () => handoff,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    connectGuard(routeKey: string) {
      connectedGuards.add(routeKey);
      if (handoff) publish({ ...handoff });
      return () => { connectedGuards.delete(routeKey); };
    },
    open(router: TabRouter, root: Stack, destination: Destination, scope: Scope, expiresAt: number) {
      if (expiresAt <= now() || (handoff && handoff.expiresAt > now())) return;
      const stack = appStack(root);
      const route = stack && activeRoute(stack);
      if (!stack || !route?.key || !hasEditor(stack)) {
        router.navigate(destination);
        return;
      }
      publish({ destination, scope, expiresAt, origin: route.key });
    },
    expire(expected: Handoff) {
      if (expected === handoff && expected.expiresAt <= now()) publish(null);
    },
    isCurrent,
    resolve(action: NativeTabRemoval, confirmed: boolean) {
      if (!handoff?.step || !isCurrent(action)) return;
      publish(confirmed ? { ...handoff, step: { ...handoff.step, confirmed: action } } : null);
    },
    advance(root: Stack, scope: Scope | null, ready: boolean, router: TabRouter, dispatch: (action: NavigationAction) => void) {
      const current = handoff;
      if (!current) return;
      if (current.expiresAt <= now() || !scope || current.scope.userId !== scope.userId ||
          current.scope.monitor !== scope.monitor || current.scope.revision !== scope.revision) {
        publish(null);
        return;
      }
      if (!ready) return;
      const stack = appStack(root);
      const route = stack && activeRoute(stack);
      if (!stack?.key || !route?.key) return;
      // Activity detaches the actual prevent-remove listener with the scene.
      if (editors.has(route.name) && !connectedGuards.has(route.key)) return;
      const { step, destination } = current;
      if (step?.routeKey === route.key) {
        if (step.confirmed) {
          publish({ ...current, step: { ...step, confirmed: undefined } });
          dispatch(step.confirmed);
        }
        return;
      }
      if ((!step && route.key !== current.origin) || (step && !step.terminal && route.key !== step.priorRoute)) {
        // Another navigation took over, such as a successful save opening its receipt.
        publish(null);
        return;
      }
      if (!hasEditor(stack)) {
        publish(null);
        if (step?.terminal) return;
        if (route.name === '(tabs)') router.navigate(destination);
        else router.dismissTo(destination);
        return;
      }

      // POP_TO would ask lower editors to discard before they could receive
      // focus. Ask the top editor to leave, then wait for the new top route.
      const index = stack.index ?? stack.routes.length - 1;
      const terminal = index === 0;
      const token = {};
      const pathname = typeof destination === 'string' ? destination : destination.pathname;
      const payload = terminal ? { name: '(tabs)', params: { screen: pathname.split('/').at(-1),
        params: typeof destination === 'string' ? undefined : destination.params } } : { count: 1 };
      const action: NativeTabRemoval = {
        type: terminal ? 'REPLACE' : 'POP', payload, target: stack.key, source: route.key, [removalToken]: token,
      };
      publish({ ...current, step: { routeKey: route.key, token, priorRoute: stack.routes[index - 1]?.key, terminal } });
      dispatch(action);
    },
  };
}

export const nativeTabHandoff = createNativeTabHandoff();
