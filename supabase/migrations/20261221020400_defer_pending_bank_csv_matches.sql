-- Review pending Plaid holds separately so importing a statement cannot create
-- a second posted transaction when the bank later settles a known hold.
-- These entry points remain security invokers under ledger RLS and financial MFA.
create function public.import_reviewed_csv_transactions_v2(
  p_account_id uuid, p_currency text, p_rows jsonb, p_approved_lines integer[] default null,
  p_reviewed_possible_lines integer[] default null, p_override_lines integer[] default null,
  p_reviewed_pending_lines integer[] default null
)
returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[],
  pending_match_lines integer[], inserted_count integer, preview_changed boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  destination public.accounts%rowtype;
  available_lines integer[];
  exact_lines integer[];
  possible_lines integer[];
  pending_lines integer[];
  approved_lines integer[];
  override_lines integer[] := coalesce(p_override_lines, '{}'::integer[]);
  written integer;
begin
  -- Serialize imports to an account and re-read its current ledger after the
  -- lock. RLS still applies to the account, existing rows, and inserted rows.
  select account.* into destination
    from public.accounts as account
   where account.id = p_account_id and account.deleted_at is null
     and account.id in (select public.current_visible_account_ids())
   for update;
  if not found then
    raise exception 'Destination account not found' using errcode = 'P0002';
  end if;
  if p_currency is distinct from destination.currency::text then
    raise exception 'Account currency changed. Choose the account again.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'CSV import rows must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 20000 then
    raise exception 'A CSV import can contain up to 20,000 transactions' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, amount_cents numeric)
    where row.line is null or row.line < 1 or row.date is null or not isfinite(row.date)
      or nullif(btrim(row.description), '') is null or row.amount_cents is null or row.amount_cents = 0
      or row.amount_cents <> trunc(row.amount_cents)
      or row.amount_cents not between -9007199254740991 and 9007199254740991
  ) or (
    select count(distinct line) from jsonb_to_recordset(p_rows) as row(line integer)
  ) <> jsonb_array_length(p_rows) then
    raise exception 'CSV rows must have distinct row numbers, dates, descriptions, and whole-cent amounts' using errcode = '22023';
  end if;

  with incoming as materialized (
    select row.line, row.date, row.amount_cents::bigint as cents,
           lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as description_key
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents numeric)
  ), existing_counts as materialized (
    select tx.date, tx.amount_cents as cents,
           lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as description_key,
           count(*) as count,
           count(*) filter (where tx.plaid_transaction_id is null) as manual_count
      from public.transactions as tx
     where tx.account_id = p_account_id and tx.household_id = destination.household_id
       and tx.currency = destination.currency and tx.parent_id is null and tx.deleted_at is null
       and not tx.is_pending
       and tx.date between (select min(incoming.date) from incoming) and (select max(incoming.date) from incoming)
     group by tx.date, tx.amount_cents, description_key
  ), incoming_ranked as (
    select incoming.*,
           row_number() over (partition by date, cents, description_key order by line) as same_description_rank
      from incoming
  ), exact_matches as materialized (
    select candidate.line, candidate.date, candidate.cents, candidate.description_key
      from incoming_ranked as candidate
      join existing_counts using (date, cents, description_key)
     where candidate.same_description_rank <= existing_counts.count
  ), available_bank_matches as (
    -- Exact matches use manual rows first, leaving any remaining bank rows
    -- available for the same-day same-amount fallback when Plaid renamed them.
    select existing.date, existing.cents,
           sum(existing.count - greatest(existing.manual_count, coalesce(exact.count, 0))) as count
      from existing_counts as existing
      left join (select date, cents, description_key, count(*) as count
                   from exact_matches group by date, cents, description_key) as exact
        using (date, cents, description_key)
     group by existing.date, existing.cents
  ), unmatched as materialized (
    select candidate.* from incoming as candidate
    where not exists (select 1 from exact_matches where line = candidate.line)
  ), pending_bank as materialized (
    select tx.id, tx.date, tx.authorized_date, tx.amount_cents as cents,
           lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as description_key
      from public.transactions as tx
     where tx.account_id = p_account_id and tx.household_id = destination.household_id
       and tx.currency = destination.currency and tx.parent_id is null and tx.deleted_at is null
       and tx.is_pending and tx.plaid_transaction_id is not null
  ), ranked_pending_candidates as (
    -- Holds may post on a different date or with a different amount or label.
    -- Prefer matching amount and description, and keep every tied candidate
    -- deferred when the statement alone cannot distinguish occurrences.
    select candidate.line, dense_rank() over (
      partition by hold.id
      order by (candidate.cents = hold.cents and candidate.description_key = hold.description_key) desc
    ) as match_rank
      from unmatched as candidate
      join pending_bank as hold on
        (
          (candidate.date = hold.date or candidate.date = hold.authorized_date)
          and (candidate.cents = hold.cents
            or (sign(candidate.cents) = sign(hold.cents) and candidate.description_key = hold.description_key))
        ) or (
          candidate.cents = hold.cents and candidate.description_key = hold.description_key
          and (abs((candidate.date - date '2000-01-01')::bigint - (hold.date - date '2000-01-01')) <= 7
            or abs((candidate.date - date '2000-01-01')::bigint - (hold.authorized_date - date '2000-01-01')) <= 7)
        )
  ), pending_matches as materialized (
    select distinct line from ranked_pending_candidates where match_rank = 1
  ), unmatched_ranked as (
    select candidate.*, row_number() over (partition by date, cents order by line) as same_amount_rank
      from unmatched as candidate
     where not exists (select 1 from pending_matches where line = candidate.line)
  ), possible_matches as materialized (
    select candidate.line
      from unmatched_ranked as candidate
      join available_bank_matches using (date, cents)
     where candidate.same_amount_rank <= available_bank_matches.count
  )
  select
    array(select candidate.line from unmatched_ranked as candidate
          where not exists (select 1 from possible_matches where line = candidate.line) order by candidate.line),
    array(select line from exact_matches order by line),
    array(select line from possible_matches order by line),
    array(select line from pending_matches order by line)
    into available_lines, exact_lines, possible_lines, pending_lines;

  if p_approved_lines is null then
    return query select available_lines, exact_lines, possible_lines, pending_lines, 0, false;
    return;
  end if;

  -- Only reviewed, weak bank matches can be overridden. A retry after a
  -- successful write finds the imported original description as an exact match.
  approved_lines := array(select distinct line from unnest(available_lines || override_lines) as row(line) order by line);
  if p_approved_lines is distinct from approved_lines
    or p_reviewed_pending_lines is distinct from pending_lines
    or not (override_lines <@ possible_lines)
    or (cardinality(override_lines) > 0 and p_reviewed_possible_lines is null)
    or (p_reviewed_possible_lines is not null and p_reviewed_possible_lines is distinct from possible_lines)
  then
    return query select available_lines, exact_lines, possible_lines, pending_lines, 0, true;
    return;
  end if;

  insert into public.transactions (
    household_id, account_id, date, amount_cents, currency, description, original_description, is_hidden, needs_review
  )
  select destination.household_id, destination.id, row.date, row.amount_cents::bigint, destination.currency,
         btrim(row.description), coalesce(nullif(btrim(row.original_description), ''), btrim(row.description)),
         coalesce(row.hidden, false), true
    from jsonb_to_recordset(p_rows) as row(line integer, date date, amount_cents numeric, description text, original_description text, hidden boolean)
   where row.line = any(approved_lines);
  get diagnostics written = row_count;
  return query select available_lines, exact_lines, possible_lines, pending_lines, written, false;
end;
$$;

revoke all on function public.import_reviewed_csv_transactions_v2(uuid, text, jsonb, integer[], integer[], integer[], integer[]) from public, anon;
grant execute on function public.import_reviewed_csv_transactions_v2(uuid, text, jsonb, integer[], integer[], integer[], integer[]) to authenticated;

-- Existing reviewed clients see deferred holds in their possible matches.
-- Keep the account lock acquired on preview through the subsequent commit.
create or replace function public.import_reviewed_csv_transactions(
  p_account_id uuid, p_currency text, p_rows jsonb, p_approved_lines integer[] default null,
  p_reviewed_possible_lines integer[] default null, p_override_lines integer[] default null
)
returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[],
  inserted_count integer, preview_changed boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  review record;
  possible_lines integer[];
begin
  select * into review
    from public.import_reviewed_csv_transactions_v2(p_account_id, p_currency, p_rows);
  possible_lines := array(
    select line from unnest(review.possible_match_lines || review.pending_match_lines) as row(line) order by line
  );

  if p_approved_lines is null then
    return query select review.new_lines, review.exact_match_lines, possible_lines, 0, false;
    return;
  end if;
  if coalesce(p_override_lines, '{}'::integer[]) && review.pending_match_lines then
    raise exception 'Wait for pending bank activity to post or clear before importing these rows.' using errcode = '22023';
  end if;
  if (p_reviewed_possible_lines is not null or cardinality(review.pending_match_lines) > 0)
    and p_reviewed_possible_lines is distinct from possible_lines
  then
    return query select review.new_lines, review.exact_match_lines, possible_lines, 0, true;
    return;
  end if;

  return query
    select result.new_lines, result.exact_match_lines, possible_lines, result.inserted_count, result.preview_changed
    from public.import_reviewed_csv_transactions_v2(
      p_account_id, p_currency, p_rows, p_approved_lines,
      case when p_reviewed_possible_lines is not null then review.possible_match_lines end,
      p_override_lines, review.pending_match_lines
    ) as result;
end;
$$;

-- The oldest clients cannot display possible or pending matches separately.
create or replace function public.import_csv_transactions(
  p_account_id uuid, p_currency text, p_rows jsonb, p_approved_lines integer[] default null
)
returns table (new_lines integer[], inserted_count integer, preview_changed boolean)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  review record;
begin
  select * into review
    from public.import_reviewed_csv_transactions_v2(p_account_id, p_currency, p_rows);
  if cardinality(review.pending_match_lines) > 0 then
    raise exception 'Wait for pending bank activity to post or clear before importing this statement.' using errcode = '22023';
  end if;
  if p_approved_lines is null then
    return query select review.new_lines, 0, false;
    return;
  end if;

  return query
    select result.new_lines, result.inserted_count, result.preview_changed
    from public.import_reviewed_csv_transactions_v2(
      p_account_id, p_currency, p_rows, p_approved_lines, p_reviewed_pending_lines => review.pending_match_lines
    ) as result;
end;
$$;
