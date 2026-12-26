-- Confirmation records an observation independently of the account editor's
-- no-op retries. It never changes the current balance or earlier observations.
create function public.confirm_manual_account_balance(
  p_account_id uuid, p_expected_updated_at timestamptz, p_balance_cents bigint,
  p_currency text, p_reporting_date date, p_expected_snapshot_cents bigint,
  p_expected_snapshot_currency text
)
returns table (confirmed_on date)
language plpgsql security definer set search_path = '' as $$
declare
  caller_id uuid := auth.uid();
  caller_session uuid := nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid;
  target public.accounts%rowtype;
  observation public.account_balances%rowtype;
  reporting_today date;
begin
  if not coalesce(public.financial_mfa_authorized(), false) or not exists (
    select 1 from auth.sessions session where session.id = caller_session and session.user_id = caller_id
      and coalesce((to_jsonb(session) ->> 'not_after')::timestamptz > statement_timestamp(), true)
  ) then
    raise exception 'Verify your session before confirming a balance.' using errcode = '42501';
  end if;

  select account.* into target
    from public.accounts account
    join public.profiles profile on profile.id = caller_id and profile.household_id = account.household_id
    join public.household_members member on member.user_id = caller_id and member.household_id = account.household_id
   where account.id = p_account_id and account.owner_user_id = caller_id
     and account.is_manual and account.type = 'depository' and account.is_asset
     and account.plaid_item_id is null and account.plaid_account_id is null
     and account.deleted_at is null and account.merged_into_account_id is null and not account.is_hidden
   for update of account for share of profile for key share of member;
  if not found then
    raise exception 'Only the owner of a manual cash account can confirm its balance.' using errcode = '42501';
  end if;

  if not coalesce(public.is_manual_account_currency(p_currency), false)
     or p_balance_cents is null or p_balance_cents not between -9007199254740991 and 9007199254740991
     or (p_expected_snapshot_currency is not null and p_expected_snapshot_currency !~ '^[A-Z]{3}$')
     or (p_expected_snapshot_cents is null and p_expected_snapshot_currency is not null)
     or p_expected_snapshot_cents not between -9007199254740991 and 9007199254740991 then
    raise exception 'Confirm the exact current balance in the account currency.' using errcode = '22023';
  end if;
  if (target.current_balance_cents, target.currency::text, target.updated_at) is distinct from
     (p_balance_cents, p_currency, p_expected_updated_at) then
    raise exception 'This account changed. Reload its latest balance before confirming.' using errcode = '40001';
  end if;

  -- Calendar edits can lock the household before updating profiles. Do not
  -- wait on that lock while holding this account's reviewed profile.
  select (clock_timestamp() at time zone household.timezone)::date into reporting_today
    from public.households household where household.id = target.household_id for share nowait;
  if p_reporting_date is distinct from reporting_today then
    raise exception 'The household date changed. Reload today’s balance before confirming.' using errcode = '40001';
  end if;

  select snapshot.* into observation from public.account_balances snapshot
   where snapshot.account_id = target.id and snapshot.date = reporting_today for update;
  if observation.id is not null and observation.household_id is distinct from target.household_id then
    raise exception 'Today’s balance history changed. Reload it before confirming.' using errcode = '40001';
  end if;
  if (observation.balance_cents, observation.balance_currency::text) is not distinct from (p_balance_cents, p_currency) then
    return query select reporting_today;
    return;
  end if;
  if (observation.balance_cents, observation.balance_currency::text) is distinct from
     (p_expected_snapshot_cents, p_expected_snapshot_currency) then
    raise exception 'Today’s balance history changed. Reload it before confirming.' using errcode = '40001';
  end if;

  if observation.id is null then
    insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
    values (target.household_id, target.id, reporting_today, p_balance_cents, p_currency)
    on conflict (account_id, date) do nothing;
    if not found then
      raise exception 'Today’s balance history changed. Reload it before confirming.' using errcode = '40001';
    end if;
  else
    update public.account_balances set balance_cents = p_balance_cents, balance_currency = p_currency
     where id = observation.id;
  end if;
  return query select reporting_today;
exception when lock_not_available then
  raise exception 'The household calendar is changing. Reload today’s balance before confirming.' using errcode = '40001';
end;
$$;

revoke all on function public.confirm_manual_account_balance(uuid, timestamptz, bigint, text, date, bigint, text)
  from public, anon, authenticated, service_role;
grant execute on function public.confirm_manual_account_balance(uuid, timestamptz, bigint, text, date, bigint, text)
  to authenticated;

notify pgrst, 'reload schema';
