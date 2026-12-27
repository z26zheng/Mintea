-- A later tag edit invalidates older ledger selections across devices.
create function public.touch_ledger_root_tag_revision()
returns trigger language plpgsql set search_path = '' as $$
declare
  ids uuid[] := '{}';
begin
  if tg_op = 'UPDATE' and (old.transaction_id, old.tag_id, old.household_id)
    is not distinct from (new.transaction_id, new.tag_id, new.household_id) then
    return null;
  end if;
  if tg_op <> 'INSERT' then ids := array_append(ids, old.transaction_id); end if;
  if tg_op <> 'DELETE' then ids := array_append(ids, new.transaction_id); end if;
  update public.transactions entry set updated_at = entry.updated_at
  where entry.id = any(ids) and entry.parent_id is null and entry.deleted_at is null;
  return null;
end;
$$;

create trigger transaction_tags_ledger_root_revision
after insert or update or delete on public.transaction_tags
for each row execute function public.touch_ledger_root_tag_revision();

create or replace function public.set_transaction_tags(
  p_transaction_id uuid,
  p_tag_ids uuid[]
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  target_household uuid;
  valid_tags       integer;
  requested        integer := coalesce(array_length(p_tag_ids, 1), 0);
begin
  select household_id into target_household
  from public.transactions
  where id = p_transaction_id
    and deleted_at is null
    and household_id in (select public.current_household_ids())
  for update;

  if target_household is null then
    raise exception 'Transaction not found'
      using errcode = 'no_data_found';
  end if;

  -- Every tag must belong to the same household. Without this check a caller
  -- could attach another household's tag id by guessing it.
  if requested > 0 then
    select count(*) into valid_tags
    from public.tags
    where id = any (p_tag_ids)
      and household_id = target_household;

    if valid_tags <> requested then
      raise exception 'Unknown tag for this household'
        using errcode = 'foreign_key_violation';
    end if;
  end if;

  -- After waiting for a competing writer, compare against the current set.
  delete from public.transaction_tags where transaction_id = p_transaction_id
    and not (tag_id = any(coalesce(p_tag_ids, '{}'::uuid[])));

  if requested > 0 then
    insert into public.transaction_tags (household_id, transaction_id, tag_id)
    select target_household, p_transaction_id, unnest(p_tag_ids)
    on conflict (transaction_id, tag_id) do nothing;
  end if;
end;
$$;

create or replace function public.apply_ledger_bulk_action(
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
  tagged_rows uuid[];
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
    select array_agg(applied.transaction_id) into tagged_rows from applied;
  elsif p_action = 'untag' then
    with applied as (
      delete from public.transaction_tags assignment
      where assignment.transaction_id = any(eligible) and assignment.tag_id = p_reference_id
      returning transaction_id
    )
    select array_agg(applied.transaction_id) into tagged_rows from applied;
  else
    with prior as materialized (
      select transaction.id, transaction.review_overridden,
        coalesce(input.restore_review_overridden, input.previous_review_overridden) as restore_review_overridden
      from public.transactions transaction
      -- Older clients pass each changed row back as-is for undo.
      join jsonb_to_recordset(p_rows) input(id uuid, restore_review_overridden boolean, previous_review_overridden boolean)
        on input.id = transaction.id
      where transaction.id = any(eligible)
    ), applied as (
      update public.transactions transaction
      set needs_review = case
            when p_action in ('review', 'categorize') then false
            when p_action = 'unreview' then true
            else transaction.needs_review end,
          review_overridden = case
            when p_action in ('review', 'unreview') then coalesce(prior.restore_review_overridden, true)
            when p_action = 'categorize' then true
            else transaction.review_overridden end,
          is_hidden = case
            when p_action = 'hide' then true
            when p_action = 'restore' then false
            else transaction.is_hidden end,
          category_id = case when p_action = 'categorize' then p_reference_id else transaction.category_id end,
          category_overridden = p_action = 'categorize' or transaction.category_overridden
      from prior
      where transaction.id = prior.id
        and (
          (p_action = 'review' and transaction.needs_review)
          or (p_action = 'unreview' and not transaction.needs_review)
          or (p_action = 'hide' and not transaction.is_hidden)
          or (p_action = 'restore' and transaction.is_hidden)
          or (p_action = 'categorize' and (
            transaction.category_id is distinct from p_reference_id or transaction.needs_review
          ))
        )
      returning transaction.id, transaction.updated_at,
        case when p_action in ('review', 'unreview') then prior.review_overridden end as previous_review_overridden
    )
    select jsonb_agg(jsonb_strip_nulls(to_jsonb(applied))) into changed from applied;
  end if;

  if p_action in ('tag', 'untag') then
    -- Read the revisions after the tag triggers, not from the write snapshot.
    select jsonb_agg(jsonb_build_object('id', transaction.id, 'updated_at', transaction.updated_at))
    into changed from public.transactions transaction where transaction.id = any(tagged_rows);
  end if;

  return jsonb_build_object(
    'changed', coalesce(changed, '[]'::jsonb),
    'stale', requested - current_count,
    'unsupported', current_count - cardinality(eligible),
    'unchanged', cardinality(eligible) - coalesce(jsonb_array_length(changed), 0)
  );
end;
$$;
