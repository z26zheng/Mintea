create schema mintea_family_invite_retention;
revoke all on schema mintea_family_invite_retention from public, anon, authenticated, service_role;

create index family_invitations_retention_idx
  on public.family_invitations (household_id, (coalesce(revoked_at, expires_at)), id)
  where accepted_at is null and accepted_by is null;

create function mintea_family_invite_retention.prune(
  p_household_id uuid, p_cutoff timestamptz, p_limit integer, p_review_digest text default null
) returns table (expired_count integer, revoked_count integer, applied_count integer, review_digest text)
language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  eligible_sql constant text := $batch$
    select id, coalesce(revoked_at, expires_at) as ended_at, revoked_at is not null as revoked
      from public.family_invitations
      where household_id = $1 and accepted_at is null and accepted_by is null
        and coalesce(revoked_at, expires_at) <= $2
      order by coalesce(revoked_at, expires_at), id
      limit $3
  $batch$;
  batch_ids uuid[];
  batch jsonb;
begin
  if p_household_id is null or p_cutoff is null or not isfinite(p_cutoff)
      or p_cutoff > statement_timestamp() or p_limit is null or p_limit not between 1 and 200
      or (p_review_digest is not null and p_review_digest !~ '^[a-f0-9]{64}$') then
    raise exception 'Specify a household, approved cutoff, batch limit and valid review.' using errcode = '22023';
  end if;

  -- A preview can run in a read-only transaction. Apply uses the same selection
  -- and takes the same invitation row lock as redemption. Only the fixed lock
  -- clause is appended to the query. Scope, cutoff and limit are parameters.
  execute 'select coalesce(array_agg(id order by ended_at, id), ''{}''::uuid[]), '
    || 'coalesce(jsonb_agg(jsonb_build_array(id, ended_at, revoked) order by ended_at, id), ''[]''::jsonb), '
    || 'count(*) filter (where not revoked)::integer, count(*) filter (where revoked)::integer '
    || 'from (' || eligible_sql
    || case when p_review_digest is not null then ' for update skip locked' else '' end || ') candidates'
    into batch_ids, batch, expired_count, revoked_count using p_household_id, p_cutoff, p_limit;

  review_digest := encode(sha256(convert_to(jsonb_build_array(p_household_id, p_cutoff, p_limit, batch)::text, 'UTF8')), 'hex');
  applied_count := 0;
  if p_review_digest is not null then
    -- A locked row or already committed batch cannot silently pull in a new row.
    if p_review_digest is distinct from review_digest then
      raise exception 'Invitation retention review changed. Preview again.' using errcode = '40001';
    end if;
    delete from public.family_invitations where id = any(batch_ids);
    get diagnostics applied_count = row_count;
    if applied_count <> cardinality(batch_ids) then
      raise exception 'Invitation retention review changed. Preview again.' using errcode = '40001';
    end if;
  end if;
  return next;
end;
$$;

revoke all on function mintea_family_invite_retention.prune(uuid,timestamptz,integer,text)
  from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228073000', revision = null
    where singleton and contract = '20261228072000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
