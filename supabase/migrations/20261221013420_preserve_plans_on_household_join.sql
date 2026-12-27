-- Keep private caps for deleted tags and open Family goals that the joining
-- owner can still see and close in their current household.
create or replace function public.household_has_unmovable_resources(p_household_id uuid, p_owner_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select
    exists (select 1 from public.accounts where household_id = p_household_id)
    or exists (select 1 from public.plaid_items where household_id = p_household_id)
    or exists (select 1 from public.transactions where household_id = p_household_id)
    or exists (select 1 from public.transaction_rules where household_id = p_household_id)
    or exists (select 1 from public.merchants where household_id = p_household_id)
    or exists (select 1 from public.tags where household_id = p_household_id)
    or exists (select 1 from public.budget_category_plans where household_id = p_household_id)
    or exists (select 1 from public.budget_tag_plans where household_id = p_household_id)
    or exists (select 1 from public.budget_month_caps where household_id = p_household_id)
    or exists (select 1 from public.budget_irregular_targets where household_id = p_household_id)
    or exists (select 1 from public.plaid_exchange_requests
      where household_id = p_household_id and local_item_id is null and closed_at is null
        and (provider_access_token is not null or lease_expires_at > clock_timestamp()))
    -- Existing delete hooks move the joining owner's private goals and views.
    or exists (select 1 from public.savings_goals where household_id = p_household_id and owner_user_id <> p_owner_id)
    or exists (
      select 1 from public.family_savings_goals goal
      where goal.household_id = p_household_id and goal.creator_id = p_owner_id and goal.closed_at is null
        and exists (
          select 1 from public.family_savings_live_members(p_household_id, goal.id) member
          where member.user_id = p_owner_id and member.membership_token = goal.creator_membership_token
        )
    )
    or exists (select 1 from public.recurring_bill_plans where household_id = p_household_id)
    or exists (select 1 from public.saved_reports where household_id = p_household_id and owner_user_id <> p_owner_id)
    or exists (select 1 from public.manual_transaction_requests where household_id = p_household_id)
    or exists (
      select 1 from public.family_invitations where household_id = p_household_id
        and accepted_at is null and revoked_at is null and expires_at > now()
    )
    or exists (select 1 from public.households where id = p_household_id and name <> 'My Household')
    or public.household_category_configuration(p_household_id) is distinct from (
      select configuration from public.family_bootstrap_category_configuration
    );
$$;
