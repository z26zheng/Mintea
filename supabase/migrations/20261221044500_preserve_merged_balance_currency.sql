-- The reviewed merge already checks the accounts and holds the same account
-- locks used by balance refresh. Keep its history and overlap rules while
-- copying verified denominations for dates the kept account does not have.
alter function public.move_verified_duplicate_data(uuid, uuid) rename to move_verified_duplicate_data_base;
revoke all on function public.move_verified_duplicate_data_base(uuid, uuid) from public, anon, authenticated;

create function public.move_verified_duplicate_data(p_source_account_id uuid, p_destination_account_id uuid)
returns table (
  source_transaction_count bigint, overlapping_transaction_count bigint, transaction_count_to_move bigint,
  source_balance_count bigint, balance_dates_to_copy bigint, source_item_will_be_empty boolean
)
language plpgsql set search_path = '' as $$
declare
  verified_copies bigint;
begin
  insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
  select balance.household_id, destination.id, balance.date, balance.balance_cents, balance.balance_currency
  from public.account_balances balance
  join public.accounts source on source.id = balance.account_id and source.household_id = balance.household_id
  join public.accounts destination on destination.id = p_destination_account_id and destination.household_id = source.household_id
  where source.id = p_source_account_id and source.owner_user_id = auth.uid() and destination.owner_user_id = auth.uid()
    and source.deleted_at is null and destination.deleted_at is null and balance.balance_currency is not null
  on conflict (account_id, date) do nothing;
  get diagnostics verified_copies = row_count;

  -- The original mover counts the dates still to copy and moves the remaining
  -- history. Include these verified rows in its returned copy count.
  return query
  select result.source_transaction_count, result.overlapping_transaction_count,
    result.transaction_count_to_move, result.source_balance_count,
    result.balance_dates_to_copy + verified_copies, result.source_item_will_be_empty
  from public.move_verified_duplicate_data_base(p_source_account_id, p_destination_account_id) result;
end;
$$;

revoke all on function public.move_verified_duplicate_data(uuid, uuid) from public, anon, authenticated;
