import type { QueryFunctionContext } from '@tanstack/react-query';
import { readExportPages } from '../domain/exportPages';
import type { ReportView } from '../domain/reports';
import { readSavedReportView } from '../domain/reports';
import { unwrap, type MinteaClient } from './client';

export async function fetchSavedReports(client: MinteaClient, householdId: string, signal?: QueryFunctionContext['signal']) {
  const rows = await readExportPages(async (cursor, size) => {
    let request = client.from('saved_reports').select('*').eq('household_id', householdId).order('id').limit(size);
    if (cursor) request = request.gt('id', cursor);
    if (signal) request = request.abortSignal(signal);
    return unwrap(await request);
  });
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    updatedAt: row.updated_at,
    view: readSavedReportView(row.settings),
  }));
}

export type SavedReport = Awaited<ReturnType<typeof fetchSavedReports>>[number];

export async function saveReportView(
  client: MinteaClient,
  scope: { userId: string; householdId: string },
  name: string,
  view: ReportView,
  existing?: Pick<SavedReport, 'id' | 'updatedAt'>,
): Promise<void> {
  const title = name.trim();
  const settings = readSavedReportView(view);
  if (!title || title.length > 60 || !settings) throw new Error('Enter a name and valid report filters.');
  const table = client.from('saved_reports');
  const write = existing
    ? table.update({ name: title, settings })
      .eq('id', existing.id)
      .eq('household_id', scope.householdId)
      .eq('updated_at', existing.updatedAt)
    : table.insert({ owner_user_id: scope.userId, household_id: scope.householdId, name: title, settings });
  const result = await write.select('id');
  if (result.error?.code === '23505') throw new Error('A report already uses this name.');
  if (!unwrap(result).length) throw new Error('This saved report changed. Open it again before saving changes.');
}

export async function deleteReportView(
  client: MinteaClient,
  householdId: string,
  report: Pick<SavedReport, 'id' | 'updatedAt'>,
): Promise<void> {
  const result = await client.from('saved_reports').delete()
    .eq('id', report.id)
    .eq('household_id', householdId)
    .eq('updated_at', report.updatedAt)
    .select('id');
  if (!unwrap(result).length) throw new Error('This saved report changed. Refresh the saved reports and try again.');
}
