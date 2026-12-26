-- Preserve the legacy queue signature. Operators using the paged API can
-- detect a changed queue without reading processor references or taking locks.
create function public.automated_savings_review_queue_page(p_after_id uuid, p_snapshot text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb;
  cursor_found boolean;
begin
  if (p_after_id is null) <> (p_snapshot is null)
    or (p_snapshot is not null and p_snapshot !~ '^[a-f0-9]{64}$')
  then raise exception 'Use an occurrence cursor and its queue snapshot together.' using errcode = '22023'; end if;

  with queue as materialized (
    select work.id, work.due_on, work.status, work.provider_id_verified, work.review_required, work.check_after,
      not work.review_required as priority,
      work.authorized_at is null as undated,
      coalesce(work.authorized_at, 'infinity'::timestamptz) as authorized_sort
    from public.automated_savings_occurrences work
    where work.provider = 'dwolla-sandbox' and work.status in ('submitting', 'pending', 'unknown')
  ), cursor_row as (
    select priority, undated, authorized_sort, id from queue where id = p_after_id
  ), page as materialized (
    select q.*, row_number() over (order by q.priority, q.undated, q.authorized_sort, q.id) as position
    from queue q left join cursor_row after_row on true
    where p_after_id is null
      or (q.priority, q.undated, q.authorized_sort, q.id) >
        (after_row.priority, after_row.undated, after_row.authorized_sort, after_row.id)
    order by q.priority, q.undated, q.authorized_sort, q.id
    limit 51
  ), version as (
    -- Bind the ordered, visible queue in the same snapshot as the page.
    -- Authorization times determine order and stay out of the response.
    select count(*) as total, encode(sha256(convert_to(coalesce(string_agg(
      jsonb_build_array(id, due_on, status, provider_id_verified, review_required, extract(epoch from check_after))::text,
      chr(10) order by priority, undated, authorized_sort, id
    ), ''), 'UTF8')), 'hex') as snapshot
    from queue
  )
  select jsonb_build_object(
    'snapshot', version.snapshot, 'total', version.total, 'rows', coalesce((
      select jsonb_agg(jsonb_build_object('occurrence_id', id, 'due_on', due_on,
        'status', status, 'verified_provider_id', provider_id_verified,
        'operator_review_required', review_required, 'next_check_at', check_after) order by position)
      from page where position <= 50
    ), '[]'::jsonb),
    'next', case when exists (select 1 from page where position = 51)
      then (select id from page where position = 50) end
  ), exists (select 1 from cursor_row)
  into result, cursor_found
  from version;

  if p_after_id is not null and (not cursor_found or result ->> 'snapshot' is distinct from p_snapshot) then
    raise exception 'The Sandbox savings recovery queue changed. Start the review again.' using errcode = '40001';
  end if;
  return result;
end;
$$;

revoke all on function public.automated_savings_review_queue_page(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.automated_savings_review_queue_page(uuid, text) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226011000', revision = null
    where singleton and contract = '20261226002000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
