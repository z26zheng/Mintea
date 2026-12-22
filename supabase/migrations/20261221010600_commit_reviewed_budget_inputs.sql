-- Ledger and scope writers may run together. A reviewed budget commit takes
-- the corresponding exclusive household lock before checking its inputs.
create function public.lock_budget_review_input_change()
returns trigger language plpgsql set search_path = '' as $$
declare
  old_household uuid := case when tg_op <> 'INSERT' then old.household_id end;
  new_household uuid := case when tg_op <> 'DELETE' then new.household_id end;
  household uuid;
begin
  for household in select distinct id from unnest(array[old_household, new_household]) id where id is not null order by id loop
    perform pg_advisory_xact_lock_shared(hashtextextended('budget review:' || household::text, 0));
  end loop;
  return null;
end;
$$;
revoke all on function public.lock_budget_review_input_change() from public, anon, authenticated;

create trigger transactions_guard_budget_review_inputs
  after insert or delete or update of household_id, account_id, date, currency, amount_cents, category_id,
    is_hidden, is_pending, deleted_at, parent_id, has_splits, transfer_pair_id on public.transactions
  for each row execute function public.lock_budget_review_input_change();
create trigger accounts_guard_budget_review_inputs
  after insert or delete or update of household_id, visibility, deleted_at, merged_into_account_id on public.accounts
  for each row execute function public.lock_budget_review_input_change();
create trigger categories_guard_budget_review_inputs
  after insert or delete or update on public.categories
  for each row execute function public.lock_budget_review_input_change();
create trigger category_groups_guard_budget_review_inputs
  after insert or delete or update of household_id, type on public.category_groups
  for each row execute function public.lock_budget_review_input_change();
create trigger irregular_targets_guard_budget_review_inputs
  after insert or delete or update of household_id, category_id, start_month, due_month on public.budget_irregular_targets
  for each row execute function public.lock_budget_review_input_change();
create trigger profiles_guard_budget_review_inputs
  after update of household_id, timezone on public.profiles
  for each row execute function public.lock_budget_review_input_change();
create trigger membership_guard_budget_review_inputs
  after delete or update of household_id, user_id on public.household_members
  for each row execute function public.lock_budget_review_input_change();

create function public.budget_review_current_month(p_household_id uuid)
returns date language plpgsql stable security invoker set search_path = '' as $$
declare
  month_start date;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your account before reviewing shared budget limits.' using errcode = '42501';
  end if;
  select date_trunc('month', now() at time zone profile.timezone)::date into month_start
  from public.profiles profile
  where profile.id = (select auth.uid()) and profile.household_id = p_household_id
    and p_household_id in (select public.current_household_ids());
  if not found then
    raise exception 'Your current household access could not be verified.' using errcode = '42501';
  end if;
  return month_start;
end;
$$;

-- Compare the actual inputs to Reports, including split parents and visibility
-- flags. Private account IDs, transactions, names, and amounts never enter the token.
create function public.read_budget_source_revision(p_household_id uuid, p_start date, p_end date)
returns text language plpgsql stable security invoker set search_path = '' as $$
begin
  perform public.budget_review_current_month(p_household_id);
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
      or p_end < p_start or p_end - p_start > 92 then
    raise exception 'Review up to three months of budget history.' using errcode = '22023';
  end if;
  return (
    with family_accounts as materialized (
      select a.id from public.accounts a where a.household_id = p_household_id and a.visibility = 'family'
        and a.deleted_at is null and a.merged_into_account_id is null
    )
    select encode(sha256(convert_to(jsonb_build_array(
      p_household_id, p_start, p_end,
      (select jsonb_agg(a.id order by a.id) from family_accounts a),
      (select jsonb_agg(jsonb_build_array(g.id, g.type) order by g.id) from public.category_groups g where g.household_id = p_household_id),
      (select jsonb_agg(jsonb_build_array(c.id, c.group_id, c.system_key, c.exclude_from_budget, c.rollover_enabled) order by c.id)
       from public.categories c where c.household_id = p_household_id),
      (select jsonb_agg(jsonb_build_array(t.id, t.account_id, t.date, t.amount_cents, t.category_id,
                 t.is_hidden, t.is_pending, t.parent_id, t.has_splits, t.transfer_pair_id) order by t.id)
       from public.transactions t join family_accounts a on a.id = t.account_id
       where t.household_id = p_household_id and t.date between p_start and p_end
         and t.deleted_at is null and upper(btrim(t.currency)) = 'USD')
    )::text, 'UTF8')), 'hex')
  );
end;
$$;

-- A submission from a client that lacks a reviewed history token cannot
-- safely perform a reset. Keep the earlier endpoint's error actionable.
create or replace function public.apply_budget_history_reset(p_household_id uuid, p_month date, p_family_accounts uuid[], p_rows jsonb)
returns integer language plpgsql security invoker set search_path = '' as $$
begin
  perform public.budget_review_current_month(p_household_id);
  raise exception 'Open a fresh history preview to reset limits.' using errcode = '40001';
end;
$$;

create function public.apply_budget_history_reset(
  p_household_id uuid, p_month date, p_family_accounts uuid[], p_rows jsonb, p_source_revision text
)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  history_end date;
  current_accounts uuid[];
  requested integer;
  reviewed record;
  stale constant text := 'The limits or categories changed. Review the latest amounts before saving.';
begin
  perform public.budget_review_current_month(p_household_id);
  if p_month is null or not isfinite(p_month) or p_month <> date_trunc('month', p_month)::date
      or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Review a month and its suggested limits first.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('budget review:' || p_household_id::text, 0));
  history_end := least(p_month, public.budget_review_current_month(p_household_id));

  select array(select a.id from public.accounts a where a.household_id = p_household_id and a.visibility = 'family'
    and a.deleted_at is null and a.merged_into_account_id is null order by a.id) into current_accounts;
  if cardinality(current_accounts) = 0 or current_accounts is distinct from array(select unnest(p_family_accounts) order by 1) then
    raise exception 'Family account access changed. Review the latest history before saving.' using errcode = '40001';
  end if;
  if p_source_revision is distinct from public.read_budget_source_revision(p_household_id,
      (history_end - interval '3 months')::date, history_end - 1) then
    raise exception 'Family spending or budget eligibility changed. Review the latest history before saving.' using errcode = '40001';
  end if;

  requested := jsonb_array_length(p_rows);
  if requested = 0 or requested <> (
    select count(distinct r.category_id) from jsonb_to_recordset(p_rows) r(category_id uuid, planned_cents bigint,
      category_updated_at timestamptz, expected_id uuid, expected_updated_at timestamptz)
    where r.planned_cents between 1 and 9007199254740991 and r.category_updated_at is not null
      and (r.expected_id is null) = (r.expected_updated_at is null)
  ) then
    raise exception 'Review distinct limits with valid amounts in whole cents.' using errcode = '22023';
  end if;

  for reviewed in select * from jsonb_to_recordset(p_rows) r(category_id uuid, planned_cents bigint,
    category_updated_at timestamptz, expected_id uuid, expected_updated_at timestamptz) order by category_id
  loop
    if not exists (
      select 1 from public.categories c join public.category_groups g on g.id = c.group_id and g.household_id = c.household_id
      where c.id = reviewed.category_id and c.household_id = p_household_id and c.updated_at = reviewed.category_updated_at
        and g.type = 'expense' and not c.exclude_from_budget and c.system_key is distinct from 'uncategorized'
    ) or exists (
      select 1 from public.budget_irregular_targets t where t.household_id = p_household_id
        and t.category_id = reviewed.category_id and p_month between t.start_month and t.due_month
    ) then raise exception '%', stale using errcode = '40001'; end if;

    if reviewed.expected_id is null then
      insert into public.budget_category_plans(household_id, category_id, month, planned_cents)
      values (p_household_id, reviewed.category_id, p_month, reviewed.planned_cents)
      on conflict (category_id, month) do nothing;
    else
      update public.budget_category_plans plan set planned_cents = reviewed.planned_cents, carry_forward_cents = 0
      where plan.id = reviewed.expected_id and plan.household_id = p_household_id and plan.category_id = reviewed.category_id
        and plan.month = p_month and plan.updated_at = reviewed.expected_updated_at and plan.planned_cents <> reviewed.planned_cents;
    end if;
    if not found then raise exception '%', stale using errcode = '40001'; end if;
  end loop;
  return requested;
end;
$$;

create function public.apply_reviewed_budget_copy(
  p_household_id uuid, p_month date, p_rows jsonb, p_source_revision text
)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  source_month date;
  household_month date;
  reviewed record;
  source public.budget_category_plans%rowtype;
  use_carry boolean;
  requested integer;
  inserted integer := 0;
  stale constant text := 'Last month’s limits, Family spending or category eligibility changed. Review the latest amounts before copying.';
begin
  perform public.budget_review_current_month(p_household_id);
  if p_month is null or not isfinite(p_month) or p_month <> date_trunc('month', p_month)::date
      or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Review a month and its limits first.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_rows);
  if requested = 0 or requested <> (
    select count(distinct r.category_id) from jsonb_to_recordset(p_rows) r(category_id uuid, planned_cents bigint, carry_forward_cents bigint,
      include_carry boolean, category_updated_at timestamptz, source_id uuid, source_updated_at timestamptz)
    where r.planned_cents between 0 and 9007199254740991 and r.carry_forward_cents between -9007199254740991 and 9007199254740991
      and r.planned_cents - r.carry_forward_cents between 0 and 9007199254740991
      and r.include_carry is not null and (r.include_carry or r.carry_forward_cents = 0)
      and r.category_updated_at is not null and r.source_id is not null and r.source_updated_at is not null
  ) then raise exception 'Review distinct limits with valid amounts in whole cents.' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended('budget review:' || p_household_id::text, 0));
  household_month := public.budget_review_current_month(p_household_id);
  source_month := (p_month - interval '1 month')::date;
  select bool_or(r.include_carry) into use_carry from jsonb_to_recordset(p_rows) r(include_carry boolean);
  if use_carry and (source_month >= household_month or p_source_revision is distinct from
      public.read_budget_source_revision(p_household_id, source_month, p_month - 1)) then
    raise exception '%', stale using errcode = '40001';
  end if;

  for reviewed in select * from jsonb_to_recordset(p_rows) r(category_id uuid, planned_cents bigint, carry_forward_cents bigint,
    include_carry boolean, category_updated_at timestamptz, source_id uuid, source_updated_at timestamptz) order by category_id
  loop
    select * into source from public.budget_category_plans plan
      where plan.household_id = p_household_id and plan.category_id = reviewed.category_id and plan.month = source_month
        and plan.id = reviewed.source_id and plan.updated_at = reviewed.source_updated_at for share;
    if not found or (reviewed.include_carry and (reviewed.planned_cents - reviewed.carry_forward_cents <> source.planned_cents - source.carry_forward_cents))
      or not exists (
        select 1 from public.categories c join public.category_groups g on g.id = c.group_id and g.household_id = c.household_id
        where c.id = reviewed.category_id and c.household_id = p_household_id and c.updated_at = reviewed.category_updated_at
          and g.type = 'expense' and not c.exclude_from_budget and c.system_key is distinct from 'uncategorized'
          and (not reviewed.include_carry or c.rollover_enabled)
      ) or exists (
        select 1 from public.budget_irregular_targets t where t.household_id = p_household_id
          and t.category_id = reviewed.category_id and p_month between t.start_month and t.due_month
      ) then raise exception '%', stale using errcode = '40001'; end if;

    insert into public.budget_category_plans(household_id, category_id, month, planned_cents, carry_forward_cents, bucket_type)
    values (p_household_id, reviewed.category_id, p_month, reviewed.planned_cents, reviewed.carry_forward_cents, source.bucket_type)
    on conflict (category_id, month) do nothing;
    if found then inserted := inserted + 1; end if;
  end loop;
  return inserted;
end;
$$;

revoke all on function public.budget_review_current_month(uuid), public.read_budget_source_revision(uuid, date, date),
  public.apply_budget_history_reset(uuid, date, uuid[], jsonb, text), public.apply_reviewed_budget_copy(uuid, date, jsonb, text) from public, anon;
grant execute on function public.budget_review_current_month(uuid), public.read_budget_source_revision(uuid, date, date),
  public.apply_budget_history_reset(uuid, date, uuid[], jsonb, text), public.apply_reviewed_budget_copy(uuid, date, jsonb, text) to authenticated;
