-- Keep the recipient's optional mail allowance independent of outbox reuse,
-- a change of Family and the timing of an unsubscribe or provider callback.
create schema mintea_mail;
revoke all on schema mintea_mail from public, anon, authenticated, service_role;

create table mintea_mail.handoffs (
  recipient_id uuid not null references auth.users (id) on delete cascade,
  delivery_id uuid not null,
  version integer not null constraint mail_version check (version > 0),
  attempt integer not null constraint mail_attempt check (attempt >= 0),
  first_at timestamptz not null,
  last_at timestamptz not null constraint mail_window check (last_at >= first_at),
  token_digest text unique constraint mail_token check (token_digest ~ '^[a-f0-9]{64}$'),
  address_binding bytea constraint mail_address check (octet_length(address_binding) = 32),
  payload_digest text constraint mail_payload check (payload_digest ~ '^[a-f0-9]{64}$'),
  consents jsonb,
  provider_id uuid unique,
  feedback_reference text unique,
  admitted_attempts integer[],
  bounced_at timestamptz,
  complained_at timestamptz,
  access_notice boolean not null default false,
  primary key (recipient_id, delivery_id, version),
  -- A lookup failure can consume an attempt without ever authorizing a POST.
  -- Preserve the exact set so a late success is accepted only for a real handoff.
  constraint mail_admitted check (
    (admitted_attempts is null) = (address_binding is null)
    and (admitted_attempts is null or (
      cardinality(admitted_attempts) between 1 and 5 and admitted_attempts <@ array[1,2,3,4,5]
      and admitted_attempts[cardinality(admitted_attempts)] = attempt))),
  constraint mail_reference check ((feedback_reference is null) = (address_binding is null)
    and (feedback_reference is null or feedback_reference =
      encode(sha256(convert_to('mintea-mail:v1:' || delivery_id::text || ':' || version::text, 'UTF8')), 'hex'))),
  constraint mail_access_notice check (not access_notice or token_digest is null),
  constraint mail_consent check ((token_digest is null) = (consents is null)),
  constraint mail_evidence check ((address_binding is null) = (payload_digest is null and provider_id is null)
    and (token_digest is null or payload_digest is not null))
);
alter table mintea_mail.handoffs enable row level security;
revoke all on mintea_mail.handoffs from public, anon, authenticated, service_role;
create index mail_recipient_window on mintea_mail.handoffs (recipient_id, last_at desc);
create index mail_expiry on mintea_mail.handoffs (last_at);

-- Preserve recent sends and uncertain attempts through the cutover. Never
-- retry a pre-cutover provider key with the new subject, headers or body.
insert into mintea_mail.handoffs (recipient_id, delivery_id, version, attempt, first_at, last_at)
select d.recipient_user_id, d.id, d.notification_version, d.attempts, t.handoff, t.handoff
from public.notification_deliveries d
cross join lateral (select greatest(d.sent_at, d.weekly_first_handoff_at,
  case when d.attempts > 0 then d.updated_at end) as handoff) t
where d.channel = 'email' and t.handoff > statement_timestamp() - interval '168 hours';

-- Assign a fresh, server-owned identifier on each affirmative choice.
-- Record it at enqueue, including on a new version of a reused connection
-- row. Timestamps alone cannot distinguish two overlapping transactions.
alter table public.notification_preferences add column email_consent_id uuid;
alter table public.notification_deliveries add column email_consent_id uuid;
update public.notification_preferences set email_consent_id = gen_random_uuid() where email_enabled;
update public.notification_deliveries set status = 'suppressed', last_error = 'Alert predates consent tracking'
  where channel = 'email' and status in ('pending','failed','sending');

create function mintea_mail.assign_consent()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not new.email_enabled then
    new.email_consent_id := null;
  elsif tg_op = 'INSERT' or not old.email_enabled
     or old.user_id <> new.user_id or old.notification_kind <> new.notification_kind then
    new.email_consent_id := gen_random_uuid();
  else
    new.email_consent_id := old.email_consent_id;
  end if;
  return new;
end;
$$;
revoke all on function mintea_mail.assign_consent() from public, anon, authenticated, service_role;
create trigger notification_preferences_assign_consent before insert or update on public.notification_preferences
  for each row execute function mintea_mail.assign_consent();

create function mintea_mail.bind_consent()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.notification_version = new.notification_version
     and old.recipient_user_id = new.recipient_user_id and old.notification_id = new.notification_id then
    new.email_consent_id := old.email_consent_id;
  else
    select p.email_consent_id into new.email_consent_id
    from public.notifications n join public.notification_preferences p
      on p.user_id = n.recipient_user_id and p.notification_kind = n.notification_kind
    where n.id = new.notification_id and n.version = new.notification_version
      and n.recipient_user_id = new.recipient_user_id and p.email_enabled;
  end if;
  return new;
end;
$$;
revoke all on function mintea_mail.bind_consent() from public, anon, authenticated, service_role;
create trigger notification_deliveries_bind_consent before insert or update on public.notification_deliveries
  for each row execute function mintea_mail.bind_consent();

-- Trigger functions never need direct API execution, including for older
-- installations that used the default PUBLIC execute privilege.
revoke all on function public.enqueue_notification_email(), public.suppress_handled_weekly_review_email()
  from public, anon, authenticated, service_role;

-- Old workers cannot authorize a provider call without the new reservation.
revoke execute on function public.cancel_disabled_alert_email(),
  public.notification_dispatch_status(uuid,uuid,integer,integer,text),
  public.begin_weekly_review_email_handoff(uuid,uuid,integer,integer,text) from service_role;

-- Rank globally before limiting the page. Only an earlier provider handoff,
-- not a failed address lookup or a wait for quiet hours, gets retry priority.
create function mintea_mail.due(p_recipient_user_id uuid, p_household_id uuid, p_at timestamptz)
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
    order by priority, d.created_at, d.id limit 25
  ) page;
$$;

create function public.notification_email_page(p_recipient_user_id uuid, p_household_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  update public.notification_deliveries d
    set status = case when d.attempts < 5 then 'failed' else 'suppressed' end,
      last_error = 'Email attempt abandoned'
    from public.notifications n join public.profiles p
      on p.id = n.recipient_user_id and p.household_id = n.household_id
    where d.notification_id = n.id and n.household_id = p_household_id
      and p.id = p_recipient_user_id and d.recipient_user_id = p.id and d.channel = 'email'
      and d.status = 'sending' and d.updated_at < clock_timestamp() - interval '15 minutes';
  return mintea_mail.due(p_recipient_user_id, p_household_id, clock_timestamp());
end;
$$;

create function mintea_mail.prune_handoffs(moment timestamptz)
returns integer language plpgsql set search_path = '' as $$
declare
  minimized integer;
  purged integer;
begin
  -- Expire unsubscribe evidence separately from feedback correlation. Keep
  -- accepted receipts while the exact sent version exists, and for at least
  -- 90 days from handoff if the outbox row is deleted or reused.
  update mintea_mail.handoffs h set token_digest = null, consents = null, payload_digest = null
    where (h.recipient_id,h.delivery_id,h.version) in (
      select expired.recipient_id,expired.delivery_id,expired.version from mintea_mail.handoffs expired
      where expired.last_at <= moment - interval '45 days' and expired.provider_id is not null
        and expired.payload_digest is not null
      order by expired.last_at limit 50 for update skip locked
    );
  get diagnostics minimized = row_count;
  delete from mintea_mail.handoffs h where (h.recipient_id,h.delivery_id,h.version) in (
    select expired.recipient_id,expired.delivery_id,expired.version from mintea_mail.handoffs expired
    where expired.last_at <= moment - case when expired.provider_id is null then interval '45 days' else interval '90 days' end
      and (expired.provider_id is null or not exists (
        select 1 from public.notification_deliveries sent where sent.id = expired.delivery_id
          and sent.recipient_user_id = expired.recipient_id and sent.notification_version = expired.version
          and sent.channel = 'email' and sent.status = 'sent' and sent.provider_id = expired.provider_id::text
      ))
    order by expired.last_at limit 50 for update skip locked
  );
  get diagnostics purged = row_count;
  return minimized + purged;
end;
$$;
revoke all on function mintea_mail.prune_handoffs(timestamptz) from public, anon, authenticated, service_role;

-- This helper is private. The only worker entry point first locks the reader,
-- verifies the head of the queue and claims that exact version and attempt.
create function mintea_mail.reserve(
  p_delivery_id uuid, p_recipient_user_id uuid, p_household_id uuid, p_version integer,
  p_attempt integer, p_email text, p_token_digest text, p_payload_digest text
) returns text language plpgsql set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  prior mintea_mail.handoffs%rowtype;
  binding bytea;
  happened timestamptz;
  quiet boolean;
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
  select n.occurred_at,
    case when pref.quiet_hours_start is null and pref.quiet_hours_end is null then false
      when pref.quiet_hours_start is null or pref.quiet_hours_end is null or zone.name is null then true
      when pref.quiet_hours_start < pref.quiet_hours_end then
        local.time >= pref.quiet_hours_start and local.time < pref.quiet_hours_end
      else local.time >= pref.quiet_hours_start or local.time < pref.quiet_hours_end end,
    (select jsonb_object_agg(c.notification_kind, c.email_consent_id) from public.notification_preferences c
      where c.user_id = p_recipient_user_id and c.email_enabled and c.email_consent_id is not null
        and c.notification_kind in ('connection-health','budget','family-membership','weekly-review'))
  into happened, quiet, choices
  from public.notification_deliveries d
  join public.notifications n on n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
  join public.profiles p on p.id = n.recipient_user_id and p.household_id = n.household_id
  join public.households household on household.id = p.household_id
  join public.household_members member on member.user_id = p.id and member.household_id = household.id
  join auth.users u on u.id = p.id
  join public.notification_preferences pref on pref.user_id = p.id and pref.notification_kind = n.notification_kind
  left join public.notification_states state on state.user_id = p.id and state.household_id = n.household_id
    and state.notification_key = n.notification_key
  left join pg_catalog.pg_timezone_names zone on zone.name = pref.timezone
  cross join lateral (select (moment at time zone zone.name)::time as time) local
  where d.id = p_delivery_id and p.id = p_recipient_user_id and n.household_id = p_household_id
    and d.channel = 'email' and d.status = 'sending' and d.attempts = p_attempt
    and d.notification_version = p_version and d.available_at <= moment and n.version = p_version
    and lower(u.email) = p_email and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until <= moment)
    and pref.email_enabled and pref.email_consent_id = d.email_consent_id
    and not exists (select 1 from public.account_deletion_requests r where r.user_id = p.id)
    and not exists (select 1 from public.notification_email_suppressions s where s.email = p_email)
    and n.resolved_at is null and state.read_at is null and state.dismissed_at is null
    and (state.dismissed_until is null or state.dismissed_until <= moment)
    and case n.notification_kind
      when 'family-membership' then true
      when 'weekly-review' then exists (
        select 1 from public.weekly_review_reminder_window(household.timezone, moment) bounds
        where bounds.available and n.weekly_review_week = bounds.week_start)
      when 'budget' then n.budget_month = date_trunc('month', moment at time zone household.timezone)::date
        and n.budget_account_ids <@ array(
          select account.id from public.accounts account where account.household_id = household.id
            and account.deleted_at is null and (account.visibility = 'family' or account.owner_user_id = p.id))
      when 'connection-health' then public.notification_connection_condition_is_current(
        n.notification_key, household.id, p.id, moment)
      else false end;
  if not found then return 'suppressed'; end if;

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

create function public.begin_notification_email_handoff(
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

  if p_email is null then
    update public.notification_deliveries
      set status = case when p_attempt >= 5 then 'suppressed' else 'failed' end,
        last_error = 'A verified recipient email is unavailable',
        available_at = clock_timestamp() + interval '1 minute' * (2 ^ (p_attempt - 1))
      where id = p_delivery_id;
    return 'failed';
  end if;

  decision := mintea_mail.reserve(p_delivery_id, p_recipient_user_id, p_household_id, p_version,
    p_attempt, p_email, p_token_digest, p_payload_digest);
  if decision = 'ready' then return 'ready'; end if;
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

-- Save provider evidence even after opt-out, a connection reopening or
-- source retirement. Never make the replacement version look sent.
create function public.accept_notification_email_handoff(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer, p_provider_id uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_provider_id is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  update mintea_mail.handoffs set provider_id = p_provider_id
    where recipient_id = p_recipient_user_id and delivery_id = p_delivery_id and version = p_version
      and not access_notice
      and p_attempt = any(admitted_attempts) and (provider_id = p_provider_id or (provider_id is null and payload_digest is not null));
  if not found then return false; end if;
  update public.notification_deliveries
    set status = 'sent', provider_id = p_provider_id::text, sent_at = clock_timestamp(), last_error = null
    where id = p_delivery_id and recipient_user_id = p_recipient_user_id and notification_version = p_version
      and channel = 'email' and status in ('sending','failed','pending') and attempts >= p_attempt;
  return true;
end;
$$;

-- Consume exactly the choices visible at issuance. Neither a later opt-in
-- nor one committed after that snapshot can be disabled by an old email.
create function public.unsubscribe_notification_email(p_token_digest text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid;
  choices jsonb;
begin
  if p_token_digest is null or p_token_digest !~ '^[a-f0-9]{64}$' then return false; end if;
  select h.recipient_id into recipient from mintea_mail.handoffs h where h.token_digest = p_token_digest;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || recipient::text, 0));
  select h.consents into choices from mintea_mail.handoffs h
  join auth.users u on u.id = h.recipient_id
  where h.recipient_id = recipient and h.token_digest = p_token_digest
    and h.last_at > clock_timestamp() - interval '45 days'
    and h.address_binding = sha256(convert_to(h.delivery_id::text || ':' || h.version::text || ':' || lower(u.email), 'UTF8'))
  for update of h;
  if not found then return false; end if;

  update public.notification_preferences set email_enabled = false
    where user_id = recipient and email_enabled
      and notification_kind in ('connection-health','budget','family-membership','weekly-review')
      and email_consent_id::text = choices->>notification_kind;
  update mintea_mail.handoffs set token_digest = null, consents = null where token_digest = p_token_digest;
  return true;
end;
$$;

-- New receipts keep their own replay evidence. Preserve the legacy path
-- only for old sends, which did not record a binding to the sent address.
create or replace function public.record_notification_email_feedback(p_provider_id uuid, p_email text, p_reason text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  matched_id uuid;
  matched_version integer;
  known_provider boolean;
  pending_provider boolean;
begin
  if p_provider_id is null or p_email is null or length(p_email) not between 3 and 254
    or p_email <> lower(p_email) or p_reason is null or p_reason not in ('hard-bounce','complaint')
  then return 'acknowledged'; end if;

  -- Check published and pending receipts in the same snapshot. Acceptance
  -- may publish the provider ID concurrently with this callback.
  select exists (select 1 from mintea_mail.handoffs where provider_id = p_provider_id),
    exists (
      select 1 from mintea_mail.handoffs h where h.provider_id is null
        and h.last_at > clock_timestamp() - interval '23 hours'
        and h.address_binding = sha256(convert_to(h.delivery_id::text || ':' || h.version::text || ':' || p_email, 'UTF8'))
    ) or exists (
      select 1 from public.notification_deliveries d join auth.users u on u.id = d.recipient_user_id
      where d.channel = 'email' and d.status = 'sending' and d.provider_id is null and d.email_consent_id is null
        and d.updated_at > clock_timestamp() - interval '2 minutes' and lower(u.email) = p_email
    ) into known_provider, pending_provider;

  if known_provider then
    update mintea_mail.handoffs h
      set bounced_at = case when p_reason = 'hard-bounce' then clock_timestamp() else h.bounced_at end,
          complained_at = case when p_reason = 'complaint' then clock_timestamp() else h.complained_at end
      where h.provider_id = p_provider_id
        and h.address_binding = sha256(convert_to(h.delivery_id::text || ':' || h.version::text || ':' || p_email, 'UTF8'))
        and case when p_reason = 'hard-bounce' then h.bounced_at is null else h.complained_at is null end;
    if not found then return 'acknowledged'; end if;
  else
    select d.id, d.notification_version into matched_id, matched_version
    from public.notification_deliveries d join auth.users u on u.id = d.recipient_user_id
    where d.channel = 'email' and d.status = 'sent' and d.email_consent_id is null
      and d.provider_id = p_provider_id::text and lower(u.email) = p_email
    order by d.id limit 1 for share of d, u;

    if matched_id is null then return case when pending_provider then 'retry' else 'acknowledged' end; end if;
    insert into public.notification_email_feedback_receipts (delivery_id, notification_version, reason)
      values (matched_id, matched_version, p_reason) on conflict do nothing;
    if not found then return 'acknowledged'; end if;
  end if;
  insert into public.notification_email_suppressions (email, reason, source)
    values (p_email, p_reason, 'resend') on conflict (email) do nothing;
  return 'acknowledged';
end;
$$;

revoke all on function mintea_mail.due(uuid,uuid,timestamptz),
  mintea_mail.reserve(uuid,uuid,uuid,integer,integer,text,text,text),
  public.notification_email_page(uuid,uuid),
  public.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text),
  public.accept_notification_email_handoff(uuid,uuid,integer,integer,uuid),
  public.unsubscribe_notification_email(text), public.record_notification_email_feedback(uuid,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.notification_email_page(uuid,uuid),
  public.begin_notification_email_handoff(uuid,uuid,uuid,integer,integer,text,text,text),
  public.accept_notification_email_handoff(uuid,uuid,integer,integer,uuid),
  public.unsubscribe_notification_email(text), public.record_notification_email_feedback(uuid,text,text)
  to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228063000', revision = null
    where singleton and contract = '20261228062000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
