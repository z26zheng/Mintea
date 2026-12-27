alter table public.recurring_bill_plans
  add column card_account_id uuid references public.accounts(id) on delete cascade,
  add column statement_date date,
  add column statement_amount_cents bigint,
  add column statement_minimum_cents bigint,
  add column statement_planned_cents bigint,
  add constraint recurring_bill_card_statement_shape check (
    (card_account_id is null and statement_date is null and statement_amount_cents is null
      and statement_minimum_cents is null and statement_planned_cents is null)
    or (card_account_id is not null and account_id is not null and account_id <> card_account_id
      and statement_date is not null and statement_date between '1900-01-01' and '9999-12-31'
      and statement_amount_cents is not null and statement_amount_cents between 1 and 1000000000000
      and statement_minimum_cents is not null and statement_minimum_cents between 0 and statement_amount_cents
      and (statement_planned_cents is null or statement_planned_cents between greatest(1, statement_minimum_cents) and statement_amount_cents)
      and amount_cents = coalesce(statement_planned_cents, statement_amount_cents)
      and cadence = 'once' and classification = 'bill' and state <> 'dismissed'
      and source_payment_id is null and cardinality(evidence_ids) = 0)
  );

drop index public.recurring_bill_plans_unique_manual;
create unique index recurring_bill_plans_unique_manual
  on public.recurring_bill_plans (user_id, household_id,
    coalesce(account_id, '00000000-0000-0000-0000-000000000000'), lower(btrim(name)), currency, amount_cents, cadence, anchor_date)
  where source_payment_id is null and card_account_id is null;
create unique index recurring_bill_plans_unique_statement
  on public.recurring_bill_plans(user_id, household_id, card_account_id, statement_date)
  where card_account_id is not null;
create index recurring_bill_plans_card_account_idx on public.recurring_bill_plans(card_account_id)
  where card_account_id is not null;

create function public.card_statement_accounts_available(
  p_household_id uuid, p_card_id uuid, p_payment_id uuid, p_currency text
)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.accounts card
    join public.accounts funding on funding.id = p_payment_id and funding.household_id = card.household_id
    where card.id = p_card_id and card.household_id = p_household_id
      and card.id in (select public.current_visible_account_ids())
      and funding.id in (select public.current_visible_account_ids())
      and card.type = 'credit' and not card.is_asset and funding.type = 'depository' and funding.is_asset
      and upper(btrim(card.currency)) = p_currency and upper(btrim(funding.currency)) = p_currency
      and card.deleted_at is null and not card.is_hidden and card.merged_into_account_id is null
      and funding.deleted_at is null and not funding.is_hidden and funding.merged_into_account_id is null
  );
$$;

create policy recurring_bill_card_accounts_available on public.recurring_bill_plans
  as restrictive for all to authenticated
  using (card_account_id is null or public.card_statement_accounts_available(household_id, card_account_id, account_id, currency))
  with check (card_account_id is null or public.card_statement_accounts_available(household_id, card_account_id, account_id, currency));

-- Statement terms and their original occurrence identity belong to the reviewed
-- planner. Ordinary bill updates may still hide or restore a statement.
create function public.guard_card_statement_plan_changes()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.card_account_id is not null and current_user = 'authenticated' then
      raise exception 'Use the statement planner to record a card statement.' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.card_account_id is distinct from old.card_account_id
    or (old.card_account_id is not null and new.anchor_date is distinct from old.anchor_date)
  then
    raise exception 'The card and original due date identify this statement.' using errcode = '23514';
  end if;
  if old.card_account_id is not null and current_user = 'authenticated' and
    (new.account_id, new.currency, new.name, new.amount_cents, new.statement_date, new.statement_amount_cents,
      new.statement_minimum_cents, new.statement_planned_cents) is distinct from
    (old.account_id, old.currency, old.name, old.amount_cents, old.statement_date, old.statement_amount_cents,
      old.statement_minimum_cents, old.statement_planned_cents)
  then
    raise exception 'Use the statement planner to change statement details.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger recurring_bill_guard_card_statement
before insert or update on public.recurring_bill_plans
for each row execute function public.guard_card_statement_plan_changes();

create function public.guard_card_statement_occurrence()
returns trigger language plpgsql set search_path = '' as $$
declare
  plan public.recurring_bill_plans%rowtype;
begin
  if tg_op = 'DELETE' then
    select * into plan from public.recurring_bill_plans where id = old.bill_id;
    if plan.card_account_id is not null and old.moved_date is not null and current_user = 'authenticated' then
      raise exception 'Use the statement planner to change a payment due date.' using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and (old.bill_id, old.nominal_date) is distinct from (new.bill_id, new.nominal_date) then
    if exists (select 1 from public.recurring_bill_plans bill
      where bill.id in (old.bill_id, new.bill_id) and bill.card_account_id is not null)
    then
      raise exception 'The original due date identifies this statement occurrence.' using errcode = '23514';
    end if;
  end if;

  select * into plan from public.recurring_bill_plans where id = new.bill_id;
  if plan.card_account_id is not null then
    if new.nominal_date <> plan.anchor_date or coalesce(new.moved_date, new.nominal_date) < plan.statement_date then
      raise exception 'A statement has one payment occurrence, due on or after its statement date.' using errcode = '23514';
    end if;
    if current_user = 'authenticated' and new.moved_date is distinct from
      (case when tg_op = 'UPDATE' then old.moved_date else null end)
    then
      raise exception 'Use the statement planner to change a payment due date.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create trigger recurring_bill_guard_card_occurrence
before insert or update or delete on public.recurring_bill_occurrences
for each row execute function public.guard_card_statement_occurrence();

create function public.save_reviewed_card_statement(
  p_household_id uuid, p_card_id uuid, p_payment_id uuid, p_currency text, p_statement_date date, p_due_date date,
  p_statement_cents bigint, p_minimum_cents bigint, p_planned_cents bigint, p_plan_id uuid, p_plan_revision timestamptz
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  today date;
  existing public.recurring_bill_plans%rowtype;
  old_funding uuid;
  due date;
  paid_amount bigint := coalesce(p_planned_cents, p_statement_cents);
  plan_name text;
  saved_id uuid;
  stale constant text := 'This statement changed. Reopen it to review the current payment plan.';
begin
  if actor is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your account before saving a statement.' using errcode = '42501';
  end if;
  select (statement_timestamp() at time zone h.timezone)::date into today
  from public.households h join public.profiles profile on profile.household_id = h.id
  where h.id = p_household_id and profile.id = actor and h.id in (select public.current_household_ids());
  if today is null then raise exception 'This household is unavailable.' using errcode = '42501'; end if;

  if p_card_id is null or p_payment_id is null or p_card_id = p_payment_id
    or not coalesce(public.is_manual_account_currency(p_currency), false)
    or p_statement_date is null or p_statement_date not between '1900-01-01' and today
    or p_due_date is null or p_due_date not between p_statement_date and (today + interval '1 year')::date
    or p_statement_cents is null or p_statement_cents not between 1 and 1000000000000
    or p_minimum_cents is null or p_minimum_cents not between 0 and p_statement_cents
    or paid_amount not between greatest(1, p_minimum_cents) and p_statement_cents
    or (p_plan_id is null) <> (p_plan_revision is null)
  then raise exception 'Review the statement dates, amounts, and payment account.' using errcode = '22023'; end if;

  if p_plan_id is not null then
    select plan.account_id into old_funding from public.recurring_bill_plans plan
    where plan.id = p_plan_id and plan.user_id = actor and plan.household_id = p_household_id and plan.card_account_id = p_card_id
      and plan.updated_at = p_plan_revision;
    if not found then raise exception '%', stale using errcode = '40001'; end if;
  end if;

  -- Lock account visibility and currency before checking the links and locking
  -- the schedule. Use the same order for initial writes and corrections.
  perform 1 from public.accounts a
  where a.household_id = p_household_id and a.id in (p_card_id, p_payment_id, old_funding)
    and a.id in (select public.current_visible_account_ids())
  order by a.id for share;
  if not public.card_statement_accounts_available(p_household_id, p_card_id, p_payment_id, p_currency)
     or (old_funding is not null and not public.card_statement_accounts_available(p_household_id, p_card_id, old_funding, p_currency))
  then raise exception 'The card or same-currency payment account is unavailable.' using errcode = '40001'; end if;
  select left(btrim(a.name), 102) || ' statement payment' into plan_name from public.accounts a where a.id = p_card_id;

  if p_plan_id is null then
    insert into public.recurring_bill_plans(
      household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date,
      card_account_id, statement_date, statement_amount_cents, statement_minimum_cents, statement_planned_cents
    )
    values (p_household_id, actor, p_payment_id, plan_name, paid_amount, p_currency, 'once', p_due_date,
      p_card_id, p_statement_date, p_statement_cents, p_minimum_cents, p_planned_cents)
    on conflict (user_id, household_id, card_account_id, statement_date) where card_account_id is not null do nothing
    returning id into saved_id;
    if found then return saved_id; end if;

    -- An identical retry returns the same schedule. It never resets a status,
    -- moves a date, or replaces a statement with different reviewed terms.
    select * into existing from public.recurring_bill_plans plan
    where plan.household_id = p_household_id and plan.user_id = actor
      and plan.card_account_id = p_card_id and plan.statement_date = p_statement_date
    for update;
    select coalesce(o.moved_date, existing.anchor_date) into due
      from public.recurring_bill_occurrences o where o.bill_id = existing.id and o.nominal_date = existing.anchor_date;
    if not found then due := existing.anchor_date; end if;
    if existing.id is not null
      and (existing.account_id, existing.currency, existing.statement_amount_cents, existing.statement_minimum_cents,
        existing.statement_planned_cents, due) is not distinct from
          (p_payment_id, p_currency, p_statement_cents, p_minimum_cents, p_planned_cents, p_due_date)
    then return existing.id; end if;
    raise exception 'A plan already exists for this statement date. Open it to make changes.' using errcode = '23505';
  end if;

  select * into existing from public.recurring_bill_plans plan
  where plan.id = p_plan_id and plan.user_id = actor and plan.household_id = p_household_id
    and plan.card_account_id = p_card_id and plan.updated_at = p_plan_revision
  for update;
  if not found then raise exception '%', stale using errcode = '40001'; end if;

  update public.recurring_bill_plans set account_id = p_payment_id, name = plan_name,
    amount_cents = paid_amount, statement_date = p_statement_date, statement_amount_cents = p_statement_cents,
    statement_minimum_cents = p_minimum_cents, statement_planned_cents = p_planned_cents
  where id = existing.id;
  if p_due_date <> existing.anchor_date or exists (
    select 1 from public.recurring_bill_occurrences o where o.bill_id = existing.id and o.nominal_date = existing.anchor_date
  ) then
    insert into public.recurring_bill_occurrences as occurrence (bill_id, nominal_date, moved_date)
    values (existing.id, existing.anchor_date, nullif(p_due_date, existing.anchor_date))
    on conflict (bill_id, nominal_date) do update set moved_date = excluded.moved_date
    where occurrence.moved_date is distinct from excluded.moved_date;
  end if;
  return existing.id;
end;
$$;

-- Only exact, posted transfers with reciprocal links can settle a statement
-- automatically, and both the statement and payment must have one candidate.
create function public.read_card_statement_payment_matches(p_household_id uuid)
returns table (bill_id uuid, plan_revision timestamptz, occurrence_revision timestamptz, payment_id uuid, payment_date date)
language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select p.id, p.updated_at, o.updated_at as occurrence_at, debit.id as debit_id, debit.date,
      count(*) over (partition by p.id) as statement_choices,
      count(*) over (partition by debit.id) as payment_choices
    from public.recurring_bill_plans p
    join public.profiles profile on profile.id = p.user_id and profile.household_id = p.household_id
    join public.households h on h.id = p.household_id
    left join public.recurring_bill_occurrences o on o.bill_id = p.id and o.nominal_date = p.anchor_date
    join public.transactions debit on debit.household_id = p.household_id and debit.account_id = p.account_id
      and debit.amount_cents = -p.amount_cents and upper(btrim(debit.currency)) = p.currency
    join public.transactions credit on credit.id = debit.transfer_pair_id and credit.transfer_pair_id = debit.id
      and credit.household_id = p.household_id and credit.account_id = p.card_account_id
      and credit.amount_cents = p.amount_cents and upper(btrim(credit.currency)) = p.currency
    where p.household_id = p_household_id and p.user_id = (select auth.uid())
      and (select public.financial_mfa_authorized()) and p.card_account_id is not null
      and coalesce(o.status, 'expected') <> 'skipped'
      and not (debit.id = any(coalesce(o.ignored_payment_ids, '{}'::uuid[])))
      and debit.date between p.statement_date and least(coalesce(o.moved_date, p.anchor_date) + 7, (now() at time zone h.timezone)::date)
      and credit.date between p.statement_date and least(coalesce(o.moved_date, p.anchor_date) + 7, (now() at time zone h.timezone)::date)
      and debit.deleted_at is null and credit.deleted_at is null and debit.parent_id is null and credit.parent_id is null
      and not debit.is_hidden and not credit.is_hidden and not debit.is_pending and not credit.is_pending
      and not debit.has_splits and not credit.has_splits
  )
  select c.id, c.updated_at, c.occurrence_at, c.debit_id, c.date
  from candidates c where c.statement_choices = 1 and c.payment_choices = 1
  order by c.id;
$$;

revoke all on function public.guard_card_statement_plan_changes(), public.guard_card_statement_occurrence()
  from public, anon, authenticated;
revoke all on function public.card_statement_accounts_available(uuid, uuid, uuid, text),
  public.save_reviewed_card_statement(uuid, uuid, uuid, text, date, date, bigint, bigint, bigint, uuid, timestamptz),
  public.read_card_statement_payment_matches(uuid) from public, anon, authenticated;
grant execute on function public.card_statement_accounts_available(uuid, uuid, uuid, text),
  public.save_reviewed_card_statement(uuid, uuid, uuid, text, date, date, bigint, bigint, bigint, uuid, timestamptz),
  public.read_card_statement_payment_matches(uuid) to authenticated;

-- Recheck posted statement payments immediately before confirming reminders.
create or replace function public.confirm_bill_reminder_candidates(p_candidates jsonb)
returns table (plan_id uuid, nominal_date date, due_date date)
language sql stable security invoker set search_path = '' as $$
  with proposed as materialized (
    select * from jsonb_to_recordset(p_candidates) candidate(
      plan_id uuid, nominal_date date, due_date date, plan_revision timestamptz, occurrence_revision timestamptz
    )
  ), statement_households as (
    select distinct plan.household_id
    from proposed candidate join public.recurring_bill_plans plan on plan.id = candidate.plan_id
    where plan.card_account_id is not null
  ), settled as materialized (
    select payment.bill_id from statement_households household
    cross join lateral public.read_card_statement_payment_matches(household.household_id) payment
  )
  select distinct candidate.plan_id, candidate.nominal_date, candidate.due_date
    from proposed candidate
    join public.recurring_bill_plans plan on plan.id = candidate.plan_id
    join public.profiles profile on profile.id = plan.user_id and profile.household_id = plan.household_id
    left join public.recurring_bill_occurrences occurrence on occurrence.bill_id = plan.id
      and occurrence.nominal_date = candidate.nominal_date
   where profile.id = (select auth.uid()) and (select public.financial_mfa_authorized())
     and plan.updated_at = candidate.plan_revision and plan.state = 'tracked'
     and (plan.account_id is null or exists (
       select 1 from public.accounts account
       where account.id = plan.account_id and account.household_id = plan.household_id
         and account.deleted_at is null and not account.is_hidden and account.merged_into_account_id is null
     ))
     and (plan.card_account_id is null or (
       candidate.nominal_date = plan.anchor_date and not exists (select 1 from settled where bill_id = plan.id)
     ))
     and occurrence.updated_at is not distinct from candidate.occurrence_revision
     and coalesce(occurrence.status, 'expected') = 'expected'
     and coalesce(occurrence.moved_date, candidate.nominal_date) = candidate.due_date
     and (plan.cancellation_effective_date is null or candidate.due_date < plan.cancellation_effective_date)
     and exists (select 1 from public.notification_preferences preference
       where preference.user_id = profile.id and preference.notification_kind = 'bill-due' and preference.in_app_enabled);
$$;
