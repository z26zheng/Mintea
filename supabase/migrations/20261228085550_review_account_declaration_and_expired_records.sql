-- Return only the signed-in reader's current choice. Never reconstruct a
-- declaration from an address, a reporting time zone or editable metadata.
create function public.read_mintea_declaration()
returns text language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your sign-in to continue.' using errcode = '42501';
  end if;
  return coalesce((select case when withdrawn_at is null then market else 'withdrawn' end
    from mintea_registration.declarations where user_id = auth.uid()), 'none');
end;
$$;
revoke all on function public.read_mintea_declaration() from public, anon, authenticated, service_role;
grant execute on function public.read_mintea_declaration() to authenticated;

-- On a quiet deployment, an expired form or deletion capability might never
-- encounter the next ordinary cleanup. Let a separately authorized operator
-- preview and apply one bounded batch without exposing the individual rows.
create schema mintea_ephemeral_retention;
revoke all on schema mintea_ephemeral_retention from public, anon, authenticated, service_role;

create function mintea_ephemeral_retention.prune(
  p_kind text, p_cutoff timestamptz, p_limit integer, p_review_digest text default null
) returns table (eligible_count integer, applied_count integer, review_digest text)
language plpgsql volatile security definer set search_path = '' set timezone = 'UTC' as $$
declare
  candidates text;
  keys text[];
  batch jsonb;
begin
  if p_cutoff is null or not isfinite(p_cutoff) or p_cutoff > statement_timestamp()
      or p_limit is null or p_limit not between 1 and 200
      or (p_review_digest is not null and p_review_digest !~ '^[a-f0-9]{64}$') then
    raise exception 'Use a past cutoff, a bounded batch and a valid review.' using errcode = '22023';
  end if;

  if p_kind = 'signup' then
    candidates := $batch$
      select encode(digest, 'hex') as key, declared_at as stamp, false as confirmed
        from mintea_registration.pending_signup where declared_at <= $1 - interval '15 minutes'
        order by declared_at, digest limit $2
    $batch$;
  elsif p_kind = 'deletion' then
    candidates := $batch$
      select token_digest as key, expires_at as stamp, is_confirmed as confirmed
        from mintea_account_deletion.outcome_receipts
        where pending_user_id is null and expires_at <= $1
        order by expires_at, token_digest limit $2
    $batch$;
  else
    raise exception 'Choose a record type.' using errcode = '22023';
  end if;

  -- No user-supplied text enters the statement. A read-only preview never
  -- locks rows. A differing or busy batch must be reviewed again.
  execute 'select coalesce(array_agg(key order by stamp,key), ''{}''::text[]), '
    || 'coalesce(jsonb_agg(jsonb_build_array(key,stamp,confirmed) order by stamp,key), ''[]''::jsonb) '
    || 'from (' || candidates
    || case when p_review_digest is null then '' else ' for update skip locked' end || ') selected'
    into keys, batch using p_cutoff, p_limit;

  eligible_count := cardinality(keys);
  applied_count := 0;
  review_digest := encode(sha256(convert_to(jsonb_build_array(p_kind,p_cutoff,p_limit,batch)::text,'UTF8')),'hex');
  if p_review_digest is not null then
    if p_review_digest is distinct from review_digest then
      raise exception 'The retention batch changed. Preview again.' using errcode = '40001';
    end if;
    if p_kind = 'signup' then
      delete from mintea_registration.pending_signup
        where digest in (select decode(key,'hex') from unnest(keys) key)
          and declared_at <= p_cutoff - interval '15 minutes';
    else
      delete from mintea_account_deletion.outcome_receipts
        where token_digest = any(keys) and pending_user_id is null and expires_at <= p_cutoff;
    end if;
    get diagnostics applied_count = row_count;
    if applied_count <> eligible_count then
      raise exception 'The retention batch changed. Preview again.' using errcode = '40001';
    end if;
  end if;
  return next;
end;
$$;
revoke all on function mintea_ephemeral_retention.prune(text,timestamptz,integer,text)
  from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228085550', revision = null
    where singleton and contract = '20261228085500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
