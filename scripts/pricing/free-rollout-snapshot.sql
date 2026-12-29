-- Included after the existing inventory query in the same SELECT.
utc_month as (
  select date_trunc('month', statement_timestamp() at time zone 'UTC')::date as month_start
), periods as (
  select n as months_ago, (utc_month.month_start - n * interval '1 month')::date as month_start
  from utc_month cross join generate_series(0, 2) n
), pilot as (
  select jsonb_build_object(
    'spent', p.spent,
    'receipt_count', (select count(*) from mintea_plaid_pilot.receipts),
    'enabled_remaining', case
      when not p.enabled then 0
      when p.reader_id is not null and p.household_id is not null
        and p.household_lifetime_limit > 0 and p.lifetime_limit >= p.household_lifetime_limit
        then greatest(p.lifetime_limit - p.spent, 0)
    end
  ) as policy
  from mintea_plaid_pilot.policy p where p.singleton
), monthly as (
  select 'plaid_balance' as provider, m.months_ago, p.enabled, p.household_monthly_limit, p.service_monthly_limit,
    coalesce((select usage.requests from mintea_plaid_balance.service_usage usage
      where usage.month_start = m.month_start), 0) as service_reserved,
    (select coalesce(sum(usage.requests), 0) from mintea_plaid_balance.household_usage usage
      where usage.month_start = m.month_start) as household_reserved
  from mintea_plaid_balance.policy p cross join periods m where p.singleton
  union all
  select 'rentcast', m.months_ago, p.enabled, p.household_monthly_limit, p.service_monthly_limit,
    coalesce((select usage.requests from mintea_property_estimates.service_usage usage
      where usage.month_start = m.month_start), 0),
    (select coalesce(sum(usage.requests), 0) from mintea_property_estimates.household_usage usage
      where usage.month_start = m.month_start)
  from mintea_property_estimates.policy p cross join periods m where p.singleton
), usage_history as (
  select provider, jsonb_agg(jsonb_build_object(
    'service_reserved', service_reserved, 'household_reserved', household_reserved
  ) order by months_ago) as previous
  from monthly where months_ago > 0 group by provider
)
select jsonb_build_object(
  'snapshot_schema', 5,
  'backend_release', (select contract || '@' || revision from mintea_deploy.backend where singleton),
  'month_utc', to_char(utc_month.month_start, 'YYYY-MM'),
  'snapshot_utc', inventory.bank_cost_reconciliation->'snapshot_utc',
  'production_saved_items', inventory.bank_cost_reconciliation#>'{production,saved_item_candidates}',
  'production_detached_items', inventory.bank_cost_reconciliation#>'{production,known_detached_item_candidates}',
  'production_unidentified_exchanges', inventory.bank_cost_reconciliation#>'{production,unidentified_open_exchange_receipts}',
  'unattributed_removal_fences', inventory.bank_cost_reconciliation->'unattributed_local_removal_fences',
  'households', (select count(*) from public.households),
  -- A person leaving Family can create a new home without a new signup.
  -- Keep the original household in the budget, even if currently inactive.
  'family_separation_slots', (
    select count(*) - count(distinct household_id) from public.household_members
  ),
  'registration', (
    select jsonb_build_object(
      'verified', g.verified, 'activated', p.activated,
      'lifetime_limit', p.lifetime_limit, 'used', p.used
    )
    from mintea_registration.policy p cross join registration_guard g where p.singleton
  ),
  -- All states reserve room, including uploads in progress and files
  -- waiting for confirmed deletion. Never return object paths or owners.
  'receipts', (
    select jsonb_build_object(
      'verified', g.verified, 'activated', p.activated,
      'lifetime_limit_bytes', p.lifetime_limit_bytes, 'used_bytes', p.used_bytes,
      'recorded_bytes', files.recorded_bytes, 'largest_bytes', files.largest_bytes
    )
    from mintea_receipt_budget.policy p cross join receipt_guard g cross join (
      select case when count(*) filter (where size_bytes is null or size_bytes not between 1 and 5242880) = 0
        then coalesce(sum(size_bytes), 0) end as recorded_bytes, coalesce(max(size_bytes), 0) as largest_bytes
      from public.transaction_receipts
    ) files where p.singleton
  ),
  'plaid_pilot', (select policy from pilot),
  'monthly', (select jsonb_object_agg(provider, jsonb_build_object(
    'enabled_service_cap', case
      when not enabled then 0
      when household_monthly_limit > 0 and service_monthly_limit >= household_monthly_limit then service_monthly_limit
    end,
    'service_reserved', service_reserved,
    'household_reserved', household_reserved,
    'previous', previous
  )) from monthly join usage_history using (provider) where months_ago = 0)
) as free_rollout_snapshot
from inventory cross join utc_month;
