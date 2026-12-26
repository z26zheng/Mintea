-- A date range selects the entries under review, even when a matching
-- authorization or a competing occurrence falls outside that range.
create function public.csv_purchase_overlap_evidence(
  p_first_date date, p_first_authorized date, p_first_bank boolean,
  p_second_date date, p_second_authorized date, p_second_bank boolean
)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_first_bank and p_second_bank then null
    when p_first_date = p_second_date then 'same-date'
    when (p_first_bank and p_first_authorized = p_second_date)
      or (p_second_bank and p_second_authorized = p_first_date) then 'authorization-date'
    when (p_first_bank or p_second_bank) and abs(p_first_date - p_second_date) <= 7 then 'nearby-bank-posting'
  end;
$$;
revoke all on function public.csv_purchase_overlap_evidence(date, date, boolean, date, date, boolean)
  from public, anon, authenticated;

create or replace function public.csv_purchase_overlap_candidates(
  p_account_id uuid, p_household_id uuid, p_currency text, p_start date, p_end date
)
returns table (first_id uuid, second_id uuid, evidence text)
language sql stable set search_path = ''
as $$
  with entries as not materialized (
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
      and not exists (
        select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
        where category.id = entry.category_id and category.household_id = p_household_id
          and category_group.household_id = p_household_id and category_group.type in ('transfer', 'income')
      )
  ), reviewable_groups as (
    -- Keep the existing cap for noisy groups around the selected dates.
    select amount_cents, description_key from entries
    where (date between p_start - 7 and p_end + 7 or (from_bank and authorized_date between p_start and p_end))
      and description_key ~ '[[:alpha:]]'
      and description_key not in ('purchase', 'payment', 'card payment', 'credit card payment', 'debit card purchase',
                                  'debit', 'credit', 'fee', 'transfer', 'online transfer', 'ach', 'withdrawal', 'check')
    group by amount_cents, description_key having count(*) <= 50
  ), pairs as (
    select distinct least(anchor.id, counterpart.id) as first_id, greatest(anchor.id, counterpart.id) as second_id,
      anchor.amount_cents, anchor.description_key, match.evidence
    from entries anchor join reviewable_groups using (amount_cents, description_key)
    join entries counterpart on counterpart.id <> anchor.id and counterpart.amount_cents = anchor.amount_cents
      and counterpart.description_key = anchor.description_key
    cross join lateral (select public.csv_purchase_overlap_evidence(
      anchor.date, anchor.authorized_date, anchor.from_bank,
      counterpart.date, counterpart.authorized_date, counterpart.from_bank
    ) as evidence) match
    where match.evidence is not null and (
      anchor.date between p_start and p_end or (anchor.from_bank and anchor.authorized_date between p_start and p_end)
    )
  )
  select pair.first_id, pair.second_id, pair.evidence
  from pairs pair join entries first_entry on first_entry.id = pair.first_id
  join entries second_entry on second_entry.id = pair.second_id
  where not exists (
    select 1 from entries other
    where other.id not in (pair.first_id, pair.second_id)
      and other.amount_cents = pair.amount_cents and other.description_key = pair.description_key
      and (
        public.csv_purchase_overlap_evidence(first_entry.date, first_entry.authorized_date, first_entry.from_bank,
          other.date, other.authorized_date, other.from_bank) is not null
        or public.csv_purchase_overlap_evidence(second_entry.date, second_entry.authorized_date, second_entry.from_bank,
          other.date, other.authorized_date, other.from_bank) is not null
      )
  );
$$;
