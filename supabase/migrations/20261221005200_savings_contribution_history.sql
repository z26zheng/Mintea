-- The original journal is a private idempotency ledger. Give each addition a
-- stable, unrelated public identifier for paging. Never return request keys.
alter table public.savings_goal_contributions
  add column id uuid not null default gen_random_uuid();
create unique index savings_contribution_id_idx on public.savings_goal_contributions(id);
create index savings_contribution_goal_idx on public.savings_goal_contributions(goal_id, id);

create function public.list_savings_contributions(
  p_household_id uuid,
  p_after_id uuid,
  p_limit integer,
  p_goal_id uuid
)
returns table (id uuid, goal_id uuid, amount_cents bigint, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.financial_mfa_authorized()
      or p_household_id is null
      or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception 'Choose a page size between 1 and 500.' using errcode = '22023';
  end if;

  return query
  select c.id, c.goal_id, c.amount_cents, c.created_at
  from public.savings_goal_contributions c
    join public.savings_goals g on g.id = c.goal_id
  where g.household_id = p_household_id
    and g.owner_user_id = (select auth.uid())
    and (p_goal_id is null or c.goal_id = p_goal_id)
    and (p_after_id is null or c.id > p_after_id)
  order by c.id
  limit p_limit;
end;
$$;

revoke all on function public.list_savings_contributions(uuid, uuid, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.list_savings_contributions(uuid, uuid, integer, uuid)
  to authenticated;
notify pgrst, 'reload schema';
