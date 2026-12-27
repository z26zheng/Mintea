-- Confirm each proposed bill reminder after the client has matched posted
-- payments. A schedule or occurrence edit, cancellation, hidden account, or
-- loss of account access invalidates an in-flight candidate.
create function public.confirm_bill_reminder_candidates(p_candidates jsonb)
returns table (plan_id uuid, nominal_date date, due_date date)
language sql stable security invoker set search_path = '' as $$
  select distinct candidate.plan_id, candidate.nominal_date, candidate.due_date
    from jsonb_to_recordset(p_candidates) candidate(
      plan_id uuid, nominal_date date, due_date date, plan_revision timestamptz, occurrence_revision timestamptz
    )
    join public.recurring_bill_plans plan on plan.id = candidate.plan_id
    join public.profiles profile on profile.id = plan.user_id and profile.household_id = plan.household_id
    left join public.recurring_bill_occurrences occurrence on occurrence.bill_id = plan.id
      and occurrence.nominal_date = candidate.nominal_date
   where profile.id = (select auth.uid()) and (select public.financial_mfa_authorized())
     and plan.updated_at = candidate.plan_revision and plan.state = 'tracked'
     and (plan.account_id is null or exists (
       select 1 from public.accounts account
       where account.id = plan.account_id and account.household_id = plan.household_id
         and account.deleted_at is null and not account.is_hidden and account.merged_into_account_id is null
     ))
     and occurrence.updated_at is not distinct from candidate.occurrence_revision
     and coalesce(occurrence.status, 'expected') = 'expected'
     and coalesce(occurrence.moved_date, candidate.nominal_date) = candidate.due_date
     and (plan.cancellation_effective_date is null or candidate.due_date < plan.cancellation_effective_date)
     and exists (select 1 from public.notification_preferences preference
       where preference.user_id = profile.id and preference.notification_kind = 'bill-due' and preference.in_app_enabled);
$$;

-- Details are assembled from live rows through the same owner and MFA
-- policies as threshold settings. They never enter notifications or email.
create function public.current_account_alert_details()
returns table (
  kind text, source_id uuid, account_name text, amount_cents bigint, threshold_cents bigint, currency text, observed_on date
)
language sql stable security invoker set search_path = '' as $$
  with eligible as materialized (
    select account.id, account.household_id, account.name, account.is_asset, account.current_balance_cents,
           account.plaid_item_id, rule.currency, rule.low_balance_cents, rule.large_transaction_cents,
           (now() at time zone household.timezone)::date as today
      from public.account_alert_rules rule
      join public.accounts account on account.id = rule.account_id
      join public.profiles profile on profile.id = rule.user_id and profile.household_id = account.household_id
      join public.households household on household.id = account.household_id
     where rule.user_id = (select auth.uid()) and (select public.financial_mfa_authorized())
  )
  select 'low-balance', account.id, account.name, account.current_balance_cents, account.low_balance_cents,
         account.currency, observation.date
    from eligible account
    left join lateral (
      select balance.date, balance.balance_cents from public.account_balances balance
       where balance.account_id = account.id and balance.household_id = account.household_id
         and balance.date <= account.today
       order by balance.date desc limit 1
    ) observation on true
   where account.is_asset and account.current_balance_cents < account.low_balance_cents
     and (account.plaid_item_id is null or (
       observation.date >= account.today - 4 and observation.balance_cents = account.current_balance_cents
     ))
  union all
  (
    select 'large-transaction', tx.id, account.name, tx.amount_cents, account.large_transaction_cents,
           account.currency, tx.date
      from eligible account
      join public.transactions tx on tx.account_id = account.id and tx.household_id = account.household_id
      left join public.categories category on category.id = tx.category_id and category.household_id = tx.household_id
      left join public.category_groups category_group on category_group.id = category.group_id
     where upper(btrim(tx.currency)) = account.currency and tx.amount_cents <= -account.large_transaction_cents
       and tx.date between account.today - 6 and account.today
       and tx.deleted_at is null and tx.parent_id is null and tx.transfer_pair_id is null
       and not tx.is_pending and not tx.is_hidden and category_group.type is distinct from 'transfer'
       and coalesce(tx.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
     order by tx.date desc, tx.id desc
     limit 50
  );
$$;

create or replace function public.current_account_alerts()
returns table (kind text, source_id uuid)
language sql stable security invoker set search_path = '' as $$
  select alert.kind, alert.source_id from public.current_account_alert_details() alert;
$$;

revoke all on function public.confirm_bill_reminder_candidates(jsonb), public.current_account_alert_details()
  from public, anon, authenticated;
grant execute on function public.confirm_bill_reminder_candidates(jsonb), public.current_account_alert_details()
  to authenticated;
