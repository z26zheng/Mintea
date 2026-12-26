-- Each private workspace can assign one account to one goal. The link stores
-- no balance or account name, and never writes an account or ledger row.
create table public.savings_goal_account_links (
  goal_id uuid primary key references public.savings_goals(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid references public.accounts(id) on delete set null,
  unique (owner_user_id, account_id)
);

alter table public.savings_goal_account_links enable row level security;
create policy financial_mfa_gate on public.savings_goal_account_links
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));
revoke all on public.savings_goal_account_links from public, anon, authenticated;

create function public.savings_funding_account_is_eligible(candidate public.accounts)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select candidate.type = 'depository' and candidate.is_asset
    and upper(candidate.currency) = 'USD'
    and candidate.deleted_at is null and not candidate.is_hidden
    and candidate.merged_into_account_id is null
    and (candidate.plaid_item_id is not null or candidate.is_manual)
    and (
      lower(btrim(candidate.subtype)) in ('savings', 'money market', 'money_market')
      or (candidate.is_manual and nullif(btrim(candidate.subtype), '') is null)
    );
$$;

create function public.list_savings_funding_accounts()
returns table (account_id uuid, account_name text, is_shared boolean, assigned_goal_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select account.id, account.name, account.visibility = 'family', assigned.id
    from public.accounts account
    left join public.savings_goal_account_links link on link.account_id = account.id
      and link.owner_user_id = (select auth.uid())
    left join public.savings_goals assigned on assigned.id = link.goal_id
      and assigned.owner_user_id = link.owner_user_id and assigned.household_id = account.household_id
   where (select public.financial_mfa_authorized())
     and account.household_id = (select public.current_savings_household_id())
     and account.id in (select public.current_visible_account_ids())
     and public.savings_funding_account_is_eligible(account)
   order by account.name, account.id;
$$;

-- Read balances only through current authorization. Revoked and deleted
-- sources produce the same unavailable state without an ID, name, or amount.
create function public.get_savings_goal_funding()
returns table (
  goal_id uuid, account_id uuid, account_name text, funding_status text,
  allocated_cents bigint, observed_on date, balance_basis text
)
language sql
stable
security definer
set search_path = ''
as $$
  with visible_funding as (
    select goal.id as goal_id, goal.target_cents, account.id as account_id,
           account.name as account_name, account.current_balance_cents,
           account.available_balance_cents, snapshot.date as observed_on,
           case
             when account.id is null then 'account-unavailable'
             when snapshot.balance_cents is distinct from account.current_balance_cents
               or (account.plaid_item_id is not null and (
                 item.status is distinct from 'good' or snapshot.date < calendar.today - 4
               )) then 'balance-unavailable'
             else 'available'
           end as funding_status
      from public.savings_goal_account_links link
      join public.savings_goals goal on goal.id = link.goal_id and goal.owner_user_id = link.owner_user_id
      join public.households household on household.id = goal.household_id
      cross join lateral (select (now() at time zone household.timezone)::date as today) calendar
      left join public.accounts account on account.id = link.account_id
        and account.household_id = goal.household_id
        and account.id in (select public.current_visible_account_ids())
        and public.savings_funding_account_is_eligible(account)
      left join public.plaid_items item on item.id = account.plaid_item_id
        and item.household_id = account.household_id
      left join lateral (
        select balance.date, balance.balance_cents
          from public.account_balances balance
         where balance.account_id = account.id and balance.household_id = account.household_id
           and balance.date <= calendar.today
         order by balance.date desc limit 1
      ) snapshot on true
     where (select public.financial_mfa_authorized())
       and goal.owner_user_id = (select auth.uid())
       and goal.household_id = (select public.current_savings_household_id())
  )
  select goal_id, account_id, account_name, funding_status,
         case when funding_status = 'available'
           then least(target_cents, greatest(0, least(current_balance_cents,
             coalesce(available_balance_cents, current_balance_cents)))) end,
         observed_on,
         case when funding_status = 'available'
           then case when available_balance_cents is null then 'recorded' else 'cash-available' end
         end
    from visible_funding;
$$;

create function public.set_savings_goal_funding(p_goal_id uuid, p_revision integer, p_account_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  goal public.savings_goals%rowtype;
  owner_id uuid := auth.uid();
begin
  if owner_id is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to update this goal.' using errcode = '42501';
  end if;

  -- Match the profile/goal locking order used by edits and contributions.
  perform 1 from public.profiles where id = owner_id for share;
  select * into goal from public.savings_goals
   where id = p_goal_id and owner_user_id = owner_id
     and household_id = (select public.current_savings_household_id())
   for update;
  if not found or goal.revision is distinct from p_revision then
    raise exception 'This goal changed or is unavailable. Review the latest version.' using errcode = '40001';
  end if;

  if p_account_id is null then
    delete from public.savings_goal_account_links where goal_id = goal.id;
    if not found then return; end if;
  else
    perform 1 from public.accounts account
     where account.id = p_account_id and account.household_id = goal.household_id
       and (account.owner_user_id = owner_id or account.visibility = 'family')
       and public.savings_funding_account_is_eligible(account)
     for share;
    if not found then
      raise exception 'This savings account is unavailable.' using errcode = '42501';
    end if;

    -- An assignment from the caller's former household may no longer block
    -- this source. Leave that former goal paused without exposing it here.
    update public.savings_goal_account_links prior_link set account_id = null
      from public.savings_goals prior_goal
     where prior_link.goal_id = prior_goal.id and prior_link.owner_user_id = owner_id
       and prior_link.account_id = p_account_id and prior_goal.household_id <> goal.household_id;

    insert into public.savings_goal_account_links as link (goal_id, owner_user_id, account_id)
    values (goal.id, owner_id, p_account_id)
    on conflict (goal_id) do update set account_id = excluded.account_id
      where link.account_id is distinct from excluded.account_id;
    if not found then return; end if;
  end if;

  update public.savings_goals set revision = revision + 1, updated_at = now()
   where id = goal.id;
exception when unique_violation then
  raise exception 'This account already backs one of your goals.' using errcode = '23505';
end;
$$;

-- Legacy goal clients may still offer contributions while an account is
-- assigned. Existing journal rows and retries stay intact.
create function public.require_manual_savings_contribution()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to update this goal.' using errcode = '42501';
  end if;
  if exists (select 1 from public.savings_goal_account_links link where link.goal_id = new.goal_id) then
    raise exception 'This goal tracks a savings account. Switch to manual tracking to record a contribution.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger savings_contributions_require_manual_tracking
before insert on public.savings_goal_contributions
for each row execute function public.require_manual_savings_contribution();

revoke all on function public.savings_funding_account_is_eligible(public.accounts),
  public.require_manual_savings_contribution(), public.list_savings_funding_accounts(),
  public.get_savings_goal_funding(), public.set_savings_goal_funding(uuid, integer, uuid)
  from public, anon, authenticated;
grant execute on function public.list_savings_funding_accounts(), public.get_savings_goal_funding(),
  public.set_savings_goal_funding(uuid, integer, uuid) to authenticated;
