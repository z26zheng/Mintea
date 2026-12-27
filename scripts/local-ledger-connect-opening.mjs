export const reviewFixtureConnectRenewal = `
  update mintea_billing.monitor set renewal_review = repeat('b', 64),
    renewal_scope = mintea_billing.renewal_review_scope(), renewal_as_of = clock_timestamp(),
    renewal_expires_at = clock_timestamp() + interval '2 hours' where singleton;
`;

// Test-only review evidence. The real operator workflow verifies the costs
// and provider inventory before writing an initial opening approval.
export const reviewFixtureConnectOpening = `
  update mintea_billing.budget set
    reviewed_model = coalesce(reviewed_model, repeat('a',64)),
    reviewed_at = coalesce(reviewed_at, clock_timestamp()),
    reviewed_checkout_through = coalesce(reviewed_checkout_through, clock_timestamp() + interval '4 hours'),
    reviewed_opening_service_days = coalesce(reviewed_opening_service_days, 4)
    where singleton;
  insert into mintea_billing.opening_windows (household_id, reviewed_model, starts_at, ends_at)
    select w.household_id, b.reviewed_model, w.starts_at, w.ends_at
    from mintea_connect.provider_windows w join mintea_billing.policy p on p.household_id = w.household_id
    cross join mintea_billing.budget b
    where b.singleton and w.starts_at <= clock_timestamp() and w.ends_at > clock_timestamp()
    on conflict (household_id) do nothing;
  ${reviewFixtureConnectRenewal}
`;

export const fixtureConnectProviderWindows = `
  insert into mintea_connect.policy (household_id) select household_id from mintea_billing.policy;
  insert into mintea_connect.provider_windows (household_id, starts_at, ends_at, carried_slots)
    select household_id, clock_timestamp() - interval '1 day', clock_timestamp() + interval '29 days', 0
    from mintea_billing.policy;
`;
