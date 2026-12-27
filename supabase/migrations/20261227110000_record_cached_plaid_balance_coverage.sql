-- Record the expected account count for cached and live balance observations.
create or replace function public.apply_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_started_at timestamptz, p_realtime boolean, p_accounts jsonb
)
returns table (applied boolean, accounts_updated integer)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  snapshot_date date;
  written integer;
  expected integer;
begin
  if p_started_at is null or p_started_at > clock_timestamp() + interval '1 second' or p_realtime is null
    or jsonb_typeof(p_accounts) is distinct from 'array' then
    raise exception 'Invalid balance observation' using errcode = '22023';
  end if;

  select * into target from public.plaid_items where id = p_item_id and household_id = p_household_id for update;
  if not found or target.disconnect_requested_at is not null or target.status = 'revoked' then
    return query select false, 0;
    return;
  end if;
  -- A retry must also match the request kind. Older versions could issue
  -- one timestamp for both a cached webhook and a paid refresh.
  if target.last_balance_observation_at = p_started_at then
    if p_realtime <> (target.balance_refresh_claimed_at is not distinct from p_started_at) then
      return query select false, 0;
      return;
    end if;
    return query select true, target.last_balance_observation_count;
    return;
  end if;
  -- Clearing the health claim on an access change closes the entire
  -- window, including earlier cached requests. Reopening it cannot
  -- restore authority to any request issued before that change.
  if target.balance_health_started_at is null
      or p_started_at <= target.balance_observation_invalid_through
      or p_started_at > target.balance_health_started_at then
    return query select false, 0;
    return;
  end if;
  -- A timestamp ahead of the wall clock is valid only for the latest
  -- issued request. A superseded attempt must never overwrite its result.
  if (p_started_at > clock_timestamp() and p_started_at is distinct from target.balance_observation_started_at)
      or target.last_balance_observation_at > p_started_at
      or (p_realtime and target.balance_refresh_claimed_at is distinct from p_started_at)
      or (not p_realtime and (
        target.balance_refresh_claimed_at > p_started_at - interval '1 hour'
        or target.last_balance_refreshed_at > p_started_at - interval '24 hours'
      )) then
    return query select false, 0;
    return;
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, current_cents numeric, available_cents numeric, limit_cents numeric)
    where nullif(btrim(a.plaid_account_id), '') is null
      or a.current_cents <> trunc(a.current_cents) or a.current_cents not between -9007199254740991 and 9007199254740991
      or a.available_cents <> trunc(a.available_cents) or a.available_cents not between -9007199254740991 and 9007199254740991
      or a.limit_cents <> trunc(a.limit_cents) or a.limit_cents not between 0 and 9007199254740991
  ) or exists (
    select 1 from jsonb_to_recordset(p_accounts) a(plaid_account_id text)
    group by a.plaid_account_id having count(*) > 1
  ) then raise exception 'Invalid or duplicate bank account balance' using errcode = '22023'; end if;

  select (p_started_at at time zone h.timezone)::date into snapshot_date from public.households h where h.id = p_household_id;
  -- Count the very same account set that can receive these observations.
  -- Take account locks in ID order after the Item lock, as account merge does.
  with eligible as materialized (
    select account.id, a.current_cents, a.available_cents, a.limit_cents, upper(a.currency) as observed_currency
    from public.accounts account
    left join jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, currency text, current_cents numeric, available_cents numeric, limit_cents numeric)
      on a.plaid_account_id = account.plaid_account_id and a.current_cents is not null
      and upper(a.currency) = upper(account.currency::text)
    where account.household_id = target.household_id and account.owner_user_id = target.owner_user_id
      and account.plaid_item_id = target.id and account.plaid_account_id is not null
      and account.deleted_at is null and not account.is_manual
    order by account.id for update of account
  ), updated as (
    update public.accounts account
      set current_balance_cents = (case when account.is_asset then eligible.current_cents else -eligible.current_cents end)::bigint,
          available_balance_cents = eligible.available_cents::bigint,
          limit_cents = eligible.limit_cents::bigint
    from eligible
    where account.id = eligible.id and eligible.current_cents is not null
    returning account.id, account.current_balance_cents, eligible.observed_currency
  ), saved as (
    insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
    select target.household_id, updated.id, snapshot_date, updated.current_balance_cents, updated.observed_currency from updated
    on conflict (account_id, date) do update
      set household_id = excluded.household_id, balance_cents = excluded.balance_cents,
          balance_currency = excluded.balance_currency
    returning 1
  )
  select (select count(*)::integer from saved),
    (select count(*)::integer from eligible)
    into written, expected;

  update public.plaid_items set last_balance_observation_at = p_started_at,
    last_balance_observation_count = written,
    balance_health_started_at = case when p_started_at = target.balance_health_started_at then null
      else target.balance_health_started_at end,
    last_balance_observation_expected_count = expected,
    -- An old response can still fill a gap in balance history. Only the
    -- latest issued, complete observation can retire a coverage warning.
    realtime_balance_error_code = case when p_realtime and written > 0 and written = expected
      and p_started_at = target.balance_health_started_at then null else target.realtime_balance_error_code end,
    cached_balance_error_code = case when not p_realtime and written > 0 and written = expected
      and p_started_at = target.balance_health_started_at then null else target.cached_balance_error_code end,
    last_balance_refreshed_at = case when p_realtime and written > 0 then p_started_at else last_balance_refreshed_at end
  where id = target.id;
  return query select true, written;
end;
$$;

-- Keep the legacy write result for earlier workers. The foreground cached
-- refresh reads its receipt and the current denial under the same Item lock.
create function public.apply_plaid_cached_balance_observation(
  p_item_id uuid, p_household_id uuid, p_started_at timestamptz, p_accounts jsonb
)
returns table (applied boolean, accounts_updated integer, accounts_expected integer, cached_unsupported boolean)
language plpgsql security definer set search_path = '' as $$
declare
  receipt record;
  expected integer;
  unsupported boolean;
begin
  select * into receipt from public.apply_plaid_balance_observation(p_item_id, p_household_id, p_started_at, false, p_accounts);
  if receipt.applied then
    -- Older cached receipts have no recorded denominator. An earlier
    -- observation can be applied without retiring a newer coverage denial.
    select item.last_balance_observation_expected_count, item.cached_balance_error_code is not null
      into expected, unsupported
      from public.plaid_items item where item.id = p_item_id and item.household_id = p_household_id;
  end if;
  return query select receipt.applied, receipt.accounts_updated, expected, unsupported;
end;
$$;

revoke all on function public.apply_plaid_cached_balance_observation(uuid, uuid, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_plaid_cached_balance_observation(uuid, uuid, timestamptz, jsonb) to service_role;

-- Both connection readers keep their established result shapes. Production
-- health reflects the cached endpoint it uses for everyday updates.
create or replace function public.get_visible_bank_connections()
returns table (
  id uuid, household_id uuid, owner_user_id uuid,
  plaid_institution_id text, institution_name text, institution_logo text,
  plaid_phone_number text, status public.plaid_item_status,
  error_code text, error_message text, last_synced_at timestamptz,
  last_balance_refreshed_at timestamptz, consent_expires_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select item.id, item.household_id, item.owner_user_id,
         item.plaid_institution_id, item.institution_name, item.institution_logo,
         case when item.owner_user_id = member.user_id then item.plaid_phone_number end,
         case when item.status = 'good' and (item.setup_pending or coverage.code is not null) then 'error'::public.plaid_item_status
              else item.status end,
         case when item.owner_user_id = member.user_id then
           case when item.status = 'good' and item.setup_pending then 'INITIAL_SETUP_PENDING'
                when item.status = 'good' and coverage.code is not null then 'BALANCE_REFRESH_UNSUPPORTED'
                else item.error_code end
         end,
         case when item.owner_user_id = member.user_id and (item.status <> 'good' or (not item.setup_pending and coverage.code is null))
              then item.error_message end,
         item.last_synced_at, item.last_balance_refreshed_at, item.consent_expires_at
    from public.plaid_items item
    cross join lateral (values (case when item.plaid_environment = 'production' then item.cached_balance_error_code
      else coalesce(item.realtime_balance_error_code, item.cached_balance_error_code) end)) coverage(code)
    join public.household_members member on member.household_id = item.household_id
      and member.user_id = (select auth.uid())
    join public.profiles profile on profile.id = member.user_id and profile.household_id = item.household_id
   where item.owner_user_id = member.user_id
      or exists (
        select 1 from public.accounts a
         where a.plaid_item_id = item.id and a.household_id = item.household_id
           and a.owner_user_id = item.owner_user_id
           and a.visibility = 'family' and a.deleted_at is null and a.merged_into_account_id is null
      )
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227110000', revision = null
    where singleton and contract = '20261227100000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
