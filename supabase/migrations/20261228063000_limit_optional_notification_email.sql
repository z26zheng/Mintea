-- Count optional email at the last permission check, before a provider may
-- accept it. Outbox rows can be reused for a new connection version or
-- removed on a Family change. Neither action should reset a person's limit.
create schema mintea_mail;
revoke all on schema mintea_mail from public, anon, authenticated, service_role;

create table mintea_mail.handoffs (
  recipient_id uuid not null references auth.users (id) on delete cascade,
  delivery_id uuid not null,
  version integer not null check (version > 0),
  attempt integer not null check (attempt >= 0),
  first_at timestamptz not null,
  last_at timestamptz not null check (last_at >= first_at),
  token_digest text unique check (token_digest ~ '^[a-f0-9]{64}$'),
  address_binding bytea check (octet_length(address_binding) = 32),
  primary key (recipient_id, delivery_id, version),
  check ((token_digest is null) = (address_binding is null))
);
alter table mintea_mail.handoffs enable row level security;
revoke all on mintea_mail.handoffs from public, anon, authenticated, service_role;
create index mail_recipient_window on mintea_mail.handoffs (recipient_id, last_at desc);
create index mail_expiry on mintea_mail.handoffs (last_at);

-- Preserve recent sends and uncertain handoffs through the cutover. Never
-- retry an old provider key with the new subject, headers or body.
insert into mintea_mail.handoffs (recipient_id, delivery_id, version, attempt, first_at, last_at)
select d.recipient_user_id, d.id, d.notification_version, d.attempts, t.handoff, t.handoff
from public.notification_deliveries d
cross join lateral (select greatest(d.sent_at, d.weekly_first_handoff_at,
  case when d.attempts > 0 then d.updated_at end) as handoff) t
where d.channel = 'email' and t.handoff > statement_timestamp() - interval '168 hours';

-- A later affirmative opt-in must survive an old email's unsubscribe link.
-- In-app edits and changes to quiet hours do not create consent.
alter table public.notification_preferences add column email_enabled_since timestamptz;
create function mintea_mail.date_consent()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not new.email_enabled then
    new.email_enabled_since := null;
  elsif tg_op = 'INSERT' or not old.email_enabled
     or old.user_id <> new.user_id or old.notification_kind <> new.notification_kind then
    new.email_enabled_since := clock_timestamp();
  else
    new.email_enabled_since := old.email_enabled_since;
  end if;
  return new;
end;
$$;
revoke all on function mintea_mail.date_consent() from public, anon, authenticated, service_role;
create trigger notification_preferences_date_consent before insert or update on public.notification_preferences
  for each row execute function mintea_mail.date_consent();

-- Older workers must stop instead of sending without the shared reservation.
revoke execute on function public.notification_dispatch_status(uuid,uuid,integer,integer,text),
  public.begin_weekly_review_email_handoff(uuid,uuid,integer,integer,text) from service_role;

create function public.begin_notification_email_handoff(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer,
  p_email text, p_token_digest text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  decision text;
  moment timestamptz;
  prior mintea_mail.handoffs%rowtype;
  binding bytea;
  happened timestamptz;
begin
  if p_recipient_user_id is null or p_email is null or length(p_email) not between 3 and 254
    or p_token_digest is null or p_token_digest !~ '^[a-f0-9]{64}$'
    or p_attempt is null or p_attempt not between 1 and 5
    or current_setting('transaction_isolation') <> 'read committed'
  then return 'suppressed'; end if;

  -- Worker and user-triggered dispatch may claim different rows concurrently.
  -- Serialize only the short DB decision. The provider request runs later.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  select n.occurred_at into happened
  from public.notification_deliveries d
  join public.notifications n on n.id = d.notification_id
  where d.id = p_delivery_id and d.recipient_user_id = p_recipient_user_id
    and d.channel = 'email' and d.status = 'sending' and d.attempts = p_attempt
    and d.notification_version = p_version and d.available_at <= clock_timestamp()
    and n.notification_kind in ('connection-health','budget','family-membership','weekly-review')
  for update of d;
  if not found or exists (
    select 1 from public.account_deletion_requests r where r.user_id = p_recipient_user_id
  ) then return 'suppressed'; end if;

  decision := public.notification_dispatch_status(p_delivery_id, p_recipient_user_id, p_version, p_attempt, p_email);
  if decision is distinct from 'ready' and decision is distinct from 'quiet' then return 'suppressed'; end if;
  moment := clock_timestamp();
  binding := sha256(convert_to(p_token_digest || ':' || p_email, 'UTF8'));
  select * into prior from mintea_mail.handoffs
    where recipient_id = p_recipient_user_id and delivery_id = p_delivery_id and version = p_version;
  if found then
    -- Reserve a margin inside the provider's 24-hour idempotency window.
    -- A changed destination, secret or version cannot replay a previous send.
    if prior.first_at <= moment - interval '23 hours' or prior.attempt >= p_attempt
      or prior.token_digest is distinct from p_token_digest or prior.address_binding is distinct from binding
    then return 'suppressed'; end if;
    if decision = 'quiet' then return 'quiet'; end if;
    update mintea_mail.handoffs set last_at = moment, attempt = p_attempt
      where recipient_id = p_recipient_user_id and delivery_id = p_delivery_id and version = p_version;
    return 'ready';
  end if;

  if happened <= moment - interval '24 hours' then return 'expired'; end if;
  if exists (
    select 1 from mintea_mail.handoffs where recipient_id = p_recipient_user_id
      and last_at > moment - interval '168 hours'
    having count(*) >= 3 or max(last_at) > moment - interval '24 hours'
  ) then return 'limited'; end if;
  if decision = 'quiet' then return 'quiet'; end if;

  insert into mintea_mail.handoffs
    (recipient_id, delivery_id, version, attempt, first_at, last_at, token_digest, address_binding)
  values (p_recipient_user_id, p_delivery_id, p_version, p_attempt, moment, moment, p_token_digest, binding);

  -- Links expire independently of traffic. Remove expired receipts in small
  -- batches during normal dispatch, even for inactive recipients.
  delete from mintea_mail.handoffs h where (h.recipient_id,h.delivery_id,h.version) in (
    select recipient_id,delivery_id,version from mintea_mail.handoffs
    where last_at <= moment - interval '45 days' order by last_at limit 50 for update skip locked
  );
  return 'ready';
end;
$$;

-- The Edge handler accepts only a one-click POST. The database receives a
-- digest and never needs the link token, address or authenticated session.
create function public.unsubscribe_notification_email(p_token_digest text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid;
  issued timestamptz;
begin
  if p_token_digest is null or p_token_digest !~ '^[a-f0-9]{64}$' then return false; end if;
  select h.recipient_id into recipient from mintea_mail.handoffs h where h.token_digest = p_token_digest;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || recipient::text, 0));
  select h.first_at into issued from mintea_mail.handoffs h
  join auth.users u on u.id = h.recipient_id
  where h.recipient_id = recipient and h.token_digest = p_token_digest
    and h.last_at > clock_timestamp() - interval '45 days'
    and h.address_binding = sha256(convert_to(p_token_digest || ':' || lower(u.email), 'UTF8'))
  for update of h;
  if not found then return false; end if;

  update public.notification_preferences
    set email_enabled = false
    where user_id = recipient and email_enabled
      and notification_kind in ('connection-health','budget','family-membership','weekly-review')
      and (email_enabled_since is null or email_enabled_since <= issued);
  update mintea_mail.handoffs set token_digest = null, address_binding = null
    where recipient_id = recipient and first_at <= issued;
  return true;
end;
$$;

revoke all on function public.begin_notification_email_handoff(uuid,uuid,integer,integer,text,text),
  public.unsubscribe_notification_email(text) from public, anon, authenticated, service_role;
grant execute on function public.begin_notification_email_handoff(uuid,uuid,integer,integer,text,text),
  public.unsubscribe_notification_email(text) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228063000', revision = null
    where singleton and contract = '20261228062000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
