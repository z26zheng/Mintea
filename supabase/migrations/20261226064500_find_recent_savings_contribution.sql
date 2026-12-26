-- Scheduled contribution reviews need one current match from the private journal.
create index savings_contribution_active_match_idx
  on public.savings_goal_contributions (goal_id, amount_cents, created_at desc, id desc)
  where reversed_at is null;

create function public.find_recent_savings_contribution(
  p_reader_id uuid, p_household_id uuid, p_goal_id uuid, p_revision integer, p_amount_cents bigint, p_cutoff timestamptz
)
returns table (id uuid, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
  reviewed_at timestamptz := statement_timestamp();
begin
  if viewer is null or viewer is distinct from p_reader_id
      or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is null or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  if p_amount_cents is null or p_amount_cents not between 1 and 10000000000
      or p_cutoff is null or not isfinite(p_cutoff) or p_cutoff > reviewed_at then
    raise exception 'Review a recent contribution with a supported amount.' using errcode = '22023';
  end if;

  -- This stable read verifies the goal and journal in the same snapshot.
  if not exists (
    select from public.savings_goals goal
    where goal.id = p_goal_id and goal.owner_user_id = viewer and goal.household_id = p_household_id
      and goal.revision = p_revision
  ) then
    raise exception 'The goal changed while checking its recent contribution. Review the latest goal.' using errcode = '40001';
  end if;

  return query
    select contribution.id, contribution.created_at
    from public.savings_goal_contributions contribution
    where contribution.goal_id = p_goal_id and contribution.amount_cents = p_amount_cents
      and contribution.reversed_at is null
      and contribution.created_at between greatest(p_cutoff, reviewed_at - interval '24 hours') and reviewed_at
    order by contribution.created_at desc, contribution.id desc
    limit 1;
end;
$$;

revoke all on function public.find_recent_savings_contribution(uuid,uuid,uuid,integer,bigint,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.find_recent_savings_contribution(uuid,uuid,uuid,integer,bigint,timestamptz)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226064500', revision = null
    where singleton and contract = '20261226062000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
