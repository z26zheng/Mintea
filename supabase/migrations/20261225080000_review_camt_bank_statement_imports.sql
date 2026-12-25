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
  used_postings uuid[];
  nearby_postings uuid[];
  compare_original boolean;
  nearby_group record;
  incoming_index integer;
  posted_index integer;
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
      select row.line, row.date, row.amount_cents, row.line = any(exact_lines) as exact_posting,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(row.description) as payee_key
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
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
  if manual_account or p_format = 'camt' then
    -- Match the same original description first, then the display payee. For
    -- CAMT, prefer equivalent postings with no authorization-date candidate.
    with incoming as materialized (
      select row.line, row.date, row.amount_cents, p_format = 'camt' and saved.line is not null as reviewed,
        pending.line is not null as deferred,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(row.description) as payee_key
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
      left join unnest(pending_lines) pending(line) using (line)
      left join (select distinct line from unnest(settled) entry(line)) saved using (line)
      where pending.line is null or row.line = any(exact_lines)
    ), posted as materialized (
      select tx.id, tx.date, tx.amount_cents,
        case when p_format = 'camt' and tx.plaid_transaction_id is not null and tx.authorized_date <> tx.date
          then tx.authorized_date end as authorization_date,
        lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as original_key,
        mintea_statement_import.payee_key(tx.description) as payee_key
      from public.transactions tx
      cross join (select min(incoming.date) as first_date, max(incoming.date) as last_date from incoming) span
      where tx.account_id = destination.id and tx.household_id = destination.household_id
        and tx.currency = destination.currency and (tx.date between span.first_date and span.last_date or
          (p_format = 'camt' and tx.plaid_transaction_id is not null and tx.authorized_date between span.first_date and span.last_date))
        and not tx.is_pending and tx.deleted_at is null and tx.parent_id is null
    ), authorization_candidates as materialized (
      select distinct date, amount_cents, original_key from incoming
      where p_format = 'camt' and not reviewed and not deferred
    ), same_original as materialized (
      select incoming.line, posted.id
      from (
        select incoming.*, row_number() over (partition by date, amount_cents, original_key order by reviewed desc, line) as occurrence
        from incoming
      ) incoming
      join (
        select posted.*, row_number() over (partition by posted.date, posted.amount_cents, posted.original_key
          order by (alternative.date is not null), posted.id) as occurrence
        from posted
        left join authorization_candidates alternative
          on alternative.date = posted.authorization_date and alternative.amount_cents = posted.amount_cents
          and alternative.original_key = posted.original_key
      ) posted using (date, amount_cents, original_key, occurrence)
    ), remaining_incoming as materialized (
      select incoming.* from incoming
      where not incoming.deferred and not exists (select 1 from same_original where same_original.line = incoming.line)
    ), remaining_posted as materialized (
      select posted.* from posted where not exists (select 1 from same_original where same_original.id = posted.id)
    ), same_payee as materialized (
      select incoming.line, posted.id
      from (
        select remaining_incoming.*, row_number() over (partition by date, amount_cents, payee_key order by reviewed desc, line) as occurrence
        from remaining_incoming
      ) incoming
      join (
        select remaining_posted.*, row_number() over (partition by remaining_posted.date, remaining_posted.amount_cents, remaining_posted.payee_key
          order by (alternative.date is not null), remaining_posted.id) as occurrence
        from remaining_posted
        left join authorization_candidates alternative
          on alternative.date = remaining_posted.authorization_date and alternative.amount_cents = remaining_posted.amount_cents
          and alternative.original_key = remaining_posted.original_key
      ) posted using (date, amount_cents, payee_key, occurrence)
    ), unmatched_incoming as materialized (
      select remaining_incoming.* from remaining_incoming
      where not exists (select 1 from same_payee where same_payee.line = remaining_incoming.line)
    ), unmatched_posted as materialized (
      select remaining_posted.* from remaining_posted
      where not exists (select 1 from same_payee where same_payee.id = remaining_posted.id)
    ), same_authorization as materialized (
      select incoming.line, posted.id
      from (
        select unmatched_incoming.*, row_number() over (partition by date, amount_cents, original_key order by line) as occurrence
        from unmatched_incoming where p_format = 'camt' and not reviewed
      ) incoming
      join (
        select unmatched_posted.*,
          row_number() over (partition by authorization_date, amount_cents, original_key order by date, id) as occurrence
        from unmatched_posted where authorization_date is not null
      ) posted on posted.authorization_date = incoming.date and posted.amount_cents = incoming.amount_cents
        and posted.original_key = incoming.original_key and posted.occurrence = incoming.occurrence
    ), same_amount as (
      select incoming.line, posted.id
      from (
        select unmatched_incoming.*, row_number() over (partition by date, amount_cents order by line) as occurrence
        from unmatched_incoming
        where p_format <> 'camt' and not reviewed
      ) incoming
      join (
        select unmatched_posted.*, row_number() over (partition by date, amount_cents order by id) as occurrence
        from unmatched_posted
      ) posted using (date, amount_cents, occurrence)
    ), matched as (
      select * from same_original union all select * from same_payee
      union all select * from same_authorization union all select * from same_amount
    )
    select coalesce(array_agg(matched.line order by matched.line) filter (where pending.line is null), '{}'),
      coalesce(array_agg(matched.id), '{}')
    into possible_lines, used_postings from matched left join unnest(pending_lines) pending(line) using (line);

    -- Distinct transactions can share the same date, signed amount and payee.
    -- Without a stored provider ID, let the reader decide from the statement.
    exact_lines := '{}'::integer[];
    available_lines := array(
      select line from unnest(preview.new_lines || preview.exact_match_lines || preview.possible_match_lines) entry(line)
      where not (line = any(possible_lines)) and not (line = any(pending_lines)) order by line
    );
  end if;

  if p_format = 'camt' then
    -- Within each label and amount, match the earliest remaining dates first.
    -- Odd posting dates can match only even file dates, and vice versa. Keep
    -- those groups separate so the date-ordered pairing never reuses a posting.
    foreach compare_original in array array[true, false] loop
      exit when cardinality(available_lines) = 0;
      nearby_lines := '{}';
      nearby_postings := '{}';
      for nearby_group in
      with incoming as materialized (
        select row.line, row.date, row.amount_cents,
          mintea_statement_import.payee_key(case when compare_original
            then coalesce(nullif(btrim(row.original_description), ''), row.description) else row.description end) as payee_key
        from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
        join unnest(available_lines) candidate(line) using (line)
        where row.date between date '1000-01-01' and date '9999-12-31'
          and not exists (select 1 from unnest(settled) saved(line) where saved.line = row.line)
      ), candidate_groups as (
        select date - 1 as date, amount_cents from incoming
        union
        select date + 1 as date, amount_cents from incoming
      ), posted as (
        select tx.id, tx.date, tx.amount_cents,
          mintea_statement_import.payee_key(case when compare_original
            then coalesce(nullif(btrim(tx.original_description), ''), tx.description) else tx.description end) as payee_key
        from public.transactions tx
        join candidate_groups on candidate_groups.date = tx.date and candidate_groups.amount_cents = tx.amount_cents
        where tx.account_id = destination.id and tx.household_id = destination.household_id and tx.currency = destination.currency
          and not tx.is_pending and tx.deleted_at is null and tx.parent_id is null
          and not exists (select 1 from unnest(used_postings) used(id) where used.id = tx.id)
      ), incoming_groups as (
        select payee_key, amount_cents, ((date - date '2000-01-01') & 1) as date_parity,
          array_agg(line order by date, line) as lines, array_agg(date order by date, line) as dates
        from incoming group by 1, 2, 3
      ), posted_groups as (
        select payee_key, amount_cents, 1 - ((date - date '2000-01-01') & 1) as date_parity,
          array_agg(id order by date, id) as ids, array_agg(date order by date, id) as dates
        from posted group by 1, 2, 3
      )
      select incoming_groups.lines, incoming_groups.dates as incoming_dates, posted_groups.ids, posted_groups.dates as posted_dates
      from incoming_groups join posted_groups using (payee_key, amount_cents, date_parity)
      loop
        incoming_index := 1;
        posted_index := 1;
        while incoming_index <= cardinality(nearby_group.lines) and posted_index <= cardinality(nearby_group.ids) loop
          if nearby_group.posted_dates[posted_index] < nearby_group.incoming_dates[incoming_index] - 1 then
            posted_index := posted_index + 1;
          elsif nearby_group.incoming_dates[incoming_index] < nearby_group.posted_dates[posted_index] - 1 then
            incoming_index := incoming_index + 1;
          else
            nearby_lines := array_append(nearby_lines, nearby_group.lines[incoming_index]);
            nearby_postings := array_append(nearby_postings, nearby_group.ids[posted_index]);
            incoming_index := incoming_index + 1;
            posted_index := posted_index + 1;
          end if;
        end loop;
      end loop;
      used_postings := used_postings || nearby_postings;
      possible_lines := possible_lines || nearby_lines;
      available_lines := array(select unnest(available_lines) as line except select unnest(nearby_lines) order by line);
    end loop;

    -- Amount-only matches are weaker than a payee on an adjacent date. Use
    -- only the remaining postings so they cannot consume that evidence.
    if cardinality(available_lines) > 0 then
      with incoming as materialized (
        select row.line, row.date, row.amount_cents,
          row_number() over (partition by row.date, row.amount_cents order by row.line) as occurrence
        from jsonb_to_recordset(p_rows) as row(line integer, date date, amount_cents bigint)
        join unnest(available_lines) candidate(line) using (line)
        where not (row.line = any(settled))
      ), posted as (
        select tx.date, tx.amount_cents, count(*) as occurrences
        from public.transactions tx
        join (select distinct date, amount_cents from incoming) candidate_amounts
          on candidate_amounts.date = tx.date and candidate_amounts.amount_cents = tx.amount_cents
        where tx.account_id = destination.id and tx.household_id = destination.household_id and tx.currency = destination.currency
          and not tx.is_pending and tx.deleted_at is null and tx.parent_id is null
          and not (tx.id = any(used_postings))
        group by tx.date, tx.amount_cents
      )
      select array(
        select incoming.line from incoming join posted using (date, amount_cents)
        where incoming.occurrence <= posted.occurrences
      ) into nearby_lines;
      possible_lines := possible_lines || nearby_lines;
      available_lines := array(select unnest(available_lines) as line except select unnest(nearby_lines) order by line);
    end if;
    possible_lines := array(select line from unnest(possible_lines) entry(line) order by line);
  elsif manual_account then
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
    available_lines := array(select line from unnest(available_lines) entry(line) where not (line = any(exact_lines)) order by line);
    possible_lines := array(select line from unnest(possible_lines) entry(line) where not (line = any(exact_lines)) order by line);
    pending_lines := array(select line from unnest(pending_lines) entry(line) where not (line = any(exact_lines)) order by line);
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
  where row.line = any(expected_lines);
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
