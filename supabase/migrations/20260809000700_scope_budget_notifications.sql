-- Budget alerts must retain the recipient's authorization context even after
-- evaluation, because a shared account can become private before the next read.
alter table public.notifications
  add column budget_month date,
  add column budget_account_ids uuid[];

-- Legacy rows cannot be safely attributed. Keep their IDs and delivery history
-- for deduplication, but remove their contents and cancel unfinished deliveries.
update public.notifications
   set title = 'Budget alert', message = 'This alert is no longer current.',
       payload = '{}'::jsonb, resolved_at = coalesce(resolved_at, now())
 where notification_kind = 'budget';

update public.notification_deliveries as delivery
   set status = 'suppressed', last_error = 'Legacy budget alert retired'
  from public.notifications as notification
 where notification.id = delivery.notification_id
   and notification.notification_kind = 'budget'
   and delivery.status in ('pending', 'sending', 'failed');

-- Also rejects an active legacy writer during the migration-to-function deploy.
alter table public.notifications add constraint notifications_budget_scope_required
  check (
    notification_kind <> 'budget'
    or resolved_at is not null
    or (budget_month is not null and coalesce(cardinality(budget_account_ids), 0) > 0)
  );

create policy notifications_current_budget_scope on public.notifications
  as restrictive for select to authenticated
  using (
    notification_kind <> 'budget'
    or (
      resolved_at is null
      and budget_month = (
        select date_trunc('month', now() at time zone household.timezone)::date
          from public.households as household
         where household.id = notifications.household_id
      )
      and budget_account_ids <@ array(select public.current_visible_account_ids())
    )
  );

-- Only the Edge Function service role calls this with a verified recipient and
-- household. Scope and financial inputs are read together from one snapshot.
create function public.refresh_budget_notifications(p_household_id uuid, p_recipient_user_id uuid)
returns table (month date, upserted integer, resolved integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  reporting_day date;
  reporting_month date;
begin
  select (now() at time zone household.timezone)::date into reporting_day
    from public.households as household
    join public.household_members as member on member.household_id = household.id
   where household.id = p_household_id and member.user_id = p_recipient_user_id
   for update of member;

  if not found then
    raise exception 'Notification recipient is not in this household' using errcode = '42501';
  end if;

  reporting_month := date_trunc('month', reporting_day)::date;

  return query
  with visible_accounts as materialized (
    select account.id
      from public.accounts as account
     where account.household_id = p_household_id
       and account.deleted_at is null
       and (account.visibility = 'family' or account.owner_user_id = p_recipient_user_id)
  ), period_rows as materialized (
    select tx.id, tx.account_id, category.id as category_id, tx.amount_cents, tx.parent_id, tx.has_splits,
           tx.currency, category.system_key, category_group.type as group_type,
           not tx.is_hidden and not tx.is_pending and tx.transfer_pair_id is null
             and category_group.type is distinct from 'transfer' as eligible
      from public.transactions as tx
      join visible_accounts as account on account.id = tx.account_id
      left join public.categories as category
        on category.id = tx.category_id and category.household_id = p_household_id
      left join public.category_groups as category_group
        on category_group.id = category.group_id and category_group.household_id = p_household_id
     where tx.household_id = p_household_id and tx.deleted_at is null
       and tx.date between reporting_month and reporting_day
  ), activity as materialized (
    -- Match the budget/report ledger: posted activity only, count each split
    -- at its eligible children, net credits against expenses, and keep USD.
    select tx.*,
           case when tx.category_id is null or tx.system_key = 'uncategorized'
                then tx.amount_cents > 0
                else coalesce(tx.group_type = 'income', false)
            end as is_income
      from period_rows as tx
      left join period_rows as parent on parent.id = tx.parent_id and parent.account_id = tx.account_id
     where tx.eligible and tx.currency = 'USD' and not tx.has_splits
       and not exists (select 1 from period_rows as child where child.parent_id = tx.id)
       and (tx.parent_id is null or parent.eligible)
  ), spending as (
    select category_id, -sum(amount_cents) as cents,
           array_agg(distinct account_id order by account_id) as accounts
      from activity
     where not is_income
     group by category_id
  ), income as (
    select coalesce(sum(amount_cents), 0) as cents,
           array_agg(distinct account_id order by account_id) as accounts
      from activity
     where is_income
  ), plans as (
    select plan.category_id, plan.planned_cents, category.name
      from public.budget_category_plans as plan
      join public.categories as category
        on category.id = plan.category_id and category.household_id = p_household_id
      join public.category_groups as category_group
        on category_group.id = category.group_id and category_group.household_id = p_household_id
     where plan.household_id = p_household_id and plan.month = reporting_month
       and category_group.type = 'expense' and not category.exclude_from_budget
       and category.system_key is distinct from 'uncategorized'
  ), desired as materialized (
    select 'condition:budget-over:' || to_char(reporting_month, 'YYYY-MM-DD') || ':' || plan.category_id as key,
           'warning' as severity, 'trending-up-outline' as icon,
           plan.name || ' is over budget' as title,
           '$' || to_char((spending.cents - plan.planned_cents) / 100, 'FM999999999999999999990.00')
             || ' over your ' || to_char(reporting_month, 'YYYY-MM') || ' plan.' as message,
           'Review budget' as action_label,
           jsonb_build_object('category_id', plan.category_id, 'month', reporting_month,
                              'planned_cents', plan.planned_cents, 'spent_cents', spending.cents) as payload,
           spending.accounts
      from plans as plan
      join spending on spending.category_id = plan.category_id
     where spending.cents > plan.planned_cents
    union all
    select 'condition:budget-unallocated-income:' || to_char(reporting_month, 'YYYY-MM-DD'),
           'info', 'wallet-outline', 'Income is unallocated',
           '$' || to_char((income.cents - expense_plan.cents) / 100, 'FM999999999999999999990.00')
             || ' is not assigned to a budget this month.',
           'Plan your income',
           jsonb_build_object('month', reporting_month, 'income_cents', income.cents,
                              'planned_expense_cents', expense_plan.cents),
           income.accounts
      from income
      cross join (select coalesce(sum(planned_cents), 0) as cents from plans) as expense_plan
     where income.cents > expense_plan.cents
  ), stale_deliveries as (
    -- Read the previous provenance before reconciliation replaces it. A budget
    -- key gets one outbox record per recipient/month and never reopens an old one.
    update public.notification_deliveries as delivery
       set status = 'suppressed', last_error = 'Budget alert is no longer current'
      from public.notifications as notification
     where notification.id = delivery.notification_id
       and notification.recipient_user_id = p_recipient_user_id and notification.notification_kind = 'budget'
       and delivery.recipient_user_id = p_recipient_user_id
       and delivery.status in ('pending', 'sending', 'failed')
       and (
         notification.household_id <> p_household_id
         or notification.budget_month is distinct from reporting_month
         or notification.resolved_at is not null
         or not coalesce(notification.budget_account_ids <@ array(select id from visible_accounts), false)
         or not exists (select 1 from desired where desired.key = notification.notification_key)
       )
  ), obsolete as (
    update public.notifications as notification
       set title = 'Budget alert', message = 'This alert is no longer current.',
           payload = '{}'::jsonb, budget_account_ids = null, resolved_at = now()
     where notification.household_id = p_household_id and notification.recipient_user_id = p_recipient_user_id
       and notification.notification_kind = 'budget' and notification.resolved_at is null
       and not exists (select 1 from desired where desired.key = notification.notification_key)
     returning 1
  ), saved as (
    insert into public.notifications as notification (
      household_id, recipient_user_id, notification_key, notification_class, notification_kind,
      severity, icon, title, message, action_label, href, payload, budget_month, budget_account_ids
    )
    select p_household_id, p_recipient_user_id, desired.key, 'condition', 'budget', desired.severity,
           desired.icon, desired.title, desired.message, desired.action_label, '/(tabs)/budget', desired.payload,
           reporting_month, desired.accounts
      from desired
    on conflict (recipient_user_id, notification_key) do update
     set household_id = excluded.household_id, severity = excluded.severity, icon = excluded.icon,
         title = excluded.title, message = excluded.message, action_label = excluded.action_label,
         href = excluded.href, payload = excluded.payload, budget_month = excluded.budget_month,
         budget_account_ids = excluded.budget_account_ids, resolved_at = null,
         occurred_at = case when notification.resolved_at is not null then now() else notification.occurred_at end,
         version = case when notification.resolved_at is not null then notification.version + 1 else notification.version end
    returning 1
  )
  select reporting_month, (select count(*)::integer from saved), (select count(*)::integer from obsolete);
end;
$$;

-- Last read before handing off to the provider. A dispatch must still own the
-- exact delivery attempt it claimed, for a current record the recipient can see.
create function public.notification_delivery_is_current(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.notification_deliveries as delivery
      join public.notifications as notification on notification.id = delivery.notification_id
      join public.households as household on household.id = notification.household_id
      join public.household_members as member on member.household_id = household.id
       and member.user_id = p_recipient_user_id
      left join public.notification_states as state on state.user_id = p_recipient_user_id
       and state.notification_key = notification.notification_key
     where delivery.id = p_delivery_id and delivery.recipient_user_id = p_recipient_user_id
       and notification.recipient_user_id = p_recipient_user_id and delivery.status = 'sending'
       and delivery.attempts = p_attempt and delivery.notification_version = p_version
       and notification.version = p_version and notification.resolved_at is null
       and state.read_at is null and (state.dismissed_until is null or state.dismissed_until <= now())
       and (
         notification.notification_kind <> 'budget'
         or (
           notification.budget_month = date_trunc('month', now() at time zone household.timezone)::date
           and notification.budget_account_ids <@ array(
             select account.id from public.accounts as account
              where account.household_id = household.id and account.deleted_at is null
                and (account.visibility = 'family' or account.owner_user_id = p_recipient_user_id)
           )
         )
       )
  );
$$;

revoke all on function public.refresh_budget_notifications(uuid, uuid) from public, anon, authenticated;
revoke all on function public.notification_delivery_is_current(uuid, uuid, integer, integer)
  from public, anon, authenticated;

-- The emulator schema used by migration tests can omit Supabase's service role.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.refresh_budget_notifications(uuid, uuid) to service_role;
    grant execute on function public.notification_delivery_is_current(uuid, uuid, integer, integer) to service_role;
  end if;
end;
$$;
