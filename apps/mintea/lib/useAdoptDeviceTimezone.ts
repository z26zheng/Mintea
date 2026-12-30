import { useEffect } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { adoptDeviceTimezoneForNewHousehold, getDeviceTimeZone, queryKeys } from '@mintea/core';

import { useAuth } from './auth';

/** OAuth signups can lack time zone metadata. Existing households are never changed. */
export function useAdoptDeviceTimezone(): void {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const userId = session?.user.id;

  useEffect(() => {
    if (!userId) return;
    const currentProfile = (key: QueryKey) =>
      key[0] === queryKeys.profile[0] && (key.length === 1 || key[1] === userId);

    // A duplicate effect can safely reuse the same in-flight call. The server
    // finalizes this choice once, even when the device's own zone is UTC.
    void queryClient.fetchQuery({
      queryKey: ['initial-reporting-zone', userId],
      queryFn: async ({ signal }) => {
        const refreshCalendar = async (confirmed: boolean) => {
          // Invalidation may reuse a pending first read from before the change.
          // Retire it, but don't touch a replacement login's queries.
          if (signal.aborted) return;
          await queryClient.cancelQueries({
            fetchStatus: 'fetching',
            predicate: ({ queryKey }) => currentProfile(queryKey),
          });
          if (signal.aborted) return;
          await queryClient.invalidateQueries({
            predicate: ({ queryKey }) => queryKey[0] === queryKeys.profile[0]
              ? currentProfile(queryKey) : confirmed && queryKey[0] !== 'initial-reporting-zone',
          });
        };

        const zone = getDeviceTimeZone();
        let changed: boolean;
        try {
          changed = await adoptDeviceTimezoneForNewHousehold(client, zone);
        } catch (error) {
          // The server might have committed before its reply was lost. Check
          // the canonical profile without resending the write or reloading all data.
          await refreshCalendar(false);
          throw error;
        }
        if (changed) await refreshCalendar(true);
        return changed;
      },
      staleTime: Infinity,
      retry: false,
    }).catch(() => {
      // The reporting zone remains editable if the device zone is unavailable.
    });
  }, [client, queryClient, userId]);
}
