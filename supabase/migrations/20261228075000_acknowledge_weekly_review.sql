-- Only a completed, foreground review for the current household day
-- counts. The weekly reminder is optional even inside the app. A review
-- before 09:00 on Monday may precede the notification itself.
create function mintea_mail.review_key(
  p_user_id uuid, p_household_id uuid, p_report_day date, p_timezone text, p_at timestamptz
)
returns text language sql stable set search_path = '' as $$
  select 'weekly-review:' || h.id::text || ':' || to_char(bounds.week_start, 'YYYY-MM-DD')
  from public.households h
  join public.notification_preferences pref on pref.user_id = p_user_id and pref.notification_kind = 'weekly-review'
  cross join lateral public.weekly_review_reminder_window(h.timezone, p_at) bounds
  where h.id = p_household_id and h.timezone = p_timezone
    and p_report_day = (p_at at time zone h.timezone)::date
    and (pref.in_app_enabled or pref.email_enabled)
    and mintea_mail.reader_current(p_user_id, h.id, p_at);
$$;

create function public.acknowledge_weekly_review(
  p_user_id uuid, p_household_id uuid, p_report_day date, p_timezone text
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  observed timestamptz;
  review_key text;
begin
  if reader is null or reader is distinct from p_user_id or p_household_id is null
    or p_report_day is null or p_timezone is null or public.native_push_request_session() is null
    or current_setting('transaction_isolation') <> 'read committed'
    or public.financial_mfa_authorized() is not true then return false; end if;

  -- Serialize with email handoff and push opens. No provider call, new
  -- reminder, or saved review content is needed to record a read.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || reader::text, 0));
  observed := clock_timestamp();
  review_key := mintea_mail.review_key(reader, p_household_id, p_report_day, p_timezone, observed);
  if review_key is null then return false; end if;

  -- A previous interaction wins, including Mark unread, a snooze and the
  -- exact read timestamp that permits a lost push reply to be retried.
  insert into public.notification_states (user_id, household_id, notification_key, read_at)
    values (reader, p_household_id, review_key, observed)
    on conflict (user_id, notification_key) do nothing;
  if not found then return false; end if;

  -- The insert or its suppression trigger may have waited on another
  -- transaction. Roll both back if the review or login changed meanwhile.
  if mintea_mail.review_key(reader, p_household_id, p_report_day, p_timezone, clock_timestamp())
    is distinct from review_key then
    raise exception 'This review is no longer current.' using errcode = 'MT001';
  end if;
  return true;
exception when sqlstate 'MT001' then return false;
end;
$$;

-- The reader and push guards run as the owner. Their session helpers
-- are implementation details even on installations with broad default grants.
revoke all on function public.native_push_session_current(uuid,uuid,uuid),
  public.native_push_device_current(public.native_push_devices), public.native_push_request_session()
  from public, anon, authenticated, service_role;
revoke all on function mintea_mail.review_key(uuid,uuid,date,text,timestamptz),
  public.acknowledge_weekly_review(uuid,uuid,date,text)
  from public, anon, authenticated, service_role;
grant execute on function public.acknowledge_weekly_review(uuid,uuid,date,text) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228075000', revision = null
    where singleton and contract = '20261228074000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
