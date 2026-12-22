-- Attribution records the family member on the whole transaction. It does not
-- change the account owner, ledger revision, or amounts on any split.
create table public.family_transaction_attributions (
  transaction_id uuid primary key references public.transactions(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  member_user_id uuid,
  revision uuid not null default gen_random_uuid(),
  foreign key (household_id, member_user_id)
    references public.household_members(household_id, user_id) on delete cascade
);
create index family_transaction_attributions_member_idx
  on public.family_transaction_attributions (household_id, member_user_id)
  where member_user_id is not null;
create index family_transaction_attributions_account_idx
  on public.family_transaction_attributions (account_id);

alter table public.family_transaction_attributions enable row level security;
create policy financial_mfa_gate on public.family_transaction_attributions as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
create policy shared_transaction_attribution_read on public.family_transaction_attributions
for select to authenticated
using (
  exists (
    select 1 from public.transactions entry
    join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    join public.profiles reader on reader.id = (select auth.uid()) and reader.household_id = account.household_id
    where entry.id = family_transaction_attributions.transaction_id
      and entry.account_id = family_transaction_attributions.account_id
      and entry.household_id = family_transaction_attributions.household_id
      and entry.deleted_at is null and not entry.is_hidden
      and entry.parent_id is null and entry.transfer_pair_id is null
      and account.visibility = 'family' and account.deleted_at is null and account.merged_into_account_id is null
  )
  and (member_user_id is null or exists (
    select 1 from public.profiles member
    where member.id = family_transaction_attributions.member_user_id
      and member.household_id = family_transaction_attributions.household_id
  ))
);
revoke all on public.family_transaction_attributions from public, anon, authenticated;
grant select on public.family_transaction_attributions to authenticated;

-- The computed relationship makes the ledger filter before it paginates.
-- Matching split allocations point to the root's one assignment.
create function public.family_attribution_for_entry(p_entry public.transactions)
returns setof public.family_transaction_attributions
rows 1
language sql stable security invoker as $$
  select attribution.*
  from public.transactions entry
  join public.family_transaction_attributions attribution
    on attribution.transaction_id = coalesce(entry.parent_id, entry.id)
    and attribution.account_id = entry.account_id and attribution.household_id = entry.household_id
  where entry.id = p_entry.id and entry.deleted_at is null and not entry.is_hidden
$$;

-- Use membership creation time to distinguish a departure followed by a rejoin.
-- The helper is internal because it also assembles the picker labels.
create function public.family_transaction_attribution_roster(p_household_id uuid)
returns table (roster text, members jsonb)
language sql stable set search_path = '' as $$
  select coalesce(string_agg(
      member.user_id::text || ':' || extract(epoch from member.created_at)::text || ':' || member.role,
      ',' order by member.user_id
    ), ''),
    coalesce(jsonb_agg(jsonb_build_object('user_id', member.user_id, 'email', users.email, 'label',
      coalesce(nullif(btrim(profile.display_name), ''), users.email, 'Family member')
    ) order by member.created_at, member.user_id), '[]'::jsonb)
  from public.household_members member
  join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
  join auth.users users on users.id = member.user_id
  where member.household_id = p_household_id
$$;

create function public.get_family_transaction_attribution(p_transaction_id uuid)
returns table (
  transaction_id uuid, account_id uuid, transaction_updated_at timestamptz, account_updated_at timestamptz,
  member_user_id uuid, revision uuid, roster text, members jsonb, can_edit boolean
)
language sql stable security definer set search_path = '' as $$
  select root.id, account.id, root.updated_at, account.updated_at, attribution.member_user_id, attribution.revision,
    audience.roster, audience.members, entry.id = root.id and reader.role in ('owner', 'member')
  from public.transactions entry
  join public.transactions root on root.id = coalesce(entry.parent_id, entry.id)
    and root.account_id = entry.account_id and root.household_id = entry.household_id
  join public.accounts account on account.id = root.account_id and account.household_id = root.household_id
  join public.profiles profile on profile.id = (select auth.uid()) and profile.household_id = account.household_id
  join public.household_members reader on reader.user_id = profile.id and reader.household_id = profile.household_id
  cross join lateral public.family_transaction_attribution_roster(account.household_id) audience
  left join public.family_transaction_attributions attribution on attribution.transaction_id = root.id
    and attribution.account_id = root.account_id and attribution.household_id = root.household_id
    and (attribution.member_user_id is null or exists (
      select 1 from public.profiles attributed
      where attributed.id = attribution.member_user_id and attributed.household_id = root.household_id
    ))
  where public.financial_mfa_authorized() and entry.id = p_transaction_id
    and entry.deleted_at is null and not entry.is_hidden
    and root.deleted_at is null and not root.is_hidden and root.parent_id is null and root.transfer_pair_id is null
    and account.visibility = 'family' and account.deleted_at is null and account.merged_into_account_id is null
$$;

create function public.set_family_transaction_attribution(
  p_transaction_id uuid,
  p_account_id uuid,
  p_transaction_updated_at timestamptz,
  p_account_updated_at timestamptz,
  p_expected_revision uuid,
  p_roster text,
  p_member_user_id uuid
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  family uuid;
  account_version timestamptz;
  entry_version timestamptz;
  current_revision uuid;
  current_member uuid;
  current_roster text;
begin
  if caller is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to update Family attribution.' using errcode = '42501';
  end if;

  select profile.household_id into family from public.profiles profile where profile.id = caller for share;
  perform 1 from public.households household where household.id = family for no key update;
  if not found or not exists (
    select 1 from public.household_members member
    where member.household_id = family and member.user_id = caller and member.role in ('owner', 'member')
  ) or exists (
    select 1 from public.account_deletion_requests request
    where request.user_id = caller or (request.household_id = family
      and request.outcome = 'household-deleted' and request.database_completed_at is null)
  ) then
    raise exception 'This Family attribution is unavailable.' using errcode = '42501';
  end if;

  select account.updated_at into account_version
  from public.accounts account
  where account.id = p_account_id and account.household_id = family and account.visibility = 'family'
    and account.deleted_at is null and account.merged_into_account_id is null
  for no key update of account;
  if not found or account_version is distinct from p_account_updated_at then
    raise exception 'This transaction or account changed. Reopen Family attribution.' using errcode = '40001';
  end if;

  select entry.updated_at into entry_version
  from public.transactions entry
  where entry.id = p_transaction_id and entry.account_id = p_account_id and entry.household_id = family
    and entry.deleted_at is null and not entry.is_hidden and entry.parent_id is null and entry.transfer_pair_id is null
  for update of entry;
  if not found or entry_version is distinct from p_transaction_updated_at then
    raise exception 'This transaction or account changed. Reopen Family attribution.' using errcode = '40001';
  end if;

  select audience.roster into current_roster from public.family_transaction_attribution_roster(family) audience;
  if current_roster is distinct from p_roster then
    raise exception 'Family membership changed. Reopen Family attribution.' using errcode = '40001';
  end if;
  if p_member_user_id is not null and not exists (
    select 1 from public.household_members member
    join public.profiles profile on profile.id = member.user_id and profile.household_id = member.household_id
    where member.user_id = p_member_user_id and member.household_id = family
      and not exists (select 1 from public.account_deletion_requests request where request.user_id = member.user_id)
  ) then
    raise exception 'Choose a current Family member.' using errcode = '22023';
  end if;

  select attribution.revision, attribution.member_user_id into current_revision, current_member
  from public.family_transaction_attributions attribution
  where attribution.transaction_id = p_transaction_id
    and attribution.account_id = p_account_id and attribution.household_id = family;
  if current_revision is distinct from p_expected_revision then
    raise exception 'Family attribution changed. Reopen it before saving.' using errcode = '40001';
  end if;
  if current_member is not distinct from p_member_user_id then return; end if;

  insert into public.family_transaction_attributions (transaction_id, household_id, account_id, member_user_id)
    values (p_transaction_id, family, p_account_id, p_member_user_id)
  on conflict (transaction_id) do update
    set member_user_id = excluded.member_user_id, revision = gen_random_uuid();
end;
$$;

-- Account revocation and ledger moves discard the old scope's meaning.
-- An in-place Plaid posting keeps its Mintea ID, including across a temporary
-- provider removal of the pending row. Terminal removals discard attribution.
create function public.clear_family_transaction_attribution_scope()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'accounts' then
    if new.household_id is distinct from old.household_id or new.visibility is distinct from old.visibility
      or new.deleted_at is not null or new.merged_into_account_id is not null then
      delete from public.family_transaction_attributions attribution where attribution.account_id = old.id;
    end if;
  elsif tg_table_name = 'transactions' then
    if new.account_id is distinct from old.account_id or new.household_id is distinct from old.household_id
      or new.parent_id is distinct from old.parent_id
      or (new.deleted_at is not null and new.deleted_at is distinct from new.plaid_pending_removed_at) then
      delete from public.family_transaction_attributions attribution where attribution.transaction_id = old.id;
    end if;
  elsif tg_table_name = 'household_members' then
    if new.household_id is distinct from old.household_id or new.user_id is distinct from old.user_id then
      delete from public.family_transaction_attributions attribution
      where attribution.household_id = old.household_id and attribution.member_user_id = old.user_id;
    end if;
  elsif new.household_id is distinct from old.household_id then
    delete from public.family_transaction_attributions attribution
    where attribution.household_id = old.household_id and attribution.member_user_id = old.id;
  end if;
  return new;
end;
$$;

create trigger accounts_clear_family_attribution
after update of visibility, household_id, deleted_at, merged_into_account_id on public.accounts
for each row execute function public.clear_family_transaction_attribution_scope();
create trigger transactions_clear_family_attribution
after update of account_id, household_id, parent_id, deleted_at on public.transactions
for each row execute function public.clear_family_transaction_attribution_scope();
create trigger household_members_clear_family_attribution
before update of household_id, user_id on public.household_members
for each row execute function public.clear_family_transaction_attribution_scope();
create trigger profiles_clear_family_attribution
after update of household_id on public.profiles
for each row execute function public.clear_family_transaction_attribution_scope();

revoke all on function public.family_attribution_for_entry(public.transactions),
  public.family_transaction_attribution_roster(uuid), public.get_family_transaction_attribution(uuid),
  public.set_family_transaction_attribution(uuid, uuid, timestamptz, timestamptz, uuid, text, uuid),
  public.clear_family_transaction_attribution_scope() from public, anon, authenticated;
grant execute on function public.family_attribution_for_entry(public.transactions),
  public.get_family_transaction_attribution(uuid),
  public.set_family_transaction_attribution(uuid, uuid, timestamptz, timestamptz, uuid, text, uuid) to authenticated;
