-- Direct account writes must not set a credit limit. The card editor reviews
-- ownership and the existing provider paths write with server authority.
create function public.guard_direct_credit_limit()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;
  if tg_op = 'INSERT' then
    if new.limit_cents is null then return new; end if;
  elsif new.limit_cents is not distinct from old.limit_cents then
    return new;
  end if;
  raise exception 'Change a manual credit limit through the account editor.' using errcode = '42501';
end;
$$;
revoke all on function public.guard_direct_credit_limit() from public, anon, authenticated, service_role;
create trigger accounts_protect_credit_limits before insert or update of limit_cents on public.accounts
for each row execute function public.guard_direct_credit_limit();

-- Both reviewed entry points share one lock, revision check and account
-- update. A limit change never supplies a value to balance history.
create function public.save_manual_account_fields(
  p_account_id uuid, p_expected_updated_at timestamptz, p_name text, p_balance_cents bigint,
  p_edit_limit boolean, p_expected_currency text, p_limit_cents bigint
)
returns setof public.accounts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  account public.accounts%rowtype;
  snapshot_date date;
  balance_changed boolean;
  limit_changed boolean;
begin
  select candidate.* into account
    from public.accounts as candidate
    join public.profiles as profile on profile.household_id = candidate.household_id and profile.id = caller_id
    join public.household_members as member on member.household_id = candidate.household_id and member.user_id = caller_id
   where candidate.id = p_account_id and candidate.deleted_at is null and candidate.is_manual
     and candidate.type <> 'real_estate' and candidate.plaid_item_id is null
     and (candidate.visibility = 'family' or candidate.owner_user_id = caller_id)
     and (not p_edit_limit or (candidate.owner_user_id = caller_id and candidate.type = 'credit'
       and not candidate.is_asset and candidate.plaid_account_id is null and candidate.merged_into_account_id is null))
   for update of candidate for share of profile for key share of member;
  if not found then raise exception 'Manual account not found' using errcode = 'P0002'; end if;

  if (p_name is not null and btrim(p_name) = '')
     or (p_balance_cents is not null and (p_balance_cents not between -9007199254740991 and 9007199254740991
       or not public.is_manual_account_currency(account.currency))) then
    raise exception 'Enter a valid name and balance in the account currency' using errcode = '22023';
  end if;
  if p_edit_limit then
    if p_expected_currency is distinct from account.currency::text then
      raise exception 'The card currency changed. Reload it before saving.' using errcode = '40001';
    end if;
    if not coalesce(public.is_manual_account_currency(account.currency), false)
        or (p_limit_cents is not null and p_limit_cents not between 1 and 9007199254740991) then
      raise exception 'Enter a positive credit limit in the card currency, or leave it empty.' using errcode = '22023';
    end if;
  end if;

  balance_changed := p_balance_cents is not null and p_balance_cents <> account.current_balance_cents;
  limit_changed := p_edit_limit and p_limit_cents is distinct from account.limit_cents;
  -- An already-applied retry must neither overwrite newer data nor write a
  -- second snapshot if it arrives after the household's midnight.
  if not balance_changed and not limit_changed and (p_name is null or btrim(p_name) = account.name) then
    return next account;
    return;
  end if;
  if p_expected_updated_at is distinct from account.updated_at then
    raise exception 'This account changed while you were editing. Reload it before saving.' using errcode = '40001';
  end if;

  update public.accounts
     set name = coalesce(btrim(p_name), account.name),
         current_balance_cents = coalesce(p_balance_cents, account.current_balance_cents),
         limit_cents = case when p_edit_limit then p_limit_cents else account.limit_cents end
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

revoke all on function public.save_manual_account_fields(uuid, timestamptz, text, bigint, boolean, text, bigint)
  from public, anon, authenticated, service_role;

-- Retain the earlier public MFA wrapper and the existing Family name/balance rights.
create or replace function public.save_manual_account_internal(
  p_account_id uuid, p_expected_updated_at timestamptz, p_name text default null, p_balance_cents bigint default null
)
returns setof public.accounts
language sql security definer set search_path = '' as $$
  select * from public.save_manual_account_fields(p_account_id, p_expected_updated_at, p_name, p_balance_cents, false, null, null);
$$;
revoke all on function public.save_manual_account_internal(uuid, timestamptz, text, bigint)
  from public, anon, authenticated, service_role;

-- Keep the limit argument required so an explicit null means clear.
create function public.save_manual_card_account(
  p_account_id uuid, p_expected_updated_at timestamptz, p_expected_currency text, p_limit_cents bigint,
  p_name text default null, p_balance_cents bigint default null
)
returns setof public.accounts
language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to edit this account.' using errcode = '42501';
  end if;
  return query select * from public.save_manual_account_fields(
    p_account_id, p_expected_updated_at, p_name, p_balance_cents, true, p_expected_currency, p_limit_cents);
end;
$$;
revoke all on function public.save_manual_card_account(uuid, timestamptz, text, bigint, text, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.save_manual_card_account(uuid, timestamptz, text, bigint, text, bigint) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261221049000', revision = null
    where singleton and contract = '20261221048000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
