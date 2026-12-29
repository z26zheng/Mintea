-- Optional email choices travel with the verified inbox the reader saw.
-- The Auth row is already locked during an address change. The opt-in
-- procedure takes a NOWAIT lock on that same row before saving a grant.
-- Do not wait on the recipient advisory lock from this Auth trigger.
create or replace function mintea_mail.end_optional_consent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_schema = 'auth' then
    if new.email is distinct from old.email then
      update mintea_mail.optional_consent set ended_at = clock_timestamp()
        where recipient_id = old.id and ended_at is null;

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
    end if;
  elsif old.email_consent_id is distinct from new.email_consent_id then
    update mintea_mail.optional_consent set ended_at = clock_timestamp()
      where consent_id = old.email_consent_id and ended_at is null;
  end if;
  return new;
end;
$$;

-- Reflect a previous address withdrawal in Settings without touching an
-- independent later grant or any of the other delivery channels.
update public.notification_preferences p set email_enabled = false
  where p.email_enabled and exists (
    select from mintea_mail.optional_consent c
      where c.recipient_id = p.user_id and c.topic = p.notification_kind
        and c.consent_id = p.email_consent_id and c.ended_at is not null
  );

-- The email shown at the time of choosing is compared here only. No raw
-- address is added to consent history. A stale client may still opt out.
drop function public.consent_optional_notification_email(uuid,uuid,text,uuid,text,uuid);

create or replace function public.consent_optional_notification_email(
  p_user_id uuid, p_household_id uuid, p_kind text, p_expected uuid, p_disclosure text, p_review_id uuid,
  p_expected_email text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  recipient text;
  grant_id uuid;
  identity_id uuid;
  offer_until timestamptz;
begin
  if auth.uid() is null or auth.uid() is distinct from p_user_id then
    raise exception 'Verify your account before changing alert emails.' using errcode = '42501';
  end if;
  if p_kind is null or p_disclosure is distinct from 'optional-alerts-v1' then
    raise exception 'Review the current optional email choices.' using errcode = '22023';
  end if;
  select sender_identity, approved_until into identity_id, offer_until from mintea_mail.optional_sender_review
    where singleton and review_id = p_review_id and reviewed_at <= clock_timestamp()
      and approved_until > clock_timestamp() for share;
  if not found then raise exception 'Review the current optional email choices.' using errcode = '40001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_user_id::text, 0));
  select lower(u.email) into recipient from auth.users u
    where u.id = p_user_id and u.email_confirmed_at is not null and u.deleted_at is null
      and u.email ~ '^[^@[:space:]]+@[^@[:space:]]+$' for share of u nowait;
  if not found then raise exception 'Verify your email address.' using errcode = '42501'; end if;
  if lower(p_expected_email) is distinct from recipient then
    raise exception 'Your email address changed. Review your saved choices.' using errcode = '40001';
  end if;
  perform public.set_alert_email_preference(p_user_id,p_household_id,p_kind,true,p_expected);
  if offer_until <= clock_timestamp() then raise exception 'Review the current optional email choices.' using errcode = '40001'; end if;
  select p.email_consent_id into strict grant_id from public.notification_preferences p
    where p.user_id = p_user_id and p.notification_kind = p_kind and p.email_enabled;
  insert into mintea_mail.optional_consent(recipient_id,topic,consent_id,sender_identity,disclosure,granted_at,address_binding)
    values (p_user_id,p_kind,grant_id,identity_id,p_disclosure,clock_timestamp(),
      sha256(convert_to(grant_id::text || ':' || recipient, 'UTF8')))
    on conflict (consent_id) do nothing;
  if not exists (select 1 from mintea_mail.optional_consent
    where consent_id = grant_id and sender_identity = identity_id and ended_at is null) then
    raise exception 'Turn this email topic off before choosing it again.' using errcode = '40001';
  end if;
exception when lock_not_available then
  raise exception 'Your email address changed. Review your saved choices.' using errcode = '40001';
end;
$$;
revoke all on function public.consent_optional_notification_email(uuid,uuid,text,uuid,text,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.consent_optional_notification_email(uuid,uuid,text,uuid,text,uuid,text) to authenticated;

-- Delivery status can be corrected by a subsequent failure. Keep only the
-- most recent qualifying extension on an unused optional link, so later
-- feedback cannot shorten the time already promised to the reader.
alter table mintea_mail.handoffs
  add column provider_sent_at timestamptz,
  add column withdrawal_extended_at timestamptz,
  add constraint mail_sent_time check (provider_sent_at is null or
    (token_digest is not null and provider_id is not null and isfinite(provider_sent_at))),
  add constraint mail_withdrawal_extension check (withdrawal_extended_at is null or
    (token_digest is not null and provider_id is not null and isfinite(withdrawal_extended_at)));

-- Carry forward any deadline granted by the previous release. Never
-- infer a send from a queue timestamp or recreate a missing credential.
update mintea_mail.handoffs set withdrawal_extended_at = provider_outcome_at
  where token_digest is not null and provider_outcome in ('delayed','delivered')
    and provider_outcome_at > last_at;

create or replace function mintea_mail.optional_withdrawal_until(h mintea_mail.handoffs) returns timestamptz
language sql immutable set search_path = '' as $$
  select greatest(h.last_at, h.provider_sent_at, h.withdrawal_extended_at)
    + interval '1800 hours';
$$;

-- Until the original proof is pruned, a signed tag and the matching
-- address can recover a missing acceptance response. Access notices and
-- consumed links retain the earlier, shorter recovery period.
create function mintea_mail.pending_acceptance_current(h mintea_mail.handoffs, moment timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select h.last_at > moment - interval '1080 hours'
    or (h.token_digest is not null and mintea_mail.optional_withdrawal_until(h) > moment);
$$;
revoke all on function mintea_mail.pending_acceptance_current(mintea_mail.handoffs,timestamptz)
  from public, anon, authenticated, service_role;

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
      and h.last_at > moment - interval '2160 hours'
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

create or replace function public.record_tagged_notification_email_feedback(
  p_provider_id uuid, p_email text, p_reason text, p_reference text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  reader uuid;
  matched mintea_mail.handoffs%rowtype;
begin
  if p_provider_id is null or p_email is null or length(p_email) not between 3 and 254 or p_email <> lower(p_email)
    or p_reason is null or p_reason not in ('hard-bounce','complaint') or p_reference is null
    or p_reference !~ '^[a-f0-9]{64}$' then return 'acknowledged'; end if;
  select recipient_id into reader from mintea_mail.handoffs where feedback_reference = p_reference;
  if not found then return 'acknowledged'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || reader::text, 0));
  update mintea_mail.handoffs h set provider_id = p_provider_id
    where h.recipient_id = reader and h.feedback_reference = p_reference
      and h.address_binding = sha256(convert_to(h.delivery_id::text || ':' || h.version::text || ':' || p_email, 'UTF8'))
      and (h.provider_id = p_provider_id or (h.provider_id is null and h.payload_digest is not null
        and mintea_mail.pending_acceptance_current(h, clock_timestamp())
        and not exists (select 1 from mintea_mail.handoffs other where other.provider_id = p_provider_id)))
    returning h.* into matched;
  if not found then return 'acknowledged'; end if;

  -- A permanent bounce or complaint proves provider acceptance, not inbox
  -- delivery. Stop retries without resurrecting a withdrawn or replaced row.
  if matched.access_notice then
    update mintea_mail.access_outbox set state = 'sent'
      where id = matched.delivery_id and recipient_id = reader and state in ('pending','sending');
  else
    update public.notification_deliveries
      set status = 'sent', provider_id = p_provider_id::text, sent_at = matched.last_at, last_error = null
      where id = matched.delivery_id and recipient_user_id = reader and notification_version = matched.version
        and channel = 'email' and status in ('pending','failed','sending');
  end if;
  return public.record_notification_email_feedback(p_provider_id, p_email, p_reason);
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

create or replace function mintea_mail.prune_handoffs(moment timestamptz)
returns integer language plpgsql set search_path = '' as $$
declare
  minimized integer;
  purged integer;
  retired_consents integer;
begin
  update mintea_mail.handoffs h set token_digest = null, consents = null, payload_digest = null,
      provider_sent_at = null, withdrawal_extended_at = null,
      provider_outcome = case when h.last_at > moment - interval '2160 hours' then h.provider_outcome end,
      provider_outcome_at = case when h.last_at > moment - interval '2160 hours' then h.provider_outcome_at end
    where (h.recipient_id,h.delivery_id,h.version) in (
      select e.recipient_id,e.delivery_id,e.version from mintea_mail.handoffs e where e.provider_id is not null
        and ((e.token_digest is null and e.last_at <= moment - interval '1080 hours')
          or (e.token_digest is not null and mintea_mail.optional_withdrawal_until(e) <= moment))
        and (e.payload_digest is not null or
          (e.provider_outcome is not null and e.last_at <= moment - interval '2160 hours'))
      order by e.last_at limit 50 for update skip locked
    );
  get diagnostics minimized = row_count;

  delete from mintea_mail.handoffs h where (h.recipient_id,h.delivery_id,h.version) in (
    select e.recipient_id,e.delivery_id,e.version from mintea_mail.handoffs e
    where (e.token_digest is null or mintea_mail.optional_withdrawal_until(e) <= moment)
      and e.last_at <= moment - case when e.provider_id is null then interval '1080 hours' else interval '2160 hours' end
      and (e.provider_id is null or not exists (
        select 1 from public.notification_deliveries sent where sent.id = e.delivery_id
          and sent.recipient_user_id = e.recipient_id and sent.notification_version = e.version
          and sent.channel = 'email' and sent.status = 'sent' and sent.provider_id = e.provider_id::text
      ))
    order by e.last_at limit 50 for update skip locked
  );
  get diagnostics purged = row_count;

  delete from mintea_mail.optional_consent c where c.consent_id in (
    select expired.consent_id from mintea_mail.optional_consent expired
      where expired.ended_at <= moment - interval '2160 hours' and not exists (
        select 1 from mintea_mail.handoffs h where h.recipient_id = expired.recipient_id
          and h.consents->>expired.topic = expired.consent_id::text
      )
      order by expired.ended_at limit 50 for update skip locked
  );
  get diagnostics retired_consents = row_count;
  -- Include this batch so a quiet inbox cannot conceal a consent backlog
  -- from the scheduled service's existing receipts_changed counter.
  return minimized + purged + retired_consents;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261229000500', revision = null
    where singleton and contract = '20261228090000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
