-- Track provider delivery separately from acceptance of the send request.
-- Keep only the latest effective outcome on the existing private handoff.
alter table mintea_mail.handoffs
  add column provider_outcome text,
  add column provider_outcome_at timestamptz,
  add constraint mail_provider_outcome check (
    (provider_outcome is null and provider_outcome_at is null) or (
      provider_id is not null and provider_outcome is not null
      and provider_outcome in ('delivered','delayed','failed','suppressed')
      and provider_outcome_at is not null and isfinite(provider_outcome_at)
    )
  );

create or replace function mintea_mail.prune_handoffs(moment timestamptz)
returns integer language plpgsql set search_path = '' as $$
declare
  minimized integer;
  purged integer;
begin
  -- Outcome metadata expires even if the exact sent row still needs its
  -- address binding and provider ID for bounce or complaint correlation.
  update mintea_mail.handoffs h set token_digest = null, consents = null, payload_digest = null,
      provider_outcome = case when h.last_at > moment - interval '90 days' then h.provider_outcome end,
      provider_outcome_at = case when h.last_at > moment - interval '90 days' then h.provider_outcome_at end
    where (h.recipient_id,h.delivery_id,h.version) in (
      select expired.recipient_id,expired.delivery_id,expired.version from mintea_mail.handoffs expired
      where expired.last_at <= moment - interval '45 days' and expired.provider_id is not null
        and (expired.payload_digest is not null or (
          expired.provider_outcome is not null and expired.last_at <= moment - interval '90 days'))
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

create function public.record_notification_email_outcome(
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
    or p_outcome is null or p_outcome not in ('delivered','delayed','failed','suppressed')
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
      and h.last_at > moment - interval '90 days'
      and p_occurred_at >= h.first_at - interval '5 minutes'
    for update;
  if not found then return 'acknowledged'; end if;

  if matched.provider_id is null then
    if p_reference is null or matched.payload_digest is null or matched.last_at <= moment - interval '45 days'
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

revoke all on function public.record_notification_email_outcome(uuid,text,text,timestamptz,text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_notification_email_outcome(uuid,text,text,timestamptz,text) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228080000', revision = null
    where singleton and contract = '20261228079000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
