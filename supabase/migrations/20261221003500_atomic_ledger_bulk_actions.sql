-- The ledger submits the exact rows and revisions the person selected. The
-- function runs with caller RLS and checks live visibility and eligibility
-- before any action. Returning changed revisions permits a safe scalar undo.
create function public.apply_ledger_bulk_action(
  p_action text,
  p_rows jsonb,
  p_expected_hidden boolean,
  p_reference_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  requested integer;
  current_count integer;
  eligible uuid[];
  changed jsonb;
  reference_household uuid;
begin
  if p_action is null or p_action not in (
    'review', 'unreview', 'hide', 'restore', 'categorize', 'tag', 'untag'
  ) or p_expected_hidden is null then
    raise exception 'Unknown transaction action.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Choose transactions first.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_rows);
  if requested not between 1 and 100 or requested <> (
    select count(distinct input.id)
    from jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz)
    where input.updated_at is not null
  ) then
    raise exception 'Choose between 1 and 100 distinct transactions.' using errcode = '22023';
  end if;

  if p_action in ('tag', 'untag') then
    select tag.household_id into reference_household from public.tags tag where tag.id = p_reference_id;
    if not found then raise exception 'This tag is unavailable. Refresh and try again.' using errcode = '22023'; end if;
  elsif p_action = 'categorize' then
    select category.household_id into reference_household
    from public.categories category
    where category.id = p_reference_id;
    if not found then raise exception 'This category is unavailable. Refresh and try again.' using errcode = '22023'; end if;
  end if;

  -- Hold row locks for validation and writing. A fresh statement after any
  -- lock wait checks the version and current scope again through normal RLS.
  perform 1 from public.transactions transaction
  join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
  where transaction.deleted_at is null
  order by transaction.id for update of transaction;

  select count(*), coalesce(array_agg(current_row.id) filter (where current_row.supported), '{}')
  into current_count, eligible
  from (
    select transaction.id, transaction.parent_id is null
      -- Even a review-only UPDATE runs the transfer integrity check, whose
      -- counterpart may be on a private account the caller cannot read.
      and (p_action in ('tag', 'untag') or transaction.transfer_pair_id is null)
      and (
        p_action not in ('hide', 'restore', 'categorize')
        or (not transaction.has_splits and (p_action = 'categorize' or not transaction.is_pending))
      ) as supported
    from public.transactions transaction
    join jsonb_to_recordset(p_rows) input(id uuid, updated_at timestamptz) on input.id = transaction.id
    where transaction.deleted_at is null and transaction.updated_at = input.updated_at
      and transaction.is_hidden = p_expected_hidden
      and (reference_household is null or transaction.household_id = reference_household)
  ) current_row;

  if p_action = 'tag' then
    with applied as (
      insert into public.transaction_tags (household_id, transaction_id, tag_id)
      select reference_household, id, p_reference_id from unnest(eligible) id
      on conflict (transaction_id, tag_id) do nothing
      returning transaction_id
    )
    select jsonb_agg(jsonb_build_object('id', transaction.id, 'updated_at', transaction.updated_at))
    into changed from applied join public.transactions transaction on transaction.id = applied.transaction_id;
  elsif p_action = 'untag' then
    with applied as (
      delete from public.transaction_tags assignment
      where assignment.transaction_id = any(eligible) and assignment.tag_id = p_reference_id
      returning transaction_id
    )
    select jsonb_agg(jsonb_build_object('id', transaction.id, 'updated_at', transaction.updated_at))
    into changed from applied join public.transactions transaction on transaction.id = applied.transaction_id;
  else
    with applied as (
      update public.transactions transaction
      set needs_review = case
            when p_action in ('review', 'categorize') then false
            when p_action = 'unreview' then true
            else transaction.needs_review end,
          is_hidden = case
            when p_action = 'hide' then true
            when p_action = 'restore' then false
            else transaction.is_hidden end,
          category_id = case when p_action = 'categorize' then p_reference_id else transaction.category_id end
      where transaction.id = any(eligible)
        and (
          (p_action = 'review' and transaction.needs_review)
          or (p_action = 'unreview' and not transaction.needs_review)
          or (p_action = 'hide' and not transaction.is_hidden)
          or (p_action = 'restore' and transaction.is_hidden)
          or (p_action = 'categorize' and (
            transaction.category_id is distinct from p_reference_id or transaction.needs_review
          ))
        )
      returning transaction.id, transaction.updated_at
    )
    select jsonb_agg(to_jsonb(applied)) into changed from applied;
  end if;

  return jsonb_build_object(
    'changed', coalesce(changed, '[]'::jsonb),
    'stale', requested - current_count,
    'unsupported', current_count - cardinality(eligible),
    'unchanged', cardinality(eligible) - coalesce(jsonb_array_length(changed), 0)
  );
end;
$$;

revoke all on function public.apply_ledger_bulk_action(text, jsonb, boolean, uuid) from public, anon, authenticated;
grant execute on function public.apply_ledger_bulk_action(text, jsonb, boolean, uuid) to authenticated;
