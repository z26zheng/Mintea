-- Bulk merchant edits are deliberately scoped to one visible account. The
-- reviewed set is validated under lock before any merchant or ledger write.
create function public.apply_ledger_merchant_change(
  p_account_id uuid,
  p_rows jsonb,
  p_clear boolean,
  p_merchant_id uuid default null,
  p_merchant_name text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  requested integer;
  current_count integer;
  changed_count integer;
  expected_changes integer;
  first_id uuid;
  scoped_id uuid;
  cleaned_name text := nullif(btrim(regexp_replace(coalesce(p_merchant_name, ''), '\s+', ' ', 'g')), '');
begin
  if auth.uid() is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator before changing merchants.' using errcode = '42501';
  end if;
  if p_account_id is null or p_clear is null
    or (p_clear and (p_merchant_id is not null or p_merchant_name is not null))
    or (p_merchant_id is not null and p_merchant_name is not null)
    or (not p_clear and num_nonnulls(p_merchant_id, cleaned_name) <> 1)
    or (cleaned_name is not null and (char_length(cleaned_name) > 80 or cleaned_name ~ '[[:cntrl:]]'))
  then
    raise exception 'Choose one merchant, enter a name of up to 80 characters, or clear the merchant.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Select transactions to change.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_rows);
  if requested not between 1 and 100 or requested <> (
    select count(distinct input.id)
    from jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz)
    where input.updated_at is not null
  ) then
    raise exception 'Choose between 1 and 100 distinct transactions.' using errcode = '22023';
  end if;

  perform 1
  from public.transactions transaction
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
  where transaction.account_id = p_account_id and transaction.deleted_at is null
  order by transaction.id for update of transaction;

  select count(*), (array_agg(transaction.id order by transaction.id))[1]
    into current_count, first_id
  from public.transactions transaction
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
  where transaction.account_id = p_account_id and transaction.deleted_at is null
    and not transaction.is_hidden and transaction.parent_id is null and not transaction.has_splits
    and transaction.transfer_pair_id is null and transaction.updated_at = input.updated_at;
  if current_count <> requested then
    raise exception 'The selection changed or is unavailable. Select the transactions again.' using errcode = '40001';
  end if;

  if p_merchant_id is not null then
    select merchant.id into scoped_id from public.merchants merchant
    where merchant.id = p_merchant_id and merchant.account_id = p_account_id;
    if not found then
      raise exception 'Choose a merchant from this account.' using errcode = '22023';
    end if;
  elsif not p_clear then
    -- The individual editor uses the same resolver for a typed name.
    select merchant.id into scoped_id
    from public.merchant_for_transaction(first_id, cleaned_name) merchant;
  end if;

  select count(*) into expected_changes
  from public.transactions transaction
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
  where transaction.account_id = p_account_id and transaction.updated_at = input.updated_at
    and transaction.merchant_id is distinct from scoped_id;

  update public.transactions transaction
  set merchant_id = scoped_id, merchant_overridden = true
  from jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz)
  where transaction.id = input.id and transaction.account_id = p_account_id and transaction.updated_at = input.updated_at
    and transaction.deleted_at is null and not transaction.is_hidden and transaction.parent_id is null
    and not transaction.has_splits and transaction.transfer_pair_id is null
    and transaction.merchant_id is distinct from scoped_id;
  get diagnostics changed_count = row_count;

  if changed_count <> expected_changes or p_account_id not in (select public.current_visible_account_ids()) then
    raise exception 'The selection changed or is unavailable. Select the transactions again.' using errcode = '40001';
  end if;

  return jsonb_build_object('changed', changed_count, 'unchanged', requested - changed_count);
end;
$$;

revoke all on function public.apply_ledger_merchant_change(uuid, jsonb, boolean, uuid, text) from public, anon, authenticated;
grant execute on function public.apply_ledger_merchant_change(uuid, jsonb, boolean, uuid, text) to authenticated;
