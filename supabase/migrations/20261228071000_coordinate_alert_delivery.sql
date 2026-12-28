-- A setup still in progress and a balance-only limitation are not sign-in
-- failures. Transaction access can still expire on either kind of Item.
-- An explicit expiry wins over a delayed pending-expiration webhook.
create or replace function public.notification_connection_conditions(
  p_household_id uuid, p_user_id uuid, p_as_of timestamptz
)
returns table (reconnect boolean, critical boolean, stale boolean)
language sql stable security definer set search_path = '' as $$
  with items as (
    select status, consent_expires_at, last_synced_at,
      status = 'good' or (status = 'error' and
        coalesce(error_code in ('INITIAL_SETUP_PENDING','BALANCE_REFRESH_UNSUPPORTED'), false)) as check_consent,
      error_code in ('ITEM_NOT_SUPPORTED','INSTITUTION_NO_LONGER_SUPPORTED','SETUP_ACCOUNTS_UNSUPPORTED') as unsupported
    from public.plaid_items item
    where item.household_id = p_household_id and item.owner_user_id = p_user_id
      and item.disconnect_requested_at is null and exists (
        select 1 from public.household_members m where m.household_id = p_household_id and m.user_id = p_user_id
      )
  )
  select coalesce(bool_or(not check_consent or consent_expires_at <= p_as_of + interval '336 hours'), false),
    coalesce(bool_or(consent_expires_at <= p_as_of or (not check_consent and
      (status <> 'pending_expiration' or unsupported))), false),
    coalesce(bool_or(status = 'good'
      and (consent_expires_at is null or consent_expires_at > p_as_of + interval '336 hours')
      and last_synced_at <= p_as_of - interval '120 hours'), false)
  from items;
$$;

-- The optional read marker tells a live Inbox which severity the reader
-- saw before the next evaluation. It carries no Item or institution data.
alter table public.notification_states add column connection_read_severity text,
  add constraint notification_connection_read_shape check (connection_read_severity is null or
    (notification_key = 'condition:connection-reconnect' and read_at is not null
      and connection_read_severity in ('warning','critical')));

-- Older clients can still clear a read or snooze the card. Never copy a
-- severity from an earlier read to their new interaction.
create function mintea_mail.bind_connection_read()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.read_at is null or new.notification_key <> 'condition:connection-reconnect'
    or current_user::regrole::oid <> (select relowner from pg_catalog.pg_class where oid = tg_relid) then
    new.connection_read_severity := null;
  end if;
  return new;
end;
$$;
create trigger notification_states_bind_connection_read before insert or update on public.notification_states
  for each row when (new.connection_read_severity is not null) execute function mintea_mail.bind_connection_read();

-- statement_timestamp() can precede a lock wait. Verify the bound login
-- and current membership again using the clock after the wait.
create function mintea_mail.reader_current(p_user_id uuid, p_household_id uuid, p_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select public.financial_mfa_authorized() is true
    and public.native_push_session_current(p_user_id,p_household_id,public.native_push_request_session()) is true
    and not exists (select 1 from public.account_deletion_requests where user_id = p_user_id)
    and exists (
      select 1 from auth.sessions s join auth.users u on u.id = s.user_id
      where s.id = public.native_push_request_session() and s.user_id = p_user_id
        and (to_jsonb(u)->>'deleted_at') is null
        and coalesce((to_jsonb(u)->>'banned_until')::timestamptz <= p_at, true)
        and coalesce((to_jsonb(s)->>'not_after')::timestamptz > p_at, true)
    );
$$;
revoke all on function mintea_mail.bind_connection_read(), mintea_mail.reader_current(uuid,uuid,timestamptz)
  from public, anon, authenticated, service_role;

-- Only a real change from "expires soon" to "action required" should reopen
-- an active warning. Keep the same version on repeated evaluations. A
-- temporary snooze still covers this connection. Reuse the existing reopen
-- trigger to retire the old read and bind a new job to current consent.
create or replace function public.version_connection_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  live record;
begin
  if new.resolved_at is not null then return new; end if;
  if old.resolved_at is not null or new.household_id is distinct from old.household_id then
    new.version := old.version + 1;
    return new;
  end if;
  new.version := old.version;
  new.occurred_at := old.occurred_at;
  if old.notification_key = 'condition:connection-reconnect' and new.notification_key = old.notification_key
    and old.notification_class = 'condition' and new.notification_class = 'condition'
    and old.severity in ('warning','critical') and new.severity in ('warning','critical')
    and old.severity <> new.severity then
    select * into live from public.notification_connection_conditions(
      new.household_id, new.recipient_user_id, clock_timestamp());
    if not live.reconnect or live.critical <> (new.severity = 'critical') then
      new.severity := old.severity;
    elsif live.critical and not exists (
      select 1 from public.notification_states s where s.user_id = new.recipient_user_id
        and s.household_id = new.household_id and s.notification_key = new.notification_key
        and (s.dismissed_at is not null or s.dismissed_until > clock_timestamp())
    ) then
      new.version := old.version + 1;
      new.occurred_at := clock_timestamp();
    elsif not live.critical then
      -- A later loss of access is distinct from this earlier read.
      update public.notification_states set connection_read_severity = 'warning'
        where user_id = new.recipient_user_id and household_id = new.household_id
          and notification_key = new.notification_key and connection_read_severity = 'critical';
    end if;
  end if;
  return new;
end;
$$;

-- Email, native push and the Inbox used to fetch evidence, write each
-- condition and retire missing rows in separate requests. A late healthy
-- result could then retire a newer failure. Take the recipient lock before
-- reading, and change both sources and their jobs in the same transaction.
create function public.refresh_connection_notifications(p_household_id uuid, p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  enabled boolean;
  observed timestamptz;
  active text[] := '{}';
  needs_action boolean := false;
  out_of_date boolean := false;
  critical boolean := false;
  retired integer;
begin
  if p_user_id is null or p_household_id is null or current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Refresh connection alerts in a new request.' using errcode = '40001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_user_id::text, 0));
  perform 1 from public.profiles p join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    where p.id = p_user_id and p.household_id = p_household_id
      and not exists (select 1 from public.account_deletion_requests d where d.user_id = p_user_id)
    for share of p, m nowait;
  if not found then return jsonb_build_object('upserted',0,'resolved',0); end if;

  select pref.in_app_enabled or pref.email_enabled into enabled from public.notification_preferences pref
    where pref.user_id = p_user_id and pref.notification_kind = 'connection-health' for share;
  if coalesce(enabled,true) then
    observed := clock_timestamp();
    select c.reconnect, c.critical, c.stale into needs_action, critical, out_of_date
      from public.notification_connection_conditions(p_household_id,p_user_id,observed) c;
  end if;
  if needs_action then active := array_append(active, 'condition:connection-reconnect'); end if;
  if out_of_date then active := array_append(active, 'condition:connection-stale'); end if;

  insert into public.notifications as n (
    household_id, recipient_user_id, notification_key, notification_kind, notification_class,
    severity, icon, title, message, action_label, href, occurred_at
  )
  select p_household_id, p_user_id, k, 'connection-health', 'condition',
      case when k = 'condition:connection-reconnect' and critical then 'critical' else 'warning' end,
      case when k = 'condition:connection-reconnect' then 'alert-circle-outline' else 'time-outline' end,
      'Review your connections', 'Open Mintea to review your current connection alerts.',
      'Review connections', '/(tabs)/settings', observed
    from unnest(active) as keys(k)
  on conflict (recipient_user_id,notification_key) do update set
    household_id = excluded.household_id, severity = excluded.severity, occurred_at = excluded.occurred_at, resolved_at = null
    where n.notification_kind = 'connection-health' and n.notification_class = 'condition'
      and (n.resolved_at is not null or n.household_id <> excluded.household_id or n.severity <> excluded.severity);

  with closed as (
    update public.notifications n set resolved_at = clock_timestamp()
      where n.household_id = p_household_id and n.recipient_user_id = p_user_id
        and n.notification_kind = 'connection-health' and n.notification_class = 'condition'
        and n.notification_key in ('condition:connection-reconnect','condition:connection-stale')
        and not (n.notification_key = any(active)) and n.resolved_at is null
      returning id, version
  ), stopped as (
    update public.notification_deliveries d set status = 'suppressed', last_error = 'Condition resolved before delivery'
      from closed where d.notification_id = closed.id and d.notification_version = closed.version
        and d.recipient_user_id = p_user_id and d.channel = 'email' and d.status in ('pending','sending','failed')
  )
  select count(*) into retired from closed;
  return jsonb_build_object('upserted',cardinality(active),'resolved',retired);
end;
$$;

-- The Inbox shows live bank health even before the next worker run. Bind
-- a read to the displayed severity instead of guessing from a timestamp.
-- This also handles a failure seen before the worker's first evaluation.
create function public.mark_connection_notification_read(p_user_id uuid, p_household_id uuid, p_key text, p_severity text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  saved public.notification_states;
begin
  if reader is null or reader is distinct from p_user_id or public.financial_mfa_authorized() is not true
    or public.native_push_request_session() is null then
    raise exception 'Verify your account to read this alert.' using errcode = '42501';
  end if;
  if p_key is null or p_key not in ('condition:connection-reconnect','condition:connection-stale')
    or p_severity is null or p_severity not in ('warning','critical') then
    raise exception 'Review the selected alert.' using errcode = '22023';
  end if;
  perform public.refresh_connection_notifications(p_household_id,reader);
  perform 1 from public.notifications n
    where n.recipient_user_id = reader and n.household_id = p_household_id and n.notification_key = p_key
      and n.notification_kind = 'connection-health' and n.notification_class = 'condition'
      and n.severity = p_severity and n.resolved_at is null
      and not exists (select 1 from public.notification_preferences pref
        where pref.user_id = reader and pref.notification_kind = 'connection-health' and not pref.in_app_enabled)
    for share;
  if not found then
    raise exception 'This bank alert changed. Refresh Alerts to see the latest update.' using errcode = '40001';
  end if;
  insert into public.notification_states as s (user_id, household_id, notification_key, read_at, connection_read_severity)
    values (reader, p_household_id, p_key, clock_timestamp(),
      case when p_key = 'condition:connection-reconnect' then p_severity end)
    on conflict (user_id, notification_key) do update set read_at = coalesce(s.read_at,excluded.read_at),
      dismissed_until = null, connection_read_severity = excluded.connection_read_severity
      where s.household_id = excluded.household_id and s.dismissed_at is null
        and (s.dismissed_until is null or s.dismissed_until <= clock_timestamp())
    returning * into saved;
  if not found or not mintea_mail.reader_current(reader,p_household_id,clock_timestamp()) then
    raise exception 'Refresh Alerts before marking this alert read.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.notification_connection_conditions(p_household_id,reader,clock_timestamp()) c
    where case when p_key = 'condition:connection-reconnect' then c.reconnect and c.critical = (p_severity = 'critical')
      else c.stale and p_severity = 'warning' end) then
    raise exception 'This bank alert changed. Refresh Alerts to see the latest update.' using errcode = '40001';
  end if;
  return to_jsonb(saved);
end;
$$;

revoke all on function public.notification_connection_conditions(uuid,uuid,timestamptz),
  public.refresh_connection_notifications(uuid,uuid), public.mark_connection_notification_read(uuid,uuid,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.notification_connection_conditions(uuid,uuid,timestamptz),
  public.refresh_connection_notifications(uuid,uuid) to service_role;
grant execute on function public.mark_connection_notification_read(uuid,uuid,text,text) to authenticated;

-- A weekly tap opens the actual review. Other taps open the inbox, where
-- the reader still chooses which card to read. Record only a timestamp on
-- the existing short-lived device delivery to recognize a lost reply.
alter table public.native_push_deliveries add column weekly_opened_at timestamptz;

create or replace function public.open_native_push_delivery(p_id uuid, p_device_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  tapped record;
  moment timestamptz;
begin
  if reader is null or p_id is null or p_device_id is null
    or current_setting('transaction_isolation') <> 'read committed'
    or public.financial_mfa_authorized() is not true then return null; end if;
  -- Serialize with the optional email decision. Once the provider handoff
  -- has begun we cannot recall it, but no second handoff may follow a read.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || reader::text, 0));
  select delivery.weekly_opened_at, delivery.expires_at, notice.id, notice.notification_key,
    notice.version, notice.notification_kind, notice.household_id, notice.weekly_review_week,
    device.expires_at as device_expiry, device.project_id
  into tapped
  from public.native_push_deliveries delivery
  join public.native_push_devices device on device.id = delivery.device_id and device.installation_id = delivery.installation_id
  join public.notifications notice on notice.id = delivery.notification_id and notice.version = delivery.notification_version
  where delivery.id = p_id and device.id = p_device_id
    and delivery.status in ('handoff','ticketed','delivered') and notice.resolved_at is null
    and device.user_id = reader and device.session_id = public.native_push_request_session()
    and notice.recipient_user_id = reader and notice.household_id = device.household_id
    and public.native_push_device_current(device) and public.financial_mfa_authorized()
    and not exists (select 1 from public.account_deletion_requests where user_id = reader)
  for update of delivery for share of device, notice;
  if not found then return null; end if;
  if tapped.notification_kind = 'weekly-review' then
    perform 1 from public.notification_states s where s.user_id = reader
      and s.household_id = tapped.household_id and s.notification_key = tapped.notification_key for update;
  end if;
  moment := clock_timestamp();
  if tapped.expires_at <= moment or tapped.device_expiry <= moment
    or not mintea_mail.reader_current(reader,tapped.household_id,moment)
    or not exists (select 1 from public.native_push_projects where id = tapped.project_id and enabled)
  then return null; end if;

  if tapped.notification_kind <> 'weekly-review' then
    if public.native_push_source_status(tapped.id, tapped.version, reader, tapped.household_id, false) = 'ready'
      then return 'alerts'; end if;
    return null;
  end if;
  -- Check the week after any lock wait, also for a retry after a lost reply.
  if not exists (
    select 1 from public.households h join public.notification_preferences pref
      on pref.user_id = reader and pref.notification_kind = 'weekly-review' and pref.in_app_enabled
    cross join lateral public.weekly_review_reminder_window(h.timezone, moment) bounds
    where h.id = tapped.household_id and bounds.available and bounds.week_start = tapped.weekly_review_week
  ) then return null; end if;
  if tapped.weekly_opened_at is not null then
    if exists (
      select 1 from public.notification_states s where s.user_id = reader and s.household_id = tapped.household_id
        and s.notification_key = tapped.notification_key and s.read_at = tapped.weekly_opened_at
        and s.dismissed_at is null and s.dismissed_until is null
    ) then return 'review'; end if;
    return null;
  end if;
  if public.native_push_source_status(tapped.id, tapped.version, reader, tapped.household_id, false)
    is distinct from 'ready' then return null; end if;

  -- The existing state trigger suppresses unsent mail in the same transaction.
  -- Never overwrite another device's read, dismissal or active snooze.
  insert into public.notification_states as s (user_id, household_id, notification_key, read_at)
    values (reader, tapped.household_id, tapped.notification_key, moment)
    on conflict (user_id, notification_key) do update set read_at = excluded.read_at, dismissed_until = null
      where s.household_id = excluded.household_id and s.read_at is null and s.dismissed_at is null
        and (s.dismissed_until is null or s.dismissed_until <= moment);
  if not found then return null; end if;
  update public.native_push_deliveries set weekly_opened_at = moment where id = p_id;
  -- The insert or email suppression can also wait, e.g. on another
  -- device's uncommitted first interaction. Roll this whole tap back if
  -- the recipient or week changed while it waited.
  moment := clock_timestamp();
  if tapped.expires_at <= moment or tapped.device_expiry <= moment
    or not mintea_mail.reader_current(reader,tapped.household_id,moment)
    or not exists (select 1 from public.native_push_projects where id = tapped.project_id and enabled)
    or not exists (
      select 1 from public.households h join public.notification_preferences pref
        on pref.user_id = reader and pref.notification_kind = 'weekly-review' and pref.in_app_enabled
      cross join lateral public.weekly_review_reminder_window(h.timezone, moment) bounds
      where h.id = tapped.household_id and bounds.available and bounds.week_start = tapped.weekly_review_week
    ) then raise exception 'This reminder is no longer current.' using errcode = 'MT001'; end if;
  return 'review';
exception when sqlstate 'MT001' then return null;
end;
$$;

revoke all on function public.version_connection_notification(), public.reopen_connection_notification(),
  public.open_native_push_delivery(uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.open_native_push_delivery(uuid,uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228071000', revision = null
    where singleton and contract = '20261228070000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
