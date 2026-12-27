-- Keep an active test consent with the AAL2 sign-in that authorized it.
-- Old active consents have no reliable login association. Preserve the
-- cleanup record and close access even if a provider response is in flight.
alter table mintea_credit.consents add column login_session_id uuid;
update mintea_credit.consents set revoked_at = coalesce(revoked_at, clock_timestamp())
  where removed_at is null;

create or replace function mintea_credit.allowed_mode(p_owner uuid, p_session uuid)
returns text language sql volatile security definer set search_path = '' as $$
  select t.mode
  from mintea_credit.testers t join public.profiles p on p.id = t.user_id
    join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    join public.households h on h.id = p.household_id
  where t.user_id = p_owner and t.enabled_until > clock_timestamp() and h.plaid_environment = 'sandbox'
    and exists (select 1 from auth.sessions s where s.id = p_session and s.user_id = p_owner and s.aal = 'aal2'
      and coalesce((to_jsonb(s)->>'not_after')::timestamptz > clock_timestamp(), true))
    and exists (select 1 from auth.mfa_factors f where f.user_id = p_owner and f.status = 'verified')
    and not exists (select 1 from public.account_deletion_requests d where d.user_id = p_owner)
$$;

create or replace function public.credit_report_status(p_owner uuid, p_session uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  allowed text := mintea_credit.allowed_mode(p_owner,p_session);
  next_pull timestamptz;
  moment timestamptz;
begin
  select * into c from mintea_credit.consents where user_id = p_owner and removed_at is null;
  select max(requested_at) + interval '24 hours' into next_pull from mintea_credit.consents where user_id = p_owner;
  if c.id is null then
    return jsonb_build_object('mode',allowed,'phase','off','nextPull',next_pull);
  end if;
  moment := clock_timestamp();
  return jsonb_build_object('mode',c.mode,'id',c.id,'phase',case
    when c.revoked_at is not null or c.expires_at <= moment or c.mode is distinct from allowed
      or c.login_session_id is null or c.login_session_id is distinct from p_session
      or (c.phase = 'verification' and c.challenge_until <= moment) then 'close'
    when c.leased_until > moment then 'busy'
    when c.phase = 'opening' or (c.phase = 'verification' and c.attempts >= 5) then 'close'
    else c.phase end, 'bureau',case when c.login_session_id = p_session and c.mode = allowed
      and c.revoked_at is null and c.expires_at > moment then c.bureau end,
    'expiresAt',c.expires_at,'challengeUntil',c.challenge_until,'nextPull',next_pull);
end;
$$;

create or replace function public.claim_credit_report_action(
  p_owner uuid, p_session uuid, p_mode text, p_action text, p_id uuid, p_bureau text, p_disclosure text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  work jsonb;
  moment timestamptz;
begin
  if p_action = 'revoke' then
    -- Use the exact withdrawal receipt. Retrying after a lost response may
    -- find an already removed row, even with a newer active consent.
    perform 1 from public.profiles where id = p_owner for update;
    select * into c from mintea_credit.consents where user_id = p_owner and id = p_id for update;
    if c.id is null then
      raise exception 'Credit session changed' using errcode = '40001';
    end if;
    if c.removed_at is not null then return jsonb_build_object('removed', true); end if;
    if c.mode is distinct from p_mode then
      raise exception 'Credit session changed' using errcode = '40001';
    end if;
    moment := clock_timestamp();
    update mintea_credit.consents set revoked_at = coalesce(revoked_at, moment), login_session_id = null where id = c.id;
    if c.cleanup_retry_at > moment then return jsonb_build_object('waiting', true); end if;
  end if;

  work := public.claim_credit_report_action_v1(p_owner,p_session,p_mode,p_action,p_id,p_bureau,p_disclosure);
  if work ? 'waiting' then return work; end if;

  if p_action = 'connect' then
    update mintea_credit.consents set connect_claim = claim, login_session_id = p_session
      where id = (work ->> 'id')::uuid;
  elsif p_action = 'revoke' then
    -- Schedule recovery before network I/O, including after a worker exits
    -- without releasing its claim.
    update mintea_credit.consents set
      cleanup_attempts = least(cleanup_attempts, 1000000) + 1,
      cleanup_retry_at = moment + least(interval '6 hours', interval '1 minute' * power(2, least(cleanup_attempts, 9))),
      cleanup_reason = coalesce(cleanup_reason, 'provider-retry')
      where id = (work ->> 'id')::uuid returning * into c;
    work := work || jsonb_build_object('remoteCreation', c.remote_creation);
  else
    -- The inner claim holds the owner and consent locks. An exception here
    -- rolls back the claim, including a reserved pull or verification attempt.
    select * into c from mintea_credit.consents where id = p_id;
    if c.login_session_id is null or c.login_session_id is distinct from p_session then
      raise exception 'Credit session unavailable' using errcode = '42501';
    end if;
    if p_action = 'verify' then
      work := work || jsonb_build_object('challengeUntil', c.challenge_until);
    end if;
  end if;
  return work;
end;
$$;

create or replace function public.finish_credit_report_action(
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
    -- Keep a late creation's confirmed provider identity for cleanup.
    if c.connect_claim = p_claim and c.remote_creation = 'possible' and valid_connection then
      update mintea_credit.consents set remote_creation = 'known', provider_user = p_provider_user,
        cleanup_retry_at = moment, cleanup_reason = 'provider-retry', connect_claim = null
        where id = c.id;
    end if;
    return false;
  end if;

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

  current_access := c.revoked_at is null and c.expires_at > moment and c.leased_until > moment
    and c.login_session_id is not null and c.login_session_id = p_session
    and c.mode is not distinct from mintea_credit.allowed_mode(p_owner,p_session)
    and (c.operation <> 'verify' or c.challenge_until > moment);
  if c.operation = 'connect' then
    if valid_connection then
      update mintea_credit.consents set provider_user = p_provider_user, connection_id = p_connection_id,
        challenge_until = least(p_challenge_until, accepted_at + interval '5 minutes'),
        remote_creation = 'known', connect_claim = null where id = c.id;
      current_access := current_access and least(p_challenge_until, c.accepted_at + interval '5 minutes') > moment;
    elsif p_connect_outcome = 'not-started' or c.mode = 'simulator' then
      update mintea_credit.consents set remote_creation = 'none', connect_claim = null where id = c.id;
    end if;
  end if;

  update mintea_credit.consents set claim = null, operation = null, leased_until = null, phase = case
    when current_access is not true then 'close'
    when c.operation = 'connect' then case when valid_connection then 'verification' else 'close' end
    when c.operation = 'verify' and p_ok is true then 'verified'
    -- A completed observation supersedes the previous available state,
    -- including when the provider now reports a pending or frozen file.
    when c.operation in ('pull','read') and p_ok is true then
      case when p_report_available is true then 'available' else 'requested' end
    else c.phase end
    where id = c.id;
  return current_access is true and p_ok is true and (c.operation <> 'connect' or valid_connection);
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228061000', revision = null
    where singleton and contract = '20261228060000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
