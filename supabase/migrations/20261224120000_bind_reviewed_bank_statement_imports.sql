-- Bank statements reuse the CSV review and add destination binding and a
-- Mintea request receipt. Never store provider identifiers or source files.
create schema mintea_statement_import;
revoke all on schema mintea_statement_import from public, anon, authenticated, service_role;
grant usage on schema mintea_statement_import to authenticated;

create table mintea_statement_import.receipts (
  reader_id uuid not null,
  household_id uuid not null,
  request_id uuid not null,
  previous_request_id uuid,
  review_id uuid not null,
  account_id uuid not null references public.accounts(id) on delete cascade,
  input_digest bytea not null,
  approval_digest bytea not null,
  inserted_lines integer[] not null,
  primary key (reader_id, request_id),
  unique (reader_id, previous_request_id),
  foreign key (reader_id, previous_request_id) references mintea_statement_import.receipts(reader_id, request_id),
  foreign key (household_id, reader_id) references public.household_members(household_id, user_id) on delete cascade
);
create index receipts_for_review on mintea_statement_import.receipts(reader_id, review_id);
alter table mintea_statement_import.receipts enable row level security;
revoke all on mintea_statement_import.receipts from public, anon, authenticated, service_role;
grant select, insert on mintea_statement_import.receipts to authenticated;
create policy statement_receipts_reader on mintea_statement_import.receipts for select to authenticated
  using (reader_id = (select auth.uid()) and household_id = (
    select profile.household_id from public.profiles profile where profile.id = (select auth.uid())));
create policy statement_receipts_insert on mintea_statement_import.receipts for insert to authenticated
  with check (reader_id = (select auth.uid()) and household_id = (
    select profile.household_id from public.profiles profile where profile.id = (select auth.uid())));

create function mintea_statement_import.payee_key(label text)
returns text language sql immutable strict set search_path = '' as $$
  select case when words ~ '[[:alpha:]]' then words else folded end
  from (select lower(regexp_replace(btrim(label), '\s+', ' ', 'g')) as folded) value
  cross join lateral (select btrim(regexp_replace(folded, '[[:space:][:punct:]]+', ' ', 'g')) as words) normalized
$$;
revoke all on function mintea_statement_import.payee_key(text) from public, anon, service_role;
grant execute on function mintea_statement_import.payee_key(text) to authenticated;

create function public.import_reviewed_bank_statement(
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
  pending_lines integer[];
  expected_lines integer[];
  input_hash bytea;
  approval_hash bytea;
  manual_account boolean;
  written integer;
begin
  if not coalesce(public.financial_mfa_authorized(), false) or p_format is null or p_format not in ('simplefin', 'ofx', 'qfx') or p_request_id is null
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
  if manual_account then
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

    -- Statement posting dates and the household's reporting dates may
    -- differ by a day. Require the same signed amount and description words
    -- before offering an adjacent-date row for review.
    select array(
      select row.line from jsonb_to_recordset(p_rows) as row(line integer, date date, description text, original_description text, amount_cents bigint)
      where not (row.line = any(possible_lines)) and row.date between date '1000-01-01' and date '9999-12-31'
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
    -- Distinct transactions can share the same date, signed amount and payee.
    -- Without a stored provider ID, let the reader decide from the statement.
    possible_lines := array(select line from unnest(possible_lines || nearby_lines) entry(line) order by line);
    exact_lines := '{}'::integer[];
    available_lines := array(
      select line from unnest(preview.new_lines || preview.exact_match_lines || preview.possible_match_lines) entry(line)
      where not (line = any(possible_lines)) order by line
    );
  end if;

  pending_lines := preview.pending_match_lines;
  if cardinality(settled) > 0 then
    exact_lines := array(select distinct line from unnest(exact_lines || settled) entry(line) order by line);
    available_lines := array(select line from unnest(available_lines) entry(line) where not (line = any(exact_lines)) order by line);
    possible_lines := array(select line from unnest(possible_lines) entry(line) where not (line = any(exact_lines)) order by line);
    pending_lines := array(select line from unnest(preview.pending_match_lines) entry(line) where not (line = any(exact_lines)) order by line);
  end if;
  if previous.request_id is not null then
    return query select available_lines, exact_lines, possible_lines, pending_lines, preview.pending_match_deadlines,
      case when p_approved_lines is null then 0 else cardinality(previous.inserted_lines) end, false, true;
    return;
  end if;

  if p_approved_lines is null then
    return query select available_lines, exact_lines, possible_lines, pending_lines, preview.pending_match_deadlines, 0, false, false;
    return;
  end if;

  expected_lines := array(select distinct line from unnest(available_lines || p_override_lines) entry(line) order by line);
  if p_override_lines is null or p_approved_lines is distinct from expected_lines
    or p_reviewed_possible_lines is distinct from possible_lines or p_reviewed_pending_lines is distinct from pending_lines
    or not (p_override_lines <@ possible_lines)
    or cardinality(p_override_lines) <> (select count(distinct line) from unnest(p_override_lines) entry(line))
    or cardinality(expected_lines) = 0 then
    return query select available_lines, exact_lines, possible_lines, pending_lines, preview.pending_match_deadlines, 0, true, false;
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
  return query select available_lines, exact_lines, possible_lines, pending_lines, preview.pending_match_deadlines, written, false, true;
end
$$;

revoke all on function public.import_reviewed_bank_statement(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.import_reviewed_bank_statement(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261224120000', revision = null
    where singleton and contract = '20261224110000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
