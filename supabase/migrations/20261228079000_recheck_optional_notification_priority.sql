-- Materialize a newly eligible bank event before a lower-priority email takes its slot.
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
    case when pref.quiet_hours_start is null and pref.quiet_hours_end is null then false
      when pref.quiet_hours_start is null or pref.quiet_hours_end is null or zone.name is null then true
      when pref.quiet_hours_start < pref.quiet_hours_end then
        local.time >= pref.quiet_hours_start and local.time < pref.quiet_hours_end
      else local.time >= pref.quiet_hours_start or local.time < pref.quiet_hours_end end,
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261228079000', revision = null
    where singleton and contract = '20261228078000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
