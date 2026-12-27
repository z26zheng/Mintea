-- A reminder contains no review data. The authenticated weekly view computes
-- the recipient's current review using its own permissions and reporting day.
alter table public.notifications add column weekly_review_week date,
  add constraint notifications_weekly_review_shape check (
    (notification_kind <> 'weekly-review' and weekly_review_week is null)
    or (notification_kind = 'weekly-review' and weekly_review_week is not null
      and extract(isodow from weekly_review_week) = 1
      and notification_class = 'condition' and href = '/review' and payload = '{}'::jsonb
      and notification_key = 'weekly-review:' || household_id::text || ':' || to_char(weekly_review_week, 'YYYY-MM-DD'))
  );

create function public.weekly_review_reminder_window(p_timezone text, p_now timestamptz)
returns table (week_start date, available boolean)
language sql stable set search_path = '' as $$
  select date_trunc('week', local_time)::date,
    local_time >= date_trunc('week', local_time) + interval '9 hours'
  from (select p_now at time zone p_timezone as local_time) reporting;
$$;

create policy notifications_current_weekly_review on public.notifications
as restrictive for select to authenticated
using (
  notification_kind <> 'weekly-review' or (
    resolved_at is null and exists (
      select 1 from public.households h
      join public.profiles profile on profile.household_id = h.id and profile.id = (select auth.uid())
      join public.notification_preferences pref on pref.user_id = profile.id and pref.notification_kind = 'weekly-review'
      cross join lateral public.weekly_review_reminder_window(h.timezone, statement_timestamp()) bounds
      where h.id = notifications.household_id and profile.id = notifications.recipient_user_id
        and pref.in_app_enabled and bounds.available and notifications.weekly_review_week = bounds.week_start
    )
  )
);

create or replace function public.enqueue_notification_email()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notification_deliveries (
    notification_id, recipient_user_id, channel, notification_version, idempotency_key
  )
  select new.id, new.recipient_user_id, 'email', new.version,
         'notification/' || new.id::text || '/' || new.version::text
  from public.notification_preferences preference
  where preference.user_id = new.recipient_user_id
    and preference.notification_kind = new.notification_kind and preference.email_enabled
    and new.notification_kind in ('connection-health', 'budget', 'family-membership', 'weekly-review')
    and (new.notification_kind <> 'weekly-review' or not exists (
      select 1 from public.notification_states state where state.user_id = new.recipient_user_id
        and state.household_id = new.household_id and state.notification_key = new.notification_key
        and (state.read_at is not null or state.dismissed_at is not null or state.dismissed_until is not null)
    ))
  on conflict (notification_id, channel) do nothing;
  return new;
end;
$$;

-- Opening or snoozing the weekly inbox card permanently removes its redundant
-- email, even if the user later resets the card to unread.
create function public.suppress_handled_weekly_review_email()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.notification_deliveries delivery
  set status = 'suppressed', last_error = 'Weekly review handled in app'
  from public.notifications notice
  where notice.id = delivery.notification_id and notice.notification_kind = 'weekly-review'
    and notice.recipient_user_id = new.user_id and notice.household_id = new.household_id
    and notice.notification_key = new.notification_key and delivery.recipient_user_id = new.user_id
    and delivery.status in ('pending', 'sending', 'failed');
  return null;
end;
$$;
create trigger notification_states_suppress_weekly_review_email
after insert or update of read_at, dismissed_at, dismissed_until on public.notification_states
for each row when (
  new.notification_key like 'weekly-review:%'
  and (new.read_at is not null or new.dismissed_at is not null or new.dismissed_until is not null)
)
execute function public.suppress_handled_weekly_review_email();

create function public.set_weekly_review_preference(p_in_app_enabled boolean, p_email_enabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid := auth.uid();
  reporting_zone text;
begin
  if p_in_app_enabled is null and p_email_enabled is null then
    raise exception 'Choose how to receive your weekly reminder.' using errcode = '22023';
  end if;
  if recipient is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your account to change these preferences.' using errcode = '42501';
  end if;
  select h.timezone into reporting_zone
  from public.profiles p join public.households h on h.id = p.household_id
  join public.household_members member on member.user_id = p.id and member.household_id = h.id
  where p.id = recipient for key share of member;
  if not found then raise exception 'Your current household is unavailable.' using errcode = '42501'; end if;

  insert into public.notification_preferences as existing (user_id, notification_kind, in_app_enabled, email_enabled, timezone)
  values (recipient, 'weekly-review', coalesce(p_in_app_enabled, false), coalesce(p_email_enabled, false), reporting_zone)
  on conflict (user_id, notification_kind) do update set
    in_app_enabled = coalesce(p_in_app_enabled, existing.in_app_enabled),
    email_enabled = coalesce(p_email_enabled, existing.email_enabled);
end;
$$;

create function public.refresh_weekly_review_notification(
  p_household_id uuid, p_recipient_user_id uuid, p_as_of timestamptz default statement_timestamp()
)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  reporting_zone text;
  start_of_week date;
  available boolean;
  opted_in boolean;
  inserted integer;
begin
  select h.timezone into reporting_zone from public.households h
  join public.profiles p on p.household_id = h.id and p.id = p_recipient_user_id
  join public.household_members member on member.household_id = h.id and member.user_id = p.id
  where h.id = p_household_id for key share of member;
  if not found then return 0; end if;
  select bounds.week_start, bounds.available into start_of_week, available
  from public.weekly_review_reminder_window(reporting_zone, p_as_of) bounds;
  select true into opted_in from public.notification_preferences pref
  where pref.user_id = p_recipient_user_id and pref.notification_kind = 'weekly-review'
    and (pref.email_enabled or pref.in_app_enabled) for share;

  update public.notifications notice set resolved_at = p_as_of
  where notice.recipient_user_id = p_recipient_user_id and notice.notification_kind = 'weekly-review'
    and notice.resolved_at is null
    and (notice.household_id <> p_household_id or notice.weekly_review_week < start_of_week);
  update public.notification_deliveries delivery set status = 'suppressed', last_error = 'Weekly review expired'
  from public.notifications notice
  where notice.id = delivery.notification_id and notice.recipient_user_id = p_recipient_user_id
    and notice.notification_kind = 'weekly-review' and notice.resolved_at is not null
    and delivery.status in ('pending', 'sending', 'failed');

  if not coalesce(opted_in, false) or not available then return 0; end if;

  insert into public.notifications (
    household_id, recipient_user_id, notification_key, notification_class, notification_kind,
    severity, icon, title, message, action_label, href, weekly_review_week, occurred_at
  ) values (p_household_id, p_recipient_user_id,
    'weekly-review:' || p_household_id::text || ':' || to_char(start_of_week, 'YYYY-MM-DD'),
    'condition', 'weekly-review', 'info', 'calendar-outline', 'Your weekly review is ready',
    'Review the latest seven days and upcoming bills.', 'Open Weekly Review', '/review', start_of_week, p_as_of)
  on conflict (recipient_user_id, notification_key) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

-- An inbox refresh may generate only the viewer's own opted-in reminder.
create function public.refresh_my_weekly_review_notification()
returns void language plpgsql security definer set search_path = '' as $$
declare
  recipient uuid := auth.uid();
begin
  if recipient is null or not public.financial_mfa_authorized() then return; end if;
  perform public.refresh_weekly_review_notification(profile.household_id, recipient)
  from public.profiles profile join public.notification_preferences preference on preference.user_id = profile.id
  where profile.id = recipient and preference.notification_kind = 'weekly-review' and preference.in_app_enabled;
end;
$$;

create or replace function public.notification_delivery_is_current(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer
)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.notification_delivery_scope_is_current(p_delivery_id, p_recipient_user_id, p_version, p_attempt)
    and exists (
      select 1 from public.notification_deliveries delivery
      join public.notifications notice on notice.id = delivery.notification_id
      join public.notification_preferences pref on pref.user_id = p_recipient_user_id and pref.notification_kind = notice.notification_kind
      join public.households h on h.id = notice.household_id
      where delivery.id = p_delivery_id and pref.email_enabled
        and (notice.notification_kind in ('connection-health', 'budget', 'family-membership')
          or (notice.notification_kind = 'weekly-review' and exists (
            select 1 from public.profiles profile
            cross join lateral public.weekly_review_reminder_window(h.timezone, statement_timestamp()) bounds
            where profile.id = p_recipient_user_id and profile.household_id = notice.household_id
              and bounds.available and notice.weekly_review_week = bounds.week_start
          )))
    );
$$;

create or replace function public.notification_dispatch_recipients(p_after_user_id uuid, p_limit integer)
returns table (user_id uuid, household_id uuid)
language sql stable security definer set search_path = '' as $$
  select profile.id, profile.household_id
  from public.profiles profile
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where (p_after_user_id is null or profile.id > p_after_user_id)
    and exists (
      select 1 from public.notification_preferences preference
      where preference.user_id = profile.id and preference.email_enabled
        and preference.notification_kind in ('connection-health', 'budget', 'family-membership', 'weekly-review')
    )
  order by profile.id
  limit least(10, greatest(1, coalesce(p_limit, 10)));
$$;

revoke all on function public.suppress_handled_weekly_review_email(), public.refresh_weekly_review_notification(uuid, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.set_weekly_review_preference(boolean, boolean), public.refresh_my_weekly_review_notification()
  from public, anon;
grant execute on function public.set_weekly_review_preference(boolean, boolean), public.refresh_my_weekly_review_notification()
  to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.refresh_weekly_review_notification(uuid, uuid, timestamptz) to service_role;
  end if;
end;
$$;

-- An ambiguous provider handoff can be retried only inside the provider's
-- idempotency window. A recovered claim days later must not send this weekly
-- email a second time. Quiet hours do not start the clock.
alter table public.notification_deliveries add column weekly_first_handoff_at timestamptz;

create function public.begin_weekly_review_email_handoff(
  p_delivery_id uuid, p_recipient_user_id uuid, p_version integer, p_attempt integer, p_email text
)
returns text language plpgsql security definer set search_path = '' as $$
declare
  decision text;
  handoff_at timestamptz := clock_timestamp();
begin
  decision := public.notification_dispatch_status(p_delivery_id, p_recipient_user_id, p_version, p_attempt, p_email);
  if decision <> 'ready' then return decision; end if;

  update public.notification_deliveries delivery
  set weekly_first_handoff_at = coalesce(delivery.weekly_first_handoff_at, handoff_at)
  from public.notifications notice
  where delivery.id = p_delivery_id and notice.id = delivery.notification_id
    and notice.notification_kind = 'weekly-review' and delivery.recipient_user_id = p_recipient_user_id
    and delivery.status = 'sending' and delivery.notification_version = p_version and delivery.attempts = p_attempt
    and (delivery.weekly_first_handoff_at is null or delivery.weekly_first_handoff_at > handoff_at - interval '23 hours');
  if found then return 'ready'; end if;
  return 'suppressed';
end;
$$;
revoke all on function public.begin_weekly_review_email_handoff(uuid, uuid, integer, integer, text)
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.begin_weekly_review_email_handoff(uuid, uuid, integer, integer, text) to service_role;
  end if;
end;
$$;
