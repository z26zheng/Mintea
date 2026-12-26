-- Extend the lock used by reviewed budget commits to the other weekly inputs.
drop trigger accounts_guard_budget_review_inputs on public.accounts;
create trigger accounts_guard_budget_review_inputs
  after insert or delete or update of id, household_id, visibility, owner_user_id, deleted_at, merged_into_account_id
  on public.accounts for each row execute function public.lock_budget_review_input_change();

drop trigger transactions_guard_budget_review_inputs on public.transactions;
create trigger transactions_guard_budget_review_inputs
  after insert or delete or update of id, household_id, account_id, date, currency, amount_cents, category_id,
    is_hidden, is_pending, deleted_at, parent_id, has_splits, transfer_pair_id on public.transactions
  for each row execute function public.lock_budget_review_input_change();

drop trigger irregular_targets_guard_budget_review_inputs on public.budget_irregular_targets;
create trigger irregular_targets_guard_budget_review_inputs
  after insert or delete or update of household_id, category_id, start_month, due_month, target_cents, opening_cents
  on public.budget_irregular_targets for each row execute function public.lock_budget_review_input_change();

create function public.lock_weekly_budget_allocation_change()
returns trigger language plpgsql set search_path = '' as $$
declare
  old_household uuid;
  new_household uuid;
  household uuid;
begin
  if tg_table_name = 'households' then
    old_household := old.id;
    new_household := new.id;
  else
    old_household := case when tg_op <> 'INSERT' then old.household_id end;
    new_household := case when tg_op <> 'DELETE' then new.household_id end;
  end if;
  for household in select distinct id from unnest(array[old_household, new_household]) id where id is not null order by id loop
    -- Copy and reset already take the exclusive lock and then lock plan rows.
    -- A direct editor holding a row lock must release it on contention.
    if not pg_try_advisory_xact_lock_shared(hashtextextended('budget review:' || household::text, 0)) then
      raise exception 'The budget is being checked. Review the latest plan and try again.' using errcode = '40001';
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function public.lock_weekly_budget_allocation_change() from public, anon, authenticated;

create trigger budget_plans_guard_weekly_review
  after insert or delete or update of household_id, month, category_id, planned_cents, bucket_type
  on public.budget_category_plans for each row execute function public.lock_weekly_budget_allocation_change();
create trigger reporting_timezone_guard_weekly_review
  after update of timezone on public.households for each row execute function public.lock_weekly_budget_allocation_change();

create function public.read_weekly_budget_review_revision(p_household_id uuid, p_month date)
returns table (revision text, reporting_day date, viewer_id uuid)
language plpgsql security invoker set search_path = '' as $$
declare
  source_count integer;
begin
  perform public.budget_review_current_month(p_household_id);
  if p_month is null or not isfinite(p_month) or p_month <> date_trunc('month', p_month)::date then
    raise exception 'Choose a valid budget month.' using errcode = '22023';
  end if;

  -- One statement gives the revision and ledger cutoff the same snapshot.
  -- Row versions detect changes that are made and reverted during a paged read.
  return query
  with context as materialized (
    select (clock_timestamp() at time zone h.timezone)::date as today,
      (p_month + interval '1 month - 1 day')::date as month_end, viewer.xmin::text as profile_version,
      member.xmin::text as membership_version
    from public.households h
    join public.profiles viewer on viewer.household_id = h.id and viewer.id = (select auth.uid())
    join public.household_members member on member.household_id = h.id and member.user_id = viewer.id
    where h.id = p_household_id
  ), visible_accounts as materialized (
    select a.id, a.xmin::text as version from public.accounts a where a.household_id = p_household_id
      and a.id in (select public.current_visible_account_ids())
  ), activity as materialized (
    select t.id, t.account_id, t.date, t.currency, t.amount_cents, t.category_id, t.is_pending, t.is_hidden,
      t.parent_id, t.has_splits, t.transfer_pair_id, t.xmin::text as version
    from public.transactions t join visible_accounts a on a.id = t.account_id cross join context c
    where t.household_id = p_household_id and t.deleted_at is null
      and t.date between p_month and least(c.today, c.month_end)
    limit 20001
  )
  select case when (select count(*) from activity) <= 20000 then
    encode(sha256(convert_to(jsonb_build_array(
      (select auth.uid()), p_household_id, p_month, c.profile_version, c.membership_version,
      case when c.today >= p_month then least(c.today, c.month_end) end,
      (select jsonb_agg(jsonb_build_array(a.id, a.version) order by a.id) from visible_accounts a),
      (select jsonb_agg(jsonb_build_array(g.id, g.type, g.xmin::text) order by g.id)
       from public.category_groups g where g.household_id = p_household_id),
      (select jsonb_agg(jsonb_build_array(cat.id, cat.group_id, cat.system_key, cat.exclude_from_budget, cat.xmin::text) order by cat.id)
       from public.categories cat where cat.household_id = p_household_id),
      (select jsonb_agg(jsonb_build_array(p.id, p.category_id, p.planned_cents, p.bucket_type, p.xmin::text) order by p.id)
       from public.budget_category_plans p where p.household_id = p_household_id and p.month = p_month),
      (select jsonb_agg(jsonb_build_array(t.id, t.category_id, t.start_month, t.due_month, t.target_cents, t.opening_cents, t.xmin::text) order by t.id)
       from public.budget_irregular_targets t where t.household_id = p_household_id and p_month between t.start_month and t.due_month),
      (select jsonb_build_array(cap.cap_cents, cap.updated_at, cap.xmin::text)
       from public.budget_month_caps cap where cap.household_id = p_household_id and cap.month = p_month),
      (select jsonb_agg(to_jsonb(a) order by a.id) from activity a)
    )::text, 'UTF8')), 'hex') else null end,
    c.today, (select auth.uid())
  from context c;
  get diagnostics source_count = row_count;
  if source_count = 0 then raise exception 'Your current household access could not be verified.' using errcode = '42501'; end if;
end;
$$;

create function public.apply_reviewed_weekly_budget_cap(
  p_household_id uuid, p_month date, p_cap_cents bigint, p_review_revision text,
  p_expected_cap_cents bigint, p_expected_cap_updated_at timestamptz
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  checked_revision text;
  stale constant text := 'The monthly plan changed. Review the latest amounts before saving.';
begin
  perform public.budget_review_current_month(p_household_id);
  if p_cap_cents is null or p_cap_cents not between 0 and 9007199254740991
    or p_review_revision is null or p_review_revision !~ '^[0-9a-f]{64}$'
    or (p_expected_cap_cents is null) <> (p_expected_cap_updated_at is null) then
    raise exception 'Review a valid monthly cap before saving.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('budget review:' || p_household_id::text, 0));

  select r.revision into checked_revision from public.read_weekly_budget_review_revision(p_household_id, p_month) r;
  if checked_revision is distinct from p_review_revision then raise exception '%', stale using errcode = '40001'; end if;

  -- Manual cap editors can write concurrently. The cap row comparison is the
  -- final guard, including the absence of a cap when one is being created.
  if p_expected_cap_updated_at is null then
    insert into public.budget_month_caps (household_id, month, cap_cents)
    values (p_household_id, p_month, p_cap_cents) on conflict (household_id, month) do nothing;
  else
    update public.budget_month_caps c set cap_cents = p_cap_cents
    where c.household_id = p_household_id and c.month = p_month
      and c.cap_cents = p_expected_cap_cents and c.updated_at = p_expected_cap_updated_at;
  end if;
  if not found then raise exception '%', stale using errcode = '40001'; end if;
end;
$$;

revoke all on function public.read_weekly_budget_review_revision(uuid, date),
  public.apply_reviewed_weekly_budget_cap(uuid, date, bigint, text, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.read_weekly_budget_review_revision(uuid, date),
  public.apply_reviewed_weekly_budget_cap(uuid, date, bigint, text, bigint, timestamptz) to authenticated;
