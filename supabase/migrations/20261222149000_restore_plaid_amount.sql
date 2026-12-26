-- The two restore actions share the same purchase, ownership and evidence
-- boundary. Selection of one field never clears the other override.
create function mintea_bank.transaction_restore_candidate(
  p_transaction_id uuid, p_expected_updated_at timestamptz, p_field text
)
returns table (
  transaction_id uuid, household_id uuid, account_id uuid, item_id uuid, transaction_revision timestamptz,
  observation_revision uuid, saved_date date, bank_date date, saved_amount_cents bigint, bank_amount_cents bigint,
  currency text, observed_at timestamptz
)
language sql stable set search_path = '' as $$
  select entry.id, entry.household_id, account.id, item.id, entry.updated_at, observation.revision,
    entry.date, observation.posted_date, entry.amount_cents, observation.amount_cents, observation.currency, observation.observed_at
  from public.manual_account_recovery_principal() reader
  join public.transactions entry on entry.id = p_transaction_id and entry.household_id = reader.household_id
  join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
    and account.owner_user_id = reader.owner_id
  join public.plaid_items item on item.id = account.plaid_item_id and item.household_id = account.household_id
    and item.owner_user_id = reader.owner_id
  join mintea_bank.transaction_observations observation on observation.transaction_id = entry.id
    and observation.item_id = item.id and observation.account_id = account.id and observation.household_id = account.household_id
    and observation.plaid_account_id = account.plaid_account_id and observation.plaid_transaction_id = entry.plaid_transaction_id
  where entry.updated_at = p_expected_updated_at
    and case p_field when 'date' then entry.date_overridden when 'amount' then entry.amount_overridden else false end
    and entry.deleted_at is null and not entry.is_pending and not entry.is_hidden
    and entry.parent_id is null and not entry.has_splits and not entry.plaid_split_adjustment
    and entry.plaid_pending_removed_at is null and entry.plaid_removed_at is null and entry.plaid_activity_review_id is null
    and entry.transfer_pair_id is null and coalesce(entry.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    and entry.amount_cents between -9007199254740991 and -1 and observation.amount_cents between -9007199254740991 and -1
    and upper(btrim(entry.currency)) = observation.currency
    and observation.posted_date between date '1900-01-01' and date '9999-12-31'
    and account.visibility = 'private' and not account.is_manual and not account.is_hidden
    and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
    and item.status = 'good' and not item.setup_pending and item.disconnect_requested_at is null
    and not exists (
      select 1 from public.transactions related where related.household_id = entry.household_id
        and related.deleted_at is null and (related.parent_id = entry.id or related.transfer_pair_id = entry.id)
    )
    and not exists (
      select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
      where category.id = entry.category_id and category_group.type = 'transfer'
    )
    and not exists (
      select 1 from public.plaid_activity_reviews review
      where review.item_id = item.id and review.applied_at is null and review.obsolete_at is null
    )
    and not exists (
      select 1 from public.savings_goal_transfer_receipts receipt where entry.id in (receipt.incoming_id, receipt.outgoing_id)
    )
    and not exists (
      select 1 from public.recurring_bill_plans plan where plan.household_id = entry.household_id
        and (plan.source_payment_id = entry.id or entry.id = any(plan.evidence_ids))
    )
    and not exists (
      select 1 from public.recurring_bill_occurrences occurrence
      join public.recurring_bill_plans plan on plan.id = occurrence.bill_id
      where plan.household_id = entry.household_id and entry.id = any(occurrence.ignored_payment_ids)
    );
$$;

create function mintea_bank.restore_transaction_value(
  p_transaction_id uuid, p_expected_updated_at timestamptz, p_expected_observation_revision uuid, p_field text
)
returns table (transaction jsonb, context jsonb)
language plpgsql set search_path = '' as $$
declare
  scope record;
  candidate record;
  saved public.transactions%rowtype;
  stale constant text := format('The saved activity or bank %s changed. Review the bank %s again.', p_field, p_field);
begin
  select * into scope from public.lock_ledger_bulk_scope();
  select * into candidate from mintea_bank.transaction_restore_candidate(p_transaction_id, p_expected_updated_at, p_field)
  where household_id = scope.household_id;
  if not found or candidate.observation_revision is distinct from p_expected_observation_revision then
    raise exception '%', stale using errcode = '40001';
  end if;

  -- Match the sync lock order. The account lock also serializes bill evidence
  -- writers before they lock or attach the selected transaction.
  perform 1 from public.plaid_items item where item.id = candidate.item_id for update;
  perform 1 from public.accounts account where account.id = candidate.account_id for update;
  perform 1 from public.transactions entry where entry.id = candidate.transaction_id for update;

  select * into candidate from mintea_bank.transaction_restore_candidate(p_transaction_id, p_expected_updated_at, p_field)
  where household_id = scope.household_id;
  if not found or candidate.observation_revision is distinct from p_expected_observation_revision then
    raise exception '%', stale using errcode = '40001';
  end if;

  if p_field = 'date' then
    update public.transactions entry set date = candidate.bank_date, date_overridden = false
      where entry.id = candidate.transaction_id returning entry.* into strict saved;
  else
    update public.transactions entry set amount_cents = candidate.bank_amount_cents, amount_overridden = false
      where entry.id = candidate.transaction_id returning entry.* into strict saved;
  end if;
  return query select to_jsonb(saved), to_jsonb(edit) from public.transaction_editor_context(saved.id) edit;
end;
$$;

revoke all on function mintea_bank.transaction_restore_candidate(uuid, timestamptz, text),
  mintea_bank.restore_transaction_value(uuid, timestamptz, uuid, text) from public, anon, authenticated, service_role;

create or replace function public.preview_plaid_posted_date_restore(p_transaction_id uuid, p_expected_updated_at timestamptz)
returns table (
  transaction_id uuid, transaction_revision timestamptz, observation_revision uuid, saved_date date, bank_date date, observed_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select candidate.transaction_id, candidate.transaction_revision, candidate.observation_revision,
    candidate.saved_date, candidate.bank_date, candidate.observed_at
  from mintea_bank.transaction_restore_candidate(p_transaction_id, p_expected_updated_at, 'date') candidate;
$$;

create or replace function public.restore_plaid_posted_date(
  p_transaction_id uuid, p_expected_updated_at timestamptz, p_expected_observation_revision uuid
)
returns table (transaction jsonb, context jsonb)
language sql security definer set search_path = '' as $$
  select * from mintea_bank.restore_transaction_value(p_transaction_id, p_expected_updated_at, p_expected_observation_revision, 'date');
$$;

create function public.preview_plaid_amount_restore(p_transaction_id uuid, p_expected_updated_at timestamptz)
returns table (
  transaction_id uuid, transaction_revision timestamptz, observation_revision uuid,
  saved_amount_cents bigint, bank_amount_cents bigint, currency text, observed_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select candidate.transaction_id, candidate.transaction_revision, candidate.observation_revision,
    candidate.saved_amount_cents, candidate.bank_amount_cents, candidate.currency, candidate.observed_at
  from mintea_bank.transaction_restore_candidate(p_transaction_id, p_expected_updated_at, 'amount') candidate;
$$;

create function public.restore_plaid_amount(
  p_transaction_id uuid, p_expected_updated_at timestamptz, p_expected_observation_revision uuid
)
returns table (transaction jsonb, context jsonb)
language sql security definer set search_path = '' as $$
  select * from mintea_bank.restore_transaction_value(p_transaction_id, p_expected_updated_at, p_expected_observation_revision, 'amount');
$$;

drop function mintea_bank.posted_date_restore_candidate(uuid, timestamptz);

revoke all on function public.preview_plaid_amount_restore(uuid, timestamptz),
  public.restore_plaid_amount(uuid, timestamptz, uuid) from public, anon, authenticated, service_role;
grant execute on function public.preview_plaid_amount_restore(uuid, timestamptz),
  public.restore_plaid_amount(uuid, timestamptz, uuid) to authenticated;
notify pgrst, 'reload schema';
