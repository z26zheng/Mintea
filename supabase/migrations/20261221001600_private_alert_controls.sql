-- Product email requires a new, explicit opt-in. Legacy rows could have
-- inherited the previous true default without an affirmative choice.
alter table public.notification_preferences
  add column in_app_enabled boolean not null default true,
  alter column email_enabled set default false;

update public.notification_preferences set email_enabled = false where email_enabled;

update public.notification_deliveries
   set status = 'suppressed', last_error = 'Email opt-in required'
 where status in ('pending', 'sending', 'failed');

-- Connections in the inbox are reconstructed from the viewer's live, owned
-- Items. Retain old email identifiers for deduplication and remove private copy.
update public.notifications
   set title = 'Review your connections', message = 'Open Mintea to review your connections.',
       payload = '{}'::jsonb, resolved_at = coalesce(resolved_at, now())
 where notification_kind = 'connection-health';

create policy notifications_current_in_app_preferences on public.notifications
  as restrictive for select to authenticated
  using (
    notification_kind not in ('connection-health', 'bill-due', 'low-balance', 'large-transaction')
    and coalesce((
      select preference.in_app_enabled from public.notification_preferences preference
       where preference.user_id = (select auth.uid())
         and preference.notification_kind = notifications.notification_kind
    ), true)
  );

create or replace function public.enqueue_notification_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.notification_deliveries (
    notification_id, recipient_user_id, channel, notification_version, idempotency_key
  )
  select new.id, new.recipient_user_id, 'email', new.version,
         'notification/' || new.id::text || '/' || new.version::text
    from public.notification_preferences preference
   where preference.user_id = new.recipient_user_id
     and preference.notification_kind = new.notification_kind
     and preference.email_enabled
     and new.notification_kind in ('connection-health', 'budget', 'family-membership')
  on conflict (notification_id, channel) do nothing;
  return new;
end;
$$;

create function public.cancel_disabled_alert_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not old.email_enabled then return null; end if;
  if tg_op = 'UPDATE' then
    if new.email_enabled and new.notification_kind = old.notification_kind and new.user_id = old.user_id then
      return null;
    end if;
  end if;

  update public.notification_deliveries as delivery
     set status = 'suppressed', last_error = 'Email preference turned off'
    from public.notifications as notification
   where notification.id = delivery.notification_id
     and delivery.recipient_user_id = old.user_id
     and notification.recipient_user_id = old.user_id
     and notification.notification_kind = old.notification_kind
     and delivery.status in ('pending', 'sending', 'failed');
  return null;
end;
$$;

create trigger notification_preferences_cancel_email
after update of email_enabled, notification_kind, user_id or delete on public.notification_preferences
for each row execute function public.cancel_disabled_alert_email();

-- The dispatcher verifies opt-in again at its last authorization check.
alter function public.notification_delivery_is_current(uuid, uuid, integer, integer)
  rename to notification_delivery_scope_is_current;

create function public.notification_delivery_is_current(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.notification_delivery_scope_is_current(p_delivery_id, p_recipient_user_id, p_version, p_attempt)
    and exists (
      select 1 from public.notification_deliveries delivery
        join public.notifications notification on notification.id = delivery.notification_id
        join public.notification_preferences preference on
          preference.user_id = p_recipient_user_id
          and preference.notification_kind = notification.notification_kind
       where delivery.id = p_delivery_id and preference.email_enabled
         and notification.notification_kind in ('connection-health', 'budget', 'family-membership')
    );
$$;

revoke all on function public.cancel_disabled_alert_email() from public, anon, authenticated;
revoke all on function public.notification_delivery_is_current(uuid, uuid, integer, integer)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke execute on function public.notification_delivery_scope_is_current(uuid, uuid, integer, integer) from service_role;
    grant execute on function public.notification_delivery_is_current(uuid, uuid, integer, integer) to service_role;
  end if;
end;
$$;

-- Thresholds are personal, account-specific, and expressed in the account's
-- currency. Both the rule and every alert are scoped to the current owner.
create table public.account_alert_rules (
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  low_balance_cents bigint check (low_balance_cents between 0 and 1000000000000),
  large_transaction_cents bigint check (large_transaction_cents between 1 and 1000000000000),
  primary key (account_id, user_id)
);

create index account_alert_rules_user_idx on public.account_alert_rules (user_id);
alter table public.account_alert_rules enable row level security;

create policy account_alert_rules_owner on public.account_alert_rules
  for all to authenticated
  using (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.accounts account
        join public.profiles profile on profile.household_id = account.household_id
       where account.id = account_alert_rules.account_id
         and account.owner_user_id = account_alert_rules.user_id
         and profile.id = account_alert_rules.user_id
         and upper(account.currency) = account_alert_rules.currency
         and not account.is_hidden and account.deleted_at is null
         and account.merged_into_account_id is null
    )
  )
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.accounts account
        join public.profiles profile on profile.household_id = account.household_id
       where account.id = account_alert_rules.account_id
         and account.owner_user_id = account_alert_rules.user_id
         and profile.id = account_alert_rules.user_id
         and upper(account.currency) = account_alert_rules.currency
         and not account.is_hidden and account.deleted_at is null
         and account.merged_into_account_id is null
         and (account_alert_rules.low_balance_cents is null or account.is_asset)
    )
  );

grant select, insert, update, delete on public.account_alert_rules to authenticated;

create function public.discard_transferred_account_alert_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.account_alert_rules where account_id = old.id;
  return null;
end;
$$;

create trigger account_alert_rules_reset_scope
after update of owner_user_id, household_id, currency on public.accounts
for each row when (
  old.owner_user_id is distinct from new.owner_user_id
  or old.household_id is distinct from new.household_id
  or upper(old.currency) is distinct from upper(new.currency)
)
execute function public.discard_transferred_account_alert_rules();

revoke all on function public.discard_transferred_account_alert_rules() from public, anon, authenticated;

-- This invoker-only read never stores the fact that a threshold matched.
-- A hidden, moved, deleted, or newly private source disappears immediately.
-- Limit recent large debits to keep the Alerts inbox and its badges bounded.
create function public.current_account_alerts()
returns table (kind text, source_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  with eligible as materialized (
    select account.id, account.household_id, account.is_asset, account.current_balance_cents,
           rule.currency, rule.low_balance_cents, rule.large_transaction_cents,
           (now() at time zone household.timezone)::date as today
      from public.account_alert_rules rule
      join public.accounts account on account.id = rule.account_id
      join public.households household on household.id = account.household_id
     where rule.user_id = (select auth.uid())
  )
  select 'low-balance', account.id from eligible account
   where account.is_asset and account.current_balance_cents < account.low_balance_cents
  union all
  (
    select 'large-transaction', tx.id from eligible account
      join public.transactions tx on tx.account_id = account.id and tx.household_id = account.household_id
      left join public.categories category on category.id = tx.category_id
      left join public.category_groups category_group on category_group.id = category.group_id
     where upper(tx.currency) = account.currency and tx.amount_cents <= -account.large_transaction_cents
       and tx.date between account.today - 6 and account.today
       and tx.deleted_at is null and tx.parent_id is null and tx.transfer_pair_id is null
       and not tx.is_pending and not tx.is_hidden and category_group.type is distinct from 'transfer'
     order by tx.date desc, tx.id desc
     limit 50
  );
$$;

revoke all on function public.current_account_alerts() from public, anon;
grant execute on function public.current_account_alerts() to authenticated;
