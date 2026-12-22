-- History is in one native currency at a time. Retain the two-argument RPCs
-- for existing callers, which have always displayed USD amounts.
create or replace function public.financial_chart_series(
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
  cash_flow_cents    bigint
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
      and a.deleted_at is null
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
  balances as (
    select
      d.date,
      coalesce(sum(b.balance_cents) filter (where a.is_asset), 0)::bigint as assets,
      coalesce(sum(b.balance_cents) filter (where not a.is_asset), 0)::bigint as liabilities,
      coalesce(sum(b.balance_cents) filter (where a.type = 'depository' and a.is_asset), 0)::bigint as cash,
      coalesce(sum(b.balance_cents), 0)::bigint as net_worth
    from days d
    cross join first_balance fb
    cross join net_worth_accounts a
    left join lateral (
      select snapshot.balance_cents
      from public.account_balances snapshot
      where snapshot.account_id = a.id
        and snapshot.household_id = a.household_id
        and snapshot.date <= d.date
      order by snapshot.date desc
      limit 1
    ) b on true
    where d.date >= fb.snapshot_date
    group by d.date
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
    coalesce(cf.net, 0)::bigint
  from days d
  left join balances b on b.date = d.date
  left join cash_flow cf on cf.date = d.date
  order by d.date;
end;
$$;

create or replace function public.financial_chart_series(p_start date, p_end date)
returns table (
  day                date,
  assets_cents       bigint,
  liabilities_cents  bigint,
  cash_cents         bigint,
  net_cents          bigint,
  cash_flow_cents    bigint
)
language sql
stable
set search_path = ''
as $$
  select * from public.financial_chart_series(p_start, p_end, 'USD') order by day;
$$;

create or replace function public.net_worth_series(p_start date, p_end date, p_currency text)
returns table (
  day                date,
  assets_cents       bigint,
  liabilities_cents  bigint,
  net_cents          bigint
)
language sql
stable
set search_path = ''
as $$
  select chart.day, chart.assets_cents, chart.liabilities_cents, chart.net_cents
  from public.financial_chart_series(p_start, p_end, p_currency) chart
  where chart.net_cents is not null
  order by chart.day;
$$;

create or replace function public.net_worth_series(p_start date, p_end date)
returns table (
  day                date,
  assets_cents       bigint,
  liabilities_cents  bigint,
  net_cents          bigint
)
language sql
stable
set search_path = ''
as $$
  select * from public.net_worth_series(p_start, p_end, 'USD') order by day;
$$;

revoke all on function public.financial_chart_series(date, date) from public, anon;
revoke all on function public.financial_chart_series(date, date, text) from public, anon;
revoke all on function public.net_worth_series(date, date) from public, anon;
revoke all on function public.net_worth_series(date, date, text) from public, anon;
grant execute on function public.financial_chart_series(date, date) to authenticated;
grant execute on function public.financial_chart_series(date, date, text) to authenticated;
grant execute on function public.net_worth_series(date, date) to authenticated;
grant execute on function public.net_worth_series(date, date, text) to authenticated;
