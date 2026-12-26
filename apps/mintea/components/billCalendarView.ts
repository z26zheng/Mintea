export function billScheduleStatus(status: 'expected' | 'posted' | 'paid' | 'skipped', tracked: boolean, date: string, today: string, completeHistory = true) {
  if (status === 'posted') return 'Posted';
  if (status === 'paid') return 'Marked paid';
  if (status === 'skipped') return 'Skipped';
  if (!tracked) return 'Estimate';
  if (!completeHistory) return 'Scheduled';
  if (date < today) return 'Past due';
  return date === today ? 'Due today' : 'Scheduled';
}

export function fallsBeforeCancellation(date: string, effectiveDate: string | null | undefined): boolean {
  return !effectiveDate || date < effectiveDate;
}

export function billCalendarKey(key: string, weekday: number) {
  switch (key) {
    case 'ArrowLeft': return { days: -1 };
    case 'ArrowRight': return { days: 1 };
    case 'ArrowUp': return { days: -7 };
    case 'ArrowDown': return { days: 7 };
    case 'Home': return { days: -weekday };
    case 'End': return { days: 6 - weekday };
    case 'PageUp': return { months: -1 };
    case 'PageDown': return { months: 1 };
    default: return null;
  }
}

export function billCalendarFocusDay(month: string, today: string, selected: string | null, keyboardDay: string | null) {
  const sameMonth = (date: string | null) => date?.slice(0, 7) === month.slice(0, 7);
  return (sameMonth(keyboardDay) ? keyboardDay : sameMonth(selected) ? selected : sameMonth(today) ? today : null) ?? month;
}

export function selectedBillCalendarDay(selection: string | null, today: string | undefined, month: string) {
  const day = selection === 'today' ? today : selection;
  return day && day.slice(0, 7) === month.slice(0, 7) ? day : null;
}

/** An edited schedule keeps its original revision until the user reloads it. */
export function billScheduleDraftStatus(openedRevision: string | undefined, currentRevision: string | undefined) {
  if (!currentRevision) return 'missing';
  return currentRevision === openedRevision ? 'current' : 'changed';
}

export function billWorkspaceNeedsProfile(hasHousehold: boolean, profileFailed: boolean, profilePaused: boolean) {
  return !hasHousehold || profileFailed || profilePaused;
}

export type BillHistoryStatus = 'checking' | 'unavailable' | 'partial' | 'ready';

export function billHistoryStatus({ checking, unavailable, hasResult, truncated }: {
  checking: boolean; unavailable: boolean; hasResult: boolean; truncated: boolean;
}): BillHistoryStatus {
  if (unavailable) return 'unavailable';
  if (checking || !hasResult) return 'checking';
  return truncated ? 'partial' : 'ready';
}

export function billOverviewIntent(value: string | string[] | undefined, canOpen: boolean) {
  if (!canOpen) return null;
  return value === 'add' || value === 'add-subscription' || value === 'subscriptions' || value === 'calendar' || value === 'upcoming' || value === 'past-due' || value === 'forecast-bill' || value === 'estimate-review' ||
    value === 'cancel' || value === 'compare-prices' || value === 'requests' ? value : null;
}

/** Overview links carry only a date. Match it against the refreshed reader’s
 * upcoming list, so an arbitrary URL cannot choose a different, stale day. */
type BillCalendarLink = { planId?: string | string[]; nominalDate?: string | string[] };

export function overviewCalendarDay(
  day: string | string[] | undefined,
  upcoming: readonly { date: string; nominalDate?: string; bill?: { plan: { id: string } | null } }[],
  link?: BillCalendarLink,
) {
  if (day === undefined && !link) return { selected: null, missing: false };
  const selected = typeof day === 'string' && upcoming.some((event) => event.date === day &&
    (!link || (typeof link.planId === 'string' && typeof link.nominalDate === 'string' &&
      event.bill?.plan?.id === link.planId && event.nominalDate === link.nominalDate))) ? day : null;
  return { selected, missing: !selected };
}
