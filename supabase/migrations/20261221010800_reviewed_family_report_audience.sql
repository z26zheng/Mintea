-- A leave followed by a rejoin creates a different membership instance,
-- including when both operations run in the same database transaction.
alter table public.household_members
  add column membership_token uuid not null default gen_random_uuid();

create function public.list_family_report_recipients(p_household_id uuid)
returns table (user_id uuid, membership_token uuid, display_name text, email text)
language sql stable security definer set search_path = '' as $$
  select member.user_id, member.membership_token, profile.display_name, recipient.email
  from public.profiles viewer
  join public.household_members actor on actor.household_id = viewer.household_id and actor.user_id = viewer.id
  join public.household_members member on member.household_id = actor.household_id and member.user_id <> actor.user_id
  join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
  join auth.users recipient on recipient.id = member.user_id
  where viewer.id = (select auth.uid())
    and viewer.household_id = p_household_id
    and (select public.financial_mfa_authorized())
  order by member.user_id;
$$;

create function public.publish_family_report_view(
  p_household_id uuid, p_name text, p_period jsonb, p_grouping text, p_currency text,
  p_accounts uuid[], p_categories text[], p_tags uuid[], p_recipients jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  report_id uuid;
  today date;
  preset text := p_period->>'preset';
  period_start date;
  period_end date;
  reviewed_period jsonb;
  requested_readers integer;
  checked_readers integer;
begin
  if actor is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your account before publishing a Family report.' using errcode = '42501';
  end if;
  select (now() at time zone profile.timezone)::date into today
    from public.profiles profile
    join public.household_members member on member.household_id = profile.household_id and member.user_id = profile.id
    where profile.id = actor and profile.household_id = p_household_id for share of profile, member;
  if not found then
    raise exception 'This Family is unavailable.' using errcode = '42501';
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 or p_name ~ '[[:cntrl:]]'
    or p_grouping is null or p_grouping not in ('category', 'group', 'account')
    or p_currency is null or p_currency !~ '^[A-Z]{3}$'
    or p_accounts is null or p_categories is null or p_tags is null
    or cardinality(p_categories) > 100 or cardinality(p_tags) > 100
  then
    raise exception 'Review the name and filters before publishing.' using errcode = '22023';
  end if;

  if preset = 'custom' then
    if not coalesce(p_period->>'start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', false)
      or not coalesce(p_period->>'end' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', false) then
      raise exception 'Choose valid report dates.' using errcode = '22023';
    end if;
    period_start := (p_period->>'start')::date;
    period_end := (p_period->>'end')::date;
    if period_start > period_end or period_end > today or period_end - period_start > 1827 then
      raise exception 'Choose valid report dates.' using errcode = '22023';
    end if;
    reviewed_period := jsonb_build_object('preset', preset, 'start', period_start, 'end', period_end);
  elsif preset in ('thisMonth', 'lastMonth', 'last3', 'last12', 'ytd') then
    reviewed_period := jsonb_build_object('preset', preset);
  else
    raise exception 'Choose valid report dates.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_recipients) is distinct from 'array' then
    raise exception 'Choose Family recipients before publishing.' using errcode = '22023';
  end if;
  requested_readers := jsonb_array_length(p_recipients);
  if requested_readers < 1 or requested_readers <> (
    select count(distinct recipient.user_id)
      from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid)
      where recipient.user_id <> actor and recipient.membership_token is not null
  ) then
    raise exception 'Choose distinct Family recipients before publishing.' using errcode = '22023';
  end if;

  -- The locks serialize this publication with removals or profile moves.
  -- Matching the membership instance rejects a member who left and rejoined.
  perform 1 from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid)
    join public.household_members member on member.user_id = recipient.user_id
      and member.household_id = p_household_id and member.membership_token = recipient.membership_token
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    order by member.user_id for share of member, profile;
  get diagnostics checked_readers = row_count;
  if checked_readers <> requested_readers then
    raise exception 'A chosen Family member changed. Refresh and review recipients again.' using errcode = '40001';
  end if;

  perform 1 from public.accounts a where a.household_id = p_household_id and a.id = any(p_accounts)
    order by a.id for share;
  perform 1 from public.categories c where c.household_id = p_household_id and c.id::text = any(p_categories)
    order by c.id for share;
  perform 1 from public.tags t where t.household_id = p_household_id and t.id = any(p_tags)
    order by t.id for share;
  if not coalesce(public.family_report_scope_available(p_household_id, p_accounts, p_categories, p_tags), false) then
    raise exception 'An account or filter is no longer available to this Family.' using errcode = '40001';
  end if;
  insert into public.family_report_views(household_id, publisher_id, name, period, grouping, currency, account_ids, category_ids, tag_ids)
    values (p_household_id, actor, btrim(p_name), reviewed_period, p_grouping, p_currency, p_accounts, p_categories, p_tags)
    returning id into report_id;
  insert into public.family_report_readers(report_id, household_id, user_id)
    select report_id, p_household_id, recipient.user_id
    from jsonb_to_recordset(p_recipients) recipient(user_id uuid);
  return report_id;
end;
$$;

-- Older clients cannot publish with an implicit audience.
revoke all on function public.publish_family_report_view(uuid, text, jsonb, text, text, uuid[], text[], uuid[])
  from public, anon, authenticated;
revoke all on function public.list_family_report_recipients(uuid),
  public.publish_family_report_view(uuid, text, jsonb, text, text, uuid[], text[], uuid[], jsonb)
  from public, anon, authenticated;
grant execute on function public.list_family_report_recipients(uuid),
  public.publish_family_report_view(uuid, text, jsonb, text, text, uuid[], text[], uuid[], jsonb)
  to authenticated;
