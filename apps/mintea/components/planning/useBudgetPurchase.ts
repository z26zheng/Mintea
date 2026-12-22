import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { tryToIsoDateInTimeZone } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import {
  budgetPurchaseRequest,
  discardBudgetPurchase,
  readBudgetPurchase,
  subscribeBudgetPurchase,
  takeBudgetPurchase,
} from '../../lib/budgetPurchaseHandoff';
import { useHouseholdCalendar } from '../../lib/householdCalendar';

const isOnline = () => onlineManager.isOnline();
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);

export type BudgetPurchaseOffer = {
  request: object;
  amountCents: number;
  currency: string;
  take: (currency: string) => number | null;
  dismiss: () => void;
};

export function useBudgetPurchase(active: boolean, today: string): BudgetPurchaseOffer | null {
  const request = useSyncExternalStore(subscribeBudgetPurchase, budgetPurchaseRequest, () => null);
  const online = useSyncExternalStore(subscribeOnline, isOnline, isOnline);
  const { session, mfaStatus } = useAuth();
  const calendar = useHouseholdCalendar();
  const refetch = calendar?.profile.refetch;
  const userId = calendar?.profile.data.id;
  const householdId = calendar?.profile.data.household_id;
  const timezone = calendar?.profile.data.timezone;
  const [verifiedRequest, setVerifiedRequest] = useState<object | null>(null);
  const liveRequest = useRef<object | null>(null);
  const allowed = active && online && mfaStatus === 'ready' && Boolean(calendar?.ready);

  useEffect(() => {
    setVerifiedRequest(null);
    if (!allowed || !request || !session || !refetch || !userId || !householdId || !timezone) return;
    if (session.user.id !== userId || !readBudgetPurchase(request, session, { userId, householdId, timezone, today })) {
      discardBudgetPurchase(request);
      return;
    }

    let current = true;
    void refetch().then((result) => {
      if (!current) return;
      const profile = result.isSuccess && !result.isPaused && !result.isPlaceholderData ? result.data : undefined;
      if (profile && isOnline() && tryToIsoDateInTimeZone(new Date(), profile.timezone) === today &&
          readBudgetPurchase(request, session, {
            userId: profile.id, householdId: profile.household_id, timezone: profile.timezone, today,
          })) {
        setVerifiedRequest(request);
        return;
      }
      discardBudgetPurchase(request);
    }, () => { if (current) discardBudgetPurchase(request); });
    return () => { current = false; };
  }, [allowed, request, session, refetch, userId, householdId, timezone, today]);

  const scope = userId && householdId && timezone ? { userId, householdId, timezone, today } : null;
  const offer = allowed && request && request === verifiedRequest && session && scope && !calendar?.profile.isFetching &&
    tryToIsoDateInTimeZone(new Date(), scope.timezone) === today ? readBudgetPurchase(request, session, scope) : null;
  const visibleRequest = offer ? request : null;
  useLayoutEffect(() => {
    liveRequest.current = visibleRequest;
    return () => { liveRequest.current = null; };
  }, [visibleRequest]);

  if (!offer || !request || !session || !scope) return null;
  return {
    ...offer,
    request,
    take(currency) {
      if (liveRequest.current !== request || !isOnline() ||
          tryToIsoDateInTimeZone(new Date(), scope.timezone) !== today) return null;
      try { calendar?.requireCurrent(); } catch { return null; }
      return takeBudgetPurchase(request, session, { ...scope, currency });
    },
    dismiss: () => discardBudgetPurchase(request),
  };
}
