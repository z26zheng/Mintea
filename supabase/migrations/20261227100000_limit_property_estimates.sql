-- Budget only third-party estimates. Manual amounts, saved estimates and
-- cleanup use their existing paths when the budget is disabled or exhausted.
create schema mintea_property_estimates;
revoke all on schema mintea_property_estimates from public, anon, authenticated, service_role;

create table mintea_property_estimates.policy (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  household_monthly_limit integer check (household_monthly_limit > 0),
  service_monthly_limit integer check (service_monthly_limit > 0),
  check (household_monthly_limit <= service_monthly_limit)
);
insert into mintea_property_estimates.policy default values;

create table mintea_property_estimates.service_usage (
  month_start date primary key,
  requests integer not null check (requests > 0)
);

create table mintea_property_estimates.household_usage (
  month_start date not null,
  household_id uuid not null,
  requests integer not null check (requests > 0),
  primary key (month_start, household_id)
);

create table mintea_property_estimates.active_property_requests (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  property_revision timestamptz not null,
  expires_at timestamptz not null
);

revoke all on all tables in schema mintea_property_estimates from public, anon, authenticated, service_role;
alter table mintea_property_estimates.policy enable row level security;
alter table mintea_property_estimates.service_usage enable row level security;
alter table mintea_property_estimates.household_usage enable row level security;
alter table mintea_property_estimates.active_property_requests enable row level security;

create function public.claim_rentcast_estimate(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_mode text,
  p_account_id uuid, p_expected_updated_at timestamptz
)
returns table (status text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  limits mintea_property_estimates.policy%rowtype;
  session_expires_at timestamptz;
  claimed_at timestamptz;
  billing_month date;
  dispatch_deadline timestamptz;
begin
  if p_mode is null or p_mode not in ('preview', 'single', 'bulk')
    or (p_mode = 'preview' and (p_account_id is not null or p_expected_updated_at is not null))
    or (p_mode <> 'preview' and (p_account_id is null or p_expected_updated_at is null or not isfinite(p_expected_updated_at))) then
    return query select 'scope_changed', null::timestamptz;
    return;
  end if;

  perform 1 from auth.users where id = p_owner_id for key share;
  if not found then return query select 'scope_changed', null::timestamptz; return; end if;
  perform 1 from public.profiles profile join public.household_members member
    on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = p_owner_id and profile.household_id = p_household_id and member.role in ('owner', 'member')
    for share of profile, member;
  if not found then return query select 'scope_changed', null::timestamptz; return; end if;
  select (to_jsonb(session)->>'not_after')::timestamptz into session_expires_at
    from auth.sessions session where session.id = p_session_id and session.user_id = p_owner_id
    and p_aal in ('aal1', 'aal2') and (p_aal <> 'aal2' or session.aal::text = 'aal2')
    for share;
  if not found or session_expires_at <= clock_timestamp()
    or public.financial_mfa_authorized_for_session(p_owner_id, p_session_id, p_aal) is not true
    or exists (select 1 from public.account_deletion_requests request where request.user_id = p_owner_id
      or (request.household_id = p_household_id and request.outcome = 'household-deleted'
        and request.database_completed_at is null)) then
    return query select 'scope_changed', null::timestamptz;
    return;
  end if;

  if p_mode <> 'preview' then
    perform 1 from public.accounts account join public.property_details details
      on details.account_id = account.id and details.household_id = account.household_id
      where account.id = p_account_id and account.household_id = p_household_id and account.owner_user_id = p_owner_id
        and account.type = 'real_estate' and account.currency = 'USD' and account.is_manual and account.is_asset
        and account.deleted_at is null and account.merged_into_account_id is null and account.plaid_item_id is null
        and details.updated_at = p_expected_updated_at
        and (p_mode = 'single' or (details.rentcast_consent_at is not null
          and (details.last_valued_at is null or details.last_valued_at <= clock_timestamp() - interval '600 hours')))
      for share of account, details;
    if not found then return query select 'scope_changed', null::timestamptz; return; end if;
  end if;

  -- Serialize all dispatch reservations and limit changes. The lock ends
  -- with this RPC before the worker opens a provider connection.
  select * into limits from mintea_property_estimates.policy
    where singleton and enabled and household_monthly_limit is not null and service_monthly_limit is not null
    for update;
  if not found then return query select 'paused', null::timestamptz; return; end if;

  -- The locked session cannot be changed, but time can pass while this
  -- claim waits for the property or policy lock.
  claimed_at := clock_timestamp();
  if session_expires_at <= claimed_at then return query select 'scope_changed', null::timestamptz; return; end if;
  if p_mode <> 'preview' and exists (select 1 from mintea_property_estimates.active_property_requests pending
    where pending.account_id = p_account_id and pending.property_revision = p_expected_updated_at
      and pending.expires_at > claimed_at) then
    return query select 'in_progress', null::timestamptz;
    return;
  end if;
  billing_month := date_trunc('month', claimed_at at time zone 'UTC')::date;
  dispatch_deadline := least(claimed_at + interval '30 seconds', session_expires_at,
    (billing_month + interval '1 month' - interval '30 seconds') at time zone 'UTC');
  if dispatch_deadline <= claimed_at
    or exists (select 1 from mintea_property_estimates.service_usage
      where month_start = billing_month and requests >= limits.service_monthly_limit)
    or exists (select 1 from mintea_property_estimates.household_usage
      where month_start = billing_month and household_id = p_household_id and requests >= limits.household_monthly_limit) then
    return query select 'limited', null::timestamptz;
    return;
  end if;

  -- Count attempts even when the original claim, provider response, or
  -- completed estimate write is lost. No provider or address data is stored.
  insert into mintea_property_estimates.service_usage as usage (month_start, requests)
    values (billing_month, 1)
    on conflict (month_start) do update set requests = usage.requests + 1;
  insert into mintea_property_estimates.household_usage as usage (month_start, household_id, requests)
    values (billing_month, p_household_id, 1)
    on conflict (month_start, household_id) do update set requests = usage.requests + 1;
  if p_mode <> 'preview' then
    -- Include the outbound deadline and the brief provider/readback window.
    -- A new property revision may be reviewed independently. The provider
    -- result is still saved only against the revision that authorized it.
    insert into mintea_property_estimates.active_property_requests (account_id, property_revision, expires_at)
      values (p_account_id, p_expected_updated_at, dispatch_deadline + interval '30 seconds')
      on conflict (account_id) do update
      set property_revision = excluded.property_revision, expires_at = excluded.expires_at;
  end if;
  return query select 'granted', dispatch_deadline;
end;
$$;

revoke all on function public.claim_rentcast_estimate(uuid, uuid, uuid, text, text, uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_rentcast_estimate(uuid, uuid, uuid, text, text, uuid, timestamptz)
  to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227100000', revision = null
    where singleton and contract = '20261227090000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
