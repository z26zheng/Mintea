-- The legacy timestamp is a UI projection. Under this contract only a
-- reviewed, current receipt authorizes recurring disclosure to RentCast.
create table mintea_property_estimates.monthly_consents (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  membership_token uuid not null,
  account_id uuid not null references public.property_details(account_id) on delete cascade,
  disclosure_version text not null,
  reviewed_revision timestamptz not null check (isfinite(reviewed_revision)),
  granted_at timestamptz not null,
  withdrawn_at timestamptz,
  check (withdrawn_at is null or withdrawn_at >= granted_at)
);

create unique index monthly_estimate_one_open_consent
  on mintea_property_estimates.monthly_consents (account_id) where withdrawn_at is null;
create index monthly_estimate_consents_account on mintea_property_estimates.monthly_consents(account_id);
create index monthly_estimate_consents_household on mintea_property_estimates.monthly_consents(household_id);
create index monthly_estimate_consents_owner on mintea_property_estimates.monthly_consents(owner_id);

alter table mintea_property_estimates.monthly_consents enable row level security;
revoke all on mintea_property_estimates.monthly_consents from public, anon, authenticated, service_role;

-- Keep each published text and its scope alongside its version. The first
-- version authorizes only monthly U.S. estimates for one saved property.
create function mintea_property_estimates.monthly_disclosure()
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'version', 'rentcast-monthly-us-2026-12-28-v1',
    'purpose', 'monthly-property-estimates',
    'provider', 'RentCast',
    'market', 'US',
    'channel', 'property-value',
    'text', 'Allow monthly estimates for this property. Mintea sends the saved address and any saved property type, bedroom count, bathroom count and square footage to RentCast to update your estimated value. RentCast receives these details. You can stop future monthly sharing in the property settings or by saving a manual value. Details already sent and saved estimates remain subject to their applicable retention terms.'
  )
$$;

create function mintea_property_estimates.active_monthly_consent(p_account_id uuid)
returns uuid language sql stable set search_path = '' as $$
  select consent.id
  from mintea_property_estimates.monthly_consents consent
  join public.accounts account on account.id = consent.account_id and account.owner_user_id = consent.owner_id
    and account.household_id = consent.household_id
  join public.profiles profile on profile.id = consent.owner_id and profile.household_id = consent.household_id
  join public.household_members member on member.user_id = consent.owner_id and member.household_id = consent.household_id
    and member.membership_token = consent.membership_token
  where consent.account_id = p_account_id and consent.withdrawn_at is null
    and consent.disclosure_version = mintea_property_estimates.monthly_disclosure()->>'version'
    and member.role in ('owner','member') and account.type = 'real_estate'
    and account.is_manual and account.is_asset and account.currency = 'USD'
    and account.deleted_at is null and account.merged_into_account_id is null and account.plaid_item_id is null
    and not exists (select 1 from public.account_deletion_requests request where request.user_id = consent.owner_id
      or (request.household_id = consent.household_id and request.outcome = 'household-deleted'
        and request.database_completed_at is null))
$$;

-- Existing timestamps do not establish which terms the owner reviewed.
update public.property_details set rentcast_consent_at = null where rentcast_consent_at is not null;

create function mintea_property_estimates.project_monthly_consent()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if (old.rentcast_consent_at is not null and new.rentcast_consent_at is null)
      or row(new.address_line, new.city, new.state, new.postal_code, new.property_type, new.bedrooms,
        new.bathrooms, new.square_footage, new.household_id)
        is distinct from row(old.address_line, old.city, old.state, old.postal_code, old.property_type, old.bedrooms,
          old.bathrooms, old.square_footage, old.household_id) then
      -- Preserve the legacy disable and manual-value paths, and retire the
      -- grant if any field in the approved provider payload changes.
      update mintea_property_estimates.monthly_consents set withdrawn_at = clock_timestamp()
        where account_id = old.account_id and withdrawn_at is null;
      new.rentcast_consent_at := null;
    end if;
  end if;
  if new.rentcast_consent_at is not null then
    select consent.granted_at into new.rentcast_consent_at from mintea_property_estimates.monthly_consents consent
      where consent.id = mintea_property_estimates.active_monthly_consent(new.account_id);
  end if;
  if tg_op = 'UPDATE' and new.rentcast_consent_at is distinct from old.rentcast_consent_at then
    -- This trigger runs after property_details_updated_at. Retiring a grant
    -- also retires any estimate already authorized for the prior revision.
    new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  end if;
  return new;
end;
$$;

create trigger rentcast_project_monthly_consent
before insert or update of rentcast_consent_at, address_line, city, state, postal_code,
  property_type, bedrooms, bathrooms, square_footage, household_id on public.property_details
for each row execute function mintea_property_estimates.project_monthly_consent();

create function mintea_property_estimates.lock_monthly_consent_scope(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_account_id uuid
)
returns table (membership_token uuid, updated_at timestamptz)
language plpgsql set search_path = '' as $$
declare
  target public.accounts%rowtype;
  member_token uuid;
  session_expires_at timestamptz;
  current_revision timestamptz;
begin
  perform 1 from auth.users where id = p_owner_id for key share;
  if not found then return; end if;
  select member.membership_token into member_token
    from public.profiles profile join public.household_members member
      on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = p_owner_id and profile.household_id = p_household_id and member.role in ('owner','member')
    for share of profile, member;
  if not found or member_token is null then return; end if;

  select (to_jsonb(session)->>'not_after')::timestamptz into session_expires_at
    from auth.sessions session where session.id = p_session_id and session.user_id = p_owner_id
    and p_aal in ('aal1','aal2') and (p_aal <> 'aal2' or session.aal::text = 'aal2') for share;
  if not found or session_expires_at <= clock_timestamp()
    or public.financial_mfa_authorized_for_session(p_owner_id, p_session_id, p_aal) is not true
    or exists (select 1 from public.account_deletion_requests request where request.user_id = p_owner_id
      or (request.household_id = p_household_id and request.outcome = 'household-deleted'
        and request.database_completed_at is null)) then return; end if;

  target := public.lock_owned_property(p_household_id, p_account_id, p_owner_id);
  if target.currency <> 'USD' or target.merged_into_account_id is not null then return; end if;

  select details.updated_at into current_revision from public.property_details details
    where details.account_id = target.id and details.household_id = target.household_id for update;
  if not found or session_expires_at <= clock_timestamp() then return; end if;
  return query select member_token, current_revision;
end;
$$;

create function public.read_rentcast_monthly_consent(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_account_id uuid
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  scope record;
begin
  select * into scope from mintea_property_estimates.lock_monthly_consent_scope(
    p_owner_id, p_household_id, p_session_id, p_aal, p_account_id);
  if not found then return jsonb_build_object('status', 'scope_changed'); end if;
  return jsonb_build_object('status', 'current', 'revision', scope.updated_at,
    'activeGrantId', mintea_property_estimates.active_monthly_consent(p_account_id),
    'disclosure', mintea_property_estimates.monthly_disclosure());
end;
$$;

create function public.change_rentcast_monthly_consent(
  p_owner_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_account_id uuid,
  p_decision text, p_disclosure_version text, p_expected_updated_at timestamptz, p_reference uuid
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  receipt mintea_property_estimates.monthly_consents%rowtype;
  moment timestamptz;
  active_id uuid;
  current_version text := mintea_property_estimates.monthly_disclosure()->>'version';
  changed_revision timestamptz;
begin
  if p_reference is null or p_decision is null or p_decision not in ('grant','withdraw')
    or (p_decision = 'grant' and (p_expected_updated_at is null or not isfinite(p_expected_updated_at)
      or p_disclosure_version is null))
    or (p_decision = 'withdraw' and (p_disclosure_version is not null or p_expected_updated_at is not null)) then
    return jsonb_build_object('status', 'scope_changed');
  end if;

  select * into scope from mintea_property_estimates.lock_monthly_consent_scope(
    p_owner_id, p_household_id, p_session_id, p_aal, p_account_id);
  if not found then return jsonb_build_object('status', 'scope_changed'); end if;
  active_id := mintea_property_estimates.active_monthly_consent(p_account_id);

  select * into receipt from mintea_property_estimates.monthly_consents where id = p_reference;
  if found then
    if receipt.account_id <> p_account_id or receipt.owner_id <> p_owner_id or receipt.household_id <> p_household_id
      or receipt.membership_token <> scope.membership_token then
      return jsonb_build_object('status', 'scope_changed');
    end if;
    if p_decision = 'grant' then
      if receipt.disclosure_version <> p_disclosure_version or receipt.reviewed_revision <> p_expected_updated_at then
        return jsonb_build_object('status', 'scope_changed');
      end if;
      -- Exact replay is a status check. A revoked or superseded request
      -- cannot renew itself, even if the property has been reauthorized.
      return jsonb_build_object('status', case when active_id = receipt.id then 'granted'
        else 'withdrawn' end, 'grantId', receipt.id, 'revision', scope.updated_at);
    end if;
    if receipt.withdrawn_at is not null then
      return jsonb_build_object('status', 'withdrawn', 'grantId', receipt.id, 'revision', scope.updated_at);
    end if;
    update mintea_property_estimates.monthly_consents set withdrawn_at = clock_timestamp() where id = receipt.id;
    update public.property_details set rentcast_consent_at = null where account_id = p_account_id
      returning updated_at into changed_revision;
    return jsonb_build_object('status', 'withdrawn', 'grantId', receipt.id, 'revision', changed_revision);
  end if;

  if p_decision <> 'grant' or p_disclosure_version is distinct from current_version
    or p_expected_updated_at is distinct from scope.updated_at or active_id is not null then
    return jsonb_build_object('status', 'scope_changed');
  end if;
  if not exists (select 1 from public.property_details details where details.account_id = p_account_id
    and nullif(btrim(details.address_line), '') is not null and details.city is not null
    and details.state is not null and details.postal_code is not null) then
    return jsonb_build_object('status', 'scope_changed');
  end if;

  moment := clock_timestamp();
  update mintea_property_estimates.monthly_consents set withdrawn_at = moment
    where account_id = p_account_id and withdrawn_at is null;
  insert into mintea_property_estimates.monthly_consents (
    id, owner_id, household_id, membership_token, account_id, disclosure_version, reviewed_revision, granted_at
  ) values (
    p_reference, p_owner_id, p_household_id, scope.membership_token, p_account_id, current_version, scope.updated_at, moment
  );
  update public.property_details set rentcast_consent_at = moment where account_id = p_account_id
    returning updated_at into changed_revision;
  return jsonb_build_object('status', 'granted', 'grantId', p_reference, 'revision', changed_revision);
exception when unique_violation then
  return jsonb_build_object('status', 'scope_changed');
end;
$$;

revoke all on function mintea_property_estimates.monthly_disclosure(),
  mintea_property_estimates.active_monthly_consent(uuid),
  mintea_property_estimates.project_monthly_consent(),
  mintea_property_estimates.lock_monthly_consent_scope(uuid,uuid,uuid,text,uuid),
  public.read_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid),
  public.change_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid,text,text,timestamptz,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid),
  public.change_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid,text,text,timestamptz,uuid) to service_role;

create or replace function public.claim_rentcast_estimate(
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
          and mintea_property_estimates.active_monthly_consent(p_account_id) is not null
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
    where pending.account_id = p_account_id and pending.expires_at > claimed_at) then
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
    -- Keep the dispatch and readback window across revisions, including
    -- when recording a provider error advances the property revision.
    insert into mintea_property_estimates.active_property_requests (account_id, expires_at)
      values (p_account_id, dispatch_deadline + interval '30 seconds')
      on conflict (account_id) do update set expires_at = excluded.expires_at;
  end if;
  return query select 'granted', dispatch_deadline;
end;
$$;

create or replace function public.save_rentcast_property_value(
  p_household_id uuid, p_account_id uuid, p_owner_id uuid, p_expected_updated_at timestamptz,
  p_value_cents bigint, p_low_cents bigint, p_high_cents bigint, p_monthly boolean, p_bulk boolean
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_expected_updated_at is null or p_monthly is null or p_bulk is null then
    raise exception 'The valuation is missing its review details' using errcode = '22023';
  end if;
  if p_bulk then
    perform public.lock_owned_property(p_household_id, p_account_id, p_owner_id);
    if not p_monthly or mintea_property_estimates.active_monthly_consent(p_account_id) is null then
      raise exception 'The property changed while you were editing. Reload it before saving.' using errcode = '40001';
    end if;
  end if;
  perform public.record_property_valuation(p_household_id, p_account_id, p_owner_id, p_expected_updated_at,
    p_value_cents, 'rentcast', p_low_cents, p_high_cents, p_monthly, p_bulk);
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228074000', revision = null
    where singleton and contract = '20261228073000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
