-- Use the same owner-visible evidence as get_visible_bank_connections.
-- A raw healthy Item can still be awaiting a permission review. Return only
-- aggregate conditions. Never expose account IDs through the alert queue.
create or replace function public.notification_connection_conditions(
  p_household_id uuid, p_user_id uuid, p_as_of timestamptz
)
returns table (reconnect boolean, critical boolean, stale boolean)
language sql stable security definer set search_path = '' as $$
  with items as (
    select i.status, i.error_code, i.consent_expires_at, i.last_synced_at,
      i.status = 'good' or (i.status = 'error' and
        coalesce(i.error_code in ('INITIAL_SETUP_PENDING','BALANCE_REFRESH_UNSUPPORTED'), false)) as check_consent,
      i.error_code in ('ITEM_NOT_SUPPORTED','INSTITUTION_NO_LONGER_SUPPORTED','SETUP_ACCOUNTS_UNSUPPORTED') as unsupported,
      i.setup_pending or i.cached_balance_error_code is not null
        or (i.plaid_environment <> 'production' and i.realtime_balance_error_code is not null) as limited,
      i.status = 'good' and s.item_id is not null
        and (s.review is not null or cardinality(s.account_ids) = 0 or not s.transactions_allowed) as blocked,
      i.status = 'good' and s.item_id is not null and (not s.balances_allowed or exists (
        select 1 from public.accounts a where a.plaid_item_id = i.id
          and a.household_id = i.household_id and a.owner_user_id = i.owner_user_id
          and a.deleted_at is null and a.merged_into_account_id is null
          and a.plaid_account_id is not null and not (a.plaid_account_id = any(s.account_ids))
      )) as reduced
    from public.plaid_items i
    left join mintea_plaid_permissions.scopes s on s.item_id = i.id
    where i.household_id = p_household_id and i.owner_user_id = p_user_id
      and i.disconnect_requested_at is null and exists (
        select 1 from public.household_members m where m.household_id = p_household_id and m.user_id = p_user_id
      )
  )
  select coalesce(bool_or(not check_consent or blocked or (reduced and not limited)
      or consent_expires_at <= p_as_of + interval '336 hours'), false),
    coalesce(bool_or(blocked or consent_expires_at <= p_as_of or (not check_consent and
      (status <> 'pending_expiration' or unsupported))), false),
    coalesce(bool_or(status = 'good' and not limited and not blocked and not reduced
      and (consent_expires_at is null or consent_expires_at > p_as_of + interval '336 hours')
      and last_synced_at <= p_as_of - interval '120 hours'), false)
  from items;
$$;

-- An active snooze postpones delivery. It must not erase the new event
-- or move it into a later consent or device-enrollment window.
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
        and s.dismissed_at is not null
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

create or replace function public.reopen_connection_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.notification_states state
   where state.user_id = new.recipient_user_id and state.household_id = new.household_id
     and state.notification_key = new.notification_key
     and not (old.resolved_at is null and old.household_id = new.household_id
       and old.notification_key = new.notification_key and new.notification_key = 'condition:connection-reconnect'
       and old.severity = 'warning' and new.severity = 'critical'
       and state.dismissed_until is not null and state.dismissed_until > clock_timestamp());

  update public.notification_deliveries delivery
     set status = 'suppressed', last_error = 'Connection alert changed'
   where delivery.notification_id = new.id and delivery.status in ('pending','sending','failed');

  insert into public.notification_deliveries (
    notification_id, recipient_user_id, channel, notification_version, idempotency_key
  )
  select new.id, new.recipient_user_id, 'email', new.version,
         'notification/' || new.id::text || '/' || new.version::text
  where exists (select 1 from public.notification_preferences preference
    where preference.user_id = new.recipient_user_id and preference.notification_kind = 'connection-health'
      and preference.email_enabled)
  on conflict (notification_id, channel) do update set status = 'pending',
    notification_version = excluded.notification_version, idempotency_key = excluded.idempotency_key,
    provider_id = null, sent_at = null, attempts = 0, available_at = now(), last_error = null;
  return null;
end;
$$;

-- A snoozed condition must not consume an attempt or block other alerts.
create or replace function mintea_mail.due(p_recipient_user_id uuid, p_household_id uuid, p_at timestamptz)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(page) - 'priority' - 'created_at'
    order by priority, created_at, id), '[]'::jsonb)
  from (
    select d.id, d.notification_version, d.idempotency_key, d.attempts, n.notification_kind, d.created_at,
      case when h.delivery_id is not null then 0
        when n.notification_kind = 'connection-health' and n.severity = 'critical' then 1
        when n.notification_kind = 'weekly-review' then 2
        when n.notification_kind = 'connection-health' then 3
        when n.notification_kind = 'family-membership' then 4 else 5 end as priority
    from public.notification_deliveries d
    join public.notifications n on n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
    join public.profiles p on p.id = d.recipient_user_id and p.household_id = n.household_id
    join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    left join mintea_mail.handoffs h on h.recipient_id = d.recipient_user_id
      and h.delivery_id = d.id and h.version = d.notification_version
    where d.recipient_user_id = p_recipient_user_id and n.household_id = p_household_id
      and d.channel = 'email' and d.status in ('pending','failed') and d.attempts < 5 and d.available_at <= p_at
      and (n.notification_kind <> 'connection-health' or not exists (
        select 1 from public.notification_states s where s.user_id = p.id and s.household_id = n.household_id
          and s.notification_key = n.notification_key and s.dismissed_until > p_at))
    order by priority, d.created_at, d.id limit 25
  ) page;
$$;

-- Check live severity and the proposed winner from the same snapshot.
create or replace function mintea_mail.reserve(
  p_delivery_id uuid, p_recipient_user_id uuid, p_household_id uuid, p_version integer,
  p_attempt integer, p_email text, p_token_digest text, p_payload_digest text
) returns text language plpgsql set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  prior mintea_mail.handoffs%rowtype;
  binding bytea;
  happened timestamptz;
  confirmed_email text;
  quiet boolean;
  recheck boolean;
  choices jsonb;
begin
  if p_email is null or length(p_email) not between 3 and 254
    or p_token_digest is null or p_token_digest !~ '^[a-f0-9]{64}$'
    or p_payload_digest is null or p_payload_digest !~ '^[a-f0-9]{64}$'
    or p_attempt is null or p_attempt not between 1 and 5
    or current_setting('transaction_isolation') <> 'read committed'
  then return 'suppressed'; end if;

  -- Use one post-lock clock and one snapshot for eligibility and the exact
  -- committed set of choices covered by this message's unsubscribe link.
  select n.occurred_at, lower(u.email),
    case when pref.quiet_hours_start is null and pref.quiet_hours_end is null then false
      when pref.quiet_hours_start is null or pref.quiet_hours_end is null or zone.name is null then true
      when pref.quiet_hours_start < pref.quiet_hours_end then
        local.time >= pref.quiet_hours_start and local.time < pref.quiet_hours_end
      else local.time >= pref.quiet_hours_start or local.time < pref.quiet_hours_end end,
    (select jsonb_object_agg(c.notification_kind, c.email_consent_id) from public.notification_preferences c
      where c.user_id = p_recipient_user_id and c.email_enabled and c.email_consent_id is not null
        and c.notification_kind in ('connection-health','budget','family-membership','weekly-review')),
    (n.notification_kind = 'connection-health' and state.dismissed_until > moment)
      or (exists (select 1 from public.notification_preferences bank_pref where bank_pref.user_id = p.id
            and bank_pref.notification_kind = 'connection-health' and bank_pref.email_enabled)
          and bank.critical is distinct from exists (
            select 1 from public.notifications issue where issue.recipient_user_id = p.id
              and issue.household_id = household.id and issue.notification_key = 'condition:connection-reconnect'
              and issue.notification_kind = 'connection-health' and issue.resolved_at is null
              and issue.severity = 'critical'))
  into happened, confirmed_email, quiet, choices, recheck
  from public.notification_deliveries d
  join public.notifications n on n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
  join public.profiles p on p.id = n.recipient_user_id and p.household_id = n.household_id
  join public.households household on household.id = p.household_id
  join public.household_members member on member.user_id = p.id and member.household_id = household.id
  join auth.users u on u.id = p.id
  join public.notification_preferences pref on pref.user_id = p.id and pref.notification_kind = n.notification_kind
  left join public.notification_states state on state.user_id = p.id and state.household_id = n.household_id
    and state.notification_key = n.notification_key
  cross join lateral public.notification_connection_conditions(household.id, p.id, moment) bank
  left join pg_catalog.pg_timezone_names zone on zone.name = pref.timezone
  cross join lateral (select (moment at time zone zone.name)::time as time) local
  where d.id = p_delivery_id and p.id = p_recipient_user_id and n.household_id = p_household_id
    and d.channel = 'email' and d.status = 'sending' and d.attempts = p_attempt
    and d.notification_version = p_version and d.available_at <= moment and n.version = p_version
    and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until <= moment)
    and pref.email_enabled and pref.email_consent_id = d.email_consent_id
    and not exists (select 1 from public.account_deletion_requests r where r.user_id = p.id)
    and not exists (select 1 from public.notification_email_suppressions s where s.email = lower(u.email))
    and n.resolved_at is null and state.read_at is null and state.dismissed_at is null
    and (state.dismissed_until is null or state.dismissed_until <= moment or n.notification_kind = 'connection-health')
    and case n.notification_kind
      when 'family-membership' then true
      when 'weekly-review' then exists (
        select 1 from public.weekly_review_reminder_window(household.timezone, moment) bounds
        where bounds.available and n.weekly_review_week = bounds.week_start)
      when 'budget' then n.budget_month = date_trunc('month', moment at time zone household.timezone)::date
        and n.budget_account_ids <@ array(
          select account.id from public.accounts account where account.household_id = household.id
            and account.deleted_at is null and (account.visibility = 'family' or account.owner_user_id = p.id))
      when 'connection-health' then case n.notification_key
        when 'condition:connection-reconnect' then bank.reconnect and n.severity in ('warning','critical')
        when 'condition:connection-stale' then bank.stale and n.severity = 'warning'
        else false end
      else false end;
  if not found then return 'suppressed'; end if;
  if confirmed_email is distinct from p_email then
    -- Retry the Auth lookup if the destination changed before the first
    -- admission. Never retry a provider request at a different address.
    if (length(confirmed_email) between 3 and 254
      and confirmed_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
      and p_email ~ '^[^@[:space:]]+@[^@[:space:]]+$') is not true
      or exists (select 1 from mintea_mail.handoffs h where h.recipient_id = p_recipient_user_id
        and h.delivery_id = p_delivery_id and h.version = p_version)
    then return 'suppressed'; end if;
    return 'lookup';
  end if;
  -- Coverage can change after we pick the winning job, including while a
  -- lower priority message is being prepared. Re-rank before using a slot.
  if recheck then return 'recheck'; end if;

  binding := sha256(convert_to(p_delivery_id::text || ':' || p_version::text || ':' || p_email, 'UTF8'));
  select * into prior from mintea_mail.handoffs
    where recipient_id = p_recipient_user_id and delivery_id = p_delivery_id and version = p_version;
  if found then
    -- The key, address, sender, headers and body must describe the original
    -- message. A confirmed acceptance, consumed link or changed body is final.
    if prior.access_notice or prior.first_at <= moment - interval '23 hours' or prior.attempt >= p_attempt or prior.provider_id is not null
      or prior.token_digest is distinct from p_token_digest or prior.address_binding is distinct from binding
      or prior.payload_digest is distinct from p_payload_digest
    then return 'suppressed'; end if;
    if quiet then return 'quiet'; end if;
    update mintea_mail.handoffs set last_at = moment, attempt = p_attempt,
      admitted_attempts = array_append(admitted_attempts, p_attempt)
      where recipient_id = p_recipient_user_id and delivery_id = p_delivery_id and version = p_version;
    return 'ready';
  end if;

  if happened <= moment - interval '24 hours' then return 'expired'; end if;
  if exists (
    select 1 from mintea_mail.handoffs where recipient_id = p_recipient_user_id and not access_notice
      and last_at > moment - interval '168 hours'
    having count(*) >= 3 or max(last_at) > moment - interval '24 hours'
  ) then return 'limited'; end if;
  if quiet then return 'quiet'; end if;

  insert into mintea_mail.handoffs
    (recipient_id, delivery_id, version, attempt, first_at, last_at, token_digest, address_binding, payload_digest,
      consents, admitted_attempts, feedback_reference)
  values (p_recipient_user_id, p_delivery_id, p_version, p_attempt, moment, moment, p_token_digest, binding, p_payload_digest,
    choices, array[p_attempt], encode(sha256(convert_to('mintea-mail:v1:' || p_delivery_id::text || ':' || p_version::text, 'UTF8')), 'hex'));
  perform mintea_mail.prune_handoffs(moment);
  return 'ready';
end;
$$;

create or replace function public.begin_notification_email_handoff(
  p_delivery_id uuid, p_recipient_user_id uuid, p_household_id uuid, p_version integer,
  p_attempt integer, p_email text, p_token_digest text, p_payload_digest text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  head jsonb;
  decision text;
begin
  if p_recipient_user_id is null or p_household_id is null or p_delivery_id is null
    or p_version is null or p_attempt is null or p_attempt not between 1 and 5
    or current_setting('transaction_isolation') <> 'read committed'
  then return 'skipped'; end if;
  -- A second dispatcher may have already processed this page or higher
  -- priority work may have arrived. Never claim a different reader's queue.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  head := mintea_mail.due(p_recipient_user_id, p_household_id, clock_timestamp()) -> 0;
  if head->>'id' is distinct from p_delivery_id::text
    or (head->>'notification_version')::integer is distinct from p_version
    or (head->>'attempts')::integer is distinct from p_attempt - 1
  then return 'skipped'; end if;

  update public.notification_deliveries set status = 'sending', attempts = p_attempt, last_error = null
    where id = p_delivery_id and recipient_user_id = p_recipient_user_id and channel = 'email'
      and notification_version = p_version and attempts = p_attempt - 1
      and status in ('pending','failed') and available_at <= clock_timestamp();
  if not found then return 'skipped'; end if;

  if p_email is not null then
    decision := mintea_mail.reserve(p_delivery_id, p_recipient_user_id, p_household_id, p_version,
      p_attempt, p_email, p_token_digest, p_payload_digest);
  end if;
  if p_email is null or decision = 'lookup' then
    update public.notification_deliveries
      set status = case when p_attempt >= 5 then 'suppressed' else 'failed' end,
        last_error = 'A verified recipient email is unavailable',
        available_at = clock_timestamp() + interval '1 minute' * (2 ^ (p_attempt - 1))
      where id = p_delivery_id;
    return 'failed';
  end if;

  if decision = 'ready' then return 'ready'; end if;
  if decision = 'recheck' then
    -- No admission took place. Re-evaluate under the same reader lock.
    -- An upgrade creates a new version. A downgrade keeps its true rank.
    update public.notification_deliveries set status = 'pending', attempts = p_attempt - 1 where id = p_delivery_id;
    perform public.refresh_connection_notifications(p_household_id, p_recipient_user_id);
    return 'skipped';
  end if;
  if decision = 'quiet' then
    update public.notification_deliveries set status = 'pending', attempts = p_attempt - 1,
      available_at = clock_timestamp() + interval '15 minutes', last_error = 'Held for quiet hours'
      where id = p_delivery_id;
    return 'skipped';
  end if;
  update public.notification_deliveries set status = 'suppressed',
    last_error = case decision when 'limited' then 'Shared alert email limit reached'
      when 'expired' then 'Alert email expired' else 'Notification no longer current or eligible' end
    where id = p_delivery_id;
  return 'suppressed';
end;
$$;

-- Match the active bank condition on push and ignore superseded Family
-- departures while retaining their history inside Alerts.
create function mintea_mail.push_source_at(
  p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean, p_at timestamptz
)
returns text language sql stable set search_path = '' as $$
  select coalesce((
    select case
      -- Defer an eligible delivery during a snooze or a stale severity.
      -- Neither state may authorize opening an old push.
      when p_for_delivery and notice.notification_kind = 'connection-health'
        and (state.dismissed_until > p_at or
          (notice.notification_key = 'condition:connection-reconnect' and bank.critical <> (notice.severity = 'critical')))
        then 'quiet'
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
    left join lateral public.notification_connection_conditions(household.id, p_user_id, p_at) bank
      on notice.notification_kind = 'connection-health'
    left join pg_catalog.pg_timezone_names zone on zone.name = pref.timezone
    cross join lateral (select (p_at at time zone zone.name)::time as time) local
    where notice.id = p_notification_id and notice.version = p_version and notice.resolved_at is null
      and notice.recipient_user_id = p_user_id and notice.household_id = p_household_id
      and coalesce(pref.in_app_enabled, notice.notification_kind <> 'weekly-review')
      and state.read_at is null and state.dismissed_at is null
      and (state.dismissed_until is null or state.dismissed_until <= p_at
        or (p_for_delivery and notice.notification_kind = 'connection-health'))
      and case notice.notification_kind
        when 'family-membership' then notice.notification_key not like 'event:family-member-left:%' or (
          notice.payload->>'member_user_id' is not null and not exists (
            select 1 from public.household_members m where m.household_id = notice.household_id
              and m.user_id::text = notice.payload->>'member_user_id')
          and not exists (
            select 1 from public.notifications later where later.recipient_user_id = p_user_id
              and later.household_id = notice.household_id and later.notification_kind = 'family-membership'
              and later.notification_key like 'event:family-member-left:%'
              and later.payload->>'member_user_id' = notice.payload->>'member_user_id'
              and (later.occurred_at,later.id) > (notice.occurred_at,notice.id)))
        when 'weekly-review' then exists (
          select 1 from public.weekly_review_reminder_window(household.timezone, p_at) bounds
          where bounds.available and notice.weekly_review_week = bounds.week_start
        )
        when 'budget' then notice.budget_month = date_trunc('month', p_at at time zone household.timezone)::date
          and notice.budget_account_ids <@ array(
            select account.id from public.accounts account where account.household_id = household.id
              and account.deleted_at is null and (account.visibility = 'family' or account.owner_user_id = p_user_id)
          )
        when 'connection-health' then case notice.notification_key
          when 'condition:connection-reconnect' then bank.reconnect and notice.severity in ('warning','critical')
            and (p_for_delivery or bank.critical = (notice.severity = 'critical'))
          when 'condition:connection-stale' then bank.stale and notice.severity = 'warning'
          else false end
        else false
      end
  ), 'suppressed');
$$;

create or replace function public.native_push_source_status(
  p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean
)
returns text language sql stable set search_path = '' as $$
  select mintea_mail.push_source_at(p_notification_id, p_version, p_user_id, p_household_id, p_for_delivery, statement_timestamp());
$$;

-- A membership edit can block the delivery UPDATE. Re-read the device,
-- login and alert together after that wait. No token or billable attempt
-- leaves this transaction unless the recipient can still read the source.
create or replace function public.begin_native_push_handoff(p_user_id uuid, p_household_id uuid)
returns table (id uuid, token text, attempt integer)
language plpgsql security definer set search_path = '' as $$
declare
  candidate record;
  eligibility text;
  observed timestamptz;
begin
  if current_setting('transaction_isolation') <> 'read committed' then return; end if;
  for candidate in
    select d.id, d.attempts, d.notification_id, d.notification_version, device as binding
    from public.native_push_deliveries d join public.native_push_devices device on device.id = d.device_id
    where device.user_id = p_user_id and device.household_id = p_household_id and d.status = 'pending'
      and d.available_at <= statement_timestamp() and d.expires_at > statement_timestamp()
    order by d.available_at, d.id limit 25 for update of d, device skip locked
  loop
    eligibility := case when public.native_push_device_current(candidate.binding) then
      mintea_mail.push_source_at(candidate.notification_id, candidate.notification_version,
        p_user_id, p_household_id, true, clock_timestamp())
      else 'suppressed' end;
    if eligibility = 'ready' then
      update public.native_push_deliveries d set status = 'handoff', attempts = d.attempts + 1
        where d.id = candidate.id returning d.id, d.attempts into id, attempt;
      if not found then continue; end if;
      observed := clock_timestamp();
      select device.token, mintea_mail.push_source_at(d.notification_id, d.notification_version,
        device.user_id, device.household_id, true, observed)
        into token, eligibility
      from public.native_push_deliveries d
      join public.native_push_devices device on device.id = d.device_id and device.installation_id = d.installation_id
      join public.notifications n on n.id = d.notification_id and n.version = d.notification_version
      join auth.sessions s on s.id = device.session_id and s.user_id = device.user_id
      join auth.users u on u.id = device.user_id
      where d.id = candidate.id and d.status = 'handoff' and d.expires_at > observed
        and device.user_id = p_user_id and device.household_id = p_household_id
        and device.expires_at > observed and n.occurred_at >= device.enabled_at
        and public.native_push_device_current(device)
        and coalesce((to_jsonb(s)->>'not_after')::timestamptz > observed, true)
        and (to_jsonb(u)->>'deleted_at') is null
        and coalesce((to_jsonb(u)->>'banned_until')::timestamptz <= observed, true)
        and not exists (select 1 from public.account_deletion_requests r where r.user_id = device.user_id);
      if eligibility = 'ready' and token is not null then
        return next;
        return;
      end if;
    end if;
    if eligibility = 'quiet' then
      update public.native_push_deliveries d set status = 'pending', attempts = candidate.attempts,
        available_at = clock_timestamp() + interval '15 minutes' where d.id = candidate.id;
    else
      update public.native_push_deliveries d set status = 'suppressed', attempts = candidate.attempts
        where d.id = candidate.id;
    end if;
  end loop;
end;
$$;

revoke all on function mintea_mail.push_source_at(uuid,integer,uuid,uuid,boolean,timestamptz),
  public.begin_native_push_handoff(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.begin_native_push_handoff(uuid,uuid) to service_role;
revoke all on function public.native_push_source_status(uuid,integer,uuid,uuid,boolean)
  from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228077000', revision = null
    where singleton and contract = '20261228076000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
