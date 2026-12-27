-- A removed account or the source of a completed merge is no longer
-- available to the Family. Keep counting these records in the deletion
-- preview, but apply the shared-history hold to live accounts only. Hidden
-- accounts still count as shared, including those linked to an owned Item.
create or replace function public.account_deletion_scope(p_user_id uuid)
returns table (
  household_id uuid, outcome text, blocked_reason text, private_accounts integer, item_ids uuid[]
)
language plpgsql
stable
set search_path = ''
as $$
declare
  related_households uuid[];
  other_members integer;
begin
  select profile.household_id into household_id from public.profiles profile where profile.id = p_user_id;

  -- A previous implementation could remove the profile and membership before
  -- Auth rejected deletion. Recover only when the remaining rows point to one
  -- household, and apply the same shared-history rules.
  select array(select related.id from (
    select member.household_id as id from public.household_members member where member.user_id = p_user_id
    union select account.household_id from public.accounts account where account.owner_user_id = p_user_id
    union select item.household_id from public.plaid_items item where item.owner_user_id = p_user_id
  ) related) into related_households;

  if household_id is null and cardinality(related_households) = 1 then
    household_id := related_households[1];
  end if;

  private_accounts := 0;
  item_ids := '{}';
  if cardinality(related_households) > 1 or exists (
    select 1 from unnest(related_households) related where related is distinct from household_id
  ) then
    blocked_reason := 'inconsistent-ownership';
    return next;
    return;
  end if;

  select count(*) into other_members
  from public.household_members member
  where member.household_id = account_deletion_scope.household_id and member.user_id <> p_user_id;

  outcome := case when other_members = 0 then 'household-deleted' else 'left-household' end;

  if exists (
    select 1 from public.account_deletion_requests request
    where request.household_id = account_deletion_scope.household_id and request.user_id <> p_user_id
      and request.database_completed_at is null
  ) then
    blocked_reason := 'another-deletion';
  elsif other_members = 0 and (
    exists (select 1 from public.accounts a where a.household_id = account_deletion_scope.household_id and a.owner_user_id <> p_user_id)
    or exists (select 1 from public.plaid_items i where i.household_id = account_deletion_scope.household_id and i.owner_user_id <> p_user_id)
    or exists (select 1 from public.savings_goals g where g.household_id = account_deletion_scope.household_id and g.owner_user_id <> p_user_id)
    or exists (select 1 from public.recurring_bill_plans b where b.household_id = account_deletion_scope.household_id and b.user_id <> p_user_id)
    or exists (select 1 from public.saved_reports r where r.household_id = account_deletion_scope.household_id and r.owner_user_id <> p_user_id)
    or exists (select 1 from public.profiles p where p.household_id = account_deletion_scope.household_id and p.id <> p_user_id)
  ) then
    blocked_reason := 'inconsistent-ownership';
  elsif exists (
    -- A legacy cross-owner merge without a removal date would reappear
    -- when its destination's foreign key is cleared. Require repair first.
    select 1 from public.accounts source
    join public.accounts target on target.id = source.merged_into_account_id
    where target.owner_user_id = p_user_id and source.deleted_at is null
      and (source.owner_user_id is distinct from p_user_id or source.household_id <> target.household_id)
  ) then
    blocked_reason := 'inconsistent-ownership';
  elsif other_members > 0 and not exists (
    select 1 from public.household_members member
    where member.household_id = account_deletion_scope.household_id
      and member.user_id <> p_user_id and member.role = 'owner'
  ) then
    blocked_reason := 'last-owner';
  elsif other_members > 0 and exists (
    select 1 from public.accounts account
    where account.household_id = account_deletion_scope.household_id and account.visibility = 'family'
      and account.deleted_at is null and account.merged_into_account_id is null
      and (account.owner_user_id = p_user_id or exists (
        select 1 from public.plaid_items item
        where item.id = account.plaid_item_id and item.owner_user_id = p_user_id
      ))
  ) then
    blocked_reason := 'shared-owned-history';
  end if;

  select count(*) into private_accounts
  from public.accounts account
  where account.household_id = account_deletion_scope.household_id
    and (account.owner_user_id = p_user_id or other_members = 0);

  select array(select item.id
    from public.plaid_items item
    where item.household_id = account_deletion_scope.household_id
      and (item.owner_user_id = p_user_id or other_members = 0)
    order by item.id) into item_ids;

  return next;
end;
$$;

-- A paused manual subscription must retain its cancellation cutoff. It
-- cannot carry a merchant reference from an account it no longer uses.
alter table public.recurring_bill_plans
  drop constraint recurring_bill_subscription_cancellation_scope,
  add constraint recurring_bill_subscription_cancellation_scope check (
    cancellation_effective_date is null or state = 'tracked' or (
      state = 'hidden' and account_id is null and cancellation_payee_key is null
      and source_payment_id is null and card_account_id is null
    )
  );

-- Someone else may have entered a private schedule while this account
-- was shared. A manual schedule uses the account only for matching.
-- Preserve the reader's own terms, dates and decisions, with matching and
-- reminders paused until the reader explicitly restores it from Hidden.
-- Statement and payment-derived records remain bound to their source.
create function public.preserve_manual_bills_before_sign_in_removal()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  bill record;
  candidate text;
  suffix text;
  collision integer;
  failed_index text;
begin
  if not exists (
    select 1 from public.account_deletion_requests request
    where request.user_id = old.owner_user_id and request.household_id = old.household_id
      and request.outcome = 'left-household' and request.database_completed_at is null
  ) then return old; end if;

  for bill in
    select b.id, b.name from public.recurring_bill_plans b
    where b.household_id = old.household_id and b.account_id = old.id
      and b.user_id <> old.owner_user_id and b.card_account_id is null
      and b.source_payment_id is null and cardinality(b.evidence_ids) = 0
    order by b.id for update
  loop
    -- The old matches are private to the withdrawn account. No bank
    -- identifier should reappear when an owner opens the saved schedule.
    update public.recurring_bill_occurrences
    set ignored_payment_ids = '{}'
    where bill_id = bill.id and cardinality(ignored_payment_ids) > 0;

    candidate := bill.name;
    collision := 0;
    loop
      begin
        update public.recurring_bill_plans
        set account_id = null, state = 'hidden', name = candidate, cancellation_payee_key = null
        where id = bill.id;
        exit;
      exception when unique_violation then
        get stacked diagnostics failed_index = constraint_name;
        if failed_index <> 'recurring_bill_plans_unique_manual' then raise; end if;
        -- Two accounts can have identical manual schedules. Keep both
        -- histories and leave the existing unlinked plan untouched.
        collision := collision + 1;
        suffix := ' · Unlinked ' || collision;
        candidate := left(btrim(bill.name), 120 - length(suffix)) || suffix;
      end;
    end loop;
  end loop;
  return old;
end;
$$;

revoke all on function public.preserve_manual_bills_before_sign_in_removal(),
  public.account_deletion_scope(uuid) from public, anon, authenticated, service_role;

create trigger preserve_manual_bills_before_sign_in_removal
before delete on public.accounts for each row
execute function public.preserve_manual_bills_before_sign_in_removal();

create or replace function public.record_manual_subscription_price()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  effective_from date;
begin
  if tg_op = 'INSERT' then
    new.subscription_price_history := '[]';
    return new;
  end if;

  if new.classification <> 'subscription' or new.source_payment_id is not null or new.card_account_id is not null
    or (new.user_id, new.household_id, new.currency, new.cadence, new.anchor_date,
        coalesce(new.month_anchor_day, extract(day from new.anchor_date)::smallint), new.classification,
        new.source_payment_id, new.card_account_id)
    is distinct from
       (old.user_id, old.household_id, old.currency, old.cadence, old.anchor_date,
        coalesce(old.month_anchor_day, extract(day from old.anchor_date)::smallint), old.classification,
        old.source_payment_id, old.card_account_id) then
    new.subscription_price_history := '[]';
    return new;
  end if;

  -- The account-deletion trigger can detach the schedule and rename it to
  -- avoid a collision. The price history contains dates and amounts only.
  if old.account_id is not null and new.account_id is null and new.state = 'hidden'
    and new.cancellation_payee_key is null and new.amount_cents = old.amount_cents
    and current_user not in ('anon', 'authenticated', 'service_role') and pg_trigger_depth() > 1 then
    if exists (
      select 1 from public.accounts account
      join public.account_deletion_requests request
        on request.household_id = account.household_id and request.user_id = account.owner_user_id
      where account.id = old.account_id and account.household_id = old.household_id
        and account.owner_user_id <> old.user_id
        and request.outcome = 'left-household' and request.database_completed_at is null
    ) then
      new.subscription_price_history := old.subscription_price_history;
      return new;
    end if;
  end if;

  -- An unlinked schedule can carry earlier prices only when the system has
  -- detached it. Retain those prices on restore and reset them on relink.
  if new.account_id is distinct from old.account_id
    or public.recurring_bill_normalized_payee(new.name) <> public.recurring_bill_normalized_payee(old.name)
    or (new.account_id is null and old.subscription_price_history = '[]'::jsonb) then
    new.subscription_price_history := '[]';
    return new;
  end if;

  -- The reviewed RPC can supply a nominal boundary from its validated charge.
  -- Clients can edit the amount directly but cannot write price history.
  if current_user not in ('anon', 'authenticated', 'service_role') then
    effective_from := (new.subscription_price_history ->> 'reviewed_effective_from')::date;
  end if;
  new.subscription_price_history := old.subscription_price_history;
  if new.amount_cents = old.amount_cents then return new; end if;
  if effective_from is null then
    select (statement_timestamp() at time zone household.timezone)::date
      into effective_from from public.households household where household.id = old.household_id;
  end if;

  if effective_from > coalesce((old.subscription_price_history -> -1 ->> 'before')::date, old.anchor_date) then
    new.subscription_price_history := old.subscription_price_history ||
      jsonb_build_array(jsonb_build_object('before', effective_from, 'amount_cents', old.amount_cents));
  end if;
  return new;
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261222152000', revision = null
    where singleton and contract = '20261222151000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
