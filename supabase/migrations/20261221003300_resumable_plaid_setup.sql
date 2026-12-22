alter table public.plaid_items add column setup_pending boolean not null default false;

-- The Link token itself is never stored. Temporary credentials are accessible
-- only to the service worker and are cleared as soon as the Item owns them.
create table public.plaid_exchange_requests (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  token_fingerprint text not null check (token_fingerprint ~ '^[a-f0-9]{64}$'),
  household_id uuid not null,
  environment text not null check (environment in ('sandbox','production')),
  attempt_id uuid not null,
  lease_expires_at timestamptz not null,
  provider_item_id text,
  provider_access_token text,
  local_item_id uuid,
  closed_at timestamptz,
  primary key (owner_user_id, token_fingerprint),
  check (provider_access_token is null or (provider_item_id is not null and local_item_id is null and closed_at is null))
);
create unique index plaid_exchange_staged_item
  on public.plaid_exchange_requests (environment, provider_item_id)
  where provider_access_token is not null;
alter table public.plaid_exchange_requests enable row level security;
create policy financial_mfa_gate on public.plaid_exchange_requests as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.plaid_exchange_requests from public, anon, authenticated;

create function public.guard_account_deletion_during_plaid_exchange()
returns trigger language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.plaid_exchange_requests r where r.owner_user_id = new.user_id
    and r.closed_at is null and r.local_item_id is null
    and (r.provider_access_token is not null or r.lease_expires_at > clock_timestamp())) then
    raise exception 'A bank connection is still being set up. Finish or retry it before deleting this account.'
      using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger account_deletion_wait_for_plaid_exchange before insert on public.account_deletion_requests
for each row execute function public.guard_account_deletion_during_plaid_exchange();

create function public.begin_plaid_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_environment text
)
returns table (phase text, claim_id uuid, saved_item_id uuid, stored_environment text)
language plpgsql security definer set search_path = '' as $$
declare
  request public.plaid_exchange_requests%rowtype;
  item public.plaid_items%rowtype;
begin
  if p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid Link attempt' using errcode = '22023';
  end if;
  perform 1 from public.profiles p
    join public.household_members m on m.household_id = p.household_id and m.user_id = p.id
    join public.households h on h.id = p.household_id
    where p.id = p_owner_id and p.household_id = p_household_id and h.plaid_environment::text = p_environment
    for key share of p, m, h;
  if not found then raise exception 'Could not verify this household' using errcode = '42501'; end if;
  if exists (select 1 from public.account_deletion_requests d where d.user_id = p_owner_id
    or (d.household_id = p_household_id and d.outcome = 'household-deleted' and d.database_completed_at is null)) then
    raise exception 'Account deletion is in progress' using errcode = '55000';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text || p_fingerprint, 11771));
  select * into request from public.plaid_exchange_requests r
    where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint for update;
  if found then
    if request.local_item_id is not null then
      select * into item from public.plaid_items i where i.id = request.local_item_id
        and i.owner_user_id = p_owner_id and i.household_id = p_household_id
        and i.disconnect_requested_at is null;
      if not found then return query select 'closed', null::uuid, null::uuid, request.environment; return; end if;
      return query select 'saved', request.attempt_id, item.id, request.environment;
      return;
    end if;
    if request.closed_at is not null then
      return query select 'closed', null::uuid, null::uuid, request.environment;
      return;
    end if;
    if request.provider_access_token is not null then
      return query select 'staged', request.attempt_id, null::uuid, request.environment;
      return;
    end if;
    if request.household_id <> p_household_id or request.environment <> p_environment then
      return query select 'closed', null::uuid, null::uuid, request.environment;
      return;
    end if;
    if request.lease_expires_at > clock_timestamp() then
      return query select 'busy', null::uuid, null::uuid, request.environment;
      return;
    end if;
  end if;

  insert into public.plaid_exchange_requests as r
    (owner_user_id, token_fingerprint, household_id, environment, attempt_id, lease_expires_at)
  values (p_owner_id, p_fingerprint, p_household_id, p_environment, gen_random_uuid(), clock_timestamp() + interval '90 seconds')
  on conflict (owner_user_id, token_fingerprint) do update
    set attempt_id = excluded.attempt_id, lease_expires_at = excluded.lease_expires_at
  returning r.* into request;

  return query select 'exchange', request.attempt_id, null::uuid, request.environment;
end;
$$;

create function public.stage_plaid_exchange(
  p_owner_id uuid, p_fingerprint text, p_attempt_id uuid, p_provider_item_id text, p_access_token text
)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if nullif(p_provider_item_id, '') is null or nullif(p_access_token, '') is null then
    raise exception 'Bank exchange response is incomplete' using errcode = '22023';
  end if;
  update public.plaid_exchange_requests r set provider_item_id = p_provider_item_id, provider_access_token = p_access_token
    where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint and r.attempt_id = p_attempt_id
      and r.closed_at is null and r.local_item_id is null
      and (r.provider_item_id is null or (r.provider_item_id = p_provider_item_id and r.provider_access_token = p_access_token));
  return found;
end;
$$;

create function public.attach_plaid_exchange(
  p_owner_id uuid, p_household_id uuid, p_fingerprint text, p_attempt_id uuid, p_phone text
)
returns table (phase text, saved_item_id uuid, cleanup_token text, stored_environment text)
language plpgsql security definer set search_path = '' as $$
declare
  request public.plaid_exchange_requests%rowtype;
  item public.plaid_items%rowtype;
begin
  select * into request from public.plaid_exchange_requests r where r.owner_user_id = p_owner_id
    and r.token_fingerprint = p_fingerprint and r.attempt_id = p_attempt_id for update;
  if not found or request.closed_at is not null then raise exception 'Link attempt unavailable' using errcode = 'P0002'; end if;
  if request.local_item_id is not null then
    return query select 'saved', request.local_item_id, null::text, request.environment;
    return;
  end if;
  if request.provider_access_token is null then raise exception 'Link exchange is still pending' using errcode = '55000'; end if;

  perform pg_advisory_xact_lock(hashtextextended(request.provider_item_id, 11772));
  select * into item from public.plaid_items i where i.plaid_item_id = request.provider_item_id for update;
  if found then
    -- An already tracked Item might be in use. Do not revoke it.
    if item.owner_user_id = p_owner_id and item.household_id = p_household_id
       and item.household_id = request.household_id and item.plaid_environment::text = request.environment
       and item.disconnect_requested_at is null then
      insert into public.plaid_item_secrets (item_id, access_token)
      values (item.id, request.provider_access_token) on conflict (item_id) do nothing;
      update public.plaid_exchange_requests r set local_item_id = item.id, provider_access_token = null
        where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint;
      return query select 'saved', item.id, null::text, request.environment;
    else
      update public.plaid_exchange_requests r set closed_at = clock_timestamp(), provider_access_token = null
        where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint;
      return query select 'conflict', null::uuid, null::text, request.environment;
    end if;
    return;
  end if;

  perform 1 from public.profiles p
    join public.household_members m on m.household_id = p.household_id and m.user_id = p.id
    join public.households h on h.id = p.household_id
    where p.id = p_owner_id and p.household_id = request.household_id and p.household_id = p_household_id
      and h.plaid_environment::text = request.environment
    for key share of p, m, h;
  if not found or exists (select 1 from public.account_deletion_requests d where d.user_id = p_owner_id
    or (d.household_id = request.household_id and d.outcome = 'household-deleted' and d.database_completed_at is null)) then
    return query select 'cleanup', null::uuid, request.provider_access_token, request.environment;
    return;
  end if;

  insert into public.plaid_items (household_id, owner_user_id, plaid_item_id, plaid_phone_number, plaid_environment,
    setup_pending, status, error_code)
  values (p_household_id, p_owner_id, request.provider_item_id, p_phone, request.environment,
    true, 'error', 'INITIAL_SETUP_PENDING') returning * into item;
  insert into public.plaid_item_secrets (item_id, access_token) values (item.id, request.provider_access_token);
  update public.plaid_exchange_requests r set local_item_id = item.id, provider_access_token = null
    where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint;
  return query select 'saved', item.id, null::text, request.environment;
end;
$$;

create function public.close_plaid_exchange(
  p_owner_id uuid, p_fingerprint text, p_attempt_id uuid, p_provider_confirmed boolean
)
returns void language sql security definer set search_path = '' as $$
  update public.plaid_exchange_requests r
    set closed_at = clock_timestamp(), provider_access_token = null
    where r.owner_user_id = p_owner_id and r.token_fingerprint = p_fingerprint and r.attempt_id = p_attempt_id
      and r.local_item_id is null and (p_provider_confirmed or r.provider_access_token is null);
$$;

create function public.finish_plaid_setup(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_accounts jsonb,
  p_institution_id text, p_institution_name text, p_institution_logo text
)
returns table (accounts_linked integer, accounts_imported integer, setup_pending boolean, institution_name text)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  reporting_date date;
  complete boolean;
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

  update public.plaid_items i
     set plaid_institution_id = coalesce(p_institution_id, i.plaid_institution_id),
         institution_name = coalesce(p_institution_name, i.institution_name),
         institution_logo = coalesce(p_institution_logo, i.institution_logo),
         setup_pending = not complete,
         status = case when i.error_code = 'INITIAL_SETUP_PENDING' and complete then 'good' else i.status end,
         error_code = case when i.error_code = 'INITIAL_SETUP_PENDING' and complete then null else i.error_code end
   where i.id = target.id returning i.* into target;

  return query select (select count(*)::integer from public.accounts a
    where a.plaid_item_id = target.id and a.deleted_at is null), imported, target.setup_pending, target.institution_name;
end;
$$;

-- Every existing delta writer ends with this cursor write. A webhook loaded
-- before setup completed cannot publish a partial account graph.
create function public.reject_plaid_sync_during_setup()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.setup_pending then raise exception 'Bank setup is still pending' using errcode = 'MPL02'; end if;
  return new;
end;
$$;
create trigger plaid_items_stop_delta_during_setup
before update of transactions_cursor, last_synced_at, balance_refresh_claimed_at, last_balance_observation_at on public.plaid_items
for each row execute function public.reject_plaid_sync_during_setup();

revoke all on function public.begin_plaid_exchange(uuid, uuid, text, text),
  public.stage_plaid_exchange(uuid, text, uuid, text, text),
  public.attach_plaid_exchange(uuid, uuid, text, uuid, text),
  public.close_plaid_exchange(uuid, text, uuid, boolean),
  public.finish_plaid_setup(uuid, uuid, uuid, jsonb, text, text, text)
from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.begin_plaid_exchange(uuid, uuid, text, text),
      public.stage_plaid_exchange(uuid, text, uuid, text, text),
      public.attach_plaid_exchange(uuid, uuid, text, uuid, text),
      public.close_plaid_exchange(uuid, text, uuid, boolean),
      public.finish_plaid_setup(uuid, uuid, uuid, jsonb, text, text, text)
    to service_role;
  end if;
end;
$$;
