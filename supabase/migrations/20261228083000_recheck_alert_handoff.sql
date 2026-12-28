-- Reuse the posted ledger calculation for generation and for the final
-- budget email eligibility check. This query never writes ledger or alert state.
create function mintea_mail.budget_notification_conditions(
  p_household_id uuid, p_recipient_user_id uuid, p_reporting_day date
) returns table (
  key text, severity text, icon text, title text, message text, action_label text, payload jsonb, accounts uuid[]
) language sql stable set search_path = '' as $$
  with reporting as (select date_trunc('month', p_reporting_day)::date as month),
  visible_accounts as materialized (
    select account.id
      from public.accounts as account
     where account.household_id = p_household_id
       and account.deleted_at is null and account.merged_into_account_id is null
       and (account.visibility = 'family' or account.owner_user_id = p_recipient_user_id)
  ), period_rows as materialized (
    select tx.id, tx.account_id, category.id as category_id, tx.amount_cents, tx.parent_id, tx.has_splits,
           tx.date, tx.plaid_split_adjustment, category.system_key, category_group.type as group_type,
           not tx.is_hidden and not tx.is_pending and tx.transfer_pair_id is null
             and category_group.type is distinct from 'transfer' as eligible
      from public.transactions as tx
      join visible_accounts as account on account.id = tx.account_id
      left join public.categories as category
        on category.id = tx.category_id and category.household_id = p_household_id
      left join public.category_groups as category_group
        on category_group.id = category.group_id and category_group.household_id = p_household_id
      cross join reporting
     where tx.household_id = p_household_id and tx.deleted_at is null
       and tx.date between reporting.month and p_reporting_day
       and upper(btrim(tx.currency)) = 'USD'
  ), activity as materialized (
    -- Match the budget/report ledger: posted activity only, count each split
    -- at its eligible children, net credits against expenses, and keep USD.
    select tx.*,
           case
             when tx.category_id is not null and tx.system_key is distinct from 'uncategorized'
               then coalesce(tx.group_type = 'income', false)
             -- A bank adjustment is the difference from the original allocations.
             -- A positive correction to a purchase is an expense credit, and a
             -- negative correction to a deposit reduces income. Compare amounts
             -- directly so the original sign is known even for a zeroed total.
             when tx.plaid_split_adjustment and parent.category_id is not null
                  and parent.system_key is distinct from 'uncategorized'
               then coalesce(parent.group_type = 'income', false)
             when tx.plaid_split_adjustment then parent.amount_cents > tx.amount_cents
             else tx.amount_cents > 0
           end as is_income
      from period_rows as tx
      left join period_rows as parent on parent.id = tx.parent_id and parent.account_id = tx.account_id
       and parent.date = tx.date and parent.parent_id is null
     where tx.eligible and not tx.has_splits
       and not exists (
         select 1 from period_rows as child
          where child.parent_id = tx.id and child.account_id = tx.account_id and child.date = tx.date
            and tx.parent_id is null
       )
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
      cross join reporting
     where plan.household_id = p_household_id and plan.month = reporting.month
       and category_group.type = 'expense' and not category.exclude_from_budget
       and category.system_key is distinct from 'uncategorized'
  )
  select 'condition:budget-over:' || to_char(reporting.month, 'YYYY-MM-DD') || ':' || plan.category_id as key,
    'warning' as severity, 'trending-up-outline' as icon,
    plan.name || ' is over budget' as title,
    '$' || to_char((spending.cents - plan.planned_cents) / 100, 'FM999999999999999999990.00')
      || ' over your ' || to_char(reporting.month, 'YYYY-MM') || ' plan.' as message,
    'Review budget' as action_label,
    jsonb_build_object('category_id', plan.category_id, 'month', reporting.month,
                       'planned_cents', plan.planned_cents, 'spent_cents', spending.cents) as payload,
    spending.accounts
    from plans as plan
    join spending on spending.category_id = plan.category_id
    cross join reporting
    where spending.cents > plan.planned_cents
  union all
  select 'condition:budget-unallocated-income:' || to_char(reporting.month, 'YYYY-MM-DD'),
    'info', 'wallet-outline', 'Income is unallocated',
    '$' || to_char((income.cents - expense_plan.cents) / 100, 'FM999999999999999999990.00')
      || ' is not assigned to a budget this month.',
    'Plan your income',
    jsonb_build_object('month', reporting.month, 'income_cents', income.cents,
                       'planned_expense_cents', expense_plan.cents),
    income.accounts
    from income
    cross join reporting
    cross join (select coalesce(sum(planned_cents), 0) as cents from plans) as expense_plan
    where income.cents > expense_plan.cents;
$$;
revoke all on function mintea_mail.budget_notification_conditions(uuid,uuid,date) from public, anon, authenticated, service_role;

create or replace function public.refresh_budget_notifications(p_household_id uuid, p_recipient_user_id uuid)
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
       and account.deleted_at is null and account.merged_into_account_id is null
       and (account.visibility = 'family' or account.owner_user_id = p_recipient_user_id)
  ), desired as materialized (
    select * from mintea_mail.budget_notification_conditions(p_household_id,p_recipient_user_id,reporting_day)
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

create or replace function mintea_mail.alert_source_at(
  p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean, p_at timestamptz, p_email boolean
)
returns text language sql stable set search_path = '' as $$
  select coalesce((
    select case
      -- Defer an eligible delivery during a snooze or a stale severity.
      -- Neither state may authorize opening an old push.
      when p_for_delivery and notice.notification_kind = 'connection-health'
        and (state.dismissed_until > p_at or
          (notice.notification_key = 'condition:connection-reconnect' and bank.critical <> (notice.severity = 'critical')))
        then 'quiet'
      when p_for_delivery and mintea_mail.quiet_at(zone.name, pref.quiet_hours_start, pref.quiet_hours_end, p_at)
        then 'quiet'
      else 'ready'
    end
    from public.notifications notice
    join public.households household on household.id = notice.household_id
    left join public.notification_preferences pref on pref.user_id = p_user_id and pref.notification_kind = notice.notification_kind
    left join public.notification_states state on state.user_id = p_user_id
      and state.household_id = notice.household_id and state.notification_key = notice.notification_key
    left join lateral public.notification_connection_conditions(household.id, p_user_id, p_at) bank
      on notice.notification_kind = 'connection-health'
    left join pg_catalog.pg_timezone_names zone on zone.name = pref.timezone
    where notice.id = p_notification_id and notice.version = p_version and notice.resolved_at is null
      and notice.recipient_user_id = p_user_id and notice.household_id = p_household_id
      and case when p_email then pref.email_enabled
        else coalesce(pref.in_app_enabled, notice.notification_kind <> 'weekly-review') end
      and state.read_at is null and state.dismissed_at is null
      and (state.dismissed_until is null or state.dismissed_until <= p_at
        or (p_for_delivery and notice.notification_kind = 'connection-health'))
      and case notice.notification_kind
        when 'family-membership' then mintea_mail.family_event_current(notice)
        when 'weekly-review' then exists (
          select 1 from public.weekly_review_reminder_window(household.timezone, p_at) bounds
          where bounds.available and notice.weekly_review_week = bounds.week_start
        )
        when 'budget' then notice.budget_month = date_trunc('month', p_at at time zone household.timezone)::date
          and notice.budget_account_ids <@ array(
            select account.id from public.accounts account where account.household_id = household.id
              and account.deleted_at is null and (account.visibility = 'family' or account.owner_user_id = p_user_id)
          )
          and (not p_email or exists (
            select 1 from mintea_mail.budget_notification_conditions(
              p_household_id,p_user_id,(p_at at time zone household.timezone)::date
            ) current_condition
            where current_condition.key = notice.notification_key
          ))
        when 'connection-health' then case notice.notification_key
          when 'condition:connection-reconnect' then bank.reconnect and notice.severity in ('warning','critical')
            and (p_for_delivery or bank.critical = (notice.severity = 'critical'))
          when 'condition:connection-stale' then bank.stale and notice.severity = 'warning'
          else false end
        else false
      end
  ), 'suppressed');
$$;

create or replace function mintea_mail.reserve_capacity() returns trigger
language plpgsql set search_path = '' set lock_timeout = '1s' as $$
declare
  destination text;
  observed timestamptz;
  admitted timestamptz;
begin
  if new.admitted_attempts is null or
    (tg_op = 'UPDATE' and new.admitted_attempts is not distinct from old.admitted_attempts)
  then return new; end if;
  -- Preserve reader, job, capacity and address lock order. Spend the
  -- reservation only after the waits and final eligibility checks.
  perform 1 from mintea_mail.send_capacity where singleton for update;
  select lower(u.email) into destination from auth.users u where u.id = new.recipient_id;
  perform pg_advisory_xact_lock(hashtextextended('mintea-suppression:' || destination, 0));
  observed := clock_timestamp();
  -- Read again after both waits. Roll back this entire claim if the
  -- earlier authorization became stale. The next pass uses the ordinary
  -- suppression or address-change path without spending another attempt.
  perform 1 from auth.users u
      where u.id = new.recipient_id and lower(u.email) = destination
        and u.email_confirmed_at is not null and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= observed)
        and sha256(convert_to(new.delivery_id::text || ':' || new.version::text || ':' || destination, 'UTF8')) = new.address_binding
        and not exists (select 1 from public.notification_email_suppressions s where s.email = destination)
        and not exists (select 1 from public.account_deletion_requests where user_id = u.id)
      for share of u nowait;
  if not found or (tg_op = 'UPDATE' and new.first_at <= observed - interval '23 hours') then
    raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
  end if;

  -- Membership changes do not take the reader mail lock. Pin the exact
  -- membership and source until commit without ever waiting on a writer
  -- behind the global capacity lock.
  if new.access_notice then
    perform 1 from mintea_mail.access_outbox j
      join public.profiles p on p.id = j.recipient_id and p.household_id = j.household_id
      join public.household_members m on m.user_id = p.id and m.household_id = j.household_id
        and m.membership_token = j.membership_token
      join public.notifications n on n.id = j.id and n.household_id = j.household_id
        and n.recipient_user_id = p.id and n.notification_kind = 'family-access' and n.resolved_at is null
      where j.id = new.delivery_id and j.recipient_id = new.recipient_id
        and j.state in ('pending','sending') and j.attempts = new.attempt - 1
        and j.created_at > observed - interval '24 hours'
      for share of p,m,n nowait;
  else
    perform 1 from public.notification_deliveries d
      join public.notifications n on n.id = d.notification_id and n.recipient_user_id = d.recipient_user_id
      join public.profiles p on p.id = d.recipient_user_id and p.household_id = n.household_id
      join public.households h on h.id = p.household_id
      join public.household_members m on m.user_id = p.id and m.household_id = h.id
      join public.notification_preferences pref on pref.user_id = p.id and pref.notification_kind = n.notification_kind
        and pref.email_enabled and pref.email_consent_id = d.email_consent_id
      where d.id = new.delivery_id and d.recipient_user_id = new.recipient_id
        and d.notification_version = new.version and d.channel = 'email'
        and d.status = 'sending' and d.attempts = new.attempt
        and (tg_op = 'UPDATE' or n.occurred_at > observed - interval '24 hours')
        and mintea_mail.alert_source_at(n.id,new.version,p.id,h.id,true,observed,true) = 'ready'
        -- If Monday at nine passed in the queue, reselect with the new
        -- weekly reminder before a lower-priority first handoff.
        and not (tg_op = 'INSERT' and n.notification_kind <> 'weekly-review'
          and not (n.notification_kind = 'connection-health' and n.severity = 'critical')
          and (new.last_at at time zone h.timezone) < date_trunc('week', observed at time zone h.timezone) + interval '9 hours'
          and (observed at time zone h.timezone) >= date_trunc('week', observed at time zone h.timezone) + interval '9 hours'
          and exists (select 1 from public.notification_preferences w
            where w.user_id = p.id and w.notification_kind = 'weekly-review' and w.email_enabled))
      for share of p,m,n,h,pref nowait;
  end if;
  if not found then
    raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
  end if;
  perform mintea_mail.check_capacity(new.access_notice, true);
  -- The checker appends this attempt's timestamp while holding our row
  -- lock. Use that same sample for the receipt and the capacity windows.
  select capacity.recent[cardinality(capacity.recent)] into strict admitted
    from mintea_mail.send_capacity capacity where singleton;
  if tg_op = 'INSERT' then new.first_at := admitted; end if;
  new.last_at := admitted;
  return new;
exception when lock_not_available then
  raise sqlstate 'PT429' using message = 'Email admission deferred', hint = '1';
end;
$$;

create or replace function public.begin_notification_email_handoff(
  p_delivery_id uuid, p_recipient_user_id uuid, p_household_id uuid, p_version integer,
  p_attempt integer, p_email text, p_token_digest text, p_payload_digest text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  head jsonb;
  moment timestamptz;
  decision text;
begin
  if p_recipient_user_id is null or p_household_id is null or p_delivery_id is null
    or p_version is null or p_attempt is null or p_attempt not between 1 and 5
    or current_setting('transaction_isolation') <> 'read committed'
  then return 'skipped'; end if;
  -- A second dispatcher may have already processed this page or higher
  -- priority work may have arrived. Never claim a different reader's queue.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || p_recipient_user_id::text, 0));
  -- The Auth lookup can straddle Monday at 09:00. Materialize the
  -- current review before a lower-priority item takes the daily slot.
  moment := clock_timestamp();
  if exists (select 1 from public.notification_preferences
    where user_id = p_recipient_user_id and notification_kind = 'weekly-review' and email_enabled)
  then
    perform public.refresh_weekly_review_notification(p_household_id, p_recipient_user_id, moment);
  end if;
  head := mintea_mail.due(p_recipient_user_id, p_household_id, clock_timestamp()) -> 0;
  if head->>'id' is distinct from p_delivery_id::text
    or (head->>'notification_version')::integer is distinct from p_version
    or (head->>'attempts')::integer is distinct from p_attempt - 1
  then return 'skipped'; end if;

  update public.notification_deliveries set status = 'sending', attempts = p_attempt, last_error = null
    where id = p_delivery_id and recipient_user_id = p_recipient_user_id and channel = 'email'
      and notification_version = p_version and attempts = p_attempt - 1
      and status in ('pending','failed') and available_at <= clock_timestamp();
  if not found then return 'skipped'; end if;

  -- The worker evaluates Budget before looking up the destination. Close a
  -- stale selection without spending a slot. The capacity trigger repeats
  -- this read-only check after waiting for shared capacity.
  if head->>'notification_kind' = 'budget' and exists (
    select 1 from public.notification_deliveries d where d.id = p_delivery_id
      and mintea_mail.alert_source_at(d.notification_id,p_version,p_recipient_user_id,p_household_id,
        true,clock_timestamp(),true) = 'suppressed'
  ) then
    update public.notification_deliveries set status = 'suppressed',
      last_error = 'Notification no longer current or eligible' where id = p_delivery_id;
    return 'suppressed';
  end if;

  if p_email is not null then
    decision := mintea_mail.reserve(p_delivery_id, p_recipient_user_id, p_household_id, p_version,
      p_attempt, p_email, p_token_digest, p_payload_digest);
  end if;
  if p_email is null or decision = 'lookup' then
    update public.notification_deliveries
      set status = case when p_attempt >= 5 then 'suppressed' else 'failed' end,
        last_error = 'A verified recipient email is unavailable',
        available_at = clock_timestamp() + interval '1 minute' * (2 ^ (p_attempt - 1))
      where id = p_delivery_id;
    return 'failed';
  end if;

  if decision = 'ready' then return 'ready'; end if;
  if decision = 'recheck' then
    -- No admission took place. Re-evaluate under the same reader lock.
    -- An upgrade creates a new version. A downgrade keeps its true rank.
    update public.notification_deliveries set status = 'pending', attempts = p_attempt - 1 where id = p_delivery_id;
    perform public.refresh_connection_notifications(p_household_id, p_recipient_user_id);
    return 'skipped';
  end if;
  if decision = 'quiet' then
    update public.notification_deliveries set status = 'pending', attempts = p_attempt - 1,
      available_at = clock_timestamp() + interval '15 minutes', last_error = 'Held for quiet hours'
      where id = p_delivery_id;
    return 'skipped';
  end if;
  update public.notification_deliveries set status = 'suppressed',
    last_error = case decision when 'limited' then 'Shared alert email limit reached'
      when 'expired' then 'Alert email expired' else 'Notification no longer current or eligible' end
    where id = p_delivery_id;
  return 'suppressed';
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228083000', revision = null
    where singleton and contract = '20261228082000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
