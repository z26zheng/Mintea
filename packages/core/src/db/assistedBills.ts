import type { MinteaClient } from './client';
import type { AssistedBillCase, AssistedBillKind, AssistedBillProvider, AssistedBillResolution } from '../domain/assistedBills';
import { ASSISTED_BILL_CONSENT_VERSION } from '../domain/assistedBills';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type AssistedBillTarget = { billId: string; revision: string; kind: AssistedBillKind };

export async function assistedBillOptions(client: MinteaClient, target: AssistedBillTarget, signal?: RequestSignal) {
  const request = client.rpc('assisted_bill_intake_state', {
    p_bill_id: target.billId, p_plan_revision: target.revision, p_kind: target.kind,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error || !data || typeof data !== 'object' || !('providers' in data) || !Array.isArray(data.providers)) {
    throw new Error('Could not check concierge availability.');
  }
  return {
    providers: data.providers as AssistedBillProvider[],
    openRequestId: typeof data.open_request_id === 'string' ? data.open_request_id : null,
  };
}

export async function assistedBillRequestDetail(client: MinteaClient, caseId: string, signal?: RequestSignal) {
  const request = client.rpc('assisted_bill_request', { p_case_id: caseId });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error || (data !== null && (typeof data !== 'object' || !('id' in data) || data.id !== caseId))) {
    throw new Error('Could not load this private request.');
  }
  return data as AssistedBillCase | null;
}

export async function assistedBillHistory(client: MinteaClient, cursor?: string, signal?: RequestSignal) {
  const request = client.rpc('assisted_bill_history', { p_before_id: cursor ?? null });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error || !Array.isArray(data)) throw new Error('Could not load your private requests.');
  return data as AssistedBillCase[];
}

export class AssistedBillSubmissionRejected extends Error {}

export async function submitAssistedBill(client: MinteaClient, target: AssistedBillTarget, provider: AssistedBillProvider,
  caseId: string, signal?: RequestSignal) {
  const request = client.rpc('assisted_bill_submit', {
    p_case_id: caseId, p_bill_id: target.billId, p_plan_revision: target.revision, p_kind: target.kind,
    p_provider: provider, p_consent_version: ASSISTED_BILL_CONSENT_VERSION,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error?.code === '40001') throw new AssistedBillSubmissionRejected('This bill changed. Reopen the current schedule before requesting help.');
  if (error?.code === '23505') throw new AssistedBillSubmissionRejected('Manage your open requests before starting another one for this bill.');
  if (error?.code === '55000') throw new AssistedBillSubmissionRejected('Concierge intake is unavailable. Use the provider steps or try again later.');
  if (error || data !== caseId) throw new Error('Could not confirm your request.');
  return data;
}

/** The server rejected this attempt. A network failure cannot make that guarantee. */
export class AssistedBillOutcomeRejected extends Error {
  readonly changed: boolean;

  constructor(changed: boolean) {
    super(changed
      ? 'This request changed. Go back to the request and refresh its status before trying again.'
      : 'The date was not saved. Check your device time zone and the date on the provider’s confirmation.');
    this.changed = changed;
  }
}

export async function resolveAssistedBill(client: MinteaClient, item: Pick<AssistedBillCase, 'id' | 'revision'>,
  requestId: string, action: AssistedBillResolution, date: string | null, timeZone: string, signal?: RequestSignal) {
  const request = client.rpc('assisted_bill_resolve_local', {
    p_case_id: item.id, p_revision: item.revision, p_request_id: requestId, p_action: action,
    p_confirmation_date: date, p_time_zone: timeZone,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error?.code === '40001') throw new AssistedBillOutcomeRejected(true);
  if (error?.code === '22023' && date !== null) throw new AssistedBillOutcomeRejected(false);
  if (error || data !== item.id) throw new Error('Could not confirm this update. Check the request status.');
  return data;
}
