-- Keep the account-scoped CSV matcher and writer shared by both CSV commit paths.
-- Structured statements explicitly retain their format-specific matching.
create function mintea_statement_import.review_csv_rows(
  p_account_id uuid, p_currency text, p_rows jsonb, p_match_nearby boolean,
  p_approved_lines integer[] default null,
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
  match_nearby boolean;
  available_lines integer[];
  exact_lines integer[];
  possible_lines integer[];
  pending_lines integer[];
  pending_deadlines jsonb;
  candidate_lines integer[];
  candidate_buckets integer[][];
  bucket_postings integer[];
  bucket_sizes integer[];
  posting_count integer;
  line_posting integer[];
  posting_owner integer[];
  next_unused integer[];
  checked_bucket integer[];
  checked_line integer[];
  bucket_source integer[];
  prior_line integer[];
  probe_cursor integer[];
  probes_left integer[];
  bucket_queue integer[];
  reached_buckets integer[];
  visit integer := 0;
  head integer;
  tail integer;
  current_line integer;
  other_line integer;
  bucket integer;
  last_edge integer;
  next_edge integer;
  free_posting integer;
  old_posting integer;
  approved_lines integer[];
  override_lines integer[] := coalesce(p_override_lines, '{}'::integer[]);
  written integer;
  rule_entry_ids uuid[];
  rule_tag_ids uuid[];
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

  match_nearby := p_match_nearby and destination.is_manual
    and destination.plaid_item_id is null and destination.plaid_account_id is null
    and destination.owner_user_id = (select auth.uid());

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
    select row.line, row.date, row.amount_cents::bigint as cents, row.description,
           lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as description_key
      from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents numeric)
  ), incoming_ranked as (
    select incoming.*,
           row_number() over (partition by date, cents, description_key order by line) as same_description_rank
      from incoming
  ), purchase_keys as materialized (
    select distinct date, cents, description_key from incoming
  ), posted as materialized (
    select tx.id, tx.date, tx.amount_cents as cents, tx.description,
           case when tx.plaid_transaction_id is not null and tx.authorized_date <> tx.date then tx.authorized_date end as authorization_date,
           lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)), '\s+', ' ', 'g')) as description_key
      from public.transactions as tx
      cross join (select min(incoming.date) as first_date, max(incoming.date) as last_date from incoming) as span
     where tx.account_id = p_account_id and tx.household_id = destination.household_id
       and tx.currency = destination.currency and tx.parent_id is null and tx.deleted_at is null
       and not tx.is_pending
       and (tx.date between span.first_date and span.last_date
         or (match_nearby and tx.date between greatest(span.first_date, date '1000-01-01') - 1
           and least(span.last_date, date '9999-12-31') + 1)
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
    select candidate.line, candidate.date, candidate.cents, candidate.description_key,
      posting_groups.ids[candidate.same_description_rank] as id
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
  ), same_day_groups as (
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
  ), same_day_matches as materialized (
    select candidate.line, candidate.date, candidate.cents
      from unmatched_ranked as candidate
      join same_day_groups using (date, cents)
      where candidate.same_amount_rank <= same_day_groups.count
  ), new_candidates as materialized (
    select candidate.* from unmatched_ranked candidate
    where not exists (select 1 from same_day_matches matched where matched.line = candidate.line)
  ), nearby_wanted as materialized (
    select candidate.line, candidate.date, candidate.cents, signal.strength, signal.label
    from new_candidates candidate
    cross join lateral (values
      (3, mintea_statement_import.payee_key(candidate.description_key)),
      (4, mintea_statement_import.payee_key(candidate.description))
    ) signal(strength, label)
    where match_nearby and candidate.date between date '1000-01-01' and date '9999-12-31'
      and signal.label ~ '[[:alpha:]]'
  ), nearby_days as materialized (
    select distinct wanted.cents, wanted.date + day_offset.days as date
    from nearby_wanted wanted cross join (values (-1), (1)) day_offset(days)
  ), allocation_wanted as materialized (
    select line, date, cents, strength, label from nearby_wanted
    union all
    -- Preserve the exact and same-day classifications, but allow them to
    -- choose another equivalent posting to free evidence for nearby rows.
    select exact.line, exact.date, exact.cents, 1, exact.description_key
    from exact_matches exact join nearby_days using (cents, date)
    union all
    select same_day.line, same_day.date, same_day.cents, 2, ''
    from same_day_matches same_day join nearby_days using (cents, date)
  ), allocation_posted as materialized (
    select posting.*, row_number() over (order by posting.date, posting.id)::integer as posting_number
    from posted posting join nearby_days using (cents, date)
    where not exists (select 1 from authorization_matches matched where matched.id = posting.id)
  ), allocation_edges as materialized (
    -- Each evidence bucket holds its postings once, including when a file
    -- repeats the same purchase many times. Both signals share posting IDs.
    select wanted.*, offered.posting_number,
      row_number() over (order by wanted.strength, wanted.date, wanted.cents, wanted.label,
        offered.posting_number)::integer as position,
      count(*) over (partition by wanted.strength, wanted.date, wanted.cents, wanted.label)::integer as size
    from allocation_posted offered
    cross join lateral (values
      (1, offered.description_key),
      (2, ''),
      (3, mintea_statement_import.payee_key(offered.description_key)),
      (4, mintea_statement_import.payee_key(offered.description))
    ) signal(strength, label)
    cross join (values (-1), (0), (1)) day_offset(days)
    join (select distinct strength, date, cents, label from allocation_wanted) wanted
      on wanted.strength = signal.strength and wanted.label = signal.label
      and wanted.cents = offered.cents and wanted.date = offered.date + day_offset.days
      and (signal.strength <= 2) = (day_offset.days = 0)
  ), allocation_lists as (
    select strength, date, cents, label, min(position) as first_edge
    from allocation_edges group by strength, date, cents, label
  ), allocation_choices as (
    select wanted.line, array[
      max(first_edge) filter (where wanted.strength = 1),
      max(first_edge) filter (where wanted.strength = 2),
      max(first_edge) filter (where wanted.strength = 3),
      max(first_edge) filter (where wanted.strength = 4)
    ] as starts
    from allocation_wanted wanted join allocation_lists using (strength, date, cents, label)
    group by wanted.line
  )
  select
    array(select line from new_candidates order by line),
    array(select line from exact_matches order by line),
    array(select line from (select line from authorization_matches union all select line from same_day_matches) possible order by line),
    array(select line from pending_matches order by line),
    coalesce((select jsonb_object_agg(line, retry_after) from pending_matches where retry_after is not null), '{}'::jsonb),
    (select array_agg(line order by line) from allocation_choices),
    (select array_agg(starts order by line) from allocation_choices),
    (select array_agg(posting_number order by position) from allocation_edges),
    (select array_agg(size order by position) from allocation_edges),
    (select count(*)::integer from allocation_posted)
    into available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines,
      candidate_lines, candidate_buckets, bucket_postings, bucket_sizes, posting_count;

  if cardinality(candidate_lines) > 0 then
    -- Authorization matches stay reserved. Assign exact and same-day amount
    -- matches before adding nearby memo and payee evidence. Exact and same-day
    -- matches can move only among their equivalent postings.
    posting_owner := array_fill(0, array[posting_count]);
    line_posting := array_fill(0, array[cardinality(candidate_lines)]);
    for strength in 1..4 loop
      for root in 1..cardinality(candidate_lines) loop
        continue when line_posting[root] <> 0;
        visit := visit + 1;
        head := 1;
        tail := 0;
        bucket_queue := '{}';
        reached_buckets := '{}';
        current_line := root;
        prior_line[root] := 0;
        checked_line[root] := visit;
        free_posting := null;
        <<search>>
        loop
          for kind in 1..strength loop
            bucket := candidate_buckets[current_line][kind];
            continue when bucket is null or checked_bucket[bucket] in (visit, -strength);
            checked_bucket[bucket] := visit;

            -- A posting can change hands but never becomes unallocated.
            -- Resume at the first unused entry of an identical-charge list.
            last_edge := bucket + bucket_sizes[bucket] - 1;
            next_edge := coalesce(next_unused[bucket], bucket);
            while next_edge <= last_edge and posting_owner[bucket_postings[next_edge]] <> 0 loop
              next_edge := next_edge + 1;
            end loop;
            next_unused[bucket] := next_edge;
            if next_edge <= last_edge then
              free_posting := bucket_postings[next_edge];
              exit search;
            end if;

            reached_buckets := array_append(reached_buckets, bucket);
            bucket_source[bucket] := current_line;
            probes_left[bucket] := bucket_sizes[bucket];
            tail := tail + 1;
            bucket_queue[tail] := bucket;
          end loop;

          -- Interleave full buckets and rotate their cursors so repeated
          -- reallocations do not rescan the same owners at the front.
          loop
            exit search when head > tail;
            bucket := bucket_queue[head];
            head := head + 1;
            probes_left[bucket] := probes_left[bucket] - 1;
            if probes_left[bucket] > 0 then
              tail := tail + 1;
              bucket_queue[tail] := bucket;
            end if;
            next_edge := coalesce(probe_cursor[bucket], bucket);
            probe_cursor[bucket] := case when next_edge + 1 = bucket + bucket_sizes[bucket]
              then bucket else next_edge + 1 end;
            other_line := posting_owner[bucket_postings[next_edge]];
            continue when checked_line[other_line] = visit;
            checked_line[other_line] := visit;
            prior_line[other_line] := bucket_source[bucket];
            current_line := other_line;
            exit;
          end loop;
        end loop search;
        if free_posting is null then
          foreach bucket in array reached_buckets loop
            checked_bucket[bucket] := -strength;
          end loop;
        else
          while current_line <> 0 loop
            old_posting := line_posting[current_line];
            line_posting[current_line] := free_posting;
            posting_owner[free_posting] := current_line;
            free_posting := old_posting;
            current_line := prior_line[current_line];
          end loop;
          if strength >= 3 then
            possible_lines := array_append(possible_lines, candidate_lines[root]);
          end if;
        end if;
      end loop;
    end loop;
    possible_lines := array(select distinct line from unnest(possible_lines) entry(line) order by line);
    available_lines := array(
      select unnest(available_lines) as line except select unnest(possible_lines) order by line
    );
  end if;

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

  with file_rows (
    household_id, account_id, date, amount_cents, currency, description, original_description, is_hidden, needs_review
  , source_transfer) as (
  select destination.household_id, destination.id, row.date, row.amount_cents::bigint, destination.currency,
         btrim(row.description), coalesce(nullif(btrim(row.original_description), ''), btrim(row.description)),
         coalesce(row.hidden, false), true, (row.transfer_candidate is not distinct from 'true'::jsonb)
    from jsonb_to_recordset(p_rows) as row(line integer, date date, amount_cents numeric, description text, original_description text, hidden boolean, transfer_candidate jsonb)
   join unnest(approved_lines) approved(line) using (line)
  ), proposed as (
    select file_rows.*, null::uuid as category_id, false as category_overridden from file_rows
  ), planned as materialized (
    select gen_random_uuid() as id, proposed.*,
      rule.merchant_id, coalesce(proposed.category_id,
        case when not proposed.category_overridden then rule.category_id end) as assigned_category_id,
      rule.tag_id, proposed.needs_review or coalesce(rule.flag_for_review, false) as assigned_review
    from proposed
    left join lateral mintea_manual_rules.actions(proposed.household_id, proposed.account_id,
      coalesce(nullif(btrim(proposed.original_description), ''), btrim(proposed.description)),
      proposed.amount_cents, proposed.currency, proposed.category_id) rule
      on not proposed.is_hidden and not proposed.source_transfer
  ), saved as (
    insert into public.transactions (id, household_id, account_id, date, amount_cents, currency, description,
      original_description, is_hidden, needs_review, merchant_id, category_id, category_overridden, source_transfer)
    select id, household_id, account_id, date, amount_cents, currency, description, original_description,
      is_hidden, assigned_review, merchant_id, assigned_category_id, category_overridden, source_transfer
    from planned returning id
  )
  select count(*)::integer,
    array_agg(saved.id order by saved.id) filter (where planned.tag_id is not null),
    array_agg(planned.tag_id order by saved.id) filter (where planned.tag_id is not null)
  into written, rule_entry_ids, rule_tag_ids from saved join planned using (id);
  if rule_entry_ids is not null then
    insert into public.transaction_tags (household_id, transaction_id, tag_id)
    select entry.household_id, entry.id, tags.tag_id
    from unnest(rule_entry_ids, rule_tag_ids) tags(transaction_id, tag_id)
    join public.transactions entry on entry.id = tags.transaction_id
    on conflict (transaction_id, tag_id) do nothing;
  end if;
  return query select available_lines, exact_lines, possible_lines, pending_lines, pending_deadlines, written, false;
end;
$$;

revoke all on function mintea_statement_import.review_csv_rows(uuid, text, jsonb, boolean, integer[], integer[], integer[], integer[])
  from public, anon, authenticated, service_role;
grant execute on function mintea_statement_import.review_csv_rows(uuid, text, jsonb, boolean, integer[], integer[], integer[], integer[])
  to authenticated;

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
language sql security invoker set search_path = '' as $$
  select * from mintea_statement_import.review_csv_rows(
    p_account_id, p_currency, p_rows, true, p_approved_lines, p_reviewed_possible_lines,
    p_override_lines, p_reviewed_pending_lines
  );
$$;

-- Keep format-specific statement classification and receipts on the same
-- baseline as before, including the Apple Card wrapper that calls this RPC.
do $statement_preview$
declare
  definition text := pg_get_functiondef(
    'public.import_reviewed_bank_statement(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  );
  previous text := $previous$public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, p_rows)$previous$;
  statement text := $statement$mintea_statement_import.review_csv_rows(p_account_id, p_currency, p_rows, false)$statement$;
begin
  if array_length(string_to_array(definition, previous), 1) is distinct from 2 then
    raise exception 'Could not verify the account-locked statement preview';
  end if;
  execute replace(definition, previous, statement);
end;
$statement_preview$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227160000', revision = null
    where singleton and contract = '20261227150000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
