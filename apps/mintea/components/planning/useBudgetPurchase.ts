import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { tryToIsoDateInTimeZone } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import {
  budgetPurchaseRequest,
  discardBudgetPurchase,
  ownsBudgetPurchase,
  readBudgetPurchase,
  subscribeBudgetPurchase,
  takeBudgetPurchase,
} from '../../lib/budgetPurchaseHandoff';
import { useHouseholdCalendar } from '../../lib/householdCalendar';

const isOnline = () => onlineManager.isOnline();
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);

type Transfer = {
  request: object;
  dismiss: () => void;
};

export type BudgetPurchaseTransfer = Transfer & ({ status: 'checking' } | { status: 'unavailable' } | {
  status: 'ready';
  amountCents: number;
  currency: string;
  take: (currency: string) => number | null;
});

export function useBudgetPurchase(active: boolean, today: string): BudgetPurchaseTransfer | null {
  const request = useSyncExternalStore(subscribeBudgetPurchase, budgetPurchaseRequest, () => null);
  const online = useSyncExternalStore(subscribeOnline, isOnline, isOnline);
  const { credentialScope, mfaStatus } = useAuth();
  const calendar = useHouseholdCalendar();
  const refetch = calendar?.profile.refetch;
  // Read this on the first render. If the server returns the same profile,
  // Query may only notify subscribers that already observed the fetch status.
  const profileFetching = calendar?.profile.isFetching;
  const userId = calendar?.profile.data.id;
  const householdId = calendar?.profile.data.household_id;
  const timezone = calendar?.profile.data.timezone;
  const [verifiedRequest, setVerifiedRequest] = useState<object | null>(null);
  const [unavailable, setUnavailable] = useState<{ request: object; owner: object } | null>(null);
  const liveRequest = useRef<object | null>(null);
  const allowed = active && online && mfaStatus === 'ready' && Boolean(calendar?.ready);

  useLayoutEffect(() => {
    setVerifiedRequest(null);
    if (!allowed || !request || !credentialScope || !refetch) return;
    if (!ownsBudgetPurchase(request, credentialScope)) {
      discardBudgetPurchase(request);
      return;
    }
    setUnavailable(null);

    let current = true;
    const fail = () => {
      if (!current) return;
      setUnavailable({ request, owner: credentialScope });
      discardBudgetPurchase(request);
    };
    // Plan can mount with a cached profile from another reporting scope.
    // Match the first settled server read before offering or rejecting the amount.
    void refetch({ cancelRefetch: false }).then((result) => {
      if (!current) return;
      const profile = result.isSuccess && !result.isPaused && !result.isPlaceholderData ? result.data : undefined;
      const reportingDate = profile ? tryToIsoDateInTimeZone(new Date(), profile.timezone) : null;
      if (profile && reportingDate && isOnline() &&
          readBudgetPurchase(request, credentialScope, {
            userId: profile.id, householdId: profile.household_id, timezone: profile.timezone, today: reportingDate,
          })) {
        setVerifiedRequest(request);
        return;
      }
      fail();
    }, fail);
    return () => { current = false; };
  }, [allowed, request, credentialScope, refetch]);

  const scope = userId && householdId && timezone ? { userId, householdId, timezone, today } : null;
  const offer = allowed && request && request === verifiedRequest && credentialScope && scope && !profileFetching &&
    tryToIsoDateInTimeZone(new Date(), scope.timezone) === today ? readBudgetPurchase(request, credentialScope, scope) : null;
  const visibleRequest = offer ? request : null;
  useLayoutEffect(() => {
    liveRequest.current = visibleRequest;
    return () => { liveRequest.current = null; };
  }, [visibleRequest]);

  if (!active || !credentialScope || mfaStatus !== 'ready') return null;
  if (!request || !ownsBudgetPurchase(request, credentialScope)) {
    return unavailable?.owner === credentialScope ? {
      status: 'unavailable', request: unavailable.request, dismiss: () => setUnavailable(null),
    } : null;
  }
  const dismiss = () => { setUnavailable(null); discardBudgetPurchase(request); };
  if (!offer || !scope) return { status: 'checking', request, dismiss };
  return {
    ...offer,
    status: 'ready',
    request,
    take(currency) {
      if (liveRequest.current !== request || !isOnline() ||
          tryToIsoDateInTimeZone(new Date(), scope.timezone) !== today) return null;
      try { calendar?.requireCurrent(); } catch { return null; }
      return takeBudgetPurchase(request, credentialScope, { ...scope, currency });
    },
    dismiss,
  };
}
