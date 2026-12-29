-- A statement can arrive before the bank feed recovers. Offer a reversible
-- review of specific duplicate deposits or refunds in linked checking and savings.
create function mintea_statement_import.depository_credit_overlap_candidates(
  p_account_id uuid, p_household_id uuid, p_currency text, p_start date, p_end date
)
returns table (first_id uuid, second_id uuid, evidence text)
language sql stable set search_path = '' as $$
  with entries as not materialized (
    select entry.id, entry.date, entry.authorized_date, entry.amount_cents, entry.category_id,
           entry.transfer_pair_id, entry.has_splits, entry.date_overridden, entry.amount_overridden,
           entry.plaid_transaction_id is not null as from_bank,
           coalesce(entry.plaid_category ->> 'primary', '') as bank_category,
           nullif(trim(entry.original_description), '') is not null as has_original,
           public.normalize_transaction_match(coalesce(nullif(trim(entry.original_description), ''), entry.description)) as description_key
    from public.transactions entry
    join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    where entry.account_id = p_account_id and entry.household_id = p_household_id
      and account.owner_user_id = (select auth.uid()) and account.type = 'depository' and account.is_asset
      and account.subtype in ('checking', 'savings') and not account.is_manual
      and account.plaid_item_id is not null and account.plaid_account_id is not null
      and account.deleted_at is null and account.merged_into_account_id is null and not account.is_hidden
      and entry.currency = account.currency and entry.currency = p_currency and p_currency ~ '^[A-Z]{3}$'
      and entry.parent_id is null and not entry.plaid_split_adjustment
      and entry.deleted_at is null and not entry.is_pending and not entry.is_hidden
      and (entry.plaid_transaction_id is null or btrim(entry.plaid_transaction_id) <> '')
      and entry.amount_cents between 1 and 9007199254740991
      and entry.date between date '1900-01-01' and date '9999-12-31'
      and (entry.authorized_date is null or entry.authorized_date between date '1900-01-01' and date '9999-12-31')
  ), pairs as (
    select bank.id as bank_id, extra.id as extra_id, bank.date as bank_date, bank.authorized_date as bank_authorized_date,
           extra.date as extra_date,
           bank.amount_cents, bank.description_key,
           case when bank.date = extra.date then 'same-date' else 'authorization-date' end as evidence
    from entries bank
    join entries extra on extra.amount_cents = bank.amount_cents and extra.description_key = bank.description_key
      and (extra.date = bank.date or (extra.date = bank.authorized_date and abs(bank.date - extra.date) <= 7))
    where bank.from_bank and not extra.from_bank and bank.has_original and extra.has_original
      and (bank.date between p_start and p_end or extra.date between p_start and p_end
        or bank.authorized_date between p_start and p_end)
      and not bank.has_splits and not extra.has_splits
      and not bank.date_overridden and not extra.date_overridden
      and not bank.amount_overridden and not extra.amount_overridden
      and bank.transfer_pair_id is null and extra.transfer_pair_id is null
      and bank.bank_category not in ('TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS')
      and not exists (
        select 1 from public.categories category
        join public.category_groups groups on groups.id = category.group_id and groups.household_id = category.household_id
        where category.household_id = p_household_id and category.id in (bank.category_id, extra.category_id)
          and groups.type = 'transfer'
      )
      -- Use the full original label for equality and ambiguity. When checking specificity,
      -- ignore numeric references and words that only describe the credit or how it arrived.
      and regexp_replace(regexp_replace(bank.description_key, '[^[:alpha:]]+', ' ', 'g'),
        '\m(ach|accounts?|adjustments?|at|atm|bank(ing)?|branch|capture|card|cash|ccd|cd|check(s|ing)?|credit(ed|s)?'
        || '|dd|dda|dep|deposit(ed|s)?|direct|dividends?|earned|eft|electronic|for|from|id|income|int|interest|mobile|monthly'
        || '|on|online|paid|pay|paycheck|payroll|posted|ppd|rdc|received|ref|reference|refunds?|remote|reversal|return|savings|statement|to|via|web)\M',
        '', 'g') ~ '[[:alpha:]]'
      and bank.description_key !~ '\m(autopay|payments?|pmt|transfers?|wires?|xfer)\M'
  )
  select least(pair.bank_id, pair.extra_id), greatest(pair.bank_id, pair.extra_id), pair.evidence
  from pairs pair
  where not exists (
    -- A competing occurrence can fall outside the selected dates. Count a
    -- nearby posting or authorization even if that entry is already linked.
    -- A same-day pair can also compete with a file entry on the bank's authorization date.
    select 1 from entries other
    where other.id not in (pair.bank_id, pair.extra_id) and other.amount_cents = pair.amount_cents
      and other.description_key = pair.description_key
      and (other.date between least(pair.bank_date, pair.extra_date) - 1 and greatest(pair.bank_date, pair.extra_date) + 1
        or (other.from_bank and other.authorized_date between pair.extra_date - 1 and pair.extra_date + 1)
        or (not other.from_bank and other.date = pair.bank_authorized_date and abs(pair.bank_date - other.date) <= 7))
  );
$$;
revoke all on function mintea_statement_import.depository_credit_overlap_candidates(uuid, uuid, text, date, date)
  from public, anon, authenticated, service_role;

create or replace function mintea_statement_import.transaction_overlap_candidates(
  p_account_id uuid, p_household_id uuid, p_currency text, p_start date, p_end date
)
returns table (first_id uuid, second_id uuid, evidence text)
language sql stable set search_path = '' as $$
  select candidate.first_id, candidate.second_id, candidate.evidence
  from public.csv_purchase_overlap_candidates(p_account_id, p_household_id, p_currency, p_start, p_end) candidate
  union all
  select candidate.first_id, candidate.second_id, candidate.evidence
  from mintea_statement_import.card_credit_overlap_candidates(p_account_id, p_household_id, p_currency, p_start, p_end) candidate
  union all
  select candidate.first_id, candidate.second_id, candidate.evidence
  from mintea_statement_import.depository_credit_overlap_candidates(p_account_id, p_household_id, p_currency, p_start, p_end) candidate;
$$;
revoke all on function mintea_statement_import.transaction_overlap_candidates(uuid, uuid, text, date, date)
  from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226212000', revision = null
    where singleton and contract = '20261226193000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
