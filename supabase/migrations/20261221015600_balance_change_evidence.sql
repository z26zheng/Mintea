-- Match the visible balance population and as-of rule in
-- financial_chart_series_with_coverage. A single JSON result keeps both
-- endpoints on one snapshot even above a PostgREST row limit.
create function public.read_balance_change_evidence(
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
      'startDate', opening.date, 'startCents', opening.balance_cents,
      'endDate', closing.date, 'endCents', closing.balance_cents
    ) order by a.id), '[]'::jsonb)
    from public.accounts a
    left join lateral (
      select b.date, b.balance_cents
      from public.account_balances b
      where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_start
      order by b.date desc limit 1
    ) opening on true
    left join lateral (
      select b.date, b.balance_cents
      from public.account_balances b
      where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_end
      order by b.date desc limit 1
    ) closing on true
    where a.household_id = p_household_id and a.id in (select public.current_visible_account_ids())
      and a.deleted_at is null and a.include_in_net_worth and upper(a.currency::text) = currency_code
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
