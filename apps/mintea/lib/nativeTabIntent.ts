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
type Step = { routeKey: string; token: object; priorRoute?: string; terminalDestination?: Destination; confirmed?: NativeTabRemoval };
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

function sameScope(left: Scope, right: Scope | null) {
  return right !== null && left.userId === right.userId && left.monitor === right.monitor && left.revision === right.revision;
}

function terminalPayload(destination: Destination) {
  const pathname = typeof destination === 'string' ? destination : destination.pathname;
  return { name: '(tabs)', params: { screen: pathname.split('/').at(-1),
    params: typeof destination === 'string' ? undefined : destination.params } };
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
      const time = now();
      if (expiresAt <= time) return;
      if (handoff && handoff.expiresAt > time && sameScope(handoff.scope, scope)) {
        // The existing discard decision can authorize leaving the same draft
        // for a different destination. Keep that review and its removal token.
        publish({ ...handoff, destination, expiresAt });
        return;
      }
      const stack = appStack(root);
      const route = stack && activeRoute(stack);
      if (!stack || !route?.key || !hasEditor(stack)) {
        if (handoff) publish(null);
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
      if (current.expiresAt <= now() || !sameScope(current.scope, scope)) {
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
          const terminalDestination = step.terminalDestination ? destination : undefined;
          publish({ ...current, step: { ...step, terminalDestination, confirmed: undefined } });
          dispatch(terminalDestination ? { ...step.confirmed, payload: terminalPayload(terminalDestination) } : step.confirmed);
        }
        return;
      }
      if ((!step && route.key !== current.origin) || (step && !step.terminalDestination && route.key !== step.priorRoute)) {
        // Another navigation took over, such as a successful save opening its receipt.
        publish(null);
        return;
      }
      if (!hasEditor(stack)) {
        publish(null);
        if (step?.terminalDestination && (step.terminalDestination === destination || route.name !== '(tabs)')) return;
        if (route.name === '(tabs)') router.navigate(destination);
        else router.dismissTo(destination);
        return;
      }

      // POP_TO would ask lower editors to discard before they could receive
      // focus. Ask the top editor to leave, then wait for the new top route.
      const index = stack.index ?? stack.routes.length - 1;
      const terminalDestination = index === 0 ? destination : undefined;
      const token = {};
      const action: NativeTabRemoval = {
        type: terminalDestination ? 'REPLACE' : 'POP', payload: terminalDestination ? terminalPayload(terminalDestination) : { count: 1 },
        target: stack.key, source: route.key, [removalToken]: token,
      };
      publish({ ...current, step: { routeKey: route.key, token, priorRoute: stack.routes[index - 1]?.key, terminalDestination } });
      dispatch(action);
    },
  };
}

export const nativeTabHandoff = createNativeTabHandoff();
