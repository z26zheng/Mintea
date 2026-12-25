-- A transaction delta does not prove that either balance endpoint works.
-- Keep each denial independent of consent, transaction health and amounts.
alter table public.plaid_items
  -- Consume this token once on a response or invalidate it on access
  -- changes. Transaction commits touch updated_at but leave this claim alone.
  add column balance_health_started_at timestamptz,
  -- Earlier cached calls can finish out of order. Keep the last issue
  -- time of a closed window when the first new observation is issued.
  add column balance_observation_invalid_through timestamptz,
  add column realtime_balance_error_code text
    check (realtime_balance_error_code in ('ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED')),
  add column cached_balance_error_code text
    check (cached_balance_error_code in ('ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED'));

-- Existing workers may have an issued observation still in flight.
-- Carry forward only its latest unapplied claim. Completed observations
-- already have an idempotent receipt and must not regain write authority.
update public.plaid_items
   set balance_health_started_at = balance_observation_started_at
 where balance_observation_started_at is not null
   and (last_balance_observation_at is null or last_balance_observation_at < balance_observation_started_at)
   and status <> 'revoked' and disconnect_requested_at is null and not setup_pending;

create or replace function public.begin_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_realtime boolean
)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  began timestamptz;
begin
  select * into target from public.plaid_items where id = p_item_id and household_id = p_household_id for update;
  if not found or p_realtime is null or target.disconnect_requested_at is not null or target.status = 'revoked' then return null; end if;
  if not exists (select 1 from public.accounts a
    where a.plaid_item_id = target.id and a.household_id = target.household_id
      and a.owner_user_id = target.owner_user_id and a.deleted_at is null and not a.is_manual) then
    return null;
  end if;

  if target.setup_pending then raise exception 'Bank setup is still pending' using errcode = 'MPL02'; end if;

  began := clock_timestamp();
  if greatest(target.balance_refresh_claimed_at, target.last_balance_refreshed_at) > began - interval '1 hour' then
    return null;
  end if;
  if not p_realtime and target.last_balance_refreshed_at > began - interval '24 hours' then
    return null;
  end if;
  -- A cached webhook and a paid refresh can begin on the same clock tick.
  -- Keep a strict order under the item lock, also across rejected attempts.
  -- Never skip a cooldown on account of the logical increment. If the clock
  -- has moved backwards materially, defer the request.
  began := greatest(began, greatest(target.balance_observation_started_at,
    target.last_balance_observation_at, target.balance_refresh_claimed_at) + interval '1 microsecond');
  if began > clock_timestamp() + interval '1 second' then return null; end if;
  update public.plaid_items set
    balance_observation_started_at = began,
    balance_health_started_at = began,
    balance_observation_invalid_through = case when target.balance_health_started_at is null
      then target.balance_observation_started_at else target.balance_observation_invalid_through end,
    balance_refresh_claimed_at = case when p_realtime then began else balance_refresh_claimed_at end
  where id = target.id;
  return began;
end;
$$;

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
      -- A cached recovery must also account for missing and mismatched
      -- provider rows. Ordinary cached reads only lock rows they can write.
      and (p_realtime or target.cached_balance_error_code is not null or a.current_cents is not null)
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
    last_balance_observation_expected_count = case when p_realtime then expected end,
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

-- Retire the unversioned writer. An older worker must retry setup on
-- the new version before it can import accounts or clear a denial.
drop function public.finish_plaid_setup(uuid, uuid, uuid, jsonb, text, text, text);
create function public.finish_plaid_setup(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_accounts jsonb,
  p_institution_id text, p_institution_name text, p_institution_logo text,
  p_expected_updated_at timestamptz
)
returns table (accounts_linked integer, accounts_imported integer, setup_pending boolean, institution_name text)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  reporting_date date;
  complete boolean;
  setup_coverage_restored boolean;
  imported integer;
begin
  select i.* into target from public.plaid_items i
    join public.profiles p on p.id = i.owner_user_id and p.household_id = i.household_id
    join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    where i.id = p_item_id and i.household_id = p_household_id and i.owner_user_id = p_owner_id
      and i.disconnect_requested_at is null and i.status <> 'revoked'
    for update of i;
  if not found then raise exception 'Connection unavailable for setup' using errcode = 'MTS02'; end if;
  if not target.setup_pending then
    return query select (select count(*)::integer from public.accounts a
      where a.plaid_item_id = target.id and a.deleted_at is null), 0, false, target.institution_name;
    return;
  end if;
  -- Compare the revision captured before /accounts/get under the Item
  -- lock, before even a partial snapshot can write to the ledger.
  if p_expected_updated_at is null or target.updated_at is distinct from p_expected_updated_at then
    raise exception 'Bank setup changed during refresh' using errcode = 'MTS03';
  end if;
  if jsonb_typeof(p_accounts) is distinct from 'array' then raise exception 'Invalid bank accounts' using errcode = '22023'; end if;

  if exists (select 1 from jsonb_to_recordset(p_accounts) a(plaid_account_id text)
    group by a.plaid_account_id having count(*) > 1) then
    raise exception 'Duplicate account from bank' using errcode = '22023';
  end if;
  select (statement_timestamp() at time zone h.timezone)::date into reporting_date from public.households h where h.id = target.household_id;

  with BankAccounts as (
    select * from jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, name text, official_name text, mask text, type public.account_type,
      subtype text, currency text, current_balance_cents bigint, available_balance_cents bigint,
      limit_cents bigint, is_asset boolean, display_order integer)
  ), inserted as (
    insert into public.accounts (
      household_id, owner_user_id, visibility, plaid_item_id, plaid_account_id, name,
      official_name, mask, type, subtype, currency, current_balance_cents,
      available_balance_cents, limit_cents, is_asset, display_order, is_manual
    )
    select target.household_id, target.owner_user_id, 'private', target.id, a.plaid_account_id, a.name,
      a.official_name, a.mask, a.type, a.subtype, a.currency, a.current_balance_cents,
      a.available_balance_cents, a.limit_cents, a.is_asset, a.display_order, false
    from BankAccounts a where nullif(btrim(a.plaid_account_id), '') is not null
      and a.current_balance_cents between -9007199254740991 and 9007199254740991
      and a.currency ~ '^[A-Z]{3}$'
    on conflict (plaid_item_id, plaid_account_id) do nothing
    returning id, current_balance_cents
  )
  insert into public.account_balances (household_id, account_id, date, balance_cents)
  select target.household_id, inserted.id, reporting_date, inserted.current_balance_cents from inserted;
  get diagnostics imported = row_count;

  select jsonb_array_length(p_accounts) > 0 and not exists (
    select 1 from jsonb_to_recordset(p_accounts) a(plaid_account_id text)
    where not exists (
      select 1 from public.accounts known where known.plaid_item_id = target.id and known.plaid_account_id = a.plaid_account_id
    )
  ) into complete;

  -- Only a setup-specific rejection on the locked Item can be resolved here.
  -- An account snapshot does not establish unrelated connection health.
  setup_coverage_restored := complete and target.status = 'error'
    and target.error_code = 'SETUP_ACCOUNTS_UNSUPPORTED';

  update public.plaid_items i
     set plaid_institution_id = coalesce(p_institution_id, i.plaid_institution_id),
         institution_name = coalesce(p_institution_name, i.institution_name),
         institution_logo = coalesce(p_institution_logo, i.institution_logo),
         setup_pending = not complete,
         status = case when setup_coverage_restored or (i.error_code = 'INITIAL_SETUP_PENDING' and complete)
                       then 'good' else i.status end,
         error_code = case when setup_coverage_restored or (i.error_code = 'INITIAL_SETUP_PENDING' and complete)
                           then null else i.error_code end,
         error_message = case when setup_coverage_restored then null else i.error_message end
   where i.id = target.id returning i.* into target;

  return query select (select count(*)::integer from public.accounts a
    where a.plaid_item_id = target.id and a.deleted_at is null), imported, target.setup_pending, target.institution_name;
end;
$$;

revoke all on function public.finish_plaid_setup(uuid, uuid, uuid, jsonb, text, text, text, timestamptz)
  from public, anon, authenticated;
do $setup$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.finish_plaid_setup(uuid, uuid, uuid, jsonb, text, text, text, timestamptz)
      to service_role;
  end if;
end
$setup$;

-- Preserve the established reader contract and the stronger connection
-- states. A Family reader sees general health but never the owner's reason.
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
    cross join lateral (values (coalesce(item.realtime_balance_error_code, item.cached_balance_error_code))) coverage(code)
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
  update mintea_deploy.backend set contract = '20261225134000', revision = null
    where singleton and contract = '20261225084000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
