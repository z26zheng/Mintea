-- A provider delta and its cursor commit together. The Item lock protects
-- concurrent webhook and foreground requests without holding a database
-- transaction open while either request waits on Plaid.
alter table public.transactions
  add column plaid_pending_removed_at timestamptz,
  add column plaid_split_adjustment boolean not null default false,
  add constraint plaid_split_adjustment_is_child
    check (not plaid_split_adjustment or parent_id is not null);

create unique index transactions_plaid_split_adjustment_idx
  on public.transactions (parent_id) where plaid_split_adjustment;

create index merchants_household_folded_name_idx
  on public.merchants (household_id, lower(name));

create or replace function public.protect_plaid_sync_state()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    if new.plaid_pending_removed_at is not null or new.plaid_split_adjustment then
      raise exception 'Plaid sync state is server managed' using errcode = '42501';
    end if;
  elsif new.plaid_pending_removed_at is distinct from old.plaid_pending_removed_at
      or new.plaid_split_adjustment is distinct from old.plaid_split_adjustment then
    raise exception 'Plaid sync state is server managed' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger transactions_protect_plaid_sync_state
before insert or update of plaid_pending_removed_at, plaid_split_adjustment
on public.transactions for each row execute function public.protect_plaid_sync_state();

revoke all on function public.protect_plaid_sync_state() from public, anon, authenticated;

create or replace function public.apply_plaid_transaction_sync(
  p_item_id uuid,
  p_household_id uuid,
  p_start_cursor text,
  p_next_cursor text,
  p_started_at timestamptz,
  p_accounts jsonb,
  p_changes jsonb,
  p_removed text[]
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  target_item public.plaid_items%rowtype;
  target_account public.accounts%rowtype;
  incoming record;
  current_transaction public.transactions%rowtype;
  pending_transaction public.transactions%rowtype;
  live_id uuid;
  bank_merchant_id uuid;
  adjustment_cents bigint;
  pending_removed integer;
  preserve_status boolean;
begin
  applied := false;
  added := 0;
  modified := 0;
  removed := 0;
  accounts_imported := 0;

  select item.*
    into target_item
    from public.plaid_items item
   where item.id = p_item_id
     and item.household_id = p_household_id
   for update;

  if not found then
    raise exception 'The connection no longer exists' using errcode = 'MTS02';
  end if;
  if target_item.transactions_cursor is distinct from p_start_cursor then
    return next;
    return;
  end if;

  -- An Item event observed after the provider request began stays authoritative.
  preserve_status := target_item.updated_at > p_started_at and target_item.status <> 'good';
  if preserve_status and target_item.status = 'revoked' then
    raise exception 'The bank revoked access during sync' using errcode = 'MTS01';
  end if;

  with imported as (
    insert into public.accounts (
      household_id, owner_user_id, visibility, plaid_item_id, plaid_account_id,
      name, official_name, mask, type, subtype, currency, current_balance_cents,
      available_balance_cents, limit_cents, is_asset, is_manual
    )
    select
      p_household_id, target_item.owner_user_id, 'private', p_item_id, a.plaid_account_id,
      a.name, a.official_name, a.mask, a.type, a.subtype, a.currency,
      a.current_balance_cents, a.available_balance_cents, a.limit_cents, a.is_asset, false
    from jsonb_to_recordset(p_accounts) as a(
      plaid_account_id text, name text, official_name text, mask text, type public.account_type,
      subtype text, currency text, current_balance_cents bigint, available_balance_cents bigint,
      limit_cents bigint, is_asset boolean
    )
    on conflict (plaid_item_id, plaid_account_id) do nothing
    returning id, current_balance_cents
  )
  insert into public.account_balances (household_id, account_id, date, balance_cents)
  select p_household_id, imported.id, (now() at time zone household.timezone)::date,
         imported.current_balance_cents
    from imported
    join public.households household on household.id = p_household_id
  on conflict (account_id, date) do nothing;
  get diagnostics accounts_imported = row_count;

  -- Resolve cosmetic merchant data inside the Item transaction too, so a stale
  -- request cannot publish merchants for ledger rows it never committed.
  insert into public.merchants (household_id, name, logo_url)
  select distinct on (lower(c.merchant_name))
         p_household_id, c.merchant_name, c.merchant_logo
    from jsonb_to_recordset(p_changes) as c(
      merchant_name text, merchant_logo text, plaid_account_id text
    )
    join public.accounts account
      on account.plaid_item_id = p_item_id
     and account.plaid_account_id = c.plaid_account_id
     and account.deleted_at is null
   where nullif(c.merchant_name, '') is not null
     and not exists (
       select 1 from public.merchants m
        where m.household_id = p_household_id and lower(m.name) = lower(c.merchant_name)
     )
   order by lower(c.merchant_name), c.merchant_name, c.merchant_logo nulls last
  on conflict (household_id, name) do nothing;

  for incoming in
    select *
      from jsonb_to_recordset(p_changes) as change(
        plaid_transaction_id text, pending_transaction_id text, plaid_account_id text,
        date date, authorized_date date, amount_cents bigint, currency text,
        original_description text, merchant_name text, merchant_logo text,
        rule_merchant_id uuid, category_id uuid, needs_review boolean,
        is_pending boolean, plaid_category jsonb, operation text
      )
     order by change.is_pending desc
  loop
    select account.*
      into target_account
      from public.accounts account
     where account.plaid_item_id = p_item_id
       and account.household_id = p_household_id
       and account.plaid_account_id = incoming.plaid_account_id
     for update;

    if not found then
      raise exception 'A Plaid account could not be resolved' using errcode = 'P0002';
    end if;
    -- An account the user removed has a durable provider-id tombstone.
    if target_account.deleted_at is not null then continue; end if;

    select transaction.*
      into current_transaction
      from public.transactions transaction
     where transaction.plaid_transaction_id = incoming.plaid_transaction_id
       and transaction.account_id = target_account.id
     for update;

    if incoming.pending_transaction_id is not null and not incoming.is_pending then
      select transaction.*
        into pending_transaction
        from public.transactions transaction
       where transaction.plaid_transaction_id = incoming.pending_transaction_id
         and transaction.account_id = target_account.id
         and transaction.is_pending
       for update;
    else
      pending_transaction := null;
    end if;

    if incoming.rule_merchant_id is null then
      select merchant.id into bank_merchant_id
        from public.merchants merchant
       where merchant.household_id = p_household_id
         and lower(merchant.name) = lower(incoming.merchant_name)
       order by (merchant.name = incoming.merchant_name) desc, merchant.id
       limit 1;
    else
      bank_merchant_id := incoming.rule_merchant_id;
    end if;

    if current_transaction.id is null and pending_transaction.id is not null then
      -- Keep Mintea's UUID so tags, splits, and references survive posting.
      current_transaction := pending_transaction;
    elsif current_transaction.id is not null and pending_transaction.id is not null
        and current_transaction.id <> pending_transaction.id then
      -- A prior, non-atomic sync may already have inserted the posted row.
      -- Preserve both copies' existing edits where they can coexist.
      insert into public.transaction_tags (household_id, transaction_id, tag_id)
      select p_household_id, current_transaction.id, tag.tag_id
        from public.transaction_tags tag
       where tag.transaction_id = pending_transaction.id
      on conflict (transaction_id, tag_id) do nothing;

      if pending_transaction.has_splits and not current_transaction.has_splits
          and current_transaction.deleted_at is null and current_transaction.transfer_pair_id is null then
        update public.transactions child
           set parent_id = current_transaction.id, date = current_transaction.date,
               is_pending = current_transaction.is_pending, currency = current_transaction.currency
         where child.parent_id = pending_transaction.id;
      end if;

      update public.transactions pending
         set deleted_at = coalesce(pending.deleted_at, now())
       where pending.id = pending_transaction.id;
    end if;

    if current_transaction.id is not null then
      -- Preserve an existing add from a replay. A modification and a pending
      -- row becoming posted still refresh the provider-owned fields.
      if incoming.operation = 'added' and pending_transaction.id is null
          and current_transaction.plaid_pending_removed_at is null then
        continue;
      end if;

      update public.transactions transaction
         set plaid_transaction_id = incoming.plaid_transaction_id,
             date = case when transaction.date_overridden then transaction.date else incoming.date end,
             amount_cents = case when transaction.amount_overridden then transaction.amount_cents else incoming.amount_cents end,
             currency = case when transaction.amount_overridden then transaction.currency else incoming.currency end,
             authorized_date = incoming.authorized_date,
             original_description = incoming.original_description,
             is_pending = incoming.is_pending,
             plaid_category = incoming.plaid_category,
             merchant_id = case
               when pending_transaction.id is not null and not transaction.merchant_overridden
                 then coalesce(bank_merchant_id, transaction.merchant_id)
               else transaction.merchant_id end,
             merchant_overridden = transaction.merchant_overridden or
               (pending_transaction.id is not null and incoming.rule_merchant_id is not null),
             notes = coalesce(transaction.notes, pending_transaction.notes),
             needs_review = transaction.needs_review or transaction.currency <> incoming.currency,
             deleted_at = case
               when transaction.deleted_at = transaction.plaid_pending_removed_at then null
               else transaction.deleted_at end,
             plaid_pending_removed_at = null
       where transaction.id = current_transaction.id
       returning transaction.* into current_transaction;
      modified := modified + 1;
    else
      -- A modified row may be absent after an earlier failed sync. Current
      -- provider fields are sufficient to repair that gap as a fresh insert.
      insert into public.transactions (
        household_id, account_id, plaid_transaction_id, date, authorized_date,
        amount_cents, currency, merchant_id, description, original_description,
        category_id, needs_review, is_pending, merchant_overridden, plaid_category
      ) values (
        p_household_id, target_account.id, incoming.plaid_transaction_id, incoming.date,
        incoming.authorized_date, incoming.amount_cents, incoming.currency,
        bank_merchant_id, coalesce(nullif(incoming.merchant_name, ''), incoming.original_description),
        incoming.original_description, incoming.category_id, incoming.needs_review,
        incoming.is_pending, incoming.rule_merchant_id is not null, incoming.plaid_category
      );
      added := added + 1;
      continue;
    end if;

    live_id := current_transaction.id;

    if current_transaction.has_splits and current_transaction.deleted_at is null then
      -- Child reporting state follows the posted parent even on deployments
      -- whose original split trigger only propagated the date.
      update public.transactions child
         set is_pending = current_transaction.is_pending, currency = current_transaction.currency
       where child.parent_id = live_id
         and (child.is_pending is distinct from current_transaction.is_pending
           or child.currency is distinct from current_transaction.currency);

      select current_transaction.amount_cents - coalesce(sum(child.amount_cents), 0)
        into adjustment_cents
        from public.transactions child
       where child.parent_id = live_id
         and not child.plaid_split_adjustment
         and child.deleted_at is null;

      if adjustment_cents = 0 then
        delete from public.transactions child
         where child.parent_id = live_id and child.plaid_split_adjustment;
      else
        insert into public.transactions (
          household_id, account_id, parent_id, date, amount_cents, currency,
          description, is_pending, is_hidden, needs_review, plaid_split_adjustment
        ) values (
          p_household_id, target_account.id, live_id, current_transaction.date,
          adjustment_cents, current_transaction.currency, 'Bank amount adjustment',
          current_transaction.is_pending, current_transaction.is_hidden, false, true
        )
        on conflict (parent_id) where plaid_split_adjustment do update
          set amount_cents = excluded.amount_cents, is_pending = excluded.is_pending,
              is_hidden = excluded.is_hidden, currency = excluded.currency;

        update public.transactions set needs_review = true where id = live_id;
      end if;
    end if;
  end loop;

  -- Pending removal can arrive before its posted replacement in a separate
  -- delta. Keep the pending row out of the ledger without losing its edits.
  update public.transactions transaction
     set deleted_at = now(), plaid_pending_removed_at = now()
    from public.accounts account
   where account.plaid_item_id = p_item_id
     and transaction.account_id = account.id
     and transaction.plaid_transaction_id = any(p_removed)
     and transaction.deleted_at is null
     and transaction.is_pending;
  get diagnostics pending_removed = row_count;

  -- Older clients could create posted-looking children for a pending parent.
  -- A provider-side pending removal should take those allocations out of
  -- cash flow as well while the in-place posting reference remains available.
  update public.transactions child
     set is_pending = true
    from public.transactions parent
    join public.accounts account on account.id = parent.account_id
   where account.plaid_item_id = p_item_id
     and parent.plaid_transaction_id = any(p_removed)
     and parent.plaid_pending_removed_at = now()
     and child.parent_id = parent.id
     and not child.is_pending;

  delete from public.transactions transaction using public.accounts account
   where account.plaid_item_id = p_item_id
     and transaction.account_id = account.id
     and transaction.plaid_transaction_id = any(p_removed)
     and transaction.deleted_at is null
     and not transaction.is_pending;
  get diagnostics removed = row_count;
  removed := removed + pending_removed;

  update public.plaid_items item
     set transactions_cursor = p_next_cursor,
         last_synced_at = greatest(item.last_synced_at, clock_timestamp()),
         status = case when preserve_status then item.status else 'good' end,
         error_code = case when preserve_status then item.error_code else null end,
         error_message = case when preserve_status then item.error_message else null end
   where item.id = p_item_id;

  applied := true;
  return next;
end;
$$;

revoke all on function public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
  from public, anon, authenticated;
do $$
begin
  -- Standalone Postgres development can run migrations without Supabase's
  -- service role. In Supabase this role is the sole API caller of the RPC.
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
      to service_role;
  end if;
end;
$$;
