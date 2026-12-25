import { useCallback, useRef, useState } from 'react';
import { Platform } from 'react-native';
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import {
  createLinkToken,
  exchangePublicToken,
  plaidConnectionRefreshFeedback,
  profileQuery,
  syncPlaidItem,
  type ExchangeResponse,
  type LinkTokenOptions,
  type PlaidLinkPlatform,
  type PlaidSyncNotice,
} from '@mintea/core';

import { useAuth } from './auth';
import { localSessionId } from './authSession';

const LINK_PLATFORM: PlaidLinkPlatform =
  Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';

export type ConnectStatus =
  | 'idle'
  | 'creating-token'
  | 'awaiting-user'
  | 'exchanging'
  | 'syncing'
  | 'done'
  | 'error';

type ConnectionFeedback = {
  itemId: string;
  notice: PlaidSyncNotice;
  linked: boolean;
  afterReconnect?: boolean;
};

type PlaidLoginScope = { userId: string; householdId: string; sessionId: string };
type BeginOptions = LinkTokenOptions & {
  onPrepared?: (
    link: { linkToken: string; expiration: string; redirectUri: string },
    isCurrent: () => boolean,
  ) => Promise<void>;
};

function usePlaidScope() {
  const { client, session, isCurrentSession, mfaStatus } = useAuth();
  const profile = useQuery({ ...profileQuery(client), enabled: Boolean(session) });
  const userId = session?.user.id;
  const householdId = profile.data?.id === userId ? profile.data?.household_id : undefined;
  return { client, userId, householdId, isCurrentSession, mfaStatus, scopeReady: Boolean(userId && householdId),
    loadingHousehold: !householdId && profile.isFetching };
}

const feedbackKey = (userId?: string, householdId?: string) =>
  ['plaid-connection-feedback', userId, householdId] as const;

async function invalidateBankData(queryClient: QueryClient) {
  // A newly discovered account can also affect planning, saved reports,
  // alerts and recurring estimates. Include derived and viewer-scoped keys.
  await queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[0] !== 'plaid-connection-feedback',
  });
}

async function refreshConnection(
  client: ReturnType<typeof useAuth>['client'],
  itemId: string,
  previous?: PlaidSyncNotice,
  transactionsOnly = false,
  afterReconnect = false,
  accessToken?: string,
) {
  try {
    const result = await syncPlaidItem(client, itemId, { transactionsOnly, ...(afterReconnect ? { afterReconnect } : {}) }, accessToken);
    return plaidConnectionRefreshFeedback(result, { previous, afterReconnect });
  } catch {
    return {
      afterReconnect,
      notice: {
        kind: 'transactions', severity: 'warning', action: 'refresh',
        message: 'Transaction history could not refresh. Try again without reopening Plaid Link.',
      } satisfies PlaidSyncNotice,
    };
  }
}

/** Per-user, per-household feedback survives navigation after a successful Link. */
export function usePlaidConnectionFeedback() {
  const { client, userId, householdId, scopeReady } = usePlaidScope();
  const queryClient = useQueryClient();
  const queryKey = feedbackKey(userId, householdId);
  const mutationKey = ['retry-plaid-connection', userId, householdId];
  const feedback = useQuery({
    queryKey,
    queryFn: () => Promise.resolve<ConnectionFeedback | null>(null),
    initialData: null,
    enabled: false,
  });
  const retry = useMutation({
    mutationKey,
    mutationFn: async (current: ConnectionFeedback) => ({
      current,
      ...await refreshConnection(client, current.itemId, current.notice, false, current.afterReconnect),
    }),
    onSuccess: async ({ current, notice, afterReconnect }) => {
      queryClient.setQueryData<ConnectionFeedback | null>(queryKey, (existing) =>
        existing === current ? (notice ? { ...current, notice, afterReconnect } : null) : existing,
      );
      await invalidateBankData(queryClient);
    },
  });
  const isPending = useIsMutating({ mutationKey }) > 0;
  return {
    feedback: scopeReady ? feedback.data : null,
    isPending,
    dismiss: () => queryClient.setQueryData(queryKey, null),
    retry: () => {
      if (scopeReady && feedback.data && !queryClient.isMutating({ mutationKey })) {
        retry.mutate(feedback.data);
      }
    },
  };
}

/**
 * Obtain a Link token, connect or re-authenticate the bank, and import what is
 * available. A failed first import leaves a successfully connected Item intact.
 */
export function usePlaidConnect() {
  const { client, userId, householdId, isCurrentSession, mfaStatus, scopeReady, loadingHousehold } = usePlaidScope();
  const queryClient = useQueryClient();
  const setupRevision = useRef(0);
  const [status, setStatus] = useState<ConnectStatus>('idle');
  const [failure, setFailure] = useState<{ message: string; reviewConnections?: boolean } | null>(null);
  const [notice, setNotice] = useState<PlaidSyncNotice | null>(null);

  const readActiveToken = useCallback(async (checkHousehold: boolean, expected?: PlaidLoginScope) => {
    const changed = () => new Error('Your sign-in changed. Start a new bank connection.');
    if (!userId || !householdId || !isCurrentSession() ||
        (expected && (mfaStatus !== 'ready' || expected.userId !== userId || expected.householdId !== householdId))) throw changed();
    const { data, error: sessionError } = await client.auth.getSession();
    const session = data.session;
    if (!isCurrentSession() || sessionError || !session || session.user.id !== userId ||
        (expected && localSessionId(session) !== expected.sessionId)) throw changed();
    const accessToken = session.access_token;
    if (checkHousehold || expected) {
      const { data: profile, error: profileError } = await client.from('profiles').select('household_id')
        .eq('id', userId).setHeader('Authorization', `Bearer ${accessToken}`).single();
      if (!isCurrentSession()) throw changed();
      if (profileError || profile?.household_id !== householdId) {
        throw new Error('Could not verify your household. Start a new bank connection.');
      }
    }
    return accessToken;
  }, [client, householdId, isCurrentSession, mfaStatus, userId]);

  const reset = useCallback(() => {
    setupRevision.current++;
    setStatus('idle');
    setFailure(null);
    setNotice(null);
  }, []);

  const failToOpen = useCallback((message = 'Plaid Link could not open. Try again.') => {
    setupRevision.current++;
    setStatus('error');
    setFailure({ message });
  }, []);

  const begin = useCallback(async (options: BeginOptions = {}, authorize?: () => Promise<string>) => {
    const revision = ++setupRevision.current;
    setFailure(null);
    setNotice(null);
    if (!scopeReady) {
      setStatus('error');
      setFailure({ message: 'Your household could not load. Try again in a moment.' });
      return null;
    }

    setStatus('creating-token');
    const { onPrepared, ...linkOptions } = options;
    const { redirectUri } = linkOptions;
    const redirectRequested = redirectUri !== undefined || onPrepared !== undefined;
    const isCurrent = () => revision === setupRevision.current &&
      (!redirectRequested || (mfaStatus === 'ready' && isCurrentSession()));
    const requireCurrent = () => {
      if (!isCurrent()) throw new Error('This Plaid Link setup is no longer current.');
    };
    try {
      requireCurrent();
      if (redirectRequested &&
          (LINK_PLATFORM !== 'web' || !redirectUri || !onPrepared || linkOptions.phoneNumber !== undefined)) {
        throw new Error('This Plaid Link setup cannot use a web redirect.');
      }
      const accessToken = authorize ? await authorize() : redirectRequested ? await readActiveToken(true) : undefined;
      requireCurrent();
      const link = await createLinkToken(client, {
        ...linkOptions,
        platform: LINK_PLATFORM,
      }, accessToken);
      requireCurrent();
      if (redirectUri && onPrepared) {
        if (link.redirectUri !== redirectUri || typeof link.linkToken !== 'string' ||
            !/^link-sandbox-[a-zA-Z0-9_-]{1,256}$/.test(link.linkToken) ||
            typeof link.expiration !== 'string' || !(Date.parse(link.expiration) > Date.now())) {
          throw new Error('Could not verify the sandbox Link response.');
        }
        // Token creation can outlast the household review that started it.
        if (authorize) await authorize();
        else await readActiveToken(true);
        requireCurrent();
        await onPrepared({ linkToken: link.linkToken, expiration: link.expiration, redirectUri }, isCurrent);
        requireCurrent();
      }
      setStatus('awaiting-user');
      return link.linkToken;
    } catch {
      if (revision === setupRevision.current) failToOpen();
      return null;
    }
  }, [client, failToOpen, isCurrentSession, mfaStatus, readActiveToken, scopeReady]);

  const complete = useCallback(async (
    publicToken: string | null,
    options: { itemId?: string; phoneNumber?: string } = {},
    authorize?: () => Promise<string>,
  ) => {
    let accessToken: string | undefined;
    try {
      accessToken = authorize ? await authorize() : undefined;
    } catch (caught) {
      setStatus('error');
      setFailure({ message: caught instanceof Error ? caught.message : 'Could not verify this bank connection.' });
      return null;
    }
    let result: ExchangeResponse;
    if (options.itemId) {
      // Plaid update mode uses the existing access token. It can return null
      // instead of a public token, and no second exchange is needed.
      result = { itemId: options.itemId, institutionName: null, accountsLinked: 0 };
    } else {
      if (!publicToken) {
        setStatus('error');
        setFailure({ message: 'Plaid did not finish connecting this bank. Try again.' });
        return null;
      }
      setStatus('exchanging');
      try {
        result = await exchangePublicToken(client, {
          publicToken,
          ...(options.phoneNumber ? { phoneNumber: options.phoneNumber } : {}),
        }, accessToken);
      } catch {
        setStatus('error');
        setFailure({ message: 'Could not confirm whether this bank connection was saved.', reviewConnections: true });
        return null;
      }
    }

    setStatus('syncing');
    if (authorize && !options.itemId) {
      try {
        accessToken = await authorize();
      } catch {
        setStatus('error');
        setFailure({ message: 'The bank connection was saved. Review Bank connections and retry sync there.', reviewConnections: true });
        return null;
      }
    }
    // Link setup already obtained cached amounts. Reserve billable, real-time
    // balances for an explicit refresh instead of pulling them a second time.
    const { notice: progress, afterReconnect } = await refreshConnection(client, result.itemId, undefined, true, Boolean(options.itemId), accessToken);
    const issue = result.setupPending && progress?.kind === 'history'
      ? { ...progress, message: 'Some accounts or activity are still being prepared. Refresh to finish importing this bank.' }
      : progress;
    setNotice(issue);
    queryClient.setQueryData<ConnectionFeedback | null>(
      feedbackKey(userId, householdId),
      (current) => issue
        ? { itemId: result.itemId, notice: issue, linked: !options.itemId, afterReconnect }
        : current?.itemId === result.itemId ? null : current,
    );
    await invalidateBankData(queryClient);
    setStatus('done');
    return result;
  }, [client, householdId, queryClient, userId]);

  const isBusy = status === 'creating-token' || status === 'awaiting-user' ||
    status === 'exchanging' || status === 'syncing';

  return { error: failure?.message ?? null, reviewConnections: failure?.reviewConnections, notice, isBusy,
    begin, complete, reset, failToOpen, readActiveToken, householdId, loadingHousehold };
}
