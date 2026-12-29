-- Optional sends require a separately reviewed sender. There is no default
-- review or backfill. Only the database operator can install or replace one.
create table mintea_mail.optional_sender_review (
  singleton boolean primary key check (singleton),
  review_id uuid not null,
  sender_identity uuid not null,
  sender text not null check (length(sender) between 5 and 254 and sender !~ '[[:cntrl:]]'),
  reply_to text not null check (length(reply_to) between 5 and 254 and reply_to ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'),
  legal_name text not null check (length(btrim(legal_name)) between 2 and 180 and legal_name !~ '[[:cntrl:]]'),
  postal_address text not null check (length(btrim(postal_address)) between 8 and 400 and postal_address !~ '[[:cntrl:]]'),
  app_origin text not null check (app_origin ~ '^https://[a-z0-9.-]+$'),
  project_origin text not null check (project_origin ~ '^https://[a-z0-9.-]+$'),
  evidence_reference text not null check (length(btrim(evidence_reference)) between 8 and 180 and evidence_reference !~ '[[:cntrl:]]'),
  reviewed_at timestamptz not null check (isfinite(reviewed_at)),
  approved_until timestamptz not null check (isfinite(approved_until) and approved_until > reviewed_at
    and approved_until <= reviewed_at + interval '744 hours')
);
alter table mintea_mail.optional_sender_review enable row level security;
revoke all on mintea_mail.optional_sender_review from public, anon, authenticated, service_role;

-- Replace the approval record with a new ID whenever the operator reviews
-- new evidence, a changed sender, or a new period.
create function mintea_mail.optional_sender_review_identity() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.review_id = old.review_id and new is distinct from old then
    raise exception 'Replace the optional email review ID for a changed approval.';
  end if;
  return new;
end;
$$;
revoke all on function mintea_mail.optional_sender_review_identity() from public, anon, authenticated, service_role;
create trigger optional_sender_review_identity before update on mintea_mail.optional_sender_review
  for each row execute function mintea_mail.optional_sender_review_identity();

create function public.read_optional_email_review() returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object('review_id', review_id, 'sender', sender, 'reply_to', reply_to,
    'legal_name', legal_name, 'postal_address', postal_address,
    'app_origin', app_origin, 'project_origin', project_origin)
  from mintea_mail.optional_sender_review
  where singleton and reviewed_at <= clock_timestamp() and approved_until > clock_timestamp();
$$;

-- Only the reviewed, public sender details shown at opt-in leave the schema.
create function public.read_optional_email_consent_offer() returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object('review_id', review_id, 'legal_name', legal_name,
    'reply_to', reply_to, 'postal_address', postal_address, 'disclosure', 'optional-alerts-v1')
  from mintea_mail.optional_sender_review
  where singleton and reviewed_at <= clock_timestamp() and approved_until > clock_timestamp();
$$;

-- Each grant records the copy version, topic, verified address and time.
-- The per-grant digest binds it to the mailbox without retaining another
-- copy of the address. Settings saved before this migration are still
-- visible and withdrawable, but do not authorize a send on their own.
create table mintea_mail.optional_consent (
  recipient_id uuid not null references auth.users(id) on delete cascade,
  topic text not null check (topic in ('budget','connection-health','family-membership','weekly-review')),
  consent_id uuid primary key,
  sender_identity uuid not null,
  disclosure text not null check (disclosure = 'optional-alerts-v1'),
  granted_at timestamptz not null check (isfinite(granted_at)),
  address_binding bytea not null check (octet_length(address_binding) = 32),
  ended_at timestamptz check (isfinite(ended_at) and ended_at >= granted_at)
);
create index optional_consent_recipient on mintea_mail.optional_consent(recipient_id, topic) where ended_at is null;
create index optional_consent_expiry on mintea_mail.optional_consent(ended_at) where ended_at is not null;
alter table mintea_mail.optional_consent enable row level security;
revoke all on mintea_mail.optional_consent from public, anon, authenticated, service_role;

create function mintea_mail.end_optional_consent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_schema = 'auth' then
    if new.email is distinct from old.email then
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
revoke all on function mintea_mail.end_optional_consent() from public, anon, authenticated, service_role;
create trigger optional_consent_end
  after update of email_enabled on public.notification_preferences for each row execute function mintea_mail.end_optional_consent();
create trigger optional_consent_address_change
  after update of email on auth.users for each row execute function mintea_mail.end_optional_consent();

create function public.consent_optional_notification_email(
  p_user_id uuid, p_household_id uuid, p_kind text, p_expected uuid, p_disclosure text, p_review_id uuid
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

-- Legacy Edge workers cannot authorize a provider request under this contract.
alter function public.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text) set schema mintea_mail;
revoke all on function mintea_mail.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text)
  from public, anon, authenticated, service_role;

create function public.begin_notification_email_handoff(
  p_delivery_id uuid, p_recipient_user_id uuid, p_household_id uuid, p_version integer,
  p_attempt integer, p_email text, p_token_digest text, p_payload_digest text, p_sender_review_id uuid
) returns text language plpgsql security definer set search_path = '' as $$
declare
  decision text;
  review_until timestamptz;
  identity_id uuid;
begin
  select approved_until, sender_identity into review_until, identity_id from mintea_mail.optional_sender_review
    where singleton and review_id = p_sender_review_id and reviewed_at <= clock_timestamp()
      and approved_until > clock_timestamp() for share;
  if not found then
    raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '3600';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  begin
    decision := mintea_mail.begin_notification_email_handoff(p_delivery_id,p_recipient_user_id,p_household_id,p_version,
      p_attempt,p_email,p_token_digest,p_payload_digest);

    if decision <> 'ready' then return decision; end if;
    -- The original reservation holds the delivery, membership and confirmed
    -- address through commit. Check after its capacity and address waits.
    if review_until <= clock_timestamp() then
      raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '3600';
    end if;
    if not exists (
      select 1 from public.notification_deliveries d
      join public.notifications n on n.id = d.notification_id
      join mintea_mail.optional_consent c on c.consent_id = d.email_consent_id
        and c.recipient_id = d.recipient_user_id and c.topic = n.notification_kind
      where d.id = p_delivery_id and d.recipient_user_id = p_recipient_user_id and d.notification_version = p_version
        and c.ended_at is null and c.sender_identity = identity_id and c.disclosure = 'optional-alerts-v1'
        and c.address_binding = sha256(convert_to(c.consent_id::text || ':' || p_email, 'UTF8'))
    ) then raise sqlstate 'MT901'; end if;
    return 'ready';
  exception when sqlstate 'MT901' then
    -- Unwind the capacity charge and receipt, keeping the reader lock. Retire
    -- only the still-matching optional version that lacked reviewed consent.
    update public.notification_deliveries set status = 'suppressed', last_error = 'Reviewed optional email consent unavailable'
      where id = p_delivery_id and recipient_user_id = p_recipient_user_id and notification_version = p_version
        and channel = 'email' and status in ('pending','failed') and attempts = p_attempt - 1;
    return 'suppressed';
  end;
end;
$$;

-- Seventy-five continuous days provide a margin after the most recent
-- admitted attempt. A correlated delivery receipt can extend the window.
create function mintea_mail.optional_withdrawal_until(h mintea_mail.handoffs) returns timestamptz
language sql immutable set search_path = '' as $$
  select greatest(h.last_at, case when h.provider_outcome in ('delayed','delivered') then h.provider_outcome_at end)
    + interval '1800 hours';
$$;
revoke all on function mintea_mail.optional_withdrawal_until(mintea_mail.handoffs)
  from public, anon, authenticated, service_role;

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

  update mintea_mail.handoffs set token_digest = null, consents = null where token_digest = p_token_digest;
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

revoke all on function public.read_optional_email_review(),
  public.read_optional_email_consent_offer(),
  public.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text,uuid),
  public.consent_optional_notification_email(uuid,uuid,text,uuid,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_optional_email_review(),
  public.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text,uuid) to service_role;
grant execute on function public.read_optional_email_consent_offer(),
  public.consent_optional_notification_email(uuid,uuid,text,uuid,text,uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228090000', revision = null
    where singleton and contract = '20261228085700';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
