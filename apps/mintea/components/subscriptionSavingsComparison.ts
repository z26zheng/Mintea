import type { BillEvent, subscriptionReviewAgenda } from '@mintea/core';

export type SubscriptionSavingsScope = { userId: string; householdId: string };
type Agenda = ReturnType<typeof subscriptionReviewAgenda>;

function hasUnresolvedPayment(event: BillEvent) {
  return Boolean(event.hasPossibleMatch || event.hasPossibleUnusualCharge);
}

/** Count a schedule once, even when it also has a price or renewal review. */
export function subscriptionReviewQueue(agenda: Agenda | null, verified: SubscriptionSavingsScope | undefined,
  dismissed?: ReadonlySet<string>) {
  const pendingIds = new Set(agenda?.review.map(({ bill }) => bill.id));
  const duplicates: Agenda['possibleDuplicates'] = [];
  let hidden = 0;
  if (verified && agenda) {
    for (const group of agenda.possibleDuplicates) {
      if (!group.schedules.every(({ bill }) => bill.plan?.user_id === verified.userId &&
          bill.plan.household_id === verified.householdId)) continue;
      // New payments or edits should prompt a fresh comparison, even for the same service.
      const key = JSON.stringify([group.key, group.schedules.map(({ bill, latest }) =>
        [bill.id, bill.accountId, bill.plan?.updated_at, latest.id, latest.date, latest.amountCents])]);
      if (dismissed?.has(key)) { hidden++; continue; }
      duplicates.push({ ...group, key });
      for (const { bill } of group.schedules) pendingIds.add(bill.id);
    }
  }
  return { duplicates, hidden, count: pendingIds.size };
}

/** Use the same effective dates and charge identities as the subscription agenda. */
export function subscriptionSavingsOptions(agenda: Agenda, scope: SubscriptionSavingsScope, today: string) {
  const upcoming = new Map<string, BillEvent[]>();
  for (const event of agenda.upcoming) {
    const dates = upcoming.get(event.bill.id) ?? [];
    dates.push(event);
    upcoming.set(event.bill.id, dates);
  }
  return agenda.rows.flatMap(({ bill, ended, overlap }) => {
    const { plan } = bill;
    if (!plan || plan.user_id !== scope.userId || plan.household_id !== scope.householdId ||
        plan.classification !== 'subscription' || plan.state !== 'tracked' || plan.cadence === 'once' || plan.card_account_id ||
        plan.cancellation_effective_date || ended || overlap || !/^[A-Z]{3}$/.test(plan.currency)) return [];
    const dates = upcoming.get(bill.id) ?? [];
    if (dates.some((event) => event.bill.plan?.updated_at !== plan.updated_at || event.bill.plan.user_id !== scope.userId ||
        event.bill.plan.household_id !== scope.householdId || event.bill.currency !== plan.currency)) return [];
    const charges = dates.filter((event) => !hasUnresolvedPayment(event));
    if (!charges.length || charges.some(({ amountCents }) => !Number.isSafeInteger(amountCents) || amountCents < 0)) return [];
    const cents = charges.reduce((sum, { amountCents }) => sum + BigInt(amountCents), 0n);
    if (cents === 0n) return [];

    const fingerprint = JSON.stringify([today, agenda.through, plan.updated_at, plan.currency, dates.map((event) => [
      event.nominalDate, event.date, event.amountCents, hasUnresolvedPayment(event),
    ]).sort(([a], [b]) => String(a).localeCompare(String(b)))]);
    return [{
      id: bill.id, name: bill.name, currency: plan.currency, accountName: bill.accountName, cadence: plan.cadence,
      cents, chargeCount: charges.length, firstDate: charges[0]!.date,
      possibleMatches: dates.length - charges.length, fingerprint,
    }];
  });
}

export type SubscriptionSavingsOption = ReturnType<typeof subscriptionSavingsOptions>[number];

export function selectedSubscriptionSavings(options: readonly SubscriptionSavingsOption[], selections: ReadonlyMap<string, string>) {
  const totals = new Map<string, bigint>();
  let selectedCount = 0;
  let chargeCount = 0;
  for (const option of options) {
    if (selections.get(option.id) !== option.fingerprint) continue;
    selectedCount++;
    chargeCount += option.chargeCount;
    totals.set(option.currency, (totals.get(option.currency) ?? 0n) + option.cents);
  }
  return {
    selectedCount, chargeCount, changedCount: selections.size - selectedCount,
    totals: [...totals].sort(([a], [b]) => a.localeCompare(b)),
  };
}
