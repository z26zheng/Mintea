-- Keep one authoritative undo per editor. A family editor can lose visibility
-- of the old merchant when their edit removes its last visible reference.
-- Clients never supply the prior merchant ID or its bank-override state.
create table public.ledger_merchant_undos (
  editor_id uuid primary key references auth.users(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  applied_merchant_id uuid,
  restore_rows jsonb not null,
  restored_count integer
);
alter table public.ledger_merchant_undos enable row level security;
create policy financial_mfa_gate on public.ledger_merchant_undos as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.ledger_merchant_undos from public, anon, authenticated;

create or replace function public.apply_ledger_merchant_change(
  p_account_id uuid,
  p_rows jsonb,
  p_clear boolean,
  p_merchant_id uuid default null,
  p_merchant_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  editor uuid := auth.uid();
  scoped_account public.accounts%rowtype;
  requested integer;
  current_count integer;
  changed_count integer;
  expected_changes integer;
  first_id uuid;
  scoped_id uuid;
  restore_rows jsonb;
  undo_id uuid;
  cleaned_name text := nullif(btrim(regexp_replace(coalesce(p_merchant_name, ''), '\s+', ' ', 'g')), '');
begin
  if editor is null or not public.financial_mfa_authorized() then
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

  -- This function owns the undo record. Repeat account and merchant visibility
  -- explicitly before reading or changing rows with its elevated privileges.
  select account.* into scoped_account
  from public.accounts account
  where account.id = p_account_id and account.id in (select public.current_visible_account_ids())
  for no key update of account;
  if not found or p_account_id not in (select public.current_visible_account_ids()) then
    raise exception 'The selection changed or is unavailable. Select the transactions again.' using errcode = '40001';
  end if;

  perform 1
  from public.transactions transaction
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
  where transaction.account_id = p_account_id and transaction.household_id = scoped_account.household_id
    and transaction.deleted_at is null
  order by transaction.id for update of transaction;

  select count(*), (array_agg(transaction.id order by transaction.id))[1]
    into current_count, first_id
  from public.transactions transaction
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
  where transaction.account_id = p_account_id and transaction.household_id = scoped_account.household_id
    and transaction.deleted_at is null and not transaction.is_hidden and transaction.parent_id is null
    and not transaction.has_splits and transaction.transfer_pair_id is null and transaction.updated_at = input.updated_at;
  if current_count <> requested then
    raise exception 'The selection changed or is unavailable. Select the transactions again.' using errcode = '40001';
  end if;

  if p_merchant_id is not null then
    select merchant.id into scoped_id
    from public.merchants merchant
    where merchant.id = p_merchant_id and merchant.account_id = p_account_id
      and merchant.household_id = scoped_account.household_id
      and (scoped_account.owner_user_id = editor or exists (
        select 1 from public.transactions transaction
        where transaction.account_id = p_account_id and transaction.merchant_id = merchant.id
          and transaction.deleted_at is null
      ) or exists (
        select 1 from public.transaction_rules rule
        where rule.account_id = p_account_id and rule.merchant_id = merchant.id
      ));
    if not found then
      raise exception 'Choose a merchant from this account.' using errcode = '22023';
    end if;
  elsif not p_clear then
    select merchant.id into scoped_id
    from public.merchant_for_transaction(first_id, cleaned_name) merchant;
  end if;

  with prior as materialized (
    select transaction.id, transaction.merchant_id, transaction.merchant_overridden
    from public.transactions transaction
    join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
    where transaction.account_id = p_account_id and transaction.household_id = scoped_account.household_id
      and transaction.updated_at = input.updated_at and transaction.merchant_id is distinct from scoped_id
  ), changed as (
    update public.transactions transaction
    set merchant_id = scoped_id, merchant_overridden = true
    from prior
    where transaction.id = prior.id
    returning transaction.id, transaction.updated_at
  )
  select (select count(*) from prior), count(changed.id),
         jsonb_agg(jsonb_build_object(
           'id', changed.id, 'updated_at', changed.updated_at,
           'merchant_id', prior.merchant_id, 'merchant_overridden', prior.merchant_overridden
         ) order by changed.id)
  into expected_changes, changed_count, restore_rows
  from changed join prior on prior.id = changed.id;

  if changed_count <> expected_changes or p_account_id not in (select public.current_visible_account_ids()) then
    raise exception 'The selection changed or is unavailable. Select the transactions again.' using errcode = '40001';
  end if;

  if changed_count > 0 then
    insert into public.ledger_merchant_undos as undo (editor_id, account_id, applied_merchant_id, restore_rows)
    values (editor, p_account_id, scoped_id, restore_rows)
    on conflict (editor_id) do update
      set id = gen_random_uuid(), account_id = excluded.account_id,
          applied_merchant_id = excluded.applied_merchant_id, restore_rows = excluded.restore_rows, restored_count = null
    returning undo.id into undo_id;
  end if;
  return jsonb_build_object('changed', changed_count, 'unchanged', requested - changed_count, 'undo_id', undo_id);
end;
$$;

create function public.undo_ledger_merchant_change(p_undo_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  editor uuid := auth.uid();
  target_account uuid;
  target_household uuid;
  receipt public.ledger_merchant_undos%rowtype;
  requested integer;
  current_count integer;
  restored integer;
begin
  if editor is null or not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator before undoing merchant changes.' using errcode = '42501';
  end if;

  -- Match the apply path's account-first lock order, then recheck the receipt
  -- in case a newer batch replaced it while this request was waiting.
  select account.id, account.household_id into target_account, target_household
  from public.accounts account
  join public.ledger_merchant_undos undo on undo.account_id = account.id
  where undo.id = p_undo_id and undo.editor_id = editor
    and account.id in (select public.current_visible_account_ids())
  for no key update of account;
  if not found or target_account not in (select public.current_visible_account_ids()) then
    raise exception 'This merchant change can no longer be undone.' using errcode = '40001';
  end if;

  select undo.* into receipt from public.ledger_merchant_undos undo
  where undo.id = p_undo_id and undo.editor_id = editor and undo.account_id = target_account
  for update of undo;
  if not found then
    raise exception 'This merchant change can no longer be undone.' using errcode = '40001';
  end if;
  if receipt.restored_count is not null then return receipt.restored_count; end if;

  perform 1
  from public.transactions transaction
  join jsonb_to_recordset(receipt.restore_rows) prior(id uuid) on prior.id = transaction.id
  where transaction.account_id = target_account and transaction.household_id = target_household
    and transaction.deleted_at is null
  order by transaction.id for update of transaction;

  requested := jsonb_array_length(receipt.restore_rows);
  select count(*) into current_count
  from jsonb_to_recordset(receipt.restore_rows) prior(id uuid, updated_at timestamptz, merchant_id uuid)
  join public.transactions transaction on transaction.id = prior.id
  where transaction.account_id = target_account and transaction.household_id = target_household
    and transaction.deleted_at is null and not transaction.is_hidden and transaction.parent_id is null
    and not transaction.has_splits and transaction.transfer_pair_id is null
    and transaction.updated_at = prior.updated_at and transaction.merchant_overridden
    and transaction.merchant_id is not distinct from receipt.applied_merchant_id
    and (prior.merchant_id is null or exists (
      select 1 from public.merchants merchant
      where merchant.id = prior.merchant_id and merchant.account_id = target_account
        and merchant.household_id = target_household
    ));
  if current_count <> requested then
    raise exception 'A transaction or merchant changed. This batch was not undone.' using errcode = '40001';
  end if;

  update public.transactions transaction
  set merchant_id = prior.merchant_id, merchant_overridden = prior.merchant_overridden
  from jsonb_to_recordset(receipt.restore_rows) prior(id uuid, updated_at timestamptz, merchant_id uuid, merchant_overridden boolean)
  where transaction.id = prior.id and transaction.account_id = target_account and transaction.household_id = target_household
    and transaction.updated_at = prior.updated_at;
  get diagnostics restored = row_count;
  if restored <> requested or target_account not in (select public.current_visible_account_ids()) then
    raise exception 'A transaction or merchant changed. This batch was not undone.' using errcode = '40001';
  end if;

  update public.ledger_merchant_undos
  set restore_rows = '[]'::jsonb, restored_count = restored
  where id = p_undo_id and editor_id = editor;
  return restored;
end;
$$;

revoke all on function public.undo_ledger_merchant_change(uuid) from public, anon, authenticated;
grant execute on function public.undo_ledger_merchant_change(uuid) to authenticated;
