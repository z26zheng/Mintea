import type {
  HouseholdEntitlementRow,
  SubscriptionPlanRow,
} from '../types/database';
import type { MinteaClient } from './client';
import { unwrap } from './client';
import { fetchProfile } from './session';

/**
 * Loads the server-side entitlement for the caller's household.
 *
 * The client may use this to decide which screen to render, but it never
 * authorizes a write from this value. RLS and the database helper remain the
 * authority for gated data.
 */
export async function fetchHouseholdEntitlement(
  client: MinteaClient,
): Promise<HouseholdEntitlementRow> {
  const profile = await fetchProfile(client);

  return unwrap(
    await client
      .from('household_entitlements')
      .select('*')
      .eq('household_id', profile.household_id)
      .single(),
  );
}

/** Active plans are public catalog data; product mappings stay server-only. */
export async function fetchSubscriptionPlans(
  client: MinteaClient,
): Promise<SubscriptionPlanRow[]> {
  return unwrap(
    await client
      .from('subscription_plans')
      .select('*')
      .eq('is_active', true)
      .order('price_cents', { ascending: true }),
  );
}
