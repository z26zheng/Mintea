-- Apply one reviewed change set. Any failed precondition rolls back the batch.
create function public.apply_budget_history_reset(
  p_household_id uuid,
  p_month date,
  p_family_accounts uuid[],
  p_rows jsonb
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  requested integer;
  reviewed record;
  current_accounts uuid[];
  changed_account_message constant text := 'Family account access changed. Review the latest history before saving.';
  changed_plan_message constant text := 'The limits or categories changed. Review the latest amounts before saving.';
begin
  if (select auth.uid()) is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your account before changing budget limits.' using errcode = '42501';
  end if;
  perform 1 from public.profiles profile
    where profile.id = (select auth.uid()) and profile.household_id = p_household_id for share;
  if not found or p_household_id not in (select public.current_household_ids()) then
    raise exception 'Your current household access could not be verified.' using errcode = '42501';
  end if;
  if p_month is null or p_month = 'infinity'::date or p_month = '-infinity'::date
    or p_month <> date_trunc('month', p_month)::date
    or jsonb_typeof(p_rows) is distinct from 'array'
  then
    raise exception 'Review a month and its suggested limits first.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_rows);
  if requested = 0 or requested <> (
    select count(distinct input.category_id)
    from jsonb_to_recordset(p_rows) input(category_id uuid, planned_cents bigint, category_updated_at timestamptz,
      expected_id uuid, expected_updated_at timestamptz)
    where input.planned_cents between 1 and 9007199254740991 and input.category_updated_at is not null
      and (input.expected_id is null) = (input.expected_updated_at is null)
  ) then
    raise exception 'Review distinct limits with valid amounts in whole cents.' using errcode = '22023';
  end if;

  select array(select account.id from public.accounts account
    where account.household_id = p_household_id and account.visibility = 'family'
      and account.deleted_at is null and account.merged_into_account_id is null
    order by account.id for share) into current_accounts;
  if cardinality(current_accounts) = 0 or current_accounts is distinct from array(select unnest(p_family_accounts) order by 1) then
    raise exception '%', changed_account_message using errcode = '40001';
  end if;

  for reviewed in
    select * from jsonb_to_recordset(p_rows) input(category_id uuid, planned_cents bigint, category_updated_at timestamptz,
      expected_id uuid, expected_updated_at timestamptz) order by category_id
  loop
    perform 1 from public.categories category
      join public.category_groups category_group on category_group.id = category.group_id
        and category_group.household_id = category.household_id
      where category.id = reviewed.category_id and category.household_id = p_household_id
        and category.updated_at = reviewed.category_updated_at
        and category_group.type = 'expense' and not category.exclude_from_budget
        and category.system_key is distinct from 'uncategorized'
      for update of category for share of category_group;
    if not found or exists (
      select 1 from public.budget_irregular_targets target
      where target.household_id = p_household_id and target.category_id = reviewed.category_id
        and p_month between target.start_month and target.due_month
    ) then
      raise exception '%', changed_plan_message using errcode = '40001';
    end if;

    if reviewed.expected_id is null then
      insert into public.budget_category_plans (household_id, category_id, month, planned_cents)
      values (p_household_id, reviewed.category_id, p_month, reviewed.planned_cents)
      on conflict (category_id, month) do nothing;
    else
      update public.budget_category_plans plan
      set planned_cents = reviewed.planned_cents, carry_forward_cents = 0
      where plan.id = reviewed.expected_id and plan.household_id = p_household_id
        and plan.category_id = reviewed.category_id and plan.month = p_month
        and plan.updated_at = reviewed.expected_updated_at and plan.planned_cents <> reviewed.planned_cents;
    end if;
    if not found then
      raise exception '%', changed_plan_message using errcode = '40001';
    end if;
  end loop;

  -- A new schedule may have landed while the reviewed limits were checked.
  if exists (
    select 1 from public.budget_irregular_targets target
    join jsonb_to_recordset(p_rows) input(category_id uuid) on input.category_id = target.category_id
    where target.household_id = p_household_id and p_month between target.start_month and target.due_month
  ) then
    raise exception '%', changed_plan_message using errcode = '40001';
  end if;
  return requested;
end;
$$;

revoke all on function public.apply_budget_history_reset(uuid, date, uuid[], jsonb) from public, anon;
grant execute on function public.apply_budget_history_reset(uuid, date, uuid[], jsonb) to authenticated;
