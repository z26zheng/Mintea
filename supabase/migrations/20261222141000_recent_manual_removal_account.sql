-- Reuse the owner-only receipt preview and add its account key from the
-- same snapshot so clients can match the exact account in their visible list.
create function public.recent_manual_transaction_removal_v2(p_household_id uuid)
returns table (
  transaction_id uuid, request_id uuid, description text, account_name text, date date,
  amount_cents bigint, currency text, was_hidden boolean, expires_at timestamptz, checked_at timestamptz,
  account_id uuid
)
language sql stable security definer set search_path = '' as $$
  select preview.transaction_id, preview.request_id, preview.description, preview.account_name, preview.date,
    preview.amount_cents, preview.currency, preview.was_hidden, preview.expires_at, preview.checked_at, entry.account_id
  from public.recent_manual_transaction_removal(p_household_id) preview
  join public.transactions entry on entry.id = preview.transaction_id and entry.household_id = p_household_id;
$$;

revoke all on function public.recent_manual_transaction_removal_v2(uuid) from public, anon, authenticated, service_role;
grant execute on function public.recent_manual_transaction_removal_v2(uuid) to authenticated;

notify pgrst, 'reload schema';
