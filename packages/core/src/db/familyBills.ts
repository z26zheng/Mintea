import { readExportPages } from '../domain/exportPages';
import type { FamilyBillShare, FamilyBillShareOption, FamilyBillSharePreviewRow, Json } from '../types/database';
import { unwrap, type MinteaClient } from './client';
import type { FamilyReportRecipient } from './familyReports';

type Signal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];
type ReviewedRecipient = Pick<FamilyReportRecipient, 'user_id' | 'membership_token'>;
type BillRecipient = FamilyReportRecipient & { already_shared: boolean };
export type FamilyBillShareReview = Omit<FamilyBillSharePreviewRow, 'recipients'> & {
  recipients: BillRecipient[];
};

function readRecipient(value: Json): BillRecipient {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || typeof value.already_shared !== 'boolean'
    || typeof value.user_id !== 'string' || typeof value.membership_token !== 'string'
    || (typeof value.display_name !== 'string' && value.display_name !== null)
    || (typeof value.email !== 'string' && value.email !== null)) {
    throw new Error('Could not verify the named Family recipients.');
  }
  return {
    user_id: value.user_id, membership_token: value.membership_token, display_name: value.display_name,
    email: value.email, already_shared: value.already_shared,
  };
}

export async function fetchFamilyBillShareOptions(
  client: MinteaClient, householdId: string, signal?: Signal,
): Promise<FamilyBillShareOption[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let request = client.rpc('list_family_bill_share_options', { p_household_id: householdId }).order('id').limit(size);
    if (cursor) request = request.gt('id', cursor);
    if (signal) request = request.abortSignal(signal);
    return unwrap(await request);
  }, undefined, { signal });
  return rows.sort((a, b) => a.next_due_on.localeCompare(b.next_due_on) || a.name.localeCompare(b.name));
}

export async function fetchFamilyBillShares(client: MinteaClient, householdId: string, signal?: Signal): Promise<FamilyBillShare[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let request = client.rpc('list_family_bill_shares', { p_household_id: householdId }).order('id').limit(size);
    if (cursor) request = request.gt('id', cursor);
    if (signal) request = request.abortSignal(signal);
    return unwrap(await request);
  }, undefined, { signal });
  return rows.sort((a, b) => (a.next_due_on ?? '9999-12-31').localeCompare(b.next_due_on ?? '9999-12-31')
    || a.name.localeCompare(b.name));
}

export async function previewFamilyBillShare(client: MinteaClient, householdId: string, planId: string, signal?: Signal) {
  const request = client.rpc('preview_family_bill_share', { p_household_id: householdId, p_plan_id: planId });
  const [review] = unwrap(await (signal ? request.abortSignal(signal) : request));
  if (!review || !Array.isArray(review.recipients)) throw new Error('This bill is unavailable for Family sharing.');
  return { ...review, recipients: review.recipients.map(readRecipient) } satisfies FamilyBillShareReview;
}

export async function publishFamilyBillShare(
  client: MinteaClient, householdId: string, planId: string, revision: string, recipients: ReviewedRecipient[],
) {
  return unwrap(await client.rpc('publish_family_bill_share', {
    p_household_id: householdId, p_plan_id: planId, p_revision: revision,
    p_recipients: recipients.map(({ user_id, membership_token }) => ({ user_id, membership_token })),
  }));
}

export async function withdrawFamilyBillShare(client: MinteaClient, householdId: string, id: string) {
  const removed = unwrap(await client.rpc('withdraw_family_bill_share', { p_household_id: householdId, p_share_id: id }));
  if (!removed) throw new Error('This share changed. Refresh Family bills.');
}

export async function dismissFamilyBillShare(client: MinteaClient, householdId: string, id: string) {
  const removed = unwrap(await client.rpc('dismiss_family_bill_share', { p_household_id: householdId, p_share_id: id }));
  if (!removed) throw new Error('This shared schedule changed. Refresh Family bills.');
}
