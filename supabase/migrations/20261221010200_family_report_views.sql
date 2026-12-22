-- Immutable view settings. Membership foreign keys retire either the
-- publication or the reader's access when that membership ends.
create table public.family_report_views (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null,
  publisher_id uuid not null,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  period jsonb not null,
  grouping text not null check (grouping in ('category', 'group', 'account')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  account_ids uuid[] not null check (cardinality(account_ids) between 1 and 50),
  category_ids text[] not null,
  tag_ids uuid[] not null,
  created_at timestamptz not null default now(),
  unique (id, household_id),
  foreign key (household_id, publisher_id) references public.household_members(household_id, user_id) on delete cascade
);
create unique index family_report_views_name_idx
  on public.family_report_views(household_id, publisher_id, lower(name));

create table public.family_report_readers (
  report_id uuid not null,
  household_id uuid not null,
  user_id uuid not null,
  primary key (report_id, user_id),
  foreign key (report_id, household_id) references public.family_report_views(id, household_id) on delete cascade,
  foreign key (household_id, user_id) references public.household_members(household_id, user_id) on delete cascade
);
create index family_report_readers_member_idx on public.family_report_readers(household_id, user_id);

alter table public.family_report_views enable row level security;
alter table public.family_report_readers enable row level security;
revoke all on public.family_report_views, public.family_report_readers from public, anon, authenticated;

create function public.family_report_scope_available(
  p_household_id uuid, p_accounts uuid[], p_categories text[], p_tags uuid[]
)
returns boolean language sql stable security definer set search_path = '' as $$
  select cardinality(p_accounts) between 1 and 50 and cardinality(p_accounts) = (
    select count(*) from public.accounts a
    where a.household_id = p_household_id and a.id = any(p_accounts)
      and a.visibility = 'family' and a.deleted_at is null and a.merged_into_account_id is null
  ) and not exists (
    select 1 from unnest(p_categories) requested(id)
    where requested.id is null or (requested.id <> 'uncategorized' and not exists (
      select 1 from public.categories c where c.household_id = p_household_id and c.id::text = requested.id
    ))
  ) and cardinality(p_tags) = (
    select count(*) from public.tags t where t.household_id = p_household_id and t.id = any(p_tags)
  );
$$;

create function public.publish_family_report_view(
  p_household_id uuid, p_name text, p_period jsonb, p_grouping text, p_currency text,
  p_accounts uuid[], p_categories text[], p_tags uuid[]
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
  readers integer;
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

  perform 1 from public.accounts a where a.household_id = p_household_id and a.id = any(p_accounts)
    order by a.id for share;
  if not coalesce(public.family_report_scope_available(p_household_id, p_accounts, p_categories, p_tags), false) then
    raise exception 'An account or filter is no longer available to this Family.' using errcode = '40001';
  end if;
  insert into public.family_report_views(household_id, publisher_id, name, period, grouping, currency, account_ids, category_ids, tag_ids)
    values (p_household_id, actor, btrim(p_name), reviewed_period, p_grouping, p_currency, p_accounts, p_categories, p_tags)
    returning id into report_id;
  insert into public.family_report_readers(report_id, household_id, user_id)
    select report_id, member.household_id, member.user_id from public.household_members member
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    where member.household_id = p_household_id and member.user_id <> actor;
  get diagnostics readers = row_count;
  if readers = 0 then
    raise exception 'Add another member to your Family before publishing a report.' using errcode = '22023';
  end if;
  return report_id;
end;
$$;

create function public.list_family_report_views(p_household_id uuid, p_report_id uuid default null)
returns table (id uuid, name text, mine boolean, settings jsonb)
language sql stable security definer set search_path = '' as $$
  select r.id, r.name, r.publisher_id = viewer.id,
    case when available.can_open then jsonb_build_object(
      'period', r.period, 'grouping', r.grouping, 'currency', r.currency,
      'filters', jsonb_build_object('accountIds', r.account_ids, 'categoryIds', r.category_ids, 'merchantIds', '[]'::jsonb, 'tagIds', r.tag_ids)
    ) else null end
  from public.profiles viewer
  join public.household_members member on member.household_id = viewer.household_id and member.user_id = viewer.id
  join public.family_report_views r on r.household_id = member.household_id
  cross join lateral (select public.family_report_scope_available(r.household_id, r.account_ids, r.category_ids, r.tag_ids) as can_open) available
  where viewer.id = (select auth.uid()) and viewer.household_id = p_household_id
    and (select public.financial_mfa_authorized())
    and (p_report_id is null or r.id = p_report_id)
    and (r.publisher_id = viewer.id or (available.can_open and exists (
      select 1 from public.family_report_readers reader where reader.report_id = r.id and reader.user_id = viewer.id
    )))
  order by lower(r.name), r.id;
$$;

create function public.withdraw_family_report_view(p_household_id uuid, p_report_id uuid)
returns boolean language sql volatile security definer set search_path = '' as $$
  with removed as (
    delete from public.family_report_views r using public.profiles viewer
    where r.id = p_report_id and r.publisher_id = viewer.id and r.household_id = viewer.household_id
      and viewer.id = (select auth.uid()) and viewer.household_id = p_household_id
      and (select public.financial_mfa_authorized())
    returning r.id
  ) select exists (select 1 from removed);
$$;

revoke all on function public.family_report_scope_available(uuid, uuid[], text[], uuid[]),
  public.publish_family_report_view(uuid, text, jsonb, text, text, uuid[], text[], uuid[]),
  public.list_family_report_views(uuid, uuid), public.withdraw_family_report_view(uuid, uuid) from public, anon, authenticated;
grant execute on function public.publish_family_report_view(uuid, text, jsonb, text, text, uuid[], text[], uuid[]),
  public.list_family_report_views(uuid, uuid), public.withdraw_family_report_view(uuid, uuid) to authenticated;
