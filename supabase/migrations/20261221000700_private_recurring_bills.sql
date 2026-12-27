-- A tracking plan belongs to one member in one household. It never creates
-- or edits a ledger transaction, moves money, or sends a reminder.
create table public.recurring_bill_plans (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  account_id uuid references public.accounts (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  amount_cents bigint not null check (amount_cents between 1 and 1000000000000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  cadence text not null check (cadence in ('once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'annual')),
  anchor_date date not null check (anchor_date between '1900-01-01' and '9999-12-31'),
  state text not null default 'tracked' check (state in ('tracked', 'hidden', 'dismissed')),
  source_payment_id uuid,
  evidence_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (cardinality(evidence_ids) <= 60),
  check ((source_payment_id is null and cardinality(evidence_ids) = 0) or
    (source_payment_id is not null and account_id is not null and source_payment_id = any(evidence_ids)))
);

create index recurring_bill_plans_member_idx
  on public.recurring_bill_plans (user_id, household_id);
create unique index recurring_bill_plans_unique_source
  on public.recurring_bill_plans (user_id, household_id, source_payment_id)
  where source_payment_id is not null;
create unique index recurring_bill_plans_unique_manual
  on public.recurring_bill_plans (user_id, household_id, coalesce(account_id, '00000000-0000-0000-0000-000000000000'),
    lower(btrim(name)), currency, amount_cents, cadence, anchor_date)
  where source_payment_id is null;

create table public.recurring_bill_occurrences (
  bill_id uuid not null references public.recurring_bill_plans (id) on delete cascade,
  nominal_date date not null check (nominal_date between '1900-01-01' and '9999-12-31'),
  moved_date date check (moved_date between '1900-01-01' and '9999-12-31'),
  status text not null default 'expected' check (status in ('expected', 'paid', 'skipped')),
  ignored_payment_ids uuid[] not null default '{}' check (cardinality(ignored_payment_ids) <= 20),
  updated_at timestamptz not null default now(),
  primary key (bill_id, nominal_date)
);

-- Evidence is accepted only from visible, posted outflows on the chosen
-- account. Historical anchors can remain after a ledger row is removed.
create function public.validate_recurring_bill_evidence()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.evidence_ids is not distinct from old.evidence_ids
      and new.account_id is not distinct from old.account_id
      and new.household_id is not distinct from old.household_id then
    return new;
  end if;
  if exists (
    select 1 from unnest(new.evidence_ids) as evidence(id)
    where not exists (
      select 1 from public.transactions t
       where t.id = evidence.id and t.account_id = new.account_id
         and t.household_id = new.household_id and t.deleted_at is null
         and t.amount_cents < 0 and not t.is_pending and not t.is_hidden
         and t.parent_id is null and not t.has_splits and t.transfer_pair_id is null
    )
  ) then
    raise exception 'A payment is no longer available for this bill' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger recurring_bill_plan_evidence
before insert or update of evidence_ids, account_id, household_id on public.recurring_bill_plans
for each row execute function public.validate_recurring_bill_evidence();

create trigger recurring_bill_plans_updated_at
before update on public.recurring_bill_plans for each row execute function public.set_updated_at();

create trigger recurring_bill_occurrences_updated_at
before update on public.recurring_bill_occurrences for each row execute function public.set_updated_at();

alter table public.recurring_bill_plans enable row level security;
alter table public.recurring_bill_occurrences enable row level security;

create policy recurring_bill_plans_private on public.recurring_bill_plans
  for all to authenticated
  using (
    user_id = (select auth.uid()) and household_id in (select public.current_household_ids())
    and (account_id is null or account_id in (select public.current_visible_account_ids()))
  )
  with check (
    user_id = (select auth.uid()) and household_id in (select public.current_household_ids())
    and (account_id is null or exists (
      select 1 from public.accounts account
       where account.id = recurring_bill_plans.account_id and account.household_id = recurring_bill_plans.household_id
         and account.id in (select public.current_visible_account_ids())
    ))
  );

create policy recurring_bill_occurrences_private on public.recurring_bill_occurrences
  for all to authenticated
  using (exists (select 1 from public.recurring_bill_plans bill where bill.id = recurring_bill_occurrences.bill_id))
  with check (exists (select 1 from public.recurring_bill_plans bill where bill.id = recurring_bill_occurrences.bill_id));

revoke all on public.recurring_bill_plans, public.recurring_bill_occurrences from anon;
grant select, insert, update, delete on public.recurring_bill_plans, public.recurring_bill_occurrences to authenticated;
revoke all on function public.validate_recurring_bill_evidence() from public;
