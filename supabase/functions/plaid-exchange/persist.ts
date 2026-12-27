import type { SupabaseClient } from '../_shared/supabase.ts';

export type ExchangeAttempt = { p_fingerprint: string; p_attempt_id: string };
export type ProviderGrant = { item_id: string; access_token: string };

export async function persistExchangedGrant(
  admin: SupabaseClient, ownerId: string, attempt: ExchangeAttempt, grant: ProviderGrant,
): Promise<boolean> {
  const stage = () => admin.rpc('stage_plaid_exchange', {
    p_owner_id: ownerId, ...attempt, p_provider_item_id: grant.item_id, p_access_token: grant.access_token,
  });
  const recorded = await stage();
  if (!recorded.error) return recorded.data === true;
  // A lost reply can conceal a committed stage. An identical retry preserves
  // that grant for attachment or review, with no provider side effect.
  const retried = await stage();
  return !retried.error && retried.data === true;
}
