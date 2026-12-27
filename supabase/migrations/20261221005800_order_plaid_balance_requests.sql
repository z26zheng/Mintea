-- Preserve the original RPC contracts and their service-only grants. The
-- returned timestamp identifies a provider attempt and its database retry.
alter table public.plaid_items add column balance_observation_started_at timestamptz;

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
  with updated as (
    update public.accounts account
      set current_balance_cents = (case when account.is_asset then a.current_cents else -a.current_cents end)::bigint,
          available_balance_cents = a.available_cents::bigint,
          limit_cents = a.limit_cents::bigint
    from jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, currency text, current_cents numeric, available_cents numeric, limit_cents numeric)
    where account.household_id = target.household_id and account.owner_user_id = target.owner_user_id
      and account.plaid_item_id = target.id and account.plaid_account_id = a.plaid_account_id
      and account.deleted_at is null and not account.is_manual
      and a.current_cents is not null and upper(a.currency) = account.currency::text
    returning account.id, account.current_balance_cents
  )
  insert into public.account_balances (household_id, account_id, date, balance_cents)
  select target.household_id, updated.id, snapshot_date, updated.current_balance_cents from updated
  on conflict (account_id, date) do update
    set household_id = excluded.household_id, balance_cents = excluded.balance_cents;
  get diagnostics written = row_count;

  update public.plaid_items set last_balance_observation_at = p_started_at,
    last_balance_observation_count = written,
    last_balance_refreshed_at = case when p_realtime and written > 0 then p_started_at else last_balance_refreshed_at end
  where id = target.id;
  return query select true, written;
end;
$$;
