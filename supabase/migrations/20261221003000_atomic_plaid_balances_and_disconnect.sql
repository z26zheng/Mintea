-- Keep billable request claims independent of the last persisted balance.
alter table public.plaid_items
  add column balance_refresh_claimed_at timestamptz,
  add column last_balance_observation_at timestamptz,
  add column last_balance_observation_count integer not null default 0,
  add column disconnect_requested_at timestamptz;

create function public.begin_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_realtime boolean
)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  began timestamptz;
begin
  select * into target from public.plaid_items where id = p_item_id and household_id = p_household_id for update;
  if not found or target.disconnect_requested_at is not null or target.status = 'revoked' then return null; end if;
  if not exists (select 1 from public.accounts a
    where a.plaid_item_id = target.id and a.household_id = target.household_id
      and a.owner_user_id = target.owner_user_id and a.deleted_at is null and not a.is_manual) then
    return null;
  end if;

  began := clock_timestamp();
  if greatest(target.balance_refresh_claimed_at, target.last_balance_refreshed_at) > began - interval '1 hour' then
    return null;
  end if;
  if not p_realtime and target.last_balance_refreshed_at > began - interval '24 hours' then
    return null;
  end if;
  if p_realtime then
    update public.plaid_items set balance_refresh_claimed_at = began where id = target.id;
  end if;
  return began;
end;
$$;

-- Release only a definitely rejected request. An ambiguous transport failure
-- may already have reached the provider, and keeps its cooldown claim.
create function public.release_plaid_balance_claim(p_item_id uuid, p_household_id uuid, p_started_at timestamptz)
returns void language sql security definer set search_path = '' as $$
  update public.plaid_items set balance_refresh_claimed_at = null
  where id = p_item_id and household_id = p_household_id
    and balance_refresh_claimed_at = p_started_at
    and disconnect_requested_at is null
    and last_balance_observation_at is distinct from p_started_at;
$$;

create function public.apply_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_started_at timestamptz, p_realtime boolean, p_accounts jsonb
)
returns table (applied boolean, accounts_updated integer)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  snapshot_date date;
  written integer;
begin
  if p_started_at is null or p_started_at > clock_timestamp() or p_realtime is null
    or jsonb_typeof(p_accounts) is distinct from 'array' then
    raise exception 'Invalid balance observation' using errcode = '22023';
  end if;

  select * into target from public.plaid_items where id = p_item_id and household_id = p_household_id for update;
  if not found or target.disconnect_requested_at is not null or target.status = 'revoked' then
    return query select false, 0;
    return;
  end if;
  if target.last_balance_observation_at = p_started_at then
    return query select true, target.last_balance_observation_count;
    return;
  end if;
  if target.last_balance_observation_at > p_started_at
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

-- The existing transaction-sync RPC updates its cursor in the same database
-- transaction as its ledger writes. If disconnection wins the Item lock,
-- reject that cursor write and roll back the whole stale response.
create function public.reject_disconnecting_plaid_sync()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.disconnect_requested_at is not null then
    raise exception 'This connection is disconnecting' using errcode = 'MTS02';
  end if;
  return new;
end;
$$;
create trigger plaid_items_stop_sync_during_disconnect
before update of transactions_cursor, last_synced_at on public.plaid_items
for each row execute function public.reject_disconnecting_plaid_sync();

-- Provider revocation cannot join a Postgres transaction. An owner-scoped
-- receipt records the requested disposition and verified provider completion
-- so retries can resume without relinking or overwriting the original choice.
create table public.plaid_disconnect_receipts (
  item_id uuid primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  mode text not null check (mode in ('keep', 'remove')),
  attempt_id uuid,
  lease_expires_at timestamptz,
  provider_removed_at timestamptz,
  completed_at timestamptz,
  accounts_kept integer not null default 0,
  accounts_removed integer not null default 0
);
alter table public.plaid_disconnect_receipts enable row level security;
create policy financial_mfa_gate on public.plaid_disconnect_receipts as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.plaid_disconnect_receipts from public, anon, authenticated;

create function public.begin_plaid_disconnect(p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_mode text)
returns table (
  state text, mode text, attempt_id uuid, access_token text, environment text,
  accounts_kept integer, accounts_removed integer
)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  receipt public.plaid_disconnect_receipts%rowtype;
  secret text;
  began timestamptz := clock_timestamp();
begin
  if p_mode is null or p_mode not in ('keep','remove') then
    raise exception 'Choose how to handle the disconnected accounts' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.profiles profile join public.household_members member on member.user_id = profile.id
      and member.household_id = profile.household_id
    where profile.id = p_owner_id and profile.household_id = p_household_id
  ) then raise exception 'Connection not found' using errcode = 'P0002'; end if;

  -- Serialize the same Item even after its row has been removed.
  perform pg_advisory_xact_lock(hashtextextended(p_item_id::text, 11769));
  select * into receipt from public.plaid_disconnect_receipts r
    where r.item_id = p_item_id and r.household_id = p_household_id and r.owner_user_id = p_owner_id for update;
  if found then
    if receipt.completed_at is not null then
      return query select 'completed', receipt.mode, null::uuid, null::text, null::text, receipt.accounts_kept, receipt.accounts_removed;
      return;
    end if;
    if receipt.lease_expires_at > began then
      return query select 'busy', receipt.mode, null::uuid, null::text, null::text, 0, 0;
      return;
    end if;
    if receipt.mode <> p_mode then
      return query select 'different_mode', receipt.mode, null::uuid, null::text, null::text, 0, 0;
      return;
    end if;
  end if;

  select * into target from public.plaid_items i
    where i.id = p_item_id and i.household_id = p_household_id and i.owner_user_id = p_owner_id for update;
  if not found then raise exception 'Connection not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.accounts a where a.plaid_item_id = target.id
    and (a.household_id <> target.household_id or a.owner_user_id <> target.owner_user_id)) then
    raise exception 'The connection contains an account with inconsistent ownership' using errcode = '55000';
  end if;
  select credentials.access_token into secret from public.plaid_item_secrets credentials where credentials.item_id = target.id;
  if receipt.provider_removed_at is null and nullif(secret, '') is null then
    raise exception 'The connection is missing its bank credential' using errcode = '55000';
  end if;

  insert into public.plaid_disconnect_receipts as r
    (item_id, household_id, owner_user_id, mode, attempt_id, lease_expires_at)
  values (p_item_id, p_household_id, p_owner_id, p_mode, gen_random_uuid(), began + interval '2 minutes')
  on conflict (item_id) do update set attempt_id = excluded.attempt_id, lease_expires_at = excluded.lease_expires_at
  where r.household_id = excluded.household_id and r.owner_user_id = excluded.owner_user_id
  returning r.* into receipt;
  if not found then raise exception 'Connection not found' using errcode = 'P0002'; end if;

  update public.plaid_items set disconnect_requested_at = began
    where id = target.id and disconnect_requested_at is null;
  return query select case when receipt.provider_removed_at is null then 'provider' else 'ready' end,
    receipt.mode, receipt.attempt_id, case when receipt.provider_removed_at is null then secret end,
    target.plaid_environment::text, 0, 0;
end;
$$;

create function public.record_plaid_disconnect_provider(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_attempt_id uuid
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.plaid_disconnect_receipts r
    set provider_removed_at = coalesce(r.provider_removed_at, clock_timestamp())
    where r.item_id = p_item_id and r.household_id = p_household_id and r.owner_user_id = p_owner_id
      and r.attempt_id = p_attempt_id and r.completed_at is null;
  return found;
end;
$$;

create function public.release_plaid_disconnect_attempt(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_attempt_id uuid
)
returns void language sql security definer set search_path = '' as $$
  update public.plaid_disconnect_receipts r set lease_expires_at = null, attempt_id = null
  where r.item_id = p_item_id and r.household_id = p_household_id and r.owner_user_id = p_owner_id
    and r.attempt_id = p_attempt_id and r.completed_at is null;
$$;

create function public.finish_plaid_disconnect(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_attempt_id uuid
)
returns table (mode text, accounts_kept integer, accounts_removed integer)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  receipt public.plaid_disconnect_receipts%rowtype;
  snapshot_date date;
  changed integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_item_id::text, 11769));
  select * into receipt from public.plaid_disconnect_receipts r
   where r.item_id = p_item_id and r.household_id = p_household_id and r.owner_user_id = p_owner_id for update;
  if not found then raise exception 'Connection not found' using errcode = 'P0002'; end if;
  if receipt.completed_at is not null then
    return query select receipt.mode, receipt.accounts_kept, receipt.accounts_removed;
    return;
  end if;
  if p_attempt_id is null or receipt.attempt_id is distinct from p_attempt_id or receipt.provider_removed_at is null then
    raise exception 'The bank disconnection is still pending' using errcode = '55000';
  end if;

  select * into target from public.plaid_items i
    where i.id = p_item_id and i.household_id = p_household_id and i.owner_user_id = p_owner_id for update;
  if not found then raise exception 'Connection not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.accounts a where a.plaid_item_id = target.id
    and (a.household_id <> target.household_id or a.owner_user_id <> target.owner_user_id)) then
    raise exception 'The connection contains an account with inconsistent ownership' using errcode = '55000';
  end if;

  if receipt.mode = 'keep' then
    select (receipt.provider_removed_at at time zone h.timezone)::date into snapshot_date
      from public.households h where h.id = target.household_id;
    -- Repair a missed snapshot using the persisted balance. This supports the
    -- current chart on the day of disconnection without fetching the bank again.
    with converted as (
      update public.accounts a set is_manual = true, plaid_item_id = null, plaid_account_id = null,
        available_balance_cents = null
      where a.plaid_item_id = target.id and a.deleted_at is null
      returning a.id, a.current_balance_cents
    )
    insert into public.account_balances (household_id, account_id, date, balance_cents)
    select target.household_id, converted.id, snapshot_date, converted.current_balance_cents from converted
    on conflict (account_id, date) do update set household_id = excluded.household_id, balance_cents = excluded.balance_cents;
    get diagnostics changed = row_count;
    receipt.accounts_kept := changed;
  else
    update public.accounts a set deleted_at = receipt.provider_removed_at, is_hidden = true, include_in_net_worth = false
      where a.plaid_item_id = target.id and a.deleted_at is null;
    get diagnostics changed = row_count;
    receipt.accounts_removed := changed;
  end if;

  -- The FK detaches archived accounts. Only the Item and its credential are
  -- deleted; transactions, splits, tags, snapshots, and account IDs survive.
  delete from public.plaid_items where id = target.id;
  update public.plaid_disconnect_receipts r
     set completed_at = clock_timestamp(), attempt_id = null, lease_expires_at = null,
         accounts_kept = receipt.accounts_kept, accounts_removed = receipt.accounts_removed
   where r.item_id = target.id;
  return query select receipt.mode, receipt.accounts_kept, receipt.accounts_removed;
end;
$$;

revoke all on function public.begin_plaid_balance_observation(uuid, uuid, boolean),
  public.release_plaid_balance_claim(uuid, uuid, timestamptz),
  public.apply_plaid_balance_observation(uuid, uuid, timestamptz, boolean, jsonb),
  public.begin_plaid_disconnect(uuid, uuid, uuid, text),
  public.record_plaid_disconnect_provider(uuid, uuid, uuid, uuid),
  public.release_plaid_disconnect_attempt(uuid, uuid, uuid, uuid),
  public.finish_plaid_disconnect(uuid, uuid, uuid, uuid)
from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.begin_plaid_balance_observation(uuid, uuid, boolean),
      public.release_plaid_balance_claim(uuid, uuid, timestamptz),
      public.apply_plaid_balance_observation(uuid, uuid, timestamptz, boolean, jsonb),
      public.begin_plaid_disconnect(uuid, uuid, uuid, text),
      public.record_plaid_disconnect_provider(uuid, uuid, uuid, uuid),
      public.release_plaid_disconnect_attempt(uuid, uuid, uuid, uuid),
      public.finish_plaid_disconnect(uuid, uuid, uuid, uuid)
    to service_role;
  end if;
end;
$$;
