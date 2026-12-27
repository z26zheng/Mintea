-- Opt-in category assignments use the existing account-locked CSV matcher.
create function public.import_reviewed_csv_transactions_v4(
  p_account_id uuid, p_currency text, p_rows jsonb, p_approved_lines integer[],
  p_reviewed_possible_lines integer[], p_override_lines integer[], p_reviewed_pending_lines integer[],
  p_category_review jsonb
)
returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[],
  pending_match_lines integer[], pending_match_deadlines jsonb,
  inserted_count integer, preview_changed boolean
)
language plpgsql security invoker set search_path = ''
as $$
declare
  preview record;
  destination public.accounts%rowtype;
  assignments jsonb := p_category_review->'assignments';
  expected_lines integer[];
  category_count bigint;
  written integer;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator before importing transactions.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_category_review) is distinct from 'object'
    or jsonb_typeof(p_category_review->'destination') is distinct from 'object'
    or jsonb_typeof(assignments) is distinct from 'array'
    or p_approved_lines is null or p_reviewed_possible_lines is null
    or p_reviewed_pending_lines is null or p_override_lines is null
  then
    raise exception 'Review the destination, categories and import rows before saving.' using errcode = '22023';
  end if;
  if jsonb_array_length(assignments) not between 1 and 20000 then
    raise exception 'Choose categories for at least one approved CSV row.' using errcode = '22023';
  end if;

  -- Calling v3 without approval takes its account lock and runs the matcher
  -- without inserting anything. This transaction retains that lock.
  select * into strict preview from public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, p_rows);
  select account.* into destination from public.accounts account
    where account.id = p_account_id and account.deleted_at is null and account.merged_into_account_id is null
      and not account.is_hidden and account.type <> 'real_estate'
      and account.id in (select public.current_visible_account_ids());
  if not found or p_category_review->'destination' is distinct from jsonb_build_object(
    'name', destination.name, 'owner_user_id', destination.owner_user_id, 'household_id', destination.household_id,
    'visibility', destination.visibility, 'type', destination.type
  ) then
    raise exception 'The destination account changed. Choose it again and review the import.' using errcode = '40001';
  end if;

  expected_lines := array(select distinct line from unnest(preview.new_lines || p_override_lines) as entry(line) order by line);
  if p_approved_lines is distinct from expected_lines
    or p_reviewed_possible_lines is distinct from preview.possible_match_lines
    or p_reviewed_pending_lines is distinct from preview.pending_match_lines
    or not (p_override_lines <@ preview.possible_match_lines)
    or cardinality(p_override_lines) <> (select count(distinct line) from unnest(p_override_lines) as entry(line))
  then
    return query select preview.new_lines, preview.exact_match_lines, preview.possible_match_lines,
      preview.pending_match_lines, preview.pending_match_deadlines, 0, true;
    return;
  end if;

  if exists (
    select 1 from jsonb_to_recordset(assignments) as choice(line integer, category_id uuid, name text,
      updated_at timestamptz, group_id uuid, group_name text, group_type text)
    where choice.line is null or not (choice.line = any(expected_lines)) or choice.category_id is null
      or choice.name is null or choice.updated_at is null or not isfinite(choice.updated_at)
      or choice.group_id is null or choice.group_name is null
      or choice.group_type is null or choice.group_type not in ('income', 'expense')
  ) or (select count(distinct line) from jsonb_to_recordset(assignments) as choice(line integer)) <> jsonb_array_length(assignments) then
    raise exception 'Each category must belong to one distinct approved CSV row.' using errcode = '22023';
  end if;

  with locked_choices as materialized (
    select choice.line
    from jsonb_to_recordset(assignments) as choice(line integer, category_id uuid, name text,
      updated_at timestamptz, group_id uuid, group_name text, group_type text)
    join public.categories category on category.id = choice.category_id and category.group_id = choice.group_id
      and category.household_id = destination.household_id and category.system_key is null
      and category.name = choice.name and category.updated_at = choice.updated_at
    join public.category_groups category_group on category_group.id = category.group_id
      and category_group.household_id = destination.household_id and category_group.type in ('income', 'expense')
      and category_group.name = choice.group_name and category_group.type::text = choice.group_type
    order by category_group.id, category.id, choice.line
    for share of category_group, category
  ) select count(*) into category_count from locked_choices;
  if category_count <> jsonb_array_length(assignments) then
    raise exception 'A selected category changed or is no longer available. Review the categories again.' using errcode = '40001';
  end if;

  insert into public.transactions (
    household_id, account_id, date, amount_cents, currency, description, original_description,
    is_hidden, needs_review, category_id, category_overridden
  )
  select destination.household_id, destination.id, entry.date, entry.amount_cents::bigint, destination.currency,
    btrim(entry.description), coalesce(nullif(btrim(entry.original_description), ''), btrim(entry.description)),
    coalesce(entry.hidden, false), true, choice.category_id, choice.category_id is not null
  from jsonb_to_recordset(p_rows) as entry(line integer, date date, amount_cents numeric, description text,
    original_description text, hidden boolean)
  left join jsonb_to_recordset(assignments) as choice(line integer, category_id uuid) on choice.line = entry.line
  where entry.line = any(expected_lines);
  get diagnostics written = row_count;
  return query select preview.new_lines, preview.exact_match_lines, preview.possible_match_lines,
    preview.pending_match_lines, preview.pending_match_deadlines, written, false;
end;
$$;

revoke all on function public.import_reviewed_csv_transactions_v4(uuid, text, jsonb, integer[], integer[], integer[], integer[], jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.import_reviewed_csv_transactions_v4(uuid, text, jsonb, integer[], integer[], integer[], integer[], jsonb)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261221051000', revision = null
    where singleton and contract = '20261221050000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
