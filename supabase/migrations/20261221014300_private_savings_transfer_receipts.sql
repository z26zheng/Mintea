-- Evidence only. An account-backed goal already includes the transfer in its balance.
create table public.savings_goal_transfer_receipts (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references public.savings_goals(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  incoming_id uuid not null,
  outgoing_id uuid not null,
  savings_account_id uuid not null,
  source_account_id uuid not null,
  incoming_updated_at timestamptz not null,
  outgoing_updated_at timestamptz not null,
  posted_on date not null,
  amount_cents bigint not null check (amount_cents between 1 and 9007199254740991),
  unique (owner_user_id, incoming_id)
);

create index savings_transfer_receipts_goal_date
  on public.savings_goal_transfer_receipts (goal_id, posted_on desc, id desc);

alter table public.savings_goal_transfer_receipts enable row level security;
create policy financial_mfa_gate on public.savings_goal_transfer_receipts
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
revoke all on public.savings_goal_transfer_receipts from public, anon, authenticated;

create function public.savings_transfer_account_available(
  p_account public.accounts, p_owner uuid, p_household uuid
)
returns boolean
language sql stable
set search_path = ''
as $$
  select p_account.owner_user_id = p_owner
    and p_account.household_id = p_household
    and p_account.type = 'depository' and p_account.is_asset
    and upper(p_account.currency) = 'USD'
    and not p_account.is_hidden and p_account.deleted_at is null
    and p_account.merged_into_account_id is null
    and p_account.id in (select public.current_visible_account_ids());
$$;

create function public.reviewable_savings_transfers(p_household_id uuid, p_goal_id uuid, p_incoming_id uuid)
returns table (
  incoming_id uuid, outgoing_id uuid, savings_account_id uuid, source_account_id uuid,
  source_name text, incoming_updated_at timestamptz, outgoing_updated_at timestamptz,
  posted_on date, amount_cents bigint
)
language sql stable
set search_path = ''
as $$
  select incoming.id, outgoing.id, savings.id, source.id, source.name,
    incoming.updated_at, outgoing.updated_at, incoming.date, incoming.amount_cents
  from public.savings_goals goal
  join public.households household on household.id = goal.household_id
  join public.savings_goal_account_links link on link.goal_id = goal.id and link.owner_user_id = goal.owner_user_id
  join public.accounts savings on savings.id = link.account_id
  join public.transactions incoming on incoming.account_id = savings.id
  join public.transactions outgoing on outgoing.id = incoming.transfer_pair_id and outgoing.transfer_pair_id = incoming.id
  join public.accounts source on source.id = outgoing.account_id
  where goal.id = p_goal_id and goal.owner_user_id = (select auth.uid())
    and goal.household_id = p_household_id
    and public.savings_funding_account_is_eligible(savings)
    and public.savings_transfer_account_available(savings, goal.owner_user_id, goal.household_id)
    and public.savings_transfer_account_available(source, goal.owner_user_id, goal.household_id)
    and (p_incoming_id is null or incoming.id = p_incoming_id)
    and incoming.household_id = goal.household_id and outgoing.household_id = goal.household_id
    and incoming.currency = 'USD' and outgoing.currency = 'USD'
    and incoming.account_id <> outgoing.account_id
    and incoming.amount_cents between 1 and 9007199254740991 and outgoing.amount_cents = -incoming.amount_cents
    and abs(incoming.date - outgoing.date) <= 7
    and incoming.deleted_at is null and outgoing.deleted_at is null
    and not incoming.is_hidden and not outgoing.is_hidden
    and not incoming.is_pending and not outgoing.is_pending
    and incoming.parent_id is null and outgoing.parent_id is null
    and not incoming.has_splits and not outgoing.has_splits
    and greatest(incoming.date, outgoing.date) <= (now() at time zone household.timezone)::date;
$$;

create function public.check_savings_transfer_goal(p_household_id uuid, p_goal_id uuid, p_revision integer)
returns void
language plpgsql stable
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not public.financial_mfa_authorized() or p_household_id is null
     or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.savings_goals goal
    where goal.id = p_goal_id and goal.household_id = p_household_id
      and goal.owner_user_id = (select auth.uid()) and goal.revision = p_revision
  ) then
    raise exception 'This goal changed or is unavailable. Review the latest version.' using errcode = '40001';
  end if;
end;
$$;

create function public.list_savings_transfer_candidates(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_before_date date, p_before_id uuid, p_limit integer
)
returns table (
  incoming_id uuid, outgoing_id uuid, source_name text, incoming_updated_at timestamptz,
  outgoing_updated_at timestamptz, posted_on date, amount_cents bigint
)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.check_savings_transfer_goal(p_household_id, p_goal_id, p_revision);
  if p_limit is null or p_limit not between 1 and 100 or (p_before_date is null) <> (p_before_id is null) then
    raise exception 'Choose a valid transfer page.' using errcode = '22023';
  end if;
  return query
    select candidate.incoming_id, candidate.outgoing_id, candidate.source_name, candidate.incoming_updated_at,
      candidate.outgoing_updated_at, candidate.posted_on, candidate.amount_cents
    from public.reviewable_savings_transfers(p_household_id, p_goal_id, null) candidate
    where (p_before_date is null or (candidate.posted_on, candidate.incoming_id) < (p_before_date, p_before_id))
      and not exists (select 1 from public.savings_goal_transfer_receipts receipt
        where receipt.owner_user_id = (select auth.uid()) and receipt.incoming_id = candidate.incoming_id)
    order by candidate.posted_on desc, candidate.incoming_id desc limit p_limit;
end;
$$;

create function public.list_savings_transfer_receipts(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_before_date date, p_before_id uuid, p_limit integer,
  p_start date default null, p_end date default null
)
returns table (id uuid, posted_on date, amount_cents bigint, status text)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  perform public.check_savings_transfer_goal(p_household_id, p_goal_id, p_revision);
  if p_limit is null or p_limit not between 1 and 100 or (p_before_date is null) <> (p_before_id is null)
     or p_start > p_end then
    raise exception 'Choose a valid transfer receipt page.' using errcode = '22023';
  end if;
  return query
    with page as materialized (
      select receipt.* from public.savings_goal_transfer_receipts receipt
      where receipt.goal_id = p_goal_id and receipt.owner_user_id = (select auth.uid())
        and (p_start is null or receipt.posted_on >= p_start) and (p_end is null or receipt.posted_on <= p_end)
        and (p_before_date is null or (receipt.posted_on, receipt.id) < (p_before_date, p_before_id))
      order by receipt.posted_on desc, receipt.id desc limit p_limit
    )
    select receipt.id, receipt.posted_on, receipt.amount_cents,
      case
        when link.account_id is distinct from receipt.savings_account_id then 'unlinked'
        when savings.id is null or source.id is null then 'account-unavailable'
        when candidate.incoming_id is not null then 'verified'
        else 'transfer-changed'
      end
    from page receipt
    left join public.savings_goal_account_links link on link.goal_id = receipt.goal_id and link.owner_user_id = receipt.owner_user_id
    left join public.accounts savings on savings.id = receipt.savings_account_id
      and public.savings_transfer_account_available(savings, receipt.owner_user_id, p_household_id)
      and public.savings_funding_account_is_eligible(savings)
    left join public.accounts source on source.id = receipt.source_account_id
      and public.savings_transfer_account_available(source, receipt.owner_user_id, p_household_id)
    left join lateral public.reviewable_savings_transfers(p_household_id, p_goal_id, receipt.incoming_id) candidate
      on candidate.outgoing_id = receipt.outgoing_id and candidate.source_account_id = receipt.source_account_id
      and candidate.savings_account_id = receipt.savings_account_id
      and candidate.posted_on = receipt.posted_on and candidate.amount_cents = receipt.amount_cents
      and candidate.incoming_updated_at = receipt.incoming_updated_at and candidate.outgoing_updated_at = receipt.outgoing_updated_at
    order by receipt.posted_on desc, receipt.id desc;
end;
$$;

create function public.record_savings_transfer_receipt(
  p_household_id uuid, p_goal_id uuid, p_revision integer, p_incoming_id uuid, p_outgoing_id uuid,
  p_incoming_updated_at timestamptz, p_outgoing_updated_at timestamptz, p_posted_on date, p_amount_cents bigint
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
  goal public.savings_goals%rowtype;
  existing public.savings_goal_transfer_receipts%rowtype;
  candidate record;
  recorded_id uuid;
begin
  if viewer is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  perform 1 from public.profiles where id = viewer for share;
  select * into goal from public.savings_goals where id = p_goal_id and owner_user_id = viewer
    and household_id = p_household_id and household_id = (select public.current_savings_household_id())
    for update;
  if not found then raise exception 'This goal changed or is unavailable.' using errcode = '40001'; end if;
  select * into existing from public.savings_goal_transfer_receipts where owner_user_id = viewer and incoming_id = p_incoming_id;
  if found then
    if existing.goal_id = goal.id and existing.outgoing_id = p_outgoing_id
      and existing.incoming_updated_at = p_incoming_updated_at and existing.outgoing_updated_at = p_outgoing_updated_at
      and existing.posted_on = p_posted_on and existing.amount_cents = p_amount_cents then
      return existing.id;
    end if;
    raise exception 'This transfer is already recorded.' using errcode = '23505';
  end if;
  if goal.revision is distinct from p_revision then
    raise exception 'This goal changed. Review the latest version.' using errcode = '40001';
  end if;
  select * into candidate from public.reviewable_savings_transfers(p_household_id, p_goal_id, p_incoming_id) transfer
    where transfer.incoming_id = p_incoming_id and transfer.outgoing_id = p_outgoing_id
      and transfer.incoming_updated_at = p_incoming_updated_at and transfer.outgoing_updated_at = p_outgoing_updated_at
      and transfer.posted_on = p_posted_on and transfer.amount_cents = p_amount_cents;
  if not found then raise exception 'This transfer changed or is unavailable. Review the latest transfers.' using errcode = '40001'; end if;
  -- Lock the scoped accounts and both transaction rows before repeating validation.
  perform 1 from public.accounts account
    where account.id in (candidate.savings_account_id, candidate.source_account_id)
    order by account.id for share;
  perform 1 from public.transactions transaction
    where transaction.id in (p_incoming_id, p_outgoing_id)
    order by transaction.id for share;
  select * into candidate from public.reviewable_savings_transfers(p_household_id, p_goal_id, p_incoming_id) transfer
    where transfer.incoming_id = p_incoming_id and transfer.outgoing_id = p_outgoing_id
      and transfer.incoming_updated_at = p_incoming_updated_at and transfer.outgoing_updated_at = p_outgoing_updated_at
      and transfer.posted_on = p_posted_on and transfer.amount_cents = p_amount_cents;
  if not found then raise exception 'This transfer changed or is unavailable. Review the latest transfers.' using errcode = '40001'; end if;
  insert into public.savings_goal_transfer_receipts (
    goal_id, owner_user_id, incoming_id, outgoing_id, savings_account_id, source_account_id,
    incoming_updated_at, outgoing_updated_at, posted_on, amount_cents
  ) values (
    goal.id, viewer, candidate.incoming_id, candidate.outgoing_id, candidate.savings_account_id, candidate.source_account_id,
    candidate.incoming_updated_at, candidate.outgoing_updated_at, candidate.posted_on, candidate.amount_cents
  ) returning id into recorded_id;
  update public.savings_goals set revision = revision + 1, updated_at = now() where id = goal.id;
  return recorded_id;
exception when unique_violation then
  raise exception 'This transfer is already recorded.' using errcode = '23505';
end;
$$;

create function public.remove_savings_transfer_receipt(p_household_id uuid, p_goal_id uuid, p_revision integer, p_receipt_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  viewer uuid := auth.uid();
begin
  if viewer is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  perform 1 from public.profiles where id = viewer for share;
  perform 1 from public.savings_goals
    where id = p_goal_id and owner_user_id = viewer and household_id = p_household_id
      and household_id = (select public.current_savings_household_id()) and revision = p_revision
    for update;
  if not found then raise exception 'This goal changed or is unavailable. Review the latest version.' using errcode = '40001'; end if;
  delete from public.savings_goal_transfer_receipts where id = p_receipt_id and goal_id = p_goal_id and owner_user_id = viewer;
  if found then update public.savings_goals set revision = revision + 1, updated_at = now() where id = p_goal_id; end if;
end;
$$;

revoke all on function public.savings_transfer_account_available(public.accounts, uuid, uuid),
  public.reviewable_savings_transfers(uuid, uuid, uuid), public.check_savings_transfer_goal(uuid, uuid, integer),
  public.list_savings_transfer_candidates(uuid, uuid, integer, date, uuid, integer),
  public.list_savings_transfer_receipts(uuid, uuid, integer, date, uuid, integer, date, date),
  public.record_savings_transfer_receipt(uuid, uuid, integer, uuid, uuid, timestamptz, timestamptz, date, bigint),
  public.remove_savings_transfer_receipt(uuid, uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.list_savings_transfer_candidates(uuid, uuid, integer, date, uuid, integer),
  public.list_savings_transfer_receipts(uuid, uuid, integer, date, uuid, integer, date, date),
  public.record_savings_transfer_receipt(uuid, uuid, integer, uuid, uuid, timestamptz, timestamptz, date, bigint),
  public.remove_savings_transfer_receipt(uuid, uuid, integer, uuid) to authenticated;
notify pgrst, 'reload schema';
