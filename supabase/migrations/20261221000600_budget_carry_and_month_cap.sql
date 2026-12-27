-- The effective limit stays in planned_cents for existing budget readers.
-- Storing the applied carry separately preserves the underlying base limit.
alter table public.budget_category_plans
  add column carry_forward_cents bigint not null default 0,
  add constraint budget_category_plans_nonnegative_base
    check (carry_forward_cents <= planned_cents);

-- Older clients edit only the effective limit. Treat their edits as a new base,
-- just as the current editor does when a user changes the limit directly.
create function public.rebase_edited_budget_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.planned_cents is distinct from old.planned_cents
      and new.carry_forward_cents = old.carry_forward_cents then
    new.carry_forward_cents := 0;
  end if;
  return new;
end;
$$;

create trigger budget_category_plans_rebase_edited_limit
before update of planned_cents on public.budget_category_plans
for each row execute function public.rebase_edited_budget_limit();

revoke all on function public.rebase_edited_budget_limit() from public, anon;

create table public.budget_month_caps (
  household_id uuid not null references public.households (id) on delete cascade,
  month        date not null check (month = date_trunc('month', month)::date),
  cap_cents    bigint not null check (cap_cents between 0 and 9007199254740991),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (household_id, month)
);

create trigger budget_month_caps_updated_at
before update on public.budget_month_caps
for each row execute function public.set_updated_at();

alter table public.budget_month_caps enable row level security;
create policy budget_month_caps_rw on public.budget_month_caps
  for all to authenticated
  using (household_id in (select public.current_household_ids()))
  with check (household_id in (select public.current_household_ids()));

revoke all on public.budget_month_caps from public, anon;
grant select, insert, update, delete on public.budget_month_caps to authenticated;
