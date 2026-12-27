-- Sharing grants access to a reviewed schedule, never to the private bill row.
create table public.family_bill_shares (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null unique references public.recurring_bill_plans(id) on delete cascade,
  household_id uuid not null,
  owner_id uuid not null,
  owner_membership_token uuid not null,
  plan_revision timestamptz not null,
  reporting_timezone text not null,
  invalidated_at timestamptz,
  unique (id, household_id),
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade
);

create table public.family_bill_share_readers (
  share_id uuid not null,
  household_id uuid not null,
  reader_id uuid not null,
  membership_token uuid not null,
  primary key (share_id, reader_id),
  foreign key (share_id, household_id) references public.family_bill_shares(id, household_id) on delete cascade,
  foreign key (household_id, reader_id) references public.household_members(household_id, user_id) on delete cascade
);
create index family_bill_shares_owner_idx on public.family_bill_shares (household_id, owner_id);
create index family_bill_share_readers_member_idx on public.family_bill_share_readers (household_id, reader_id);

alter table public.family_bill_shares enable row level security;
alter table public.family_bill_share_readers enable row level security;
create policy financial_mfa_gate on public.family_bill_shares as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy financial_mfa_gate on public.family_bill_share_readers as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.family_bill_shares, public.family_bill_share_readers from public, anon, authenticated, service_role;

-- Legacy and reviewed schedule writes must advance the same revision even
-- when several edits, or a mark and its revert, share a transaction clock.
create function public.advance_family_bill_plan_revision()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;
drop trigger recurring_bill_plans_updated_at on public.recurring_bill_plans;
create trigger recurring_bill_plans_updated_at before update on public.recurring_bill_plans
for each row execute function public.advance_family_bill_plan_revision();

create function public.invalidate_family_bill_share()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  previous_id uuid;
  next_id uuid;
begin
  if tg_table_name = 'recurring_bill_plans' then
    previous_id := old.id;
  elsif tg_table_name = 'households' then
    update public.family_bill_shares share set invalidated_at = clock_timestamp()
    where share.household_id = old.id and share.invalidated_at is null;
    return null;
  elsif tg_table_name = 'household_members' then
    update public.family_bill_shares share set invalidated_at = clock_timestamp()
    where share.household_id = old.household_id and share.owner_id = old.user_id and share.invalidated_at is null;
    return null;
  else
    if tg_op <> 'INSERT' then previous_id := old.bill_id; end if;
    if tg_op <> 'DELETE' then next_id := new.bill_id; end if;
  end if;
  update public.family_bill_shares share set invalidated_at = clock_timestamp()
  where share.plan_id in (previous_id, next_id) and share.invalidated_at is null;
  return null;
end;
$$;

-- The triggers cover old clients as well as reviewed writes. An edit followed
-- by a revert, even inside one transaction, cannot revive somebody's access.
create trigger invalidate_family_bill_plan_share
after update on public.recurring_bill_plans
for each row when (old.* is distinct from new.*) execute function public.invalidate_family_bill_share();
create trigger invalidate_family_bill_occurrence_share
after insert or update or delete on public.recurring_bill_occurrences
for each row execute function public.invalidate_family_bill_share();
create trigger invalidate_family_bill_reporting_timezone
after update of timezone on public.households
for each row when (old.timezone is distinct from new.timezone) execute function public.invalidate_family_bill_share();
create trigger invalidate_family_bill_publisher_role
after update of role on public.household_members
for each row when (old.role is distinct from new.role and new.role = 'viewer') execute function public.invalidate_family_bill_share();

create function public.family_bill_member(p_household_id uuid)
returns table (user_id uuid, membership_token uuid, role text, timezone text)
language sql stable set search_path = '' as $$
  select member.user_id, member.membership_token, member.role, household.timezone
  from public.profiles profile join public.household_members member
    on member.user_id = profile.id and member.household_id = profile.household_id
  join public.households household on household.id = member.household_id
  where profile.id = (select auth.uid()) and profile.household_id = p_household_id
    and (select public.financial_mfa_authorized())
    and not exists (select 1 from public.account_deletion_requests request
      where request.user_id = profile.id
        or (request.household_id = profile.household_id and request.outcome = 'household-deleted'
            and request.database_completed_at is null));
$$;

create function public.lock_family_bill_member(p_household_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if p_household_id is null or not pg_try_advisory_xact_lock_shared(hashtextextended('family exit:' || p_household_id::text, 0)) then
    raise exception 'Family access is changing. Check again before continuing.' using errcode = '40001';
  end if;
  perform 1 from public.profiles profile where profile.id = (select auth.uid()) and profile.household_id = p_household_id
    for share;
  perform 1 from public.households household where household.id = p_household_id for no key update;
  if not exists (select 1 from public.family_bill_member(p_household_id)) then
    raise exception 'This Family is unavailable.' using errcode = '42501';
  end if;
end;
$$;

create function public.family_bill_roster(p_household_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', recipient.user_id, 'membership_token', recipient.membership_token,
    'display_name', nullif(btrim(recipient.display_name), ''), 'email', recipient.email
  ) order by recipient.user_id), '[]'::jsonb)
  from public.list_family_report_recipients(p_household_id) recipient
  where (nullif(btrim(recipient.display_name), '') is not null or nullif(btrim(recipient.email), '') is not null)
    and not exists (select 1 from public.account_deletion_requests request where request.user_id = recipient.user_id);
$$;

create function public.family_bill_schedule_eligible(plan public.recurring_bill_plans)
returns boolean language sql immutable set search_path = '' as $$
  select plan.state = 'tracked' and plan.account_id is null and plan.card_account_id is null
    and plan.source_payment_id is null and cardinality(plan.evidence_ids) = 0 and plan.cancellation_effective_date is null
    and plan.statement_date is null and plan.statement_amount_cents is null
    and plan.statement_minimum_cents is null and plan.statement_planned_cents is null
    and plan.name !~ '[[:cntrl:]]';
$$;

-- The Family projection uses the scheduled cadence and the owner's manual
-- date choices. It deliberately never matches transactions or returns marks.
create function public.family_bill_next_due(plan public.recurring_bill_plans, p_today date)
returns date language sql stable set search_path = '' as $$
  with dates as (
    select p_today + day as nominal_date from generate_series(0, 366) day
    union
    select mark.nominal_date from public.recurring_bill_occurrences mark
    where mark.bill_id = plan.id and mark.moved_date between p_today and p_today + 366
  ), nominal as (
    select dates.nominal_date, date_trunc('month', dates.nominal_date)::date as due_month,
      (extract(year from dates.nominal_date)::int - extract(year from plan.anchor_date)::int) * 12
        + extract(month from dates.nominal_date)::int - extract(month from plan.anchor_date)::int as elapsed_months
    from dates where dates.nominal_date >= plan.anchor_date
  )
  select min(coalesce(mark.moved_date, nominal.nominal_date))
  from nominal left join public.recurring_bill_occurrences mark on mark.bill_id = plan.id and mark.nominal_date = nominal.nominal_date
  where coalesce(mark.status, 'expected') = 'expected'
    and coalesce(mark.moved_date, nominal.nominal_date) between p_today and p_today + 366
    and case plan.cadence
      when 'once' then nominal.nominal_date = plan.anchor_date
      when 'weekly' then (nominal.nominal_date - plan.anchor_date) % 7 = 0
      when 'biweekly' then (nominal.nominal_date - plan.anchor_date) % 14 = 0
      else nominal.elapsed_months % (case plan.cadence when 'monthly' then 1 when 'quarterly' then 3 else 12 end) = 0
        and nominal.nominal_date = case when nominal.elapsed_months = 0 then plan.anchor_date
          when plan.month_anchor_day is null then (plan.anchor_date + make_interval(months => nominal.elapsed_months))::date
          else least(nominal.due_month + (plan.month_anchor_day - 1), (nominal.due_month + interval '1 month - 1 day')::date)
        end
      end;
$$;

create function public.list_family_bill_share_options(p_household_id uuid)
returns table (id uuid, name text, amount_cents bigint, currency text, cadence text, next_due_on date)
language sql stable security definer set search_path = '' as $$
  select plan.id, plan.name, plan.amount_cents, plan.currency, plan.cadence, due.day
  from public.family_bill_member(p_household_id) viewer
  join public.recurring_bill_plans plan on plan.user_id = viewer.user_id and plan.household_id = p_household_id
  cross join lateral (select public.family_bill_next_due(plan, (now() at time zone viewer.timezone)::date) as day) due
  where viewer.role in ('owner', 'member') and public.family_bill_schedule_eligible(plan) and due.day is not null;
$$;

create function public.preview_family_bill_share(p_household_id uuid, p_plan_id uuid)
returns table (revision text, name text, amount_cents bigint, currency text, cadence text, next_due_on date, recipients jsonb)
language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select encode(sha256(convert_to(jsonb_build_array(plan.id, viewer.membership_token, plan.updated_at,
    plan.name, plan.amount_cents, plan.currency, plan.cadence, plan.anchor_date, plan.month_anchor_day,
    due.day, viewer.timezone, previous.id, audience.members)::text, 'UTF8')), 'hex'),
    plan.name, plan.amount_cents, plan.currency, plan.cadence, due.day, audience.members
  from public.family_bill_member(p_household_id) viewer
  join public.recurring_bill_plans plan on plan.id = p_plan_id
    and plan.user_id = viewer.user_id and plan.household_id = p_household_id
  left join public.family_bill_shares previous on previous.plan_id = plan.id
  cross join lateral (select public.family_bill_next_due(plan, (now() at time zone viewer.timezone)::date) as day) due
  cross join lateral (select public.family_bill_roster(p_household_id) as members) audience
  where viewer.role in ('owner', 'member') and public.family_bill_schedule_eligible(plan) and due.day is not null;
$$;

create function public.publish_family_bill_share(
  p_household_id uuid, p_plan_id uuid, p_revision text, p_recipients jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  viewer record;
  plan public.recurring_bill_plans%rowtype;
  reviewed record;
  publication uuid;
  selected_count integer;
begin
  perform public.lock_family_bill_member(p_household_id);
  select * into viewer from public.family_bill_member(p_household_id) member where member.role in ('owner', 'member');
  if not found then raise exception 'This Family is unavailable for sharing.' using errcode = '42501'; end if;
  if p_revision is null or p_revision !~ '^[0-9a-f]{64}$' or jsonb_typeof(p_recipients) is distinct from 'array' then
    raise exception 'Review the bill and choose its recipients.' using errcode = '22023';
  end if;
  selected_count := jsonb_array_length(p_recipients);
  if selected_count not between 1 and 50 or selected_count <> (
    select count(distinct recipient.user_id) from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid)
    where recipient.user_id <> viewer.user_id and recipient.membership_token is not null
  ) then raise exception 'Choose up to 50 distinct Family recipients.' using errcode = '22023'; end if;
  select bill.* into plan from public.recurring_bill_plans bill
    where bill.id = p_plan_id and bill.household_id = p_household_id and bill.user_id = viewer.user_id
    for update;
  if not found then raise exception 'This schedule is unavailable.' using errcode = '42501'; end if;
  select * into reviewed from public.preview_family_bill_share(p_household_id, p_plan_id);
  if reviewed.revision is distinct from p_revision or selected_count <> (
    select count(*) from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid)
    join jsonb_to_recordset(reviewed.recipients) current_member(user_id uuid, membership_token uuid)
      using (user_id, membership_token)
  ) then raise exception 'The schedule or its audience changed. Review it again before sharing.' using errcode = '40001'; end if;

  delete from public.family_bill_shares previous
    where previous.plan_id = plan.id and previous.owner_id = viewer.user_id and previous.household_id = p_household_id;
  insert into public.family_bill_shares (plan_id, household_id, owner_id, owner_membership_token, plan_revision, reporting_timezone)
    values (plan.id, p_household_id, viewer.user_id, viewer.membership_token, plan.updated_at, viewer.timezone)
    returning id into publication;
  insert into public.family_bill_share_readers (share_id, household_id, reader_id, membership_token)
    select publication, p_household_id, recipient.user_id, recipient.membership_token
    from jsonb_to_recordset(p_recipients) recipient(user_id uuid, membership_token uuid);
  return publication;
end;
$$;

create function public.list_family_bill_shares(p_household_id uuid)
returns table (
  id uuid, mine boolean, plan_id uuid, name text, amount_cents bigint, currency text,
  cadence text, next_due_on date, owner_name text, recipient_count bigint, status text
)
language sql stable security definer set search_path = '' as $$
  select share.id, share.owner_id = viewer.user_id,
    case when share.owner_id = viewer.user_id then plan.id end,
    plan.name, plan.amount_cents, plan.currency, plan.cadence, due.day, nullif(btrim(owner_profile.display_name), ''),
    case when share.owner_id = viewer.user_id then audience.recipient_count end,
    case when not available.active then 'needs-review'
      when share.owner_id = viewer.user_id and audience.recipient_count = 0 then 'no-recipients' else 'shared' end
  from public.family_bill_member(p_household_id) viewer
  join public.family_bill_shares share on share.household_id = p_household_id and (
    (share.owner_id = viewer.user_id and share.owner_membership_token = viewer.membership_token)
    or exists (select 1 from public.family_bill_share_readers receipt where receipt.share_id = share.id
      and receipt.reader_id = viewer.user_id and receipt.membership_token = viewer.membership_token)
  )
  join public.recurring_bill_plans plan on plan.id = share.plan_id and plan.household_id = p_household_id
    and plan.user_id = share.owner_id
  join public.profiles owner_profile on owner_profile.id = share.owner_id and owner_profile.household_id = p_household_id
  join public.household_members owner_member on owner_member.household_id = p_household_id and owner_member.user_id = share.owner_id
    and owner_member.membership_token = share.owner_membership_token
  cross join lateral (select public.family_bill_next_due(plan, (now() at time zone viewer.timezone)::date) as day) due
  cross join lateral (
    select share.invalidated_at is null and share.plan_revision = plan.updated_at and share.reporting_timezone = viewer.timezone
      and owner_member.role in ('owner', 'member') and public.family_bill_schedule_eligible(plan) and due.day is not null as active
  ) available
  cross join lateral (
    select count(*) as recipient_count from public.family_bill_share_readers receipt
    join public.household_members member on member.household_id = receipt.household_id
      and member.user_id = receipt.reader_id and member.membership_token = receipt.membership_token
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    where receipt.share_id = share.id
      and not exists (select 1 from public.account_deletion_requests request where request.user_id = receipt.reader_id)
  ) audience
  where not exists (select 1 from public.account_deletion_requests request where request.user_id = share.owner_id)
    and (share.owner_id = viewer.user_id or available.active);
$$;

create function public.withdraw_family_bill_share(p_household_id uuid, p_share_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_family_bill_member(p_household_id);
  delete from public.family_bill_shares share using public.family_bill_member(p_household_id) viewer
  where share.id = p_share_id and share.household_id = p_household_id
    and share.owner_id = viewer.user_id and share.owner_membership_token = viewer.membership_token;
  return found;
end;
$$;

create function public.dismiss_family_bill_share(p_household_id uuid, p_share_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_family_bill_member(p_household_id);
  delete from public.family_bill_share_readers receipt using public.family_bill_member(p_household_id) viewer
  where receipt.share_id = p_share_id and receipt.household_id = p_household_id
    and receipt.reader_id = viewer.user_id and receipt.membership_token = viewer.membership_token;
  return found;
end;
$$;

revoke all on function public.advance_family_bill_plan_revision(), public.invalidate_family_bill_share(), public.family_bill_member(uuid),
  public.lock_family_bill_member(uuid), public.family_bill_roster(uuid),
  public.family_bill_schedule_eligible(public.recurring_bill_plans), public.family_bill_next_due(public.recurring_bill_plans, date),
  public.list_family_bill_share_options(uuid), public.preview_family_bill_share(uuid, uuid),
  public.publish_family_bill_share(uuid, uuid, text, jsonb), public.list_family_bill_shares(uuid),
  public.withdraw_family_bill_share(uuid, uuid), public.dismiss_family_bill_share(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_family_bill_share_options(uuid), public.preview_family_bill_share(uuid, uuid),
  public.publish_family_bill_share(uuid, uuid, text, jsonb), public.list_family_bill_shares(uuid),
  public.withdraw_family_bill_share(uuid, uuid), public.dismiss_family_bill_share(uuid, uuid) to authenticated;
notify pgrst, 'reload schema';
