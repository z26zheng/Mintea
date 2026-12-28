-- A secure Auth address change may race a Family notice lookup.
create or replace function public.begin_access_notice_handoff(
  p_id uuid, p_recipient_id uuid, p_household_id uuid, p_kind text, p_attempt integer, p_email text, p_payload_digest text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  job mintea_mail.access_outbox%rowtype;
  prior mintea_mail.handoffs%rowtype;
  confirmed_email text;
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
  select lower(u.email) into confirmed_email
    from public.household_members m
    join public.profiles p on p.id = m.user_id and p.household_id = m.household_id
    join auth.users u on u.id = m.user_id
    join public.notifications n on n.id = p_id and n.household_id = m.household_id and n.recipient_user_id = m.user_id
    where m.household_id = p_household_id and m.user_id = p_recipient_id and m.membership_token = job.membership_token
      and n.notification_kind = 'family-access' and n.resolved_at is null
      and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= moment)
      and ((p_email is null and p_payload_digest is null)
        or (length(p_email) between 3 and 254
          and p_payload_digest ~ '^[a-f0-9]{64}$'))
      and not exists (select 1 from public.notification_email_suppressions s where s.email = lower(u.email))
      and not exists (select 1 from public.account_deletion_requests where user_id = m.user_id);
  if not found or job.created_at <= moment - interval '24 hours' then
    update mintea_mail.access_outbox set state = 'held' where id = p_id;
    return 'held';
  end if;

  select * into prior from mintea_mail.handoffs h where h.recipient_id = p_recipient_id
    and h.delivery_id = p_id and h.version = 1 for update;

  if p_email is null or confirmed_email is distinct from p_email then
    -- A valid destination change before any handoff uses the same backoff
    -- as an Auth lookup failure. A prior handoff keeps its original address.
    if p_email is not null and (
      prior.delivery_id is not null or job.state = 'sending'
      or (p_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
        and length(confirmed_email) between 3 and 254
        and confirmed_email ~ '^[^@[:space:]]+@[^@[:space:]]+$') is not true
    ) then
      update mintea_mail.access_outbox set state = 'held' where id = p_id;
      return 'held';
    end if;
    update mintea_mail.access_outbox set state = case when p_attempt = 5 then 'held' else 'pending' end,
      attempts = p_attempt, available_at = moment + interval '1 minute' * (2 ^ (p_attempt - 1))
      where id = p_id;
    return case when p_attempt = 5 then 'held' else 'failed' end;
  end if;
  binding := sha256(convert_to(p_id::text || ':1:' || p_email, 'UTF8'));
  if prior.delivery_id is not null then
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261228076000', revision = null
    where singleton and contract = '20261228075000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
