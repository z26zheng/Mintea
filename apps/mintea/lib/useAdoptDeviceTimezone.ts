import { useEffect } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  adoptDeviceTimezoneForNewHousehold, getDeviceTimeZone, queryKeys, readInitialReportingZone, type ProfileRow,
} from '@mintea/core';

import { useAccountAccess } from './accountAccessBoundary';
import { useAuth } from './auth';
import { RequestDeadlineError, withQueryDeadline } from './requestDeadline';

// A temporary access check may hide the app and retire an in-flight query.
// A new login gets a new scope. Nothing is persisted on the device.
const unconfirmed = new WeakMap<object, Map<string, number>>();
const recheckDelays = [0, 350, 1_500, 3_000, 5_000];
const unverified = 'Reporting calendar not yet confirmed.';

// A connection can close before the database commits. Only recheck the
// household, never retry the POST while its outcome is uncertain.
function waitForRead(delay: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

/** OAuth signups can lack time zone metadata. Existing households are never changed. */
export function useAdoptDeviceTimezone(): void {
  const { client, session, sessionScope, isCurrentSession } = useAuth();
  const queryClient = useQueryClient();
  const access = useAccountAccess();
  const monitor = access?.managed && access.status === 'ready' ? access.monitor : undefined;
  const userId = session?.user.id;
  const householdId = monitor?.lastVerifiedHousehold();

  useEffect(() => {
    if (!userId || !householdId || !monitor) return;
    const scope = monitor.verifiedScope();
    if (!scope) return;
    const currentProfile = (key: QueryKey) =>
      key[0] === queryKeys.profile[0] && (key.length === 1 || key[1] === userId);

    void queryClient.fetchQuery({
      queryKey: ['initial-reporting-zone', userId, householdId],
      queryFn: async ({ signal }) => {
        const verify = () => {
          if (signal.aborted || monitor.getSnapshot().cache !== queryClient ||
              monitor.verifiedScope() !== scope || !isCurrentSession()) {
            throw new Error('Reporting calendar check canceled.');
          }
        };
        const profiles = () => queryClient.getQueryCache().findAll({
          predicate: ({ queryKey }) => currentProfile(queryKey),
        });
        const check = () => withQueryDeadline(signal,
          request => readInitialReportingZone(client, householdId, request), unverified);
        const profileReads = () => new Map(profiles().filter(query => query.state.fetchStatus === 'fetching')
          .map(query => [query, query.promise] as const));
        const differs = (data: unknown, expectedZone?: string) => {
          const profile = data as ProfileRow | undefined;
          return profile?.id === userId && profile.household_id === householdId &&
            profile.timezone !== expectedZone;
        };
        // Capture ownership before the first await. A focus read may start
        // while the status, save or a lost-reply check is still in flight.
        const original = profileReads();
        const refreshCalendar = async ({
          confirmed = false, expectedZone, waitForFocus = true,
        }: { confirmed?: boolean; expectedZone?: string; waitForFocus?: boolean } = {}) => {
          // Invalidation may reuse a pending first read from before the change.
          // Retire it, but don't touch a replacement login's queries.
          verify();
          if (!confirmed && !profiles().length) return;
          await queryClient.cancelQueries({
            fetchStatus: 'fetching',
            // A screen can start its first load after the calendar check.
            // It has no previous result to preserve and may predate the save.
            predicate: query => currentProfile(query.queryKey) && !!query.promise && (
              original.get(query) === query.promise ||
              (!original.has(query) && query.state.status === 'pending' && !query.state.errorUpdateCount)
            ),
          });
          verify();
          // Focus can start another request while we wait for cancellation.
          // Only restart idle profiles and apply our deadline to those reads.
          const current = profiles();
          const idle = new Set(current.filter(query => query.state.fetchStatus === 'idle'));
          const returning = current.filter(query => query.isActive() && !idle.has(query));
          // Other views may refresh after a confirmed save. A slow Activity
          // read must not block the next calendar check.
          void queryClient.invalidateQueries({
            predicate: query => query.queryKey[0] === queryKeys.profile[0]
              ? idle.has(query) : confirmed && query.queryKey[0] !== 'initial-reporting-zone',
          }).catch(() => {});
          const pending = new Map([...profileReads()].filter(([query]) => idle.has(query)));
          try {
            await withQueryDeadline(signal, async deadline => {
              // A newer focus read belongs to its screen. Let it finish. If
              // it took its snapshot before the save, read once more without
              // replaying the write or replacing any later request.
              const replacements = Promise.allSettled(pending.values());
              const checks = returning.map(async query => {
                // After a timeout only consider replies that arrived while
                // we refreshed other profiles. Never wait twice for focus.
                await (waitForFocus ? query.promise : replacements);
                if (deadline.aborted) return;
                verify();
                if (query.state.fetchStatus !== 'idle' || query.state.status !== 'success' ||
                    !differs(query.state.data, expectedZone)) return;
                const refresh = queryClient.refetchQueries({
                  type: 'active', predicate: candidate => candidate === query,
                }, { cancelRefetch: false });
                pending.set(query, query.promise);
                await refresh;
              });
              await Promise.allSettled([replacements, ...checks]);
            }, unverified);
          } catch (error) {
            verify();
            // Retire only the requests we started. A newer Settings refresh
            // can share a query key. Reverting a stalled first load would
            // leave the screen loading indefinitely instead of offering Retry.
            await queryClient.cancelQueries({
              predicate: query => !!query.promise && pending.get(query) === query.promise,
            }, { revert: false });
            throw error;
          }
          verify();
          // Overview can supersede a read while the previous value still
          // reports success. Leave the new request alone and allow a recheck
          // until it replaces the invalidated calendar.
          if (profiles().some(query => query.isActive() &&
              (query.state.fetchStatus !== 'idle' || query.state.isInvalidated || query.state.status !== 'success' ||
                (expectedZone !== undefined && differs(query.state.data, expectedZone))))) {
            throw new Error(unverified);
          }
        };

        // UTC by itself tells us nothing about eligibility. Check the server
        // before sending a device zone, including on a later visit after loss.
        verify();
        const initial = await check();
        verify();
        if (!initial.initial_timezone_pending) {
          unconfirmed.get(sessionScope)?.delete(householdId);
          // Overview may have mounted while the status request was pending.
          // Wait for its first snapshot without claiming a newer focus read.
          const current = profileReads();
          const finished = !current.size || await withQueryDeadline(signal, async () => {
            await Promise.allSettled(current.values());
            return true;
          }, unverified).catch(() => false);
          verify();
          if (!finished || profiles().some(query => {
            // Retry a retired first read or an unsuccessful replacement.
            if (query.isActive() && query.state.fetchStatus === 'idle' && query.state.status !== 'success') return true;
            return differs(query.state.data, initial.timezone);
          })) await refreshCalendar({ expectedZone: initial.timezone, waitForFocus: finished });
          else if (profiles().some(query => query.isActive() && query.state.fetchStatus !== 'idle')) {
            throw new Error(unverified);
          }
          return false;
        }

        const attempts = unconfirmed.get(sessionScope) ?? new Map<string, number>();
        if (!attempts.has(householdId)) {
          const zone = getDeviceTimeZone();
          attempts.set(householdId, 0);
          unconfirmed.set(sessionScope, attempts);
          const changed = await withQueryDeadline(signal,
            request => adoptDeviceTimezoneForNewHousehold(client, zone, request), unverified).catch(() => null);
          verify();
          if (changed !== null) {
            // Even false can mean another device finalized a different zone.
            attempts.delete(householdId);
            await refreshCalendar({ confirmed: changed, expectedZone: changed ? zone : undefined });
            return changed;
          }
        }

        // A pause may interrupt the sequence. Share one budget across visits,
        // then rely on the single status read above and normal profile refreshes.
        const next = attempts.get(householdId) ?? recheckDelays.length;
        for (let index = next; index < recheckDelays.length; index++) {
          const delay = recheckDelays[index];
          if (delay) await waitForRead(delay, signal);
          verify();
          attempts.set(householdId, index + 1);
          const saved = await check().catch(error => error instanceof RequestDeadlineError ? null : undefined);
          verify();
          // A stalled connection should not hold the same cached query open
          // through four more deadlines. Check the profile and yield to a later visit.
          if (saved === null) break;
          if (saved?.initial_timezone_pending === false) {
            attempts.delete(householdId);
            await refreshCalendar({ expectedZone: saved.timezone });
            return false;
          }
        }
        if (next < recheckDelays.length) await refreshCalendar();
        throw new Error(unverified);
      },
      staleTime: Infinity,
      retry: false,
    }).catch(() => {
      // The reporting zone remains editable if the device zone is unavailable.
    });
  }, [client, householdId, isCurrentSession, monitor, queryClient, sessionScope, userId]);
}
