-- Only comparable bank imports supply evidence that two ledger rows overlap.
-- Manual and CSV activity moves intact, even when the labels and amounts agree.
create function public.duplicate_account_overlap(p_source_account_id uuid, p_destination_account_id uuid)
returns table (source_id uuid, destination_id uuid)
language sql stable set search_path = '' as $$
  with bank_rows as (
    select transaction.id, transaction.account_id, transaction.date, transaction.amount_cents,
      transaction.currency, transaction.is_pending,
      public.normalize_transaction_match(transaction.original_description) as bank_description,
      row_number() over (partition by transaction.account_id, transaction.date, transaction.amount_cents,
        transaction.currency, transaction.is_pending, public.normalize_transaction_match(transaction.original_description)
        order by transaction.created_at, transaction.id) as occurrence
    from public.transactions transaction
    where transaction.account_id in (p_source_account_id, p_destination_account_id)
      and transaction.deleted_at is null and transaction.parent_id is null
      and transaction.plaid_transaction_id is not null
      and not transaction.date_overridden and not transaction.amount_overridden
      and public.normalize_transaction_match(transaction.original_description) <> ''
  )
  select source.id, destination.id from bank_rows source join bank_rows destination
    using (date, amount_cents, currency, is_pending, bank_description, occurrence)
  where source.account_id = p_source_account_id and destination.account_id = p_destination_account_id;
$$;
revoke all on function public.duplicate_account_overlap(uuid, uuid) from public, anon, authenticated;

create or replace function public.account_merge_counts(
  p_source_account_id uuid,
  p_destination_account_id uuid
)
returns table (
  source_transaction_count bigint,
  overlapping_transaction_count bigint,
  transaction_count_to_move bigint,
  source_balance_count bigint,
  balance_dates_to_copy bigint,
  source_item_will_be_empty boolean
)
language plpgsql
stable
set search_path = ''
as $$
declare
  source_account public.accounts%rowtype;
  destination_account public.accounts%rowtype;
  same_institution boolean;
begin
  if p_source_account_id = p_destination_account_id then
    raise exception 'Choose two different accounts' using errcode = '22023';
  end if;

  select *
    into source_account
    from public.accounts
   where id = p_source_account_id
     and deleted_at is null
     and household_id in (select public.current_household_ids());

  if not found then
    raise exception 'Source account not found' using errcode = 'P0002';
  end if;

  select *
    into destination_account
    from public.accounts
   where id = p_destination_account_id
     and deleted_at is null
     and household_id in (select public.current_household_ids());

  if not found then
    raise exception 'Destination account not found' using errcode = 'P0002';
  end if;

  if source_account.household_id <> destination_account.household_id
     or source_account.type <> destination_account.type
     or source_account.currency <> destination_account.currency
     or source_account.is_asset <> destination_account.is_asset then
    raise exception 'These accounts are not safe to merge' using errcode = '22023';
  end if;

  if source_account.is_manual
     or destination_account.is_manual
     or source_account.plaid_item_id is null
     or destination_account.plaid_item_id is null
     or source_account.plaid_item_id = destination_account.plaid_item_id
     or source_account.mask is null
     or destination_account.mask is null
     or regexp_replace(lower(source_account.mask), '[^a-z0-9]+', '', 'g')
        <> regexp_replace(lower(destination_account.mask), '[^a-z0-9]+', '', 'g') then
    raise exception 'Only matching linked accounts can be merged'
      using errcode = '22023';
  end if;

  select (
    case
      when source_item.plaid_institution_id is not null
       and destination_item.plaid_institution_id is not null
        then source_item.plaid_institution_id = destination_item.plaid_institution_id
      else
        regexp_replace(
          lower(coalesce(source_item.institution_name, '')),
          '[^a-z0-9]+',
          '',
          'g'
        ) <> ''
        and regexp_replace(
          lower(coalesce(source_item.institution_name, '')),
          '[^a-z0-9]+',
          '',
          'g'
        ) = regexp_replace(
          lower(coalesce(destination_item.institution_name, '')),
          '[^a-z0-9]+',
          '',
          'g'
        )
    end
  )
    into same_institution
    from public.plaid_items source_item
    join public.plaid_items destination_item
      on destination_item.id = destination_account.plaid_item_id
   where source_item.id = source_account.plaid_item_id;

  if not coalesce(same_institution, false) then
    raise exception 'The accounts are from different institutions'
      using errcode = '22023';
  end if;

  return query
  with transaction_counts as (
    select
      (select count(*) from public.transactions transaction
        where transaction.account_id = p_source_account_id and transaction.parent_id is null and transaction.deleted_at is null) as source_count,
      (select count(*) from public.duplicate_account_overlap(p_source_account_id, p_destination_account_id)) as overlap_count
  ),
  balance_counts as (
    select
      count(*)::bigint as source_count,
      count(*) filter (
        where not exists (
          select 1
          from public.account_balances destination_balance
          where destination_balance.account_id = p_destination_account_id
            and destination_balance.date = source_balance.date
        )
      )::bigint as missing_count
    from public.account_balances source_balance
    where source_balance.account_id = p_source_account_id
  )
  select
    transaction_counts.source_count,
    transaction_counts.overlap_count,
    transaction_counts.source_count - transaction_counts.overlap_count,
    balance_counts.source_count,
    balance_counts.missing_count,
    source_account.plaid_item_id is not null
      and not exists (
        select 1
        from public.accounts sibling
        where sibling.plaid_item_id = source_account.plaid_item_id
          and sibling.id <> source_account.id
          and sibling.deleted_at is null
      )
  from transaction_counts
  cross join balance_counts;
end;
$$;

create or replace function public.move_verified_duplicate_data(
  p_source_account_id uuid,
  p_destination_account_id uuid
)
returns table (
  source_transaction_count bigint,
  overlapping_transaction_count bigint,
  transaction_count_to_move bigint,
  source_balance_count bigint,
  balance_dates_to_copy bigint,
  source_item_will_be_empty boolean
)
language plpgsql
set search_path = ''
as $$
declare
  source_account public.accounts%rowtype;
  destination_account public.accounts%rowtype;
  preview record;
  locked_account_count integer;
  source_duplicate_ids uuid[] := array[]::uuid[];
  destination_duplicate_ids uuid[] := array[]::uuid[];
  archived_at timestamptz := now();
begin
  -- Lock first, then validate. Doing this in the opposite order leaves a small
  -- race where an account can change between the safety check and the lock.
  perform 1
    from public.accounts
   where id in (p_source_account_id, p_destination_account_id)
     and household_id in (select public.current_household_ids())
   order by id
   for update;

  get diagnostics locked_account_count = row_count;
  if locked_account_count <> 2 then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;

  select *
    into preview
    from public.account_merge_preview(
      p_source_account_id,
      p_destination_account_id
    );

  select *
    into source_account
    from public.accounts
   where id = p_source_account_id
     and deleted_at is null;

  select *
    into destination_account
    from public.accounts
   where id = p_destination_account_id
     and deleted_at is null;

  if source_account.id is null or destination_account.id is null then
    raise exception 'An account changed before the merge could finish'
      using errcode = '40001';
  end if;

  select coalesce(array_agg(source_id order by source_id), array[]::uuid[]),
         coalesce(array_agg(destination_id order by source_id), array[]::uuid[])
    into source_duplicate_ids, destination_duplicate_ids
    from public.duplicate_account_overlap(p_source_account_id, p_destination_account_id);

  -- Keep destination edits, while filling genuinely missing metadata and
  -- retaining the safest combined visibility/review state.
  with pairs as (
    select
      source.id as source_id,
      destination.id as destination_id
    from unnest(source_duplicate_ids) with ordinality source(id, position)
    join unnest(destination_duplicate_ids) with ordinality destination(id, position)
      using (position)
  )
  update public.transactions destination
     set notes = coalesce(destination.notes, source.notes),
         category_id = case when destination.category_overridden then destination.category_id else coalesce(destination.category_id, source.category_id) end,
         merchant_id = case when destination.merchant_overridden then destination.merchant_id else coalesce(destination.merchant_id, source.merchant_id) end,
         is_hidden = destination.is_hidden or source.is_hidden,
         needs_review = destination.needs_review and source.needs_review,
         description = case
           when destination.description = coalesce(
             destination.original_description,
             destination.description
           )
            and source.description is distinct from coalesce(
              source.original_description,
              source.description
            )
             then source.description
           else destination.description
         end
    from pairs
    join public.transactions source on source.id = pairs.source_id
   where destination.id = pairs.destination_id;

  insert into public.transaction_rule_tag_removals (transaction_id, tag_id)
  select destination.id, removal.tag_id
  from unnest(source_duplicate_ids, destination_duplicate_ids) pair(source_id, destination_id)
  join public.transaction_rule_tag_removals removal on removal.transaction_id = pair.source_id
  join public.transactions destination on destination.id = pair.destination_id
  where not exists (select 1 from public.transaction_tags tag where tag.transaction_id = destination.id and tag.tag_id = removal.tag_id)
  on conflict do nothing;

  with pairs as (
    select
      source.id as source_id,
      destination.id as destination_id
    from unnest(source_duplicate_ids) with ordinality source(id, position)
    join unnest(destination_duplicate_ids) with ordinality destination(id, position)
      using (position)
  )
  insert into public.transaction_tags (household_id, transaction_id, tag_id)
  select
    destination.household_id,
    pairs.destination_id,
    source_tag.tag_id
  from pairs
  join public.transactions destination on destination.id = pairs.destination_id
  join public.transaction_tags source_tag
    on source_tag.transaction_id = pairs.source_id
  where public.transaction_rule_tag_needed(destination.id, source_tag.tag_id)
  on conflict (transaction_id, tag_id) do nothing;

  -- Preserve an existing source transfer only when the destination duplicate
  -- is not already paired; otherwise unlink the archived side cleanly.
  with pairs as (
    select
      source.id as source_id,
      destination.id as destination_id
    from unnest(source_duplicate_ids) with ordinality source(id, position)
    join unnest(destination_duplicate_ids) with ordinality destination(id, position)
      using (position)
  ),
  transferable as (
    select
      pairs.source_id,
      pairs.destination_id,
      source.transfer_pair_id
    from pairs
    join public.transactions source on source.id = pairs.source_id
    join public.transactions destination on destination.id = pairs.destination_id
    join public.transactions counterpart on counterpart.id = source.transfer_pair_id
    where source.transfer_pair_id is not null
      and destination.transfer_pair_id is null
      and counterpart.deleted_at is null
      and counterpart.account_id <> p_destination_account_id
  )
  update public.transactions counterpart
     set transfer_pair_id = transferable.destination_id
    from transferable
   where counterpart.id = transferable.transfer_pair_id;

  with pairs as (
    select
      source.id as source_id,
      destination.id as destination_id
    from unnest(source_duplicate_ids) with ordinality source(id, position)
    join unnest(destination_duplicate_ids) with ordinality destination(id, position)
      using (position)
  )
  update public.transactions destination
     set transfer_pair_id = source.transfer_pair_id
    from pairs
    join public.transactions source on source.id = pairs.source_id
    join public.transactions counterpart on counterpart.id = source.transfer_pair_id
   where destination.id = pairs.destination_id
     and destination.transfer_pair_id is null
     and source.transfer_pair_id is not null
     and counterpart.deleted_at is null
      and counterpart.account_id <> p_destination_account_id;

  update public.transactions counterpart
     set transfer_pair_id = null
   where counterpart.transfer_pair_id = any(source_duplicate_ids);

  insert into public.account_balances (
    household_id,
    account_id,
    date,
    balance_cents
  )
  select
    source_balance.household_id,
    p_destination_account_id,
    source_balance.date,
    source_balance.balance_cents
  from public.account_balances source_balance
  where source_balance.account_id = p_source_account_id
  on conflict (account_id, date) do nothing;

  -- A unique source transaction can keep its transfer when the counterpart is
  -- still on a different account after the move. If the counterpart already
  -- lives on the destination account, unlink both rows first so the merge
  -- cannot create an impossible same-account transfer.
  with invalid_pair_ids as (
    select source.id
    from public.transactions source
    join public.transactions counterpart
      on counterpart.id = source.transfer_pair_id
    where source.account_id = p_source_account_id
      and source.deleted_at is null
      and source.transfer_pair_id is not null
      and not (source.id = any(source_duplicate_ids))
      and counterpart.account_id = p_destination_account_id

    union

    select source.transfer_pair_id
    from public.transactions source
    join public.transactions counterpart
      on counterpart.id = source.transfer_pair_id
    where source.account_id = p_source_account_id
      and source.deleted_at is null
      and source.transfer_pair_id is not null
      and not (source.id = any(source_duplicate_ids))
      and counterpart.account_id = p_destination_account_id
  )
  update public.transactions transaction
     set transfer_pair_id = null
   where transaction.id in (select id from invalid_pair_ids);

  -- Move unique roots and their children. Overlapping roots and their split
  -- children remain on the archived account as a recoverable tombstone.
  update public.transactions transaction
     set account_id = p_destination_account_id
   where transaction.account_id = p_source_account_id
     and transaction.deleted_at is null
     and not (transaction.id = any(source_duplicate_ids))
     and (
       transaction.parent_id is null
       or not (transaction.parent_id = any(source_duplicate_ids))
     );

  update public.transactions transaction
     set deleted_at = coalesce(transaction.deleted_at, archived_at),
         is_hidden = true,
         transfer_pair_id = null
   where transaction.account_id = p_source_account_id
     and (
       transaction.id = any(source_duplicate_ids)
       or transaction.parent_id = any(source_duplicate_ids)
     );

  update public.accounts
     set deleted_at = archived_at,
         is_hidden = true,
         include_in_net_worth = false,
         merged_into_account_id = p_destination_account_id,
         merged_at = archived_at,
         merged_by_user_id = auth.uid()
   where id = p_source_account_id;

  return query
  select
    preview.source_transaction_count,
    preview.overlapping_transaction_count,
    preview.transaction_count_to_move,
    preview.source_balance_count,
    preview.balance_dates_to_copy,
    preview.source_item_will_be_empty;
end;
$$;

-- The response contains a fingerprint of the facts the owner reviewed. The
-- writer recalculates it under the same locks used for sync and receipt writes.
create function public.review_duplicate_account_merge(p_source_account_id uuid, p_destination_account_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  source public.accounts%rowtype;
  destination public.accounts%rowtype;
  impact record;
  review jsonb;
  revision text;
begin
  select * into impact from public.account_merge_preview(p_source_account_id, p_destination_account_id);
  select * into source from public.accounts where id = p_source_account_id;
  select * into destination from public.accounts where id = p_destination_account_id;
  if source.merged_into_account_id is not null or destination.merged_into_account_id is not null then
    raise exception 'One account has already been merged.' using errcode = '22023';
  end if;
  if exists (select 1 from public.plaid_items item where item.id = destination.plaid_item_id and item.status = 'revoked') then
    raise exception 'Reconnect the bank connection you want to keep before merging.' using errcode = '22023';
  end if;

  if exists (select 1 from public.investment_cash_flows where account_id = source.id)
    or exists (select 1 from public.investment_disposals where account_id = source.id)
    or exists (select 1 from public.account_balances balance where balance.account_id = source.id
      and balance.investment_currency is not null and not exists (
        select 1 from public.account_balances kept where kept.account_id = destination.id and kept.date = balance.date
      )) then
    raise exception 'Keep the account with its investment journal, sales, or recorded balance history.' using errcode = '22023';
  end if;

  if exists (select 1 from public.family_transaction_attributions where account_id = source.id)
    or exists (select 1 from public.family_transaction_review_assignments where account_id = source.id)
    or exists (select 1 from public.recurring_bill_plans plan
      where (plan.account_id = source.id or plan.card_account_id = source.id) and plan.user_id <> caller)
    or exists (select 1 from public.savings_goal_account_links link where link.account_id = source.id and link.owner_user_id <> caller)
    or exists (select 1 from public.account_alert_rules alert where alert.account_id = source.id and alert.user_id <> caller) then
    raise exception 'Keep the account with linked Family records, or review those links with your household before merging.' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.transactions pending
    where pending.account_id = source.id and pending.deleted_at is null and pending.is_pending and pending.parent_id is null
      and not exists (select 1 from public.duplicate_account_overlap(source.id, destination.id) pair where pair.source_id = pending.id)
  ) then
    raise exception 'The old account has pending activity that the kept connection cannot finish. Let it post, then review again.' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.transactions entry join public.transactions kept on kept.plaid_transaction_id = entry.plaid_transaction_id
    where entry.account_id = source.id and entry.deleted_at is null and kept.account_id = destination.id
      and not exists (select 1 from public.duplicate_account_overlap(source.id, destination.id) pair where pair.source_id = entry.id)
  ) then
    raise exception 'The connections disagree about a bank transaction. Refresh both accounts before merging.' using errcode = '22023';
  end if;

  if exists (select 1 from public.transactions entry
    left join public.transactions peer on peer.id = entry.transfer_pair_id
    where entry.account_id in (source.id, destination.id) and (
      entry.household_id <> source.household_id or (entry.transfer_pair_id is not null and (
        peer.household_id is distinct from source.household_id or
        peer.account_id not in (select public.current_visible_account_ids())
      ))
    )) or exists (select 1 from public.transactions peer join public.transactions entry on entry.id = peer.transfer_pair_id
      where entry.account_id = source.id and (peer.household_id <> source.household_id
        or peer.account_id not in (select public.current_visible_account_ids()))) then
    raise exception 'Review the transfer links before merging these accounts.' using errcode = '42501';
  end if;

  if exists (select 1 from public.duplicate_account_overlap(source.id, destination.id) pair
    join public.transactions entry on entry.id = pair.source_id where entry.has_splits) then
    raise exception 'Keep the account with the split payment or reconcile its split before merging.' using errcode = '22023';
  end if;
  if exists (select 1 from public.duplicate_account_overlap(source.id, destination.id) pair
      join public.transaction_receipts losing on losing.transaction_id = pair.source_id
      join public.transaction_receipts receipt on receipt.transaction_id in (pair.source_id, pair.destination_id)
      where receipt.state <> 'available' or receipt.owner_user_id <> caller or receipt.household_id <> source.household_id) then
    raise exception 'Review receipts on overlapping transactions before merging.' using errcode = '22023';
  end if;

  review := to_jsonb(impact) || jsonb_build_object(
    'receipts_to_move', (select count(*) from public.duplicate_account_overlap(source.id, destination.id) pair
      join public.transaction_receipts receipt on receipt.transaction_id = pair.source_id and receipt.state = 'available'),
    'transfers_to_unlink', (select count(*) from public.transactions entry
      join public.transactions peer on peer.id = entry.transfer_pair_id
      left join public.duplicate_account_overlap(source.id, destination.id) pair on pair.source_id = entry.id
      left join public.transactions kept on kept.id = pair.destination_id
      where entry.account_id = source.id and entry.deleted_at is null and (peer.account_id = destination.id or kept.transfer_pair_id is not null)),
    'source_rules', (select count(*) from public.transaction_rules rule where rule.account_id = source.id),
    'source_bills', (select count(*) from public.recurring_bill_plans plan where plan.user_id = caller
      and (plan.account_id = source.id or plan.card_account_id = source.id)),
    'source_savings_links', (select count(*) from public.savings_goal_account_links link
      where link.account_id = source.id and link.owner_user_id = caller),
    'source_alerts', (select count(*) from public.account_alert_rules alert where alert.account_id = source.id and alert.user_id = caller)
  );

  select encode(sha256(convert_to(jsonb_build_array(
    review, to_jsonb(source), to_jsonb(destination),
    (select jsonb_agg(jsonb_build_array(item.id, item.updated_at, item.status, item.transactions_cursor) order by item.id)
      from public.plaid_items item where item.id in (source.plaid_item_id, destination.plaid_item_id)),
    (select jsonb_agg(jsonb_build_array(entry.id, entry.account_id, entry.updated_at, entry.transfer_pair_id,
        entry.plaid_transaction_id, entry.deleted_at) order by entry.id)
      from public.transactions entry
      where (entry.account_id in (source.id, destination.id) and entry.deleted_at is null)
        or entry.id in (select own.transfer_pair_id from public.transactions own
          where own.account_id in (source.id, destination.id) and own.deleted_at is null)),
    (select jsonb_agg(to_jsonb(balance) order by balance.account_id, balance.date) from public.account_balances balance
      where balance.account_id in (source.id, destination.id)),
    (select jsonb_agg(to_jsonb(pair) order by pair.source_id) from public.duplicate_account_overlap(source.id, destination.id) pair),
    (select jsonb_agg(to_jsonb(receipt) order by receipt.id)
      from public.transaction_receipts receipt join public.transactions entry on entry.id = receipt.transaction_id
      where entry.account_id in (source.id, destination.id) and entry.deleted_at is null),
    (select jsonb_agg(jsonb_build_array(tag.transaction_id, tag.tag_id) order by tag.transaction_id, tag.tag_id)
      from public.transaction_tags tag join public.transactions entry on entry.id = tag.transaction_id
      where entry.account_id in (source.id, destination.id) and entry.deleted_at is null),
    (select jsonb_agg(jsonb_build_array(removal.transaction_id, removal.tag_id) order by removal.transaction_id, removal.tag_id)
      from public.transaction_rule_tag_removals removal join public.transactions entry on entry.id = removal.transaction_id
      where entry.account_id in (source.id, destination.id) and entry.deleted_at is null),
    (select jsonb_agg(jsonb_build_array(rule.id, rule.updated_at) order by rule.id)
      from public.transaction_rules rule where rule.account_id = source.id),
    (select jsonb_agg(jsonb_build_array(plan.id, plan.updated_at) order by plan.id)
      from public.recurring_bill_plans plan where plan.user_id = caller
        and (plan.account_id = source.id or plan.card_account_id = source.id)),
    (select jsonb_agg(link.goal_id order by link.goal_id) from public.savings_goal_account_links link
      where link.account_id = source.id and link.owner_user_id = caller),
    (select jsonb_agg(to_jsonb(alert)) from public.account_alert_rules alert where alert.account_id = source.id and alert.user_id = caller)
  )::text, 'UTF8')), 'hex') into revision;
  return review || jsonb_build_object('revision', revision);
end;
$$;
revoke all on function public.review_duplicate_account_merge(uuid, uuid) from public, anon;
grant execute on function public.review_duplicate_account_merge(uuid, uuid) to authenticated;

create or replace function public.merge_duplicate_accounts(
  p_source_account_id uuid, p_destination_account_id uuid,
  p_review jsonb default null, p_disconnect_item_id uuid default null
)
returns table (
  source_transaction_count bigint, overlapping_transaction_count bigint, transaction_count_to_move bigint,
  source_balance_count bigint, balance_dates_to_copy bigint, source_item_will_be_empty boolean
)
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  source public.accounts%rowtype;
  destination public.accounts%rowtype;
  current_source uuid;
  current_destination uuid;
  current_review jsonb;
  will_disconnect boolean;
  result record;
  pair record;
  chosen_category_ids uuid[] := '{}';
  inherited_category_ids uuid[] := '{}';
  chosen_merchant_ids uuid[] := '{}';
  inherited_merchant_ids uuid[] := '{}';
  chosen_review_ids uuid[] := '{}';
  forced_review_ids uuid[] := '{}';
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  select a.plaid_item_id into current_source from public.accounts a
    where a.id = p_source_account_id and a.owner_user_id = caller and a.deleted_at is null
      and a.household_id in (select public.current_household_ids());
  select a.plaid_item_id into current_destination from public.accounts a
    where a.id = p_destination_account_id and a.owner_user_id = caller and a.deleted_at is null
      and a.household_id in (select public.current_household_ids());
  if current_source is null or current_destination is null then
    raise exception 'Both linked accounts must belong to you.' using errcode = '42501';
  end if;
  -- Match disconnect, sync and receipt writer lock order.
  perform pg_advisory_xact_lock(hashtextextended(current_source::text, 11769));
  perform 1 from public.plaid_items i where i.id in (current_source,current_destination)
    and i.owner_user_id = caller order by i.id for update;
  perform 1 from public.accounts a where a.id in (p_source_account_id,p_destination_account_id)
    and a.owner_user_id = caller order by a.id for update;
  select * into source from public.accounts where id = p_source_account_id;
  select * into destination from public.accounts where id = p_destination_account_id;
  if source.plaid_item_id is distinct from current_source or destination.plaid_item_id is distinct from current_destination then
    raise exception 'A bank connection changed. Preview the merge again.' using errcode = '40001';
  end if;
  perform 1 from public.accounts account
    where account.id not in (source.id,destination.id) and account.id in (select public.current_visible_account_ids())
      and account.id in (select peer.account_id from public.transactions own
        join public.transactions peer on peer.id = own.transfer_pair_id
        where own.account_id in (source.id,destination.id) and own.deleted_at is null)
    order by account.id for share;
  perform 1 from public.transactions t
    where (t.account_id in (source.id,destination.id) and t.deleted_at is null)
      or t.id in (select own.transfer_pair_id from public.transactions own
        where own.account_id in (source.id,destination.id) and own.deleted_at is null)
    order by t.id for update;
  perform 1 from public.transaction_receipts r join public.transactions t on t.id = r.transaction_id
    where t.account_id in (source.id,destination.id) and t.deleted_at is null
    order by r.id for update of r;

  current_review := public.review_duplicate_account_merge(source.id, destination.id);
  if p_review is distinct from current_review then
    raise exception 'The merge review is out of date. Preview the merge again.' using errcode = '40001';
  end if;
  will_disconnect := (current_review->>'source_item_will_be_empty')::boolean;
  if will_disconnect then
    if p_disconnect_item_id is distinct from current_source then
      raise exception 'Confirm disconnection of the last account in the merge preview.' using errcode = 'MPL01';
    end if;
    if not exists (select 1 from public.plaid_item_secrets s where s.item_id = current_source and nullif(s.access_token, '') is not null) then
      raise exception 'Reconnect the source bank before merging its last account.' using errcode = '55000';
    end if;
  elsif p_disconnect_item_id is not null then
    raise exception 'The source bank now has another account. Preview the merge again.' using errcode = '40001';
  end if;

  -- The shared overlap query also drives preview and the ledger mover.
  for pair in
    select a.id as losing, b.id as kept, b.category_overridden, b.category_id,
      b.review_overridden, b.needs_review, a.category_overridden as source_category_override,
      a.review_overridden as source_review_override, a.needs_review as source_review,
      b.merchant_overridden, b.merchant_id, a.merchant_overridden as source_merchant_override
    from public.duplicate_account_overlap(source.id, destination.id) matched
    join public.transactions a on a.id = matched.source_id
    join public.transactions b on b.id = matched.destination_id
  loop
    if exists (select 1 from public.transaction_receipts where transaction_id = pair.losing) then
      if exists (select 1 from public.transaction_receipts r where r.transaction_id in (pair.losing,pair.kept)
        and (r.state <> 'available' or r.owner_user_id <> caller or r.household_id <> source.household_id)) then
        raise exception 'Review receipts on overlapping transactions first. Both receipts are still safe.' using errcode = '22023';
      end if;
      -- Retain the kept transaction's legacy slot when both had one.
      -- Additional receipts keep their IDs and remain available in the gallery.
      update public.transaction_receipts moved set transaction_id = pair.kept,
        legacy_primary = moved.legacy_primary and not exists (
          select 1 from public.transaction_receipts kept where kept.transaction_id = pair.kept
            and kept.owner_user_id = moved.owner_user_id and kept.legacy_primary
        )
      where moved.transaction_id = pair.losing;
    end if;
    -- The destination wins explicit choices, including a deliberately empty category.
    if pair.category_overridden and pair.category_id is null then
      chosen_category_ids := array_append(chosen_category_ids, pair.kept);
    elsif pair.category_id is null and pair.source_category_override then
      inherited_category_ids := array_append(inherited_category_ids, pair.kept);
    end if;
    if pair.merchant_overridden and pair.merchant_id is null then
      chosen_merchant_ids := array_append(chosen_merchant_ids, pair.kept);
    elsif pair.merchant_id is null and pair.source_merchant_override then
      inherited_merchant_ids := array_append(inherited_merchant_ids, pair.kept);
    end if;
    if pair.review_overridden or pair.source_review_override then
      chosen_review_ids := array_append(chosen_review_ids, pair.kept);
      if (case when pair.review_overridden then pair.needs_review else pair.source_review end) then
        forced_review_ids := array_append(forced_review_ids, pair.kept);
      end if;
    end if;
  end loop;

  select * into result from public.move_verified_duplicate_data(source.id, destination.id);
  update public.transactions set category_id = null where id = any(chosen_category_ids);
  update public.transactions set category_overridden = true where id = any(inherited_category_ids);
  update public.transactions set merchant_id = null where id = any(chosen_merchant_ids);
  update public.transactions set merchant_overridden = true where id = any(inherited_merchant_ids);
  update public.transactions set review_overridden = true, needs_review = (id = any(forced_review_ids))
    where id = any(chosen_review_ids);
  if will_disconnect then
    insert into public.plaid_disconnect_receipts(item_id,household_id,owner_user_id,mode,merged_account_id)
      values (current_source,source.household_id,caller,'remove',source.id);
    update public.plaid_items set disconnect_requested_at = clock_timestamp() where id = current_source;
  end if;
  return query select result.source_transaction_count, result.overlapping_transaction_count,
    result.transaction_count_to_move, result.source_balance_count, result.balance_dates_to_copy,
    result.source_item_will_be_empty;
end;
$$;
