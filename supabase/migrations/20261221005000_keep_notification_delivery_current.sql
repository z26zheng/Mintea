-- A historical event can be dismissed for good. Live conditions still use a
-- time-limited reminder because their source can remain actionable.
alter table public.notification_states add column dismissed_at timestamptz,
  add constraint notification_states_one_dismissal check (dismissed_at is null or dismissed_until is null);

-- A reappearing connection problem starts a new version. Concurrent
-- evaluations of a problem that is already active retain the same version.
create function public.version_connection_notification()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.resolved_at is null then
    if old.resolved_at is not null or new.household_id is distinct from old.household_id then
      new.version := old.version + 1;
    else
      new.version := old.version;
      new.occurred_at := old.occurred_at;
    end if;
  end if;
  return new;
end;
$$;
create trigger notifications_version_connection_condition
before update on public.notifications
for each row when (old.notification_kind = 'connection-health' and new.notification_kind = 'connection-health')
execute function public.version_connection_notification();

-- Reopen state and delivery together with the source version. An earlier read
-- mutes only the problem previously seen. A new version still requires opt-in.
create function public.reopen_connection_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.notification_states state
   where state.user_id = new.recipient_user_id and state.household_id = new.household_id
     and state.notification_key = new.notification_key;

  update public.notification_deliveries delivery
     set status = 'suppressed', last_error = 'Connection alert changed'
   where delivery.notification_id = new.id and delivery.status in ('pending','sending','failed');

  insert into public.notification_deliveries (
    notification_id, recipient_user_id, channel, notification_version, idempotency_key
  )
  select new.id, new.recipient_user_id, 'email', new.version,
         'notification/' || new.id::text || '/' || new.version::text
  where exists (select 1 from public.notification_preferences preference
    where preference.user_id = new.recipient_user_id and preference.notification_kind = 'connection-health'
      and preference.email_enabled)
  on conflict (notification_id, channel) do update set status = 'pending',
    notification_version = excluded.notification_version, idempotency_key = excluded.idempotency_key,
    provider_id = null, sent_at = null, attempts = 0, available_at = now(), last_error = null;
  return null;
end;
$$;
create trigger notifications_reopen_connection_condition
after update on public.notifications
for each row when (old.notification_kind = 'connection-health' and new.resolved_at is null and new.version > old.version)
execute function public.reopen_connection_notification();

-- The caller still proves current opt-in through notification_delivery_is_current.
-- At the last authorization check, use the recipient's live account and Item
-- permissions and only interaction state from the source household.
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
         or exists (
           select 1 from public.plaid_items item
            where item.household_id = household.id and item.owner_user_id = p_recipient_user_id
              and item.disconnect_requested_at is null
              and case notification.notification_key
                when 'condition:connection-reconnect' then item.status <> 'good'
                  or item.consent_expires_at < now() + interval '360 hours'
                when 'condition:connection-stale' then item.status = 'good'
                  and (item.consent_expires_at is null or item.consent_expires_at >= now() + interval '360 hours')
                  and item.last_synced_at <= now() - interval '120 hours'
                else false
              end
         )
       )
  );
$$;

revoke all on function public.version_connection_notification(), public.reopen_connection_notification(),
  public.notification_delivery_scope_is_current(uuid, uuid, integer, integer) from public, anon, authenticated;
