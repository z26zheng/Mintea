-- Administer in SQL as the database owner. The application may reserve a
-- request through the service-only function, but cannot read or edit policy.
create schema mintea_plaid_balance;
revoke all on schema mintea_plaid_balance from public, anon, authenticated, service_role;

create table mintea_plaid_balance.policy (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  household_monthly_limit integer check (household_monthly_limit > 0),
  service_monthly_limit integer check (service_monthly_limit > 0),
  check (household_monthly_limit <= service_monthly_limit)
);
insert into mintea_plaid_balance.policy default values;

create table mintea_plaid_balance.service_usage (
  month_start date primary key,
  requests integer not null check (requests > 0)
);

create table mintea_plaid_balance.household_usage (
  month_start date not null,
  household_id uuid not null,
  requests integer not null check (requests > 0),
  primary key (month_start, household_id)
);
revoke all on all tables in schema mintea_plaid_balance from public, anon, authenticated, service_role;
alter table mintea_plaid_balance.policy enable row level security;
alter table mintea_plaid_balance.service_usage enable row level security;
alter table mintea_plaid_balance.household_usage enable row level security;

-- Reuse the observation ordering and cooldown for both routes. The old
-- public entry point can still serve Sandbox and cached requests, but even
-- a worker from before this migration cannot get a production paid claim.
alter function public.begin_plaid_balance_observation(uuid, uuid, boolean) set schema mintea_plaid_balance;
revoke all on function mintea_plaid_balance.begin_plaid_balance_observation(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

create function public.begin_plaid_balance_observation(p_item_id uuid, p_household_id uuid, p_realtime boolean)
returns timestamptz language plpgsql security definer set search_path = '' as $$
begin
  if p_realtime is true then
    perform 1 from public.plaid_items
      where id = p_item_id and household_id = p_household_id and plaid_environment = 'sandbox'
      for update;
    if not found then return null; end if;
  end if;
  return mintea_plaid_balance.begin_plaid_balance_observation(p_item_id, p_household_id, p_realtime);
end;
$$;

create function public.claim_plaid_production_balance(p_item_id uuid, p_household_id uuid)
returns table (started_at timestamptz, expires_at timestamptz, cached_only boolean)
language plpgsql security definer set search_path = '' as $$
declare
  limits mintea_plaid_balance.policy%rowtype;
  current_time_utc timestamp;
  billing_month date;
  dispatch_deadline timestamptz;
  claim timestamptz;
begin
  -- Serialize all production reservations, including any changes to the
  -- limits. This lock is released before any call to Plaid.
  select * into limits from mintea_plaid_balance.policy
    where singleton and enabled and household_monthly_limit is not null and service_monthly_limit is not null
    for update;
  if not found then return query select null::timestamptz, null::timestamptz, true; return; end if;

  perform 1 from public.plaid_items
    where id = p_item_id and household_id = p_household_id and plaid_environment = 'production'
    for update;
  if not found then return query select null::timestamptz, null::timestamptz, false; return; end if;

  current_time_utc := clock_timestamp() at time zone 'UTC';
  billing_month := date_trunc('month', current_time_utc)::date;
  -- Keep the provider's 25-second timeout away from the month boundary,
  -- and expire reservations delayed in transit to a worker.
  dispatch_deadline := least(current_time_utc + interval '30 seconds',
    billing_month + interval '1 month' - interval '30 seconds') at time zone 'UTC';
  if dispatch_deadline <= clock_timestamp()
      or exists (select 1 from mintea_plaid_balance.service_usage
        where month_start = billing_month and requests >= limits.service_monthly_limit)
      or exists (select 1 from mintea_plaid_balance.household_usage
        where month_start = billing_month and household_id = p_household_id and requests >= limits.household_monthly_limit) then
    return query select null::timestamptz, null::timestamptz, true;
    return;
  end if;

  claim := mintea_plaid_balance.begin_plaid_balance_observation(p_item_id, p_household_id, true);
  if claim is null then return query select null::timestamptz, null::timestamptz, false; return; end if;

  -- A reservation is charged before dispatch and is never refunded, even
  -- if the RPC reply, provider response, or later balance write is lost.
  insert into mintea_plaid_balance.service_usage as usage (month_start, requests)
    values (billing_month, 1)
    on conflict (month_start) do update set requests = usage.requests + 1;
  insert into mintea_plaid_balance.household_usage as usage (month_start, household_id, requests)
    values (billing_month, p_household_id, 1)
    on conflict (month_start, household_id) do update set requests = usage.requests + 1;
  return query select claim, dispatch_deadline, false;
end;
$$;

revoke all on function public.begin_plaid_balance_observation(uuid, uuid, boolean),
  public.claim_plaid_production_balance(uuid, uuid) from public, anon, authenticated;
grant execute on function public.begin_plaid_balance_observation(uuid, uuid, boolean),
  public.claim_plaid_production_balance(uuid, uuid) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227070000', revision = null
    where singleton and contract = '20261227054000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
