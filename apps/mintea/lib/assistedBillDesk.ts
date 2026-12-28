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
type DeskPublication = Extract<DeskAction, { action: 'quote' | 'cancellation_steps' | 'unavailable' }>;

export function isDeskPublication(command: DeskAction): command is DeskPublication {
  return command.action === 'quote' || command.action === 'cancellation_steps' || command.action === 'unavailable';
}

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

export const quoteContactRequired = 'Record actual provider contact for this assignment before publishing an offer.';

export function deskDeadline(timestamp: string | null, now: number) {
  if (!timestamp) return false;
  return Date.parse(timestamp) > now;
}

export function deskCanClaim(item: Pick<DeskCase, 'id' | 'revision' | 'expires_at'>, snapshot: DeskSnapshot, now: number) {
  return snapshot.intake_enabled && deskDeadline(snapshot.available_until, now) && deskDeadline(item.expires_at, now)
    && snapshot.queue.some((queued) => queued.id === item.id && queued.revision === item.revision);
}

export function deskCanWork(item: DeskCase, snapshot: DeskSnapshot, now: number) {
  return snapshot.intake_enabled && deskDeadline(snapshot.available_until, now) && deskDeadline(item.assigned_until, now)
    && deskDeadline(item.expires_at, now) && snapshot.assigned.some((assigned) => assigned.id === item.id && assigned.revision === item.revision);
}

function matchesContactScope(check: ContactCheck, item: DeskCase) {
  const { provider } = item;
  return check.case_id === item.id && check.revision === item.revision && check.reference === item.reference &&
    check.kind === item.kind && check.provider?.id === provider.id && check.provider.name === provider.name &&
    check.provider.market === provider.market && check.provider.channel === provider.channel &&
    check.provider.url === provider.url && check.provider.scope_version === provider.scope_version;
}

export function deskCanContact(check: ContactCheck, item: DeskCase, snapshot: DeskSnapshot, now: number) {
  const checkedUntil = Date.parse(check.checked_until);
  const validUntil = Math.min(Date.parse(item.expires_at), Date.parse(item.assigned_until ?? ''),
    Date.parse(snapshot.available_until ?? ''));
  return deskCanWork(item, snapshot, now) && matchesContactScope(check, item) && checkedUntil > now && checkedUntil <= validUntil;
}

export function deskCanPublishQuote(item: DeskCase) {
  return item.kind === 'negotiate' && item.contacted;
}

export function deskError(code?: string) {
  if (code === '42501') return 'Your staff access, assignment, or the owner’s permission changed. Refresh the desk.';
  if (code === '40001') return 'This request changed. Review the latest assignment.';
  if (code === '55000') return 'The desk is paused, your shift ended, or assignment capacity was reached.';
  if (code === '22023') return 'Review and correct the structured response before publishing.';
  if (code === 'PT409') return quoteContactRequired;
  return 'Could not confirm this change.';
}

export async function readBillDesk(client: MinteaClient, signal: AbortSignal) {
  const { data, error, status } = await client.rpc('assisted_bill_staff_queue').abortSignal(signal);
  if (error && (error.code === '42501' || status === 401 || status === 403)) {
    throw new DeskActionRejected('42501', 'Staff access requires a verified authenticator session.');
  }
  if (error || !data) throw new Error('Could not load the service desk.');
  return data as DeskSnapshot;
}

export class DeskActionRejected extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function deskActionFailure(code: string, message = deskError(code)) {
  return ['42501', '40001', '55000', '22023', 'PT409'].includes(code)
    ? new DeskActionRejected(code, message) : new Error(message);
}

export async function setBillDeskShift(client: MinteaClient, onDuty: boolean, signal: AbortSignal) {
  const { data, error } = await client.rpc('assisted_bill_staff_shift', { p_on_duty: onDuty }).abortSignal(signal);
  if (error) throw deskActionFailure(error.code, error.code === '40001' ? 'This sign-in no longer owns the shift. Refresh the desk.' : deskError(error.code));
  if (onDuty ? (typeof data !== 'string' || !Number.isFinite(Date.parse(data))) : data !== null) throw new Error(deskError());
}

export async function prepareBillDeskContact(client: MinteaClient, item: DeskCase, signal: AbortSignal) {
  const { data, error } = await client.rpc('assisted_bill_staff_prepare_contact', {
    p_case_id: item.id, p_revision: item.revision, p_reference: item.reference,
  }).abortSignal(signal);
  const unavailable = 'Could not check contact permission. Check again.';
  if (error) {
    const failure = deskActionFailure(error.code);
    throw failure instanceof DeskActionRejected ? failure : new Error(unavailable);
  }
  const check = data as ContactCheck | null;
  if (!check || !matchesContactScope(check, item) || typeof check.checked_until !== 'string' ||
      !Number.isFinite(Date.parse(check.checked_until))) throw new Error(unavailable);
  return check;
}

function deskCaseArgs(item: Pick<DeskCase, 'id' | 'revision'>, requestId: string, command: DeskAction) {
  return {
    p_case_id: item.id, p_revision: item.revision, p_request_id: requestId, p_action: command.action,
    p_result: command.result ?? null,
  };
}

export async function updateBillDeskCase(client: MinteaClient, item: Pick<DeskCase, 'id' | 'revision'>,
  requestId: string, command: DeskAction, signal: AbortSignal) {
  const { data, error } = await client.rpc('assisted_bill_staff_case', deskCaseArgs(item, requestId, command)).abortSignal(signal);
  if (error) throw deskActionFailure(error.code);
  if (data !== item.id) throw new Error(deskError());
}

export async function readBillDeskPublication(client: MinteaClient, item: Pick<DeskCase, 'id' | 'revision'>,
  requestId: string, command: DeskPublication, signal: AbortSignal) {
  const { data, error, status } = await client.rpc('assisted_bill_staff_published', deskCaseArgs(item, requestId, command)).abortSignal(signal);
  if (error && (error.code === '42501' || status === 401 || status === 403)) {
    throw new DeskActionRejected('42501', 'Staff access requires a verified authenticator session.');
  }
  if (error?.code === '55000') throw new DeskActionRejected('55000', deskError('55000'));
  if (error || typeof data !== 'boolean') throw new Error('Could not check whether the result was published. Check again.');
  return data;
}
