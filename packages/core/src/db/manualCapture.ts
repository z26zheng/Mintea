import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import { unwrap, type MinteaClient } from './client';
import type { IsoDate } from '../domain/dates';
import type { AccountVisibility } from '../types/database';

export type ManualCaptureKind = 'expense' | 'income' | 'transfer';
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type ManualCaptureInput = {
  householdId: string;
  requestId: string;
  kind: ManualCaptureKind;
  accountId: string;
  accountVisibility: AccountVisibility;
  destinationAccountId?: string;
  destinationVisibility?: AccountVisibility;
  currency: string;
  date: IsoDate;
  amountCents: number;
  description: string;
  notes?: string;
  categoryId?: string;
  tagIds?: string[];
  skipSavedRules?: boolean;
};

/** Records the entry, optional second leg, tags, and retry receipt together. */
export async function captureManualTransaction(client: MinteaClient, input: ManualCaptureInput, signal?: RequestSignal) {
  rejectPaymentCardText(input.description, input.notes);
  const request = client.rpc('capture_manual_transaction', {
    p_household_id: input.householdId,
    p_request_id: input.requestId,
    p_kind: input.kind,
    p_account_id: input.accountId,
    p_expected_account_visibility: input.accountVisibility,
    p_currency: input.currency,
    p_date: input.date,
    p_amount_cents: input.amountCents,
    p_description: input.description,
    p_notes: input.notes,
    p_category_id: input.categoryId,
    p_tag_ids: input.tagIds,
    p_transfer_account_id: input.destinationAccountId,
    p_expected_transfer_visibility: input.destinationVisibility,
    // Older servers can still record ordinary entries. They reject this
    // parameter when they cannot honor the requested exception.
    ...(input.skipSavedRules ? { p_skip_saved_rules: true } : {}),
  });
  return unwrap(await (signal ? request.abortSignal(signal) : request).single());
}

export async function checkManualRecording(
  client: MinteaClient, householdId: string, requestId: string, signal: RequestSignal,
): Promise<string | null> {
  const result = await client.rpc('check_manual_recording', { p_household_id: householdId, p_request_id: requestId })
    .abortSignal(signal);
  const rows = unwrap(result);
  const id = Array.isArray(rows) && rows.length === 1 ? rows[0]?.transaction_id : null;
  return typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id : null;
}
