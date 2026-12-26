-- The effective amount remains the monthly limit for legacy clients,
-- Overview and notification evaluation. A missing type remains flexible.
alter table public.budget_category_plans
  add column bucket_type text not null default 'flexible'
    check (bucket_type in ('fixed', 'flexible'));

create table public.budget_irregular_targets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  start_month date not null check (start_month between '1900-01-01' and '9999-12-01'
    and start_month = date_trunc('month', start_month)::date),
  due_month date not null check (due_month between '1900-01-01' and '9999-12-01'
    and due_month = date_trunc('month', due_month)::date),
  target_cents bigint not null check (target_cents between 1 and 9007199254740991),
  opening_cents bigint not null default 0 check (opening_cents >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (opening_cents <= target_cents),
  check (due_month >= start_month and due_month < start_month + interval '60 months')
);

create index budget_irregular_targets_household_dates_idx
  on public.budget_irregular_targets (household_id, due_month, start_month, id);

alter table public.budget_irregular_targets enable row level security;

create policy budget_irregular_targets_current_household on public.budget_irregular_targets
  for all to authenticated
  using (household_id in (select public.current_household_ids()) and exists (
    select 1 from public.profiles profile
      join public.categories category on category.household_id = profile.household_id
     where profile.id = (select auth.uid()) and profile.household_id = budget_irregular_targets.household_id
       and category.id = budget_irregular_targets.category_id
  ))
  with check (household_id in (select public.current_household_ids()) and exists (
    select 1 from public.profiles profile
      join public.categories category on category.household_id = profile.household_id
      join public.category_groups category_group on category_group.id = category.group_id
        and category_group.household_id = category.household_id
     where profile.id = (select auth.uid()) and profile.household_id = budget_irregular_targets.household_id
       and category.id = budget_irregular_targets.category_id
       and category_group.type = 'expense' and not category.exclude_from_budget
       and category.system_key is distinct from 'uncategorized'
  ));

create policy financial_mfa_gate on public.budget_irregular_targets
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

revoke all on public.budget_irregular_targets from anon, authenticated;
grant select, delete on public.budget_irregular_targets to authenticated;
grant insert (household_id, category_id, start_month, due_month, target_cents, opening_cents)
  on public.budget_irregular_targets to authenticated;
grant update (start_month, due_month, target_cents, opening_cents)
  on public.budget_irregular_targets to authenticated;

create trigger budget_irregular_targets_updated_at
before update on public.budget_irregular_targets
for each row execute function public.set_updated_at();

-- One slot per category and calendar month closes the overlap race even if
-- two transactions have different snapshots. These rows never carry money
-- or activity and are unavailable to client roles.
create table public.budget_irregular_target_months (
  target_id uuid not null references public.budget_irregular_targets(id) on delete cascade,
  category_id uuid not null references public.categories(id) on delete cascade,
  month date not null,
  primary key (category_id, month)
);
create index budget_irregular_target_months_target_idx on public.budget_irregular_target_months (target_id);
alter table public.budget_irregular_target_months enable row level security;
create policy financial_mfa_gate on public.budget_irregular_target_months
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
revoke all on public.budget_irregular_target_months from anon, authenticated;

create function public.sync_budget_irregular_target_months()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.start_month = old.start_month and new.due_month = old.due_month
      and new.category_id = old.category_id then return new;
    end if;
    delete from public.budget_irregular_target_months where target_id = old.id;
  end if;

  insert into public.budget_irregular_target_months (target_id, category_id, month)
  select new.id, new.category_id, scheduled_month::date
    from generate_series(new.start_month::timestamp, new.due_month::timestamp, interval '1 month') scheduled_month;
  return new;
end;
$$;

create trigger budget_irregular_target_months_sync
after insert or update of category_id, start_month, due_month on public.budget_irregular_targets
for each row execute function public.sync_budget_irregular_target_months();

revoke all on function public.sync_budget_irregular_target_months() from public, anon, authenticated;
