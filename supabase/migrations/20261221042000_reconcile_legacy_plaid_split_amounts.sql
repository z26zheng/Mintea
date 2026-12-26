-- Older Plaid syncs could change the original amount after the user split it.
-- That delta may already be behind the saved cursor. Reconcile the existing
-- ledger using the same adjustment that today's sync updates or removes.
do $$
declare
  target_account record;
  repaired_root_id uuid;
begin
  -- Lock accounts before ledger writes, as the current Plaid and split writers do.
  for target_account in
    select account.id, account.household_id from public.accounts account
    where account.deleted_at is null and account.merged_into_account_id is null
      and exists (
        select 1 from public.transactions root
        where root.account_id = account.id and root.household_id = account.household_id
          and root.parent_id is null and root.deleted_at is null and root.has_splits
          and root.plaid_transaction_id is not null
      )
    order by account.id for update of account
  loop
    for repaired_root_id in
      insert into public.transactions (
        household_id, account_id, parent_id, date, amount_cents, currency,
        description, is_pending, is_hidden, needs_review, plaid_split_adjustment
      )
      select root.household_id, root.account_id, root.id, root.date,
        (root.amount_cents - allocation.total)::bigint, root.currency,
        'Bank amount adjustment', root.is_pending, root.is_hidden, false, true
      from public.transactions root
      cross join lateral (
        select sum(child.amount_cents) as total from public.transactions child
        where child.parent_id = root.id and child.account_id = root.account_id
          and child.household_id = root.household_id and child.deleted_at is null
          and not child.plaid_split_adjustment
        having count(*) > 0 and bool_and(child.currency = root.currency)
      ) allocation
      where root.account_id = target_account.id and root.household_id = target_account.household_id
        and root.parent_id is null
        and root.deleted_at is null and root.has_splits and root.plaid_transaction_id is not null
        and root.amount_cents <> allocation.total
        and root.amount_cents - allocation.total between -9223372036854775808 and 9223372036854775807
        and not exists (
          select 1 from public.transactions adjustment
          where adjustment.parent_id = root.id and adjustment.plaid_split_adjustment
        )
      on conflict (parent_id) where plaid_split_adjustment do nothing
      returning parent_id
    loop
      update public.transactions set needs_review = true
      where id = repaired_root_id and not needs_review;
    end loop;
  end loop;
end;
$$;
