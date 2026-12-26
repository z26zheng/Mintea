-- Anonymous statement rows cannot claim to be an authenticated Bridge review.
-- Keep the existing invoker and every other format on the same RPC.
do $$
declare
  definition text := pg_get_functiondef('public.import_reviewed_bank_statement(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)'::regprocedure);
  guarded text;
begin
  guarded := replace(definition,
    'p_format not in (''simplefin'', ''ofx'', ''qfx'', ''camt'', ''apple-card'')',
    'p_format not in (''ofx'', ''qfx'', ''camt'', ''apple-card'')');
  if guarded = definition then raise exception 'Could not verify the previous reviewed statement formats'; end if;
  execute guarded;
end;
$$;

create table mintea_bridge.posting_reviews (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  household_id uuid not null,
  membership_token uuid not null,
  session_id uuid not null,
  connection_id uuid not null references mintea_bridge.connections(connection_id) on delete cascade,
  calendar text not null,
  source_digest bytea not null check (octet_length(source_digest) = 32),
  currency text not null,
  expires_at timestamptz not null
);
create index simplefin_review_connection_idx on mintea_bridge.posting_reviews(connection_id);

create table mintea_bridge.review_postings (
  review_id uuid not null references mintea_bridge.posting_reviews(id) on delete cascade,
  line integer not null check (line between 2 and 20001),
  posting_digest bytea not null check (octet_length(posting_digest) = 32),
  fact_digest bytea not null check (octet_length(fact_digest) = 32),
  display_digest bytea not null check (octet_length(display_digest) = 32),
  primary key (review_id, line),
  unique (review_id, posting_digest)
);

-- A receipt survives moving, splitting or removing the ledger entry. A
-- foreign key with SET NULL keeps a hard deletion from reviving the posting.
create table mintea_bridge.posting_receipts (
  owner_id uuid not null,
  household_id uuid not null,
  source_digest bytea not null check (octet_length(source_digest) = 32),
  posting_digest bytea not null check (octet_length(posting_digest) = 32),
  fact_digest bytea not null check (octet_length(fact_digest) = 32),
  destination_id uuid not null,
  transaction_id uuid unique references public.transactions(id) on delete set null,
  primary key (owner_id, household_id, posting_digest),
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade
);

create table mintea_bridge.posting_imports (
  owner_id uuid not null,
  household_id uuid not null,
  membership_token uuid not null,
  session_id uuid not null,
  connection_id uuid not null,
  calendar text not null,
  review_id uuid not null,
  request_id uuid not null,
  previous_request_id uuid,
  input_digest bytea not null,
  approval_digest bytea not null,
  saved_lines integer[] not null,
  exact_lines integer[] not null,
  possible_lines integer[] not null,
  changed_lines integer[] not null,
  pending_lines integer[] not null,
  pending_deadlines jsonb not null,
  primary key (owner_id, household_id, request_id),
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade
);

alter table mintea_bridge.posting_reviews enable row level security;
alter table mintea_bridge.review_postings enable row level security;
alter table mintea_bridge.posting_receipts enable row level security;
alter table mintea_bridge.posting_imports enable row level security;
revoke all on mintea_bridge.posting_reviews, mintea_bridge.review_postings, mintea_bridge.posting_receipts,
  mintea_bridge.posting_imports from public, anon, authenticated, service_role;

create function public.stage_simplefin_posting_reviews(
  p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid, p_calendar text, p_accounts jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  scope_status jsonb;
  member_token uuid;
  account jsonb;
  issued_review uuid;
  review_ids uuid[] := '{}';
  expiry timestamptz;
begin
  if jsonb_typeof(p_accounts) is distinct from 'array' or octet_length(p_accounts::text) > 16777216 then
    raise exception 'Review a smaller SimpleFIN preview.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_accounts) > 1000 then raise exception 'Review a smaller SimpleFIN preview.' using errcode = '22023'; end if;
  scope_status := public.simplefin_connection_action('verify', p_owner, p_household, p_session, p_aal,
    p_connection, null, p_calendar);
  select membership_token into strict member_token from public.household_members
    where household_id = p_household and user_id = p_owner;
  -- A newer provider read retires older previews. Accepted imports live independently.
  delete from mintea_bridge.posting_reviews where connection_id = p_connection;
  expiry := clock_timestamp() + interval '2 hours';
  for account in select value from jsonb_array_elements(p_accounts) loop
    if account = 'null'::jsonb then
      review_ids := array_append(review_ids, null::uuid);
      continue;
    end if;
    if jsonb_typeof(account) <> 'object' or coalesce(account->>'currency', '') !~ '^[A-Z]{3}$'
      or coalesce(account->>'source_digest', '') !~ '^[a-f0-9]{64}$'
      or jsonb_typeof(account->'postings') is distinct from 'array' then
      raise exception 'Invalid SimpleFIN review.' using errcode = '22023';
    end if;
    if jsonb_array_length(account->'postings') not between 1 and 20000 then
      raise exception 'Review a smaller SimpleFIN preview.' using errcode = '22023';
    end if;
    insert into mintea_bridge.posting_reviews (owner_id, household_id, membership_token, session_id,
      connection_id, calendar, source_digest, currency, expires_at)
    values (p_owner, p_household, member_token, p_session, p_connection, p_calendar,
      decode(account->>'source_digest', 'hex'), account->>'currency', expiry) returning id into issued_review;
    -- Compare the provider's original posting instant on later reads.
    -- Independently bind the displayed date to this review and calendar.
    insert into mintea_bridge.review_postings (review_id, line, posting_digest, fact_digest, display_digest)
    select issued_review, item.ordinality + 1, decode(item.value->>'posting_digest', 'hex'),
      sha256(convert_to(jsonb_build_array(account->>'currency', posting.posted, posting.amount_cents, posting.description)::text, 'UTF8')),
      sha256(convert_to(jsonb_build_array(account->>'currency', posting.date, posting.amount_cents, posting.description)::text, 'UTF8'))
    from jsonb_array_elements(account->'postings') with ordinality item
    cross join lateral (
      select (item.value->>'posted')::bigint as posted, (item.value->>'date')::date as date,
        (item.value->>'amount_cents')::bigint as amount_cents,
        item.value->>'description' as description
    ) posting
    where jsonb_typeof(item.value->'posted') = 'number' and posting.posted between 1 and 253402300799
      and (to_timestamp(posting.posted) at time zone p_calendar)::date = posting.date
      and isfinite(posting.date) and posting.amount_cents between -9007199254740991 and 9007199254740991
      and posting.description = btrim(posting.description) and length(posting.description) between 1 and 512
      and coalesce(item.value->>'posting_digest', '') ~ '^[a-f0-9]{64}$';
    if (select count(*) from mintea_bridge.review_postings row where row.review_id = issued_review)
      <> jsonb_array_length(account->'postings') then
      raise exception 'Invalid SimpleFIN posting facts.' using errcode = '22023';
    end if;
    review_ids := array_append(review_ids, issued_review);
  end loop;
  return scope_status || jsonb_build_object('reviewIds', review_ids);
end;
$$;

create function public.import_reviewed_simplefin_statement(
  p_account_id uuid, p_currency text, p_rows jsonb, p_reader_id uuid, p_request_id uuid, p_destination jsonb,
  p_simplefin_review_id uuid, p_approved_lines integer[] default null, p_reviewed_possible_lines integer[] default null,
  p_override_lines integer[] default null, p_reviewed_pending_lines integer[] default null,
  p_previous_request_id uuid default null
) returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[], changed_posting_lines integer[],
  pending_match_lines integer[], pending_match_deadlines jsonb, inserted_count integer, preview_changed boolean,
  statement_saved boolean
) language plpgsql security definer set search_path = '' as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  actor uuid := auth.uid();
  caller_session uuid := nullif(claims->>'session_id', '')::uuid;
  active_home uuid;
  member_token uuid;
  destination public.accounts%rowtype;
  review mintea_bridge.posting_reviews%rowtype;
  prior mintea_bridge.posting_imports%rowtype;
  earlier mintea_bridge.posting_imports%rowtype;
  input_hash bytea;
  approval_hash bytea;
  requested_lines integer[];
  unknown_rows jsonb;
  available integer[];
  exact integer[];
  changed integer[];
  possible integer[];
  nearby_lines integer[];
  line_groups integer[];
  first_edges integer[];
  last_edges integer[];
  edge_ledgers integer[];
  edge_groups integer[];
  ledger_edges integer[];
  remaining_capacity integer[];
  ledger_amount_groups integer[];
  fallback_lines integer[];
  fallback_groups integer[];
  free_cursors integer[];
  edge_matches integer[];
  group_visit integer[];
  ledger_visit integer[];
  incoming_edge integer[];
  displaced_edge integer[];
  queue integer[];
  queue_head integer;
  queue_tail integer;
  root_group integer;
  current_group integer;
  current_ledger integer;
  owner_group integer;
  owner_edge integer;
  free_edge integer;
  next_edge integer;
  matched_nearby integer[] := '{}';
  pending integer[];
  deadlines jsonb;
  approved integer[];
  written integer;
begin
  if actor is null or p_reader_id is distinct from actor or caller_session is null or p_request_id is null
    or p_simplefin_review_id is null or p_currency is null or jsonb_typeof(p_destination) is distinct from 'object'
    or jsonb_typeof(p_rows) is distinct from 'array' or octet_length(p_rows::text) > 16777216 then
    raise exception 'Verify your account and review SimpleFIN again.' using errcode = '42501';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 20000 then
    raise exception 'Review a smaller SimpleFIN preview.' using errcode = '22023';
  end if;

  -- The connection RPC takes locks in the same order. The profile lock also
  -- serializes one owner's imports across destinations, including retries.
  select profile.household_id, member.membership_token into active_home, member_token
    from public.profiles profile join public.household_members member
      on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = actor and member.role in ('owner','member')
    for update of profile for share of member;
  if not found then raise exception 'Verify the SimpleFIN workspace.' using errcode = '42501'; end if;

  input_hash := sha256(convert_to(jsonb_build_array(p_simplefin_review_id, p_account_id, p_currency,
    p_destination, p_previous_request_id, p_rows)::text, 'UTF8'));
  approval_hash := sha256(convert_to(jsonb_build_array(p_approved_lines, p_reviewed_possible_lines,
    p_reviewed_pending_lines, p_override_lines)::text, 'UTF8'));
  select * into prior from mintea_bridge.posting_imports saved
    where saved.owner_id = actor and saved.household_id = active_home and saved.request_id = p_request_id;
  if found then
    if prior.input_digest is distinct from input_hash or prior.session_id <> caller_session or prior.membership_token <> member_token
      or (p_approved_lines is not null and prior.approval_digest is distinct from approval_hash) then
      raise exception 'Review the current SimpleFIN import.' using errcode = '40001';
    end if;
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', prior.connection_id, null, prior.calendar);
  else
    select * into review from mintea_bridge.posting_reviews source
      where source.id = p_simplefin_review_id and source.owner_id = actor and source.household_id = active_home
        and source.session_id = caller_session and source.membership_token = member_token and source.currency = p_currency;
    if not found then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
    perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);
  end if;

  select * into destination from public.accounts account where account.id = p_account_id
    and account.owner_user_id = actor and account.household_id = active_home and account.currency::text = p_currency
    and account.type in ('depository','credit') and account.is_manual and not account.is_hidden
    and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
    and account.plaid_item_id is null and account.plaid_account_id is null for update;
  if not found or p_destination is distinct from jsonb_build_object('name', destination.name,
      'owner_user_id', destination.owner_user_id, 'household_id', destination.household_id, 'visibility', destination.visibility,
      'type', destination.type, 'is_manual', destination.is_manual, 'plaid_item_id', destination.plaid_item_id,
      'plaid_account_id', destination.plaid_account_id) then
    raise exception 'Choose your current manual bank or card account.' using errcode = '40001';
  end if;

  if prior.request_id is not null then
    return query select '{}'::integer[], array(select line from unnest(prior.exact_lines || prior.saved_lines) entry(line) order by line),
      array(select line from unnest(prior.possible_lines) entry(line) except select unnest(prior.saved_lines) order by line),
      prior.changed_lines, prior.pending_lines, prior.pending_deadlines,
      case when p_approved_lines is null then 0 else cardinality(prior.saved_lines) end, false, true;
    return;
  end if;
  if review.expires_at <= clock_timestamp() then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
  if p_previous_request_id is not null then
    select * into earlier from mintea_bridge.posting_imports saved where saved.owner_id = actor and saved.household_id = active_home
      and saved.session_id = caller_session and saved.membership_token = member_token and saved.review_id = review.id
      and saved.request_id = p_previous_request_id;
    if not found or earlier.input_digest is distinct from sha256(convert_to(jsonb_build_array(review.id, p_account_id, p_currency,
      p_destination, earlier.previous_request_id, p_rows)::text, 'UTF8')) or exists (
        select 1 from mintea_bridge.posting_imports child where child.owner_id = actor and child.household_id = active_home
          and child.previous_request_id = p_previous_request_id
      ) then
      raise exception 'Review the current SimpleFIN import.' using errcode = '40001';
    end if;
  end if;

  select array_agg(distinct row.line order by row.line) into requested_lines
    from jsonb_to_recordset(p_rows) row(line integer, date date, amount_cents numeric, description text, original_description text, hidden boolean)
    join mintea_bridge.review_postings source on source.review_id = review.id and source.line = row.line
      and source.display_digest = sha256(convert_to(jsonb_build_array(p_currency, row.date, trunc(row.amount_cents), row.description)::text, 'UTF8'))
    where row.amount_cents <> 0 and row.amount_cents = trunc(row.amount_cents)
      and (row.original_description is null or row.original_description = row.description) and not coalesce(row.hidden, false);
  if coalesce(cardinality(requested_lines), 0) <> jsonb_array_length(p_rows) then
    raise exception 'The selected postings changed. Review SimpleFIN again.' using errcode = '40001';
  end if;

  select coalesce(array_agg(source.line order by source.line) filter (where saved.fact_digest = source.fact_digest), '{}'),
    coalesce(array_agg(source.line order by source.line) filter (where saved.fact_digest <> source.fact_digest), '{}'),
    coalesce(jsonb_agg(jsonb_build_object('line', source.line, 'date', row.date, 'amount_cents', trunc(row.amount_cents),
      'description', row.description) order by source.line) filter (where saved.posting_digest is null), '[]')
  into exact, changed, unknown_rows
  from mintea_bridge.review_postings source
  join jsonb_to_recordset(p_rows) row(line integer, date date, amount_cents numeric, description text) on row.line = source.line
  left join mintea_bridge.posting_receipts saved on saved.owner_id = actor and saved.household_id = active_home
    and saved.posting_digest = source.posting_digest
  where source.review_id = review.id and source.line = any(requested_lines);

  select result.pending_match_lines, result.pending_match_deadlines into pending, deadlines
  from public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, unknown_rows) result;

  -- Match the same payee on the statement date first. A nearby match
  -- with that payee is stronger than an unrelated same-day amount.
  -- Allocate every ledger occurrence once. Known source identities do
  -- not consume fuzzy matches for unseen rows, and their own ledger entries
  -- do not make another posting in the same observation ambiguous. If the
  -- original ID is absent, keep the ledger row as possible rekey evidence.
  with incoming as materialized (
    select row.line, row.date, row.amount_cents,
      public.normalize_transaction_match(row.description) as original_key,
      mintea_statement_import.payee_key(row.description) as payee_key
    from jsonb_to_recordset(unknown_rows) row(line integer, date date, amount_cents bigint, description text)
    where not row.line = any(pending)
  ), posted as materialized (
    select tx.id, tx.date, tx.amount_cents,
      public.normalize_transaction_match(coalesce(nullif(btrim(tx.original_description), ''), tx.description)) as original_key,
      mintea_statement_import.payee_key(tx.description) as payee_key,
      mintea_statement_import.payee_key(coalesce(nullif(btrim(tx.original_description), ''), tx.description)) as original_payee
    from public.transactions tx
    cross join (select min(date) - 1 as first_date, max(date) + 1 as last_date from incoming) span
    where tx.account_id = destination.id and tx.household_id = active_home and tx.currency::text = p_currency
      and tx.date between span.first_date and span.last_date and not tx.is_pending and tx.deleted_at is null and tx.parent_id is null
      and not exists (
        select 1 from mintea_bridge.posting_receipts saved
        join mintea_bridge.review_postings known on known.review_id = review.id and known.posting_digest = saved.posting_digest
        where saved.transaction_id = tx.id and saved.owner_id = actor and saved.household_id = active_home
          and saved.source_digest = review.source_digest
      )
  ), same_original as materialized (
    select left_row.line, right_row.id from
      (select *, row_number() over (partition by date, amount_cents, original_key order by line) as occurrence from incoming) left_row
    join (select *, row_number() over (partition by date, amount_cents, original_key order by id) as occurrence from posted) right_row
      using (date, amount_cents, original_key, occurrence)
  ), same_payee as materialized (
    select left_row.line, right_row.id from
      (select *, row_number() over (partition by date, amount_cents, payee_key order by line) as occurrence
        from incoming where not exists (select 1 from same_original where same_original.line = incoming.line)) left_row
    join (select *, row_number() over (partition by date, amount_cents, payee_key order by id) as occurrence
        from posted where not exists (select 1 from same_original where same_original.id = posted.id)) right_row
      using (date, amount_cents, payee_key, occurrence)
  ), same_bank_payee as materialized (
    -- Preserve same-day priority if the user renamed a merchant and the
    -- original bank description differs only in spacing or punctuation.
    select left_row.line, right_row.id from
      (select *, row_number() over (partition by date, amount_cents, payee_key order by line) as occurrence
        from incoming where not exists (select 1 from same_original where same_original.line = incoming.line)
          and not exists (select 1 from same_payee where same_payee.line = incoming.line)) left_row
    join (select id, date, amount_cents, original_payee as payee_key,
        row_number() over (partition by date, amount_cents, original_payee order by id) as occurrence
        from posted where original_payee <> payee_key
          and not exists (select 1 from same_original where same_original.id = posted.id)
          and not exists (select 1 from same_payee where same_payee.id = posted.id)) right_row
      using (date, amount_cents, payee_key, occurrence)
  ), same_day as materialized (
    select line, id from same_original union all select line, id from same_payee union all select line, id from same_bank_payee
  ), unmatched as materialized (
    select incoming.* from incoming
    where not exists (select 1 from same_day where same_day.line = incoming.line)
  ), amount_groups as materialized (
    select keys.*, row_number() over (order by date, amount_cents)::integer as amount_group
    from (select distinct date, amount_cents from unmatched) keys
  ), fallback as materialized (
    select line, amount_group from unmatched join amount_groups using (date, amount_cents)
  ), input_groups as materialized (
    select keys.*, row_number() over (order by date, amount_cents, payee_key)::integer as group_index
    from (select distinct date, amount_cents, payee_key from unmatched) keys
  ), ledger_groups as materialized (
    -- Identical ledger occurrences share capacity, and a renamed posting's
    -- two payee aliases draw from the same capacity.
    select date, amount_cents, least(payee_key, original_payee) as first_payee,
      greatest(payee_key, original_payee) as second_payee, count(*)::integer as capacity,
      row_number() over (order by date, amount_cents, least(payee_key, original_payee),
        greatest(payee_key, original_payee))::integer as ledger_index
    from posted
    where not exists (select 1 from same_day where same_day.id = posted.id)
    group by date, amount_cents, least(payee_key, original_payee), greatest(payee_key, original_payee)
  ), offered as materialized (
    select ledger.ledger_index, ledger.amount_cents, alias.date, alias.payee_key
    from ledger_groups ledger
    cross join lateral (values
      (ledger.date - 1, ledger.first_payee), (ledger.date + 1, ledger.first_payee),
      (ledger.date - 1, nullif(ledger.second_payee, ledger.first_payee)),
      (ledger.date + 1, nullif(ledger.second_payee, ledger.first_payee))
    ) alias(date, payee_key)
    where alias.payee_key is not null
  ), edges as materialized (
    select group_index, ledger_index,
      row_number() over (order by group_index, ledger_index)::integer as edge_index
    from input_groups join offered using (date, amount_cents, payee_key)
  ), input_ranges as materialized (
    select group_index, min(edge_index) as first_edge, max(edge_index) as last_edge
    from edges group by group_index
  ), ledger_links as (
    select ledger_index, array_agg(edge_index order by edge_index) as links
    from edges group by ledger_index
  ), choices as (
    select unmatched.line, unmatched.date, group_index
    from unmatched join input_groups using (date, amount_cents, payee_key)
    join input_ranges using (group_index)
  )
  select array(select line from same_day),
    array_agg(line order by date, line), array_agg(group_index order by date, line),
    array(select coalesce(first_edge, 0) from input_groups left join input_ranges using (group_index) order by group_index),
    array(select coalesce(last_edge, 0) from input_groups left join input_ranges using (group_index) order by group_index),
    array(select ledger_index from edges order by edge_index),
    array(select group_index from edges order by edge_index),
    (select array_agg(array[coalesce(links[1], 0), coalesce(links[2], 0), coalesce(links[3], 0), coalesce(links[4], 0)]
      order by ledger_index) from ledger_groups left join ledger_links using (ledger_index)),
    array(select capacity from ledger_groups order by ledger_index),
    array(select amount_group from ledger_groups left join amount_groups using (date, amount_cents) order by ledger_index),
    array(select line from fallback order by line),
    array(select amount_group from fallback order by line)
  into possible, nearby_lines, line_groups, first_edges, last_edges, edge_ledgers, edge_groups, ledger_edges, remaining_capacity,
    ledger_amount_groups, fallback_lines, fallback_groups
  from choices;

  -- Review adjacent dates in chronological line order. Try the earliest
  -- available ledger date first, then look for a reassignment that keeps all
  -- earlier lines matched. Search across groups of identical occurrences.
  if cardinality(nearby_lines) > 0 then
    free_cursors := first_edges;
    edge_matches := array_fill(0, array[cardinality(edge_ledgers)]);
    group_visit := array_fill(0, array[cardinality(first_edges)]);
    ledger_visit := array_fill(0, array[cardinality(remaining_capacity)]);
    incoming_edge := array_fill(0, array[cardinality(first_edges)]);
    displaced_edge := array_fill(0, array[cardinality(first_edges)]);
    queue := array_fill(0, array[cardinality(first_edges)]);
    matched_nearby := array_fill(0, array[cardinality(nearby_lines)]);
    for line_index in 1..cardinality(nearby_lines) loop
      root_group := line_groups[line_index];
      continue when group_visit[root_group] = -1;
      queue_head := 1;
      queue_tail := 1;
      queue[1] := root_group;
      group_visit[root_group] := line_index;
      free_edge := 0;
      <<search>>
      while queue_head <= queue_tail loop
        current_group := queue[queue_head];
        queue_head := queue_head + 1;

        -- Spare capacity only decreases. Each group scans past full
        -- ledger groups once while looking for a free slot.
        next_edge := free_cursors[current_group];
        while next_edge <= last_edges[current_group] and remaining_capacity[edge_ledgers[next_edge]] = 0 loop
          next_edge := next_edge + 1;
        end loop;
        free_cursors[current_group] := next_edge;
        if next_edge <= last_edges[current_group] then
          free_edge := next_edge;
          exit search;
        end if;

        for candidate_edge in first_edges[current_group]..last_edges[current_group] loop
          current_ledger := edge_ledgers[candidate_edge];
          continue when ledger_visit[current_ledger] = line_index;
          ledger_visit[current_ledger] := line_index;
          -- A ledger group has at most two adjacent dates for each of its
          -- two payee aliases, regardless of its occurrence count.
          for link in 1..4 loop
            owner_edge := ledger_edges[current_ledger][link];
            continue when owner_edge = 0 or edge_matches[owner_edge] = 0;
            owner_group := edge_groups[owner_edge];
            continue when group_visit[owner_group] in (-1, line_index);
            group_visit[owner_group] := line_index;
            incoming_edge[owner_group] := candidate_edge;
            displaced_edge[owner_group] := owner_edge;
            queue_tail := queue_tail + 1;
            queue[queue_tail] := owner_group;
          end loop;
        end loop;
      end loop search;

      if free_edge = 0 then
        -- All reachable ledger groups are full and their owners have no
        -- path to a free slot. Skip these input groups on later searches.
        for queue_index in 1..queue_tail loop
          group_visit[queue[queue_index]] := -1;
        end loop;
        continue;
      end if;
      current_ledger := edge_ledgers[free_edge];
      remaining_capacity[current_ledger] := remaining_capacity[current_ledger] - 1;
      next_edge := free_edge;
      loop
        edge_matches[next_edge] := edge_matches[next_edge] + 1;
        current_group := edge_groups[next_edge];
        exit when current_group = root_group;
        owner_edge := displaced_edge[current_group];
        edge_matches[owner_edge] := edge_matches[owner_edge] - 1;
        next_edge := incoming_edge[current_group];
      end loop;
      matched_nearby[line_index] := nearby_lines[line_index];
    end loop;
  end if;
  -- Only unmatched entries can use the weaker date-and-amount fallback.
  -- Sum the ledger capacity left by the payee assignments, including any
  -- reassignments, without expanding repeated charges into pairs.
  possible := array(
    with nearby as materialized (
      select line from unnest(matched_nearby) entry(line) where line <> 0
    ), slots as (
      select bucket, sum(remaining) as spare
      from unnest(ledger_amount_groups, remaining_capacity) ledger(bucket, remaining)
      where bucket is not null and remaining > 0 group by bucket
    ), candidates as (
      select line, bucket, row_number() over (partition by bucket order by line) as occurrence
      from unnest(fallback_lines, fallback_groups) incoming(line, bucket)
      where not exists (select 1 from nearby where nearby.line = incoming.line)
    )
    select line from unnest(possible) entry(line)
    union all select line from nearby
    union all select line from candidates join slots using (bucket) where occurrence <= spare
    order by line
  );

  available := array(select unnest(requested_lines) as line except select unnest(exact || changed || possible || pending) order by line);
  if p_approved_lines is null then
    return query select available, exact, possible, changed, pending, deadlines, 0, false, false;
    return;
  end if;
  approved := array(select distinct line from unnest(available || p_override_lines) entry(line) order by line);
  if p_override_lines is null or p_approved_lines is distinct from approved or cardinality(approved) = 0
    or p_reviewed_possible_lines is distinct from possible or p_reviewed_pending_lines is distinct from pending
    or not (p_override_lines <@ possible)
    or cardinality(p_override_lines) <> (select count(distinct line) from unnest(p_override_lines) entry(line)) then
    return query select available, exact, possible, changed, pending, deadlines, 0, true, false;
    return;
  end if;
  if review.expires_at <= clock_timestamp() then raise exception 'Refresh the SimpleFIN preview.' using errcode = '40001'; end if;
  perform public.simplefin_connection_action('verify', actor, active_home, caller_session, claims->>'aal', review.connection_id, null, review.calendar);

  with selected as materialized (
    select source.posting_digest, source.fact_digest, row.date, row.amount_cents::bigint as amount_cents,
      row.description, gen_random_uuid() as ledger_id
    from mintea_bridge.review_postings source
    join jsonb_to_recordset(unknown_rows) row(line integer, date date, amount_cents numeric, description text) on row.line = source.line
    where source.review_id = review.id and source.line = any(approved)
  ), saved as (
    insert into public.transactions (id, household_id, account_id, date, amount_cents, currency, description, original_description, needs_review)
    select ledger_id, active_home, destination.id, date, amount_cents, destination.currency, description, description, true
    from selected returning id
  ) insert into mintea_bridge.posting_receipts
    (owner_id, household_id, source_digest, posting_digest, fact_digest, destination_id, transaction_id)
  select actor, active_home, review.source_digest, selected.posting_digest, selected.fact_digest, destination.id, saved.id
    from selected join saved on saved.id = selected.ledger_id;
  get diagnostics written = row_count;
  if written <> cardinality(approved) then raise exception 'Review the current SimpleFIN import.' using errcode = '40001'; end if;
  insert into mintea_bridge.posting_imports (owner_id, household_id, membership_token, session_id, connection_id, calendar,
    review_id, request_id, previous_request_id, input_digest, approval_digest, saved_lines, exact_lines, possible_lines,
    changed_lines, pending_lines, pending_deadlines)
  values (actor, active_home, member_token, caller_session, review.connection_id, review.calendar, review.id, p_request_id,
    p_previous_request_id, input_hash, approval_hash, approved, exact, possible, changed, pending, deadlines);
  return query select available, exact, possible, changed, pending, deadlines, written, false, true;
end;
$$;

revoke all on function public.stage_simplefin_posting_reviews(uuid,uuid,uuid,text,uuid,text,jsonb),
  public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.stage_simplefin_posting_reviews(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;
grant execute on function public.import_reviewed_simplefin_statement(uuid,text,jsonb,uuid,uuid,jsonb,uuid,integer[],integer[],integer[],integer[],uuid)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226113000', revision = null
    where singleton and contract = '20261226102500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
