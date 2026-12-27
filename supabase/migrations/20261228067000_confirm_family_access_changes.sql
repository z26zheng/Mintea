-- Keep sensitive Family access changes separate from the four optional topics.
-- There is no backfill. The same transaction records the event, in-app notice
-- and delivery work. Only the scheduler can request a verified handoff.
create table mintea_mail.access_outbox (
  id uuid primary key references public.notifications(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  membership_token uuid not null,
  kind text not null check (kind in ('role','shared-reader')),
  state text not null default 'pending'
    check (state in ('pending','sending','sent','held','grouped')),
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default clock_timestamp(),
  available_at timestamptz not null default clock_timestamp()
);
alter table mintea_mail.access_outbox enable row level security;
revoke all on table mintea_mail.access_outbox from public, anon, authenticated, service_role;
create index access_due on mintea_mail.access_outbox (available_at,id) where state in ('pending','sending');
create index access_reader on mintea_mail.access_outbox (recipient_id,membership_token,kind);
create index access_expiry on mintea_mail.access_outbox (created_at);

-- Access changes stay visible even if an older or modified client stores a
-- disabled preference for this kind. All recipient and household policies
-- still apply. Preserve the existing exclusions for locally rendered alerts.
alter policy notifications_current_in_app_preferences on public.notifications
  using (
    notification_kind = 'family-access'
    or (
      notification_kind not in ('connection-health', 'bill-due', 'low-balance', 'large-transaction')
      and coalesce((
        select preference.in_app_enabled from public.notification_preferences preference
         where preference.user_id = (select auth.uid())
           and preference.notification_kind = notifications.notification_kind
      ), true)
    )
  );

create function mintea_mail.queue_access(
  p_household uuid, p_recipient uuid, p_membership uuid, p_kind text, p_message text
) returns void language plpgsql set search_path = '' as $$
declare
  notice uuid := gen_random_uuid();
begin
  -- Keep each change in the private inbox. Combine a burst of still-unsent
  -- changes into the latest generic review request. Never reuse or replace
  -- the provider key for an attempted send.
  update mintea_mail.access_outbox set state = 'grouped'
    where recipient_id = p_recipient and household_id = p_household and membership_token = p_membership
      and kind = p_kind and state = 'pending' and attempts = 0;

  insert into public.notifications(id, household_id, recipient_user_id, notification_key, notification_class,
    notification_kind, severity, icon, title, message, action_label, href)
  values (notice, p_household, p_recipient, 'event:family-access:' || notice::text, 'event',
    'family-access', 'warning', 'shield-checkmark-outline',
    case p_kind when 'role' then 'Your Family role changed' else 'A new member gained access' end,
    p_message, 'Review Family access', '/family');
  insert into mintea_mail.access_outbox(id, recipient_id, household_id, membership_token, kind)
    values (notice, p_recipient, p_household, p_membership, p_kind);
end;
$$;

create function mintea_mail.observe_role_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.role is distinct from new.role and old.household_id = new.household_id
    and old.user_id = new.user_id and old.membership_token = new.membership_token then
    perform mintea_mail.queue_access(new.household_id, new.user_id, new.membership_token, 'role',
      case when new.role = 'owner' then 'Your access changed to Owner. Review who can manage this Family.'
        else 'Your access changed to Member. Review what you can see and manage.' end);
  end if;
  return null;
end;
$$;

create trigger mintea_family_role_notice after update on public.household_members
  for each row execute function mintea_mail.observe_role_change();

-- A committed membership gives access to existing Family accounts. This
-- trigger also covers a direct add. On an invitation the entire join must
-- commit (including the profile move and acceptance), or nothing survives.
-- The new member already has a join confirmation. Previously sharing readers
-- get one security notice instead of another optional roster update.
create or replace function public.queue_family_member_joined_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  peer record;
begin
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
      values (new.household_id, peer.user_id, 'event:family-member-joined:' || gen_random_uuid()::text,
        'event', 'family-membership', 'info', 'people-outline', 'A family member joined',
        'Someone joined your Family on Mintea.', 'Review Family', '/family');
    end if;
  end loop;
  return new;
end;
$$;

-- A reviewed bulk update uses one statement. Keep an account owner's
-- confirmation in the review flow, and give each affected peer one in-app
-- notice, without naming any account or linking to a now-private record.
create function mintea_mail.observe_sharing_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications(household_id, recipient_user_id, notification_key, notification_class,
    notification_kind, severity, icon, title, message, action_label, href)
  select changed.household_id, changed.user_id, 'event:family-sharing:' || gen_random_uuid()::text,
    'event', 'family-sharing', 'info', 'people-outline', 'Shared accounts changed',
    'A member changed which accounts are shared. Review what is available to your Family.',
    'Review shared accounts', '/family'
  from (
    select distinct peer.household_id, peer.user_id
    from new_accounts a join old_accounts prior on prior.id = a.id
    join public.household_members peer on peer.household_id = a.household_id and peer.user_id <> a.owner_user_id
    join public.profiles p on p.id = peer.user_id and p.household_id = peer.household_id
    where prior.visibility <> a.visibility and a.household_id = prior.household_id
      and a.owner_user_id = prior.owner_user_id and prior.deleted_at is null and a.deleted_at is null
      and prior.merged_into_account_id is null and a.merged_into_account_id is null
  ) changed;
  return null;
end;
$$;

create trigger mintea_family_sharing_notice after update on public.accounts
  referencing old table as old_accounts new table as new_accounts
  for each statement execute function mintea_mail.observe_sharing_change();

-- Run from the protected scheduler even while both mail channels are off.
-- A bounded pass returns only counts and never claims a send or returns a
-- recipient. Removing job metadata leaves the separate in-app event intact.
create function public.prune_notification_email_history()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
  removed integer;
begin
  delete from mintea_mail.access_outbox where id in (
    select id from mintea_mail.access_outbox where created_at <= moment - interval '45 days'
    order by created_at limit 100 for update skip locked);
  get diagnostics removed = row_count;
  return jsonb_build_object('jobs_removed', removed, 'receipts_changed', mintea_mail.prune_handoffs(moment));
end;
$$;

-- Limit one scheduler request to five private lookups. A timed-out provider
-- request reappears with the original ID only after the lease has expired.
create function public.access_notice_page()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  moment timestamptz := clock_timestamp();
begin
  perform public.prune_notification_email_history();
  update mintea_mail.access_outbox set state = 'held' where id in (
    select id from mintea_mail.access_outbox
    where state in ('pending','sending') and available_at <= moment
      and (attempts >= 5 or created_at <= moment - interval '24 hours')
    order by available_at,id limit 100 for update skip locked);
  return coalesce((
    select jsonb_agg(to_jsonb(page) - 'available_at' order by available_at,id) from (
      select id, recipient_id, household_id, kind, attempts, available_at
      from mintea_mail.access_outbox where state in ('pending','sending') and available_at <= moment
        and created_at > moment - interval '24 hours' and attempts < 5
      order by available_at,id limit 5
    ) page
  ), '[]'::jsonb);
end;
$$;

create function public.begin_access_notice_handoff(
  p_id uuid, p_recipient_id uuid, p_household_id uuid, p_kind text, p_attempt integer, p_email text, p_payload_digest text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  job mintea_mail.access_outbox%rowtype;
  prior mintea_mail.handoffs%rowtype;
  moment timestamptz;
  binding bytea;
begin
  if p_attempt is null or p_attempt not between 1 and 5 or p_recipient_id is null
     or current_setting('transaction_isolation') <> 'read committed' then return 'skipped'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_id::text, 0));
  select * into job from mintea_mail.access_outbox j
    where j.id = p_id and j.recipient_id = p_recipient_id and j.household_id = p_household_id
      and j.kind = p_kind and j.state in ('pending','sending') and j.attempts = p_attempt - 1 for update;
  if not found then return 'skipped'; end if;
  moment := clock_timestamp();
  if job.available_at > moment then return 'skipped'; end if;

  -- Authorize from one post-lock snapshot. Never combine an old membership
  -- with a newly verified email address, changed suppression or pending exit.
  if job.created_at <= moment - interval '24 hours' or not exists (
    select 1 from public.household_members m
    join public.profiles p on p.id = m.user_id and p.household_id = m.household_id
    join auth.users u on u.id = m.user_id
    join public.notifications n on n.id = p_id and n.household_id = m.household_id and n.recipient_user_id = m.user_id
    where m.household_id = p_household_id and m.user_id = p_recipient_id and m.membership_token = job.membership_token
      and n.notification_kind = 'family-access' and n.resolved_at is null
      and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= moment)
      and ((p_email is null and p_payload_digest is null)
        or (length(p_email) between 3 and 254 and lower(u.email) = p_email
          and p_payload_digest ~ '^[a-f0-9]{64}$'))
      and not exists (select 1 from public.notification_email_suppressions s where s.email = lower(u.email))
      and not exists (select 1 from public.account_deletion_requests where user_id = m.user_id)
  ) then
    update mintea_mail.access_outbox set state = 'held' where id = p_id;
    return 'held';
  end if;

  if p_email is null and p_payload_digest is null then
    update mintea_mail.access_outbox set state = case when p_attempt = 5 then 'held' else 'pending' end,
      attempts = p_attempt, available_at = moment + interval '1 minute' * (2 ^ (p_attempt - 1))
      where id = p_id;
    return case when p_attempt = 5 then 'held' else 'failed' end;
  end if;
  binding := sha256(convert_to(p_id::text || ':1:' || p_email, 'UTF8'));
  select * into prior from mintea_mail.handoffs h where h.recipient_id = p_recipient_id
    and h.delivery_id = p_id and h.version = 1 for update;
  if found then
    if not prior.access_notice or prior.provider_id is not null or prior.first_at <= moment - interval '23 hours'
      or prior.attempt >= p_attempt or prior.payload_digest is distinct from p_payload_digest
      or prior.address_binding is distinct from binding then
      update mintea_mail.access_outbox set state = 'held' where id = p_id;
      return 'held';
    end if;
    update mintea_mail.handoffs set attempt = p_attempt, last_at = moment,
      admitted_attempts = array_append(admitted_attempts, p_attempt)
      where recipient_id = p_recipient_id and delivery_id = p_id and version = 1;
  else
    insert into mintea_mail.handoffs(recipient_id,delivery_id,version,attempt,first_at,last_at,
      address_binding,payload_digest,access_notice,admitted_attempts,feedback_reference)
    values (p_recipient_id,p_id,1,p_attempt,moment,moment,binding,p_payload_digest,true,array[p_attempt],
      encode(sha256(convert_to('mintea-mail:v1:' || p_id::text || ':1', 'UTF8')), 'hex'));
  end if;
  update mintea_mail.access_outbox set state = 'sending', attempts = p_attempt,
    available_at = moment + interval '15 minutes' where id = p_id;
  return 'ready';
end;
$$;

create function public.finish_access_notice_handoff(
  p_id uuid, p_recipient_id uuid, p_attempt integer, p_provider_id uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_recipient_id is null or p_attempt is null or p_attempt not between 1 and 5 then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_id::text, 0));
  if p_provider_id is null then
    update mintea_mail.access_outbox set state = case when p_attempt = 5 then 'held' else 'pending' end,
      available_at = clock_timestamp() + interval '1 minute' * (2 ^ (p_attempt - 1))
      where id = p_id and recipient_id = p_recipient_id and attempts = p_attempt and state = 'sending';
    return found;
  end if;
  -- Keep evidence even if a concurrent departure retired the visible event.
  update mintea_mail.handoffs set provider_id = p_provider_id
    where recipient_id = p_recipient_id and delivery_id = p_id and version = 1 and access_notice
      and p_attempt = any(admitted_attempts) and (provider_id = p_provider_id or (provider_id is null and payload_digest is not null));
  if not found then return false; end if;
  update mintea_mail.access_outbox set state = 'sent' where id = p_id and recipient_id = p_recipient_id;
  return true;
end;
$$;

-- A signed provider callback can arrive before the POST reply, or be our
-- only evidence after a lost reply and withdrawal of consent. The tag alone
-- authorizes nothing. Match it to an existing exact handoff AND its original
-- address. Never fall back to a different delivery or the current inbox.
create function public.record_tagged_notification_email_feedback(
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
        and h.last_at > clock_timestamp() - interval '45 days'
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

revoke all on function mintea_mail.queue_access(uuid,uuid,uuid,text,text),
  mintea_mail.observe_role_change(), mintea_mail.observe_sharing_change(),
  public.queue_family_member_joined_notification(), public.access_notice_page(),
  public.prune_notification_email_history(), public.record_tagged_notification_email_feedback(uuid,text,text,text),
  public.begin_access_notice_handoff(uuid,uuid,uuid,text,integer,text,text),
  public.finish_access_notice_handoff(uuid,uuid,integer,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.access_notice_page(),
  public.prune_notification_email_history(), public.record_tagged_notification_email_feedback(uuid,text,text,text),
  public.begin_access_notice_handoff(uuid,uuid,uuid,text,integer,text,text),
  public.finish_access_notice_handoff(uuid,uuid,integer,uuid) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228067000', revision = null
    where singleton and contract = '20261228066000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
