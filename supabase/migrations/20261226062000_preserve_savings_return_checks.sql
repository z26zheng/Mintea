-- Ordinary goal removal must leave scheduled and in-flight return checks intact.
-- Account deletion keeps its existing unresolved-transfer guard and cleanup path.
create or replace function public.delete_savings_goal(p_goal_id uuid, p_revision integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  perform 1 from public.profiles where id = actor for share;
  perform 1 from public.savings_goals
  where id = p_goal_id
    and owner_user_id = actor
    and household_id = (select public.current_savings_household_id())
    and revision = p_revision
  for update;

  if not found then
    raise exception 'This goal changed or is unavailable. Review the latest version.'
      using errcode = '40001';
  end if;

  -- Authorization locks the goal, then its rule and occurrence. Reconciliation
  -- can change an occurrence even after the schedule ends, so lock those rows
  -- before checking whether the goal can safely cascade.
  perform 1 from public.automated_savings_rules rule
    where rule.goal_id = p_goal_id order by rule.id for update;
  perform 1 from public.automated_savings_occurrences work
    join public.automated_savings_rules rule on rule.id = work.rule_id
    where rule.goal_id = p_goal_id and work.status in ('submitting', 'pending', 'unknown', 'settled')
    order by work.id for update of work;

  if exists (
    select from public.automated_savings_occurrences work
    join public.automated_savings_rules rule on rule.id = work.rule_id
    where rule.goal_id = p_goal_id and work.status in ('submitting', 'pending', 'unknown')
  ) then
    raise exception 'A savings transfer is still being confirmed. Check its status before deleting this goal.'
      using errcode = '55000';
  end if;

  if exists (
    select from public.automated_savings_occurrences work
    join public.automated_savings_rules rule on rule.id = work.rule_id
    where rule.goal_id = p_goal_id and work.provider = 'dwolla-sandbox' and work.status = 'settled'
      and (work.check_after is not null or work.lease_until > clock_timestamp())
  ) then
    raise exception 'A settled test transfer still has return checks. Revoke any active schedule to stop future transfers and try removing the goal after the checks finish.'
      using errcode = 'MT423';
  end if;

  delete from public.savings_goals where id = p_goal_id;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226062000', revision = null
    where singleton and contract = '20261226061000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
