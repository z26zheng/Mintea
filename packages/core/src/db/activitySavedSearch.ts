import { ACTIVITY_SAVED_SEARCH_LIMIT, readActivitySearchSettings, validActivitySearchText,
  type ActivitySearchSettings, type OpenActivitySearch, type SavedActivitySearch } from '../domain/activitySavedSearch';
import { unwrap, type MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';

type Signal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];
const unavailable = 'Could not verify the saved searches. Refresh and try again.';

export async function fetchActivitySavedSearches(
  client: MinteaClient, householdId: string, signal?: Signal, includeQuery = false,
): Promise<SavedActivitySearch[]> {
  let request = client.rpc('list_activity_saved_searches_v2', { p_household_id: householdId, p_include_query: includeQuery });
  if (signal) request = request.abortSignal(signal);
  const rows = unwrap(await request);
  if (!Array.isArray(rows) || rows.length > ACTIVITY_SAVED_SEARCH_LIMIT) throw new Error(unavailable);
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(unavailable);
    const { id, name, revision, settings, query_text } = row;
    const decoded = settings === null ? null : readActivitySearchSettings(settings);
    if (typeof id !== 'string' || typeof revision !== 'string' || typeof name !== 'string' || (!decoded && settings !== null)
      || (includeQuery && !validActivitySearchText(query_text))) {
      throw new Error(unavailable);
    }
    return { id, name, revision, settings: decoded, queryText: includeQuery && validActivitySearchText(query_text) ? query_text : null };
  });
}

export async function openActivitySavedSearch(client: MinteaClient, householdId: string, search: OpenActivitySearch) {
  const result = unwrap(await client.rpc('open_activity_saved_search_v2', {
    p_household_id: householdId, p_id: search.id, p_revision: search.revision,
  }));
  const settings = readActivitySearchSettings(result);
  if (!settings) throw new Error('This saved search is unavailable. Refresh and try again.');
  return settings;
}

export async function saveActivitySavedSearch(
  client: MinteaClient, householdId: string, name: string, settings: ActivitySearchSettings | null, existing?: OpenActivitySearch,
) {
  rejectPaymentCardText(name, settings?.query);
  return unwrap(await client.rpc('save_activity_saved_search', {
    p_household_id: householdId, p_name: name, p_settings: settings ? { ...settings, currency: settings.currency ?? null } : null,
    ...(existing ? { p_id: existing.id, p_revision: existing.revision } : {}),
  }));
}

export async function removeActivitySavedSearch(client: MinteaClient, householdId: string, existing: OpenActivitySearch) {
  const { error } = await client.rpc('remove_activity_saved_search', {
    p_household_id: householdId, p_id: existing.id, p_revision: existing.revision,
  });
  if (error) unwrap({ data: null, error });
}
