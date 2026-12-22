-- Use the existing single receipt. A preview is available only while that
-- exact tombstone could still be restored by the current owner.
create function public.recent_manual_transaction_removal(p_household_id uuid)
returns table (
  transaction_id uuid, request_id uuid, description text, account_name text, date date,
  amount_cents bigint, currency text, was_hidden boolean, expires_at timestamptz, checked_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select entry.id, receipt.request_id, left(entry.description, 120), left(account.name, 120), entry.date,
    entry.amount_cents, entry.currency::text, receipt.was_hidden, receipt.removed_at + interval '10 minutes',
    statement_timestamp()
  from public.manual_account_recovery_principal() reader
  join public.manual_transaction_removal_undos receipt on receipt.owner_id = reader.owner_id
    and receipt.household_id = reader.household_id and receipt.membership_token = reader.membership_token
  join public.accounts account on account.id = receipt.account_id and account.household_id = reader.household_id
    and account.owner_user_id = reader.owner_id and account.updated_at = receipt.account_revision
  join public.transactions entry on entry.id = receipt.transaction_id and entry.account_id = account.id
    and entry.household_id = reader.household_id and entry.deleted_at = receipt.removed_at
    and entry.updated_at = receipt.transaction_revision and entry.is_hidden
  where reader.household_id = p_household_id and receipt.restored_at is null
    and receipt.removed_at + interval '10 minutes' > statement_timestamp()
    and public.can_undo_manual_transaction_removal(account, entry)
    and public.manual_transaction_removal_tags(entry.id) is not distinct from receipt.tag_ids;
$$;

revoke all on function public.recent_manual_transaction_removal(uuid) from public, anon, authenticated, service_role;
grant execute on function public.recent_manual_transaction_removal(uuid) to authenticated;

notify pgrst, 'reload schema';
