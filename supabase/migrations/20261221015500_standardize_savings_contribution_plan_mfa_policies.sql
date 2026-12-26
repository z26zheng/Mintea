-- Use the common restrictive assurance policy independently of owner access.
create policy financial_mfa_gate on public.savings_contribution_plans as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.savings_contribution_plan_entries as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));

alter policy savings_contribution_plans_read_owner on public.savings_contribution_plans using (
  exists (select 1 from public.savings_goals goal where goal.id = savings_contribution_plans.goal_id
    and goal.owner_user_id = (select auth.uid())
    and goal.household_id = (select public.current_savings_household_id()))
);
alter policy savings_contribution_plan_entries_read_owner on public.savings_contribution_plan_entries using (
  exists (select 1 from public.savings_goals goal where goal.id = savings_contribution_plan_entries.goal_id
    and goal.owner_user_id = (select auth.uid())
    and goal.household_id = (select public.current_savings_household_id()))
);
