-- A client preview and its final POST are different transactions. Compare
-- the approved audience, accounts and connections under the preparation
-- locks, before a request can be recorded or sent to an external provider.
create function public.review_account_deletion(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select review.details || jsonb_build_object('reviewRevision', encode(sha256(convert_to(
    jsonb_build_array(
      p_user_id, scope.household_id, scope.outcome, review.details,
      request.household_id, request.outcome, request.database_completed_at is not null,
      request.disconnected_item_ids, scope.item_ids,
      (select jsonb_agg(jsonb_build_array(m.user_id, m.membership_token, m.role) order by m.user_id)
         from public.household_members m where m.household_id = scope.household_id),
      (select jsonb_agg(jsonb_build_array(a.id, a.owner_user_id, a.plaid_item_id, a.visibility,
                                         a.deleted_at is not null, a.merged_into_account_id) order by a.id)
         from public.accounts a where a.household_id = scope.household_id
           and (a.owner_user_id = p_user_id or scope.outcome = 'household-deleted'))
    )::text, 'UTF8')), 'hex'))
  from public.account_deletion_scope(p_user_id) scope
  cross join (select public.preview_account_deletion(p_user_id) as details) review
  left join public.account_deletion_requests request on request.user_id = p_user_id
$$;

create function public.prepare_reviewed_account_deletion(p_user_id uuid, p_review_revision text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  home uuid;
  reviewed jsonb;
begin
  -- Match the lock order in prepare_account_deletion and finish_account_deletion.
  perform 1 from auth.users where id = p_user_id for key share;
  if not found then raise exception 'User not found' using errcode = 'P0002'; end if;
  perform 1 from public.profiles where id = p_user_id for update;
  perform 1 from public.account_deletion_requests where user_id = p_user_id for update;
  select scope.household_id into home from public.account_deletion_scope(p_user_id) scope;

  if home is not null then
    perform 1 from public.households where id = home for update;
    -- The preparation triggers use the household row for insertions and
    -- ownership changes. Keep existing rows stable across the comparison too.
    perform 1 from public.household_members where household_id = home order by user_id for share;
    perform 1 from public.accounts where household_id = home and owner_user_id = p_user_id order by id for share;
    perform 1 from public.plaid_items where household_id = home and owner_user_id = p_user_id order by id for share;
  end if;

  reviewed := public.review_account_deletion(p_user_id);
  if p_review_revision is null or p_review_revision is distinct from reviewed ->> 'reviewRevision' then
    return jsonb_build_object('blockedReason', 'scope-changed');
  end if;
  -- The original implementation rechecks the service blockers and preserves
  -- completed provider acknowledgments, including the final Auth-only retry.
  return public.prepare_account_deletion(p_user_id);
end;
$$;

-- Older workers may not start an unreviewed deletion during an upgrade.
revoke all on function public.preview_account_deletion(uuid), public.prepare_account_deletion(uuid),
  public.review_account_deletion(uuid), public.prepare_reviewed_account_deletion(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.review_account_deletion(uuid), public.prepare_reviewed_account_deletion(uuid, text)
  to service_role;

do $release$
begin
  if has_function_privilege('service_role', 'public.prepare_account_deletion(uuid)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.prepare_reviewed_account_deletion(uuid,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.prepare_reviewed_account_deletion(uuid,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.review_account_deletion(uuid)', 'EXECUTE') then
    raise exception 'Could not verify reviewed account deletion permissions';
  end if;
  update mintea_deploy.backend set contract = '20261222153000', revision = null
    where singleton and contract = '20261222152000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
