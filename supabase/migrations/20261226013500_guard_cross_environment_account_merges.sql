-- Keep the existing connection reader for installed clients. Bank identity
-- checks can see the saved environment only for the reader's own connections.
create function public.get_visible_bank_connections_with_environment()
returns table (
  id uuid, household_id uuid, owner_user_id uuid,
  plaid_institution_id text, institution_name text, institution_logo text,
  plaid_phone_number text, status public.plaid_item_status,
  error_code text, error_message text, last_synced_at timestamptz,
  last_balance_refreshed_at timestamptz, consent_expires_at timestamptz, plaid_environment text
)
language sql stable security definer set search_path = ''
as $$
  select connection.*, item.plaid_environment
  from public.get_visible_bank_connections() connection
  left join public.plaid_items item on item.id = connection.id
    and item.household_id = connection.household_id and item.owner_user_id = connection.owner_user_id
    and item.owner_user_id = (select auth.uid())
  where (select public.financial_mfa_authorized())
$$;

-- Confirmation recomputes this preview while holding both Item locks.
create or replace function public.account_merge_preview(p_source_account_id uuid, p_destination_account_id uuid)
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
  if not exists (
    select 1 from public.plaid_items source_item
    join public.plaid_items destination_item on destination_item.id = destination.plaid_item_id
      and destination_item.plaid_environment = source_item.plaid_environment
    where source_item.id = source.plaid_item_id
      and source_item.plaid_environment in ('sandbox', 'production')
  ) then
    raise exception 'Choose bank connections that use the same Plaid environment.' using errcode = '22023';
  end if;
  if exists (select 1 from public.investment_holdings where account_id = source.id) then
    raise exception 'Keep the account with manual holdings, or reconcile its holdings first.' using errcode = '22023';
  end if;
  return query select * from public.account_merge_counts(source.id, destination.id);
end;
$$;

revoke all on function public.get_visible_bank_connections_with_environment(), public.account_merge_preview(uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_visible_bank_connections_with_environment(), public.account_merge_preview(uuid,uuid)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226013500', revision = null
    where singleton and contract = '20261226011000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
