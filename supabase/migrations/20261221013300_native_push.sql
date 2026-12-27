-- The native outbox consumes the current inbox source. Email uses its existing outbox.
-- An empty project allowlist keeps registration and delivery disabled after migration.
create table public.native_push_projects (
  id uuid primary key,
  enabled boolean not null default false
);

create table public.native_push_devices (
  id uuid primary key,
  installation_id uuid not null,
  project_id uuid not null references public.native_push_projects on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  household_id uuid not null references public.households on delete cascade,
  session_id uuid not null,
  revocation_hash bytea not null,
  token text unique,
  enabled_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (token is null or (enabled_at is not null and revoked_at is null))
);

create index native_push_devices_user_idx on public.native_push_devices (user_id, household_id);
create index native_push_devices_installation_idx on public.native_push_devices (installation_id);

create table public.native_push_deliveries (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.native_push_devices on delete cascade,
  installation_id uuid not null,
  notification_id uuid not null references public.notifications on delete cascade,
  notification_version integer not null,
  status text not null default 'pending'
    check (status in ('pending', 'handoff', 'ticketed', 'delivered', 'suppressed')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  available_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ticket_id text,
  unique (installation_id, notification_id, notification_version)
);
create index native_push_deliveries_status_idx on public.native_push_deliveries (status, available_at);
create index native_push_deliveries_device_idx on public.native_push_deliveries (device_id);
create index native_push_deliveries_source_idx on public.native_push_deliveries (notification_id);

alter table public.native_push_projects enable row level security;
alter table public.native_push_devices enable row level security;
alter table public.native_push_deliveries enable row level security;

create policy financial_mfa_gate on public.native_push_projects as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.native_push_devices as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.native_push_deliveries as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));

revoke all on public.native_push_projects, public.native_push_devices, public.native_push_deliveries
  from public, anon, authenticated;

create function public.native_push_session_current(p_user_id uuid, p_household_id uuid, p_session_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from auth.sessions session
    join public.profiles profile on profile.id = session.user_id and profile.household_id = p_household_id
    join public.household_members member on member.user_id = profile.id and member.household_id = p_household_id
    where session.id = p_session_id and session.user_id = p_user_id
      and coalesce((to_jsonb(session)->>'not_after')::timestamptz > statement_timestamp(), true)
      and public.financial_mfa_authorized_for_session(p_user_id, session.id, session.aal::text)
  );
$$;

create function public.native_push_device_current(device public.native_push_devices)
returns boolean language sql stable set search_path = '' as $$
  select device.revoked_at is null and device.token is not null and device.expires_at > statement_timestamp()
    and exists (select 1 from public.native_push_projects project where project.id = device.project_id and project.enabled)
    and public.native_push_session_current(device.user_id, device.household_id, device.session_id);
$$;

create function public.native_push_request_session()
returns uuid language sql stable set search_path = '' as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid;
$$;

-- Reserve before requesting the OS permission or contacting Expo, so a later
-- sign-out or disable can invalidate an unfinished opt-in.
create function public.reserve_native_push_device(
  p_id uuid, p_installation_id uuid, p_project_id uuid, p_proof text
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  current_session uuid := public.native_push_request_session();
  current_household uuid;
begin
  if viewer is null or current_session is null or not public.financial_mfa_authorized()
    or p_id is null or p_installation_id is null or p_proof is null or p_proof !~ '^[a-f0-9]{64}$'
    or not exists (select 1 from public.native_push_projects project where project.id = p_project_id and project.enabled)
  then return false; end if;

  select profile.household_id into current_household from public.profiles profile where profile.id = viewer;
  if not public.native_push_session_current(viewer, current_household, current_session) then return false; end if;

  insert into public.native_push_devices (
    id, installation_id, project_id, user_id, household_id, session_id, revocation_hash, expires_at
  ) values (
    p_id, p_installation_id, p_project_id, viewer, current_household, current_session,
    sha256(convert_to(p_proof, 'UTF8')), statement_timestamp() + interval '15 minutes'
  ) on conflict (id) do nothing;
  return found;
end;
$$;

create function public.activate_native_push_device(p_id uuid, p_token text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  binding public.native_push_devices;
begin
  if p_token is null or length(p_token) > 200 or p_token !~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$'
    or not public.financial_mfa_authorized() then return false; end if;

  select device.* into binding from public.native_push_devices device
  where device.id = p_id and device.user_id = auth.uid()
    and device.session_id = public.native_push_request_session();
  if not found then return false; end if;

  -- Serialize replacements for both the physical installation and provider
  -- token, including opt-in from a different account on the same device.
  perform pg_advisory_xact_lock(151940, hashtext(binding.installation_id::text));
  perform pg_advisory_xact_lock(151941, hashtext(p_token));

  select device.* into binding from public.native_push_devices device where device.id = p_id for update;
  if not found or binding.revoked_at is not null or binding.enabled_at is not null
    or binding.expires_at <= statement_timestamp()
    or not public.native_push_session_current(binding.user_id, binding.household_id, binding.session_id)
    or not exists (select 1 from public.native_push_projects project where project.id = binding.project_id and project.enabled)
  then return false; end if;

  update public.native_push_devices device set revoked_at = statement_timestamp(), token = null
  where device.id <> binding.id and device.revoked_at is null
    and (device.installation_id = binding.installation_id or device.token = p_token);
  update public.native_push_devices set token = p_token, enabled_at = statement_timestamp(),
    expires_at = statement_timestamp() + interval '14 days' where id = p_id;
  return true;
end;
$$;

-- Possession permits revocation of an existing binding after sign-out or
-- session loss. Missing IDs and wrong proofs return the same empty response.
create function public.revoke_native_push_device(p_id uuid, p_proof text)
returns void language sql security definer set search_path = '' as $$
  update public.native_push_devices set token = null, revoked_at = statement_timestamp()
  where id = p_id and revoked_at is null and length(p_proof) = 64
    and revocation_hash = sha256(convert_to(p_proof, 'UTF8'));
$$;

create function public.renew_native_push_device(p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.financial_mfa_authorized() then return false; end if;
  update public.native_push_devices device set expires_at = statement_timestamp() + interval '14 days'
  where device.id = p_id and device.user_id = auth.uid() and device.session_id = public.native_push_request_session()
    and public.native_push_device_current(device);
  return found;
end;
$$;

create function public.native_push_source_status(
  p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean
)
returns text language sql stable set search_path = '' as $$
  select coalesce((
    select case
      when not p_for_delivery or (pref.quiet_hours_start is null and pref.quiet_hours_end is null) then 'ready'
      when pref.quiet_hours_start is null or pref.quiet_hours_end is null or zone.name is null then 'quiet'
      when pref.quiet_hours_start < pref.quiet_hours_end then
        case when local.time >= pref.quiet_hours_start and local.time < pref.quiet_hours_end then 'quiet' else 'ready' end
      else case when local.time >= pref.quiet_hours_start or local.time < pref.quiet_hours_end then 'quiet' else 'ready' end
    end
    from public.notifications notice
    join public.households household on household.id = notice.household_id
    left join public.notification_preferences pref on pref.user_id = p_user_id and pref.notification_kind = notice.notification_kind
    left join public.notification_states state on state.user_id = p_user_id
      and state.household_id = notice.household_id and state.notification_key = notice.notification_key
    left join pg_catalog.pg_timezone_names zone on zone.name = pref.timezone
    cross join lateral (select (statement_timestamp() at time zone zone.name)::time as time) local
    where notice.id = p_notification_id and notice.version = p_version and notice.resolved_at is null
      and notice.recipient_user_id = p_user_id and notice.household_id = p_household_id
      and coalesce(pref.in_app_enabled, notice.notification_kind <> 'weekly-review')
      and state.read_at is null and state.dismissed_at is null
      and (state.dismissed_until is null or state.dismissed_until <= statement_timestamp())
      and case notice.notification_kind
        when 'family-membership' then true
        when 'weekly-review' then exists (
          select 1 from public.weekly_review_reminder_window(household.timezone, statement_timestamp()) bounds
          where bounds.available and notice.weekly_review_week = bounds.week_start
        )
        when 'budget' then notice.budget_month = date_trunc('month', statement_timestamp() at time zone household.timezone)::date
          and notice.budget_account_ids <@ array(
            select account.id from public.accounts account where account.household_id = household.id
              and account.deleted_at is null and (account.visibility = 'family' or account.owner_user_id = p_user_id)
          )
        when 'connection-health' then exists (
          select 1 from public.plaid_items item where item.household_id = household.id and item.owner_user_id = p_user_id
            and item.disconnect_requested_at is null
            and case notice.notification_key
              when 'condition:connection-reconnect' then item.status <> 'good'
                or item.consent_expires_at < statement_timestamp() + interval '360 hours'
              when 'condition:connection-stale' then item.status = 'good'
                and (item.consent_expires_at is null or item.consent_expires_at >= statement_timestamp() + interval '360 hours')
                and item.last_synced_at <= statement_timestamp() - interval '120 hours'
              else false
            end
        )
        else false
      end
  ), 'suppressed');
$$;

create function public.open_native_push_delivery(p_id uuid, p_device_id uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case when notice.notification_kind = 'weekly-review' then 'review' else 'alerts' end
  from public.native_push_deliveries delivery
  join public.native_push_devices device on device.id = delivery.device_id
  join public.notifications notice on notice.id = delivery.notification_id
  where delivery.id = p_id and device.id = p_device_id
    and delivery.status in ('handoff', 'ticketed', 'delivered') and delivery.expires_at > statement_timestamp()
    and device.user_id = auth.uid() and device.session_id = public.native_push_request_session()
    and public.financial_mfa_authorized() and public.native_push_device_current(device)
    and public.native_push_source_status(notice.id, delivery.notification_version, device.user_id, device.household_id, false) = 'ready';
$$;

create function public.native_push_recipients(p_after uuid, p_limit integer)
returns table (user_id uuid, household_id uuid)
language sql stable security definer set search_path = '' as $$
  select distinct device.user_id, device.household_id
  from public.native_push_devices device
  where (p_after is null or device.user_id > p_after) and public.native_push_device_current(device)
  order by device.user_id
  limit least(10, greatest(1, coalesce(p_limit, 5)));
$$;

create function public.enqueue_native_push_deliveries(p_user_id uuid, p_household_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  added integer;
begin
  insert into public.native_push_deliveries (device_id, installation_id, notification_id, notification_version, expires_at)
  select device.id, device.installation_id, notice.id, notice.version, notice.occurred_at + interval '48 hours'
  from public.native_push_devices device
  join public.notifications notice on notice.recipient_user_id = device.user_id and notice.household_id = device.household_id
  where device.user_id = p_user_id and device.household_id = p_household_id and public.native_push_device_current(device)
    and notice.occurred_at >= device.enabled_at and notice.occurred_at > statement_timestamp() - interval '48 hours'
    and public.native_push_source_status(notice.id, notice.version, p_user_id, p_household_id, true) <> 'suppressed'
    and not exists (select 1 from public.native_push_deliveries prior where prior.installation_id = device.installation_id
      and prior.notification_id = notice.id and prior.notification_version = notice.version)
  order by notice.occurred_at, device.id, notice.id limit 25
  on conflict (installation_id, notification_id, notification_version) do nothing;
  get diagnostics added = row_count;
  return added;
end;
$$;

-- Claim and recheck in one transaction. Once handoff starts the row is never
-- reclaimed after an ambiguous timeout or crash. Only explicit rejection retries.
create function public.begin_native_push_handoff(p_user_id uuid, p_household_id uuid)
returns table (id uuid, token text, attempt integer)
language plpgsql security definer set search_path = '' as $$
declare
  candidate record;
  eligibility text;
begin
  for candidate in
    select delivery.id, delivery.attempts, delivery.notification_id, delivery.notification_version,
      device as binding
    from public.native_push_deliveries delivery join public.native_push_devices device on device.id = delivery.device_id
    where device.user_id = p_user_id and device.household_id = p_household_id and delivery.status = 'pending'
      and delivery.available_at <= statement_timestamp() and delivery.expires_at > statement_timestamp()
    order by delivery.available_at, delivery.id limit 25 for update of delivery, device skip locked
  loop
    eligibility := case when public.native_push_device_current(candidate.binding) then
      public.native_push_source_status(candidate.notification_id, candidate.notification_version, p_user_id, p_household_id, true)
      else 'suppressed' end;
    if eligibility = 'ready' then
      update public.native_push_deliveries delivery set status = 'handoff', attempts = delivery.attempts + 1
      where delivery.id = candidate.id returning delivery.id, delivery.attempts into id, attempt;
      token := (candidate.binding).token;
      return next;
      return;
    elsif eligibility = 'quiet' then
      update public.native_push_deliveries delivery set available_at = statement_timestamp() + interval '15 minutes'
        where delivery.id = candidate.id;
    else
      update public.native_push_deliveries delivery set status = 'suppressed' where delivery.id = candidate.id;
    end if;
  end loop;
end;
$$;

create function public.finish_native_push_handoff(p_id uuid, p_attempt integer, p_outcome text, p_ticket_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  binding_id uuid;
begin
  update public.native_push_deliveries delivery set
    status = case
      when p_outcome = 'ticketed' and p_ticket_id ~ '^[A-Za-z0-9_-]{1,128}$' then 'ticketed'
      when p_outcome = 'retry' and p_attempt < 3 then 'pending'
      else 'suppressed' end,
    available_at = statement_timestamp() + case when p_outcome = 'ticketed' then interval '15 minutes'
      else interval '2 minutes' * p_attempt end,
    ticket_id = case when p_outcome = 'ticketed' and p_ticket_id ~ '^[A-Za-z0-9_-]{1,128}$' then p_ticket_id end
  where delivery.id = p_id and delivery.status = 'handoff' and delivery.attempts = p_attempt
  returning delivery.device_id into binding_id;

  if found and p_outcome = 'unregistered' then
    update public.native_push_devices set token = null, revoked_at = statement_timestamp()
    where id = binding_id and revoked_at is null;
  end if;
end;
$$;

create function public.native_push_receipts(p_limit integer)
returns table (id uuid, ticket_id text) language sql stable security definer set search_path = '' as $$
  select delivery.id, delivery.ticket_id from public.native_push_deliveries delivery
  where delivery.status = 'ticketed' and delivery.ticket_id is not null
    and delivery.available_at <= statement_timestamp() and delivery.expires_at > statement_timestamp()
  order by delivery.available_at, delivery.id limit least(50, greatest(1, coalesce(p_limit, 25)));
$$;

create function public.finish_native_push_receipt(p_id uuid, p_ticket_id text, p_outcome text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  binding_id uuid;
begin
  update public.native_push_deliveries delivery set
    status = case p_outcome when 'delivered' then 'delivered' when 'pending' then 'ticketed' else 'suppressed' end,
    available_at = statement_timestamp() + interval '30 minutes',
    ticket_id = case when p_outcome = 'pending' then delivery.ticket_id end
  where delivery.id = p_id and delivery.status = 'ticketed' and delivery.ticket_id = p_ticket_id
  returning delivery.device_id into binding_id;

  if found and p_outcome = 'unregistered' then
    update public.native_push_devices set token = null, revoked_at = statement_timestamp()
    where id = binding_id and revoked_at is null;
  end if;
end;
$$;

create function public.prune_native_push()
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.native_push_devices set token = null, revoked_at = statement_timestamp()
  where id in (
    select device.id from public.native_push_devices device
    where device.revoked_at is null and (
      device.expires_at <= statement_timestamp() or
      not public.native_push_session_current(device.user_id, device.household_id, device.session_id)
    )
    order by device.expires_at limit 200 for update skip locked
  );
  delete from public.native_push_deliveries where id in (
    select id from public.native_push_deliveries
    where expires_at < statement_timestamp() order by expires_at limit 200 for update skip locked
  );
  delete from public.native_push_devices where id in (
    select device.id from public.native_push_devices device
    where device.revoked_at < statement_timestamp() - interval '2 days'
      and not exists (select 1 from public.native_push_deliveries delivery where delivery.device_id = device.id)
    order by device.revoked_at limit 200 for update skip locked
  );
end;
$$;

revoke all on function public.native_push_session_current(uuid, uuid, uuid),
  public.native_push_device_current(public.native_push_devices), public.native_push_request_session(),
  public.reserve_native_push_device(uuid, uuid, uuid, text), public.activate_native_push_device(uuid, text),
  public.revoke_native_push_device(uuid, text), public.renew_native_push_device(uuid),
  public.native_push_source_status(uuid, integer, uuid, uuid, boolean),
  public.open_native_push_delivery(uuid, uuid), public.native_push_recipients(uuid, integer),
  public.enqueue_native_push_deliveries(uuid, uuid), public.begin_native_push_handoff(uuid, uuid),
  public.finish_native_push_handoff(uuid, integer, text, text), public.native_push_receipts(integer),
  public.finish_native_push_receipt(uuid, text, text), public.prune_native_push()
  from public, anon, authenticated;

grant execute on function public.reserve_native_push_device(uuid, uuid, uuid, text),
  public.activate_native_push_device(uuid, text), public.renew_native_push_device(uuid),
  public.open_native_push_delivery(uuid, uuid) to authenticated;
grant execute on function public.revoke_native_push_device(uuid, text) to anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.native_push_recipients(uuid, integer),
      public.enqueue_native_push_deliveries(uuid, uuid), public.begin_native_push_handoff(uuid, uuid),
      public.finish_native_push_handoff(uuid, integer, text, text), public.native_push_receipts(integer),
      public.finish_native_push_receipt(uuid, text, text), public.prune_native_push() to service_role;
  end if;
end;
$$;
