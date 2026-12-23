-- Keep the latest committed posted observation outside the user-editable ledger.
-- Existing transactions have no observation until the bank sends them again.
create schema mintea_bank;
revoke all on schema mintea_bank from public, anon, authenticated, service_role;

create table mintea_bank.transaction_observations (
  transaction_id uuid primary key references public.transactions(id) on delete cascade,
  item_id uuid not null references public.plaid_items(id) on delete cascade,
  household_id uuid not null,
  account_id uuid not null,
  plaid_account_id text not null,
  plaid_transaction_id text not null,
  amount_cents bigint,
  currency text check (currency ~ '^[A-Z]{3}$'),
  posted_date date check (isfinite(posted_date)),
  observed_at timestamptz not null default clock_timestamp(),
  revision uuid not null default gen_random_uuid()
);
create index transaction_observations_item_idx on mintea_bank.transaction_observations(item_id);
alter table mintea_bank.transaction_observations enable row level security;
revoke all on mintea_bank.transaction_observations from public, anon, authenticated, service_role;

alter function public.apply_plaid_transaction_delta_internal(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
  rename to apply_plaid_transaction_delta_ledger;

create function public.apply_plaid_transaction_delta_internal(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[]
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer)
language plpgsql security definer set search_path = '' as $$
declare
  before_revisions jsonb;
  result record;
begin
  -- The reviewed caller already holds the Item and affected account locks.
  -- Lock matching posted IDs before sampling their revisions. Exclude replayed
  -- adds even if another entry's reconciliation touches their revision.
  with posted as (
    select change.plaid_account_id, change.plaid_transaction_id,
      bool_and(change.operation is not distinct from 'added') as only_adds,
      array_agg(change.pending_transaction_id) as pending_ids
    from jsonb_to_recordset(p_changes) change(
      plaid_account_id text, plaid_transaction_id text, pending_transaction_id text, operation text, is_pending boolean
    )
    where not change.is_pending
    group by change.plaid_account_id, change.plaid_transaction_id
  )
  select coalesce(jsonb_object_agg(locked.id, jsonb_build_object('revision', locked.updated_at, 'replay', locked.replay)), '{}'::jsonb)
  into before_revisions
  from (
    select entry.id, entry.updated_at, posted.only_adds and not entry.is_pending and entry.plaid_pending_removed_at is null
      and (entry.plaid_removed_at is null or entry.deleted_at is distinct from entry.plaid_removed_at)
      and not exists (
        select 1 from public.transactions pending where pending.account_id = account.id and pending.is_pending
          and pending.plaid_transaction_id = any(posted.pending_ids)
      ) as replay
    from posted
    join public.accounts account on account.plaid_item_id = p_item_id and account.household_id = p_household_id
      and account.plaid_account_id = posted.plaid_account_id
    join public.transactions entry on entry.account_id = account.id and entry.household_id = account.household_id
      and entry.plaid_transaction_id = posted.plaid_transaction_id
    order by entry.id for update of entry
  ) locked;

  select * into result from public.apply_plaid_transaction_delta_ledger(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed
  );

  if result.applied then
    -- An incomplete or ambiguous observation replaces older evidence without
    -- becoming eligible for restore. It cannot break the existing sync.
    with posted as (
      select change.plaid_account_id, change.plaid_transaction_id,
        case when count(*) = 1 then min(change.amount_cents) end as amount_cents,
        case when count(*) = 1 then min(upper(btrim(change.currency))) filter (where upper(btrim(change.currency)) ~ '^[A-Z]{3}$') end as currency,
        case when count(*) = 1 then min(change.date) filter (where isfinite(change.date)) end as posted_date
      from jsonb_to_recordset(p_changes) change(
        plaid_account_id text, plaid_transaction_id text, amount_cents bigint, currency text, date date, is_pending boolean
      )
      where not change.is_pending
      group by change.plaid_account_id, change.plaid_transaction_id
    )
    insert into mintea_bank.transaction_observations (
      transaction_id, item_id, household_id, account_id, plaid_account_id, plaid_transaction_id, amount_cents, currency, posted_date
    )
    select entry.id, p_item_id, p_household_id, account.id, posted.plaid_account_id, posted.plaid_transaction_id,
      posted.amount_cents, posted.currency, posted.posted_date
    from posted
    join public.accounts account on account.plaid_item_id = p_item_id and account.household_id = p_household_id
      and account.plaid_account_id = posted.plaid_account_id
    join public.transactions entry on entry.account_id = account.id and entry.household_id = account.household_id
      and entry.plaid_transaction_id = posted.plaid_transaction_id
    where account.deleted_at is null and entry.deleted_at is null and not entry.is_pending
      and entry.parent_id is null and not entry.plaid_split_adjustment
      and not coalesce((before_revisions->entry.id::text->>'replay')::boolean, false)
      and entry.updated_at is distinct from (before_revisions->entry.id::text->>'revision')::timestamptz
    on conflict (transaction_id) do update set
      item_id = excluded.item_id, household_id = excluded.household_id, account_id = excluded.account_id,
      plaid_account_id = excluded.plaid_account_id, plaid_transaction_id = excluded.plaid_transaction_id,
      amount_cents = excluded.amount_cents, currency = excluded.currency, posted_date = excluded.posted_date,
      observed_at = excluded.observed_at, revision = excluded.revision;
  end if;

  return query select result.applied, result.added, result.modified, result.removed, result.accounts_imported;
end;
$$;

revoke all on function public.apply_plaid_transaction_delta_internal(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[]),
  public.apply_plaid_transaction_delta_ledger(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
  from public, anon, authenticated, service_role;
