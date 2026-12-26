create schema mintea_account_deletion;
revoke all on schema mintea_account_deletion from public, anon, authenticated, service_role;

create table mintea_account_deletion.review_generations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  generation uuid not null
);
alter table mintea_account_deletion.review_generations enable row level security;
revoke all on table mintea_account_deletion.review_generations from public, anon, authenticated, service_role;

create or replace function public.review_account_deletion(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select review.details || jsonb_build_object('reviewRevision', encode(sha256(convert_to((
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
    ) || case when fence.generation is null then '[]'::jsonb else jsonb_build_array(fence.generation) end
  )::text, 'UTF8')), 'hex'))
  from public.account_deletion_scope(p_user_id) scope
  cross join (select public.preview_account_deletion(p_user_id) as details) review
  left join public.account_deletion_requests request on request.user_id = p_user_id
  left join mintea_account_deletion.review_generations fence on fence.user_id = p_user_id
$$;

create or replace function public.prepare_reviewed_account_deletion(p_user_id uuid, p_review_revision text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  home uuid;
  reviewed jsonb;
begin
  begin
    -- Serialize the revision check and request insertion with device recovery.
    perform 1 from auth.users where id = p_user_id for no key update nowait;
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
    return jsonb_build_object('blockedReason', 'scope-changed');
  end;

  reviewed := public.review_account_deletion(p_user_id);
  if p_review_revision is null or p_review_revision is distinct from reviewed ->> 'reviewRevision' then
    return jsonb_build_object('blockedReason', 'scope-changed');
  end if;
  return public.prepare_account_deletion(p_user_id);
end;
$$;

create function public.recover_native_account_deletion(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  -- This also conflicts with the Auth-row lock taken by a prepare already
  -- running when the migration is applied. Keep the lock through the reply.
  perform 1 from auth.users where id = p_user_id for update nowait;
  if not found then raise exception 'User not found' using errcode = 'P0002'; end if;

  if exists (select 1 from public.account_deletion_requests where user_id = p_user_id) then
    return jsonb_build_object('canResumeDevicePlanSaving', false, 'preview', public.review_account_deletion(p_user_id));
  end if;

  insert into mintea_account_deletion.review_generations (user_id, generation)
    values (p_user_id, gen_random_uuid())
    on conflict (user_id) do update set generation = excluded.generation;
  return jsonb_build_object('canResumeDevicePlanSaving', true, 'preview', public.review_account_deletion(p_user_id));
end;
$$;

revoke all on function public.recover_native_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.recover_native_account_deletion(uuid) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226231500', revision = null
    where singleton and contract = '20261226225000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
