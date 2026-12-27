-- A private cap tracks a tag for one month. It has no effect on household limits.
create table public.budget_tag_plans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  tag_id uuid references public.tags(id) on delete set null,
  month date not null check (month between date '0001-01-01' and date '9999-12-01' and extract(day from month) = 1),
  cap_cents bigint not null check (cap_cents between 0 and 9007199254740991),
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, owner_user_id, month, tag_id)
);

create index budget_tag_plans_tag_idx on public.budget_tag_plans(tag_id) where tag_id is not null;

alter table public.budget_tag_plans enable row level security;
create policy budget_tag_plans_owner on public.budget_tag_plans for select to authenticated using (
  owner_user_id = (select auth.uid())
  and household_id = (select p.household_id from public.profiles p where p.id = (select auth.uid()))
  and household_id in (select public.current_household_ids())
);
create policy financial_mfa_gate on public.budget_tag_plans as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.budget_tag_plans from public, anon, authenticated;
grant select on public.budget_tag_plans to authenticated;

-- A tag deletion leaves the private cap available to review or remove and
-- invalidates any editor opened before the tag disappeared.
create function public.revise_budget_tag_plan()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.revision := old.revision + 1;
  new.updated_at := statement_timestamp();
  return new;
end;
$$;
create trigger budget_tag_plan_revision before update on public.budget_tag_plans
  for each row execute function public.revise_budget_tag_plan();

create function public.require_budget_tag_plan_owner(p_household_id uuid)
returns uuid language plpgsql set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  if viewer is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your sign-in to change tag plans.' using errcode = '42501';
  end if;
  perform 1 from public.profiles p
  join public.household_members member on member.household_id = p.household_id and member.user_id = p.id
  where p.id = viewer and p.household_id = p_household_id for share of p for key share of member;
  if not found then
    raise exception 'Your current household is unavailable.' using errcode = '42501';
  end if;
  return viewer;
end;
$$;

create function public.save_budget_tag_plan(p_household_id uuid, p_tag_id uuid, p_month date, p_cap_cents bigint,
  p_expected_id uuid, p_expected_revision integer)
returns public.budget_tag_plans language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := public.require_budget_tag_plan_owner(p_household_id);
  saved public.budget_tag_plans;
begin
  if (p_expected_id is null) <> (p_expected_revision is null) then
    raise exception 'Review the latest tag plan before saving.' using errcode = '22023';
  end if;
  perform 1 from public.tags t where t.id = p_tag_id and t.household_id = p_household_id for key share;
  if not found then
    raise exception 'That tag is unavailable. Choose a current tag.' using errcode = '40001';
  end if;
  if p_expected_id is null then
    insert into public.budget_tag_plans (household_id, owner_user_id, tag_id, month, cap_cents)
    values (p_household_id, viewer, p_tag_id, p_month, p_cap_cents)
    on conflict (household_id, owner_user_id, month, tag_id) do nothing returning * into saved;
  else
    update public.budget_tag_plans plan set cap_cents = p_cap_cents
    where plan.id = p_expected_id and plan.household_id = p_household_id
      and plan.owner_user_id = viewer and plan.tag_id = p_tag_id and plan.month = p_month
      and plan.revision = p_expected_revision returning * into saved;
  end if;
  if saved.id is null then
    raise exception 'This tag plan changed. Refresh the plan and review the latest cap.' using errcode = '40001';
  end if;
  return saved;
end;
$$;

create function public.remove_budget_tag_plan(p_household_id uuid, p_id uuid, p_expected_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := public.require_budget_tag_plan_owner(p_household_id);
begin
  delete from public.budget_tag_plans plan where plan.id = p_id and plan.household_id = p_household_id
    and plan.owner_user_id = viewer and plan.revision = p_expected_revision;
  if not found then
    raise exception 'This tag plan changed. Refresh the plan before removing it.' using errcode = '40001';
  end if;
end;
$$;

revoke all on function public.revise_budget_tag_plan(), public.require_budget_tag_plan_owner(uuid) from public, anon, authenticated;
revoke all on function public.save_budget_tag_plan(uuid, uuid, date, bigint, uuid, integer),
  public.remove_budget_tag_plan(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.save_budget_tag_plan(uuid, uuid, date, bigint, uuid, integer),
  public.remove_budget_tag_plan(uuid, uuid, integer) to authenticated;
