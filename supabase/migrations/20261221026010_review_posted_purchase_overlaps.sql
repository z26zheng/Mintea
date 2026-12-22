-- Old statement imports and manual entries have no universal source marker.
-- Use independently verified bank/manual evidence without guessing provenance.
create function public.csv_purchase_overlap_candidates(
  p_account_id uuid, p_household_id uuid, p_currency text, p_start date, p_end date
)
returns table (first_id uuid, second_id uuid, evidence text)
language sql stable set search_path = ''
as $$
  with entries as materialized (
    select entry.id, entry.date, entry.authorized_date, entry.amount_cents,
           entry.plaid_transaction_id is not null as from_bank,
           public.normalize_transaction_match(coalesce(nullif(btrim(entry.original_description), ''), entry.description)) as description_key
    from public.transactions entry
    where entry.account_id = p_account_id and entry.household_id = p_household_id
      and entry.currency = p_currency and entry.parent_id is null and not entry.has_splits
      and entry.deleted_at is null and not entry.is_pending and not entry.is_hidden
      and entry.transfer_pair_id is null and not entry.date_overridden and not entry.amount_overridden
      and entry.amount_cents between -9007199254740991 and -1
      and entry.date between date '1900-01-01' and date '9999-12-31'
      and (entry.date between p_start - 7 and p_end + 7
        or (entry.plaid_transaction_id is not null and entry.authorized_date between p_start and p_end))
      and not exists (
        select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
        where category.id = entry.category_id and category.household_id = p_household_id
          and category_group.household_id = p_household_id and category_group.type in ('transfer', 'income')
      )
  ), candidate_groups as (
    -- Large runs of identical charges have too many plausible pairings to review.
    select amount_cents, description_key from entries
    group by amount_cents, description_key having count(*) between 2 and 50
  ), pairs as materialized (
    select a.id as first_id, b.id as second_id,
      case when a.date = b.date then 'same-date'
        when (a.from_bank and a.authorized_date = b.date) or (b.from_bank and b.authorized_date = a.date)
          then 'authorization-date'
        else 'nearby-bank-posting'
      end as evidence,
      a.date between p_start and p_end or b.date between p_start and p_end
        or (a.from_bank and a.authorized_date between p_start and p_end)
        or (b.from_bank and b.authorized_date between p_start and p_end) as in_range
    from entries a join candidate_groups using (amount_cents, description_key)
    join entries b on a.id < b.id and a.amount_cents = b.amount_cents and a.description_key = b.description_key
    where (not a.from_bank or not b.from_bank)
      and a.description_key ~ '[[:alpha:]]'
      and a.description_key not in ('purchase', 'payment', 'card payment', 'credit card payment', 'debit card purchase',
                                    'debit', 'credit', 'fee', 'transfer', 'online transfer', 'ach', 'withdrawal', 'check')
      and (a.date = b.date or ((a.from_bank or b.from_bank) and (
        abs(a.date - b.date) <= 7 or (a.from_bank and a.authorized_date = b.date)
          or (b.from_bank and b.authorized_date = a.date)
      )))
  ), occurrence_counts as (
    select id, count(*) as count
    from (select pairs.first_id as id from pairs union all select pairs.second_id as id from pairs) occurrences
    group by id
  )
  select pairs.first_id, pairs.second_id, pairs.evidence
  from pairs join occurrence_counts a on a.id = pairs.first_id and a.count = 1
             join occurrence_counts b on b.id = pairs.second_id and b.count = 1
  where pairs.in_range;
$$;

-- Compare the actual posted entries without exposing provider IDs.
create function public.read_csv_purchase_overlaps(p_account_id uuid, p_start date, p_end date)
returns table (evidence text, entries jsonb)
language plpgsql stable security definer set search_path = ''
as $$
declare
  destination public.accounts%rowtype;
begin
  if p_start is null or p_end is null or p_start < date '1900-01-01' or p_end > date '9999-12-31'
    or p_start > p_end or p_end - p_start > 92 then
    raise exception 'Choose a date range of up to 93 days.' using errcode = '22023';
  end if;
  select account.* into destination
    from public.accounts account
    where account.id = p_account_id and account.owner_user_id = (select auth.uid())
      and account.id in (select public.current_visible_account_ids())
      and account.deleted_at is null and account.merged_into_account_id is null
      and not account.is_hidden and account.type <> 'real_estate'
      and exists (select 1 from public.profiles profile where profile.id = account.owner_user_id
                  and profile.household_id = account.household_id)
      and (select public.financial_mfa_authorized());
  if not found then raise exception 'This account is unavailable for overlap review.' using errcode = '42501'; end if;
  return query
    select candidate.evidence, jsonb_agg(jsonb_build_object(
      'id', entry.id, 'updated_at', entry.updated_at, 'date', entry.date, 'authorized_date', entry.authorized_date,
      'description', entry.description, 'original_description', entry.original_description, 'created_at', entry.created_at,
      'amount_cents', entry.amount_cents, 'currency', entry.currency,
      'category', category.name, 'has_note', nullif(btrim(entry.notes), '') is not null,
      'tag_count', (select count(*) from public.transaction_tags assigned where assigned.transaction_id = entry.id
                    and assigned.household_id = destination.household_id),
      'source', case when entry.plaid_transaction_id is not null then 'bank'
        when exists (select 1 from public.manual_transaction_requests receipt
                     where receipt.household_id = destination.household_id and receipt.transaction_id = entry.id) then 'manual'
        else 'other' end
    ) order by entry.date, entry.id)
    from public.csv_purchase_overlap_candidates(destination.id, destination.household_id, destination.currency::text, p_start, p_end) candidate
    join public.transactions entry on entry.id in (candidate.first_id, candidate.second_id)
    left join public.categories category on category.id = entry.category_id and category.household_id = destination.household_id
    group by candidate.first_id, candidate.second_id, candidate.evidence
    order by max(entry.date) desc, candidate.first_id, candidate.second_id
    limit 51;
end;
$$;

create function public.hide_reviewed_csv_purchase_overlap(
  p_account_id uuid, p_start date, p_end date, p_keep_id uuid, p_keep_updated_at timestamptz,
  p_extra_id uuid, p_extra_updated_at timestamptz
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  scope record;
  destination public.accounts%rowtype;
  outcome jsonb;
begin
  if p_start is null or p_end is null or p_start < date '1900-01-01' or p_end > date '9999-12-31'
    or p_start > p_end or p_end - p_start > 92 or p_keep_id is null or p_extra_id is null
    or p_keep_id = p_extra_id or p_keep_updated_at is null or p_extra_updated_at is null then
    raise exception 'Review two different entries in the same account.' using errcode = '22023';
  end if;
  select * into scope from public.lock_ledger_bulk_scope();
  select account.* into destination
    from public.accounts account
    where account.id = p_account_id and account.household_id = scope.household_id
      and account.owner_user_id = (select auth.uid())
      and account.deleted_at is null and account.merged_into_account_id is null
      and not account.is_hidden and account.type <> 'real_estate'
    for no key update;
  if not found then raise exception 'This account is unavailable for overlap review.' using errcode = '42501'; end if;

  -- Use the account/row lock order of the import and ledger writers. Recheck
  -- both rows, including the row staying visible, and look for competing
  -- occurrences after taking the locks.
  perform 1 from public.transactions entry
    where entry.account_id = destination.id and entry.household_id = destination.household_id
      and entry.id in (p_keep_id, p_extra_id)
    order by entry.id for update;
  if not exists (
    select 1 from public.csv_purchase_overlap_candidates(destination.id, destination.household_id, destination.currency::text, p_start, p_end) candidate
    join public.transactions kept on kept.id = p_keep_id and kept.updated_at = p_keep_updated_at
    join public.transactions extra on extra.id = p_extra_id and extra.updated_at = p_extra_updated_at
      and extra.plaid_transaction_id is null
    where candidate.first_id = least(p_keep_id, p_extra_id) and candidate.second_id = greatest(p_keep_id, p_extra_id)
  ) then raise exception 'These entries changed or no longer form a reviewable pair. Check for overlaps again.' using errcode = '40001'; end if;

  outcome := public.apply_reversible_ledger_bulk_action(
    'hide', jsonb_build_array(jsonb_build_object('id', p_extra_id, 'updated_at', p_extra_updated_at)), false
  );
  if outcome->>'undo_id' is null then
    raise exception 'The extra entry could not be hidden. Check for overlaps again.' using errcode = '40001';
  end if;
  return outcome->>'undo_id';
end;
$$;

revoke all on function public.csv_purchase_overlap_candidates(uuid, uuid, text, date, date) from public, anon, authenticated;
revoke all on function public.read_csv_purchase_overlaps(uuid, date, date),
  public.hide_reviewed_csv_purchase_overlap(uuid, date, date, uuid, timestamptz, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.read_csv_purchase_overlaps(uuid, date, date),
  public.hide_reviewed_csv_purchase_overlap(uuid, date, date, uuid, timestamptz, uuid, timestamptz) to authenticated;
