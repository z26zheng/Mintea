-- Check one preconfigured test identity without granting access or opening a
-- report. Only a current Spinwheel enrollment can reveal further checks.
create function public.inspect_credit_sandbox(p_tester uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with enrolled as (
    select t.user_id from mintea_credit.testers t
    where t.user_id = p_tester and t.mode = 'spinwheel-sandbox'
      and t.enabled_until > statement_timestamp()
  ), eligible as (
    select e.user_id from enrolled e
      join public.profiles p on p.id = e.user_id
      join public.household_members m on m.user_id = e.user_id and m.household_id = p.household_id
      join public.households h on h.id = m.household_id
    where h.plaid_environment = 'sandbox'
      and not exists (select 1 from public.account_deletion_requests d where d.user_id = e.user_id)
  )
  select jsonb_build_object(
    'enrolled', exists (select 1 from enrolled),
    'eligibleHousehold', exists (select 1 from eligible),
    'verifiedFactor', exists (
      select 1 from eligible e join auth.mfa_factors f on f.user_id = e.user_id and f.status = 'verified'
    )
  );
$$;
revoke all on function public.inspect_credit_sandbox(uuid) from public, anon, authenticated, service_role;
grant execute on function public.inspect_credit_sandbox(uuid) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227030500', revision = null
    where singleton and contract = '20261227021000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
