-- Statement pages are capped per currency. Discover the available codes
-- without reading a second, potentially truncated, set of transactions.
create function public.read_report_currencies(
  p_household_id uuid, p_account_ids uuid[], p_start date, p_end date
) returns text[] language sql stable security invoker set search_path = '' as $$
  select array(
    select distinct upper(btrim(entry.currency)) as code
    from public.transactions entry
    join public.accounts account on account.id = entry.account_id
      and account.household_id = entry.household_id
    where (select public.financial_mfa_authorized())
      and entry.household_id = p_household_id
      and p_household_id in (select public.current_household_ids())
      and p_household_id = (select household_id from public.profiles where id = (select auth.uid()))
      and (account.owner_user_id = (select auth.uid()) or account.visibility = 'family')
      and account.deleted_at is null and account.merged_into_account_id is null
      and account.id = any(p_account_ids)
      and isfinite(p_start) and isfinite(p_end) and p_start <= p_end
      and entry.date between p_start and p_end
      and entry.parent_id is null and entry.deleted_at is null
      and not entry.is_hidden and not entry.is_pending
      and btrim(entry.currency) ~ '^[A-Za-z]{3}$'
    order by code
  );
$$;

revoke all on function public.read_report_currencies(uuid, uuid[], date, date) from public, anon;
grant execute on function public.read_report_currencies(uuid, uuid[], date, date) to authenticated;
