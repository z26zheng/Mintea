-- A role change takes the member row first. Visibility and connection edits
-- can also hold a child row before their triggers check the household. A
-- deletion must never wait for those rows while holding the household.
create or replace function public.prepare_reviewed_account_deletion(p_user_id uuid, p_review_revision text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  home uuid;
  reviewed jsonb;
begin
  begin
    perform 1 from auth.users where id = p_user_id for key share nowait;
    if not found then raise exception 'User not found' using errcode = 'P0002'; end if;
    perform 1 from public.profiles where id = p_user_id for update nowait;
    perform 1 from public.account_deletion_requests where user_id = p_user_id for update nowait;
    select scope.household_id into home from public.account_deletion_scope(p_user_id) scope;

    if home is not null then
      perform 1 from public.households where id = home for update nowait;
      perform 1 from public.household_members where household_id = home order by user_id for share nowait;
      perform 1 from public.accounts where household_id = home and owner_user_id = p_user_id order by id for share nowait;
      perform 1 from public.plaid_items where household_id = home and owner_user_id = p_user_id order by id for share nowait;
    end if;
  exception when lock_not_available then
    -- Rolling back this block releases the other locks before returning.
    -- Never skip a busy row or approve a partial view of the household.
    return jsonb_build_object('blockedReason', 'scope-changed');
  end;

  reviewed := public.review_account_deletion(p_user_id);
  if p_review_revision is null or p_review_revision is distinct from reviewed ->> 'reviewRevision' then
    return jsonb_build_object('blockedReason', 'scope-changed');
  end if;
  return public.prepare_account_deletion(p_user_id);
end;
$$;

do $release$
declare
  rpc text;
begin
  foreach rpc in array array[
    'public.review_account_deletion(uuid)',
    'public.prepare_reviewed_account_deletion(uuid,text)',
    'public.preview_account_deletion(uuid)',
    'public.prepare_account_deletion(uuid)',
    'public.prepare_household_deletion(uuid)'
  ] loop
    if has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('authenticated', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') is distinct from
        (rpc in ('public.review_account_deletion(uuid)', 'public.prepare_reviewed_account_deletion(uuid,text)')) then
      raise exception 'Could not verify reviewed account deletion permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261222154000', revision = null
    where singleton and contract = '20261222153000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
