-- Optional email choices travel with the verified inbox the reader saw.
-- The Auth row is already locked during an address change. The opt-in
-- procedure takes a NOWAIT lock on that same row before saving a grant.
-- Do not wait on the recipient advisory lock from this Auth trigger.
create or replace function mintea_mail.end_optional_consent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_schema = 'auth' then
    if new.email is distinct from old.email then
      -- Cover off and absent choices too. A draft opened before a change
      -- cannot be used even if the reader later restores the same address.
      -- Preserve the in-app switches, quiet hours and reporting time zone.
      insert into public.notification_preferences as pref
        (user_id, notification_kind, in_app_enabled, email_enabled, timezone, email_choice_version)
      select old.id, topic, topic <> 'weekly-review', false, h.timezone, gen_random_uuid()
        from public.profiles p join public.households h on h.id = p.household_id
        cross join unnest(array['budget','connection-health','family-membership','weekly-review']) topic
        where p.id = old.id order by topic
      on conflict (user_id,notification_kind) do update
        set email_enabled = false, email_choice_version = excluded.email_choice_version;

      -- Opt-out locks the preference before its grant. Take that same
      -- order here. The preference trigger has retired matching grants.
      -- Close any remaining evidence even if the profile no longer exists.
      update mintea_mail.optional_consent set ended_at = clock_timestamp()
        where recipient_id = old.id and ended_at is null;
    end if;
  elsif old.email_consent_id is distinct from new.email_consent_id then
    update mintea_mail.optional_consent set ended_at = clock_timestamp()
      where consent_id = old.email_consent_id and ended_at is null;
  end if;
  return new;
end;
$$;

create or replace function mintea_mail.legacy_email_choice() returns trigger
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
    -- A filtered PATCH can visit the enabled preferences in any order
    -- before filling missing topics. Pin this reader's Auth row before
    -- touching any preference. Address confirmation never waits on the
    -- reader advisory lock and cannot interleave the two statements.
    perform 1 from auth.users where id = reader for share;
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

create or replace function public.unsubscribe_notification_email(p_token_digest text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid;
  choices jsonb;
  zone text;
begin
  if p_token_digest is null or p_token_digest !~ '^[a-f0-9]{64}$' then return false; end if;
  select h.recipient_id into recipient from mintea_mail.handoffs h where h.token_digest = p_token_digest;
  if not found then return false; end if;

  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || recipient::text, 0));
  -- Like a legacy PATCH, the selective update and the missing-topic
  -- insert must run against one inbox. Lock it before either operation,
  -- then verify the live link and exact address again below.
  perform 1 from auth.users where id = recipient for share;
  if not found then return false; end if;
  select h.consents into choices from mintea_mail.handoffs h join auth.users u on u.id = h.recipient_id
  where h.recipient_id = recipient and h.token_digest = p_token_digest and not h.access_notice
    and mintea_mail.optional_withdrawal_until(h) > clock_timestamp()
    and h.address_binding = sha256(convert_to(h.delivery_id::text || ':' || h.version::text || ':' || lower(u.email), 'UTF8'))
  for update of h;
  if not found then return false; end if;

  update public.notification_preferences set email_enabled = false
    where user_id = recipient and email_enabled
      and notification_kind in ('connection-health','budget','family-membership','weekly-review')
      and email_consent_id::text = choices->>notification_kind;

  -- Fence already open opt-in forms for disabled or absent topics. Keep a
  -- genuinely new choice enabled, and never change versions on a retry.
  select h.timezone into zone from public.profiles p join public.households h on h.id = p.household_id
    where p.id = recipient;
  if found then
    insert into public.notification_preferences as pref
      (user_id, notification_kind, in_app_enabled, timezone, email_choice_version)
    select recipient, topic, topic <> 'weekly-review', zone, gen_random_uuid()
      from unnest(array['budget','connection-health','family-membership','weekly-review']) topic order by topic
    on conflict (user_id,notification_kind) do update
      set email_choice_version = excluded.email_choice_version where not pref.email_enabled;
  end if;

  update mintea_mail.handoffs set token_digest = null, consents = null, provider_sent_at = null, withdrawal_extended_at = null
    where token_digest = p_token_digest;
  return true;
end;
$$;

create or replace function public.record_notification_email_outcome(
  p_provider_id uuid, p_email text, p_outcome text, p_occurred_at timestamptz, p_reference text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  reader uuid;
  pending boolean;
  matched mintea_mail.handoffs%rowtype;
  moment timestamptz;
  accepted boolean;
  -- In a timestamp tie, preserve evidence of a delivery problem.
  outcome_order constant text[] := array['delayed','delivered','suppressed','failed'];
begin
  if p_provider_id is null or p_email is null or length(p_email) not between 3 and 254
    or p_email <> lower(p_email) or p_email !~ '^[^@[:space:]]+@[^@[:space:]]+$'
    or p_outcome is null or p_outcome not in ('sent','delivered','delayed','failed','suppressed')
    or p_occurred_at is null or not isfinite(p_occurred_at)
    or p_occurred_at > clock_timestamp() + interval '5 minutes'
    or (p_reference is not null and p_reference !~ '^[a-f0-9]{64}$')
  then return 'acknowledged'; end if;

  if p_reference is null then
    -- One snapshot covers acceptance committing concurrently. An untagged
    -- callback cannot establish a provider ID using the address alone.
    select (select h.recipient_id from mintea_mail.handoffs h where h.provider_id = p_provider_id),
      exists (select 1 from mintea_mail.handoffs h where h.provider_id is null
        and h.last_at > clock_timestamp() - interval '23 hours'
        and p_occurred_at >= h.first_at - interval '5 minutes'
        and h.address_binding = sha256(convert_to(h.delivery_id::text || ':' || h.version::text || ':' || p_email, 'UTF8')))
      into reader, pending;
    if reader is null then return case when pending then 'retry' else 'acknowledged' end; end if;
  else
    select h.recipient_id into reader from mintea_mail.handoffs h where h.feedback_reference = p_reference;
    if not found then return 'acknowledged'; end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || reader::text, 0));
  moment := clock_timestamp();
  select h.* into matched from mintea_mail.handoffs h
    where h.recipient_id = reader
      and case when p_reference is null then h.provider_id = p_provider_id else h.feedback_reference = p_reference end
      and (h.provider_id is null or h.provider_id = p_provider_id)
      and h.address_binding = sha256(convert_to(h.delivery_id::text || ':' || h.version::text || ':' || p_email, 'UTF8'))
      -- A matched delay or send may have already kept this optional
      -- receipt live past day 90. Use the same deadline as cleanup.
      and (h.last_at > moment - interval '2160 hours'
        or (h.token_digest is not null and mintea_mail.optional_withdrawal_until(h) > moment))
      and p_occurred_at >= h.first_at - interval '5 minutes'
    for update;
  if not found then return 'acknowledged'; end if;

  if p_outcome = 'sent' and (matched.token_digest is null or
    mintea_mail.optional_withdrawal_until(matched) <= moment) then return 'acknowledged'; end if;

  if matched.provider_id is null then
    if p_reference is null or matched.payload_digest is null or not mintea_mail.pending_acceptance_current(matched, moment)
      or exists (select 1 from mintea_mail.handoffs h where h.provider_id = p_provider_id)
    then return 'acknowledged'; end if;
    -- A signed, exactly matched lifecycle event can recover a lost provider
    -- reply. Close the original accepted attempt, including if the delivery
    -- itself failed. Never resurrect a replaced optional outbox version.
    begin
      if matched.access_notice then
        update mintea_mail.handoffs h set provider_id = p_provider_id
          where h.recipient_id = reader and h.delivery_id = matched.delivery_id and h.version = matched.version
            and h.provider_id is null;
        accepted := found;
        update mintea_mail.access_outbox set state = 'sent'
          where id = matched.delivery_id and recipient_id = reader and state in ('pending','sending');
      else
        accepted := public.accept_notification_email_handoff(matched.delivery_id, reader, matched.version, matched.attempt, p_provider_id);
      end if;
    exception when unique_violation then
      -- The same provider ID may have been bound to another receipt first.
      return 'acknowledged';
    end;
    if accepted is not true then return 'retry'; end if;
  end if;

  -- A signed send report is distinct from admission, provider API
  -- acceptance, and delivery. Count its event time, never callback time.
  if p_outcome = 'sent' then
    update mintea_mail.handoffs h set provider_sent_at = p_occurred_at
      where h.recipient_id = reader and h.delivery_id = matched.delivery_id and h.version = matched.version
        and h.provider_id = p_provider_id and h.token_digest is not null
        and (h.provider_sent_at is null or h.provider_sent_at < p_occurred_at);
    return 'acknowledged';
  end if;

  -- A status correction cannot shorten a granted extension. Older
  -- events and retries never restart the clock or revive an expired link.
  if p_outcome in ('delayed','delivered') and matched.token_digest is not null
    and mintea_mail.optional_withdrawal_until(matched) > moment
    and p_occurred_at > greatest(matched.last_at, matched.withdrawal_extended_at) then
    update mintea_mail.handoffs h set withdrawal_extended_at = p_occurred_at
      where h.recipient_id = reader and h.delivery_id = matched.delivery_id and h.version = matched.version
        and h.provider_id = p_provider_id and h.token_digest is not null;
  end if;

  update mintea_mail.handoffs h
    set provider_outcome = p_outcome, provider_outcome_at = p_occurred_at
    where h.recipient_id = reader and h.delivery_id = matched.delivery_id and h.version = matched.version
      and h.provider_id = p_provider_id
      and case
        when h.provider_outcome is null then true
        when p_outcome = 'delayed' and h.provider_outcome <> 'delayed' then false
        when h.provider_outcome = 'delayed' and p_outcome <> 'delayed' then true
        else (p_occurred_at, array_position(outcome_order, p_outcome)) >
          (h.provider_outcome_at, array_position(outcome_order, h.provider_outcome))
      end;
  return 'acknowledged';
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261229012000', revision = null
    where singleton and contract = '20261229002000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
