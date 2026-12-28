-- Rank a newly eligible bank condition even when its notification has not
-- been refreshed. Both reads use the same priority and state rules.
create function mintea_mail.higher_priority_connection_at(
  p_user_id uuid, p_household_id uuid, p_kind text, p_severity text, p_at timestamptz
) returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1
    from public.notification_preferences pref
    cross join lateral public.notification_connection_conditions(p_household_id, p_user_id, p_at) bank
    cross join lateral (values
      ('condition:connection-reconnect', bank.reconnect, case when bank.critical then 'critical' else 'warning' end),
      ('condition:connection-stale', bank.stale, 'warning')
    ) live(key, active, severity)
    left join public.notifications issue on issue.recipient_user_id = p_user_id and issue.notification_key = live.key
    left join public.notification_states state on state.user_id = p_user_id
      and state.household_id = p_household_id and state.notification_key = live.key
    where pref.user_id = p_user_id and pref.notification_kind = 'connection-health' and pref.email_enabled
      and live.active
      and (case when live.severity = 'critical' then 1 else 3 end) <
        (case when p_kind = 'connection-health' and p_severity = 'critical' then 1
          when p_kind = 'weekly-review' then 2
          when p_kind = 'connection-health' then 3 else 4 end)
      and (
        -- A new version of a closed condition clears old state. Escalation
        -- clears a read while preserving snoozes and permanent dismissals.
        (issue.id is null and state.read_at is null and state.dismissed_at is null
          and (state.dismissed_until is null or state.dismissed_until <= p_at))
        or (issue.notification_kind = 'connection-health' and issue.notification_class = 'condition'
          and (issue.resolved_at is not null or issue.household_id <> p_household_id
            or (issue.severity = 'warning' and live.severity = 'critical'
              and state.dismissed_at is null
              and (state.dismissed_until is null or state.dismissed_until <= p_at))))
      )
  );
$$;
revoke all on function mintea_mail.higher_priority_connection_at(uuid,uuid,text,text,timestamptz)
  from public, anon, authenticated, service_role;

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
    mintea_mail.higher_priority_connection_at(p.id, household.id, n.notification_kind, n.severity, moment)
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
  left join lateral public.notification_connection_conditions(household.id, p.id, moment) bank
    on n.notification_kind = 'connection-health'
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

create or replace function mintea_mail.reserve_capacity() returns trigger
language plpgsql set search_path = '' set lock_timeout = '1s' as $$
declare
  destination text;
  observed timestamptz;
  admitted timestamptz;
begin
  if new.admitted_attempts is null or
    (tg_op = 'UPDATE' and new.admitted_attempts is not distinct from old.admitted_attempts)
  then return new; end if;
  -- Preserve reader, job, capacity and address lock order. Spend the
  -- reservation only after the waits and final eligibility checks.
  perform 1 from mintea_mail.send_capacity where singleton for update;
  select lower(u.email) into destination from auth.users u where u.id = new.recipient_id;
  perform pg_advisory_xact_lock(hashtextextended('mintea-suppression:' || destination, 0));
  observed := clock_timestamp();
  -- Read again after both waits. Roll back this entire claim if the
  -- earlier authorization became stale. The next pass uses the ordinary
  -- suppression or address-change path without spending another attempt.
  perform 1 from auth.users u
      where u.id = new.recipient_id and lower(u.email) = destination
        and u.email_confirmed_at is not null and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= observed)
        and sha256(convert_to(new.delivery_id::text || ':' || new.version::text || ':' || destination, 'UTF8')) = new.address_binding
        and not exists (select 1 from public.notification_email_suppressions s where s.email = destination)
        and not exists (select 1 from public.account_deletion_requests where user_id = u.id)
      for share of u nowait;
  if not found or (tg_op = 'UPDATE' and new.first_at <= observed - interval '23 hours') then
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
        and j.created_at > observed - interval '24 hours'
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
        and (tg_op = 'UPDATE' or n.occurred_at > observed - interval '24 hours')
        and mintea_mail.alert_source_at(n.id,new.version,p.id,h.id,true,observed,true) = 'ready'
        -- A provider update can make a bank alert outrank this first
        -- handoff while capacity is locked. Exact retries keep their rank.
        and (tg_op = 'UPDATE' or not mintea_mail.higher_priority_connection_at(
          p.id, h.id, n.notification_kind, n.severity, observed))
        -- If Monday at nine passed in the queue, reselect with the new
        -- weekly reminder before a lower-priority first handoff.
        and not (tg_op = 'INSERT' and n.notification_kind <> 'weekly-review'
          and not (n.notification_kind = 'connection-health' and n.severity = 'critical')
          and (new.last_at at time zone h.timezone) < date_trunc('week', observed at time zone h.timezone) + interval '9 hours'
          and (observed at time zone h.timezone) >= date_trunc('week', observed at time zone h.timezone) + interval '9 hours'
          and exists (select 1 from public.notification_preferences w
            where w.user_id = p.id and w.notification_kind = 'weekly-review' and w.email_enabled))
      for share of p,m,n,h,pref nowait;
  end if;
  if not found then
    raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
  end if;
  perform mintea_mail.check_capacity(new.access_notice, true);
  -- The checker appends this attempt's timestamp while holding our row
  -- lock. Use that same sample for the receipt and the capacity windows.
  select capacity.recent[cardinality(capacity.recent)] into strict admitted
    from mintea_mail.send_capacity capacity where singleton;
  if tg_op = 'INSERT' then new.first_at := admitted; end if;
  new.last_at := admitted;
  return new;
exception when lock_not_available then
  raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228084000', revision = null
    where singleton and contract = '20261228083000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
