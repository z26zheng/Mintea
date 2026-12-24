import { Activity, createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ProfileRow } from '@mintea/core';

import { ErrorNotice, Loading, Screen } from '../components/ui';

type CalendarProfile = UseQueryResult<ProfileRow> & { data: ProfileRow };
export type Calendar = { profile: CalendarProfile; ready: boolean; requireCurrent: () => void };
const HouseholdCalendarContext = createContext<Calendar | null>(null);
const noCalendarRequirement = () => {};

export function useHouseholdCalendar() {
  return useContext(HouseholdCalendarContext);
}

export function useHouseholdCalendarReady() {
  return useHouseholdCalendar()?.ready ?? true;
}

export function useRequireHouseholdCalendar() {
  return useHouseholdCalendar()?.requireCurrent ?? noCalendarRequirement;
}

export function HouseholdCalendar({
  reader, profile, fallbackHeader, children,
}: {
  reader?: string;
  profile: UseQueryResult<ProfileRow>;
  fallbackHeader?: ReactNode;
  children: (calendar: Calendar) => ReactNode;
}) {
  const current = profile.data;
  const scoped = reader && (profile.isSuccess || profile.isRefetchError) && current?.id === reader &&
    current.household_id && current.timezone && !profile.isPlaceholderData ? profile : null;
  const scope = scoped ? JSON.stringify([scoped.data.id, scoped.data.household_id]) : null;
  const ready = Boolean(scoped && profile.isSuccess && !profile.isPaused);
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null);
  // Retain mounted editors through a transient failure for this exact reader
  // and household. A different or unknown scope discards the old editors.
  const retainedScope = ready || scope === verifiedScope ? scope : null;
  if (retainedScope !== verifiedScope) setVerifiedScope(retainedScope);

  const scopeToken = useMemo(() => retainedScope ? {} : null, [retainedScope]);
  const liveScope = useRef<object | null>(null);
  useLayoutEffect(() => {
    liveScope.current = ready ? scopeToken : null;
    return () => { liveScope.current = null; };
  }, [ready, scopeToken]);

  const calendar = scoped && retainedScope ? {
    profile: scoped,
    ready,
    requireCurrent: () => {
      if (liveScope.current !== scopeToken) throw new Error('Verify your household calendar before continuing.');
    },
  } : null;

  return (
    <>
      {calendar ? (
        <Activity key={retainedScope} mode={ready ? 'visible' : 'hidden'}>
          <HouseholdCalendarContext.Provider value={calendar}>
            {children(calendar)}
          </HouseholdCalendarContext.Provider>
        </Activity>
      ) : null}
      {!ready ? (
        <Screen className="p-4" maxWidth="6xl" header={fallbackHeader}>
          {profile.isPending && !profile.isPaused ? <Loading label="Checking your household calendar…" />
            : <ErrorNotice message={profile.isPaused ? 'Reconnect to check your household calendar.' : 'Could not verify your household calendar.'}
              onRetry={() => { void profile.refetch(); }} />}
        </Screen>
      ) : null}
    </>
  );
}
