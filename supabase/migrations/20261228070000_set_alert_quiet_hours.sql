-- Save personal quiet hours for the same four topics checked by email and
-- native push. Pin the reporting zone the reader saw, even after a move.
-- Other notification choices and essential access notices stay independent.
create function public.set_alert_quiet_hours(
  p_user_id uuid, p_household_id uuid, p_timezone text, p_start text, p_end text, p_expected jsonb
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  login uuid := nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid;
  topics constant text[] := array['budget','connection-health','family-membership','weekly-review'];
  clock_pattern constant text := '^([01][0-9]|2[0-3]):[0-5][0-9]$';
  previous jsonb;
  locked integer;
begin
  if reader is null or reader is distinct from p_user_id or login is null or public.financial_mfa_authorized() is not true then
    raise exception 'Verify your account to set quiet hours.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_expected) is distinct from 'object' or (p_start is null) <> (p_end is null)
      or (p_start is not null and (p_start !~ clock_pattern or p_end !~ clock_pattern or p_start = p_end)) then
    raise exception 'Review both quiet hours times.' using errcode = '22023';
  end if;

  -- Serialize with other edits, final optional handoffs and one-click removal.
  perform pg_advisory_xact_lock(hashtextextended('mintea-mail:' || reader::text, 0));
  perform 1 from public.profiles p
    join public.household_members m on m.user_id = p.id and m.household_id = p.household_id
    join public.households h on h.id = m.household_id
    where p.id = reader and h.id = p_household_id and h.timezone = p_timezone
      and public.is_valid_reporting_timezone(h.timezone)
      and not exists (select 1 from public.account_deletion_requests d where d.user_id = reader)
    for share of p, m, h nowait;
  if not found then
    raise exception 'Refresh your household and time zone before saving quiet hours.' using errcode = '42501';
  end if;

  -- A topic may have no row yet. Match its existing in-app default on insert
  -- and never copy a possibly stale email choice back from the client.
  if p_start is not null then
    insert into public.notification_preferences(user_id, notification_kind, email_enabled, in_app_enabled, timezone)
      select reader, topic, false, topic <> 'weekly-review', p_timezone
      from unnest(topics) topic order by topic
    on conflict (user_id, notification_kind) do nothing;
  end if;

  select count(*), coalesce(jsonb_object_agg(pref.notification_kind,
      jsonb_build_array(pref.quiet_hours_start, pref.quiet_hours_end, pref.timezone))
      filter (where pref.quiet_hours_start is not null or pref.quiet_hours_end is not null), '{}'::jsonb)
    into locked, previous
    from (
      select notification_kind, quiet_hours_start, quiet_hours_end, timezone
        from public.notification_preferences where user_id = reader and notification_kind = any(topics)
        order by notification_kind for update
    ) pref;
  -- The login may have been revoked while the request waited for an edit.
  if public.financial_mfa_authorized() is not true or not exists (
    select 1 from auth.sessions s join auth.users u on u.id = s.user_id
      where s.id = login and s.user_id = reader and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= clock_timestamp())
        and coalesce((to_jsonb(s)->>'not_after')::timestamptz > clock_timestamp(), true)
  ) then
    raise exception 'Verify your account to set quiet hours.' using errcode = '42501';
  end if;
  if previous is distinct from p_expected or (p_start is not null and locked <> cardinality(topics)) then
    raise exception 'Quiet hours changed. Review the saved times and try again.' using errcode = '40001';
  end if;
  update public.notification_preferences set
    quiet_hours_start = p_start::time, quiet_hours_end = p_end::time,
    timezone = case when p_start is null then timezone else p_timezone end
    where user_id = reader and notification_kind = any(topics)
      and (quiet_hours_start is distinct from p_start::time or quiet_hours_end is distinct from p_end::time
        or (p_start is not null and timezone is distinct from p_timezone));
exception when lock_not_available then
  raise exception 'Your household is changing. Check quiet hours again.' using errcode = '40001';
end;
$$;

revoke all on function public.set_alert_quiet_hours(uuid,uuid,text,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.set_alert_quiet_hours(uuid,uuid,text,text,text,jsonb) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228070000', revision = null
    where singleton and contract = '20261228068000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
