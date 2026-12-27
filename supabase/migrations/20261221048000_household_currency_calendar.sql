-- Joining a Family can leave a member's old reporting zone on their profile.
-- Use the household day for both endpoints, as the balance writer and client do.
-- The signature, invoker checks, visible accounts and execute grants stay intact.
create or replace function public.read_historical_currency_balances(
  p_viewer_id uuid, p_household_id uuid, p_start date, p_end date
)
returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  today date;
begin
  if viewer is null or p_viewer_id is distinct from viewer
      or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your current account access.' using errcode = '42501';
  end if;
  select (statement_timestamp() at time zone household.timezone)::date into today
  from public.profiles profile
  join public.households household on household.id = profile.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where profile.id = viewer and profile.household_id = p_household_id;
  if today is null then
    raise exception 'Verify your current account access.' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
      or p_start < today - 89 or p_start >= p_end or p_end > today then
    raise exception 'Choose two dates within the last 90 calendar days.' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'balances', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'accountId', a.id, 'revision', a.updated_at, 'currency', upper(a.currency::text),
        'startDate', opening.date, 'startCurrency', opening.balance_currency,
        'startCents', case when opening.balance_currency = upper(a.currency::text) then opening.balance_cents::text end,
        'endDate', closing.date, 'endCurrency', closing.balance_currency,
        'endCents', case when closing.balance_currency = upper(a.currency::text) then closing.balance_cents::text end
      ) order by a.id), '[]'::jsonb)
      from public.accounts a
      left join lateral (
        select b.date, b.balance_cents, b.balance_currency from public.account_balances b
        where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_start
        order by b.date desc limit 1
      ) opening on true
      left join lateral (
        select b.date, b.balance_cents, b.balance_currency from public.account_balances b
        where b.household_id = a.household_id and b.account_id = a.id and b.date <= p_end
        order by b.date desc limit 1
      ) closing on true
      where a.household_id = p_household_id and a.id in (select public.current_visible_account_ids())
        and a.deleted_at is null and a.merged_into_account_id is null and a.include_in_net_worth
    ),
    'openingRates', (select coalesce(jsonb_agg(to_jsonb(rate)), '[]'::jsonb) from public.read_reference_rates(p_start) rate),
    'closingRates', (select coalesce(jsonb_agg(to_jsonb(rate)), '[]'::jsonb) from public.read_reference_rates(p_end) rate)
  );
end;
$$;

-- Only present this calendar contract after the compatibility cutover.
do $release$
begin
  update mintea_deploy.backend set contract = '20261221048000', revision = null
    where singleton and contract = '20261221047000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
