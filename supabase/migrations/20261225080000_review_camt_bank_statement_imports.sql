-- CAMT and other statement previews call this account-locked CSV matcher.
-- With many identical debits, joining two ranked lists can compare every
-- occurrence with every other occurrence. Group each bucket once and use
-- the incoming occurrence number to index its ordered posting IDs.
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
  ), purchase_keys as materialized (
    select distinct date, cents, description_key from incoming
  ), posted as materialized (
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
  ), posting_groups as (
    -- Prefer entries without an alternative authorization-date match.
    select posted.date, posted.cents, posted.description_key,
           array_agg(posted.id order by (alternative.date is not null), posted.id) as ids
      from posted
      left join purchase_keys as alternative
        on alternative.date = posted.authorization_date and alternative.cents = posted.cents
        and alternative.description_key = posted.description_key
     group by posted.date, posted.cents, posted.description_key
  ), exact_matches as materialized (
    select candidate.line, posting_groups.ids[candidate.same_description_rank] as id
      from incoming_ranked as candidate
      join posting_groups using (date, cents, description_key)
     where candidate.same_description_rank <= cardinality(posting_groups.ids)
  ), unmatched_posted as materialized (
    select posted.* from posted
    where not exists (select 1 from exact_matches where exact_matches.id = posted.id)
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
    select authorization_date, cents, description_key, array_agg(id order by date, id) as ids
      from unmatched_posted where authorization_date is not null
      group by authorization_date, cents, description_key
  ), authorization_matches as materialized (
    select candidate.line, evidence.ids[candidate.authorization_rank] as id
      from not_deferred as candidate
      join authorization_evidence as evidence
        on candidate.date = evidence.authorization_date and candidate.cents = evidence.cents
        and candidate.description_key = evidence.description_key
      where candidate.authorization_rank <= cardinality(evidence.ids)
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
   join unnest(approved_lines) approved(line) using (line);
  get diagnostics written = row_count;
  return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, written, false;
end;
$$;

-- Accept CAMT only for depository accounts and check nearby postings on both
-- linked and manual destinations. Keep the exact format in the receipt digest.
create or replace function public.import_reviewed_bank_statement(
  p_account_id uuid, p_currency text, p_rows jsonb, p_format text, p_reader_id uuid, p_request_id uuid,
  p_destination jsonb, p_approved_lines integer[] default null, p_reviewed_possible_lines integer[] default null,
  p_override_lines integer[] default null, p_reviewed_pending_lines integer[] default null,
  p_previous_request_id uuid default null
)
returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[],
  pending_match_lines integer[], pending_match_deadlines jsonb, inserted_count integer, preview_changed boolean,
  statement_saved boolean
)
language plpgsql security invoker set search_path = '' as $$
declare
  destination public.accounts%rowtype;
  previous mintea_statement_import.receipts%rowtype;
  review_key uuid;
  settled integer[] := '{}'::integer[];
  preview record;
  available_lines integer[];
  exact_lines integer[];
  possible_lines integer[];
  nearby_lines integer[];
  -- Dense indexes keep storage proportional to the evidence we can use, even
  -- when a statement repeats a line number range sparsely or has many
  -- equal charges. All matching state is local to this invocation.
  statement_lines integer[];
  line_keys integer[][];
  postings integer[];
  list_sizes integer[];
  next_unused integer[];
  checked_key integer[];
  checked_line integer[];
  reached_keys integer[];
  posting_owner integer[];
  line_posting integer[];
  prior_line integer[];
  key_source integer[];
  probe_cursor integer[];
  probes_left integer[];
  candidate_queue integer[];
  visit integer := 0;
  front integer;
  back integer;
  current_line integer;
  other_line integer;
  bucket integer;
  last_edge integer;
  next_edge integer;
  free_posting integer;
  former_posting integer;
  posting_count integer;
  pending_lines integer[];
  pending_deadlines jsonb;
  expected_lines integer[];
  input_hash bytea;
  approval_hash bytea;
  manual_account boolean;
  written integer;
begin
  if not coalesce(public.financial_mfa_authorized(), false) or p_format is null or p_format not in ('simplefin', 'ofx', 'qfx', 'camt') or p_request_id is null
    or p_reader_id is null or p_reader_id is distinct from (select auth.uid())
    or jsonb_typeof(p_destination) is distinct from 'object' then
    raise exception 'Verify your account and review the statement again.' using errcode = '42501';
  end if;

  -- The existing matcher validates MFA, scope, currency and rows, and holds
  -- the profile and account locks through this entire preview or commit.
  select * into strict preview from public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, p_rows);
  select account.* into destination from public.accounts account
    where account.id = p_account_id and not account.is_hidden and account.deleted_at is null
      and account.merged_into_account_id is null and account.type in ('credit', 'depository');
  if not found or p_destination is distinct from jsonb_build_object(
    'name', destination.name, 'owner_user_id', destination.owner_user_id, 'household_id', destination.household_id,
    'visibility', destination.visibility, 'type', destination.type, 'is_manual', destination.is_manual,
    'plaid_item_id', destination.plaid_item_id, 'plaid_account_id', destination.plaid_account_id
  ) then
    raise exception 'The destination account changed. Choose it again and review the import.' using errcode = '40001';
  end if;
  if p_format = 'camt' and destination.type <> 'depository' then
    raise exception 'Choose a depository account for this CAMT statement.' using errcode = '42501';
  end if;
  manual_account := destination.is_manual and destination.plaid_item_id is null and destination.plaid_account_id is null;
  if p_format = 'simplefin' and (not manual_account or destination.owner_user_id <> p_reader_id) then
    raise exception 'Choose your own manual bank or card account for this SimpleFIN statement.' using errcode = '42501';
  end if;

  input_hash := sha256(convert_to(jsonb_build_array(p_account_id, p_currency, p_format, p_destination, p_rows)::text, 'UTF8'));
  approval_hash := sha256(convert_to(jsonb_build_array(
    p_approved_lines, p_reviewed_possible_lines, p_reviewed_pending_lines, p_override_lines
  )::text, 'UTF8'));
  select * into previous from mintea_statement_import.receipts receipt
    where receipt.reader_id = p_reader_id and receipt.request_id = p_request_id;
  if found and (previous.account_id <> p_account_id or previous.input_digest <> input_hash or
      previous.previous_request_id is distinct from p_previous_request_id or
      (p_approved_lines is not null and previous.approval_digest <> approval_hash)) then
    raise exception 'This statement request has already been used. Review the import again.' using errcode = '40001';
  end if;
  -- Continue only the same reader's identical statement and destination.
  -- Keep all occurrences in the matcher so two identical purchases retain
  -- their original ranks. Only the receipt can rule out a saved line.
  if previous.request_id is not null then
    review_key := previous.review_id;
  elsif p_previous_request_id is not null then
    select receipt.review_id into review_key from mintea_statement_import.receipts receipt
      where receipt.reader_id = p_reader_id and receipt.request_id = p_previous_request_id
        and receipt.account_id = p_account_id and receipt.input_digest = input_hash;
    if not found or exists (
      select 1 from mintea_statement_import.receipts child
      where child.reader_id = p_reader_id and child.previous_request_id = p_previous_request_id
    ) then
      raise exception 'This statement review changed. Check Activity before starting another import.' using errcode = '40001';
    end if;
  end if;
  -- Each approved line is stored once, even across many partial saves.
  if review_key is not null then
    settled := array(
      select line from mintea_statement_import.receipts receipt
      cross join lateral unnest(receipt.inserted_lines) saved(line)
      where receipt.reader_id = p_reader_id and receipt.review_id = review_key
        and receipt.account_id = p_account_id and receipt.input_digest = input_hash
    );
  end if;

  exact_lines := preview.exact_match_lines;
  possible_lines := preview.possible_match_lines;
  available_lines := preview.new_lines;
  pending_lines := preview.pending_match_lines;
  pending_deadlines := preview.pending_match_deadlines;
  if p_format = 'camt' and destination.plaid_item_id is not null and destination.plaid_account_id is not null then
    -- A CAMT memo can differ from Plaid's original text for the same payee.
    -- Also check the existing hold rules for exact posted matches, since v3
    -- skips those rows and CAMT allows readers to override the posted match.
    with incoming as (
      select row.line, row.date, row.amount_cents, exact.line is not null as exact_posting,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(row.description) as payee_key
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
      left join unnest(exact_lines) exact(line) using (line)
    ), holds as (
      select tx.date, tx.authorized_date, tx.amount_cents,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(tx.description) as payee_key,
        case when tx.deleted_at is not null then tx.plaid_pending_removed_at + interval '168 hours' end as retry_after
      from public.transactions tx
      where tx.account_id = destination.id and tx.household_id = destination.household_id and tx.currency = destination.currency
        and tx.is_pending and tx.plaid_transaction_id is not null and tx.parent_id is null
        and (tx.deleted_at is null or (tx.deleted_at = tx.plaid_pending_removed_at
          and tx.plaid_pending_removed_at + interval '168 hours' > statement_timestamp()))
    ), evidence as (
      select incoming.line, holds.retry_after
      from incoming join holds on
        (incoming.exact_posting and (incoming.date = holds.date or incoming.date = holds.authorized_date)
          and (incoming.amount_cents = holds.amount_cents or
            (sign(incoming.amount_cents) = sign(holds.amount_cents) and incoming.original_key = holds.original_key)))
        or (incoming.amount_cents = holds.amount_cents and
          (incoming.payee_key = holds.payee_key or (incoming.exact_posting and incoming.original_key = holds.original_key))
          and (abs((incoming.date - date '2000-01-01')::bigint - (holds.date - date '2000-01-01')) <= 7
            or abs((incoming.date - date '2000-01-01')::bigint - (holds.authorized_date - date '2000-01-01')) <= 7))
      union all
      -- An existing pending line with no deadline still has an active hold.
      select line, (pending_deadlines ->> line::text)::timestamptz from unnest(pending_lines) prior(line)
    ), deferred as (
      select line, case when bool_and(retry_after is not null) then max(retry_after) end as retry_after
      from evidence group by line
    )
    select coalesce(array_agg(line order by line), '{}'), coalesce(jsonb_object_agg(line, retry_after) filter (where retry_after is not null), '{}')
    into pending_lines, pending_deadlines from deferred;
  end if;
  if p_format = 'camt' then
    -- A bank transaction can have both a posting date and an authorization
    -- date. Its memo may differ from the payee on either day. A greedy join
    -- on any one of those fields can take the only match for a second line.
    --
    -- Build seven ordered lists per statement line. Lines with the same
    -- evidence share one list of postings instead of a cross product. Use
    -- dense indexes, never the file's line numbers, as array subscripts.
    with incoming as materialized (
      select row.line, row.date, row.amount_cents,
        saved.line is not null as reviewed, pending.line is not null as deferred,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(row.description) as payee_key
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
      left join unnest(pending_lines) pending(line) using (line)
      left join (select distinct line from unnest(settled) entry(line)) saved using (line)
      left join unnest(exact_lines) exact(line) using (line)
      where pending.line is null or exact.line is not null
    ), wanted as materialized (
      select i.line, i.date, i.amount_cents, i.reviewed, i.deferred, signal.strength, signal.label
      from incoming i
      cross join lateral (values
        (1, i.original_key), (2, i.payee_key),
        (3, i.original_key), (4, i.payee_key),
        (5, mintea_statement_import.payee_key(i.original_key)), (6, i.payee_key),
        (7, '')
      ) signal(strength, label)
      -- An exact pending row can reserve only the posting behind its
      -- original match. A saved line cannot claim a second, nearby debit.
      where (not i.deferred or signal.strength = 1)
        and (not i.reviewed or signal.strength <= 2)
        and (signal.strength not in (5, 6) or i.date between date '1000-01-01' and date '9999-12-31')
    ), posted as materialized (
      select row_number() over (order by tx.date, (tx.plaid_transaction_id is not null), tx.id)::integer as posting,
        tx.date, tx.amount_cents,
        case when tx.plaid_transaction_id is not null and tx.authorized_date <> tx.date
          then tx.authorized_date end as authorization_date,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(tx.description) as payee_key
      from public.transactions tx
      join (select distinct amount_cents from incoming) amounts on amounts.amount_cents = tx.amount_cents
      cross join (select min(date) as first_date, max(date) as last_date from incoming) span
      where tx.account_id = destination.id and tx.household_id = destination.household_id and tx.currency = destination.currency
        and not tx.is_pending and tx.deleted_at is null and tx.parent_id is null
        and (tx.date between span.first_date and span.last_date
          or tx.date between greatest(span.first_date, date '1000-01-01') - 1 and least(span.last_date, date '9999-12-31') + 1
          or (tx.plaid_transaction_id is not null and tx.authorized_date between span.first_date and span.last_date))
    ), offered as materialized (
      -- Expand each posting exactly once before joining statement labels.
      -- Repeating the lateral payee normalization for every same-amount
      -- key can be much more expensive than reading the ledger itself.
      select p.posting, p.amount_cents, signal.strength, signal.date, signal.label
      from posted p
      cross join lateral (values
        (1, p.date, p.original_key), (2, p.date, p.payee_key),
        (3, p.authorization_date, p.original_key), (4, p.authorization_date, p.payee_key),
        (5, case when p.date between date '0999-12-31' and date '10000-01-01' then p.date - 1 end, mintea_statement_import.payee_key(p.original_key)),
        (5, case when p.date between date '0999-12-31' and date '10000-01-01' then p.date + 1 end, mintea_statement_import.payee_key(p.original_key)),
        (6, case when p.date between date '0999-12-31' and date '10000-01-01' then p.date - 1 end, p.payee_key),
        (6, case when p.date between date '0999-12-31' and date '10000-01-01' then p.date + 1 end, p.payee_key),
        (7, p.date, '')
      ) signal(strength, date, label)
      where signal.date is not null
    ), edges as materialized (
      select o.posting, key.*,
        row_number() over (order by key.strength, key.date, key.amount_cents, key.label, o.posting)::integer as position,
        count(*) over (partition by key.strength, key.date, key.amount_cents, key.label)::integer as size
      from offered o
      join (select distinct strength, date, amount_cents, label from wanted) key
        using (strength, date, amount_cents, label)
    ), lists as materialized (
      select strength, date, amount_cents, label, min(position) as first_edge
      from edges group by strength, date, amount_cents, label
    ), choices as (
      select w.line, w.reviewed, w.deferred, array[
        max(first_edge) filter (where w.strength = 1),
        -- Keep a receipt on its original posting whenever that evidence
        -- survives. Moving it to a payee-only match can conceal a new row.
        case when not w.reviewed or count(*) filter (where w.strength = 1) = 0
          then max(first_edge) filter (where w.strength = 2) end,
        max(first_edge) filter (where w.strength = 3), max(first_edge) filter (where w.strength = 4),
        max(first_edge) filter (where w.strength = 5), max(first_edge) filter (where w.strength = 6),
        max(first_edge) filter (where w.strength = 7)
      ] as starts
      from wanted w join lists using (strength, date, amount_cents, label)
      group by w.line, w.reviewed, w.deferred
    )
    select array_agg(line order by reviewed desc, deferred desc, line),
      array_agg(starts order by reviewed desc, deferred desc, line),
      (select array_agg(posting order by position) from edges),
      (select array_agg(size order by position) from edges),
      (select count(*)::integer from posted)
    into statement_lines, line_keys, postings, list_sizes, posting_count
    from choices;

    -- Admit weaker evidence one level at a time. A search may move an
    -- already paired line to another posting only if every earlier line
    -- remains covered. The result is deterministic even for repeated rows.
    possible_lines := '{}';
    exact_lines := '{}';
    if cardinality(statement_lines) > 0 then
      posting_owner := array_fill(0, array[posting_count]);
      line_posting := array_fill(0, array[cardinality(statement_lines)]);
      for strength in 1..7 loop
        for root in 1..cardinality(statement_lines) loop
          continue when line_posting[root] <> 0;
          visit := visit + 1;
          front := 1;
          back := 0;
          candidate_queue := '{}';
          current_line := root;
          prior_line[root] := 0;
          reached_keys := '{}';
          free_posting := null;
          <<search>>
          loop
            for kind in 1..strength loop
              bucket := line_keys[current_line][kind];
              continue when bucket is null or checked_key[bucket] in (visit, -strength);
              checked_key[bucket] := visit;


              -- Occupied postings can change hands, but never become free.
              -- Resume at the cursor for equal charges instead of scanning
              -- the whole list again for every occurrence.
              last_edge := bucket + list_sizes[bucket] - 1;
              next_edge := coalesce(next_unused[bucket], bucket);
              while next_edge <= last_edge and posting_owner[postings[next_edge]] <> 0 loop
                next_edge := next_edge + 1;
              end loop;
              next_unused[bucket] := next_edge;
              if next_edge <= last_edge then
                free_posting := postings[next_edge];
                exit search;
              end if;

              -- Queue the list itself. There may be thousands of identical
              -- postings, but only one owner needs to find another match.
              back := back + 1;
              reached_keys := array_append(reached_keys, bucket);
              key_source[bucket] := current_line;
              probes_left[bucket] := list_sizes[bucket];
              candidate_queue[back] := bucket;
            end loop;

            -- Visit one owner at a time. Rotate the starting position on
            -- successive searches so moving a whole group of equal charges
            -- does not repeatedly scan the already reassigned prefix.
            loop
              exit search when front > back;
              -- Interleave full lists. One blocked original-memo list
              -- must not delay an available alternative in a payee list.
              bucket := candidate_queue[front];
              front := front + 1;
              probes_left[bucket] := probes_left[bucket] - 1;
              if probes_left[bucket] > 0 then
                back := back + 1;
                candidate_queue[back] := bucket;
              end if;
              next_edge := coalesce(probe_cursor[bucket], bucket);
              probe_cursor[bucket] := case when next_edge + 1 = bucket + list_sizes[bucket]
                then bucket else next_edge + 1 end;
              other_line := posting_owner[postings[next_edge]];
              continue when checked_line[other_line] = visit;
              checked_line[other_line] := visit;
              prior_line[other_line] := key_source[bucket];
              current_line := other_line;
              exit;
            end loop;
          end loop search;
          if free_posting is null then
            -- This entire component has no spare posting until the next
            -- level introduces new evidence. Skip it for duplicate lines.
            foreach bucket in array reached_keys loop
              checked_key[bucket] := -strength;
            end loop;
          else
            while current_line <> 0 loop
              former_posting := line_posting[current_line];
              line_posting[current_line] := free_posting;
              posting_owner[free_posting] := current_line;
              free_posting := former_posting;
              current_line := prior_line[current_line];
            end loop;
            possible_lines := array_append(possible_lines, statement_lines[root]);
          end if;
        end loop;
      end loop;
      possible_lines := array(select unnest(possible_lines) as line except select unnest(pending_lines) order by line);
    end if;
    available_lines := array(
      select unnest(preview.new_lines || preview.exact_match_lines || preview.possible_match_lines) as line
      except select unnest(possible_lines || pending_lines) order by line
    );
  elsif manual_account then
    -- Match the same original description first, then the display payee (for
    -- example, an OFX statement can add a memo SimpleFIN doesn't display).
    -- Let only the remaining ledger entries supply same-day amount evidence.
    with incoming as materialized (
      select row.line, row.date, row.amount_cents,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(row.description) as payee_key
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
    ), posted as materialized (
      select tx.id, tx.date, tx.amount_cents,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(tx.description) as payee_key
      from public.transactions tx
      cross join (select min(incoming.date) as first_date, max(incoming.date) as last_date from incoming) span
      where tx.account_id = destination.id and tx.household_id = destination.household_id
        and tx.currency = destination.currency and tx.date between span.first_date and span.last_date
        and not tx.is_pending and tx.deleted_at is null and tx.parent_id is null
    ), same_original as materialized (
      select incoming.line, posted.id
      from (
        select incoming.*, row_number() over (partition by date, amount_cents, original_key order by line) as occurrence
        from incoming
      ) incoming
      join (
        select posted.*, row_number() over (partition by date, amount_cents, original_key order by id) as occurrence
        from posted
      ) posted using (date, amount_cents, original_key, occurrence)
    ), remaining_incoming as materialized (
      select incoming.* from incoming where not exists (select 1 from same_original where same_original.line = incoming.line)
    ), remaining_posted as materialized (
      select posted.* from posted where not exists (select 1 from same_original where same_original.id = posted.id)
    ), same_payee as materialized (
      select incoming.line, posted.id
      from (
        select remaining_incoming.*, row_number() over (partition by date, amount_cents, payee_key order by line) as occurrence
        from remaining_incoming
      ) incoming
      join (
        select remaining_posted.*, row_number() over (partition by date, amount_cents, payee_key order by id) as occurrence
        from remaining_posted
      ) posted using (date, amount_cents, payee_key, occurrence)
    ), remaining_amounts as (
      select date, amount_cents, count(*) as count
      from remaining_posted
      where not exists (select 1 from same_payee where same_payee.id = remaining_posted.id)
      group by date, amount_cents
    ), same_amount as (
      select incoming.line
      from (
        select remaining_incoming.*, row_number() over (partition by date, amount_cents order by line) as occurrence
        from remaining_incoming
        where not exists (select 1 from same_payee where same_payee.line = remaining_incoming.line)
      ) incoming
      join remaining_amounts using (date, amount_cents)
      where incoming.occurrence <= remaining_amounts.count
    )
    select array(select line from same_original union all select line from same_payee union all select line from same_amount order by line)
    into possible_lines;

    -- A manual payee match can change which occurrence the CSV matcher
    -- placed in each set. Partition the original lines by this allocation.
    exact_lines := '{}';
    available_lines := array(
      select unnest(preview.new_lines || preview.exact_match_lines || preview.possible_match_lines) as line
      except select unnest(possible_lines || pending_lines) order by line
    );

    -- Statement posting dates and the household's reporting dates may
    -- differ by a day. Require the same signed amount and description words
    -- before offering an adjacent-date row for review. Only consider rows
    -- still available after exact, possible and pending matching.
    select array(
      select row.line
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
      join unnest(available_lines) candidate(line) using (line)
      where row.date between date '1000-01-01' and date '9999-12-31'
        and exists (
          select 1 from public.transactions tx
          where tx.account_id = destination.id and tx.household_id = destination.household_id
            and tx.currency = destination.currency and tx.amount_cents = row.amount_cents
            and tx.date between row.date - 1 and row.date + 1 and tx.date <> row.date
            and not tx.is_pending and tx.deleted_at is null and tx.parent_id is null
            and exists (
              select 1
              from (values
                (tx.description, row.description),
                (coalesce(nullif(btrim(tx.original_description), ''), tx.description),
                  coalesce(nullif(btrim(row.original_description), ''), row.description))
              ) labels(stored, incoming)
              where mintea_statement_import.payee_key(labels.stored) = mintea_statement_import.payee_key(labels.incoming)
            )
        )
      order by row.line
    ) into nearby_lines;
    possible_lines := array(select line from unnest(possible_lines || nearby_lines) entry(line) order by line);
    available_lines := array(
      select unnest(available_lines) as line except select unnest(nearby_lines) order by line
    );
  end if;

  if cardinality(settled) > 0 then
    exact_lines := array(select distinct line from unnest(exact_lines || settled) entry(line) order by line);
    available_lines := array(select unnest(available_lines) as line except select unnest(exact_lines) order by line);
    possible_lines := array(select unnest(possible_lines) as line except select unnest(exact_lines) order by line);
    pending_lines := array(select unnest(pending_lines) as line except select unnest(exact_lines) order by line);
    pending_deadlines := pending_deadlines - settled::text[];
  end if;
  if previous.request_id is not null then
    return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines,
      case when p_approved_lines is null then 0 else cardinality(previous.inserted_lines) end, false, true;
    return;
  end if;

  if p_approved_lines is null then
    return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, 0, false, false;
    return;
  end if;

  expected_lines := array(select distinct line from unnest(available_lines || p_override_lines) entry(line) order by line);
  if p_override_lines is null or p_approved_lines is distinct from expected_lines
    or p_reviewed_possible_lines is distinct from possible_lines or p_reviewed_pending_lines is distinct from pending_lines
    or not (p_override_lines <@ possible_lines)
    or cardinality(p_override_lines) <> (select count(distinct line) from unnest(p_override_lines) entry(line))
    or cardinality(expected_lines) = 0 then
    return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, 0, true, false;
    return;
  end if;

  insert into mintea_statement_import.receipts (
    reader_id, household_id, request_id, previous_request_id, review_id, account_id, input_digest, approval_digest, inserted_lines
  ) values (
    p_reader_id, destination.household_id, p_request_id, p_previous_request_id, coalesce(review_key, p_request_id),
    destination.id, input_hash, approval_hash, expected_lines
  );
  insert into public.transactions (
    household_id, account_id, date, amount_cents, currency, description, original_description, is_hidden, needs_review
  )
  select destination.household_id, destination.id, row.date, row.amount_cents, destination.currency, btrim(row.description),
    coalesce(nullif(btrim(row.original_description), ''), btrim(row.description)), coalesce(row.hidden, false), true
  from jsonb_to_recordset(p_rows) as row(line integer, date date, amount_cents bigint, description text, original_description text, hidden boolean)
  join unnest(expected_lines) approved(line) using (line);
  get diagnostics written = row_count;
  return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, written, false, true;
end
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225080000', revision = null
    where singleton and contract = '20261225060000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
