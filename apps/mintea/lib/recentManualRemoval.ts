import type { MinteaClient } from '@mintea/core';

const missingPreview = (code?: string) => code === 'PGRST202' || code === '42883';

export async function fetchRecentManualRemoval(client: MinteaClient, householdId: string, signal: AbortSignal) {
  const startedAt = performance.now();
  const scope = { p_household_id: householdId };
  const latest = await client.rpc('recent_manual_transaction_removal_v2', scope).abortSignal(signal);
  const { data, error } = missingPreview(latest.error?.code)
    ? await client.rpc('recent_manual_transaction_removal', scope).abortSignal(signal)
    : latest;
  if (error) {
    if (missingPreview(error.code)) return null;
    throw new Error(error.message);
  }
  const removal = data?.[0];
  if (!removal) return null;
  const { checked_at, expires_at, ...preview } = removal;
  const account_id = 'account_id' in preview ? preview.account_id : null;
  // Use the server's remaining time and discount the whole request. The
  // receipt must disappear even when the device and server clocks disagree.
  const deadline = startedAt + Date.parse(expires_at) - Date.parse(checked_at);
  return deadline > performance.now() ? { ...preview, account_id, deadline } : null;
}
