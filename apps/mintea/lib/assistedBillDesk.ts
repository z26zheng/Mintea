import type { AssistedBillKind, AssistedBillProvider, AssistedBillQuote, MinteaClient } from '@mintea/core';

export type DeskCase = {
  id: string;
  revision: number;
  provider: AssistedBillProvider;
  kind: AssistedBillKind;
  currency: string;
  reference: string;
  created_at: string;
  expires_at: string;
  status: 'queued' | 'working';
  assigned_until: string | null;
  contacted: boolean;
};
export type DeskSnapshot = {
  available_until: string | null;
  intake_enabled: boolean;
  queue: DeskCase[];
  assigned: DeskCase[];
};
export type ContactCheck = Pick<DeskCase, 'revision' | 'provider' | 'kind' | 'reference'> & { case_id: string; checked_until: string };
export type HandoffStep = 'cancel_online' | 'contact_support' | 'store_subscription';
export type UnavailableReason = 'provider_declined' | 'owner_required' | 'no_eligible_offer' | 'terms_unverified';
export type DeskAction =
  | { action: 'claim' | 'release' | 'provider_contacted'; result?: undefined }
  | { action: 'unavailable'; result: { reason: UnavailableReason } }
  | { action: 'cancellation_steps'; result: { next_step: HandoffStep } }
  | { action: 'quote'; result: Omit<AssistedBillQuote, 'type'> };

export const handoffSteps: Record<AssistedBillProvider['channel'], { key: HandoffStep; label: string }> = {
  online: { key: 'cancel_online', label: 'Cancel in the provider’s billing portal' },
  support: { key: 'contact_support', label: 'Confirm cancellation with billing support' },
  app_store: { key: 'store_subscription', label: 'Cancel in the app store subscriptions screen' },
};

export const deskReasons: Record<UnavailableReason, string> = {
  provider_declined: 'The provider declined',
  owner_required: 'The account holder must contact the provider',
  no_eligible_offer: 'The provider had no eligible offer',
  terms_unverified: 'The full terms could not be verified',
};

export function deskDeadline(timestamp: string | null, now: number) {
  if (!timestamp) return false;
  return Date.parse(timestamp) > now;
}

export function deskCanWork(item: DeskCase, snapshot: DeskSnapshot, now: number) {
  return snapshot.intake_enabled && deskDeadline(snapshot.available_until, now) && deskDeadline(item.assigned_until, now)
    && deskDeadline(item.expires_at, now) && snapshot.assigned.some((assigned) => assigned.id === item.id && assigned.revision === item.revision);
}
export function deskCanContact(check: ContactCheck, item: DeskCase, snapshot: DeskSnapshot, now: number) {
  return deskCanWork(item, snapshot, now) && deskDeadline(check.checked_until, now) &&
    check.case_id === item.id && check.revision === item.revision && check.reference === item.reference;
}

export function deskError(code?: string) {
  if (code === '42501') return 'Your staff access, assignment, or the owner’s permission changed. Refresh the desk.';
  if (code === '40001') return 'This request changed. Review the latest assignment.';
  if (code === '55000') return 'The desk is paused, your shift ended, or assignment capacity was reached.';
  if (code === '22023') return 'Review and correct the structured response before publishing.';
  return 'Could not confirm this change. Refresh or retry the same action.';
}

export async function readBillDesk(client: MinteaClient, signal: AbortSignal) {
  const { data, error } = await client.rpc('assisted_bill_staff_queue').abortSignal(signal);
  if (error || !data) throw new Error(error?.code === '42501' ? 'Staff access requires a verified authenticator session.' : 'Could not load the service desk.');
  return data as DeskSnapshot;
}

export async function setBillDeskShift(client: MinteaClient, onDuty: boolean) {
  const { error } = await client.rpc('assisted_bill_staff_shift', { p_on_duty: onDuty });
  if (error) throw new Error(deskError(error.code));
}

export async function prepareBillDeskContact(client: MinteaClient, item: DeskCase) {
  const { data, error } = await client.rpc('assisted_bill_staff_prepare_contact', {
    p_case_id: item.id, p_revision: item.revision, p_reference: item.reference,
  });
  if (error || !data) throw new Error(deskError(error?.code));
  return data as ContactCheck;
}

export async function updateBillDeskCase(client: MinteaClient, item: DeskCase, requestId: string, command: DeskAction) {
  const { error } = await client.rpc('assisted_bill_staff_case', {
    p_case_id: item.id, p_revision: item.revision, p_request_id: requestId, p_action: command.action,
    p_result: command.result ?? null,
  });
  if (error) throw new Error(deskError(error.code));
}
