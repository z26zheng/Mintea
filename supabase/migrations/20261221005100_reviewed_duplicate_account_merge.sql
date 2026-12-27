-- Merging two accounts has to move split children and archive a linked
-- account together. Retain the set-based mover, but restrict it to the
-- owner-checked entrypoint. Ordinary account edits keep their removal guard.
alter function public.account_merge_preview(uuid,uuid) rename to account_merge_counts;
alter function public.merge_duplicate_accounts(uuid,uuid) rename to move_verified_duplicate_data;
alter function public.account_merge_counts(uuid,uuid) set search_path = '';
alter function public.move_verified_duplicate_data(uuid,uuid) set search_path = '';
revoke all on function public.account_merge_counts(uuid,uuid),
  public.move_verified_duplicate_data(uuid,uuid) from public, anon, authenticated;

alter table public.plaid_disconnect_receipts add column merged_account_id uuid;

create function public.account_merge_preview(p_source_account_id uuid, p_destination_account_id uuid)
returns table (
  source_transaction_count bigint, overlapping_transaction_count bigint, transaction_count_to_move bigint,
  source_balance_count bigint, balance_dates_to_copy bigint, source_item_will_be_empty boolean
)
language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  source public.accounts%rowtype;
  destination public.accounts%rowtype;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  select a.* into source from public.accounts a
    where a.id = p_source_account_id and a.owner_user_id = caller and a.deleted_at is null
      and a.household_id in (select public.current_household_ids());
  select a.* into destination from public.accounts a
    where a.id = p_destination_account_id and a.owner_user_id = caller and a.deleted_at is null
      and a.household_id = source.household_id;
  if source.id is null or destination.id is null then
    raise exception 'Both accounts must belong to you.' using errcode = '42501';
  end if;
  if source.visibility is distinct from destination.visibility then
    raise exception 'Choose accounts with the same sharing setting.' using errcode = '22023';
  end if;
  if coalesce(regexp_replace(lower(source.mask), '[^a-z0-9]+', '', 'g'), '') = '' then
    raise exception 'Both accounts need a matching account number ending.' using errcode = '22023';
  end if;
  if (select count(*) from public.plaid_items i
      where i.id in (source.plaid_item_id, destination.plaid_item_id)
        and i.owner_user_id = caller and i.household_id = source.household_id
        and i.disconnect_requested_at is null) <> 2 then
    raise exception 'Both accounts need separate bank connections that are not disconnecting.' using errcode = '22023';
  end if;
  if exists (select 1 from public.investment_holdings where account_id = source.id) then
    raise exception 'Keep the account with manual holdings, or reconcile its holdings first.' using errcode = '22023';
  end if;
  return query select * from public.account_merge_counts(source.id, destination.id);
end;
$$;

-- A provider disconnect cannot be rolled back with the ledger. A receipt
-- created in the same transaction keeps the last Item recoverable even when
-- the client loses the merge response, closes or goes offline.
create function public.pending_merge_disconnects()
returns table (item_id uuid, institution_name text)
language sql stable security definer set search_path = '' as $$
  select r.item_id, i.institution_name
    from public.plaid_disconnect_receipts r
    join public.plaid_items i on i.id = r.item_id and i.owner_user_id = r.owner_user_id
      and i.household_id = r.household_id
    where r.owner_user_id = (select auth.uid()) and (select public.financial_mfa_authorized())
      and r.household_id in (select public.current_household_ids())
      and r.merged_account_id is not null and r.completed_at is null
    order by i.institution_name, i.id;
$$;

-- A late account import must never put another active account under an Item
-- already being disconnected. Serialize with the same connection lock.
create function public.guard_disconnecting_account_assignment()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.plaid_item_id is null or new.deleted_at is not null then return new; end if;
  if tg_op = 'UPDATE' and old.plaid_item_id = new.plaid_item_id and old.deleted_at is null then return new; end if;
  perform 1 from public.plaid_items i where i.id = new.plaid_item_id and i.disconnect_requested_at is null for share;
  if not found then raise exception 'This connection is disconnecting.' using errcode = '55000'; end if;
  return new;
end;
$$;
create trigger accounts_reject_disconnecting_assignment before insert or update of plaid_item_id, deleted_at on public.accounts
for each row execute function public.guard_disconnecting_account_assignment();

create function public.merge_duplicate_accounts(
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
  impact record;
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
  perform 1 from public.transactions t where t.account_id in (source.id,destination.id)
    and t.deleted_at is null order by t.id for update;
  select * into impact from public.account_merge_preview(source.id, destination.id);
  if p_review is not null and p_review is distinct from to_jsonb(impact) then
    raise exception 'The accounts changed. Preview the merge again.' using errcode = '40001';
  end if;
  if impact.source_item_will_be_empty then
    if p_review is null or p_disconnect_item_id is distinct from current_source then
      raise exception 'Confirm disconnection of the last account in the merge preview.' using errcode = 'MPL01';
    end if;
    if not exists (select 1 from public.plaid_item_secrets s where s.item_id = current_source and nullif(s.access_token, '') is not null) then
      raise exception 'Reconnect the source bank before merging its last account.' using errcode = '55000';
    end if;
  elsif p_disconnect_item_id is not null then
    raise exception 'The source bank now has another account. Preview the merge again.' using errcode = '40001';
  end if;

  -- Never mutate an invisible transfer or a row from another household.
  if exists (select 1 from public.transactions t
    left join public.transactions counterpart on counterpart.id = t.transfer_pair_id
    where t.account_id in (source.id,destination.id) and (
      t.household_id <> source.household_id or (t.transfer_pair_id is not null and (
        counterpart.household_id is distinct from source.household_id or
        counterpart.account_id not in (select public.current_visible_account_ids())
      ))
    )) or exists (select 1 from public.transactions counterpart join public.transactions t on t.id = counterpart.transfer_pair_id
      where t.account_id = source.id and (counterpart.household_id <> source.household_id
        or counterpart.account_id not in (select public.current_visible_account_ids()))) then
    raise exception 'Review the transfer links before merging these accounts.' using errcode = '42501';
  end if;

  -- Use the same one-to-one ordering as the original mover. A receipt ID
  -- names its Storage object, so moving metadata never copies private bytes.
  for pair in
    with ranked as (
      select t.*, regexp_replace(lower(coalesce(t.original_description, t.description)), '[^a-z0-9]+', '', 'g') as normalized,
        row_number() over (partition by t.account_id, t.date, t.amount_cents, t.currency, t.is_pending,
          regexp_replace(lower(coalesce(t.original_description, t.description)), '[^a-z0-9]+', '', 'g')
          order by t.created_at, t.id) as ordinal
      from public.transactions t where t.account_id in (source.id, destination.id)
        and t.parent_id is null and t.deleted_at is null
    )
    select a.id as losing, b.id as kept, a.has_splits, b.category_overridden, b.category_id,
      b.review_overridden, b.needs_review, a.category_overridden as source_category_override,
      a.review_overridden as source_review_override, a.needs_review as source_review,
      b.merchant_overridden, b.merchant_id, a.merchant_overridden as source_merchant_override,
      a.normalized, coalesce(a.original_description,a.description) as source_text,
      coalesce(b.original_description,b.description) as destination_text
    from ranked a join ranked b using (date,amount_cents,currency,is_pending,normalized,ordinal)
    where a.account_id = source.id and b.account_id = destination.id
  loop
    if pair.has_splits then
      raise exception 'Keep the account with the split payment or reconcile its split before merging.' using errcode = '22023';
    end if;
    if pair.normalized = '' and pair.source_text is distinct from pair.destination_text then
      raise exception 'Some transactions could not be matched safely. Review their descriptions.' using errcode = '22023';
    end if;
    if exists (select 1 from public.transaction_receipts where transaction_id = pair.losing) then
      if exists (select 1 from public.transaction_receipts r where r.transaction_id in (pair.losing,pair.kept)
        and (r.transaction_id = pair.kept or r.state <> 'available' or r.owner_user_id <> caller or r.household_id <> source.household_id)) then
        raise exception 'Review receipts on overlapping transactions first. Both receipts are still safe.' using errcode = '22023';
      end if;
      update public.transaction_receipts set transaction_id = pair.kept where transaction_id = pair.losing;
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
  if impact.source_item_will_be_empty then
    insert into public.plaid_disconnect_receipts(item_id,household_id,owner_user_id,mode,merged_account_id)
      values (current_source,source.household_id,caller,'remove',source.id);
    update public.plaid_items set disconnect_requested_at = clock_timestamp() where id = current_source;
  end if;
  return query select result.source_transaction_count, result.overlapping_transaction_count,
    result.transaction_count_to_move, result.source_balance_count, result.balance_dates_to_copy,
    result.source_item_will_be_empty;
end;
$$;

revoke all on function public.guard_disconnecting_account_assignment(),
  public.account_merge_preview(uuid,uuid), public.merge_duplicate_accounts(uuid,uuid,jsonb,uuid),
  public.pending_merge_disconnects() from public, anon;
grant execute on function public.account_merge_preview(uuid,uuid),
  public.merge_duplicate_accounts(uuid,uuid,jsonb,uuid), public.pending_merge_disconnects() to authenticated;
