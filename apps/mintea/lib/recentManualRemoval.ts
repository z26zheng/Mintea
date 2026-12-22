import type { MinteaClient } from '@mintea/core';

export async function fetchRecentManualRemoval(client: MinteaClient, householdId: string, signal: AbortSignal) {
  const startedAt = performance.now();
  const { data, error } = await client.rpc('recent_manual_transaction_removal', { p_household_id: householdId }).abortSignal(signal);
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') return null;
    throw new Error(error.message);
  }
  const removal = data?.[0];
  if (!removal) return null;
  const { checked_at, expires_at, ...preview } = removal;
  // Use the server's remaining time and discount the whole request. The
  // receipt must disappear even when the device and server clocks disagree.
  const deadline = startedAt + Date.parse(expires_at) - Date.parse(checked_at);
  return deadline > performance.now() ? { ...preview, deadline } : null;
}
