-- One reviewer for the original ledger entry, independent of spending attribution.
create table public.family_transaction_review_assignments (
  transaction_id uuid primary key references public.transactions(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  reviewer_user_id uuid,
  revision uuid not null default gen_random_uuid(),
  foreign key (household_id, reviewer_user_id)
    references public.household_members(household_id, user_id) on delete cascade
);
create index family_transaction_review_assignments_member_idx
  on public.family_transaction_review_assignments (household_id, reviewer_user_id)
  where reviewer_user_id is not null;
create index family_transaction_review_assignments_account_idx
  on public.family_transaction_review_assignments (account_id);

-- Check the reader's current role and profile together. The deletion table is
-- private, so this predicate runs with elevated access to that state.
create function public.can_use_family_review(p_household_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select public.financial_mfa_authorized() and exists (
    select 1 from public.household_members member
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    where member.household_id = p_household_id and member.user_id = (select auth.uid())
      and member.role in ('owner', 'member')
  ) and not exists (
    select 1 from public.account_deletion_requests request
    where request.user_id = (select auth.uid()) or (request.household_id = p_household_id
      and request.outcome = 'household-deleted' and request.database_completed_at is null)
  )
$$;

alter table public.family_transaction_review_assignments enable row level security;
create policy financial_mfa_gate on public.family_transaction_review_assignments as restrictive
for all to authenticated
using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy shared_transaction_review_read on public.family_transaction_review_assignments
for select to authenticated
using (
  public.can_use_family_review(household_id)
  and exists (
    select 1 from public.transactions entry
    join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    where entry.id = family_transaction_review_assignments.transaction_id
      and entry.account_id = family_transaction_review_assignments.account_id
      and entry.household_id = family_transaction_review_assignments.household_id
      and entry.needs_review and entry.deleted_at is null and not entry.is_hidden
      and entry.parent_id is null and entry.transfer_pair_id is null
      and account.visibility = 'family' and account.deleted_at is null and account.merged_into_account_id is null
  )
  and (reviewer_user_id is null or exists (
    select 1 from public.household_members member
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    where member.household_id = family_transaction_review_assignments.household_id
      and member.user_id = family_transaction_review_assignments.reviewer_user_id
      and member.role in ('owner', 'member')
  ))
);

revoke all on public.family_transaction_review_assignments from public, anon, authenticated;
grant select on public.family_transaction_review_assignments to authenticated;

-- PostgREST uses this relationship to filter before paging. A visible split
-- allocation can match a review on its original entry regardless of its own
-- review flag. The app uses an empty inner embed, so no identity is hydrated.
create function public.family_review_assigned_to_me(p_entry public.transactions)
returns setof public.family_transaction_review_assignments rows 1
language sql stable security invoker set search_path = '' as $$
  select assignment.*
  from public.transactions entry
  join public.transactions root on root.id = coalesce(entry.parent_id, entry.id)
    and root.account_id = entry.account_id and root.household_id = entry.household_id
    and root.date = entry.date and root.currency = entry.currency
  join public.family_transaction_review_assignments assignment on assignment.transaction_id = root.id
    and assignment.account_id = root.account_id and assignment.household_id = root.household_id
  where entry.id = p_entry.id and entry.deleted_at is null and not entry.is_hidden
    and assignment.reviewer_user_id = (select auth.uid())
$$;

-- The picker carries a snapshot of the eligible audience. Including membership
-- row versions invalidates it across a departure/rejoin or a role round trip.
create function public.family_transaction_review_roster(p_household_id uuid)
returns table (roster text, members jsonb)
language sql stable set search_path = '' as $$
  select coalesce(string_agg(concat_ws(':', member.user_id::text,
      extract(epoch from member.created_at)::text, member.role, member.xmin::text),
      ',' order by member.user_id), ''),
    coalesce(jsonb_agg(jsonb_build_object('user_id', member.user_id, 'label',
      coalesce(nullif(btrim(profile.display_name), ''), 'Family member')
    ) order by member.created_at, member.user_id), '[]'::jsonb)
  from public.household_members member
  join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
  where member.household_id = p_household_id and member.role in ('owner', 'member')
    and not exists (select 1 from public.account_deletion_requests request where request.user_id = member.user_id)
$$;

create function public.get_family_transaction_review_assignment(p_transaction_id uuid)
returns table (
  transaction_id uuid, account_id uuid, transaction_updated_at timestamptz, account_updated_at timestamptz,
  reviewer_user_id uuid, revision uuid, roster text, members jsonb, can_edit boolean
)
language sql stable security definer set search_path = '' as $$
  select root.id, account.id, root.updated_at, account.updated_at, assignment.reviewer_user_id, assignment.revision,
    audience.roster, audience.members, entry.id = root.id
  from public.transactions entry
  join public.transactions root on root.id = coalesce(entry.parent_id, entry.id)
    and root.account_id = entry.account_id and root.household_id = entry.household_id
    and root.date = entry.date and root.currency = entry.currency
  join public.accounts account on account.id = root.account_id and account.household_id = root.household_id
  cross join lateral public.family_transaction_review_roster(account.household_id) audience
  left join public.family_transaction_review_assignments assignment on assignment.transaction_id = root.id
    and assignment.account_id = root.account_id and assignment.household_id = root.household_id
    and (assignment.reviewer_user_id is null or audience.members @>
      jsonb_build_array(jsonb_build_object('user_id', assignment.reviewer_user_id)))
  where entry.id = p_transaction_id and public.can_use_family_review(root.household_id)
    and entry.deleted_at is null and not entry.is_hidden
    and root.needs_review and root.deleted_at is null and not root.is_hidden
    and root.parent_id is null and root.transfer_pair_id is null
    and account.visibility = 'family' and account.deleted_at is null and account.merged_into_account_id is null
$$;

create function public.set_family_transaction_review_assignment(
  p_transaction_id uuid, p_account_id uuid, p_transaction_updated_at timestamptz, p_account_updated_at timestamptz,
  p_expected_revision uuid, p_roster text, p_reviewer_user_id uuid
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  family uuid;
  account_version timestamptz;
  entry_version timestamptz;
  current_revision uuid;
  current_reviewer uuid;
  current_roster text;
  current_members jsonb;
begin
  if caller is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to assign this review.' using errcode = '42501';
  end if;

  select profile.household_id into family from public.profiles profile where profile.id = caller for share;
  perform 1 from public.households household where household.id = family for no key update;
  if not found or not public.can_use_family_review(family) then
    raise exception 'This Family review is unavailable.' using errcode = '42501';
  end if;

  select account.updated_at into account_version from public.accounts account
  where account.id = p_account_id and account.household_id = family and account.visibility = 'family'
    and account.deleted_at is null and account.merged_into_account_id is null
  for no key update of account;
  if not found or account_version is distinct from p_account_updated_at then
    raise exception 'The account changed. Reopen the review assignment.' using errcode = '40001';
  end if;

  select entry.updated_at into entry_version from public.transactions entry
  where entry.id = p_transaction_id and entry.account_id = p_account_id and entry.household_id = family
    and entry.needs_review and entry.deleted_at is null and not entry.is_hidden
    and entry.parent_id is null and entry.transfer_pair_id is null
  for update of entry;
  if not found or entry_version is distinct from p_transaction_updated_at then
    raise exception 'The transaction changed. Reopen the review assignment.' using errcode = '40001';
  end if;

  select audience.roster, audience.members into current_roster, current_members
  from public.family_transaction_review_roster(family) audience;
  if current_roster is distinct from p_roster then
    raise exception 'Family membership changed. Reopen the review assignment.' using errcode = '40001';
  end if;
  if p_reviewer_user_id is not null and not (current_members @>
      jsonb_build_array(jsonb_build_object('user_id', p_reviewer_user_id))) then
    raise exception 'Choose a current Family member who can review.' using errcode = '22023';
  end if;

  select assignment.revision, assignment.reviewer_user_id into current_revision, current_reviewer
  from public.family_transaction_review_assignments assignment
  where assignment.transaction_id = p_transaction_id
    and assignment.account_id = p_account_id and assignment.household_id = family;
  if current_revision is distinct from p_expected_revision then
    raise exception 'The review assignment changed. Reopen it before saving.' using errcode = '40001';
  end if;
  if current_reviewer is not distinct from p_reviewer_user_id then return; end if;

  -- Keeping the revision on a deliberate clear rejects stale first-time edits.
  insert into public.family_transaction_review_assignments (transaction_id, account_id, household_id, reviewer_user_id)
    values (p_transaction_id, p_account_id, family, p_reviewer_user_id)
  on conflict (transaction_id) do update
    set reviewer_user_id = excluded.reviewer_user_id, revision = gen_random_uuid();
end;
$$;

create function public.clear_family_transaction_review_scope()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'transactions' then
    if new.account_id is distinct from old.account_id or new.household_id is distinct from old.household_id
      or new.parent_id is not null or new.transfer_pair_id is not null
      or not new.needs_review or new.is_hidden or new.deleted_at is not null then
      delete from public.family_transaction_review_assignments where transaction_id = old.id;
    end if;
  elsif tg_table_name = 'accounts' then
    if new.household_id is distinct from old.household_id or new.visibility <> 'family'
      or new.deleted_at is not null or new.merged_into_account_id is not null then
      delete from public.family_transaction_review_assignments where account_id = old.id;
    end if;
  elsif tg_table_name = 'household_members' then
    if new.user_id is distinct from old.user_id or new.household_id is distinct from old.household_id
      or new.role not in ('owner', 'member') then
      delete from public.family_transaction_review_assignments
      where household_id = old.household_id and reviewer_user_id = old.user_id;
    end if;
  elsif tg_table_name = 'profiles' then
    if new.household_id is distinct from old.household_id then
      delete from public.family_transaction_review_assignments
      where household_id = old.household_id and reviewer_user_id = old.id;
    end if;
  elsif tg_table_name = 'account_deletion_requests' then
    delete from public.family_transaction_review_assignments
    where household_id = new.household_id and
      (reviewer_user_id = new.user_id or new.outcome = 'household-deleted');
  end if;
  return new;
end;
$$;

create trigger transactions_clear_family_review
after update of account_id, household_id, parent_id, transfer_pair_id, needs_review, is_hidden, deleted_at on public.transactions
for each row execute function public.clear_family_transaction_review_scope();
create trigger accounts_clear_family_review
after update of visibility, household_id, deleted_at, merged_into_account_id on public.accounts
for each row execute function public.clear_family_transaction_review_scope();
create trigger members_clear_family_review
before update of household_id, user_id, role on public.household_members
for each row execute function public.clear_family_transaction_review_scope();
create trigger profiles_clear_family_review
after update of household_id on public.profiles
for each row execute function public.clear_family_transaction_review_scope();
create trigger account_deletion_requests_clear_family_review
after insert on public.account_deletion_requests
for each row execute function public.clear_family_transaction_review_scope();

revoke all on function public.can_use_family_review(uuid), public.family_review_assigned_to_me(public.transactions),
  public.family_transaction_review_roster(uuid), public.get_family_transaction_review_assignment(uuid),
  public.set_family_transaction_review_assignment(uuid, uuid, timestamptz, timestamptz, uuid, text, uuid),
  public.clear_family_transaction_review_scope() from public, anon, authenticated;

grant execute on function public.can_use_family_review(uuid), public.family_review_assigned_to_me(public.transactions),
  public.get_family_transaction_review_assignment(uuid),
  public.set_family_transaction_review_assignment(uuid, uuid, timestamptz, timestamptz, uuid, text, uuid) to authenticated;
