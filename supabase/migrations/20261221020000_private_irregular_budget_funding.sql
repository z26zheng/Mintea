-- An absolute snapshot of how much the author reports holding. A removed
-- target or household leaves the author’s history readable by that author.
create table public.budget_irregular_funding_checks (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null,
  target_id uuid not null,
  target_label text not null,
  target_cents bigint not null check (target_cents between 1 and 9007199254740991),
  target_due_on date not null,
  target_revision timestamptz not null,
  position integer not null check (position > 0),
  previous_entry_id uuid references public.budget_irregular_funding_checks(id),
  request_id uuid not null,
  recorded_on date not null,
  balance_cents bigint not null check (balance_cents between 0 and 9007199254740991),
  kind text not null check (kind in ('check', 'correction')),
  created_at timestamptz not null default clock_timestamp(),
  unique (owner_user_id, request_id),
  unique (owner_user_id, target_id, position),
  check ((position = 1) = (previous_entry_id is null)),
  check (kind <> 'correction' or previous_entry_id is not null)
);

create index budget_irregular_funding_owner_household_idx
  on public.budget_irregular_funding_checks(owner_user_id, household_id, id);

alter table public.budget_irregular_funding_checks enable row level security;
create policy budget_irregular_funding_owner on public.budget_irregular_funding_checks
  for select to authenticated using (owner_user_id = (select auth.uid()));
create policy financial_mfa_gate on public.budget_irregular_funding_checks
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
revoke all on public.budget_irregular_funding_checks from public, anon, authenticated;
grant select (id, owner_user_id, household_id, target_id, target_label, target_cents, target_due_on,
  position, previous_entry_id, recorded_on, balance_cents, kind, created_at)
  on public.budget_irregular_funding_checks to authenticated;

create function public.record_budget_irregular_funding(
  p_household_id uuid, p_target_id uuid, p_expected_target_updated_at timestamptz,
  p_previous_entry_id uuid, p_request_id uuid, p_recorded_on date, p_balance_cents bigint, p_kind text
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  today date;
  target public.budget_irregular_targets%rowtype;
  previous public.budget_irregular_funding_checks%rowtype;
  saved public.budget_irregular_funding_checks%rowtype;
  category_label text;
  saved_id uuid;
begin
  perform public.budget_irregular_review_day(p_household_id);
  if p_target_id is null or p_expected_target_updated_at is null or p_request_id is null or p_recorded_on is null
    or p_balance_cents is null or p_balance_cents not between 0 and 9007199254740991
    or p_kind is null or p_kind not in ('check', 'correction')
    or (p_kind = 'correction' and p_previous_entry_id is null) then
    raise exception 'Review a valid USD balance and the current target.' using errcode = '22023';
  end if;

  -- Serialize retries of the same request, including a replay whose target
  -- was removed after the successful write.
  perform pg_advisory_xact_lock(hashtextextended('irregular funding:' || reader::text || ':' || p_request_id::text, 0));
  select * into saved from public.budget_irregular_funding_checks
    where owner_user_id = reader and request_id = p_request_id;
  if found then
    if saved.household_id = p_household_id and saved.target_id = p_target_id
      and saved.target_revision = p_expected_target_updated_at
      and saved.previous_entry_id is not distinct from p_previous_entry_id
      and saved.recorded_on = p_recorded_on and saved.balance_cents = p_balance_cents and saved.kind = p_kind then
      return saved.id;
    end if;
    raise exception 'This review was saved with different details. Start a new review.' using errcode = '40001';
  end if;
  select * into target from public.budget_irregular_targets
    where id = p_target_id and household_id = p_household_id for update;
  if not found or target.updated_at is distinct from p_expected_target_updated_at then
    raise exception 'The target changed. Review the current target and balance again.' using errcode = '40001';
  end if;
  perform public.assert_irregular_repeat_category(p_household_id, target.category_id);
  select name into category_label from public.categories where id = target.category_id and household_id = p_household_id;

  select * into previous from public.budget_irregular_funding_checks
    where owner_user_id = reader and target_id = target.id
    order by position desc limit 1;
  if previous.id is distinct from p_previous_entry_id then
    raise exception 'Your recorded balance changed. Review the latest balance first.' using errcode = '40001';
  end if;

  -- A write that waited on another review may now be on a new reporting day.
  today := public.budget_irregular_review_day(p_household_id);
  if today <> p_recorded_on then
    raise exception 'The household reporting day changed. Review the balance again.' using errcode = '40001';
  end if;

  insert into public.budget_irregular_funding_checks (
    owner_user_id, household_id, target_id, target_label, target_cents, target_due_on, target_revision,
    position, previous_entry_id, request_id, recorded_on, balance_cents, kind
  ) values (
    reader, p_household_id, target.id, category_label, target.target_cents,
    coalesce(target.due_date, (target.due_month + interval '1 month - 1 day')::date), target.updated_at,
    coalesce(previous.position, 0) + 1, previous.id, p_request_id, today, p_balance_cents, p_kind
  ) returning id into saved_id;
  return saved_id;
end;
$$;

revoke all on function public.record_budget_irregular_funding(uuid, uuid, timestamptz, uuid, uuid, date, bigint, text)
  from public, anon, authenticated;
grant execute on function public.record_budget_irregular_funding(uuid, uuid, timestamptz, uuid, uuid, date, bigint, text)
  to authenticated;
notify pgrst, 'reload schema';
