-- Review posted bank transactions whose authorization date matches the CSV.
-- Both the ordinary and categorized import paths use this account-locked matcher.
create or replace function public.import_reviewed_csv_transactions_v3(
  p_account_id uuid, p_currency text, p_rows jsonb, p_approved_lines integer[] default null,
  p_reviewed_possible_lines integer[] default null, p_override_lines integer[] default null,
  p_reviewed_pending_lines integer[] default null
)
returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[],
  pending_match_lines integer[], pending_match_deadlines jsonb,
  inserted_count integer, preview_changed boolean
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  active_household uuid;
  destination public.accounts%rowtype;
  available_lines integer[];
  exact_lines integer[];
  possible_lines integer[];
  pending_lines integer[];
  pending_deadlines jsonb;
  approved_lines integer[];
  override_lines integer[] := coalesce(p_override_lines, '{}'::integer[]);
  written integer;
begin
  -- Join and exit also lock this profile before moving accounts or memberships.
  -- Hold it from preview through insertion so the active household cannot change.
  select profile.household_id into active_household
    from public.profiles profile
   where profile.id = (select auth.uid())
   for share;

  -- Serialize imports to an account and re-read its current ledger after the
  -- lock. RLS still applies to the account, existing rows, and inserted rows.
  select account.* into destination
    from public.accounts as account
   where account.id = p_account_id and account.deleted_at is null
     and account.household_id = active_household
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
  ), incoming_ranked as (
    select incoming.*,
           row_number() over (partition by date, cents, description_key order by line) as same_description_rank
      from incoming
  ), posted as (
    select tx.id, tx.date, tx.amount_cents as cents,
           case when tx.plaid_transaction_id is not null and tx.authorized_date <> tx.date then tx.authorized_date end as authorization_date,
           lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as description_key
      from public.transactions as tx
      cross join (select min(incoming.date) as first_date, max(incoming.date) as last_date from incoming) as span
     where tx.account_id = p_account_id and tx.household_id = destination.household_id
       and tx.currency = destination.currency and tx.parent_id is null and tx.deleted_at is null
       and not tx.is_pending
       and (tx.date between span.first_date and span.last_date
         or (tx.plaid_transaction_id is not null and tx.authorized_date between span.first_date and span.last_date))
  ), posted_ranked as materialized (
    -- Match exact date, amount and description first. Prefer posted records
    -- that do not also have a matching authorization-date row.
    select posted.*, row_number() over (partition by posted.date, posted.cents, posted.description_key
           order by (alternative.line is not null), posted.id) as same_description_rank
      from posted
      left join incoming_ranked as alternative
        on alternative.date = posted.authorization_date and alternative.cents = posted.cents
        and alternative.description_key = posted.description_key and alternative.same_description_rank = 1
  ), exact_matches as materialized (
    select candidate.line, posted_ranked.id
      from incoming_ranked as candidate
      join posted_ranked using (date, cents, description_key, same_description_rank)
  ), unmatched_posted as materialized (
    select posted_ranked.* from posted_ranked
    where not exists (select 1 from exact_matches where exact_matches.id = posted_ranked.id)
  ), unmatched as materialized (
    select candidate.* from incoming as candidate
    where not exists (select 1 from exact_matches where line = candidate.line)
  ), pending_bank as materialized (
    select tx.id, tx.date, tx.authorized_date, tx.amount_cents as cents,
           case when tx.deleted_at is not null then tx.plaid_pending_removed_at + interval '168 hours' end as retry_after,
           lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as description_key
      from public.transactions as tx
     where tx.account_id = p_account_id and tx.household_id = destination.household_id
       and tx.currency = destination.currency and tx.parent_id is null
       and destination.plaid_item_id is not null and destination.plaid_account_id is not null
       and tx.is_pending and tx.plaid_transaction_id is not null
       and (
         tx.deleted_at is null or (
           tx.deleted_at = tx.plaid_pending_removed_at
           and tx.plaid_pending_removed_at + interval '168 hours' > statement_timestamp()
         )
       )
  ), ranked_pending_candidates as (
    -- Holds may post on a different date or with a different amount or label.
    -- Prefer matching amount and description, and keep every tied candidate
    -- deferred when the statement alone cannot distinguish occurrences.
    select candidate.line, hold.retry_after, dense_rank() over (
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
    select line, case when bool_and(retry_after is not null) then max(retry_after) end as retry_after
    from ranked_pending_candidates where match_rank = 1 group by line
  ), not_deferred as materialized (
    select candidate.*, row_number() over (partition by date, cents, description_key order by line) as authorization_rank
      from unmatched as candidate
      where not exists (select 1 from pending_matches where pending_matches.line = candidate.line)
  ), authorization_evidence as (
    select id, authorization_date, cents, description_key,
           row_number() over (partition by authorization_date, cents, description_key order by date, id) as authorization_rank
      from unmatched_posted where authorization_date is not null
  ), authorization_matches as materialized (
    -- A CSV can carry the purchase date while Mintea carries the bank's
    -- posting date. Preserve a reviewed override for genuinely separate rows.
    select candidate.line, evidence.id
      from not_deferred as candidate
      join authorization_evidence as evidence
        on candidate.date = evidence.authorization_date and candidate.cents = evidence.cents
        and candidate.description_key = evidence.description_key and candidate.authorization_rank = evidence.authorization_rank
  ), available_posted_matches as (
    -- A posted entry can supply evidence for only one CSV line, even when
    -- both its posting date and its authorization date appear in the file.
    select posted_entry.date, posted_entry.cents, count(*) as count
      from unmatched_posted as posted_entry
      where not exists (select 1 from authorization_matches where authorization_matches.id = posted_entry.id)
      group by posted_entry.date, posted_entry.cents
  ), unmatched_ranked as (
    select candidate.*, row_number() over (partition by date, cents order by line) as same_amount_rank
      from not_deferred as candidate
      where not exists (select 1 from authorization_matches where authorization_matches.line = candidate.line)
  ), possible_matches as materialized (
    select line from authorization_matches
    union all
    select candidate.line
      from unmatched_ranked as candidate
      join available_posted_matches using (date, cents)
      where candidate.same_amount_rank <= available_posted_matches.count
  )
  select
    array(select candidate.line from unmatched_ranked as candidate
          where not exists (select 1 from possible_matches where line = candidate.line) order by candidate.line),
    array(select line from exact_matches order by line),
    array(select line from possible_matches order by line),
    array(select line from pending_matches order by line),
    coalesce((select jsonb_object_agg(line, retry_after) from pending_matches where retry_after is not null), '{}'::jsonb)
    into available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines;

  if p_approved_lines is null then
    return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, 0, false;
    return;
  end if;

  -- Only reviewed possible matches can be overridden. A retry after a
  -- successful write finds the imported original description as an exact match.
  approved_lines := array(select distinct line from unnest(available_lines || override_lines) as row(line) order by line);
  if p_approved_lines is distinct from approved_lines
    or p_reviewed_pending_lines is distinct from pending_lines
    or not (override_lines <@ possible_lines)
    or (cardinality(override_lines) > 0 and p_reviewed_possible_lines is null)
    or (p_reviewed_possible_lines is not null and p_reviewed_possible_lines is distinct from possible_lines)
  then
    return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, 0, true;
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
  return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, written, false;
end;
$$;

-- A replacement keeps the old grants, which can differ between hosts.
revoke all on function public.import_reviewed_csv_transactions_v3(uuid, text, jsonb, integer[], integer[], integer[], integer[])
  from public, anon, authenticated, service_role;
grant execute on function public.import_reviewed_csv_transactions_v3(uuid, text, jsonb, integer[], integer[], integer[], integer[])
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261224040000', revision = null
    where singleton and contract = '20261224030000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
