-- A bank posting can arrive after a reviewed statement. Offer the owner a
-- reversible comparison of the two visible entries rather than changing sync.
create function mintea_statement_import.card_credit_overlap_candidates(
  p_account_id uuid, p_household_id uuid, p_currency text, p_start date, p_end date
)
returns table (first_id uuid, second_id uuid, evidence text)
language sql stable set search_path = '' as $$
  with payment_memos as (
    -- Wallet exports its payment type separately from the literal PAYMENT memo.
    -- Compare only complete known labels, backed by the bank's payment category.
    select array['payment', 'card payment', 'credit card payment', 'apple card payment',
      'online payment', 'online card payment', 'payment received', 'payment thank you', 'payment - thank you'] as labels
  ), entries as not materialized (
    select entry.id, entry.date, entry.authorized_date, entry.amount_cents, entry.transfer_pair_id,
           entry.plaid_transaction_id is not null as from_bank,
           public.normalize_transaction_match(coalesce(nullif(btrim(entry.original_description), ''), entry.description)) as description_key,
           coalesce(entry.plaid_category ->> 'primary', '') as bank_category,
           coalesce(entry.plaid_category ->> 'detailed' = 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', false) as bank_card_payment,
           coalesce(entry.plaid_category ->> 'confidence_level', '') as bank_category_confidence,
           coalesce(category_group.type::text, '') as category_type, category.system_key
    from public.transactions entry
    join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    left join public.categories category on category.id = entry.category_id and category.household_id = entry.household_id
    left join public.category_groups category_group on category_group.id = category.group_id
      and category_group.household_id = entry.household_id
    where entry.account_id = p_account_id and entry.household_id = p_household_id
      and account.owner_user_id = (select auth.uid()) and account.type = 'credit' and not account.is_asset
      and account.deleted_at is null and account.merged_into_account_id is null and not account.is_hidden
      and not account.is_manual and account.plaid_item_id is not null and account.plaid_account_id is not null
      and entry.currency = account.currency and entry.currency = p_currency and p_currency ~ '^[A-Z]{3}$'
      and entry.parent_id is null and not entry.has_splits and not entry.plaid_split_adjustment
      and entry.deleted_at is null and not entry.is_pending and not entry.is_hidden
      and not entry.date_overridden and not entry.amount_overridden
      and (entry.plaid_transaction_id is null or btrim(entry.plaid_transaction_id) <> '')
      and entry.amount_cents between 1 and 9007199254740991
      and entry.date between date '1900-01-01' and date '9999-12-31'
      and (entry.authorized_date is null or entry.authorized_date between date '1900-01-01' and date '9999-12-31')
  ), reviewable_groups as (
    select amount_cents, description_key from entries
    where (date between p_start - 7 and p_end + 7 or (from_bank and authorized_date between p_start and p_end))
      and description_key ~ '[[:alpha:]]'
    group by amount_cents, description_key having count(*) <= 50
  ), pairs as (
    select bank.id as bank_id, extra.id as extra_id, bank.date as bank_date, bank.authorized_date,
      extra.date as extra_date, bank.amount_cents, bank.description_key, match.evidence
    from entries bank join reviewable_groups using (amount_cents, description_key)
    cross join payment_memos
    join entries extra on extra.amount_cents = bank.amount_cents and (
      extra.description_key = bank.description_key or (bank.bank_card_payment
        and bank.description_key = any(payment_memos.labels) and extra.description_key = any(payment_memos.labels))
    )
    cross join lateral (select case
      when bank.bank_card_payment and bank.description_key = any(payment_memos.labels)
        and extra.description_key = any(payment_memos.labels)
        and bank.bank_category_confidence in ('', 'HIGH', 'VERY_HIGH')
        -- A refund can have a literal PAYMENT memo. Never use the bank's
        -- label to override an explicit refund or expense category.
        and (extra.category_type = '' or extra.system_key in ('uncategorized', 'credit_card_payment'))
        and (bank.authorized_date = extra.date or abs(bank.date - extra.date) <= 1) then 'card-payment'
      when not bank.bank_card_payment and bank.bank_category not in ('TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS')
        and bank.category_type not in ('transfer', 'income') and extra.category_type not in ('transfer', 'income')
        and bank.description_key not in ('refund', 'return', 'credit', 'statement credit', 'credit adjustment', 'reversal',
          'adjustment', 'purchase', 'debit card purchase', 'debit', 'fee', 'reward', 'cash back', 'cashback')
        and bank.description_key !~ '\m(payments?|pmt|autopay|transfers?|xfer|ach|eft|wires?|deposits?|withdrawals?|checks?)\M'
        then public.csv_purchase_overlap_evidence(bank.date, bank.authorized_date, true, extra.date, null, false)
      end as evidence) match
    where bank.from_bank and not extra.from_bank and match.evidence is not null
      and bank.transfer_pair_id is null and extra.transfer_pair_id is null
      and (bank.date between p_start and p_end or bank.authorized_date between p_start and p_end
        or extra.date between p_start and p_end)
  )
  select least(pair.bank_id, pair.extra_id), greatest(pair.bank_id, pair.extra_id), pair.evidence
  from pairs pair cross join payment_memos
  where not exists (
    -- The selected date range limits display, not competing occurrences.
    -- A payment already linked to a withdrawal can still be a competitor.
    select 1 from entries other
    where other.id not in (pair.bank_id, pair.extra_id) and other.amount_cents = pair.amount_cents
      and (other.description_key = pair.description_key
        or (pair.evidence = 'card-payment' and other.description_key = any(payment_memos.labels)))
      and (public.csv_purchase_overlap_evidence(pair.bank_date, pair.authorized_date, true,
             other.date, other.authorized_date, other.from_bank) is not null
        or public.csv_purchase_overlap_evidence(pair.extra_date, null, false,
             other.date, other.authorized_date, other.from_bank) is not null)
  );
$$;
revoke all on function mintea_statement_import.card_credit_overlap_candidates(uuid, uuid, text, date, date)
  from public, anon, authenticated, service_role;

-- Use the existing purchase selector for debit overlap review.
create function mintea_statement_import.transaction_overlap_candidates(
  p_account_id uuid, p_household_id uuid, p_currency text, p_start date, p_end date
)
returns table (first_id uuid, second_id uuid, evidence text)
language sql stable set search_path = '' as $$
  select candidate.first_id, candidate.second_id, candidate.evidence
  from public.csv_purchase_overlap_candidates(p_account_id, p_household_id, p_currency, p_start, p_end) candidate
  union all
  select candidate.first_id, candidate.second_id, candidate.evidence
  from mintea_statement_import.card_credit_overlap_candidates(p_account_id, p_household_id, p_currency, p_start, p_end) candidate;
$$;

create function public.read_csv_transaction_overlaps(p_account_id uuid, p_start date, p_end date)
returns table (evidence text, entries jsonb, account_visibility text)
language plpgsql stable security definer set search_path = '' as $$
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
      'audience_stamp', public.transaction_edit_audience_stamp(entry.id),
      'category', category.name, 'has_note', nullif(btrim(entry.notes), '') is not null,
      'tag_count', (select count(*) from public.transaction_tags assigned where assigned.transaction_id = entry.id
                    and assigned.household_id = destination.household_id),
      'source', case when entry.plaid_transaction_id is not null then 'bank'
        when exists (select 1 from public.manual_transaction_requests receipt
                     where receipt.household_id = destination.household_id and receipt.transaction_id = entry.id) then 'manual'
        else 'other' end
    ) order by entry.date, entry.id), destination.visibility::text
    from mintea_statement_import.transaction_overlap_candidates(
      destination.id, destination.household_id, destination.currency::text, p_start, p_end
    ) candidate
    join public.transactions entry on entry.id in (candidate.first_id, candidate.second_id)
    left join public.categories category on category.id = entry.category_id and category.household_id = destination.household_id
    group by candidate.first_id, candidate.second_id, candidate.evidence
    order by max(entry.date) desc, candidate.first_id, candidate.second_id
    limit 51;
end;
$$;

-- Bind new overlap receipts to the audience in which the hide was reviewed.
-- The existing ledger upsert replaces the receipt ID, clearing this link.
create table mintea_statement_import.overlap_undo_audiences (
  editor_id uuid primary key references public.ledger_bulk_undos(editor_id) on delete cascade,
  undo_id uuid references public.ledger_bulk_undos(id) on update set null on delete cascade,
  account_id uuid not null,
  transaction_id uuid not null,
  audience_stamp text not null
);
alter table mintea_statement_import.overlap_undo_audiences enable row level security;
revoke all on table mintea_statement_import.overlap_undo_audiences from public, anon, authenticated, service_role;

create function public.hide_reviewed_csv_transaction_overlap(
  p_account_id uuid, p_start date, p_end date, p_keep_id uuid, p_keep_updated_at timestamptz,
  p_extra_id uuid, p_extra_updated_at timestamptz, p_expected_account_visibility text, p_expected_audience_stamp text
)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  destination public.accounts%rowtype;
  audience text;
  receipt_id uuid;
begin
  if p_start is null or p_end is null or p_start < date '1900-01-01' or p_end > date '9999-12-31'
    or p_start > p_end or p_end - p_start > 92 or p_keep_id is null or p_extra_id is null
    or p_keep_id = p_extra_id or p_keep_updated_at is null or p_extra_updated_at is null
    or p_expected_account_visibility is null or p_expected_account_visibility not in ('private', 'family') then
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
  if destination.visibility::text is distinct from p_expected_account_visibility then
    raise exception 'Who can see this account changed. Review the overlap again.' using errcode = '40001';
  end if;

  perform 1 from public.transactions entry
  where entry.account_id = destination.id and entry.household_id = destination.household_id
    and entry.id in (p_keep_id, p_extra_id)
  order by entry.id for update;
  if not exists (
    select 1 from mintea_statement_import.transaction_overlap_candidates(
      destination.id, destination.household_id, destination.currency::text, p_start, p_end
    ) candidate
    join public.transactions kept on kept.id = p_keep_id and kept.updated_at = p_keep_updated_at
    join public.transactions extra on extra.id = p_extra_id and extra.updated_at = p_extra_updated_at
      and extra.plaid_transaction_id is null
    where candidate.first_id = least(p_keep_id, p_extra_id) and candidate.second_id = greatest(p_keep_id, p_extra_id)
  ) then raise exception 'These entries changed or no longer form a reviewable pair. Check for overlaps again.' using errcode = '40001'; end if;

  audience := public.transaction_edit_audience_stamp(p_extra_id);
  if audience is null or audience is distinct from p_expected_audience_stamp then
    raise exception 'Who can see this account changed. Review the overlap again.' using errcode = '40001';
  end if;
  receipt_id := (public.apply_reversible_ledger_bulk_action(
    'hide', jsonb_build_array(jsonb_build_object('id', p_extra_id, 'updated_at', p_extra_updated_at)), false
  )->>'undo_id')::uuid;
  if receipt_id is null then
    raise exception 'The extra entry could not be hidden. Check for overlaps again.' using errcode = '40001';
  end if;

  insert into mintea_statement_import.overlap_undo_audiences (editor_id, undo_id, account_id, transaction_id, audience_stamp)
  values (auth.uid(), receipt_id, destination.id, p_extra_id, audience)
  on conflict (editor_id) do update set undo_id = excluded.undo_id, account_id = excluded.account_id,
    transaction_id = excluded.transaction_id, audience_stamp = excluded.audience_stamp;
  return receipt_id::text;
end;
$$;

alter function public.undo_ledger_bulk_change(uuid) rename to undo_ledger_bulk_change_existing;
alter function public.undo_ledger_bulk_change_existing(uuid) set schema mintea_statement_import;
revoke all on function mintea_statement_import.undo_ledger_bulk_change_existing(uuid) from public, anon, authenticated, service_role;

create function public.undo_ledger_bulk_change(p_undo_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  saved mintea_statement_import.overlap_undo_audiences%rowtype;
begin
  select * into saved from mintea_statement_import.overlap_undo_audiences row
  where row.editor_id = (select auth.uid()) and row.undo_id = p_undo_id;
  if found then
    select * into scope from public.lock_ledger_bulk_scope();
    if not array[saved.account_id] <@ public.lock_ledger_bulk_accounts(scope.household_id, array[saved.account_id])
      or public.transaction_edit_audience_stamp(saved.transaction_id) is distinct from saved.audience_stamp then
      raise exception 'Who can see this account changed. The overlap cannot be undone.' using errcode = '40001';
    end if;
  end if;
  return mintea_statement_import.undo_ledger_bulk_change_existing(p_undo_id);
end;
$$;

revoke all on function mintea_statement_import.transaction_overlap_candidates(uuid, uuid, text, date, date)
  from public, anon, authenticated, service_role;
revoke all on function public.csv_purchase_overlap_evidence(date, date, boolean, date, date, boolean),
  public.csv_purchase_overlap_candidates(uuid, uuid, text, date, date),
  public.read_csv_purchase_overlaps(uuid, date, date),
  public.hide_reviewed_csv_purchase_overlap(uuid, date, date, uuid, timestamptz, uuid, timestamptz),
  public.read_csv_transaction_overlaps(uuid, date, date),
  public.hide_reviewed_csv_transaction_overlap(uuid, date, date, uuid, timestamptz, uuid, timestamptz, text, text),
  public.undo_ledger_bulk_change(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_csv_purchase_overlaps(uuid, date, date),
  public.hide_reviewed_csv_purchase_overlap(uuid, date, date, uuid, timestamptz, uuid, timestamptz),
  public.read_csv_transaction_overlaps(uuid, date, date),
  public.hide_reviewed_csv_transaction_overlap(uuid, date, date, uuid, timestamptz, uuid, timestamptz, text, text),
  public.undo_ledger_bulk_change(uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226000500', revision = null
    where singleton and contract = '20261225235000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
