-- Keep request identity even after all future cycles have been stopped.
create table public.budget_irregular_series (
  household_id uuid not null references public.households(id) on delete cascade,
  id uuid not null,
  category_id uuid not null references public.categories(id) on delete cascade,
  initial_schedule jsonb not null,
  primary key (household_id, id)
);
alter table public.budget_irregular_series enable row level security;
create policy financial_mfa_gate on public.budget_irregular_series
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
revoke all on public.budget_irregular_series from public, anon, authenticated;

alter table public.budget_irregular_targets
  add column series_id uuid,
  add column repeat_cadence text,
  add column cycle_number integer,
  add foreign key (household_id, series_id) references public.budget_irregular_series(household_id, id) on delete cascade,
  add unique (household_id, series_id, cycle_number),
  add check (
    (series_id is null and repeat_cadence is null and cycle_number is null)
    or (series_id is not null and repeat_cadence is not null and cycle_number is not null
      and repeat_cadence in ('quarterly', 'half-yearly', 'annual') and cycle_number between 1 and 5)
  );

-- The standalone target endpoint cannot change an individual series cycle.
create policy budget_irregular_targets_standalone_update on public.budget_irregular_targets
  as restrictive for update to authenticated using (series_id is null) with check (series_id is null);
create policy budget_irregular_targets_standalone_delete on public.budget_irregular_targets
  as restrictive for delete to authenticated using (series_id is null);

create function public.assert_irregular_repeat_category(p_household_id uuid, p_category_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.categories category
  join public.category_groups category_group on category_group.id = category.group_id
    and category_group.household_id = category.household_id
  where category.id = p_category_id and category.household_id = p_household_id
    and category_group.type = 'expense' and not category.exclude_from_budget
    and category.system_key is distinct from 'uncategorized'
  for share of category, category_group nowait;
  if not found then
    raise exception 'Choose an expense category included in Budget.' using errcode = '22023';
  end if;
exception when lock_not_available then
  raise exception 'This category is changing. Review the latest plan and try again.' using errcode = '40001';
end;
$$;

create function public.create_budget_irregular_repeat(
  p_household_id uuid, p_category_id uuid, p_request_id uuid, p_cadence text,
  p_cycle_count integer, p_start date, p_due date, p_target_cents bigint, p_opening_cents bigint
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  cadence_months integer := case p_cadence when 'quarterly' then 3 when 'half-yearly' then 6 when 'annual' then 12 end;
  reviewed jsonb := jsonb_build_array(p_category_id, p_cadence, p_cycle_count, p_start, p_due, p_target_cents, p_opening_cents);
  existing jsonb;
begin
  perform public.budget_review_current_month(p_household_id);
  if p_request_id is null or cadence_months is null or p_cycle_count is null or p_cycle_count not between 2 and 5
    or p_start is null or p_start not between '1900-01-01' and '9999-12-01'
    or p_due is null or p_due not between p_start and '9999-12-01'
    or p_start <> date_trunc('month', p_start)::date or p_due <> date_trunc('month', p_due)::date
    or p_due >= p_start + make_interval(months => cadence_months)
    or p_due + make_interval(months => cadence_months * (p_cycle_count - 1)) > date '9999-12-01'
    or p_target_cents is null or p_target_cents not between 1 and 9007199254740991
    or p_opening_cents is null or p_opening_cents not between 0 and p_target_cents then
    raise exception 'Review valid dates and amounts for two to five repeat cycles.' using errcode = '22023';
  end if;
  -- Reviewed reset, copy and cap commits use the exclusive side of this lock.
  perform pg_advisory_xact_lock_shared(hashtextextended('budget review:' || p_household_id::text, 0));
  perform public.budget_review_current_month(p_household_id);

  select initial_schedule into existing from public.budget_irregular_series
   where household_id = p_household_id and id = p_request_id;
  if found then
    if existing is distinct from reviewed then
      raise exception 'This repeat was already saved with different details. Start a new review.' using errcode = '40001';
    end if;
    return p_request_id;
  end if;

  if p_start < public.budget_review_current_month(p_household_id) then
    raise exception 'Choose a start month in the current month or later.' using errcode = '22023';
  end if;
  perform public.assert_irregular_repeat_category(p_household_id, p_category_id);

  insert into public.budget_irregular_series (household_id, id, category_id, initial_schedule)
  values (p_household_id, p_request_id, p_category_id, reviewed)
  on conflict (household_id, id) do nothing;
  if not found then
    select initial_schedule into existing from public.budget_irregular_series
     where household_id = p_household_id and id = p_request_id;
    if existing is distinct from reviewed then
      raise exception 'This repeat was already saved with different details. Start a new review.' using errcode = '40001';
    end if;
    return p_request_id;
  end if;

  insert into public.budget_irregular_targets (
    household_id, category_id, series_id, repeat_cadence, cycle_number,
    start_month, due_month, target_cents, opening_cents
  )
  select p_household_id, p_category_id, p_request_id, p_cadence, cycle,
    (p_start + make_interval(months => cadence_months * (cycle - 1)))::date,
    (p_due + make_interval(months => cadence_months * (cycle - 1)))::date,
    p_target_cents, case when cycle = 1 then p_opening_cents else 0 end
  from generate_series(1, p_cycle_count) cycle;
  return p_request_id;
exception when unique_violation then
  raise exception 'This category has another irregular target in those months. Choose a period that does not overlap.'
    using errcode = '23505';
end;
$$;

create function public.apply_budget_irregular_repeat_change(
  p_household_id uuid, p_series_id uuid, p_expected_cycles jsonb, p_target_cents bigint
)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  household_month date;
  category uuid;
  affected integer;
  live_cycles jsonb;
  reviewed_cycles jsonb;
begin
  perform public.budget_review_current_month(p_household_id);
  if jsonb_typeof(p_expected_cycles) is distinct from 'array'
    or (p_target_cents is not null and p_target_cents not between 1 and 9007199254740991) then
    raise exception 'Review the future cycles before changing this repeat.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_expected_cycles) not between 1 and 5 then
    raise exception 'Review the future cycles before changing this repeat.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock_shared(hashtextextended('budget review:' || p_household_id::text, 0));
  select series.category_id into category from public.budget_irregular_series series
   where series.household_id = p_household_id and series.id = p_series_id
   for update;
  if not found then
    raise exception 'This repeat is no longer available.' using errcode = '40001';
  end if;

  household_month := public.budget_review_current_month(p_household_id);
  select jsonb_object_agg(target.id, target.updated_at) into live_cycles
    from public.budget_irregular_targets target
   where target.household_id = p_household_id and target.series_id = p_series_id
     and target.start_month > household_month;
  select jsonb_object_agg(cycle.id, cycle.updated_at) into reviewed_cycles
    from jsonb_to_recordset(p_expected_cycles) cycle(id uuid, updated_at timestamptz);
  if live_cycles is null or live_cycles is distinct from reviewed_cycles
    or (select count(*) from jsonb_object_keys(reviewed_cycles)) <> jsonb_array_length(p_expected_cycles) then
    raise exception 'The future cycles changed. Review the latest schedule and try again.' using errcode = '40001';
  end if;

  if p_target_cents is null then
    delete from public.budget_irregular_targets
     where household_id = p_household_id and series_id = p_series_id and start_month > household_month;
  else
    perform public.assert_irregular_repeat_category(p_household_id, category);
    if exists (
      select 1 from public.budget_irregular_targets
       where household_id = p_household_id and series_id = p_series_id
         and start_month > household_month and opening_cents > p_target_cents
    ) then
      raise exception 'Enter an expense total at least as high as the amount already set aside.' using errcode = '22023';
    end if;
    update public.budget_irregular_targets set target_cents = p_target_cents
     where household_id = p_household_id and series_id = p_series_id and start_month > household_month;
  end if;
  get diagnostics affected = row_count;
  return affected;
end;
$$;

revoke all on function public.assert_irregular_repeat_category(uuid, uuid),
  public.create_budget_irregular_repeat(uuid, uuid, uuid, text, integer, date, date, bigint, bigint),
  public.apply_budget_irregular_repeat_change(uuid, uuid, jsonb, bigint) from public, anon, authenticated;
grant execute on function
  public.create_budget_irregular_repeat(uuid, uuid, uuid, text, integer, date, date, bigint, bigint),
  public.apply_budget_irregular_repeat_change(uuid, uuid, jsonb, bigint) to authenticated;
