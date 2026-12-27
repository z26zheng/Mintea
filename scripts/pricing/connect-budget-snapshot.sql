-- The same aggregate state is read when reviewing a plan and inside its SQL.
balance_usage as (
  select offset_month, coalesce(service.requests, 0)::bigint as service,
    (select coalesce(sum(usage.requests), 0)
      from mintea_plaid_balance.household_usage usage where usage.month_start = period.month_start) as household
  from generate_series(0, 2) offset_month
  cross join lateral (
    select (date_trunc('month', statement_timestamp() at time zone 'UTC') - offset_month * interval '1 month')::date as month_start
  ) period
  left join mintea_plaid_balance.service_usage service on service.month_start = period.month_start
), ready_households as (
  select billing.household_id, billing.funded_through, w.starts_at, w.ends_at, w.carried_slots, w.starts, w.exchanges
    from mintea_billing.policy billing
    join public.households h on h.id = billing.household_id
    join mintea_connect.policy bank on bank.household_id = billing.household_id
    join mintea_connect.provider_windows w on w.household_id = billing.household_id
    cross join mintea_plaid_pilot.policy pilot
    where pilot.singleton and h.plaid_environment = 'production' and bank.enabled and billing.funded_through is not null
      and w.starts_at <= statement_timestamp() and w.ends_at > statement_timestamp()
      and w.carried_slots::bigint + w.exchanges <= 2
      and mintea_connect.window_evidence_is_consistent(w)
      and exists (select 1 from public.household_members member
        join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
        where member.household_id = billing.household_id and member.role = 'owner'
          and not exists (select 1 from public.account_deletion_requests deletion
            where deletion.user_id = member.user_id or (deletion.household_id = member.household_id
              and deletion.outcome = 'household-deleted' and deletion.database_completed_at is null)))
      and (mintea_connect.link_dispatch_budget_ms(w, pilot.lifetime_limit - pilot.spent, statement_timestamp()) > 0
        or mintea_connect.has_paid_checkout_bank(billing.household_id, statement_timestamp()))
), rollout_state as (
  select jsonb_build_object(
    'backendRelease', public.mintea_release_version(),
    'checkoutLimit', budget.checkout_limit,
    'hasBudgetReview', budget.reviewed_model is not null or budget.reviewed_at is not null
      or budget.reviewed_checkout_through is not null or budget.reviewed_opening_service_days is not null
      or exists (select 1 from mintea_billing.opening_windows),
    'issued', budget.issued,
    'checkouts', (select count(*) from mintea_billing.checkouts),
    'subscriptions', (select count(*) from mintea_billing.subscriptions),
    'balanceAttempts', (select count(*) from mintea_connect_balance.attempts),
    'enabledSalesPolicies', (select count(*) from mintea_billing.policy where checkout_enabled),
    'readyHouseholds', (select count(*) from ready_households),
    'coverageThrough', (select to_char(min(funded_through) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from ready_households),
    'openingProviderThrough', (select to_char(min(ends_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from ready_households),
    -- Each quota bucket with time inside an opening invoice can incur its
    -- own calls. A cutoff at the start of a UTC month excludes that month.
    'openingUtcBuckets', (select coalesce(max(buckets.months), 0) from ready_households
      cross join lateral (select count(*) as months from generate_series(
        date_trunc('month', starts_at at time zone 'UTC'),
        (ends_at at time zone 'UTC') - interval '1 microsecond', interval '1 month'
      )) buckets),
    'coverageFingerprint', (select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(
      household_id, extract(epoch from funded_through), extract(epoch from starts_at), extract(epoch from ends_at),
      carried_slots, starts, exchanges) order by household_id)::text, '[]'), 'UTF8')), 'hex') from ready_households),
    'households', (select count(*) from public.households),
    'familySeparationSlots', (select count(*) - count(distinct household_id) from public.household_members),
    'legacyItems', (inventory.bank_cost_reconciliation#>>'{production,saved_item_candidates}')::bigint
      + (inventory.bank_cost_reconciliation#>>'{production,known_detached_item_candidates}')::bigint,
    'unresolvedItems', (inventory.bank_cost_reconciliation#>>'{production,unidentified_open_exchange_receipts}')::bigint
      + (inventory.bank_cost_reconciliation->>'unattributed_local_removal_fences')::bigint,
    'pilotEnabled', pilot.enabled,
    'pilotSpent', pilot.spent,
    'pilotReceipts', (select count(*) from mintea_plaid_pilot.receipts),
    'pilotLimit', pilot.lifetime_limit,
    'legacyDispatchHeadroom', case when mintea_billing.is_managed(pilot.household_id) is not true
      then greatest(0, least(pilot.lifetime_limit - pilot.spent,
        pilot.household_lifetime_limit - (select count(*) from mintea_plaid_pilot.receipts r where r.household_id = pilot.household_id)))
      else 0 end,
    'paidReservedDispatches', mintea_connect.paid_reserved_units(statement_timestamp()),
    'balanceEnabled', balance.enabled,
    'balanceHouseholdLimit', balance.household_monthly_limit,
    'balanceServiceLimit', balance.service_monthly_limit,
    'balanceUsage', (select jsonb_agg(jsonb_build_array(service, household) order by offset_month) from balance_usage)
  ) as state
  from inventory cross join mintea_plaid_pilot.policy pilot cross join mintea_billing.budget budget
    cross join mintea_plaid_balance.policy balance
  where pilot.singleton and budget.singleton and balance.singleton
)
