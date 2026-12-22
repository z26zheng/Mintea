-- Use the latest observation even when its denomination cannot be verified.
-- A later unverified observation makes that account unavailable for this day.
create or replace function public.financial_chart_series_with_coverage(
  p_start date,
  p_end date,
  p_currency text
)
returns table (
  day                date,
  assets_cents       bigint,
  liabilities_cents  bigint,
  cash_cents         bigint,
  net_cents          bigint,
  cash_flow_cents    bigint,
  balance_coverage   jsonb
)
language plpgsql
stable
set search_path = ''
as $$
declare
  selected_currency text := upper(btrim(p_currency));
begin
  if p_start is null or p_end is null or p_start > p_end then
    return;
  end if;
  if not isfinite(p_start) or not isfinite(p_end) or
      p_start < (p_end - interval '5 years')::date then
    raise exception 'History ranges can span up to five years.' using errcode = '22023';
  end if;
  if selected_currency is null or selected_currency !~ '^[A-Z]{3}$' then
    raise exception 'History requires a three-letter currency code.' using errcode = '22023';
  end if;

  return query
  with visible_accounts as (
    select a.id, a.household_id, a.type, a.is_asset, a.include_in_net_worth, a.currency
    from public.accounts a
    where a.id in (select public.current_visible_account_ids())
      and a.deleted_at is null and a.merged_into_account_id is null
  ),
  net_worth_accounts as (
    select a.id, a.household_id, a.type, a.is_asset
    from visible_accounts a
    where a.include_in_net_worth
      and upper(a.currency::text) = selected_currency
  ),
  first_balance as (
    select min(b.date) as snapshot_date
    from public.account_balances b
    join net_worth_accounts a on a.id = b.account_id and a.household_id = b.household_id
  ),
  days as (
    -- Integer days keep date arithmetic independent of the server time zone.
    select p_start + dates.offset_days as date
    from generate_series(0, p_end - p_start) as dates(offset_days)
  ),
  as_of_balances as materialized (
    select d.date, a.type, a.is_asset, b.date as observation_date,
      case when b.balance_currency = selected_currency then b.balance_cents end as verified_cents
    from days d
    cross join first_balance fb
    cross join net_worth_accounts a
    left join lateral (
      select snapshot.date, snapshot.balance_cents, snapshot.balance_currency
      from public.account_balances snapshot
      where snapshot.account_id = a.id and snapshot.household_id = a.household_id
        and snapshot.date <= d.date
      order by snapshot.date desc limit 1
    ) b on true
    where d.date >= fb.snapshot_date
  ),
  metric_balances as (
    select b.date, metric.name,
      sum(b.verified_cents) filter (where metric.eligible)::bigint as total,
      jsonb_build_object(
        'eligibleAccounts', count(*) filter (where metric.eligible),
        'coveredAccounts', count(b.verified_cents) filter (where metric.eligible),
        'recordedAccounts', count(b.verified_cents) filter (where metric.eligible and b.observation_date = b.date),
        'lastRecordedDate', max(b.observation_date) filter (where metric.eligible and b.verified_cents is not null),
        'unverifiedAccounts', count(*) filter (where metric.eligible and b.observation_date is not null and b.verified_cents is null)
      ) as coverage
    from as_of_balances b
    cross join lateral (values ('netWorth', true), ('assets', b.is_asset),
      ('liabilities', not b.is_asset), ('cash', b.is_asset and b.type = 'depository')) metric(name, eligible)
    group by b.date, metric.name
  ),
  balances as (
    select date,
      max(total) filter (where name = 'assets') as assets,
      max(total) filter (where name = 'liabilities') as liabilities,
      max(total) filter (where name = 'cash') as cash,
      max(total) filter (where name = 'netWorth') as net_worth,
      jsonb_object_agg(name, coverage) as coverage
    from metric_balances
    group by date
  ),
  cash_flow as (
    select t.date, sum(t.amount_cents)::bigint as net
    from public.transactions t
    join visible_accounts a on a.id = t.account_id and a.household_id = t.household_id
    left join public.categories c on c.id = t.category_id and c.household_id = t.household_id
    left join public.category_groups cg on cg.id = c.group_id and cg.household_id = t.household_id
    left join public.transactions parent on parent.id = t.parent_id
      and parent.account_id = t.account_id and parent.household_id = t.household_id
    left join public.categories parent_category on parent_category.id = parent.category_id
      and parent_category.household_id = t.household_id
    left join public.category_groups parent_group on parent_group.id = parent_category.group_id
      and parent_group.household_id = t.household_id
    where t.date between p_start and p_end
      and upper(t.currency::text) = selected_currency
      and t.deleted_at is null
      and not t.is_hidden
      and not t.is_pending
      and not t.has_splits
      and t.transfer_pair_id is null
      and cg.type is distinct from 'transfer'
      -- Older split parents may have children even when the flag is unset.
      and not exists (
        select 1 from public.transactions child
        where child.parent_id = t.id
          and child.account_id = t.account_id
          and child.household_id = t.household_id
          and child.deleted_at is null
      )
      -- An ineligible parent excludes its split children too, even when the
      -- parent falls outside this particular history page.
      and (t.parent_id is null or (
        parent.id is not null
        and parent.parent_id is null
        and upper(parent.currency::text) = selected_currency
        and parent.deleted_at is null
        and not parent.is_hidden
        and not parent.is_pending
        and parent.transfer_pair_id is null
        and parent_group.type is distinct from 'transfer'
      ))
    group by t.date
  )
  select
    d.date,
    b.assets,
    b.liabilities,
    b.cash,
    b.net_worth,
    coalesce(cf.net, 0)::bigint,
    b.coverage
  from days d
  left join balances b on b.date = d.date
  left join cash_flow cf on cf.date = d.date
  order by d.date;
end;
$$;

-- Legacy chart clients lack coverage labels. Withhold a subtotal when it
-- leaves out an observed balance with an unverified denomination.
create or replace function public.financial_chart_series(p_start date, p_end date, p_currency text)
returns table (day date, assets_cents bigint, liabilities_cents bigint, cash_cents bigint, net_cents bigint, cash_flow_cents bigint)
language sql stable set search_path = '' as $$
  select chart.day,
    case when (chart.balance_coverage->'assets'->>'unverifiedAccounts')::int = 0 then chart.assets_cents end,
    case when (chart.balance_coverage->'liabilities'->>'unverifiedAccounts')::int = 0 then chart.liabilities_cents end,
    case when (chart.balance_coverage->'cash'->>'unverifiedAccounts')::int = 0 then chart.cash_cents end,
    case when (chart.balance_coverage->'netWorth'->>'unverifiedAccounts')::int = 0 then chart.net_cents end,
    chart.cash_flow_cents
  from public.financial_chart_series_with_coverage(p_start, p_end, p_currency) chart
  order by chart.day;
$$;

-- Omit the leading days without observations, but keep a date once balance
-- history exists even if its amount becomes unavailable.
create or replace function public.net_worth_series(p_start date, p_end date, p_currency text)
returns table (day date, assets_cents bigint, liabilities_cents bigint, net_cents bigint)
language sql stable set search_path = '' as $$
  select chart.day,
    case when (chart.balance_coverage->'assets'->>'unverifiedAccounts')::int = 0 then chart.assets_cents end,
    case when (chart.balance_coverage->'liabilities'->>'unverifiedAccounts')::int = 0 then chart.liabilities_cents end,
    case when (chart.balance_coverage->'netWorth'->>'unverifiedAccounts')::int = 0 then chart.net_cents end
  from public.financial_chart_series_with_coverage(p_start, p_end, p_currency) chart
  where chart.balance_coverage is not null
  order by chart.day;
$$;

-- Match the visible balance population and as-of rule in
-- financial_chart_series_with_coverage. A single JSON result keeps both
-- endpoints on one snapshot even above a PostgREST row limit.
create or replace function public.read_balance_change_evidence(
  p_viewer_id uuid, p_household_id uuid, p_currency text,
  p_metric text, p_start date, p_end date
)
returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  currency_code text := upper(btrim(p_currency));
begin
  if viewer is null or p_viewer_id is distinct from viewer
      or not coalesce(public.financial_mfa_authorized(), false)
      or not exists (
        select 1 from public.profiles profile
        join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
        where profile.id = viewer and profile.household_id = p_household_id
      ) then
    raise exception 'Verify your current account access.' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
      or p_start < date '0001-01-01' or p_end > date '9999-12-31' or p_start >= p_end
      or p_start < (p_end - interval '5 years')::date
      or currency_code is null or currency_code !~ '^[A-Z]{3}$'
      or p_metric is null or p_metric not in ('netWorth', 'cash', 'assets', 'liabilities') then
    raise exception 'Choose a balance metric, currency and dates within five years.' using errcode = '22023';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'accountId', a.id, 'revision', a.updated_at,
      'startDate', opening.date, 'startCurrency', opening.balance_currency,
      'startCents', case when opening.balance_currency = currency_code then opening.balance_cents end,
      'endDate', closing.date, 'endCurrency', closing.balance_currency,
      'endCents', case when closing.balance_currency = currency_code then closing.balance_cents end
    ) order by a.id), '[]'::jsonb)
    from public.accounts a
    left join lateral (
      select b.date, b.balance_cents, b.balance_currency
      from public.account_balances b
      where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_start
      order by b.date desc limit 1
    ) opening on true
    left join lateral (
      select b.date, b.balance_cents, b.balance_currency
      from public.account_balances b
      where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_end
      order by b.date desc limit 1
    ) closing on true
    where a.household_id = p_household_id and a.id in (select public.current_visible_account_ids())
      and a.deleted_at is null and a.merged_into_account_id is null and a.include_in_net_worth and upper(a.currency::text) = currency_code
      and case p_metric
        when 'netWorth' then true
        when 'assets' then a.is_asset
        when 'liabilities' then not a.is_asset
        when 'cash' then a.is_asset and a.type = 'depository'
        else false
      end
  );
end;
$$;

revoke all on function public.read_balance_change_evidence(uuid, uuid, text, text, date, date) from public, anon;
grant execute on function public.read_balance_change_evidence(uuid, uuid, text, text, date, date) to authenticated;
notify pgrst, 'reload schema';
