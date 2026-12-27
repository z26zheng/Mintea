-- Apply the reviewed carry to existing shared limits. The destination base
-- and bucket remain intact, and a later review replaces the prior carry.
create function public.apply_reviewed_budget_carry(
  p_household_id uuid, p_month date, p_rows jsonb, p_source_revision text
)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  source_month date;
  requested integer;
  reviewed record;
  source public.budget_category_plans%rowtype;
  destination public.budget_category_plans%rowtype;
  spending jsonb;
  net_spent numeric;
  remaining numeric;
  destination_base numeric;
  next_limit numeric;
  changed integer := 0;
  max_cents constant numeric := 9007199254740991;
  stale constant text := 'The limits, Family spending or category eligibility changed. Review the latest carry amounts before applying.';
begin
  perform public.budget_review_current_month(p_household_id);
  if p_month is null or not isfinite(p_month) or p_month <> date_trunc('month', p_month)::date
      or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Review a month and its existing limits first.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_rows);
  if requested = 0 or requested <> (
    select count(distinct r.category_id) from jsonb_to_recordset(p_rows) r(category_id uuid, category_updated_at timestamptz,
      source_id uuid, source_updated_at timestamptz, destination_id uuid, destination_updated_at timestamptz, planned_cents bigint)
    where r.category_updated_at is not null and r.source_id is not null and r.source_updated_at is not null
      and r.destination_id is not null and r.destination_updated_at is not null and r.planned_cents between 0 and max_cents
  ) then
    raise exception 'Review distinct existing limits with valid amounts in whole cents.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('budget review:' || p_household_id::text, 0));
  source_month := (p_month - interval '1 month')::date;
  if source_month >= public.budget_review_current_month(p_household_id) then
    raise exception 'Carry is available after the previous month closes.' using errcode = '40001';
  end if;
  if p_source_revision is distinct from public.read_budget_source_revision(p_household_id, source_month, p_month - 1) then
    raise exception '%', stale using errcode = '40001';
  end if;
  if not exists (select 1 from public.accounts a where a.household_id = p_household_id and a.visibility = 'family'
    and a.deleted_at is null and a.merged_into_account_id is null) then
    raise exception 'Complete posted Family activity is unavailable.' using errcode = '40001';
  end if;

  -- Match the categorized expense breakdown in Reports. A split contributes
  -- its eligible children, including credits. A transfer or pending/hidden
  -- parent makes even an otherwise posted child ineligible.
  with period_rows as materialized (
    select t.id, t.account_id, t.date, t.category_id, t.amount_cents, t.parent_id, t.has_splits,
      not t.is_hidden and not t.is_pending and t.transfer_pair_id is null and g.type is distinct from 'transfer' as eligible
    from public.transactions t
    join public.accounts a on a.id = t.account_id and a.household_id = p_household_id and a.visibility = 'family'
      and a.deleted_at is null and a.merged_into_account_id is null
    left join public.categories c on c.id = t.category_id and c.household_id = p_household_id
    left join public.category_groups g on g.id = c.group_id and g.household_id = p_household_id
    where t.household_id = p_household_id and t.deleted_at is null and t.date between source_month and p_month - 1
      and upper(btrim(t.currency)) = 'USD'
  ), category_spending as (
    select tx.category_id, -sum(tx.amount_cents) as cents,
      bool_and(tx.amount_cents between -max_cents and max_cents) as supported
    from period_rows tx
    left join period_rows parent on parent.id = tx.parent_id and parent.account_id = tx.account_id
      and parent.date = tx.date and parent.parent_id is null
    where tx.category_id in (select r.category_id from jsonb_to_recordset(p_rows) r(category_id uuid))
      and tx.eligible and not tx.has_splits and (tx.parent_id is null or parent.eligible)
      and not exists (select 1 from period_rows child where child.parent_id = tx.id and child.account_id = tx.account_id
        and child.date = tx.date and tx.parent_id is null)
    group by tx.category_id
  )
  select coalesce(jsonb_object_agg(category_id, case when supported then cents end), '{}'::jsonb)
    into spending from category_spending;

  for reviewed in select * from jsonb_to_recordset(p_rows) r(category_id uuid, category_updated_at timestamptz,
    source_id uuid, source_updated_at timestamptz, destination_id uuid, destination_updated_at timestamptz, planned_cents bigint)
    order by category_id
  loop
    if not exists (
      select 1 from public.categories c join public.category_groups g on g.id = c.group_id and g.household_id = c.household_id
      where c.id = reviewed.category_id and c.household_id = p_household_id and c.updated_at = reviewed.category_updated_at
        and c.rollover_enabled and not c.exclude_from_budget and c.system_key is distinct from 'uncategorized' and g.type = 'expense'
    ) or exists (
      select 1 from public.budget_irregular_targets t where t.household_id = p_household_id
        and t.category_id = reviewed.category_id and p_month between t.start_month and t.due_month
    ) then raise exception '%', stale using errcode = '40001'; end if;

    select * into source from public.budget_category_plans plan where plan.household_id = p_household_id
      and plan.category_id = reviewed.category_id and plan.month = source_month
      and plan.id = reviewed.source_id and plan.updated_at = reviewed.source_updated_at for share;
    if not found then raise exception '%', stale using errcode = '40001'; end if;

    select * into destination from public.budget_category_plans plan where plan.household_id = p_household_id
      and plan.category_id = reviewed.category_id and plan.month = p_month
      and plan.id = reviewed.destination_id and plan.updated_at = reviewed.destination_updated_at for update;
    if not found then raise exception '%', stale using errcode = '40001'; end if;

    net_spent := case when spending ? reviewed.category_id::text then (spending ->> reviewed.category_id::text)::numeric else 0 end;
    remaining := source.planned_cents::numeric - net_spent;
    destination_base := destination.planned_cents::numeric - destination.carry_forward_cents;
    next_limit := greatest(0, destination_base + remaining);
    if net_spent is null or abs(net_spent) > max_cents or abs(remaining) > max_cents
      or source.planned_cents > max_cents or destination.planned_cents > max_cents
      or destination_base not between 0 and max_cents or next_limit > max_cents then
      raise exception 'These amounts exceed the supported carry range.' using errcode = '22023';
    end if;
    if next_limit is distinct from reviewed.planned_cents then
      raise exception '%', stale using errcode = '40001';
    end if;
    if destination.planned_cents <> next_limit then
      update public.budget_category_plans set planned_cents = next_limit::bigint,
        carry_forward_cents = (next_limit - destination_base)::bigint where id = destination.id;
      if not found then raise exception '%', stale using errcode = '40001'; end if;
      changed := changed + 1;
    end if;
  end loop;
  return changed;
end;
$$;

revoke all on function public.apply_reviewed_budget_carry(uuid, date, jsonb, text) from public, anon, service_role;
grant execute on function public.apply_reviewed_budget_carry(uuid, date, jsonb, text) to authenticated;

do $release$
declare
  target regprocedure := to_regprocedure('public.apply_reviewed_budget_carry(uuid,date,jsonb,text)');
begin
  if target is null or not has_function_privilege('authenticated', target::oid, 'execute')
    or has_function_privilege('anon', target::oid, 'execute')
    or has_function_privilege('service_role', target::oid, 'execute') then
    raise exception 'Could not verify the authenticated budget carry RPC';
  end if;
  update mintea_deploy.backend set contract = '20261222151000', revision = null
    where singleton and contract = '20261222150000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
