-- These conditions are read on demand by the recipient's Alerts inbox.
alter table public.notification_preferences add constraint budget_reminders_in_app_only
  check (notification_kind not in ('budget-funding-due', 'budget-expense-due') or not email_enabled);

create function public.current_irregular_budget_reminders(p_household_id uuid, p_viewer_id uuid)
returns table(target_id uuid, category_id uuid, category_name text, due_on date, exact_day boolean, kind text)
language plpgsql security definer set search_path = '' as $$
declare
  today date;
  funding_enabled boolean;
  expense_enabled boolean;
begin
  if p_viewer_id is null or p_viewer_id is distinct from auth.uid() then
    raise exception 'Your current household access could not be verified.' using errcode = '42501';
  end if;
  today := public.budget_irregular_review_day(p_household_id);
  select coalesce(bool_or(preference.notification_kind = 'budget-funding-due'), false),
         coalesce(bool_or(preference.notification_kind = 'budget-expense-due'), false)
    into funding_enabled, expense_enabled
    from public.notification_preferences preference
   where preference.user_id = p_viewer_id and preference.in_app_enabled;
  if not funding_enabled and not expense_enabled then return; end if;

  return query
    select target.id, target.category_id, category.name, schedule.due_on, target.due_date is not null, reminder.kind
      from public.budget_irregular_targets target
      join public.categories category on category.id = target.category_id and category.household_id = target.household_id
      join public.category_groups category_group on category_group.id = category.group_id
        and category_group.household_id = category.household_id
      cross join lateral (select coalesce(target.due_date, (target.due_month + interval '1 month - 1 day')::date) as due_on) schedule
      left join lateral (
        select check_row.target_revision, check_row.recorded_on, check_row.balance_cents
          from public.budget_irregular_funding_checks check_row
         where funding_enabled and check_row.owner_user_id = p_viewer_id
           and check_row.household_id = target.household_id and check_row.target_id = target.id
         order by check_row.position desc limit 1
      ) latest on true
      cross join lateral (select case
        when funding_enabled and (
          latest.recorded_on is distinct from today or latest.target_revision is distinct from target.updated_at
          or latest.balance_cents < target.target_cents
        ) then 'budget-funding-due'
        when expense_enabled and schedule.due_on <= today + 3 then 'budget-expense-due'
      end as kind) reminder
     where target.household_id = p_household_id and target.start_month <= today
       and target.due_month between date_trunc('month', today)::date and today + 7
       and schedule.due_on between today and today + 7
       and category_group.type = 'expense' and not category.exclude_from_budget
       and category.system_key is distinct from 'uncategorized'
       and reminder.kind is not null
     order by schedule.due_on, target.id;
end;
$$;

revoke all on function public.current_irregular_budget_reminders(uuid, uuid) from public, anon, authenticated;
grant execute on function public.current_irregular_budget_reminders(uuid, uuid) to authenticated;
notify pgrst, 'reload schema';
