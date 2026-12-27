-- Keep CSV classifications and fingerprints tied to the same ledger state.
create or replace function public.import_reviewed_csv_transactions_v5(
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
  active_household uuid;
  destination public.accounts%rowtype;
  result record;
  evidence jsonb := '{}'::jsonb;
  chosen integer[] := coalesce(p_override_lines, '{}'::integer[]);
begin
  if (case when jsonb_typeof(p_rows) = 'array' then jsonb_array_length(p_rows) between 1 and 20000 else false end) then
    -- Match the legacy matcher’s profile and account lock order. Keep
    -- validation and its error contract with the existing review RPCs.
    select profile.household_id into active_household
      from public.profiles profile where profile.id = (select auth.uid())
      for share;
    select account.* into destination
      from public.accounts account
      where account.id = p_account_id and account.deleted_at is null
        and account.household_id = active_household
        and account.id in (select public.current_visible_account_ids())
      for update;

    if found and p_currency = destination.currency::text then
      -- Ordinary in-place edits lock rows without taking the account lock.
      -- Lock visible roots in ID order before classifying the file. Date,
      -- currency and amount filters could miss rows that an edit puts into
      -- contention. Include recently removed bank holds while they can
      -- still affect the matcher. The subsequent read gets a fresh snapshot
      -- after any wait, and retains these locks through evidence and save.
      perform posting.id from public.transactions posting
        where posting.account_id = destination.id and posting.household_id = destination.household_id
          and posting.parent_id is null
          and (posting.deleted_at is null or (
            destination.plaid_item_id is not null and destination.plaid_account_id is not null
            and posting.plaid_pending_removed_at + interval '168 hours' > statement_timestamp()
          ))
        order by posting.id
        for share of posting;
    end if;
  end if;

  if p_approved_lines is null or cardinality(chosen) > 0 then
    -- Classify and build evidence under the same account and posting locks.
    select * into strict result from public.import_reviewed_csv_transactions_v3(p_account_id, p_currency, p_rows);
    if p_approved_lines is null then
      if cardinality(result.possible_match_lines) > 0 then
        evidence := mintea_statement_import.csv_override_evidence(p_account_id, p_currency, p_rows, result.possible_match_lines);
      end if;
      return query select result.new_lines, result.exact_match_lines, result.possible_match_lines,
        result.pending_match_lines, result.pending_match_deadlines, result.inserted_count, result.preview_changed, evidence;
      return;
    end if;

    -- On a save, compare evidence only for the rows the user chose to include.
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261227210000', revision = null
    where singleton and contract = '20261227200000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
