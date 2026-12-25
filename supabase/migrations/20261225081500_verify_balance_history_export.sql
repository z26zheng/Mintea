-- One statement checks the reader and account scope and captures every dated
-- balance in the same snapshot. A scalar result is never subject to row paging.
create function public.verify_balance_history_export(
  p_reader_id uuid, p_household_id uuid, p_account_id uuid,
  p_expected_updated_at timestamptz, p_is_asset boolean
) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce((
    select jsonb_agg(jsonb_build_object(
      'date', balance.date,
      'balance_cents', balance.balance_cents::text,
      'balance_currency', balance.balance_currency
    ) order by balance.date desc)
    from public.account_balances balance
    where balance.account_id = account.id and balance.household_id = account.household_id
  ), '[]'::jsonb)
  from public.accounts account
  join public.profiles reader on reader.id = p_reader_id and reader.household_id = account.household_id
  where reader.id = (select auth.uid())
    and account.household_id = p_household_id and account.id = p_account_id
    and account.updated_at = p_expected_updated_at and account.is_asset = p_is_asset
    and account.deleted_at is null and account.merged_into_account_id is null;
$$;

revoke all on function public.verify_balance_history_export(uuid, uuid, uuid, timestamptz, boolean)
from public, anon, authenticated, service_role;
grant execute on function public.verify_balance_history_export(uuid, uuid, uuid, timestamptz, boolean)
to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225081500', revision = null
    where singleton and contract = '20261225081000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
