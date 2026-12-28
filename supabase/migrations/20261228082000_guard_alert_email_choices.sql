-- A new opt-in must describe the choice the reader actually saw. A late
-- request from another device must not undo a newer opt-out, even if a
-- topic had no row when the reader turned off all optional mail.
alter table public.notification_preferences add column email_choice_version uuid;
revoke delete, truncate on public.notification_preferences from public, anon, authenticated;

-- Keep existing permissions for reading, editing in-app choices and stopping
-- mail on older clients. A direct upsert cannot enable a topic, replace its
-- version, or move a previous grant to a different topic.
create or replace function mintea_mail.assign_consent()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.user_id, old.notification_kind) is distinct from (new.user_id, new.notification_kind) then
    raise exception 'Change each alert topic separately.' using errcode = '22023';
  end if;
  if current_user in ('authenticated','anon') then
    if new.email_enabled and (tg_op = 'INSERT' or not old.email_enabled) then
      raise exception 'Review the saved email settings in the latest Mintea app.' using errcode = '42501';
    end if;
    new.email_choice_version := case when tg_op = 'UPDATE' then old.email_choice_version end;
  end if;

  if not new.email_enabled then
    new.email_consent_id := null;
    if tg_op = 'UPDATE' and old.email_enabled then new.email_choice_version := gen_random_uuid(); end if;
  elsif tg_op = 'INSERT' or not old.email_enabled then
    new.email_consent_id := gen_random_uuid();
    new.email_choice_version := gen_random_uuid();
  else
    new.email_consent_id := old.email_consent_id;
  end if;
  return new;
end;
$$;

-- Installed clients turn everything off with a filtered PATCH of the
-- currently enabled rows. Even a zero-row PATCH must invalidate stale
-- opt-ins on missing and already-off topics. Lock before any row changes,
-- then update versions after the statement to avoid rewriting a row twice
-- in the same command. Do not change other topics' enabled state or the
-- consent IDs bound to previously issued messages.
create function mintea_mail.legacy_email_choice() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  home uuid;
  reporting_zone text;
begin
  if reader is null then return null; end if;
  if tg_when = 'BEFORE' then
    -- A legacy PATCH filters on email_enabled in the statement's original
    -- snapshot. Waiting here would miss a concurrent newly enabled topic
    -- and falsely acknowledge the opt-out. Require a fresh request instead.
    if not pg_try_advisory_xact_lock(hashtextextended('mintea-mail:' || reader::text, 0)) then
      raise exception 'Email preferences are changing. Review your saved choices.' using errcode = '40001';
    end if;
    return null;
  end if;
  select p.household_id, h.timezone into home, reporting_zone
    from public.profiles p join public.households h on h.id = p.household_id
    where p.id = reader;
  if not found or not mintea_mail.reader_current(reader,home,clock_timestamp()) then
    return null;
  end if;
  insert into public.notification_preferences as pref
    (user_id, notification_kind, in_app_enabled, timezone, email_choice_version)
  select reader, topic, topic <> 'weekly-review', reporting_zone, gen_random_uuid()
    from unnest(array['budget','connection-health','family-membership','weekly-review']) topic order by topic
  on conflict (user_id,notification_kind) do update
    set email_choice_version = excluded.email_choice_version where not pref.email_enabled;
  return null;
end;
$$;
revoke all on function mintea_mail.legacy_email_choice() from public, anon, authenticated, service_role;
create trigger mail_legacy_email_lock before update of email_enabled on public.notification_preferences
  for each statement when (current_user = 'authenticated') execute function mintea_mail.legacy_email_choice();
create trigger mail_legacy_email_versions after update of email_enabled on public.notification_preferences
  for each statement when (current_user = 'authenticated') execute function mintea_mail.legacy_email_choice();

-- Use NULL for an absent/untouched topic. Each explicit opt-out writes
-- a fresh version, even for a topic that was already off. The separate
-- delivery consent ID still lasts for exactly one continuous opt-in.
create function public.set_alert_email_preference(
  p_user_id uuid, p_household_id uuid, p_kind text, p_enabled boolean, p_expected uuid
) returns void language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  topics constant text[] := array['budget','connection-health','family-membership','weekly-review'];
  reporting_zone text;
  previous uuid;
begin
  if reader is null or reader is distinct from p_user_id or p_household_id is null
    or public.financial_mfa_authorized() is not true then
    raise exception 'Verify your account before changing alert emails.' using errcode = '42501';
  end if;
  if p_enabled is null or (p_kind is null and (p_enabled or p_expected is not null))
    or (p_kind is not null and not (p_kind = any(topics))) then
    raise exception 'Choose an optional email topic.' using errcode = '22023';
  end if;

  -- Same reader lock as the one-click link, quiet hours and final handoff.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || reader::text, 0));
  select h.timezone into reporting_zone from public.profiles p
    join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    join public.households h on h.id = m.household_id
    where p.id = reader and h.id = p_household_id for share of p, m, h nowait;
  if not found or not mintea_mail.reader_current(reader,p_household_id,clock_timestamp()) then
    raise exception 'Verify your account before changing alert emails.' using errcode = '42501';
  end if;

  if p_enabled then
    select email_choice_version into previous from public.notification_preferences
      where user_id = reader and notification_kind = p_kind for update;
    if previous is distinct from p_expected then
      raise exception 'Email preferences changed. Review your saved choices.' using errcode = '40001';
    end if;
  end if;

  insert into public.notification_preferences as pref
    (user_id, notification_kind, in_app_enabled, email_enabled, timezone, email_choice_version)
  select reader, topic, topic <> 'weekly-review', p_enabled, reporting_zone, gen_random_uuid()
    from unnest(topics) topic where p_kind is null or topic = p_kind order by topic
  on conflict (user_id,notification_kind) do update
    set email_enabled = excluded.email_enabled, email_choice_version = excluded.email_choice_version
    where not p_enabled or pref.email_choice_version is not distinct from p_expected;
  if not found then
    raise exception 'Email preferences changed. Review your saved choices.' using errcode = '40001';
  end if;
  -- An in-app edit may have held a preference row while the login expired.
  if not mintea_mail.reader_current(reader,p_household_id,clock_timestamp()) then
    raise exception 'Verify your account before changing alert emails.' using errcode = '42501';
  end if;
exception when lock_not_available then
  raise exception 'Your household changed. Review your saved choices.' using errcode = '40001';
end;
$$;

-- Legacy Weekly clients can still control the in-app reminder and opt out.
-- Only the versioned path above can start sending.
create or replace function public.set_weekly_review_preference(p_in_app_enabled boolean, p_email_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid := auth.uid();
  reporting_zone text;
begin
  if p_in_app_enabled is null and p_email_enabled is null then
    raise exception 'Choose how to receive your weekly reminder.' using errcode = '22023';
  end if;
  if recipient is null or public.financial_mfa_authorized() is not true then
    raise exception 'Verify your account to change these preferences.' using errcode = '42501';
  end if;
  if p_email_enabled then
    raise exception 'Review the saved email settings in the latest Mintea app.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || recipient::text, 0));
  select h.timezone into reporting_zone
    from public.profiles p join public.households h on h.id = p.household_id
    join public.household_members member on member.user_id = p.id and member.household_id = h.id
    where p.id = recipient for key share of member;
  if not found then raise exception 'Your current household is unavailable.' using errcode = '42501'; end if;
  insert into public.notification_preferences as existing
    (user_id, notification_kind, in_app_enabled, email_enabled, timezone, email_choice_version)
    values (recipient, 'weekly-review', coalesce(p_in_app_enabled, false), false, reporting_zone,
      case when p_email_enabled is false then gen_random_uuid() end)
  on conflict (user_id, notification_kind) do update set
    in_app_enabled = coalesce(p_in_app_enabled, existing.in_app_enabled),
    email_enabled = coalesce(p_email_enabled, existing.email_enabled),
    email_choice_version = coalesce(excluded.email_choice_version, existing.email_choice_version);
end;
$$;

revoke all on function public.set_alert_email_preference(uuid,uuid,text,boolean,uuid),
  public.set_weekly_review_preference(boolean,boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_alert_email_preference(uuid,uuid,text,boolean,uuid),
  public.set_weekly_review_preference(boolean,boolean) to authenticated;

-- Use the same quiet period on phone and email. Honor the local clock on
-- a spring jump. On a repeated clock hour, take the first occurrence of
-- the start and the last occurrence of the end, including half-hour shifts.
create function mintea_mail.quiet_at(p_zone text, p_start time, p_end time, p_at timestamptz)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  local_at timestamp;
  repeated interval;
  start_day date;
  opening timestamptz;
  closing timestamptz;
begin
  if p_start is null and p_end is null then return false; end if;
  if p_start is null or p_end is null or p_zone is null or p_at is null then return true; end if;
  local_at := p_at at time zone p_zone;
  if (case when p_start < p_end then local_at::time >= p_start and local_at::time < p_end
    else local_at::time >= p_start or local_at::time < p_end end) then return true; end if;

  repeated := ((p_at - interval '24 hours') at time zone p_zone) + interval '48 hours'
    - ((p_at + interval '24 hours') at time zone p_zone);
  if repeated <= interval '0' then return false; end if;
  for days_back in 0..1 loop
    start_day := local_at::date - days_back;
    opening := (start_day + p_start) at time zone p_zone;
    closing := (start_day + (p_end <= p_start)::integer + p_end) at time zone p_zone;
    if ((opening - repeated) at time zone p_zone) = start_day + p_start then
      opening := opening - repeated;
    end if;
    if ((closing + repeated) at time zone p_zone) = start_day + (p_end <= p_start)::integer + p_end then
      closing := closing + repeated;
    end if;
    if p_at >= opening and p_at < closing then return true; end if;
  end loop;
  return false;
exception when invalid_parameter_value then
  return true;
end;
$$;

-- Identify a roster change by an opaque value bound to one reader and
-- one continuous membership. A second join cannot revive an old message.
-- Never expose the membership token itself in a public notification key.
create function mintea_mail.family_event_key(p_joined boolean, p_reader uuid, p_membership uuid)
returns text language sql stable set search_path = '' as $$
  select case when p_joined then 'event:family-member-joined:' else 'event:family-member-left:' end
    || encode(sha256(convert_to('mintea-family-v1:' || p_joined::text || ':' || p_reader::text
      || ':' || p_membership::text, 'UTF8')), 'hex');
$$;

create function mintea_mail.family_event_current(p_notice public.notifications)
returns boolean language sql stable set search_path = '' as $$
  select case
    -- Historical joins without a provable membership remain in Alerts.
    when p_notice.notification_key like 'event:family-member-joined:%' then exists (
      select 1 from public.household_members m
      where m.household_id = p_notice.household_id and m.user_id <> p_notice.recipient_user_id
        and p_notice.notification_key = mintea_mail.family_event_key(true,p_notice.recipient_user_id,m.membership_token))
    when p_notice.notification_key like 'event:family-member-left:%' then
      p_notice.payload->>'member_user_id' is not null and not exists (
        select 1 from public.household_members m where m.household_id = p_notice.household_id
          and m.user_id::text = p_notice.payload->>'member_user_id')
      and not exists (
        select 1 from public.notifications later where later.recipient_user_id = p_notice.recipient_user_id
          and later.household_id = p_notice.household_id and later.notification_kind = 'family-membership'
          and later.notification_key like 'event:family-member-left:%'
          and later.payload->>'member_user_id' = p_notice.payload->>'member_user_id'
          and (later.occurred_at,later.id) > (p_notice.occurred_at,p_notice.id))
    else true end;
$$;
revoke all on function mintea_mail.family_event_key(boolean,uuid,uuid),
  mintea_mail.family_event_current(public.notifications) from public, anon, authenticated, service_role;

create or replace function public.queue_family_member_joined_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  peer record;
begin
  -- The existing leave trigger records the exact departed member. Stop only
  -- that person's obsolete departure email in this household. Keep the
  -- notice in Alerts and keep independent evidence of any admitted handoff.
  update public.notification_deliveries d
    set status = 'suppressed', last_error = 'Family member rejoined'
    from public.notifications n
    where n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
      and n.household_id = new.household_id and n.notification_kind = 'family-membership'
      and n.notification_key like 'event:family-member-left:%'
      and n.payload->>'member_user_id' = new.user_id::text
      and d.channel = 'email' and d.status in ('pending','failed','sending');

  for peer in
    select m.user_id, m.membership_token from public.household_members m
      join public.profiles p on p.id = m.user_id and p.household_id = m.household_id
      where m.household_id = new.household_id and m.user_id <> new.user_id order by m.user_id
  loop
    if exists (
      select 1 from public.accounts a where a.household_id = new.household_id
        and a.owner_user_id = peer.user_id and a.visibility = 'family'
        and a.deleted_at is null and a.merged_into_account_id is null
    ) then
      perform mintea_mail.queue_access(new.household_id, peer.user_id, peer.membership_token, 'shared-reader',
        'A new member joined while you had accounts shared with this Family. Review the current members and your sharing choices.');
    else
      insert into public.notifications(household_id, recipient_user_id, notification_key, notification_class,
        notification_kind, severity, icon, title, message, action_label, href)
      values (new.household_id, peer.user_id, mintea_mail.family_event_key(true,peer.user_id,new.membership_token),
        'event', 'family-membership', 'info', 'people-outline', 'A family member joined',
        'Someone joined your Family on Mintea.', 'Review Family', '/family');
    end if;
  end loop;
  return new;
end;
$$;

create or replace function public.queue_family_member_left_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Stop only the departing membership's optional join. Preserve every
  -- inbox event, separate access notices and any handoff already recorded.
  update public.notification_deliveries d
    set status = 'suppressed', last_error = 'Family membership ended'
    from public.notifications n
    where n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
      and n.household_id = old.household_id and n.notification_kind = 'family-membership'
      and n.notification_key = mintea_mail.family_event_key(true,n.recipient_user_id,old.membership_token)
      and d.channel = 'email' and d.status in ('pending','failed','sending');

  -- Two membership cycles can share a creation timestamp. The token is
  -- fresh for every membership, including joins in a single transaction.
  insert into public.notifications (household_id, recipient_user_id, notification_key, notification_class,
    notification_kind, severity, icon, title, message, action_label, href, payload, occurred_at)
  select old.household_id, m.user_id, mintea_mail.family_event_key(false,m.user_id,old.membership_token),
    'event', 'family-membership', 'info', 'person-remove-outline', 'A family member left',
    'A member is no longer part of your family on Mintea.', 'Review family', '/family',
    jsonb_build_object('member_user_id', old.user_id), clock_timestamp()
    from public.household_members m
    where m.household_id = old.household_id and m.user_id <> old.user_id
    order by m.user_id
    on conflict (recipient_user_id, notification_key) do nothing;
  return old;
end;
$$;
revoke all on function public.queue_family_member_joined_notification(), public.queue_family_member_left_notification()
  from public, anon, authenticated, service_role;

-- Retain the original device checks and opening behavior. When checking
-- mail after a wait, use the email preference independently of in-app
-- visibility. The caller verifies the exact continuous consent.
create function mintea_mail.alert_source_at(
  p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean, p_at timestamptz, p_email boolean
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
      when p_for_delivery and mintea_mail.quiet_at(zone.name, pref.quiet_hours_start, pref.quiet_hours_end, p_at)
        then 'quiet'
      else 'ready'
    end
    from public.notifications notice
    join public.households household on household.id = notice.household_id
    left join public.notification_preferences pref on pref.user_id = p_user_id and pref.notification_kind = notice.notification_kind
    left join public.notification_states state on state.user_id = p_user_id
      and state.household_id = notice.household_id and state.notification_key = notice.notification_key
    left join lateral public.notification_connection_conditions(household.id, p_user_id, p_at) bank
      on notice.notification_kind = 'connection-health'
    left join pg_catalog.pg_timezone_names zone on zone.name = pref.timezone
    where notice.id = p_notification_id and notice.version = p_version and notice.resolved_at is null
      and notice.recipient_user_id = p_user_id and notice.household_id = p_household_id
      and case when p_email then pref.email_enabled
        else coalesce(pref.in_app_enabled, notice.notification_kind <> 'weekly-review') end
      and state.read_at is null and state.dismissed_at is null
      and (state.dismissed_until is null or state.dismissed_until <= p_at
        or (p_for_delivery and notice.notification_kind = 'connection-health'))
      and case notice.notification_kind
        when 'family-membership' then mintea_mail.family_event_current(notice)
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

create or replace function mintea_mail.push_source_at(
  p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean, p_at timestamptz
)
returns text language sql stable set search_path = '' as $$
  select mintea_mail.alert_source_at(p_notification_id, p_version, p_user_id, p_household_id, p_for_delivery, p_at, false);
$$;

revoke all on function mintea_mail.quiet_at(text,time,time,timestamptz),
  mintea_mail.alert_source_at(uuid,integer,uuid,uuid,boolean,timestamptz,boolean)
  from public, anon, authenticated, service_role;

-- Apply the shared quiet period before spending any provider capacity.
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
  recheck_selected boolean;
  recheck_priority boolean;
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
    mintea_mail.quiet_at(zone.name, pref.quiet_hours_start, pref.quiet_hours_end, moment),
    (select jsonb_object_agg(c.notification_kind, c.email_consent_id) from public.notification_preferences c
      where c.user_id = p_recipient_user_id and c.email_enabled and c.email_consent_id is not null
        and c.notification_kind in ('connection-health','budget','family-membership','weekly-review')),
    n.notification_kind = 'connection-health' and (
      state.dismissed_until > moment
      or (n.notification_key = 'condition:connection-reconnect' and bank.critical <> (n.severity = 'critical'))),
    exists (
      select 1
      from (values
        ('condition:connection-reconnect', bank.reconnect, case when bank.critical then 'critical' else 'warning' end),
        ('condition:connection-stale', bank.stale, 'warning')
      ) live(key, active, severity)
      join public.notification_preferences bank_pref on bank_pref.user_id = p.id
        and bank_pref.notification_kind = 'connection-health' and bank_pref.email_enabled
      left join public.notifications issue on issue.recipient_user_id = p.id and issue.notification_key = live.key
      left join public.notification_states issue_state on issue_state.user_id = p.id
        and issue_state.household_id = household.id and issue_state.notification_key = live.key
      where live.active
        and (case when live.severity = 'critical' then 1 else 3 end) <
          (case when n.notification_kind = 'connection-health' and n.severity = 'critical' then 1
            when n.notification_kind = 'weekly-review' then 2
            when n.notification_kind = 'connection-health' then 3 else 4 end)
        and (
          -- An insert keeps current state. A new version of a closed condition
          -- clears old state. Escalation clears a read but preserves a snooze
          -- and does not reopen a permanently dismissed warning.
          (issue.id is null and issue_state.read_at is null and issue_state.dismissed_at is null
            and (issue_state.dismissed_until is null or issue_state.dismissed_until <= moment))
          or (issue.notification_kind = 'connection-health' and issue.notification_class = 'condition'
            and (issue.resolved_at is not null or issue.household_id <> household.id
              or (issue.severity = 'warning' and live.severity = 'critical'
                and issue_state.dismissed_at is null
                and (issue_state.dismissed_until is null or issue_state.dismissed_until <= moment))))
        )
    )
  into happened, confirmed_email, quiet, choices, recheck_selected, recheck_priority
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
      when 'family-membership' then mintea_mail.family_event_current(n)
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
  -- Do not send an earlier severity or ignore a snooze committed after
  -- selection, even for a retry of this exact bank delivery.
  if recheck_selected then return 'recheck'; end if;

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
  -- A missing bank event matters only if it could take this new slot.
  -- Existing exact retries keep priority while their own scope stays valid.
  if recheck_priority then return 'recheck'; end if;

  insert into mintea_mail.handoffs
    (recipient_id, delivery_id, version, attempt, first_at, last_at, token_digest, address_binding, payload_digest,
      consents, admitted_attempts, feedback_reference)
  values (p_recipient_user_id, p_delivery_id, p_version, p_attempt, moment, moment, p_token_digest, binding, p_payload_digest,
    choices, array[p_attempt], encode(sha256(convert_to('mintea-mail:v1:' || p_delivery_id::text || ':' || p_version::text, 'UTF8')), 'hex'));
  perform mintea_mail.prune_handoffs(moment);
  return 'ready';
end;
$$;

-- A complaint can be untagged or for the same address on an earlier login.
-- Serialize by normalized address as well as by reader. A suppression writer
-- never acquires a reader or capacity lock after taking the address lock.
create function mintea_mail.lock_suppression_address() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('mintea-suppression:' || new.email, 0));
  return new;
end;
$$;
revoke all on function mintea_mail.lock_suppression_address() from public, anon, authenticated, service_role;
create trigger mail_lock_suppression_address before insert or update of email on public.notification_email_suppressions
  for each row execute function mintea_mail.lock_suppression_address();

create or replace function mintea_mail.reserve_capacity() returns trigger
language plpgsql set search_path = '' set lock_timeout = '1s' as $$
declare
  destination text;
  admitted timestamptz;
begin
  if new.admitted_attempts is null or
    (tg_op = 'UPDATE' and new.admitted_attempts is not distinct from old.admitted_attempts)
  then return new; end if;
  perform mintea_mail.check_capacity(new.access_notice, true);
  select lower(u.email) into destination from auth.users u where u.id = new.recipient_id;
  perform pg_advisory_xact_lock(hashtextextended('mintea-suppression:' || destination, 0));
  admitted := clock_timestamp();
  -- Read again after both waits. Roll back this entire claim if the
  -- earlier authorization became stale. The next pass uses the ordinary
  -- suppression or address-change path without spending another attempt.
  perform 1 from auth.users u
      where u.id = new.recipient_id and lower(u.email) = destination
        and u.email_confirmed_at is not null and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= admitted)
        and sha256(convert_to(new.delivery_id::text || ':' || new.version::text || ':' || destination, 'UTF8')) = new.address_binding
        and not exists (select 1 from public.notification_email_suppressions s where s.email = destination)
        and not exists (select 1 from public.account_deletion_requests where user_id = u.id)
      for share of u nowait;
  if not found or (tg_op = 'UPDATE' and new.first_at <= admitted - interval '23 hours') then
    raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
  end if;

  -- Membership changes do not take the reader mail lock. Pin the exact
  -- membership and source until commit without ever waiting on a writer
  -- behind the global capacity lock.
  if new.access_notice then
    perform 1 from mintea_mail.access_outbox j
      join public.profiles p on p.id = j.recipient_id and p.household_id = j.household_id
      join public.household_members m on m.user_id = p.id and m.household_id = j.household_id
        and m.membership_token = j.membership_token
      join public.notifications n on n.id = j.id and n.household_id = j.household_id
        and n.recipient_user_id = p.id and n.notification_kind = 'family-access' and n.resolved_at is null
      where j.id = new.delivery_id and j.recipient_id = new.recipient_id
        and j.state in ('pending','sending') and j.attempts = new.attempt - 1
        and j.created_at > admitted - interval '24 hours'
      for share of p,m,n nowait;
  else
    perform 1 from public.notification_deliveries d
      join public.notifications n on n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
      join public.profiles p on p.id = d.recipient_user_id and p.household_id = n.household_id
      join public.households h on h.id = p.household_id
      join public.household_members m on m.user_id = p.id and m.household_id = h.id
      join public.notification_preferences pref on pref.user_id = p.id and pref.notification_kind = n.notification_kind
        and pref.email_enabled and pref.email_consent_id = d.email_consent_id
      where d.id = new.delivery_id and d.recipient_user_id = new.recipient_id
        and d.notification_version = new.version and d.channel = 'email'
        and d.status = 'sending' and d.attempts = new.attempt
        and (tg_op = 'UPDATE' or n.occurred_at > admitted - interval '24 hours')
        and mintea_mail.alert_source_at(n.id,new.version,p.id,h.id,true,admitted,true) = 'ready'
        -- If Monday at nine passed in the queue, reselect with the new
        -- weekly reminder before a lower-priority first handoff.
        and not (tg_op = 'INSERT' and n.notification_kind <> 'weekly-review'
          and not (n.notification_kind = 'connection-health' and n.severity = 'critical')
          and (new.last_at at time zone h.timezone) < date_trunc('week', admitted at time zone h.timezone) + interval '9 hours'
          and (admitted at time zone h.timezone) >= date_trunc('week', admitted at time zone h.timezone) + interval '9 hours'
          and exists (select 1 from public.notification_preferences w
            where w.user_id = p.id and w.notification_kind = 'weekly-review' and w.email_enabled))
      for share of p,m,n,h,pref nowait;
  end if;
  if not found then
    raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
  end if;
  if tg_op = 'INSERT' then new.first_at := admitted; end if;
  new.last_at := admitted;
  return new;
exception when lock_not_available then
  raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
end;
$$;

create or replace function public.begin_notification_email_handoff(
  p_delivery_id uuid, p_recipient_user_id uuid, p_household_id uuid, p_version integer,
  p_attempt integer, p_email text, p_token_digest text, p_payload_digest text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  head jsonb;
  moment timestamptz;
  decision text;
begin
  if p_recipient_user_id is null or p_household_id is null or p_delivery_id is null
    or p_version is null or p_attempt is null or p_attempt not between 1 and 5
    or current_setting('transaction_isolation') <> 'read committed'
  then return 'skipped'; end if;
  -- A second dispatcher may have already processed this page or higher
  -- priority work may have arrived. Never claim a different reader's queue.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  -- The Auth lookup can straddle Monday at 09:00. Materialize the
  -- current review before a lower-priority item takes the daily slot.
  moment := clock_timestamp();
  if exists (select 1 from public.notification_preferences
    where user_id = p_recipient_user_id and notification_kind = 'weekly-review' and email_enabled)
  then
    perform public.refresh_weekly_review_notification(p_household_id, p_recipient_user_id, moment);
  end if;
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261228082000', revision = null
    where singleton and contract = '20261228081000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
