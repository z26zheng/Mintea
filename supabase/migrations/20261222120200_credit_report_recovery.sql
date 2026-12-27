-- A lost connection response does not prove that the provider failed to create
-- the temporary identity. Keep correlation and cleanup separate from consent.
alter table mintea_credit.consents
  add column remote_creation text not null default 'possible' check (remote_creation in ('possible', 'known', 'none')),
  add column connect_claim uuid,
  add column cleanup_attempts integer not null default 0 check (cleanup_attempts >= 0),
  add column cleanup_retry_at timestamptz,
  add column cleanup_reason text check (cleanup_reason in ('provider-retry', 'provider-absence-unconfirmed')),
  add column cleanup_evidence uuid unique,
  add column redacted_at timestamptz,
  alter column bureau drop not null,
  alter column model drop not null,
  alter column scope drop not null,
  alter column terms_version drop not null,
  alter column terms_language drop not null,
  alter column consent_type drop not null,
  alter column disclosure_version drop not null,
  alter column accepted_at drop not null,
  alter column attempts drop not null,
  add check (redacted_at is not null or (
    bureau is not null and model is not null and scope is not null and terms_version is not null
    and terms_language is not null and consent_type is not null and disclosure_version is not null
    and accepted_at is not null and attempts is not null
  ));

update mintea_credit.consents set
  remote_creation = case when provider_user is not null then 'known' when mode = 'simulator' then 'none' else 'possible' end,
  connect_claim = case when operation = 'connect' then claim end
  where removed_at is null;

create index credit_cleanup_retry_idx on mintea_credit.consents(cleanup_retry_at, expires_at)
  where removed_at is null;
create index credit_cleanup_retention_idx on mintea_credit.consents(removed_at)
  where removed_at is not null;

alter function public.claim_credit_report_action(uuid,uuid,text,text,uuid,text,text)
  rename to claim_credit_report_action_v1;
revoke all on function public.claim_credit_report_action_v1(uuid,uuid,text,text,uuid,text,text)
  from public, anon, authenticated, service_role;

create function public.claim_credit_report_action(
  p_owner uuid, p_session uuid, p_mode text, p_action text, p_id uuid, p_bureau text, p_disclosure text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  work jsonb;
  moment timestamptz;
begin
  if p_action = 'revoke' then
    -- A customer can withdraw immediately, including while provider cleanup is
    -- delayed by another operation or a retry cooldown.
    perform 1 from public.profiles where id = p_owner for update;
    select * into c from mintea_credit.consents
      where user_id = p_owner and removed_at is null for update;
    if c.id is null or c.id is distinct from p_id or c.mode is distinct from p_mode then
      raise exception 'Credit session changed' using errcode = '40001';
    end if;
    moment := clock_timestamp();
    update mintea_credit.consents set revoked_at = coalesce(revoked_at, moment) where id = c.id;
    if c.cleanup_retry_at > moment then return jsonb_build_object('waiting', true); end if;
  end if;

  work := public.claim_credit_report_action_v1(p_owner,p_session,p_mode,p_action,p_id,p_bureau,p_disclosure);
  if work ? 'waiting' then return work; end if;

  if p_action = 'connect' then
    update mintea_credit.consents set connect_claim = claim where id = (work ->> 'id')::uuid;
  elsif p_action = 'revoke' then
    -- Schedule the next recovery before network I/O, including when the
    -- worker stops before releasing the lease.
    update mintea_credit.consents set
      cleanup_attempts = least(cleanup_attempts, 1000000) + 1,
      cleanup_retry_at = moment + least(interval '6 hours', interval '1 minute' * power(2, least(cleanup_attempts, 9))),
      cleanup_reason = coalesce(cleanup_reason, 'provider-retry')
      where id = (work ->> 'id')::uuid returning * into c;
    work := work || jsonb_build_object('remoteCreation', c.remote_creation);
  end if;
  return work;
end;
$$;

create function public.finish_credit_report_action(
  p_owner uuid, p_session uuid, p_id uuid, p_claim uuid, p_ok boolean,
  p_provider_user uuid, p_connection_id uuid, p_challenge_until timestamptz,
  p_connect_outcome text, p_cleanup_outcome text, p_report_available boolean
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  moment timestamptz;
  current_access boolean;
  valid_connection boolean;
  actually_removed boolean;
begin
  select * into c from mintea_credit.consents where id = p_id and user_id = p_owner for update;
  if not found or p_claim is null or c.removed_at is not null then return false; end if;
  moment := clock_timestamp();
  valid_connection := p_ok is true and p_provider_user is not null
    and p_connection_id is not null and p_challenge_until is not null;

  if c.claim is distinct from p_claim then
    -- A response can arrive after a replacement cleanup claim. Carry its
    -- proven identity forward for deletion while withholding the response.
    if c.connect_claim = p_claim and c.remote_creation = 'possible' and valid_connection then
      update mintea_credit.consents set remote_creation = 'known', provider_user = p_provider_user,
        cleanup_retry_at = moment, cleanup_reason = 'provider-retry', connect_claim = null
        where id = c.id;
    end if;
    return false;
  end if;

  current_access := c.revoked_at is null and c.expires_at > moment and c.leased_until > moment
    and c.mode is not distinct from mintea_credit.allowed_mode(p_owner,p_session);
  if c.operation = 'revoke' then
    actually_removed := p_ok is true and (
      p_cleanup_outcome in ('deleted','confirmed-absent')
      or (p_cleanup_outcome = 'absent' and c.remote_creation = 'none')
      or (p_cleanup_outcome is null and (c.mode = 'simulator' or c.remote_creation = 'none'))
    );
    if actually_removed then
      update mintea_credit.consents set removed_at = moment, phase = 'removed', provider_user = null,
        connection_id = null, challenge_until = null, claim = null, operation = null, leased_until = null,
        connect_claim = null, cleanup_retry_at = null, cleanup_reason = null where id = c.id;
      return true;
    end if;
    update mintea_credit.consents set phase = 'close', claim = null, operation = null, leased_until = null,
      cleanup_reason = case when p_cleanup_outcome = 'absent' and remote_creation <> 'none'
        then 'provider-absence-unconfirmed' else coalesce(cleanup_reason,'provider-retry') end
      where id = c.id;
    return false;
  end if;

  if c.operation = 'connect' then
    if valid_connection then
      update mintea_credit.consents set provider_user = p_provider_user, connection_id = p_connection_id,
        challenge_until = least(p_challenge_until, accepted_at + interval '5 minutes'),
        remote_creation = 'known', connect_claim = null where id = c.id;
    elsif p_connect_outcome = 'not-started' or c.mode = 'simulator' then
      update mintea_credit.consents set remote_creation = 'none', connect_claim = null where id = c.id;
    end if;
  end if;

  update mintea_credit.consents set claim = null, operation = null, leased_until = null, phase = case
    when not current_access then 'close'
    when c.operation = 'connect' then case when valid_connection then 'verification' else 'close' end
    when c.operation = 'verify' and p_ok is true then 'verified'
    when c.operation in ('pull','read') and p_ok is true and p_report_available is true then 'available'
    else c.phase end
    where id = c.id;
  return current_access and p_ok is true and (c.operation <> 'connect' or valid_connection);
end;
$$;

-- The previous deployed Edge function cannot distinguish deletion from an
-- absent lookup. Only the new adapter can supply provider cleanup evidence.
create or replace function public.finish_credit_report_action(
  p_owner uuid, p_session uuid, p_id uuid, p_claim uuid, p_ok boolean,
  p_provider_user uuid, p_connection_id uuid, p_challenge_until timestamptz
) returns boolean language sql security definer set search_path = '' as $$
  select public.finish_credit_report_action(p_owner,p_session,p_id,p_claim,p_ok,p_provider_user,
    p_connection_id,p_challenge_until,null,null,p_ok);
$$;

create function mintea_credit.needs_cleanup(c mintea_credit.consents)
returns boolean language sql stable set search_path = '' as $$
  select c.removed_at is null and (
    c.revoked_at is not null or c.expires_at <= statement_timestamp() or c.phase in ('opening','close')
    or (c.phase = 'verification' and (c.challenge_until <= statement_timestamp() or c.attempts >= 5))
  );
$$;

create or replace function public.pending_credit_cleanup()
returns table(owner_id uuid, consent_id uuid, mode text)
language sql security definer set search_path = '' as $$
  select c.user_id,c.id,c.mode from mintea_credit.consents c where mintea_credit.needs_cleanup(c)
    and (c.leased_until is null or c.leased_until <= statement_timestamp())
    and (c.cleanup_retry_at is null or c.cleanup_retry_at <= statement_timestamp())
    order by coalesce(c.cleanup_retry_at, c.expires_at), c.id limit 20
$$;

create function public.credit_report_cleanup_review()
returns table(owner_id uuid, consent_id uuid, reason text, next_attempt_at timestamptz, attempts integer)
language sql security definer set search_path = '' as $$
  select c.user_id, c.id, coalesce(c.cleanup_reason,'queued'), c.cleanup_retry_at, c.cleanup_attempts
    from mintea_credit.consents c where mintea_credit.needs_cleanup(c)
    order by c.cleanup_retry_at nulls first, c.id limit 100
$$;

-- A service operator may record provider confirmation that a missing request
-- cannot later create an identity. The evidence is an opaque audit reference,
-- not a raw bureau file, phone number, consumer detail or a plain 404.
create function public.confirm_credit_report_provider_absence(p_owner uuid, p_consent uuid, p_evidence uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  moment timestamptz;
begin
  if p_evidence is null then raise exception 'Provider evidence is required' using errcode = '22023'; end if;
  select * into c from mintea_credit.consents where id = p_consent and user_id = p_owner for update;
  moment := clock_timestamp();
  if c.id is null or c.mode <> 'spinwheel-sandbox' then return false; end if;
  if c.removed_at is not null then return c.cleanup_evidence is not distinct from p_evidence; end if;
  if c.remote_creation = 'none' or c.revoked_at is null
      or c.cleanup_reason is distinct from 'provider-absence-unconfirmed'
      or c.leased_until > moment then return false; end if;

  update mintea_credit.consents set phase = 'removed', removed_at = moment, cleanup_evidence = p_evidence,
    claim = null, operation = null, leased_until = null, connect_claim = null, connection_id = null,
    challenge_until = null, cleanup_retry_at = null, cleanup_reason = null, provider_user = null, remote_creation = 'none'
    where id = c.id;
  return true;
end;
$$;

-- Consent/audit metadata for a resolved session expires 30 days after cleanup.
-- Keep only correlation and unresolved cleanup state after an open session
-- has aged for 30 days. Never discard unresolved obligations for retention.
create function public.prune_credit_report_retention()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  purged integer;
  minimized integer;
  cutoff timestamptz := statement_timestamp() - interval '30 days';
begin
  delete from mintea_credit.consents where id in (
    select id from mintea_credit.consents where removed_at < cutoff
      order by removed_at limit 200 for update skip locked
  );
  get diagnostics purged = row_count;
  update mintea_credit.consents set redacted_at = statement_timestamp(), bureau = null, model = null,
    scope = null, terms_version = null, terms_language = null, consent_type = null,
    disclosure_version = null, accepted_at = null, requested_at = null, connection_id = null,
    challenge_until = null, attempts = null, connect_claim = null, phase = 'close'
    where id in (select c.id from mintea_credit.consents c where c.removed_at is null
      and c.redacted_at is null and c.accepted_at < cutoff and c.expires_at <= statement_timestamp()
      and (c.leased_until is null or c.leased_until <= statement_timestamp())
      order by c.accepted_at limit 200 for update skip locked);
  get diagnostics minimized = row_count;
  return jsonb_build_object('purged',purged,'minimized',minimized);
end;
$$;

create function public.credit_report_cleanup_summary()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'open', count(*),
    'awaitingProviderEvidence', count(*) filter (where c.cleanup_reason = 'provider-absence-unconfirmed'),
    'retryScheduled', count(*) filter (where c.cleanup_retry_at > statement_timestamp())
  ) from mintea_credit.consents c where mintea_credit.needs_cleanup(c);
$$;

revoke all on function public.claim_credit_report_action(uuid,uuid,text,text,uuid,text,text),
  public.finish_credit_report_action(uuid,uuid,uuid,uuid,boolean,uuid,uuid,timestamptz,text,text,boolean),
  mintea_credit.needs_cleanup(mintea_credit.consents), public.credit_report_cleanup_review(),
  public.confirm_credit_report_provider_absence(uuid,uuid,uuid), public.prune_credit_report_retention(),
  public.credit_report_cleanup_summary() from public, anon, authenticated, service_role;
grant execute on function public.claim_credit_report_action(uuid,uuid,text,text,uuid,text,text),
  public.finish_credit_report_action(uuid,uuid,uuid,uuid,boolean,uuid,uuid,timestamptz,text,text,boolean),
  public.credit_report_cleanup_review(), public.confirm_credit_report_provider_absence(uuid,uuid,uuid),
  public.prune_credit_report_retention(), public.credit_report_cleanup_summary() to service_role;
notify pgrst, 'reload schema';
