create or replace function public.record_family_savings_contribution(
  p_household_id uuid, p_goal_id uuid, p_revision text, p_request_id uuid, p_amount_cents bigint
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := public.family_savings_current_membership(p_household_id);
  goal public.family_savings_goal_summary := public.lock_family_savings_goal(p_household_id, p_goal_id, viewer);
  existing public.family_savings_goal_contributions;
  entry_id uuid;
begin
  if p_request_id is null or p_amount_cents is null or p_amount_cents not between 1 and 10000000000 then
    raise exception 'Enter a positive savings contribution.' using errcode = '22023';
  end if;

  select * into existing from public.family_savings_goal_contributions
  where goal_id = p_goal_id and user_id = auth.uid() and membership_token = viewer and request_id = p_request_id;
  if found then
    if existing.amount_cents is distinct from p_amount_cents then
      raise exception 'This contribution was already saved with a different amount.' using errcode = '40001';
    end if;
    if existing.removed_at is not null then
      raise exception 'This contribution was already removed from the Family goal.' using errcode = '22023';
    end if;
    return existing.id;
  end if;

  if goal.revision is distinct from p_revision then
    raise exception 'This Family goal changed. Review the latest goal and try again.' using errcode = '40001';
  end if;
  if goal.saved_cents + p_amount_cents > 10000000000 then
    raise exception 'This contribution would exceed the supported savings total.' using errcode = '22023';
  end if;

  insert into public.family_savings_goal_contributions
    (goal_id, user_id, membership_token, request_id, amount_cents, recorded_on)
  select p_goal_id, auth.uid(), viewer, p_request_id, p_amount_cents, (clock_timestamp() at time zone household.timezone)::date
  from public.households household where household.id = p_household_id
  returning id into entry_id;
  update public.family_savings_goals set revision = revision + 1 where id = p_goal_id;
  return entry_id;
end;
$$;

notify pgrst, 'reload schema';
