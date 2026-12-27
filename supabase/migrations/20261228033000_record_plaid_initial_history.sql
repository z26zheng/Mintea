alter table public.plaid_items add column initial_history_complete boolean not null default false;

-- Save the provider's historical completion evidence with the exact delta.
-- An older worker can still post activity through the existing writer.
create function public.apply_reviewed_plaid_transaction_sync_with_history(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[], p_initial_history_complete boolean
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer, review_required boolean)
language plpgsql security definer set search_path = '' as $$
declare result record;
begin
  select * into strict result from public.apply_reviewed_plaid_transaction_sync(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed);
  if result.applied and p_initial_history_complete is true then
    update public.plaid_items set initial_history_complete = true
      where id = p_item_id and household_id = p_household_id and not initial_history_complete;
  end if;
  return query select result.applied, result.added, result.modified, result.removed, result.accounts_imported, result.review_required;
end;
$$;

create function public.get_visible_bank_connections_with_history()
returns table (
  id uuid, household_id uuid, owner_user_id uuid,
  plaid_institution_id text, institution_name text, institution_logo text,
  plaid_phone_number text, status public.plaid_item_status,
  error_code text, error_message text, last_synced_at timestamptz,
  last_balance_refreshed_at timestamptz, consent_expires_at timestamptz,
  plaid_environment text, initial_history_complete boolean
)
language sql stable security definer set search_path = '' as $$
  select connection.*, item.initial_history_complete
  from public.get_visible_bank_connections_with_environment() connection
  left join public.plaid_items item on item.id = connection.id
    and item.household_id = connection.household_id and item.owner_user_id = connection.owner_user_id
    and item.owner_user_id = (select auth.uid())
  where (select public.financial_mfa_authorized());
$$;

revoke all on function public.apply_reviewed_plaid_transaction_sync_with_history(
    uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[],boolean),
  public.get_visible_bank_connections_with_history() from public, anon, authenticated, service_role;
grant execute on function public.apply_reviewed_plaid_transaction_sync_with_history(
  uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[],boolean) to service_role;
grant execute on function public.get_visible_bank_connections_with_history() to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228033000', revision = null
    where singleton and contract = '20261228030000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
