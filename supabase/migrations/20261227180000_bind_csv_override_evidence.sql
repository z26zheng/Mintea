-- Fingerprint only accessible posting evidence for possible CSV matches.
-- Repeated file rows share a bucket, so they do not repeat the ledger scan.
create function mintea_statement_import.csv_override_evidence(
  p_account_id uuid, p_currency text, p_rows jsonb, p_possible_lines integer[]
)
returns jsonb language sql security invoker set search_path = '' as $$
  with destination as materialized (
    select account.id, account.household_id, account.currency,
      account.is_manual and account.plaid_item_id is null and account.plaid_account_id is null
        and account.owner_user_id = (select auth.uid()) as nearby
    from public.accounts account
    join public.profiles profile on profile.id = (select auth.uid()) and profile.household_id = account.household_id
    where account.id = p_account_id and account.currency::text = p_currency and account.deleted_at is null
      and account.id in (select public.current_visible_account_ids())
  ), incoming as materialized (
    select row.line, row.date, row.amount_cents::bigint as amount_cents, row.description, row.original_description,
      row.hidden, row.transfer_candidate,
      lower(regexp_replace(btrim(coalesce(nullif(btrim(row.original_description), ''), row.description)), '\s+', ' ', 'g')) as memo
    from jsonb_to_recordset(p_rows) row(line integer, date date, amount_cents numeric, description text,
      original_description text, hidden boolean, transfer_candidate jsonb)
    where row.line = any(p_possible_lines)
  ), wanted as materialized (
    select input.line, key.kind, key.day, input.amount_cents, key.label
    from incoming input cross join destination
    cross join lateral (values (1, input.date, ''), (2, input.date, input.memo)) key(kind, day, label)
    union all
    select input.line, key.kind, input.date + direction.days, input.amount_cents, key.label
    from incoming input cross join destination
    cross join lateral (values (3, mintea_statement_import.payee_key(input.memo)),
      (4, mintea_statement_import.payee_key(input.description))) key(kind, label)
    cross join (values (-1), (1)) direction(days)
    where destination.nearby and input.date between date '1000-01-01' and date '9999-12-31'
      and key.label ~ '[[:alpha:]]'
  ), keys as materialized (
    select distinct kind, day, amount_cents, label from wanted
  ), matched as materialized (
    -- Keep all candidates for a line. A different allocation among repeated
    -- purchases does not hide a change in the underlying evidence.
    select keys.*, tx.id, tx.date, tx.authorized_date, tx.description, tx.original_description, tx.is_hidden
    from destination
    join public.transactions tx on tx.account_id = destination.id and tx.household_id = destination.household_id
      and tx.currency = destination.currency and tx.parent_id is null and tx.deleted_at is null and not tx.is_pending
    cross join (select min(day) first_day, max(day) last_day from keys) as span
    cross join lateral (select lower(regexp_replace(btrim(coalesce(nullif(btrim(tx.original_description), ''), tx.description)),
      '\s+', ' ', 'g')) as memo) as posting
    cross join lateral (values
      (1, tx.date, ''),
      (2, case when tx.plaid_transaction_id is not null and tx.date <> tx.authorized_date then tx.authorized_date end, posting.memo),
      (3, tx.date, mintea_statement_import.payee_key(posting.memo)),
      (4, tx.date, mintea_statement_import.payee_key(tx.description))
    ) as key(kind, day, label)
    join keys on keys.kind = key.kind and keys.day = key.day and keys.label = key.label and keys.amount_cents = tx.amount_cents
    where tx.date between span.first_day and span.last_day
      or (tx.plaid_transaction_id is not null and tx.authorized_date between span.first_day and span.last_day)
    order by tx.id for share of tx
  ), buckets as materialized (
    select kind, day, amount_cents, label,
      encode(sha256(convert_to(jsonb_agg(jsonb_build_array(id, date, authorized_date, description,
        original_description, is_hidden) order by id)::text, 'UTF8')), 'hex') as stamp
    from matched group by kind, day, amount_cents, label
  ), line_stamps as (
    select wanted.line, jsonb_agg(jsonb_build_array(kind, day, stamp) order by kind, day) as stamps
    from wanted join buckets using (kind, day, amount_cents, label)
    group by wanted.line
  )
  select coalesce(jsonb_object_agg(input.line, encode(sha256(convert_to(jsonb_build_array(
    p_account_id, p_currency, input.line, input.date, input.amount_cents, input.description, input.original_description,
    input.hidden, input.transfer_candidate, line_stamps.stamps)::text, 'UTF8')), 'hex')), '{}'::jsonb)
  from incoming input join line_stamps using (line);
$$;

create function public.import_reviewed_csv_transactions_v5(
  p_account_id uuid, p_currency text, p_rows jsonb, p_approved_lines integer[] default null,
  p_reviewed_possible_lines integer[] default null, p_override_lines integer[] default null,
  p_reviewed_pending_lines integer[] default null, p_category_review jsonb default null,
  p_override_evidence jsonb default null
)
returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[],
  pending_match_lines integer[], pending_match_deadlines jsonb,
  inserted_count integer, preview_changed boolean, possible_match_evidence jsonb
)
language plpgsql security invoker set search_path = '' as $$
declare
  result record;
  evidence jsonb := '{}'::jsonb;
  chosen integer[] := coalesce(p_override_lines, '{}'::integer[]);
begin
  if p_approved_lines is null or cardinality(chosen) > 0 then
    -- The existing preview acquires the account lock before reading any
    -- postings. It remains held through the evidence check and either write.
    select * into strict result from public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, p_rows);
    if p_approved_lines is null then
      if cardinality(result.possible_match_lines) > 0 then
        evidence := mintea_statement_import.csv_override_evidence(p_account_id, p_currency, p_rows, result.possible_match_lines);
      end if;
      return query select result.new_lines, result.exact_match_lines, result.possible_match_lines,
        result.pending_match_lines, result.pending_match_deadlines, result.inserted_count, result.preview_changed, evidence;
      return;
    end if;

    -- Lock only evidence for the rows the user is including despite a match.
    evidence := mintea_statement_import.csv_override_evidence(p_account_id, p_currency, p_rows, chosen);
    if not (chosen <@ result.possible_match_lines) or p_override_evidence is distinct from evidence
      or exists (select 1 from unnest(chosen) as entry(line) where not (evidence ? line::text)) then
      evidence := case when cardinality(result.possible_match_lines) > 0
        then mintea_statement_import.csv_override_evidence(p_account_id, p_currency, p_rows, result.possible_match_lines)
        else '{}'::jsonb end;
      return query select result.new_lines, result.exact_match_lines, result.possible_match_lines,
        result.pending_match_lines, result.pending_match_deadlines, 0, true, evidence;
      return;
    end if;
  end if;

  if p_category_review is null then
    select * into strict result from public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, p_rows,
      p_approved_lines, p_reviewed_possible_lines, p_override_lines, p_reviewed_pending_lines);
  else
    select * into strict result from public.import_reviewed_csv_transactions_v4(p_account_id, p_currency, p_rows,
      p_approved_lines, p_reviewed_possible_lines, p_override_lines, p_reviewed_pending_lines, p_category_review);
  end if;
  -- A rejected save returns a fresh review. A successful save consumes it.
  evidence := case when result.preview_changed and cardinality(result.possible_match_lines) > 0
    then mintea_statement_import.csv_override_evidence(p_account_id, p_currency, p_rows, result.possible_match_lines)
    else '{}'::jsonb end;
  return query select result.new_lines, result.exact_match_lines, result.possible_match_lines,
    result.pending_match_lines, result.pending_match_deadlines, result.inserted_count, result.preview_changed, evidence;
end;
$$;

revoke all on function mintea_statement_import.csv_override_evidence(uuid, text, jsonb, integer[]),
  public.import_reviewed_csv_transactions_v5(uuid, text, jsonb, integer[], integer[], integer[], integer[], jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function mintea_statement_import.csv_override_evidence(uuid, text, jsonb, integer[]),
  public.import_reviewed_csv_transactions_v5(uuid, text, jsonb, integer[], integer[], integer[], integer[], jsonb, jsonb)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227180000', revision = null
    where singleton and contract = '20261227170000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
