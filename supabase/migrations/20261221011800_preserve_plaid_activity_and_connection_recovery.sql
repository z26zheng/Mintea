-- Provider-removed posted activity remains outside the ledger until the
-- provider returns it. Its identity and customer annotations survive.
alter table public.transactions add column plaid_removed_at timestamptz;
create index transactions_plaid_removed_at_idx on public.transactions(plaid_removed_at) where plaid_removed_at is not null;

create function public.guard_plaid_posted_removal()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.plaid_removed_at is not null and
    (tg_op = 'INSERT' or new.plaid_removed_at is distinct from old.plaid_removed_at
      or new.deleted_at is distinct from old.deleted_at)
  then raise exception 'Bank removal markers are managed by sync' using errcode = '42501'; end if;
  if current_user = 'authenticated' and tg_op = 'UPDATE'
    and new.plaid_removed_at is distinct from old.plaid_removed_at
  then raise exception 'Bank removal markers are managed by sync' using errcode = '42501'; end if;
  return new;
end;
$$;
create trigger transactions_guard_plaid_posted_removal
before insert or update of plaid_removed_at, deleted_at on public.transactions
for each row execute function public.guard_plaid_posted_removal();
revoke all on function public.guard_plaid_posted_removal() from public, anon, authenticated;

create or replace function public.clear_family_transaction_attribution_scope()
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
      or (new.deleted_at is not null and new.deleted_at is distinct from new.plaid_pending_removed_at
                and new.deleted_at is distinct from new.plaid_removed_at) then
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
  posting_pending boolean;
  apply_rule_merchant boolean;
  apply_rule_category boolean;
  live_id uuid;
  bank_merchant_id uuid;
  cleanup_rule public.transaction_rules%rowtype;
  adjustment_cents bigint;
  pending_removed integer;
  provider_removed_at timestamptz := clock_timestamp();
  archived_split_at timestamptz;
  restoring_posted boolean;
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
  if target_item.disconnect_requested_at is not null then
    raise exception 'This connection is disconnecting' using errcode = 'MTS02';
  end if;
  if target_item.transactions_cursor is distinct from p_start_cursor then
    return next;
    return;
  end if;

  -- An Item event observed after the provider request began stays authoritative.
  preserve_status := target_item.updated_at > p_started_at and target_item.status <> 'good';
  if target_item.status = 'revoked' then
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

  for incoming in
    select *
      from jsonb_to_recordset(p_changes) as change(
        plaid_transaction_id text, pending_transaction_id text, plaid_account_id text,
        date date, authorized_date date, amount_cents bigint, currency text,
        original_description text, merchant_name text, merchant_logo text,
        bank_category_id uuid,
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

    archived_split_at := null;
    posting_pending := not incoming.is_pending and (pending_transaction.id is not null
      or coalesce(current_transaction.is_pending, false));

    -- Resolve the rule from the locked target account. Older Edge clients
    -- still send precomputed rule fields during rollout. Discard those fields.
    select rule.* into cleanup_rule
      from public.transaction_rules rule
     where rule.account_id = target_account.id
       and rule.match_description_normalized = public.normalize_transaction_match(incoming.original_description)
       and rule.household_id = target_account.household_id
       and not incoming.is_pending
       and coalesce(incoming.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
       and public.transaction_rule_allowed_category(incoming.bank_category_id)
       and (current_transaction.id is null or (
         (current_transaction.deleted_at is null or current_transaction.deleted_at = current_transaction.plaid_pending_removed_at)
         and not current_transaction.is_hidden and not current_transaction.has_splits
         and current_transaction.transfer_pair_id is null and not current_transaction.amount_overridden
         and public.transaction_rule_allowed_category(current_transaction.category_id)
       ))
       and (pending_transaction.id is null or (
         (pending_transaction.deleted_at is null or pending_transaction.deleted_at = pending_transaction.plaid_pending_removed_at)
         and not pending_transaction.is_hidden and not pending_transaction.has_splits
         and pending_transaction.transfer_pair_id is null and not pending_transaction.amount_overridden
         and public.transaction_rule_allowed_category(pending_transaction.category_id)
       ))
       and public.transaction_rule_matches(rule, incoming.original_description, incoming.amount_cents, incoming.currency);

    bank_merchant_id := cleanup_rule.merchant_id;

    if current_transaction.id is null and pending_transaction.id is not null then
      -- Keep Mintea's UUID so tags, splits, and references survive posting.
      current_transaction := pending_transaction;
    elsif current_transaction.id is not null and pending_transaction.id is not null
        and current_transaction.id <> pending_transaction.id then
      -- A prior, non-atomic sync may already have inserted the posted row.
      -- Preserve both copies' existing edits where they can coexist.
      insert into public.transaction_rule_tag_removals(transaction_id, tag_id)
      select current_transaction.id, removal.tag_id
      from public.transaction_rule_tag_removals removal
      where removal.transaction_id = pending_transaction.id and not exists (
        select 1 from public.transaction_tags tag where tag.transaction_id = current_transaction.id and tag.tag_id = removal.tag_id
      )
      on conflict do nothing;
      insert into public.transaction_tags (household_id, transaction_id, tag_id)
      select p_household_id, current_transaction.id, tag.tag_id
        from public.transaction_tags tag
       where tag.transaction_id = pending_transaction.id
         and public.transaction_rule_tag_needed(current_transaction.id, tag.tag_id)
      on conflict (transaction_id, tag_id) do nothing;

      if pending_transaction.has_splits and not current_transaction.has_splits
          and current_transaction.deleted_at is null and current_transaction.transfer_pair_id is null then
        update public.transactions child
           set parent_id = current_transaction.id, date = current_transaction.date,
               is_pending = current_transaction.is_pending, currency = current_transaction.currency
         where child.parent_id = pending_transaction.id;
      end if;

      -- When an older sync left both copies, retain explicit choices from the
      -- pending row unless the posted copy already has its own user choice.
      if pending_transaction.deleted_at is null or
          pending_transaction.deleted_at = pending_transaction.plaid_pending_removed_at then
        if not current_transaction.review_overridden and (pending_transaction.review_overridden
          or (pending_transaction.category_overridden and not current_transaction.category_overridden)) then
          current_transaction.needs_review := pending_transaction.needs_review;
          current_transaction.review_overridden := pending_transaction.review_overridden;
        end if;
        if pending_transaction.merchant_overridden and not current_transaction.merchant_overridden then
          current_transaction.merchant_id := pending_transaction.merchant_id;
          current_transaction.merchant_overridden := true;
        end if;
        if pending_transaction.category_overridden and not current_transaction.category_overridden then
          current_transaction.category_id := pending_transaction.category_id;
          current_transaction.category_overridden := true;
        end if;
      end if;

      update public.transactions pending
         set deleted_at = coalesce(pending.deleted_at, now())
       where pending.id = pending_transaction.id;
    end if;

    if current_transaction.id is not null then
      -- Preserve an existing add from a replay. A modification and a pending
      -- row becoming posted still refresh the provider-owned fields.
      restoring_posted := current_transaction.plaid_removed_at is not null
        and current_transaction.deleted_at = current_transaction.plaid_removed_at;
      archived_split_at := case when restoring_posted then current_transaction.plaid_removed_at end;
      if incoming.operation = 'added' and not posting_pending and not restoring_posted
          and current_transaction.plaid_pending_removed_at is null then
        continue;
      end if;

      if posting_pending and not current_transaction.merchant_overridden
          and bank_merchant_id is null then
        bank_merchant_id := (public.resolve_account_merchant(
          p_household_id, target_account.id, incoming.merchant_name, incoming.merchant_logo
        )).id;
      end if;

      apply_rule_merchant := posting_pending and cleanup_rule.merchant_id is not null and not current_transaction.merchant_overridden;
      apply_rule_category := posting_pending and cleanup_rule.category_id is not null and current_transaction.needs_review
        and not current_transaction.category_overridden
        and (current_transaction.category_id is null or current_transaction.category_id is not distinct from incoming.bank_category_id);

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
               when current_transaction.merchant_overridden then current_transaction.merchant_id
               when posting_pending then coalesce(bank_merchant_id, transaction.merchant_id)
               else transaction.merchant_id end,
             merchant_overridden = current_transaction.merchant_overridden or apply_rule_merchant,
             category_id = case when apply_rule_category then cleanup_rule.category_id else current_transaction.category_id end,
             category_overridden = current_transaction.category_overridden,
             notes = coalesce(transaction.notes, pending_transaction.notes),
             needs_review = transaction.currency <> incoming.currency or (
               current_transaction.needs_review and (
                 current_transaction.category_overridden or current_transaction.review_overridden
                 or not (apply_rule_merchant or apply_rule_category)
               )
             ),
             review_overridden = current_transaction.review_overridden,
             deleted_at = case
               when transaction.deleted_at = transaction.plaid_pending_removed_at or restoring_posted then null
               else transaction.deleted_at end,
             plaid_pending_removed_at = null,
             plaid_removed_at = null
       where transaction.id = current_transaction.id
       returning transaction.* into current_transaction;
      modified := modified + 1;
    else
      -- A modified row may be absent after an earlier failed sync. Current
      -- provider fields are sufficient to repair that gap as a fresh insert.
      if bank_merchant_id is null then
        bank_merchant_id := (public.resolve_account_merchant(
          p_household_id, target_account.id, incoming.merchant_name, incoming.merchant_logo
        )).id;
      end if;

      insert into public.transactions (
        household_id, account_id, plaid_transaction_id, date, authorized_date,
        amount_cents, currency, merchant_id, description, original_description,
        category_id, needs_review, is_pending, merchant_overridden, plaid_category
      ) values (
        p_household_id, target_account.id, incoming.plaid_transaction_id, incoming.date,
        incoming.authorized_date, incoming.amount_cents, incoming.currency,
        bank_merchant_id, coalesce(nullif(incoming.merchant_name, ''), incoming.original_description),
        incoming.original_description,
        coalesce(cleanup_rule.category_id, incoming.bank_category_id),
        cleanup_rule.merchant_id is null and cleanup_rule.category_id is null,
        incoming.is_pending, cleanup_rule.merchant_id is not null, incoming.plaid_category
      ) returning * into current_transaction;
      if cleanup_rule.tag_id is not null then
        insert into public.transaction_tags(household_id, transaction_id, tag_id)
        select p_household_id, current_transaction.id, tag.id from public.tags tag
        where tag.id = cleanup_rule.tag_id and tag.household_id = p_household_id
        on conflict do nothing;
      end if;
      added := added + 1;
      continue;
    end if;

    live_id := current_transaction.id;
    if archived_split_at is not null then
      -- A provider repost restores only allocations archived with this parent.
      -- User-removed children stay removed.
      update public.transactions child set deleted_at = null, plaid_removed_at = null
      where child.parent_id = live_id and child.household_id = p_household_id and child.account_id = target_account.id
        and child.plaid_removed_at = archived_split_at and child.deleted_at = archived_split_at;
      select * into current_transaction from public.transactions transaction where transaction.id = live_id;
    end if;
    if posting_pending and current_transaction.deleted_at is null
      and public.transaction_rule_tag_needed(live_id, cleanup_rule.tag_id) then
      insert into public.transaction_tags(household_id, transaction_id, tag_id)
      select p_household_id, live_id, tag.id from public.tags tag
      where tag.id = cleanup_rule.tag_id and tag.household_id = p_household_id
      on conflict do nothing;
    end if;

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

  -- Provider removal can be followed by a new add of the same provider ID.
  -- Keep the Mintea identity and annotations while hiding it from the ledger.
  with archived as (
    update public.transactions transaction
       set deleted_at = provider_removed_at, plaid_removed_at = provider_removed_at
      from public.accounts account
     where account.plaid_item_id = p_item_id and account.household_id = p_household_id
       and transaction.account_id = account.id and transaction.household_id = p_household_id
       and transaction.plaid_transaction_id = any(p_removed) and transaction.parent_id is null
       and transaction.deleted_at is null and not transaction.is_pending
    returning transaction.id
  )
  select count(*)::integer into removed from archived;
  update public.transactions child set deleted_at = provider_removed_at, plaid_removed_at = provider_removed_at
    from public.transactions parent
   where parent.plaid_removed_at = provider_removed_at and parent.deleted_at = provider_removed_at
     and child.parent_id = parent.id and child.household_id = parent.household_id and child.account_id = parent.account_id
     and child.deleted_at is null;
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

-- An interrupted disconnect can be resumed with its reviewed disposition.
-- This exposes only the caller's pending Items and keeps the receipt private.
create function public.get_plaid_disconnect_progress()
returns table (item_id uuid, mode text)
language sql stable security definer set search_path = '' as $$
  select receipt.item_id, receipt.mode
  from public.plaid_disconnect_receipts receipt
  join public.plaid_items item on item.id = receipt.item_id
    and item.household_id = receipt.household_id and item.owner_user_id = receipt.owner_user_id
  join public.profiles profile on profile.id = receipt.owner_user_id and profile.household_id = receipt.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where receipt.owner_user_id = (select auth.uid()) and (select public.financial_mfa_authorized())
    and receipt.completed_at is null and item.disconnect_requested_at is not null
  order by receipt.item_id;
$$;
revoke all on function public.get_plaid_disconnect_progress() from public, anon;
grant execute on function public.get_plaid_disconnect_progress() to authenticated;
