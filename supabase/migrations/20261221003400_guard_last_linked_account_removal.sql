-- A single-account removal and a disconnect share the connection lock. The
-- account setting shown by a client can be stale by the time it submits.
create function public.remove_owned_account(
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

create function public.remove_plaid_account(p_account_id uuid, p_expected_item_id uuid)
returns text language sql security definer set search_path = '' as $$
  select public.remove_owned_account(p_account_id, p_expected_item_id, true);
$$;

-- Preserve the existing API for manual/property removals and callers that
-- have already archived their entire connection.
create or replace function public.soft_delete_account(p_account_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.remove_owned_account(p_account_id, null, false) = 'requires-disconnect' then
    raise exception 'Disconnect this bank to remove its last active account.' using errcode = 'MPL01';
  end if;
end;
$$;

create function public.guard_direct_linked_account_removal()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and old.plaid_item_id is not null then
    if tg_op = 'DELETE' then raise exception 'Remove connected accounts through the account editor.' using errcode = '42501'; end if;
    if old.deleted_at is distinct from new.deleted_at then
      raise exception 'Remove connected accounts through the account editor.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger accounts_guard_linked_removal before update of deleted_at or delete on public.accounts
for each row execute function public.guard_direct_linked_account_removal();

create function public.begin_guarded_plaid_disconnect(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_mode text, p_expected_account_id uuid
)
returns table (
  state text, mode text, attempt_id uuid, access_token text, environment text,
  accounts_kept integer, accounts_removed integer
)
language plpgsql security definer set search_path = '' as $$
declare
  active_accounts uuid[];
begin
  if p_expected_account_id is null then raise exception 'Choose the last account to disconnect.' using errcode = '22023'; end if;
  -- Same order as the existing disconnect claim, then the same Item lock as
  -- single-account removal and Plaid account imports.
  perform pg_advisory_xact_lock(hashtextextended(p_item_id::text, 11769));
  if not exists (select 1 from public.plaid_disconnect_receipts r where r.item_id = p_item_id
    and r.owner_user_id = p_owner_id and r.household_id = p_household_id) then
    perform 1 from public.plaid_items i
      where i.id = p_item_id and i.owner_user_id = p_owner_id and i.household_id = p_household_id for update;
    if not found then raise exception 'Connection not found' using errcode = 'P0002'; end if;
    select array_agg(a.id) into active_accounts from public.accounts a
      where a.plaid_item_id = p_item_id and a.household_id = p_household_id
        and a.owner_user_id = p_owner_id and a.deleted_at is null;
    if active_accounts is distinct from array[p_expected_account_id] then
      raise exception 'This connection no longer has just the reviewed account. Reload it before disconnecting.'
        using errcode = 'MPL03';
    end if;
  end if;
  return query select * from public.begin_plaid_disconnect(p_item_id, p_household_id, p_owner_id, p_mode);
end;
$$;

revoke all on function public.remove_owned_account(uuid, uuid, boolean),
  public.begin_guarded_plaid_disconnect(uuid, uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.remove_plaid_account(uuid, uuid) from public, anon;
grant execute on function public.remove_plaid_account(uuid, uuid) to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.begin_guarded_plaid_disconnect(uuid, uuid, uuid, text, uuid) to service_role;
  end if;
end;
$$;
