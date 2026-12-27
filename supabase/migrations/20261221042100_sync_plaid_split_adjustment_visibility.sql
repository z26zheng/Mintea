-- A generated bank adjustment follows the original transaction's visibility.
-- User allocations keep their independent visibility and annotations.
create function public.sync_plaid_split_adjustment_visibility()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.transactions adjustment set is_hidden = new.is_hidden
  where adjustment.parent_id = new.id and adjustment.account_id = new.account_id
    and adjustment.household_id = new.household_id and adjustment.deleted_at is null
    and adjustment.plaid_split_adjustment and adjustment.is_hidden is distinct from new.is_hidden;
  return null;
end;
$$;

revoke all on function public.sync_plaid_split_adjustment_visibility() from public, anon, authenticated;

create trigger transactions_sync_plaid_split_adjustment_visibility
after update of is_hidden on public.transactions
for each row when (new.parent_id is null and new.has_splits and new.deleted_at is null
  and new.is_hidden is distinct from old.is_hidden)
execute function public.sync_plaid_split_adjustment_visibility();

-- Repair live adjustments whose original was hidden or restored before this
-- trigger. Leave archived entries available for the existing recovery flow.
update public.transactions adjustment set is_hidden = root.is_hidden
from public.transactions root
where adjustment.plaid_split_adjustment and adjustment.deleted_at is null
  and root.id = adjustment.parent_id and root.parent_id is null and root.deleted_at is null
  and root.account_id = adjustment.account_id and root.household_id = adjustment.household_id
  and adjustment.is_hidden is distinct from root.is_hidden;
