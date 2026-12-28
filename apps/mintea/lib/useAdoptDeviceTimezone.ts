import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { adoptDeviceTimezoneForNewHousehold, getDeviceTimeZone } from '@mintea/core';

import { useAuth } from './auth';

/** OAuth signups can lack time zone metadata. Existing households are never changed. */
export function useAdoptDeviceTimezone(): void {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const userId = session?.user.id;

  useEffect(() => {
    if (!userId) return;
    // A duplicate effect can safely reuse the same in-flight call. The server
    // finalizes this choice once, even when the device's own zone is UTC.
    void queryClient.fetchQuery({
      queryKey: ['initial-reporting-zone', userId],
      queryFn: async () => {
        const changed = await adoptDeviceTimezoneForNewHousehold(client, getDeviceTimeZone());
        // Only the actual adoption can invalidate the calendar. Another
        // screen can receive the same cached true result on every mount.
        if (changed) await queryClient.invalidateQueries({
          predicate: (query) => query.queryKey[0] !== 'initial-reporting-zone',
        });
        return changed;
      },
      staleTime: Infinity,
      retry: false,
    }).catch(() => {
      // The reporting zone remains editable if the device zone is unavailable.
    });
  }, [client, queryClient, userId]);
}
