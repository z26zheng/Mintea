-- The household's default is distinct from each member's display currency.
alter table public.households add column default_currency text not null default 'USD'
  check (default_currency ~ '^[A-Z]{3}$');

update public.households as household
   set default_currency = coalesce((
     select upper(btrim(profile.currency)) from public.household_members as member
     join public.profiles as profile on profile.id = member.user_id and profile.household_id = member.household_id
      where member.household_id = household.id and member.role = 'owner'
        and upper(btrim(profile.currency)) ~ '^[A-Z]{3}$'
      order by member.created_at, member.user_id limit 1
   ), 'USD');

-- Manual entry and display use two decimal minor units. Exclude currencies
-- with other unit sizes and units used for funds or precious metals.
create function public.is_manual_account_currency(p_currency text)
returns boolean
language sql immutable strict
set search_path = ''
as $$
  select p_currency = any(string_to_array(
    'AED AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY CRC CUC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HRK HTG ILS INR JMD KES KGS KHR KYD KZT LKR LRD LSL MAD MDL MKD MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SRD SSP STN SVC SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VES WST XCD XCG ZAR ZMW ZWG ZWL', ' '
  ));
$$;

revoke all on function public.is_manual_account_currency(text) from public;

alter table public.accounts
  add column manual_create_request_id text check (manual_create_request_id ~ '^[A-Za-z0-9-]{16,96}$'),
  add constraint accounts_manual_request_type check (manual_create_request_id is null or (is_manual and type <> 'real_estate')),
  add constraint accounts_id_household_unique unique (id, household_id);

create unique index accounts_manual_request_unique
  on public.accounts (household_id, owner_user_id, manual_create_request_id)
  where manual_create_request_id is not null;

-- Earlier policies checked the account and household independently. Enforce
-- their pairing on all new writes and preserve any historical rows as-is.
alter table public.account_balances add constraint account_balances_same_household
  foreign key (account_id, household_id) references public.accounts (id, household_id)
  on delete cascade not valid;

create function public.guard_manual_account_balance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then return new; end if;
  if tg_op = 'UPDATE' and new.deleted_at is distinct from old.deleted_at
     and old.owner_user_id is distinct from (select auth.uid()) then
    raise exception 'Only the account owner can remove it' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.is_manual and new.type <> 'real_estate' then
      raise exception 'Create manual accounts through the manual account editor' using errcode = '42501';
    end if;
  elsif (old.is_manual and old.type <> 'real_estate') or (new.is_manual and new.type <> 'real_estate') then
    if new.current_balance_cents is distinct from old.current_balance_cents
       or new.is_manual is distinct from old.is_manual or new.type is distinct from old.type
       or new.is_asset is distinct from old.is_asset or new.currency is distinct from old.currency
       or new.plaid_item_id is distinct from old.plaid_item_id or new.household_id is distinct from old.household_id
       or new.manual_create_request_id is distinct from old.manual_create_request_id then
      raise exception 'Change a manual balance from its account editor' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger accounts_protect_manual_balance
before insert or update on public.accounts
for each row execute function public.guard_manual_account_balance();

create function public.guard_manual_account_snapshot()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  account_ids uuid[] := '{}';
begin
  if tg_op <> 'DELETE' then account_ids := array_append(account_ids, new.account_id); end if;
  if tg_op <> 'INSERT' then account_ids := array_append(account_ids, old.account_id); end if;
  if current_user = 'authenticated' and exists (
    select 1 from public.accounts where id = any(account_ids) and is_manual and type <> 'real_estate'
  ) then
    raise exception 'Manual account history is written by the account editor' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger account_balances_protect_manual_history
before insert or update or delete on public.account_balances
for each row execute function public.guard_manual_account_snapshot();

-- If a legacy two-step creation never wrote history, record the currently
-- known balance on today's reporting date without inventing earlier values.
insert into public.account_balances (household_id, account_id, date, balance_cents)
select account.household_id, account.id, (now() at time zone household.timezone)::date, account.current_balance_cents
  from public.accounts as account join public.households as household on household.id = account.household_id
 where account.is_manual and account.type <> 'real_estate' and account.deleted_at is null
   and not exists (select 1 from public.account_balances as snapshot where snapshot.account_id = account.id)
on conflict (account_id, date) do nothing;

create function public.create_manual_account(
  p_household_id uuid, p_request_id text, p_name text, p_type public.account_type,
  p_is_asset boolean, p_balance_cents bigint, p_currency text, p_visibility text, p_subtype text default null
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
  if p_currency is distinct from target.default_currency or not public.is_manual_account_currency(p_currency) then
    raise exception 'The household currency is unavailable for manual accounts or has changed. Reopen the account form.' using errcode = '22023';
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
  values (target.id, owner_id, p_request_id, btrim(p_name), p_type, p_subtype, target.default_currency,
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

create function public.save_manual_account(
  p_account_id uuid, p_expected_updated_at timestamptz, p_name text default null, p_balance_cents bigint default null
)
returns setof public.accounts
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  account public.accounts%rowtype;
  snapshot_date date;
  balance_changed boolean;
begin
  select candidate.* into account
    from public.accounts as candidate
    join public.profiles as profile on profile.household_id = candidate.household_id and profile.id = caller_id
    join public.household_members as member on member.household_id = candidate.household_id and member.user_id = caller_id
   where candidate.id = p_account_id and candidate.deleted_at is null and candidate.is_manual
     and candidate.type <> 'real_estate' and candidate.plaid_item_id is null
     and (candidate.visibility = 'family' or candidate.owner_user_id = caller_id)
   for update of candidate for share of profile for key share of member;
  if not found then raise exception 'Manual account not found' using errcode = 'P0002'; end if;

  if (p_name is not null and btrim(p_name) = '')
     or (p_balance_cents is not null and (p_balance_cents not between -9007199254740991 and 9007199254740991
       or not public.is_manual_account_currency(account.currency))) then
    raise exception 'Enter a valid name and balance in the account currency' using errcode = '22023';
  end if;
  balance_changed := p_balance_cents is not null and p_balance_cents <> account.current_balance_cents;
  -- An already-applied retry must neither overwrite newer data nor write a
  -- second snapshot if it arrives after the household's midnight.
  if not balance_changed and (p_name is null or btrim(p_name) = account.name) then
    return next account;
    return;
  end if;
  if p_expected_updated_at is distinct from account.updated_at then
    raise exception 'This account changed while you were editing. Reload it before saving.' using errcode = '40001';
  end if;

  update public.accounts
     set name = coalesce(btrim(p_name), account.name),
         current_balance_cents = coalesce(p_balance_cents, account.current_balance_cents)
   where id = account.id returning * into account;

  if balance_changed then
    select (now() at time zone household.timezone)::date into snapshot_date
      from public.households as household where household.id = account.household_id;
    insert into public.account_balances (household_id, account_id, date, balance_cents)
    values (account.household_id, account.id, snapshot_date, account.current_balance_cents)
    on conflict (account_id, date) do update
     set household_id = excluded.household_id, balance_cents = excluded.balance_cents;
  end if;
  return next account;
end;
$$;

revoke all on function public.create_manual_account(uuid, text, text, public.account_type, boolean, bigint, text, text, text) from public, anon;
revoke all on function public.save_manual_account(uuid, timestamptz, text, bigint) from public, anon;
grant execute on function public.create_manual_account(uuid, text, text, public.account_type, boolean, bigint, text, text, text) to authenticated;
grant execute on function public.save_manual_account(uuid, timestamptz, text, bigint) to authenticated;

-- Removal is an owner's action. Family members can still edit shared records.
create or replace function public.soft_delete_account(p_account_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed_at timestamptz := now();
  target_household uuid;
begin
  update public.accounts
     set deleted_at = coalesce(deleted_at, removed_at), is_hidden = true, include_in_net_worth = false
   where id = p_account_id and owner_user_id = (select auth.uid())
     and household_id in (select public.current_household_ids())
   returning household_id into target_household;
  if not found then raise exception 'Account not found' using errcode = 'P0002'; end if;

  update public.transactions
     set deleted_at = coalesce(deleted_at, removed_at), is_hidden = true
   where account_id = p_account_id and household_id = target_household;
end;
$$;
