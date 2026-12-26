alter table public.budget_irregular_targets
  add column due_date date,
  add constraint budget_irregular_due_date_in_month check (
    due_date is null or (due_date >= due_month and due_date < due_month + interval '1 month')
  );

create function public.budget_irregular_review_day(p_household_id uuid)
returns date language plpgsql security invoker set search_path = '' as $$
declare
  reporting_zone text;
begin
  if auth.uid() is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your account to review this target.' using errcode = '42501';
  end if;
  select household.timezone into reporting_zone
    from public.profiles profile
    join public.households household on household.id = profile.household_id
    join public.household_members member on member.household_id = household.id and member.user_id = profile.id
    where profile.id = auth.uid() and household.id = p_household_id
    for share of profile, household, member;
  if not found then
    raise exception 'Your current household access could not be verified.' using errcode = '42501';
  end if;
  return (clock_timestamp() at time zone reporting_zone)::date;
end;
$$;

-- The shared schedule permits a date change on one repeat cycle without
-- letting this endpoint modify the cycle range, amount, or series.
create function public.set_budget_irregular_due_date(
  p_household_id uuid, p_target_id uuid, p_expected_target_updated_at timestamptz, p_due_date date
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  target public.budget_irregular_targets%rowtype;
  series_id uuid;
begin
  perform public.budget_irregular_review_day(p_household_id);
  select cycle.series_id into series_id from public.budget_irregular_targets cycle
    where cycle.id = p_target_id and cycle.household_id = p_household_id;
  if series_id is not null then
    -- Repeat review holds this lock when checking and removing future cycles.
    perform 1 from public.budget_irregular_series series
      where series.household_id = p_household_id and series.id = series_id for update;
  end if;
  select * into target from public.budget_irregular_targets
    where id = p_target_id and household_id = p_household_id for update;
  if not found then
    raise exception 'This budget target is no longer available.' using errcode = '40001';
  end if;
  perform public.assert_irregular_repeat_category(p_household_id, target.category_id);

  -- A successful request whose response was lost can be replayed without
  -- issuing a second update or overriding a different date.
  if target.due_date is not distinct from p_due_date then return target.id; end if;
  if target.updated_at is distinct from p_expected_target_updated_at then
    raise exception 'The target changed. Review the current dates and try again.' using errcode = '40001';
  end if;
  if p_due_date is not null and (p_due_date < target.due_month or p_due_date >= target.due_month + interval '1 month') then
    raise exception 'Choose an exact date in the target’s due month.' using errcode = '22023';
  end if;

  update public.budget_irregular_targets set due_date = p_due_date where id = target.id;
  return target.id;
end;
$$;

revoke all on function public.budget_irregular_review_day(uuid),
  public.set_budget_irregular_due_date(uuid, uuid, timestamptz, date) from public, anon, authenticated;
grant execute on function public.set_budget_irregular_due_date(uuid, uuid, timestamptz, date) to authenticated;
notify pgrst, 'reload schema';
