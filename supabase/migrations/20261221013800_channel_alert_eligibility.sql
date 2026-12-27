-- Use the same connection evidence for generation, email, and native push.
-- The aggregate reads every eligible Item without exposing Plaid metadata to
-- the Edge evaluator or losing rows to the PostgREST result limit.
create function public.notification_connection_conditions(
  p_household_id uuid, p_user_id uuid, p_as_of timestamptz
)
returns table (reconnect boolean, critical boolean, stale boolean)
language sql stable security definer set search_path = '' as $$
  select
    coalesce(bool_or(item.status <> 'good' or item.consent_expires_at <= p_as_of + interval '336 hours'), false),
    coalesce(bool_or(item.status in ('login_required', 'error', 'revoked')
      or (item.status = 'good' and item.consent_expires_at <= p_as_of)), false),
    coalesce(bool_or(item.status = 'good'
      and (item.consent_expires_at is null or item.consent_expires_at > p_as_of + interval '336 hours')
      and item.last_synced_at <= p_as_of - interval '120 hours'), false)
  from public.plaid_items item
  where item.household_id = p_household_id and item.owner_user_id = p_user_id
    and item.disconnect_requested_at is null and exists (
      select 1 from public.household_members member
      where member.user_id = p_user_id and member.household_id = p_household_id
    );
$$;

create function public.notification_connection_condition_is_current(
  p_key text, p_household_id uuid, p_user_id uuid, p_as_of timestamptz
)
returns boolean language sql stable set search_path = '' as $$
  select case p_key
    when 'condition:connection-reconnect' then conditions.reconnect
    when 'condition:connection-stale' then conditions.stale
    else false
  end
  from public.notification_connection_conditions(p_household_id, p_user_id, p_as_of) conditions;
$$;

create or replace function public.notification_delivery_scope_is_current(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer
)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.notification_deliveries delivery
      join public.notifications notification on notification.id = delivery.notification_id
      join public.households household on household.id = notification.household_id
      join public.household_members member on member.household_id = household.id and member.user_id = p_recipient_user_id
      left join public.notification_states state on state.user_id = p_recipient_user_id
       and state.household_id = notification.household_id and state.notification_key = notification.notification_key
     where delivery.id = p_delivery_id and delivery.recipient_user_id = p_recipient_user_id
       and notification.recipient_user_id = p_recipient_user_id and delivery.status = 'sending'
       and delivery.attempts = p_attempt and delivery.notification_version = p_version
       and notification.version = p_version and notification.resolved_at is null
       and state.read_at is null and state.dismissed_at is null
       and (state.dismissed_until is null or state.dismissed_until <= now())
       and (
         notification.notification_kind <> 'budget'
         or (
           notification.budget_month = date_trunc('month', now() at time zone household.timezone)::date
           and notification.budget_account_ids <@ array(
             select account.id from public.accounts account where account.household_id = household.id
               and account.deleted_at is null and (account.visibility = 'family' or account.owner_user_id = p_recipient_user_id)
           )
         )
       )
       and (
         notification.notification_kind <> 'connection-health'
         or public.notification_connection_condition_is_current(
           notification.notification_key, household.id, p_recipient_user_id, statement_timestamp()
         )
       )
  );
$$;

create or replace function public.native_push_source_status(
  p_notification_id uuid, p_version integer, p_user_id uuid, p_household_id uuid, p_for_delivery boolean
)
returns text language sql stable set search_path = '' as $$
  select coalesce((
    select case
      when not p_for_delivery or (pref.quiet_hours_start is null and pref.quiet_hours_end is null) then 'ready'
      when pref.quiet_hours_start is null or pref.quiet_hours_end is null or zone.name is null then 'quiet'
      when pref.quiet_hours_start < pref.quiet_hours_end then
        case when local.time >= pref.quiet_hours_start and local.time < pref.quiet_hours_end then 'quiet' else 'ready' end
      else case when local.time >= pref.quiet_hours_start or local.time < pref.quiet_hours_end then 'quiet' else 'ready' end
    end
    from public.notifications notice
    join public.households household on household.id = notice.household_id
    left join public.notification_preferences pref on pref.user_id = p_user_id and pref.notification_kind = notice.notification_kind
    left join public.notification_states state on state.user_id = p_user_id
      and state.household_id = notice.household_id and state.notification_key = notice.notification_key
    left join pg_catalog.pg_timezone_names zone on zone.name = pref.timezone
    cross join lateral (select (statement_timestamp() at time zone zone.name)::time as time) local
    where notice.id = p_notification_id and notice.version = p_version and notice.resolved_at is null
      and notice.recipient_user_id = p_user_id and notice.household_id = p_household_id
      and coalesce(pref.in_app_enabled, notice.notification_kind <> 'weekly-review')
      and state.read_at is null and state.dismissed_at is null
      and (state.dismissed_until is null or state.dismissed_until <= statement_timestamp())
      and case notice.notification_kind
        when 'family-membership' then true
        when 'weekly-review' then exists (
          select 1 from public.weekly_review_reminder_window(household.timezone, statement_timestamp()) bounds
          where bounds.available and notice.weekly_review_week = bounds.week_start
        )
        when 'budget' then notice.budget_month = date_trunc('month', statement_timestamp() at time zone household.timezone)::date
          and notice.budget_account_ids <@ array(
            select account.id from public.accounts account where account.household_id = household.id
              and account.deleted_at is null and (account.visibility = 'family' or account.owner_user_id = p_user_id)
          )
        when 'connection-health' then public.notification_connection_condition_is_current(
          notice.notification_key, p_household_id, p_user_id, statement_timestamp()
        )
        else false
      end
  ), 'suppressed');
$$;

revoke all on function public.notification_connection_conditions(uuid, uuid, timestamptz),
  public.notification_connection_condition_is_current(text, uuid, uuid, timestamptz)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.notification_connection_conditions(uuid, uuid, timestamptz) to service_role;
  end if;
end;
$$;
