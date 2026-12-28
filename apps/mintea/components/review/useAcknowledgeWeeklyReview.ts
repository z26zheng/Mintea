import { useCallback, useRef } from 'react';
import { useFocusEffect, useNavigation } from 'expo-router';
import { onlineManager } from '@tanstack/react-query';
import { AppState, Platform } from 'react-native';
import { addBillDays, queryKeys, tryToIsoDateInTimeZone, type MinteaClient } from '@mintea/core';

import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useAuth } from '../../lib/auth';

export function useAcknowledgeWeeklyReview(client: MinteaClient, userId: string, householdId: string, reportDay: string,
  timezone: string | undefined, presented: boolean) {
  const { queryViewer, sessionScope, isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const navigation = useNavigation();
  const attempted = useRef<{ session: object; week: string } | null>(null);
  const monitor = access?.managed ? access.monitor : undefined;
  const revision = access?.revision;
  const cache = access?.cache;
  const accessReady = access?.status === 'ready';

  useFocusEffect(useCallback(() => {
    if (!presented || !monitor || !cache || !accessReady || !timezone || queryViewer !== userId) return;
    const controller = new AbortController();
    const web = Platform.OS === 'web' && typeof document !== 'undefined';
    const hidden = () => web && document.visibilityState !== 'visible';

    const stillCurrent = () => {
      const snapshot = monitor.getSnapshot();
      return !controller.signal.aborted && navigation.isFocused() && AppState.currentState === 'active' && !hidden() &&
        onlineManager.isOnline() && isCurrentSession() && snapshot.status === 'ready' && snapshot.cache === cache &&
        snapshot.revision === revision && monitor.lastVerifiedHousehold() === householdId &&
        tryToIsoDateInTimeZone(new Date(), timezone) === reportDay;
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') controller.abort();
    });
    const visibilityChanged = () => { if (hidden()) controller.abort(); };
    if (web) document.addEventListener('visibilitychange', visibilityChanged);

    const acknowledge = async () => {
      if (!stillCurrent()) return;
      const weekday = new Date(reportDay + 'T00:00:00Z').getUTCDay();
      const week = householdId + ':' + addBillDays(reportDay, -((weekday + 6) % 7));
      if (attempted.current?.session === sessionScope && attempted.current.week === week) return;
      const attempt = { session: sessionScope, week };
      attempted.current = attempt;
      let confirmed = false;
      try {
        const { data, error } = await client.rpc('acknowledge_weekly_review', {
          p_user_id: userId, p_household_id: householdId, p_report_day: reportDay, p_timezone: timezone,
        }).abortSignal(controller.signal);
        confirmed = !error && typeof data === 'boolean';
        if (confirmed && data && stillCurrent()) {
          await cache.invalidateQueries({ queryKey: queryKeys.notifications, exact: true });
        }
      } finally {
        // A lost response permits a later visible review to retry. The
        // server preserves earlier reads, unread choices and snoozes.
        if (!confirmed && attempted.current === attempt) attempted.current = null;
      }
    };

    // Give the committed review a frame to appear. A route that loses focus
    // right away should leave the reminder alone.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { void acknowledge().catch(() => {}); });
    });

    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      subscription.remove();
      if (web) document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [accessReady, cache, client, householdId, isCurrentSession, monitor, navigation, presented, queryViewer,
    reportDay, revision, sessionScope, timezone, userId]));
}
