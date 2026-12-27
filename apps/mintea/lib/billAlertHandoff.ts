import type { BillReminderTarget, NotificationStateScope } from '@mintea/core';

const lifetime = 2 * 60 * 1000;
let nextId = 0;
let pending: { id: string; scope: NotificationStateScope; target: BillReminderTarget; stagedAt: number } | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;

// Only the request ID crosses navigation. The schedule and dates stay in memory.
export function stageBillAlert(scope: NotificationStateScope, target: BillReminderTarget): string {
  const id = String(++nextId);
  pending = { id, scope, target, stagedAt: Date.now() };
  clearTimeout(expiry);
  expiry = setTimeout(() => { if (pending?.id === id) pending = null; }, lifetime);
  return id;
}

export function takeBillAlert(id: unknown, scope: NotificationStateScope | undefined): BillReminderTarget | null {
  if (!pending || pending.id !== id) return null;
  const { scope: expected, target, stagedAt } = pending;
  pending = null;
  clearTimeout(expiry);
  const age = Date.now() - stagedAt;
  return age >= 0 && age < lifetime && scope?.userId === expected.userId && scope.householdId === expected.householdId ? target : null;
}
