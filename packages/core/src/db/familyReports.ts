import type { QueryFunctionContext } from '@tanstack/react-query';
import { readExportPages } from '../domain/exportPages';
import type { DateRange } from '../domain/dates';
import { readFamilyReportView, type ReportView } from '../domain/reports';
import { unwrap, type MinteaClient } from './client';
import { fetchReportPeriod } from './reports';

export type FamilyReport = { id: string; name: string; mine: boolean; view: ReportView | null };
export type FamilyReportRecipient = {
  user_id: string;
  membership_token: string;
  display_name: string | null;
  email: string | null;
};

type ReviewedRecipient = Pick<FamilyReportRecipient, 'user_id' | 'membership_token'>;

export async function fetchFamilyReportRecipients(client: MinteaClient, householdId: string, signal?: QueryFunctionContext['signal']): Promise<FamilyReportRecipient[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let request = client.rpc('list_family_report_recipients', { p_household_id: householdId }).order('user_id').limit(size);
    if (cursor) request = request.gt('user_id', cursor);
    if (signal) request = request.abortSignal(signal);
    return unwrap(await request).map((row) => ({ ...row, id: row.user_id }));
  });
  return rows.map(({ id: _id, ...recipient }) => recipient)
    .sort((a, b) => (a.display_name || a.email || '').localeCompare(b.display_name || b.email || '') || a.user_id.localeCompare(b.user_id));
}

export async function fetchFamilyReports(client: MinteaClient, householdId: string, reportId?: string, signal?: QueryFunctionContext['signal']): Promise<FamilyReport[]> {
  const list = () => client.rpc('list_family_report_views', { p_household_id: householdId, p_report_id: reportId });
  if (reportId !== undefined) {
    const request = list();
    const rows = unwrap(await (signal ? request.abortSignal(signal) : request));
    return rows.filter((row) => row.id === reportId)
      .map(({ id, name, mine, settings }) => ({ id, name, mine, view: readFamilyReportView(settings) }));
  }
  const rows = await readExportPages(async (cursor, size) => {
    let request = list().order('id').limit(size);
    if (cursor) request = request.gt('id', cursor);
    if (signal) request = request.abortSignal(signal);
    return unwrap(await request);
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map(({ id, name, mine, settings }) => ({ id, name, mine, view: readFamilyReportView(settings) }));
}

export async function publishFamilyReport(
  client: MinteaClient, householdId: string, name: string, requested: ReportView, recipients: ReviewedRecipient[],
) {
  const view = readFamilyReportView(requested);
  const title = name.trim();
  if (!view || !title || title.length > 60) throw new Error('Review the name and selected Family accounts before publishing.');
  if (!recipients.length || new Set(recipients.map(({ user_id }) => user_id)).size !== recipients.length) {
    throw new Error('Choose distinct Family recipients before publishing.');
  }
  const result = await client.rpc('publish_family_report_view', {
    p_household_id: householdId, p_name: title, p_period: view.period, p_grouping: view.grouping, p_currency: view.currency,
    p_accounts: view.filters.accountIds, p_categories: view.filters.categoryIds, p_tags: view.filters.tagIds,
    p_recipients: recipients.map(({ user_id, membership_token }) => ({ user_id, membership_token })),
  });
  if (result.error?.code === '23505') throw new Error('You already published a Family report with this name.');
  return unwrap(result);
}

export async function withdrawFamilyReport(client: MinteaClient, householdId: string, id: string) {
  const removed = unwrap(await client.rpc('withdraw_family_report_view', { p_household_id: householdId, p_report_id: id }));
  if (!removed) throw new Error('This Family report is unavailable. Refresh and try again.');
}

export async function fetchFamilyReportPeriod(client: MinteaClient, householdId: string, id: string, view: ReportView, range: DateRange, signal?: QueryFunctionContext['signal']) {
  const expected = JSON.stringify(readFamilyReportView(view));
  async function verify() {
    const [current] = await fetchFamilyReports(client, householdId, id, signal);
    if (!current?.view || JSON.stringify(current.view) !== expected) throw new Error('This Family report is no longer available.');
    return current.view;
  }
  const verified = await verify();
  const data = await fetchReportPeriod(client, range, true, {
    householdId, accountIds: new Set(verified.filters.accountIds), familyOnly: true, exactSubset: true, currency: verified.currency, signal,
  });
  await verify();
  return data;
}
