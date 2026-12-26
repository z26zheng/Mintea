-- Opening an account in another currency is explicit. A default-currency
-- change between form load and submission still requires reviewing the form.
-- Neither path edits an existing account's currency or converts a balance.
create function public.create_manual_account_in_currency(
  p_household_id uuid, p_request_id text, p_name text, p_type public.account_type,
  p_is_asset boolean, p_balance_cents bigint, p_currency text, p_visibility text,
  p_expected_default_currency text, p_subtype text default null
)
returns setof public.accounts
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  target public.households%rowtype;
  account public.accounts%rowtype;
begin
  select household.* into target
    from public.households as household
    join public.profiles as profile on profile.household_id = household.id and profile.id = owner_id
    join public.household_members as member on member.household_id = household.id and member.user_id = owner_id
   where household.id = p_household_id
   for share of household, profile for key share of member;
  if not found then
    raise exception 'The current household could not be verified. Reopen the account form.' using errcode = '42501';
  end if;
  if p_expected_default_currency is distinct from target.default_currency
     or not coalesce(public.is_manual_account_currency(p_currency), false) then
    raise exception 'The selected currency is unavailable or the household currency has changed. Reopen the account form.' using errcode = '22023';
  end if;
  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9-]{16,96}$'
     or nullif(btrim(p_name), '') is null or p_type is null or p_type = 'real_estate' or p_is_asset is null
     or (p_type in ('credit', 'loan') and p_is_asset)
     or (p_type in ('depository', 'investment') and not p_is_asset)
     or p_balance_cents is null or p_balance_cents not between -9007199254740991 and 9007199254740991
     or p_visibility is null or p_visibility not in ('private', 'family') then
    raise exception 'Enter a valid name, account type, balance, and visibility' using errcode = '22023';
  end if;

  insert into public.accounts (household_id, owner_user_id, manual_create_request_id, name, type, subtype,
    currency, current_balance_cents, is_asset, is_manual, visibility)
  values (target.id, owner_id, p_request_id, btrim(p_name), p_type, p_subtype, p_currency,
    p_balance_cents, p_is_asset, true, p_visibility)
  on conflict (household_id, owner_user_id, manual_create_request_id) where manual_create_request_id is not null do nothing
  returning * into account;

  if not found then
    select * into account from public.accounts
     where household_id = target.id and owner_user_id = owner_id and manual_create_request_id = p_request_id;
    if not found or account.deleted_at is not null or account.name is distinct from btrim(p_name)
       or account.type is distinct from p_type or account.subtype is distinct from p_subtype
       or account.is_asset is distinct from p_is_asset or account.visibility is distinct from p_visibility
       or account.currency::text is distinct from p_currency or account.current_balance_cents is distinct from p_balance_cents then
      raise exception 'This request already created an account. Check Accounts before trying again.' using errcode = '23505';
    end if;
    return next account;
    return;
  end if;

  insert into public.account_balances (household_id, account_id, date, balance_cents)
  values (account.household_id, account.id, (now() at time zone target.timezone)::date, account.current_balance_cents);
  return next account;
end;
$$;

revoke all on function public.create_manual_account_in_currency(
  uuid, text, text, public.account_type, boolean, bigint, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.create_manual_account_in_currency(
  uuid, text, text, public.account_type, boolean, bigint, text, text, text, text
) to authenticated;

-- Preserve the legacy contract for clients without a currency selector.
create or replace function public.create_manual_account(
  p_household_id uuid, p_request_id text, p_name text, p_type public.account_type,
  p_is_asset boolean, p_balance_cents bigint, p_currency text, p_visibility text, p_subtype text default null
)
returns setof public.accounts
language sql
security invoker
set search_path = ''
as $$
  select * from public.create_manual_account_in_currency(
    p_household_id, p_request_id, p_name, p_type, p_is_asset, p_balance_cents,
    p_currency, p_visibility, p_currency, p_subtype
  );
$$;
