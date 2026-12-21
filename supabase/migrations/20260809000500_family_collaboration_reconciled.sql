-- P6.2-P6.4: populated-family migration, safe separation, ownership
-- attribution, review assignment, activity history, and shared budgets.
--
-- This is the append-only reconciliation migration for development projects
-- whose 20260809000200 history row predates the collaboration schema. It is
-- intentionally kept as a complete forward migration so the schema is
-- reproducible from migration history without rewriting an applied file.
--
-- Every operation that changes membership or moves financial rows is a single
-- server-side transaction. Client code receives previews and decisions, never
-- Plaid credentials or an opportunity to update household ids directly.

-- ------------------------------------------------------ shared collaboration

alter table public.transactions
  add column if not exists review_assignee_user_id uuid references auth.users (id) on delete set null;

alter table public.budget_category_plans
  add column if not exists created_by_user_id uuid references auth.users (id) on delete set null;

update public.budget_category_plans as plan
   set created_by_user_id = member.user_id
  from public.household_members as member
 where member.household_id = plan.household_id
   and member.role = 'owner'
   and plan.created_by_user_id is null;

create index if not exists transactions_review_assignee_idx
  on public.transactions (review_assignee_user_id)
  where review_assignee_user_id is not null;

create table if not exists public.family_activity_events (
  id                 uuid primary key default gen_random_uuid(),
  household_id       uuid not null references public.households (id) on delete cascade,
  actor_user_id      uuid references auth.users (id) on delete set null,
  event_type         text not null,
  subject_user_id     uuid references auth.users (id) on delete set null,
  account_id         uuid references public.accounts (id) on delete set null,
  transaction_id      uuid references public.transactions (id) on delete set null,
  visibility          text not null default 'family'
    check (visibility in ('family', 'private')),
  metadata            jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now()
);

create index if not exists family_activity_household_created_idx
  on public.family_activity_events (household_id, created_at desc);

create index if not exists family_activity_actor_idx
  on public.family_activity_events (actor_user_id, created_at desc);

alter table public.family_activity_events enable row level security;

drop policy if exists family_activity_read on public.family_activity_events;
create policy family_activity_read on public.family_activity_events
  for select to authenticated
  using (
    household_id in (select public.current_household_ids())
    and (
      visibility = 'family'
      or actor_user_id = (select auth.uid())
    )
  );

revoke all on public.family_activity_events from anon, authenticated;
grant select on public.family_activity_events to authenticated;

create table if not exists public.budget_plan_contributions (
  id             uuid primary key default gen_random_uuid(),
  household_id   uuid not null references public.households (id) on delete cascade,
  plan_id        uuid not null references public.budget_category_plans (id) on delete cascade,
  user_id        uuid not null references auth.users (id) on delete cascade,
  amount_cents   bigint not null check (amount_cents >= 0),
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (plan_id, user_id)
);

create index if not exists budget_plan_contributions_household_idx
  on public.budget_plan_contributions (household_id, plan_id);

drop trigger if exists budget_plan_contributions_updated_at on public.budget_plan_contributions;
create trigger budget_plan_contributions_updated_at
before update on public.budget_plan_contributions
for each row execute function public.set_updated_at();

alter table public.budget_plan_contributions enable row level security;

drop policy if exists budget_plan_contributions_rw on public.budget_plan_contributions;
create policy budget_plan_contributions_rw on public.budget_plan_contributions
  for all to authenticated
  using (household_id in (select public.current_household_ids()))
  with check (
    household_id in (select public.current_household_ids())
    and user_id = (select auth.uid())
  );

grant select, insert, update, delete on public.budget_plan_contributions to authenticated;

-- The existing trigger is intentionally conservative for direct table writes.
-- The server-side separation operation sets this transaction-local marker
-- before an explicit stewardship transfer.
create or replace function public.set_account_sharing_defaults()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  fallback_owner uuid;
  caller uuid := auth.uid();
  item_owner uuid;
  explicit_transfer boolean := current_setting('app.family_transfer', true) = 'on';
begin
  if new.owner_user_id is null then
    select member.user_id
      into fallback_owner
      from public.household_members as member
     where member.household_id = new.household_id
       and member.role = 'owner'
     order by member.created_at, member.user_id
     limit 1;

    new.owner_user_id := coalesce(caller, fallback_owner);
  end if;

  if new.owner_user_id is null then
    raise exception 'An account owner is required';
  end if;

  if new.plaid_item_id is not null then
    select item.owner_user_id
      into item_owner
      from public.plaid_items as item
     where item.id = new.plaid_item_id;

    if item_owner is not null and item_owner <> new.owner_user_id then
      raise exception 'A linked account must belong to its connection owner';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    if new.owner_user_id is distinct from old.owner_user_id
       and caller is not null
       and not explicit_transfer then
      raise exception 'Account ownership changes require an explicit transfer';
    end if;

    if new.visibility is distinct from old.visibility
       and caller is distinct from old.owner_user_id then
      raise exception 'Only the account owner can change its visibility';
    end if;
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------- activity logging

create or replace function public.write_family_activity(
  p_household_id uuid,
  p_event_type text,
  p_subject_user_id uuid default null,
  p_account_id uuid default null,
  p_transaction_id uuid default null,
  p_visibility text default 'family',
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Cascading household deletion fires the membership trigger after the
  -- parent row is gone. There is no surviving family activity to retain in
  -- that case, and inserting it would violate the household foreign key.
  if not exists (select 1 from public.households where id = p_household_id) then
    return;
  end if;
  insert into public.family_activity_events (
    household_id,
    actor_user_id,
    event_type,
    subject_user_id,
    account_id,
    transaction_id,
    visibility,
    metadata
  )
  values (
    p_household_id,
    auth.uid(),
    p_event_type,
    p_subject_user_id,
    p_account_id,
    p_transaction_id,
    case when p_visibility in ('family', 'private') then p_visibility else 'family' end,
    coalesce(p_metadata, '{}'::jsonb)
  );
end;
$$;

revoke all on function public.write_family_activity(uuid, text, uuid, uuid, uuid, text, jsonb) from public;

create or replace function public.audit_family_membership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    perform public.write_family_activity(
      new.household_id,
      'member_joined',
      new.user_id,
      null,
      null,
      'family',
      jsonb_build_object('role', new.role)
    );
    return new;
  end if;

  if tg_op = 'DELETE' then
    perform public.write_family_activity(
      old.household_id,
      'member_left',
      old.user_id,
      null,
      null,
      'family',
      jsonb_build_object('role', old.role)
    );
    return old;
  end if;

  if old.role is distinct from new.role then
    perform public.write_family_activity(
      new.household_id,
      'member_role_changed',
      new.user_id,
      null,
      null,
      'family',
      jsonb_build_object('from', old.role, 'to', new.role)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists family_membership_activity on public.household_members;
create trigger family_membership_activity
after insert or update of role or delete on public.household_members
for each row execute function public.audit_family_membership();

create or replace function public.audit_family_account_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.visibility is distinct from new.visibility then
    perform public.write_family_activity(
      new.household_id,
      'account_visibility_changed',
      null,
      new.id,
      null,
      case when new.visibility = 'family' then 'family' else 'private' end,
      jsonb_build_object('from', old.visibility, 'to', new.visibility)
    );
  end if;

  if old.owner_user_id is distinct from new.owner_user_id then
    perform public.write_family_activity(
      new.household_id,
      'account_stewardship_changed',
      null,
      new.id,
      null,
      new.visibility,
      jsonb_build_object('from_user_id', old.owner_user_id, 'to_user_id', new.owner_user_id)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists family_account_activity on public.accounts;
create trigger family_account_activity
after update of owner_user_id, visibility on public.accounts
for each row execute function public.audit_family_account_change();

create or replace function public.audit_family_review_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  account_visibility text;
begin
  if old.needs_review is not distinct from new.needs_review
     and old.review_assignee_user_id is not distinct from new.review_assignee_user_id then
    return new;
  end if;

  select account.visibility
    into account_visibility
    from public.accounts as account
   where account.id = new.account_id;

  perform public.write_family_activity(
    new.household_id,
    'transaction_review_changed',
    new.review_assignee_user_id,
    case when account_visibility = 'family' then new.account_id else null end,
    new.id,
    coalesce(account_visibility, 'private'),
    jsonb_build_object(
      'needs_review', new.needs_review,
      'assigned_to', new.review_assignee_user_id
    )
  );
  return new;
end;
$$;

drop trigger if exists family_review_activity on public.transactions;
create trigger family_review_activity
after update of needs_review, review_assignee_user_id on public.transactions
for each row execute function public.audit_family_review_change();

create or replace function public.audit_family_budget_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.write_family_activity(
    coalesce(new.household_id, old.household_id),
    case when tg_op = 'INSERT' then 'budget_plan_created'
         when tg_op = 'DELETE' then 'budget_plan_deleted'
         else 'budget_plan_changed' end,
    null,
    null,
    null,
    'family',
    jsonb_build_object(
      'plan_id', coalesce(new.id, old.id),
      'category_id', coalesce(new.category_id, old.category_id),
      'month', coalesce(new.month, old.month),
      'planned_cents', coalesce(new.planned_cents, old.planned_cents)
    )
  );
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists family_budget_activity on public.budget_category_plans;
create trigger family_budget_activity
after insert or update or delete on public.budget_category_plans
for each row execute function public.audit_family_budget_change();

-- ------------------------------------------------------- ownership and views

create or replace function public.get_family_accounts()
returns table (
  id                   uuid,
  name                 text,
  mask                 text,
  type                 public.account_type,
  current_balance_cents bigint,
  visibility           text,
  owner_user_id        uuid,
  owner_email          text,
  owner_display_name   text,
  plaid_item_id        uuid,
  institution_name     text,
  is_manual            boolean
)
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    account.id,
    account.name,
    account.mask,
    account.type,
    account.current_balance_cents,
    account.visibility,
    account.owner_user_id,
    auth_user.email,
    profile.display_name,
    account.plaid_item_id,
    item.institution_name,
    account.is_manual
  from public.accounts as account
  join auth.users as auth_user on auth_user.id = account.owner_user_id
  left join public.profiles as profile on profile.id = account.owner_user_id
  left join public.plaid_items as item on item.id = account.plaid_item_id
  where account.household_id in (select public.current_household_ids())
    and account.deleted_at is null
    and (
      account.visibility = 'family'
      or account.owner_user_id = (select auth.uid())
    )
  order by account.visibility desc, account.name, account.id;
$$;

revoke all on function public.get_family_accounts() from public;
grant execute on function public.get_family_accounts() to authenticated;

create or replace function public.family_enable_sharing(p_mode text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  caller uuid := auth.uid();
  target_household uuid;
  changed integer := 0;
begin
  if p_mode not in ('share_all', 'choose_one_by_one') then
    raise exception 'Choose how to share your current accounts' using errcode = '22023';
  end if;

  select profile.household_id
    into target_household
    from public.profiles as profile
    join public.household_members as member
      on member.household_id = profile.household_id
     and member.user_id = profile.id
   where profile.id = caller
     and member.role = 'owner';

  if target_household is null then
    raise exception 'Only family owners can change sharing setup' using errcode = '42501';
  end if;

  if p_mode = 'share_all' then
    update public.accounts
       set visibility = 'family'
     where household_id = target_household
       and owner_user_id = caller
       and deleted_at is null
       and visibility <> 'family';
    get diagnostics changed = row_count;
  end if;

  perform public.write_family_activity(
    target_household,
    'family_sharing_setup',
    caller,
    null,
    null,
    'family',
    jsonb_build_object('mode', p_mode, 'accounts_changed', changed)
  );
  return changed;
end;
$$;

revoke all on function public.family_enable_sharing(text) from public;
grant execute on function public.family_enable_sharing(text) to authenticated;

create or replace function public.assign_transaction_review(
  p_transaction_id uuid,
  p_assignee_user_id uuid
)
returns public.transactions
language plpgsql
security definer
set search_path = public
as $$
declare
  caller uuid := auth.uid();
  transaction_row public.transactions%rowtype;
  account_visibility text;
  target_household uuid;
  result public.transactions;
begin
  select transaction.*
    into transaction_row
    from public.transactions as transaction
    join public.accounts as account on account.id = transaction.account_id
   where transaction.id = p_transaction_id
     and transaction.deleted_at is null
     and transaction.household_id in (select public.current_household_ids())
     and (
       account.visibility = 'family'
       or account.owner_user_id = caller
     )
   for update;

  if transaction_row.id is null then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  select account.visibility
    into account_visibility
    from public.accounts as account
   where account.id = transaction_row.account_id;

  if p_assignee_user_id is not null then
    select member.household_id
      into target_household
      from public.household_members as member
     where member.user_id = p_assignee_user_id
       and member.household_id = transaction_row.household_id;

    if target_household is null then
      raise exception 'Review assignee is not in this family' using errcode = '42501';
    end if;

    if account_visibility = 'private' and p_assignee_user_id <> caller then
      raise exception 'Private transactions can only be assigned to their owner'
        using errcode = '42501';
    end if;
  end if;

  update public.transactions
     set review_assignee_user_id = p_assignee_user_id
   where id = transaction_row.id
  returning * into result;

  return result;
end;
$$;

revoke all on function public.assign_transaction_review(uuid, uuid) from public;
grant execute on function public.assign_transaction_review(uuid, uuid) to authenticated;

create or replace function public.get_family_activity(p_limit integer default 50)
returns table (
  id                 uuid,
  event_type         text,
  actor_user_id      uuid,
  actor_email        text,
  actor_display_name text,
  subject_user_id    uuid,
  account_id         uuid,
  transaction_id     uuid,
  visibility         text,
  metadata           jsonb,
  created_at         timestamptz
)
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    event.id,
    event.event_type,
    event.actor_user_id,
    actor.email,
    actor_profile.display_name,
    event.subject_user_id,
    event.account_id,
    event.transaction_id,
    event.visibility,
    event.metadata,
    event.created_at
  from public.family_activity_events as event
  left join auth.users as actor on actor.id = event.actor_user_id
  left join public.profiles as actor_profile on actor_profile.id = event.actor_user_id
  where event.household_id in (select public.current_household_ids())
    and (
      event.visibility = 'family'
      or event.actor_user_id = (select auth.uid())
    )
  order by event.created_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;

revoke all on function public.get_family_activity(integer) from public;
grant execute on function public.get_family_activity(integer) to authenticated;

-- ------------------------------------------------------ budget collaboration

create or replace function public.record_budget_contribution(
  p_plan_id uuid,
  p_amount_cents bigint,
  p_note text default null
)
returns public.budget_plan_contributions
language plpgsql
security definer
set search_path = public
as $$
declare
  caller uuid := auth.uid();
  plan public.budget_category_plans;
  result public.budget_plan_contributions;
begin
  if p_amount_cents is null or p_amount_cents < 0 then
    raise exception 'Contribution must be a non-negative amount' using errcode = '22023';
  end if;

  select * into plan
    from public.budget_category_plans
   where id = p_plan_id
     and household_id in (select public.current_household_ids());

  if plan.id is null then
    raise exception 'Budget plan not found' using errcode = 'P0002';
  end if;

  insert into public.budget_plan_contributions (
    household_id, plan_id, user_id, amount_cents, note
  )
  values (
    plan.household_id, plan.id, caller, p_amount_cents, nullif(btrim(p_note), '')
  )
  on conflict (plan_id, user_id) do update
    set amount_cents = excluded.amount_cents,
        note = excluded.note,
        updated_at = now()
  returning * into result;

  perform public.write_family_activity(
    plan.household_id,
    'budget_contribution_changed',
    caller,
    null,
    null,
    'family',
    jsonb_build_object('plan_id', plan.id, 'amount_cents', p_amount_cents)
  );
  return result;
end;
$$;

create or replace function public.get_budget_contributions(p_month date)
returns table (
  plan_id          uuid,
  category_id      uuid,
  user_id          uuid,
  email            text,
  display_name     text,
  amount_cents     bigint,
  note             text
)
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    contribution.plan_id,
    plan.category_id,
    contribution.user_id,
    auth_user.email,
    profile.display_name,
    contribution.amount_cents,
    contribution.note
  from public.budget_plan_contributions as contribution
  join public.budget_category_plans as plan on plan.id = contribution.plan_id
  join auth.users as auth_user on auth_user.id = contribution.user_id
  left join public.profiles as profile on profile.id = contribution.user_id
  where contribution.household_id in (select public.current_household_ids())
    and plan.month = date_trunc('month', p_month)::date
  order by contribution.plan_id, auth_user.email;
$$;

revoke all on function public.record_budget_contribution(uuid, bigint, text) from public;
grant execute on function public.record_budget_contribution(uuid, bigint, text) to authenticated;
revoke all on function public.get_budget_contributions(date) from public;
grant execute on function public.get_budget_contributions(date) to authenticated;

-- ------------------------------------------------------- migration preview

create or replace function public.family_migration_preview(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller uuid := auth.uid();
  caller_email text;
  invitation public.family_invitations;
  source_household uuid;
  source_member_count integer;
  source_account_count integer;
  source_accounts jsonb;
  target_accounts jsonb;
  duplicate_candidates jsonb;
  source_transactions integer;
  source_categories integer;
  source_rules integer;
  source_plans integer;
  source_properties integer;
  category_conflicts integer;
  rule_conflicts integer;
  plan_conflicts integer;
begin
  if caller is null then
    raise exception 'You must be signed in to preview a family migration' using errcode = '28000';
  end if;

  select email into caller_email from auth.users where id = caller;
  select * into invitation
    from public.family_invitations
   where token_hash = encode(sha256(convert_to(btrim(coalesce(p_token, '')), 'utf8')), 'hex');

  if invitation.id is null
     or invitation.accepted_at is not null
     or invitation.revoked_at is not null
     or invitation.expires_at <= now() then
    raise exception 'Invitation is invalid or expired' using errcode = '22023';
  end if;

  if lower(invitation.email) <> lower(coalesce(caller_email, '')) then
    raise exception 'This invitation was sent to a different email address'
      using errcode = '42501';
  end if;

  select profile.household_id into source_household
    from public.profiles as profile
   where profile.id = caller;

  if source_household is null or source_household = invitation.household_id then
    raise exception 'You are already in this family' using errcode = '23505';
  end if;

  select count(*)::integer into source_member_count
    from public.household_members
   where household_id = source_household;

  select count(*)::integer into source_account_count
    from public.accounts
   where household_id = source_household and deleted_at is null;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', account.id,
      'name', account.name,
      'institution', item.institution_name,
      'type', account.type,
      'mask', account.mask,
      'currency', account.currency,
      'balanceCents', account.current_balance_cents,
      'visibility', account.visibility,
      'ownerUserId', account.owner_user_id,
      'isManual', account.is_manual
    ) order by account.name, account.id), '[]'::jsonb)
    into source_accounts
    from public.accounts as account
    left join public.plaid_items as item on item.id = account.plaid_item_id
   where account.household_id = source_household
     and account.owner_user_id = caller
     and account.deleted_at is null;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', account.id,
      'name', account.name,
      'institution', item.institution_name,
      'type', account.type,
      'mask', account.mask,
      'currency', account.currency,
      'balanceCents', account.current_balance_cents,
      'visibility', account.visibility,
      'ownerUserId', account.owner_user_id
    ) order by account.name, account.id), '[]'::jsonb)
    into target_accounts
    from public.accounts as account
    left join public.plaid_items as item on item.id = account.plaid_item_id
   where account.household_id = invitation.household_id
     and account.visibility = 'family'
     and account.deleted_at is null;

  select coalesce(jsonb_agg(jsonb_build_object(
      'sourceAccountId', source_account.id,
      'sourceName', source_account.name,
      'targetAccountId', target_account.id,
      'targetName', target_account.name,
      'targetOwnerUserId', target_account.owner_user_id,
      'confidence', 'high',
      'reason', 'Same account type, currency, last four digits, and institution'
    )), '[]'::jsonb)
    into duplicate_candidates
    from public.accounts as source_account
    join public.accounts as target_account
      on target_account.household_id = invitation.household_id
     and target_account.visibility = 'family'
     and target_account.deleted_at is null
     and target_account.type = source_account.type
     and target_account.currency = source_account.currency
     and target_account.mask is not null
     and source_account.mask = target_account.mask
    left join public.plaid_items as source_item on source_item.id = source_account.plaid_item_id
    left join public.plaid_items as target_item on target_item.id = target_account.plaid_item_id
   where source_account.household_id = source_household
     and source_account.owner_user_id = caller
     and source_account.deleted_at is null
     and (
       source_item.plaid_institution_id is not null
       and source_item.plaid_institution_id = target_item.plaid_institution_id
       or source_item.plaid_institution_id is null
       and target_item.plaid_institution_id is null
       and lower(coalesce(source_item.institution_name, '')) <> ''
       and lower(source_item.institution_name) = lower(target_item.institution_name)
     );

  select count(*)::integer into source_transactions
    from public.transactions
   where household_id = source_household and deleted_at is null;
  select count(*)::integer into source_categories
    from public.categories
   where household_id = source_household;
  select count(*)::integer into source_rules
    from public.transaction_rules
   where household_id = source_household;
  select count(*)::integer into source_plans
    from public.budget_category_plans
   where household_id = source_household;
  select count(*)::integer into source_properties
    from public.property_details
   where household_id = source_household;

  select count(*)::integer into category_conflicts
    from public.categories as source_category
    join public.category_groups as source_group
      on source_group.id = source_category.group_id
   where source_category.household_id = source_household
     and exists (
       select 1
         from public.categories as target_category
         join public.category_groups as target_group
           on target_group.id = target_category.group_id
        where target_category.household_id = invitation.household_id
          and lower(target_group.name) = lower(source_group.name)
          and (
            source_category.system_key is not null
            and target_category.system_key = source_category.system_key
            or source_category.system_key is null
            and target_category.system_key is null
            and lower(target_category.name) = lower(source_category.name)
          )
     );

  select count(*)::integer into rule_conflicts
    from public.transaction_rules as source_rule
   where source_rule.household_id = source_household
     and exists (
       select 1
         from public.transaction_rules as target_rule
        where target_rule.household_id = invitation.household_id
          and target_rule.match_description_normalized = source_rule.match_description_normalized
     );

  select count(*)::integer into plan_conflicts
    from public.budget_category_plans as source_plan
   where source_plan.household_id = source_household
     and exists (
       select 1
         from public.budget_category_plans as target_plan
         join public.categories as target_category
           on target_category.id = target_plan.category_id
         join public.category_groups as target_group
           on target_group.id = target_category.group_id
         join public.categories as source_category
           on source_category.id = source_plan.category_id
         join public.category_groups as source_group
           on source_group.id = source_category.group_id
        where target_plan.household_id = invitation.household_id
          and target_plan.month = source_plan.month
          and lower(target_group.name) = lower(source_group.name)
          and (
            source_category.system_key is not null
            and target_category.system_key = source_category.system_key
            or source_category.system_key is null
            and target_category.system_key is null
            and lower(target_category.name) = lower(source_category.name)
          )
     );

  return jsonb_build_object(
    'kind', case when source_account_count = 0 then 'empty' else 'migration' end,
    'sourceHouseholdId', source_household,
    'targetHouseholdId', invitation.household_id,
    'sourceMemberCount', source_member_count,
    'source', jsonb_build_object(
      'accountCount', source_account_count,
      'accounts', source_accounts,
      'transactionCount', source_transactions,
      'categoryCount', source_categories,
      'ruleCount', source_rules,
      'planCount', source_plans,
      'propertyCount', source_properties
    ),
    'target', jsonb_build_object(
      'accounts', target_accounts
    ),
    'conflicts', jsonb_build_object(
      'categoryCount', category_conflicts,
      'ruleCount', rule_conflicts,
      'budgetPlanCount', plan_conflicts
    ),
    'duplicateCandidates', duplicate_candidates,
    'environmentMatch', (
      select source.plaid_environment = target.plaid_environment
        from public.households source
        join public.households target on target.id = invitation.household_id
       where source.id = source_household
    )
  );
end;
$$;

revoke all on function public.family_migration_preview(text) from public;
grant execute on function public.family_migration_preview(text) to authenticated;

-- ------------------------------------------------------ reference rehoming

/*
 * Move every household-scoped row from one household to another while
 * coalescing the reference tree. System categories match by system_key;
 * custom categories, merchants and tags match only by case-insensitive name
 * inside their mapped parent. This is deliberately deterministic so retrying
 * a failed client request cannot create a second category tree.
 */
create or replace function public.rehome_family_records(
  p_source_household uuid,
  p_target_household uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  source_group record;
  source_category record;
  source_merchant record;
  source_tag record;
  source_rule record;
  source_plan record;
  target_id uuid;
  target_group_id uuid;
begin
  create temp table family_group_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  create temp table family_category_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  create temp table family_merchant_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  create temp table family_tag_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  for source_group in
    select *
      from public.category_groups
     where household_id = p_source_household
     order by id
  loop
    select group_row.id
      into target_group_id
      from public.category_groups as group_row
     where group_row.household_id = p_target_household
       and lower(group_row.name) = lower(source_group.name)
     order by group_row.id
     limit 1;

    if target_group_id is null then
      update public.category_groups
         set household_id = p_target_household
       where id = source_group.id;
      target_group_id := source_group.id;
    end if;

    insert into family_group_map values (source_group.id, target_group_id);
  end loop;

  for source_category in
    select *
      from public.categories
     where household_id = p_source_household
     order by id
  loop
    select map.target_id
      into target_group_id
      from family_group_map as map
     where map.source_id = source_category.group_id;

    select category.id
      into target_id
      from public.categories as category
     where category.household_id = p_target_household
       and category.group_id = target_group_id
       and (
         source_category.system_key is not null
         and category.system_key = source_category.system_key
         or source_category.system_key is null
         and category.system_key is null
         and lower(category.name) = lower(source_category.name)
       )
     order by category.id
     limit 1;

    if target_id is null then
      update public.categories
         set household_id = p_target_household,
             group_id = target_group_id
       where id = source_category.id;
      target_id := source_category.id;
    end if;

    insert into family_category_map values (source_category.id, target_id);
  end loop;

  for source_merchant in
    select *
      from public.merchants
     where household_id = p_source_household
     order by id
  loop
    select merchant.id
      into target_id
      from public.merchants as merchant
     where merchant.household_id = p_target_household
       and lower(merchant.name) = lower(source_merchant.name)
     order by merchant.id
     limit 1;

    if target_id is null then
      update public.merchants
         set household_id = p_target_household
       where id = source_merchant.id;
      target_id := source_merchant.id;
    end if;

    insert into family_merchant_map values (source_merchant.id, target_id);
  end loop;

  for source_tag in
    select *
      from public.tags
     where household_id = p_source_household
     order by id
  loop
    select tag.id
      into target_id
      from public.tags as tag
     where tag.household_id = p_target_household
       and lower(tag.name) = lower(source_tag.name)
     order by tag.id
     limit 1;

    if target_id is null then
      update public.tags
         set household_id = p_target_household
       where id = source_tag.id;
      target_id := source_tag.id;
    end if;

    insert into family_tag_map values (source_tag.id, target_id);
  end loop;

  update public.merchants as merchant
     set default_category_id = map.target_id
    from family_category_map as map
   where merchant.default_category_id = map.source_id;

  update public.transactions as transaction
     set category_id = map.target_id
    from family_category_map as map
   where transaction.household_id = p_source_household
     and transaction.category_id = map.source_id;

  update public.transactions as transaction
     set merchant_id = map.target_id
    from family_merchant_map as map
   where transaction.household_id = p_source_household
     and transaction.merchant_id = map.source_id;

  update public.transaction_rules as rule
     set category_id = map.target_id
    from family_category_map as map
   where rule.household_id = p_source_household
     and rule.category_id = map.source_id;

  update public.transaction_rules as rule
     set merchant_id = map.target_id
    from family_merchant_map as map
   where rule.household_id = p_source_household
     and rule.merchant_id = map.source_id;

  -- A target rule wins a deterministic conflict; the source rule is removed
  -- below after its references have been normalized.
  for source_rule in
    select *
      from public.transaction_rules
     where household_id = p_source_household
     order by id
  loop
    if exists (
      select 1
        from public.transaction_rules as target_rule
       where target_rule.household_id = p_target_household
         and target_rule.match_description_normalized = source_rule.match_description_normalized
    ) then
      delete from public.transaction_rules where id = source_rule.id;
    else
      update public.transaction_rules
         set household_id = p_target_household
       where id = source_rule.id;
    end if;
  end loop;

  update public.budget_category_plans as plan
     set category_id = map.target_id
    from family_category_map as map
   where plan.household_id = p_source_household
     and plan.category_id = map.source_id;

  for source_plan in
    select *
      from public.budget_category_plans
     where household_id = p_source_household
     order by id
  loop
    if exists (
      select 1
        from public.budget_category_plans as target_plan
       where target_plan.household_id = p_target_household
         and target_plan.category_id = source_plan.category_id
         and target_plan.month = source_plan.month
    ) then
      delete from public.budget_category_plans where id = source_plan.id;
    else
      update public.budget_category_plans
         set household_id = p_target_household
       where id = source_plan.id;
    end if;
  end loop;

  -- Avoid a primary-key collision when two households used the same tag on
  -- the same transaction during a migration.
  delete from public.transaction_tags as source_tag_assignment
   using family_tag_map as map
   where source_tag_assignment.household_id = p_source_household
     and source_tag_assignment.tag_id = map.source_id
     and exists (
       select 1
         from public.transaction_tags as target_tag_assignment
        where target_tag_assignment.transaction_id = source_tag_assignment.transaction_id
          and target_tag_assignment.tag_id = map.target_id
     );

  update public.transaction_tags as assignment
     set tag_id = map.target_id
    from family_tag_map as map
   where assignment.household_id = p_source_household
     and assignment.tag_id = map.source_id;

  update public.transactions
     set household_id = p_target_household
   where household_id = p_source_household;

  update public.transaction_tags
     set household_id = p_target_household
   where household_id = p_source_household;

  update public.account_balances
     set household_id = p_target_household
   where household_id = p_source_household;

  update public.property_details
     set household_id = p_target_household
   where household_id = p_source_household;

  update public.accounts
     set household_id = p_target_household
   where household_id = p_source_household;

  update public.plaid_items
     set household_id = p_target_household
   where household_id = p_source_household;

  delete from public.categories as category_row
   using family_category_map as map
   where category_row.id = map.source_id
     and category_row.household_id = p_source_household
     and map.target_id <> map.source_id;

  delete from public.category_groups as group_row
   using family_group_map as map
   where group_row.id = map.source_id
     and group_row.household_id = p_source_household
     and map.target_id <> map.source_id;

  delete from public.merchants as merchant_row
   using family_merchant_map as map
   where merchant_row.id = map.source_id
     and merchant_row.household_id = p_source_household
     and map.target_id <> map.source_id;

  delete from public.tags as tag_row
   using family_tag_map as map
   where tag_row.id = map.source_id
     and tag_row.household_id = p_source_household
     and map.target_id <> map.source_id;
end;
$$;

revoke all on function public.rehome_family_records(uuid, uuid) from public;

-- --------------------------------------------------- populated-household join

create or replace function public.migrate_family_invitation(
  p_token text,
  p_account_visibility jsonb default '{}'::jsonb,
  p_duplicate_decisions jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller uuid := auth.uid();
  caller_email text;
  invitation public.family_invitations;
  source_household uuid;
  source_role text;
  source_members integer;
  source_environment text;
  target_environment text;
  account_row record;
  candidate jsonb;
  decision text;
  moved_accounts integer := 0;
  merged_accounts integer := 0;
  preview jsonb;
begin
  if caller is null then
    raise exception 'You must be signed in to migrate into a family' using errcode = '28000';
  end if;

  select email into caller_email from auth.users where id = caller;
  select * into invitation
    from public.family_invitations
   where token_hash = encode(sha256(convert_to(btrim(coalesce(p_token, '')), 'utf8')), 'hex')
   for update;

  if invitation.id is null
     or invitation.accepted_at is not null
     or invitation.revoked_at is not null
     or invitation.expires_at <= now() then
    raise exception 'Invitation is invalid or expired' using errcode = '22023';
  end if;

  if lower(invitation.email) <> lower(coalesce(caller_email, '')) then
    raise exception 'This invitation was sent to a different email address'
      using errcode = '42501';
  end if;

  select profile.household_id into source_household
    from public.profiles as profile
   where profile.id = caller
   for update;

  select count(*)::integer into source_members
    from public.household_members where household_id = source_household;
  select member.role into source_role
    from public.household_members as member
   where member.household_id = source_household and member.user_id = caller;

  if source_members <> 1 or source_role is distinct from 'owner' then
    raise exception 'Only a solo family can use this migration preview'
      using errcode = '55000';
  end if;

  select plaid_environment into source_environment
    from public.households where id = source_household;
  select plaid_environment into target_environment
    from public.households where id = invitation.household_id;
  if source_environment is distinct from target_environment then
    raise exception 'These families use different Plaid environments and cannot be joined'
      using errcode = '22023';
  end if;

  select public.family_migration_preview(p_token) into preview;

  for account_row in
    select id
      from public.accounts
     where household_id = source_household
       and owner_user_id = caller
       and deleted_at is null
     order by id
  loop
    decision := coalesce(p_account_visibility ->> account_row.id::text, 'private');
    if decision not in ('family', 'private') then
      raise exception 'Every account needs a Family or Private visibility choice'
        using errcode = '22023';
    end if;
    update public.accounts
       set visibility = decision
     where id = account_row.id;
    moved_accounts := moved_accounts + 1;
  end loop;

  perform public.rehome_family_records(source_household, invitation.household_id);

  -- Validate every duplicate decision before the membership boundary changes.
  -- The actual merge runs after the source membership is deleted and the target
  -- membership is inserted, so the existing merge primitive's household scope
  -- sees the rehomed accounts without ever giving the caller two memberships.
  for candidate in
    select value from jsonb_array_elements(coalesce(preview -> 'duplicateCandidates', '[]'::jsonb))
  loop
    decision := lower(coalesce(p_duplicate_decisions ->> (candidate ->> 'sourceAccountId'), ''));
    if decision not in ('distinct', 'merge') then
      raise exception 'Resolve every suggested duplicate before joining'
        using errcode = '55000';
    end if;

  end loop;

  -- The source row is deleted first, so a caller is never visible in two
  -- families even during this transaction. The target row is inserted before
  -- the existing duplicate merge primitive runs so its household guard sees
  -- the rehomed records.
  delete from public.household_members
   where household_id = source_household and user_id = caller;
  insert into public.household_members (household_id, user_id, role)
  values (invitation.household_id, caller, invitation.role);
  update public.profiles
     set household_id = invitation.household_id, updated_at = now()
   where id = caller;

  for candidate in
    select value from jsonb_array_elements(coalesce(preview -> 'duplicateCandidates', '[]'::jsonb))
  loop
    decision := lower(coalesce(p_duplicate_decisions ->> (candidate ->> 'sourceAccountId'), ''));
    if decision = 'merge' then
      perform public.merge_duplicate_accounts(
        (candidate ->> 'sourceAccountId')::uuid,
        (candidate ->> 'targetAccountId')::uuid
      );
      merged_accounts := merged_accounts + 1;
    end if;
  end loop;

  if (select count(*) from public.household_members where user_id = caller) <> 1 then
    raise exception 'Family migration did not leave exactly one active membership'
      using errcode = '55000';
  end if;

  delete from public.households where id = source_household;

  update public.family_invitations
     set accepted_at = now(), accepted_by = caller
   where id = invitation.id;

  perform public.write_family_activity(
    invitation.household_id,
    'family_migration_completed',
    caller,
    null,
    null,
    'family',
    jsonb_build_object('accounts_moved', moved_accounts, 'duplicates_merged', merged_accounts)
  );

  return jsonb_build_object(
    'householdId', invitation.household_id,
    'accountsMoved', moved_accounts,
    'duplicatesMerged', merged_accounts
  );
end;
$$;

revoke all on function public.migrate_family_invitation(text, jsonb, jsonb) from public;
grant execute on function public.migrate_family_invitation(text, jsonb, jsonb) to authenticated;

-- -------------------------------------------------------- departure copying

/*
 * Clone only the reference rows used by accounts that are leaving. The source
 * family keeps its category tree, merchants and tags for the members who stay;
 * the new family receives equivalent rows and all moved transactions are
 * remapped before their household ids change.
 */
create or replace function public.copy_family_account_records(
  p_source_household uuid,
  p_target_household uuid,
  p_account_ids uuid[],
  p_departing_user uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  source_group record;
  source_category record;
  source_merchant record;
  source_tag record;
  source_rule record;
  source_plan record;
  target_id uuid;
  target_group_id uuid;
begin
  create temp table family_copy_group_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  create temp table family_copy_category_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  create temp table family_copy_merchant_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  create temp table family_copy_tag_map (
    source_id uuid primary key,
    target_id uuid not null
  ) on commit drop;

  for source_group in
    select distinct group_row.*
      from public.category_groups as group_row
      join public.categories as category on category.group_id = group_row.id
      join public.transactions as transaction on transaction.category_id = category.id
     where group_row.household_id = p_source_household
       and transaction.account_id = any(p_account_ids)
     order by group_row.id
  loop
    select group_row.id into target_group_id
      from public.category_groups as group_row
     where group_row.household_id = p_target_household
       and lower(group_row.name) = lower(source_group.name)
     order by group_row.id limit 1;

    if target_group_id is null then
      insert into public.category_groups (
        household_id, name, type, display_order, is_system
      )
      values (
        p_target_household,
        source_group.name,
        source_group.type,
        source_group.display_order,
        source_group.is_system
      )
      returning id into target_group_id;
    end if;

    insert into family_copy_group_map values (source_group.id, target_group_id);
  end loop;

  for source_category in
    select distinct category.*
      from public.categories as category
      join public.transactions as transaction on transaction.category_id = category.id
     where category.household_id = p_source_household
       and transaction.account_id = any(p_account_ids)
     order by category.id
  loop
    select map.target_id into target_group_id
      from family_copy_group_map as map
     where map.source_id = source_category.group_id;

    select category.id into target_id
      from public.categories as category
     where category.household_id = p_target_household
       and category.group_id = target_group_id
       and (
         source_category.system_key is not null
         and category.system_key = source_category.system_key
         or source_category.system_key is null
         and category.system_key is null
         and lower(category.name) = lower(source_category.name)
       )
     order by category.id limit 1;

    if target_id is null then
      insert into public.categories (
        household_id, group_id, name, icon, color, display_order,
        is_system, system_key, exclude_from_budget, rollover_enabled
      )
      values (
        p_target_household,
        target_group_id,
        source_category.name,
        source_category.icon,
        source_category.color,
        source_category.display_order,
        source_category.is_system,
        source_category.system_key,
        source_category.exclude_from_budget,
        source_category.rollover_enabled
      )
      returning id into target_id;
    end if;

    insert into family_copy_category_map values (source_category.id, target_id);
  end loop;

  for source_merchant in
    select distinct merchant.*
      from public.merchants as merchant
      join public.transactions as transaction on transaction.merchant_id = merchant.id
     where merchant.household_id = p_source_household
       and transaction.account_id = any(p_account_ids)
     order by merchant.id
  loop
    select merchant.id into target_id
      from public.merchants as merchant
     where merchant.household_id = p_target_household
       and lower(merchant.name) = lower(source_merchant.name)
     order by merchant.id limit 1;

    if target_id is null then
      insert into public.merchants (household_id, name, logo_url)
      values (p_target_household, source_merchant.name, source_merchant.logo_url)
      returning id into target_id;
    end if;
    insert into family_copy_merchant_map values (source_merchant.id, target_id);
  end loop;

  for source_tag in
    select distinct tag.*
      from public.tags as tag
      join public.transaction_tags as assignment on assignment.tag_id = tag.id
      join public.transactions as transaction on transaction.id = assignment.transaction_id
     where tag.household_id = p_source_household
       and transaction.account_id = any(p_account_ids)
     order by tag.id
  loop
    select tag.id into target_id
      from public.tags as tag
     where tag.household_id = p_target_household
       and lower(tag.name) = lower(source_tag.name)
     order by tag.id limit 1;

    if target_id is null then
      insert into public.tags (household_id, name, color)
      values (p_target_household, source_tag.name, source_tag.color)
      returning id into target_id;
    end if;
    insert into family_copy_tag_map values (source_tag.id, target_id);
  end loop;

  update public.transactions as transaction
     set category_id = map.target_id
    from family_copy_category_map as map
   where transaction.account_id = any(p_account_ids)
     and transaction.category_id = map.source_id;

  update public.transactions as transaction
     set merchant_id = map.target_id
    from family_copy_merchant_map as map
   where transaction.account_id = any(p_account_ids)
     and transaction.merchant_id = map.source_id;

  delete from public.transaction_tags as assignment
   using family_copy_tag_map as map
   where assignment.transaction_id in (
     select transaction.id from public.transactions as transaction
      where transaction.account_id = any(p_account_ids)
   )
     and assignment.tag_id = map.source_id
     and exists (
       select 1
         from public.transaction_tags as existing
        where existing.transaction_id = assignment.transaction_id
          and existing.tag_id = map.target_id
     );

  update public.transaction_tags as assignment
     set tag_id = map.target_id
    from family_copy_tag_map as map
   where assignment.transaction_id in (
     select transaction.id from public.transactions as transaction
      where transaction.account_id = any(p_account_ids)
   )
     and assignment.tag_id = map.source_id;

  -- Rules and plans are copied only when their action/category belongs to the
  -- records moving. Existing target rules/plans win a deterministic conflict.
  for source_rule in
    select *
      from public.transaction_rules as rule
     where rule.household_id = p_source_household
       and (
         rule.category_id in (select source_id from family_copy_category_map)
         or rule.merchant_id in (select source_id from family_copy_merchant_map)
       )
  loop
    insert into public.transaction_rules (
      household_id, name, match_description, match_description_normalized,
      merchant_id, category_id, enabled, historical_application_count,
      last_applied_at
    )
    values (
      p_target_household,
      source_rule.name,
      source_rule.match_description,
      source_rule.match_description_normalized,
      coalesce((select target_id from family_copy_merchant_map where source_id = source_rule.merchant_id), source_rule.merchant_id),
      coalesce((select target_id from family_copy_category_map where source_id = source_rule.category_id), source_rule.category_id),
      source_rule.enabled,
      source_rule.historical_application_count,
      source_rule.last_applied_at
    )
    on conflict (household_id, match_description_normalized) do nothing;
  end loop;

  for source_plan in
    select *
      from public.budget_category_plans as plan
     where plan.household_id = p_source_household
       and plan.category_id in (select source_id from family_copy_category_map)
  loop
    insert into public.budget_category_plans (
      household_id, category_id, month, planned_cents, created_by_user_id
    )
    values (
      p_target_household,
      (select target_id from family_copy_category_map where source_id = source_plan.category_id),
      source_plan.month,
      source_plan.planned_cents,
      auth.uid()
    )
    on conflict (category_id, month) do nothing;
  end loop;

  -- A transfer pair may cross the departing boundary. Preserve pairs wholly
  -- inside the moved set, and unlink both sides when the counterpart stays.
  update public.transactions as transaction
     set transfer_pair_id = null
   where transaction.account_id = any(p_account_ids)
     and transaction.transfer_pair_id is not null
     and not exists (
       select 1 from public.transactions as counterpart
        where counterpart.id = transaction.transfer_pair_id
          and counterpart.account_id = any(p_account_ids)
     );

  update public.transactions as counterpart
     set transfer_pair_id = null
   where counterpart.transfer_pair_id in (
     select transaction.id from public.transactions as transaction
      where transaction.account_id = any(p_account_ids)
        and transaction.transfer_pair_id is null
   );

  update public.transactions
     set household_id = p_target_household
   where account_id = any(p_account_ids);

  -- Review ownership is a family-scoped assignment. Keep it only when the
  -- assignee is the person arriving in the new household; assignments to
  -- members who stayed behind must not become dangling cross-family metadata.
  update public.transactions
     set review_assignee_user_id = case
       when p_departing_user is not null
        and review_assignee_user_id = p_departing_user
         then review_assignee_user_id
       else null
     end
   where account_id = any(p_account_ids)
     and review_assignee_user_id is not null;

  update public.transaction_tags as assignment
     set household_id = p_target_household
   where assignment.transaction_id in (
     select transaction.id from public.transactions as transaction
      where transaction.account_id = any(p_account_ids)
   );

  update public.account_balances
     set household_id = p_target_household
   where account_id = any(p_account_ids);

  update public.property_details
     set household_id = p_target_household
   where account_id = any(p_account_ids);

  update public.accounts
     set household_id = p_target_household
   where id = any(p_account_ids);

  update public.plaid_items as item
     set household_id = p_target_household
   where item.household_id = p_source_household
     and exists (
       select 1 from public.accounts as account
        where account.plaid_item_id = item.id
          and account.id = any(p_account_ids)
     )
     and not exists (
       select 1 from public.accounts as remaining
        where remaining.plaid_item_id = item.id
          and remaining.deleted_at is null
          and remaining.id <> all(p_account_ids)
     );
end;
$$;

revoke all on function public.copy_family_account_records(uuid, uuid, uuid[], uuid) from public;

-- ------------------------------------------------------ leave and removal

create or replace function public.family_departure_preview(p_user_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller uuid := auth.uid();
  target_user uuid := coalesce(p_user_id, caller);
  source_household uuid;
  target_role text;
  caller_role text;
  accounts jsonb;
begin
  select profile.household_id into source_household
    from public.profiles as profile
   where profile.id = target_user;

  if source_household is null then
    raise exception 'Family member not found' using errcode = 'P0002';
  end if;

  select member.role into target_role
    from public.household_members as member
   where member.household_id = source_household and member.user_id = target_user;
  select member.role into caller_role
    from public.household_members as member
   where member.household_id = source_household and member.user_id = caller;

  if target_role is null then
    raise exception 'Family member not found' using errcode = 'P0002';
  end if;

  if target_user <> caller and caller_role <> 'owner' then
    raise exception 'Only family owners can review another member departure'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', account.id,
      'name', case when account.owner_user_id = caller or account.visibility = 'family'
                   then account.name else 'Private account' end,
      'institution', case when account.owner_user_id = caller or account.visibility = 'family'
                          then item.institution_name else null end,
      'mask', case when account.owner_user_id = caller or account.visibility = 'family'
                  then account.mask else null end,
      'type', account.type,
      'balanceCents', case when account.owner_user_id = caller or account.visibility = 'family'
                          then account.current_balance_cents else null end,
      'visibility', account.visibility,
      'ownerUserId', account.owner_user_id,
      'canTransfer', account.visibility = 'family',
      'defaultAction', 'take'
    ) order by account.name, account.id), '[]'::jsonb)
    into accounts
    from public.accounts as account
    left join public.plaid_items as item on item.id = account.plaid_item_id
   where account.household_id = source_household
     and account.owner_user_id = target_user
     and account.deleted_at is null;

  return jsonb_build_object(
    'userId', target_user,
    'householdId', source_household,
    'role', target_role,
    'canLeave', target_user = caller,
    'accounts', accounts
  );
end;
$$;

revoke all on function public.family_departure_preview(uuid) from public;
grant execute on function public.family_departure_preview(uuid) to authenticated;

create or replace function public.separate_family_member(
  p_user_id uuid,
  p_account_decisions jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller uuid := auth.uid();
  source_household uuid;
  target_role text;
  caller_role text;
  member_count integer;
  owner_count integer;
  remaining_owner_count integer;
  target_profile public.profiles%rowtype;
  source_household_row public.households%rowtype;
  new_household uuid;
  new_name text;
  account_row record;
  action text;
  transfer_to uuid;
  take_ids uuid[];
  moved_count integer := 0;
  transferred_count integer := 0;
  item_row record;
begin
  if caller is null then
    raise exception 'You must be signed in to leave a family' using errcode = '28000';
  end if;

  select profile.* into target_profile
    from public.profiles as profile
   where profile.id = p_user_id
   for update;

  if target_profile.id is null then
    raise exception 'Family member not found' using errcode = 'P0002';
  end if;
  source_household := target_profile.household_id;

  select member.role into target_role
    from public.household_members as member
   where member.household_id = source_household and member.user_id = p_user_id;
  select member.role into caller_role
    from public.household_members as member
   where member.household_id = source_household and member.user_id = caller;

  if target_role is null then
    raise exception 'Family member not found' using errcode = 'P0002';
  end if;
  if p_user_id <> caller and caller_role <> 'owner' then
    raise exception 'Only family owners can remove members' using errcode = '42501';
  end if;

  select count(*)::integer into member_count
    from public.household_members where household_id = source_household;
  select count(*)::integer into owner_count
    from public.household_members where household_id = source_household and role = 'owner';
  select count(*)::integer into remaining_owner_count
    from public.household_members
   where household_id = source_household and role = 'owner' and user_id <> p_user_id;

  if member_count <= 1 then
    raise exception 'You are already in a family of one' using errcode = '55000';
  end if;
  if target_role = 'owner' and remaining_owner_count = 0 then
    raise exception 'Assign another family owner before this person leaves'
      using errcode = '55000';
  end if;

  create temp table family_departure_decisions (
    account_id uuid primary key,
    action text not null,
    transfer_to uuid
  ) on commit drop;

  for account_row in
    select account.*
      from public.accounts as account
     where account.household_id = source_household
       and account.owner_user_id = p_user_id
       and account.deleted_at is null
     order by account.id
  loop
    action := coalesce(p_account_decisions ->> account_row.id::text, 'take');
    transfer_to := null;

    if action like 'transfer:%' then
      begin
        transfer_to := substring(action from 10)::uuid;
      exception when invalid_text_representation then
        raise exception 'Choose a valid remaining family member for each transfer'
          using errcode = '22023';
      end;
      if account_row.visibility <> 'family' then
        raise exception 'Private accounts must move with their owner' using errcode = '42501';
      end if;
      if not exists (
        select 1 from public.household_members as member
         where member.household_id = source_household
           and member.user_id = transfer_to
           and member.user_id <> p_user_id
      ) then
        raise exception 'The stewardship recipient is not in this family'
          using errcode = '42501';
      end if;
      insert into family_departure_decisions values (account_row.id, 'transfer', transfer_to);
      transferred_count := transferred_count + 1;
    elsif action = 'take' then
      insert into family_departure_decisions values (account_row.id, 'take', null);
      moved_count := moved_count + 1;
    else
      raise exception 'Every owned account needs a Take with me or Transfer choice'
        using errcode = '22023';
    end if;
  end loop;

  -- A Plaid authorization is indivisible. Rehoming half an Item would leave
  -- the connection owner in the wrong household and make reconnect/refresh
  -- ownership ambiguous, so require one decision for every sibling account.
  for item_row in
    select distinct account.plaid_item_id
      from public.accounts as account
      join family_departure_decisions as decision on decision.account_id = account.id
     where account.plaid_item_id is not null
  loop
    if exists (
      select 1
        from public.accounts as account
        join family_departure_decisions as decision on decision.account_id = account.id
       where account.plaid_item_id = item_row.plaid_item_id and decision.action = 'take'
    ) and exists (
      select 1
        from public.accounts as account
        join family_departure_decisions as decision on decision.account_id = account.id
       where account.plaid_item_id = item_row.plaid_item_id and decision.action = 'transfer'
    ) then
      raise exception 'Choose one departure action for all accounts at the same institution'
        using errcode = '55000';
    end if;
  end loop;

  select * into source_household_row
    from public.households where id = source_household;

  new_name := coalesce(nullif(btrim(target_profile.display_name), ''), 'My') || '''s Family';
  insert into public.households (name, timezone, plaid_environment)
  values (new_name, source_household_row.timezone, source_household_row.plaid_environment)
  returning id into new_household;

  perform public.seed_default_categories(new_household);

  select coalesce(array_agg(account_id), array[]::uuid[])
    into take_ids
    from family_departure_decisions
   where family_departure_decisions.action = 'take';

  if coalesce(array_length(take_ids, 1), 0) > 0 then
    perform public.copy_family_account_records(source_household, new_household, take_ids, p_user_id);
  end if;

  perform set_config('app.family_transfer', 'on', true);
  update public.accounts as account
     set owner_user_id = decision.transfer_to
    from family_departure_decisions as decision
   where account.id = decision.account_id
     and decision.action = 'transfer';
  update public.transactions as transaction
     set review_assignee_user_id = null
   where transaction.account_id in (
     select account_id from family_departure_decisions where family_departure_decisions.action = 'transfer'
   )
     and transaction.review_assignee_user_id = p_user_id;
  update public.plaid_items as item
     set owner_user_id = decision.transfer_to
    from (
      select account.plaid_item_id, max(decision.transfer_to::text)::uuid as transfer_to
        from public.accounts as account
        join family_departure_decisions as decision on decision.account_id = account.id
       where decision.action = 'transfer'
         and account.plaid_item_id is not null
       group by account.plaid_item_id
    ) as decision
   where item.id = decision.plaid_item_id;
  perform set_config('app.family_transfer', 'off', true);

  delete from public.household_members
   where household_id = source_household and user_id = p_user_id;
  insert into public.household_members (household_id, user_id, role)
  values (new_household, p_user_id, 'owner');
  update public.profiles
     set household_id = new_household, updated_at = now()
   where id = p_user_id;

  perform public.write_family_activity(
    source_household,
    case when p_user_id = caller then 'family_member_left' else 'family_member_removed' end,
    p_user_id,
    null,
    null,
    'family',
    jsonb_build_object(
      'new_household_id', new_household,
      'accounts_moved', moved_count,
      'accounts_transferred', transferred_count
    )
  );

  return jsonb_build_object(
    'newHouseholdId', new_household,
    'accountsMoved', moved_count,
    'accountsTransferred', transferred_count
  );
end;
$$;

revoke all on function public.separate_family_member(uuid, jsonb) from public;
grant execute on function public.separate_family_member(uuid, jsonb) to authenticated;

create or replace function public.leave_family(p_account_decisions jsonb default '{}'::jsonb)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.separate_family_member(auth.uid(), p_account_decisions);
$$;

revoke all on function public.leave_family(jsonb) from public;
grant execute on function public.leave_family(jsonb) to authenticated;

create or replace function public.remove_family_member(
  p_user_id uuid,
  p_account_decisions jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  caller uuid := auth.uid();
  target_household uuid;
begin
  select profile.household_id into target_household
    from public.profiles as profile
    join public.household_members as member
      on member.household_id = profile.household_id
     and member.user_id = profile.id
   where profile.id = caller
     and member.role = 'owner';
  if target_household is null then
    raise exception 'Only family owners can remove members' using errcode = '42501';
  end if;
  if p_user_id = caller then
    raise exception 'Use Leave family to remove yourself' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.household_members
     where household_id = target_household and user_id = p_user_id
  ) then
    raise exception 'Family member not found' using errcode = 'P0002';
  end if;
  return public.separate_family_member(p_user_id, p_account_decisions);
end;
$$;

revoke all on function public.remove_family_member(uuid, jsonb) from public;
grant execute on function public.remove_family_member(uuid, jsonb) to authenticated;
