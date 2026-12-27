clock as (
  select date_trunc('second', statement_timestamp()) as as_of,
    mintea_connect_balance.month_start(statement_timestamp()) as utc_month
), held as (
  select c.id, c.source, c.cadence, c.created_at, c.expires_at, c.household_id,
    mintea_billing.carryable_checkout(c) as eligible
  from mintea_billing.checkouts c
  where c.resolved_at is null and c.released_at is null
), hold_counts as (
  select
    count(*) filter (where source <> 'stripe') as native_holds,
    count(*) filter (where source = 'stripe') as stripe_holds,
    count(*) filter (where expires_at <= as_of) as overdue_holds,
    count(*) filter (where eligible is not true) as conflicting_holds,
    encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(
      id, source, cadence, household_id, extract(epoch from created_at), extract(epoch from expires_at)
    ) order by id)::text, '[]'), 'UTF8')), 'hex') as hold_scope
  from held cross join clock
), terms as (
  select s.checkout_id, coalesce(c.household_id, b.household_id) as household_id, s.source,
    billing_closed,
    greatest(s.paid_through, s.grace_through) as sold_through,
    case when not billing_closed then greatest(as_of, charge_boundary) end as next_charge,
    s.source <> 'stripe' and not billing_closed and (s.status = 'pending' or verified_through is null) as late_native,
    case
      when billing_closed then greatest(s.paid_through, s.grace_through)
      when verified_through is null then greatest(as_of + interval '24 hours', c.expires_at)
        + interval '24 hours' * (first_term_days + renewal_days)
      else greatest(as_of, verified_through) + interval '24 hours' * renewal_days
    end as service_through,
    s.verified_at > statement_timestamp()
      or coalesce(not isfinite(s.paid_through), false) or coalesce(not isfinite(s.grace_through), false)
      or (not billing_closed and (
        (s.store_next_cadence is not null and (s.store_period_end is null or s.store_period_end <= as_of)) or
        (s.status = 'pending' and not mintea_billing.carryable_checkout(c))
        or (s.status <> 'pending' and (s.paid_through is null
          or greatest(s.paid_through, s.grace_through) <= as_of
          or s.status in ('lapsed', 'refunded', 'revoked'))))) as review_required
  from mintea_billing.subscriptions s
  join mintea_billing.checkouts c on c.id = s.checkout_id
  join mintea_billing.subjects b on b.id = s.subject_id
  cross join clock
  cross join lateral (
    -- A closed predecessor can still be followed by a scheduled charge.
    -- Retain the last paid/service boundaries across expiry or refund.
    select s.provider_closed and s.store_next_cadence is null as billing_closed,
      case when s.store_next_cadence is not null then s.store_period_end else s.paid_through end as charge_boundary,
      greatest(s.paid_through, s.grace_through, s.store_period_end, s.store_service_end) as verified_through,
      case c.cadence when 'annual' then 368 else 33 end as first_term_days,
      -- An Apple or Play subscriber can renew at the annual cadence.
      case when s.source <> 'stripe' or s.cadence = 'annual' then 368 else 33 end as renewal_days
  ) exposure
  where s.environment = 'production' and (not billing_closed or greatest(s.paid_through, s.grace_through) > as_of)
), unresolved_checkouts as (
  select c.household_id, c.source, c.expires_at,
    -- Approval may arrive at any time before the next daily funding check.
    greatest(as_of + interval '24 hours', c.expires_at) + interval '24 hours' * (
      case c.cadence when 'annual' then 368 else 33 end
      + case when c.source <> 'stripe' or c.cadence = 'annual' then 368 else 33 end
    ) as service_through
  from held c cross join clock
  where not exists (select 1 from terms t where t.checkout_id = c.id)
), sales as (
  select
    least(coalesce(max(b.checkout_limit - b.issued), 0),
      count(*) filter (where p.checkout_enabled and w.household_id is not null)) as remaining,
    greatest(max(b.reviewed_checkout_through), max(as_of) + interval '24 hours') as reviewed_through
  from mintea_billing.budget b cross join clock
  left join mintea_billing.policy p on true
  left join mintea_billing.opening_windows w on w.household_id = p.household_id and w.reviewed_model = b.reviewed_model
  where b.singleton and b.reviewed_checkout_through >= as_of + interval '60 minutes'
), commitments as (
  select household_id, service_through from terms
  union all
  select household_id, service_through from unresolved_checkouts
  union all
  select p.household_id, reviewed_through + interval '24 hours' * (2 * 368)
  from sales join mintea_billing.policy p on p.checkout_enabled
  join mintea_billing.opening_windows w using (household_id)
  join mintea_billing.budget b on b.singleton and b.reviewed_model = w.reviewed_model
  where sales.remaining > 0
), windows as (
  select c.household_id, min(w.ends_at) as window_through,
    max((select count(*) from generate_series(date_trunc('month', w.starts_at at time zone 'UTC'),
      (w.ends_at at time zone 'UTC') - interval '1 microsecond', interval '1 month'))) as utc_buckets,
    bool_and(mintea_connect.paid_window_is_funded(w, as_of) is true) as funded
  from (select distinct household_id from commitments where household_id is not null) c
  join mintea_connect.policy p on p.household_id = c.household_id and p.enabled
  join mintea_connect.provider_windows w on w.household_id = c.household_id
  cross join clock
  where w.starts_at <= as_of and w.ends_at > as_of and mintea_connect.window_evidence_is_consistent(w)
  group by c.household_id
  having count(*) = 1
), link_holds as (
  select l.household_id, count(*) as held, mintea_billing.is_managed(l.household_id) as paid_lane,
    p.enabled and mintea_billing.is_managed(l.household_id) as reserved_by_paid_window
  from mintea_connect.link_starts l
  join mintea_connect.provider_windows w on w.household_id = l.household_id and w.starts_at = l.starts_at
  join mintea_connect.policy p on p.household_id = l.household_id
  cross join clock
  where w.starts_at <= as_of and w.ends_at > as_of and w.reviewed_carry is null and not l.claimed
  group by l.household_id, p.enabled
), dispatch_funding as (
  select (select coalesce(sum(held), 0) from link_holds) as provider_link_holds,
    coalesce((
      select p.enabled and p.spent = (select count(*) from mintea_plaid_pilot.receipts)
        and p.lifetime_limit - p.spent >= mintea_connect.paid_reserved_units(as_of)
          + (select coalesce(sum(held), 0) from link_holds where not reserved_by_paid_window)
        and not exists (
          select 1 from link_holds l
          where not l.paid_lane and (
            l.household_id is distinct from p.household_id or p.household_lifetime_limit
              - (select count(*) from mintea_plaid_pilot.receipts r where r.household_id = l.household_id) < l.held
          )
        )
      from mintea_plaid_pilot.policy p where p.singleton
    ), false) as funded
  from clock
), household_coverage as (
  select count(*) filter (where p.funded_through is null or c.service_through is null) as missing_funding,
    count(*) filter (where w.window_through is null) as missing_provider_window,
    count(*) filter (where w.funded is false) as unfunded_provider_window,
    floor(min(extract(epoch from (p.funded_through - c.service_through)))
      filter (where p.funded_through is not null and isfinite(c.service_through))) as funding_slack_seconds,
    min(w.window_through) filter (where w.window_through < c.service_through) as next_window_close,
    max(c.service_through) as service_through
  from commitments c
  left join mintea_billing.policy p on p.household_id = c.household_id
  left join windows w on w.household_id = c.household_id
), balance_ledger as (
  select offset_month, coalesce(s.requests, 0) as service, h.reserved as households
  from clock cross join generate_series(0, 2) offset_month
  cross join lateral (select (utc_month - offset_month * interval '1 month')::date as month_start) bucket
  left join mintea_plaid_balance.service_usage s using (month_start)
  cross join lateral (
    select coalesce(sum(u.requests), 0) as reserved from mintea_plaid_balance.household_usage u
    where u.month_start = bucket.month_start
  ) h
), balance_usage as (
  select a.household_id, count(*) as attempts, coalesce(max(u.requests), 0) as charged
  from mintea_connect_balance.attempts a
  cross join clock
  left join mintea_plaid_balance.household_usage u using (month_start, household_id)
  where a.month_start = utc_month
  group by a.household_id
), balance_demand as (
  select count(*) as households, count(*) filter (
      where coalesce(u.requests, 0) + 2 - coalesce(a.attempts, 0) > p.household_monthly_limit
    ) as short_households, coalesce(sum(a.attempts), 0) as reserved_attempts
  from (
    select household_id from terms where household_id is not null
    union
    select household_id from unresolved_checkouts where household_id is not null
  ) commitments cross join clock
  left join balance_usage a using (household_id)
  left join mintea_plaid_balance.household_usage u on u.household_id = commitments.household_id and u.month_start = utc_month
  left join mintea_plaid_balance.policy p on p.singleton
), balance_funding as (
  select coalesce(p.enabled and p.household_monthly_limit >= 2
    and p.service_monthly_limit >= 2 * (d.households + sales.remaining) + b.service - d.reserved_attempts
    and d.short_households = 0 and not exists (select 1 from balance_ledger where service <> households)
      and not exists (select 1 from balance_usage where attempts > charged), false) as funded,
    greatest(case when p.enabled then p.service_monthly_limit else 0 end,
      (select max(service) from balance_ledger)) as attempts_per_utc_month
  from balance_demand d cross join sales cross join balance_ledger b
  left join mintea_plaid_balance.policy p on p.singleton
  where b.offset_month = 0
), billing_counts as (
  select
    count(*) as terms,
    count(*) filter (where not billing_closed) as open_subscriptions,
    count(*) filter (where source = 'stripe' and not billing_closed) as stripe_open,
    count(*) filter (where late_native) as native_pending,
    count(*) filter (where review_required) as missing_provider_evidence,
    max(sold_through) filter (where sold_through > as_of) as sold_through,
    min(sold_through) filter (where sold_through > as_of) as next_coverage_end,
    min(next_charge) as next_charge
  from terms cross join clock
), checkout_counts as (
  select count(*) as unresolved,
    count(*) filter (where source <> 'stripe') as native_uncertain
  from unresolved_checkouts
)
select jsonb_build_object(
  'schema', 5,
  'budgetModel', (select reviewed_model from mintea_billing.budget where singleton),
  'providerUtcBuckets', coalesce((select max(utc_buckets) from windows), 0),
  'householdExposure', (select count(*) from public.households)
    + (select count(*) - count(distinct household_id) from public.household_members),
  'holdScope', hold_scope,
  'nativeAuthorizations', native_holds,
  'stripeAuthorizations', stripe_holds,
  'overdueAuthorizations', overdue_holds,
  'reviewScope', mintea_billing.renewal_review_scope(),
  'backendRelease', public.mintea_release_version(),
  'snapshotUtc', to_char(as_of at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'commitments', terms + unresolved + remaining,
  'openSubscriptions', open_subscriptions,
  'stripeOpenSubscriptions', stripe_open,
  'unresolvedCheckouts', unresolved,
  'potentialNewCheckouts', remaining,
  'lateNativeExposure', native_pending + native_uncertain + remaining,
  'uncertainProviderCommitments', missing_provider_evidence + conflicting_holds,
  'unreviewedDepartures', (select count(*) from mintea_billing.departures where state <> 'closed'),
  'salesEnabledHouseholds', (select count(*) from mintea_billing.policy where checkout_enabled),
  'providerItemExposure', (inventory.bank_cost_reconciliation#>>'{production,saved_item_candidates}')::bigint
    + (inventory.bank_cost_reconciliation#>>'{production,known_detached_item_candidates}')::bigint
    + (inventory.bank_cost_reconciliation#>>'{production,unidentified_open_exchange_receipts}')::bigint
    + (inventory.bank_cost_reconciliation->>'unattributed_local_removal_fences')::bigint,
  'unreviewedRetirements', (select count(*) from mintea_connect_retirement.jobs
    where state in ('review', 'ready', 'dispatching', 'uncertain')),
  'missingFunding', missing_funding,
  'missingProviderWindow', missing_provider_window,
  'providerLinkHolds', provider_link_holds,
  'providerDispatchFunded', dispatch_funding.funded and unfunded_provider_window = 0,
  'balanceFunded', balance_funding.funded,
  'balanceAttemptsPerUtcMonth', attempts_per_utc_month,
  'fundingSlackSeconds', funding_slack_seconds,
  'soldThrough', to_char(to_timestamp(ceil(extract(epoch from sold_through))) at time zone 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'nextCoverageEnd', to_char(next_coverage_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'nextPossibleCharge', to_char(least(next_charge, case when unresolved > 0 or remaining > 0 then as_of end)
    at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'nextProviderWindowClose', to_char(next_window_close at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'serviceThrough', to_char(to_timestamp(ceil(extract(epoch from service_through))) at time zone 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS"Z"')
) as connect_renewal_snapshot
from clock cross join sales cross join billing_counts cross join checkout_counts cross join hold_counts
cross join household_coverage cross join dispatch_funding cross join balance_funding cross join inventory;
