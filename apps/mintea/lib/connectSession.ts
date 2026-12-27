import { useLayoutEffect, useMemo, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { invokeFunction, type MinteaClient } from '@mintea/core';
import { useAccountAccess } from './accountAccessBoundary';
import { useAuth } from './auth';
import { localSessionId } from './authSession';
import { withRequestDeadline } from './requestDeadline';

export type ConnectEndpoint = 'connect-balance' | 'connect-billing';
export type ConnectSession = {
  viewer: string;
  household: string;
  scope: object;
  current: () => boolean;
  visible: () => boolean;
  send: (endpoint: ConnectEndpoint, body: Record<string, unknown>, guard?: () => boolean) => Promise<unknown>;
  refreshBankData: () => void;
};

export function connectClientEnabled() {
  // The public switch only controls discovery. All privileges, quotas and
  // purchase evidence are rechecked on the server, including older clients.
  return process.env.EXPO_PUBLIC_MINTEA_CONNECT === 'true';
}

function foreground() {
  return Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible'
    : AppState.currentState === 'active';
}

type SessionConfig = Omit<ConnectSession, 'send' | 'visible'> & { client: MinteaClient; login: string };

export function connectTransport({ client, login, viewer, household, scope, current, refreshBankData }: SessionConfig): ConnectSession {
  const visible = () => current() && foreground();
  return {
    viewer, household, scope, current, visible, refreshBankData,
    send: (endpoint, body, guard) => withRequestDeadline(async signal => {
      const valid = () => !signal.aborted && current() && (!guard || (visible() && guard()));
      const changed = () => new Error('Verify your current Mintea session.');
      if (!valid()) throw changed();
      const { data, error } = await client.auth.getSession();
      const session = data?.session;
      if (error || !session || session.user.id !== viewer || localSessionId(session) !== login || !valid()) throw changed();
      // Pin the Authorization header even if the SDK switches users while
      // resolving the request. The server compares the expected household.
      const result = await invokeFunction<unknown>(client, endpoint, { ...body, householdId: household },
        { Authorization: 'Bearer ' + session.access_token }, signal);
      if (!current() || signal.aborted) throw changed();
      return result;
    }, 'Could not verify this Connect request.', endpoint === 'connect-balance' ? 35_000 : 25_000),
  };
}

export function useConnectSession(): ConnectSession | null {
  const auth = useAuth();
  const access = useAccountAccess();
  const { client, session, sessionScope } = auth;
  const viewer = auth.queryViewer;
  const login = session ? localSessionId(session) : null;
  const monitor = access?.monitor;
  const revision = access?.revision;
  const household = monitor?.lastVerifiedHousehold();
  const ready = connectClientEnabled() && auth.mfaStatus === 'ready' && !auth.isSigningOut &&
    !auth.isRecoveringPassword && !auth.retainingSession && session?.user.id === viewer &&
    access?.managed && access.status === 'ready' && !access.recoveryExit;
  const live = useRef<typeof auth | null>(null);
  useLayoutEffect(() => {
    live.current = ready ? auth : null;
    return () => { live.current = null; };
  }, [auth, ready]);

  return useMemo(() => {
    if (!ready || !monitor || !household || !login || !viewer) return null;
    const current = () => {
      const state = monitor.getSnapshot();
      return live.current?.sessionScope === sessionScope && live.current.queryViewer === viewer &&
        live.current.isCurrentSession() && state.status === 'ready' && state.revision === revision &&
        !state.recoveryExit && monitor.lastVerifiedHousehold() === household;
    };
    return connectTransport({ client, viewer, household, login, scope: sessionScope, current,
      refreshBankData() {
        if (!current()) return;
        const cache = monitor.getSnapshot().cache;
        void cache.invalidateQueries({ predicate: query =>
          ['accounts', 'plaid-items', 'net-worth', 'financial-chart', 'reports', 'balances', 'connect-plan'].includes(String(query.queryKey[0])),
        }).catch(() => {});
      },
    });
  }, [ready, monitor, revision, household, login, viewer, client, sessionScope]);
}
