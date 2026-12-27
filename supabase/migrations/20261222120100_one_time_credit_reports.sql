-- An enrolled tester must be a member of a Sandbox household and use a
-- verified second factor. Only the Edge Function can call these RPCs.
create table mintea_credit.testers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  mode text not null check (mode in ('simulator','spinwheel-sandbox')),
  enabled_until timestamptz not null
);
create table mintea_credit.consents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  mode text not null check (mode in ('simulator','spinwheel-sandbox')),
  bureau text not null check (bureau in ('TransUnion','Equifax')),
  model text not null default 'VANTAGE_SCORE_4_0' check (model = 'VANTAGE_SCORE_4_0'),
  scope text not null default 'one-report' check (scope = 'one-report'),
  terms_version text not null default 'v1.1' check (terms_version = 'v1.1'),
  terms_language text not null default 'en' check (terms_language = 'en'),
  consent_type text not null default 'WRITTEN' check (consent_type = 'WRITTEN'),
  disclosure_version text not null default '2026-12-22',
  accepted_at timestamptz not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  removed_at timestamptz,
  provider_user uuid,
  connection_id uuid,
  challenge_until timestamptz,
  attempts integer not null default 0 check (attempts between 0 and 5),
  requested_at timestamptz,
  phase text not null check (phase in ('opening','verification','verified','requested','available','close','removed')),
  claim uuid,
  operation text check (operation in ('connect','verify','pull','read','pdf','revoke')),
  leased_until timestamptz,
  check ((claim is null) = (leased_until is null) and (claim is null) = (operation is null)),
  check ((phase = 'removed') = (removed_at is not null)),
  check (removed_at is null or (revoked_at is not null and provider_user is null and connection_id is null))
);
create unique index credit_one_active on mintea_credit.consents(user_id) where removed_at is null;
create unique index credit_provider_owner on mintea_credit.consents(mode,provider_user) where provider_user is not null;
create index credit_recent_consent on mintea_credit.consents(user_id,accepted_at desc);
create index credit_expiry on mintea_credit.consents(expires_at) where removed_at is null;
alter table mintea_credit.testers enable row level security;
alter table mintea_credit.consents enable row level security;
revoke all on all tables in schema mintea_credit from public, anon, authenticated, service_role;

create function mintea_credit.allowed_mode(p_owner uuid, p_session uuid)
returns text language sql stable security definer set search_path = '' as $$
  select t.mode
  from mintea_credit.testers t join public.profiles p on p.id = t.user_id
    join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    join public.households h on h.id = p.household_id
  where t.user_id = p_owner and t.enabled_until > statement_timestamp() and h.plaid_environment = 'sandbox'
    and exists (select 1 from auth.sessions s where s.id = p_session and s.user_id = p_owner and s.aal = 'aal2')
    and exists (select 1 from auth.mfa_factors f where f.user_id = p_owner and f.status = 'verified')
    and not exists (select 1 from public.account_deletion_requests d where d.user_id = p_owner)
$$;
revoke all on function mintea_credit.allowed_mode(uuid,uuid) from public, anon, authenticated, service_role;

create function public.credit_report_status(p_owner uuid, p_session uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  allowed text := mintea_credit.allowed_mode(p_owner,p_session);
  next_pull timestamptz;
begin
  select * into c from mintea_credit.consents where user_id = p_owner and removed_at is null;
  select max(requested_at) + interval '24 hours' into next_pull from mintea_credit.consents where user_id = p_owner;
  if c.id is null then
    return jsonb_build_object('mode',allowed,'phase','off','nextPull',next_pull);
  end if;
  return jsonb_build_object('mode',c.mode,'id',c.id,'bureau',c.bureau,'phase',case
    when c.revoked_at is not null or c.expires_at <= statement_timestamp() or c.mode is distinct from allowed then 'close'
    when c.leased_until > statement_timestamp() then 'busy'
    when c.phase = 'opening' or (c.phase = 'verification' and (c.challenge_until <= statement_timestamp() or c.attempts >= 5)) then 'close'
    else c.phase end, 'expiresAt',c.expires_at,'challengeUntil',c.challenge_until,'nextPull',next_pull);
end;
$$;

-- Reserve the operation before any external call. Connect and pull are
-- consumed even if the worker loses the response. Recovery reads only.
create function public.claim_credit_report_action(
  p_owner uuid, p_session uuid, p_mode text, p_action text, p_id uuid, p_bureau text, p_disclosure text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  moment timestamptz;
  allowed text;
begin
  perform 1 from public.profiles where id = p_owner for update;
  select * into c from mintea_credit.consents where user_id = p_owner and removed_at is null for update;
  moment := clock_timestamp();
  if p_action is null or p_action not in ('connect','verify','pull','read','pdf','revoke')
     or p_mode is null or p_mode not in ('simulator','spinwheel-sandbox') then
    raise exception 'Invalid request' using errcode = '22023';
  end if;
  if p_action = 'revoke' then
    if c.id is null or c.id is distinct from p_id or c.mode <> p_mode then
      raise exception 'Credit session changed' using errcode = '40001';
    end if;
    update mintea_credit.consents set revoked_at = coalesce(revoked_at,moment) where id = c.id;
    if c.leased_until > moment then return jsonb_build_object('waiting', true); end if;
  else
    allowed := mintea_credit.allowed_mode(p_owner,p_session);
    if allowed is distinct from p_mode then raise exception 'Credit session unavailable' using errcode = '42501'; end if;
    if p_action = 'connect' then
      if c.id is not null or p_id is not null or p_disclosure is distinct from '2026-12-22'
         or p_bureau is null or p_bureau not in ('TransUnion','Equifax') then
        raise exception 'Check the credit disclosure' using errcode = '22023';
      end if;
      if exists (select 1 from mintea_credit.consents where user_id = p_owner and
          (requested_at > moment - interval '24 hours' or accepted_at > moment - interval '1 minute'))
         or (select count(*) from mintea_credit.consents where user_id = p_owner and accepted_at > moment - interval '24 hours') >= 3 then
        raise exception 'Please try later' using errcode = '54000';
      end if;
      insert into mintea_credit.consents(user_id,mode,bureau,accepted_at,expires_at,phase)
        values (p_owner,p_mode,p_bureau,moment,moment + interval '15 minutes','opening') returning * into c;
    elsif c.id is null or c.id is distinct from p_id or c.mode <> p_mode or c.revoked_at is not null
        or c.expires_at <= moment or c.leased_until > moment then
      raise exception 'Credit session changed' using errcode = '40001';
    elsif p_action = 'verify' and c.phase = 'verification' and c.attempts < 5 and c.challenge_until > moment then
      update mintea_credit.consents set attempts = attempts + 1 where id = c.id;
    elsif p_action = 'pull' and c.phase = 'verified' and c.requested_at is null
        and p_bureau = c.bureau and p_disclosure = c.disclosure_version then
      update mintea_credit.consents set requested_at = moment, phase = 'requested' where id = c.id;
    elsif (p_action = 'read' and c.phase in ('requested','available')) or (p_action = 'pdf' and c.phase = 'available') then
      null;
    else
      raise exception 'Finish the current step first' using errcode = '40001';
    end if;
  end if;
  update mintea_credit.consents set claim = gen_random_uuid(), operation = p_action,
    leased_until = moment + interval '45 seconds' where id = c.id returning * into c;
  return jsonb_build_object('claim',c.claim,'id',c.id,'mode',c.mode,'bureau',c.bureau,
    'acceptedAt',c.accepted_at,'providerUser',c.provider_user,'connectionId',c.connection_id,
    'expiresAt',c.expires_at,'leasedUntil',c.leased_until);
end;
$$;

-- Return whether the caller can still see this result. A revocation during
-- I/O must win, while preserving the exact mapping needed for remote deletion.
create function public.finish_credit_report_action(
  p_owner uuid, p_session uuid, p_id uuid, p_claim uuid, p_ok boolean,
  p_provider_user uuid, p_connection_id uuid, p_challenge_until timestamptz
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  c mintea_credit.consents%rowtype;
  moment timestamptz;
  current_access boolean;
begin
  select * into c from mintea_credit.consents where id = p_id and user_id = p_owner and claim = p_claim for update;
  if not found then return false; end if;
  moment := clock_timestamp();
  current_access := c.revoked_at is null and c.expires_at > moment and c.leased_until > moment
    and c.mode is not distinct from mintea_credit.allowed_mode(p_owner,p_session);
  if c.operation = 'revoke' and p_ok is true then
    update mintea_credit.consents set removed_at = moment, phase = 'removed', provider_user = null,
      connection_id = null, challenge_until = null, claim = null, operation = null, leased_until = null where id = c.id;
    return true;
  end if;
  if c.operation = 'connect' and p_ok is true then
    if p_provider_user is null or p_connection_id is null or p_challenge_until is null then
      raise exception 'Missing credit connection' using errcode = '22023';
    end if;
    update mintea_credit.consents set provider_user = p_provider_user, connection_id = p_connection_id,
      challenge_until = least(p_challenge_until, accepted_at + interval '5 minutes') where id = c.id;
  end if;
  update mintea_credit.consents set claim = null, operation = null, leased_until = null, phase = case
    when not current_access then 'close'
    when c.operation = 'connect' then case when p_ok then 'verification' else 'close' end
    when c.operation = 'verify' and p_ok is true then 'verified'
    when c.operation in ('pull','read') and p_ok is true then 'available'
    else c.phase end
    where id = c.id;
  return current_access and p_ok is true;
end;
$$;

create function public.pending_credit_cleanup()
returns table(owner_id uuid, consent_id uuid, mode text)
language sql security definer set search_path = '' as $$
  select user_id,id,mode from mintea_credit.consents where removed_at is null
    and (revoked_at is not null or expires_at <= statement_timestamp() or phase = 'close')
    and (leased_until is null or leased_until < statement_timestamp())
    order by expires_at, id limit 20
$$;

create function public.credit_report_deletion_blocked(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from mintea_credit.consents where user_id = p_user_id and removed_at is null)
$$;

create function mintea_credit.guard_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.credit_report_deletion_blocked(new.user_id) then
    raise exception 'Close the credit session before deleting this account' using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function mintea_credit.guard_deletion() from public, anon, authenticated, service_role;
create trigger close_credit_before_account_deletion before insert on public.account_deletion_requests
  for each row execute function mintea_credit.guard_deletion();

revoke all on function public.credit_report_status(uuid,uuid),
  public.claim_credit_report_action(uuid,uuid,text,text,uuid,text,text),
  public.finish_credit_report_action(uuid,uuid,uuid,uuid,boolean,uuid,uuid,timestamptz),
  public.pending_credit_cleanup(), public.credit_report_deletion_blocked(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.credit_report_status(uuid,uuid),
  public.claim_credit_report_action(uuid,uuid,text,text,uuid,text,text),
  public.finish_credit_report_action(uuid,uuid,uuid,uuid,boolean,uuid,uuid,timestamptz),
  public.pending_credit_cleanup(), public.credit_report_deletion_blocked(uuid)
  to service_role;
