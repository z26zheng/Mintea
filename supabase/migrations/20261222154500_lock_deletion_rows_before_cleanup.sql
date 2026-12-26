-- Serialize duplicate completions on the existing profile and request
-- locks. A busy household instead raises 55P03, aborting that entire call.
-- The worker can retry after the other transaction releases its row.
create or replace function public.finish_account_deletion(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  scope record;
  request public.account_deletion_requests%rowtype;
begin
  perform 1 from auth.users where id = p_user_id for key share;
  perform 1 from public.profiles where id = p_user_id for update;
  select * into request from public.account_deletion_requests where user_id = p_user_id for update;
  if not found then raise exception 'Deletion has not been confirmed' using errcode = '55000'; end if;

  if request.database_completed_at is null then
    -- A role, ownership or visibility update may already hold a child row
    -- when its guard locks the household. Never wait on that child while
    -- holding the household. Take the full deletion locks before any write,
    -- including the rows that a solo household deletion will cascade to.
    perform 1 from public.households where id = request.household_id for update nowait;
    perform 1 from public.household_members
      where household_id = request.household_id order by user_id for update nowait;
    perform 1 from public.accounts
      where household_id = request.household_id
        and (request.outcome = 'household-deleted' or owner_user_id = p_user_id)
      order by id for update nowait;
    perform 1 from public.plaid_items
      where household_id = request.household_id
        and (request.outcome = 'household-deleted' or owner_user_id = p_user_id)
      order by id for update nowait;

    select * into scope from public.account_deletion_scope(p_user_id);
    if scope.blocked_reason is not null or scope.household_id is distinct from request.household_id
        or scope.outcome <> request.outcome then
      raise exception 'Household membership or owned accounts changed. Review deletion again.' using errcode = '55000';
    end if;
    if not scope.item_ids <@ request.disconnected_item_ids then
      raise exception 'Bank connections still need to be disconnected. Retry deletion.' using errcode = '55000';
    end if;

    if request.outcome = 'household-deleted' then
      delete from public.households where id = request.household_id;
    else
      delete from public.accounts
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.plaid_items
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.savings_goals
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.recurring_bill_plans
      where user_id = p_user_id and household_id = request.household_id;
      delete from public.saved_reports
      where owner_user_id = p_user_id and household_id = request.household_id;
      delete from public.manual_transaction_requests
      where user_id = p_user_id and household_id = request.household_id;
      delete from public.household_members
      where user_id = p_user_id and household_id = request.household_id;
      delete from public.profiles where id = p_user_id and household_id = request.household_id;
    end if;

    update public.account_deletion_requests set database_completed_at = now() where user_id = p_user_id;
  end if;

  return jsonb_build_object(
    'outcome', request.outcome,
    'connectionsRemoved', cardinality(request.disconnected_item_ids)
  );
end;
$$;

-- Keep the same service-only RPC contract. Re-check the grants and retire
-- the previous deployment revision until the patched worker is verified.
do $release$
declare
  rpc constant text := 'public.finish_account_deletion(uuid)';
begin
  if has_function_privilege('anon', rpc, 'EXECUTE')
    or has_function_privilege('authenticated', rpc, 'EXECUTE')
    or not has_function_privilege('service_role', rpc, 'EXECUTE') then
    raise exception 'Could not verify account deletion completion permissions';
  end if;
  update mintea_deploy.backend set revision = null
    where singleton and contract = '20261222154000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
