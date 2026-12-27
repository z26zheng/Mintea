-- Auth owns verified factors. Enrollment state from a client, user metadata,
-- or an unsigned claim must never decide whether financial access needs MFA.
create function public.financial_mfa_authorized_for_session(p_user_id uuid, p_session_id uuid, p_aal text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_user_id is not null and (
    not exists (
      select 1 from auth.mfa_factors factor
      where factor.user_id = p_user_id and factor.status = 'verified'
    )
    or coalesce(p_aal = 'aal2' and exists (
      select 1 from auth.sessions session
      where session.id = p_session_id and session.user_id = p_user_id and session.aal = 'aal2'
    ), false)
  );
$$;

create function public.financial_mfa_authorized()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.financial_mfa_authorized_for_session(
    (select auth.uid()),
    nullif(claims ->> 'session_id', '')::uuid,
    claims ->> 'aal'
  )
  from (select nullif(current_setting('request.jwt.claims', true), '')::jsonb as claims) request;
$$;

revoke all on function public.financial_mfa_authorized(), public.financial_mfa_authorized_for_session(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.financial_mfa_authorized() to authenticated;

-- Restrictive policies compose with existing ownership/visibility policies.
-- Cover the complete app schema through this migration, including Realtime
-- reads that do not go through the Data API's pre-request hook.
do $$
declare
  target record;
begin
  for target in
    select relation.relname
    from pg_class relation
    join pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname = 'public' and relation.relrowsecurity
      and relation.relkind in ('r', 'p')
  loop
    execute format(
      'create policy financial_mfa_gate on public.%I as restrictive for all to authenticated
         using ((select public.financial_mfa_authorized()))
         with check ((select public.financial_mfa_authorized()))',
      target.relname
    );
  end loop;
end;
$$;

-- SECURITY DEFINER RPCs can bypass RLS. PostgREST runs this function after it
-- applies the authenticated role and verified JWT, before dispatching any
-- endpoint. Auth, webhook, and service-role operations have separate gates.
create function public.enforce_financial_mfa()
returns void
language plpgsql
set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then return; end if;
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.enforce_financial_mfa() from public;
grant execute on function public.enforce_financial_mfa() to anon, authenticated;

do $$
declare
  existing_hook text;
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then return; end if;

  -- Preserve any existing deployment-owned hook instead of silently replacing it.
  select substring(setting from length('pgrst.db_pre_request=') + 1)
    into existing_hook
  from pg_db_role_setting configuration
  cross join unnest(configuration.setconfig) setting
  where configuration.setrole in (0, (select oid from pg_roles where rolname = 'authenticator'))
    and setting like 'pgrst.db_pre_request=%'
    and configuration.setdatabase in (0, (select oid from pg_database where datname = current_database()))
    and setting <> 'pgrst.db_pre_request=public.enforce_financial_mfa'
    and setting <> 'pgrst.db_pre_request='
  limit 1;

  if existing_hook is not null then
    raise exception 'Chain the existing PostgREST pre-request hook with the financial MFA gate before installing.';
  end if;

  execute 'alter role authenticator set pgrst.db_pre_request = ''public.enforce_financial_mfa''';
  perform pg_notify('pgrst', 'reload config');
end;
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.enforce_financial_mfa(),
      public.financial_mfa_authorized_for_session(uuid, uuid, text) to service_role;
  end if;
end;
$$;
