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
  if (error) throw new Error('Could not load this private request.');
  return data as AssistedBillCase | null;
}

export async function assistedBillHistory(client: MinteaClient, cursor?: string, signal?: RequestSignal) {
  const request = client.rpc('assisted_bill_history', { p_before_id: cursor ?? null });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error || !Array.isArray(data)) throw new Error('Could not load your private requests.');
  return data as AssistedBillCase[];
}

export async function submitAssistedBill(client: MinteaClient, target: AssistedBillTarget, provider: AssistedBillProvider, caseId: string) {
  const { data, error } = await client.rpc('assisted_bill_submit', {
    p_case_id: caseId, p_bill_id: target.billId, p_plan_revision: target.revision, p_kind: target.kind,
    p_provider: provider, p_consent_version: ASSISTED_BILL_CONSENT_VERSION,
  });
  if (error?.code === '40001') throw new Error('This bill changed. Reopen the current schedule before requesting help.');
  if (error?.code === '23505') throw new Error('Manage your open requests before starting another one for this bill.');
  if (error?.code === '55000') throw new Error('Concierge intake is unavailable. Use the provider steps or try again later.');
  if (error || !data) throw new Error('Could not confirm your request. Try again to safely check the same request.');
  return data;
}

export async function resolveAssistedBill(client: MinteaClient, item: Pick<AssistedBillCase, 'id' | 'revision'>,
  requestId: string, action: AssistedBillResolution, date: string | null, signal?: RequestSignal) {
  const request = client.rpc('assisted_bill_resolve', {
    p_case_id: item.id, p_revision: item.revision, p_request_id: requestId, p_action: action, p_confirmation_date: date,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error?.code === '40001') throw new Error('This request changed. Review the latest status and try again.');
  if (error?.code === '22023') throw new Error('Check the provider-confirmed date and the request status.');
  if (error || data !== item.id) throw new Error('Could not confirm this update. Check the request status.');
  return data;
}
