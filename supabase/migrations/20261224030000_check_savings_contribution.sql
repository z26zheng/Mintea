-- Resolve one client request without exposing the journal's request IDs.
create function public.check_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_request_id text, p_amount_cents bigint
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare viewer uuid := auth.uid();
begin
  if viewer is null or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;

  return (
    select contribution.id
    from public.savings_goal_contributions contribution
    join public.savings_goals goal on goal.id = contribution.goal_id
    where goal.id = p_goal_id and goal.household_id = p_household_id and goal.owner_user_id = viewer
      and contribution.request_id = p_request_id and contribution.amount_cents = p_amount_cents
  );
end;
$$;

revoke all on function public.check_savings_contribution(uuid, uuid, text, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.check_savings_contribution(uuid, uuid, text, bigint) to authenticated;

do $release$
declare rpc constant text := 'public.check_savings_contribution(uuid,uuid,text,bigint)';
begin
  if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
     or has_function_privilege('service_role', rpc, 'EXECUTE') then
    raise exception 'Could not verify savings contribution check permissions';
  end if;

  update mintea_deploy.backend set contract = '20261224030000', revision = null
    where singleton and contract = '20261224020000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
