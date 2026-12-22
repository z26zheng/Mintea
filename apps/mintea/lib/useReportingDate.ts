import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { ReportingTimeZoneError, tryToIsoDateInTimeZone } from '@mintea/core';

const MINUTE_MS = 60_000;

/** Check for household timezone edits from another device while the view is open. */
export function reportingProfileRefresh(active: boolean) {
  return active ? {
    refetchOnWindowFocus: 'always' as const,
    refetchOnReconnect: 'always' as const,
    refetchInterval: 5 * MINUTE_MS,
  } : {};
}

/** Keep date-scoped queries on the household calendar while a screen stays mounted. */
export function useReportingDate(timeZone: string): string {
  const [observed, setObserved] = useState(() => ({
    timeZone,
    date: tryToIsoDateInTimeZone(new Date(), timeZone),
  }));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      const now = new Date();
      const date = tryToIsoDateInTimeZone(now, timeZone);
      setObserved((previous) => previous.timeZone === timeZone && previous.date === date
        ? previous
        : { timeZone, date });
      timer = setTimeout(refresh, MINUTE_MS - (now.getTime() % MINUTE_MS));
    }

    refresh();
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const visible = () => {
        if (document.visibilityState === 'visible') refresh();
      };
      document.addEventListener('visibilitychange', visible);
      window.addEventListener('focus', visible);
      return () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', visible);
        window.removeEventListener('focus', visible);
      };
    }

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [timeZone]);

  const date = observed.timeZone === timeZone ? observed.date : tryToIsoDateInTimeZone(new Date(), timeZone);
  // Timers and foreground listeners update state. Only render can surface a
  // calendar error through the route boundary.
  if (date === null) throw new ReportingTimeZoneError('The household reporting time zone is unavailable.');
  return date;
}
