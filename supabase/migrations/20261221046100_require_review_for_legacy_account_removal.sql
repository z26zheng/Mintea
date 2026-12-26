-- Legacy clients confirm a manual removal by account id alone. Reject that
-- request after taking the existing locks so a disconnect cannot turn a
-- linked account into an unreviewed manual removal in the meantime.
create or replace function public.remove_owned_account(
  p_account_id uuid, p_expected_item_id uuid, p_check_link boolean
)
returns text language plpgsql set search_path = '' as $$
declare
  caller uuid := auth.uid();
  original_item uuid;
  item public.plaid_items%rowtype;
  target public.accounts%rowtype;
  removed_at timestamptz := clock_timestamp();
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;

  select a.* into target from public.accounts a
   where a.id = p_account_id and a.owner_user_id = caller
     and a.household_id in (select public.current_household_ids());
  if not found then raise exception 'Account not found' using errcode = 'P0002'; end if;
  if p_check_link and target.deleted_at is not null then return 'removed'; end if;
  original_item := target.plaid_item_id;
  if p_check_link and (p_expected_item_id is null or original_item is distinct from p_expected_item_id) then
    raise exception 'This account changed. Reload it before removing it.' using errcode = '40001';
  end if;

  if original_item is not null then
    select i.* into item from public.plaid_items i
      where i.id = original_item and i.household_id = target.household_id and i.owner_user_id = caller
      for update;
    if not found then raise exception 'This bank connection changed. Reload the account.' using errcode = '40001'; end if;
  end if;
  select a.* into target from public.accounts a where a.id = p_account_id and a.owner_user_id = caller
     and a.household_id in (select public.current_household_ids()) for update;
  if not found or target.plaid_item_id is distinct from original_item then
    raise exception 'This account changed. Reload it before removing it.' using errcode = '40001';
  end if;

  if target.is_manual and target.plaid_item_id is null and target.type <> 'real_estate' then
    if target.deleted_at is not null then return 'removed'; end if;
    raise sqlstate 'PT409' using message = 'Reopen Mintea or update the app to review this manual account before removing it.';
  end if;

  if target.plaid_item_id is not null and target.deleted_at is null then
    if item.disconnect_requested_at is not null then
      raise exception 'Finish disconnecting this bank before removing its accounts.' using errcode = '55000';
    end if;
    if not exists (select 1 from public.accounts other where other.plaid_item_id = item.id
      and other.id <> target.id and other.household_id = target.household_id
      and other.owner_user_id = caller and other.deleted_at is null) then
      return 'requires-disconnect';
    end if;
  end if;

  update public.accounts set deleted_at = coalesce(deleted_at, removed_at), is_hidden = true, include_in_net_worth = false
    where id = target.id;
  update public.transactions set deleted_at = coalesce(deleted_at, removed_at), is_hidden = true
    where account_id = target.id and household_id = target.household_id;
  return 'removed';
end;
$$;
