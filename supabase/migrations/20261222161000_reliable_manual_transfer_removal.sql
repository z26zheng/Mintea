-- Ignoring a payment is a private matching preference, independent of the
-- activity that can settle the bill. Reject new marks for unavailable rows.
create function public.guard_bill_occurrence_ignored_payments()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  previous_ids uuid[] := '{}';
  added_ids uuid[];
  locked_count integer;
  stale constant text := 'A payment changed or is unavailable. Review the latest schedule.';
begin
  if tg_op = 'UPDATE' and new.bill_id = old.bill_id then
    previous_ids := old.ignored_payment_ids;
  end if;
  select array(
    select id from unnest(new.ignored_payment_ids) as proposed(id)
    except select id from unnest(previous_ids) as previous(id)
  ) into added_ids;
  if cardinality(added_ids) = 0 then return new; end if;

  -- The RPC already holds the plan. Direct occurrence writes also need it for
  -- the schedule revision trigger. Avoid waiting on either the plan or the
  -- ledger while holding an occurrence.
  perform 1
  from public.recurring_bill_plans plan
  join public.transactions payment on payment.id = any(added_ids)
    and payment.household_id = plan.household_id and payment.account_id = plan.account_id
    and upper(btrim(payment.currency)) = plan.currency
  where plan.id = new.bill_id and payment.amount_cents < 0 and payment.deleted_at is null
    and not payment.is_hidden and not payment.is_pending and payment.parent_id is null
    and ((plan.card_account_id is null and payment.transfer_pair_id is null)
      or (plan.card_account_id is not null and payment.amount_cents = -plan.amount_cents and exists (
        select 1 from public.transactions counterpart
        where counterpart.id = payment.transfer_pair_id and counterpart.transfer_pair_id = payment.id
          and counterpart.household_id = plan.household_id and counterpart.account_id = plan.card_account_id
          and counterpart.deleted_at is null and not counterpart.is_hidden and not counterpart.is_pending
          and counterpart.parent_id is null and not payment.has_splits and not counterpart.has_splits
          and upper(btrim(counterpart.currency)) = plan.currency and counterpart.amount_cents = plan.amount_cents
      )))
  order by payment.id for no key update of plan nowait for share of payment nowait;
  get diagnostics locked_count = row_count;
  if locked_count <> cardinality(added_ids) then raise exception '%', stale using errcode = '40001'; end if;
  return new;
exception when lock_not_available then
  raise exception '%', stale using errcode = '40001';
end;
$$;

create trigger bill_occurrence_ignored_payments_available
before insert or update of ignored_payment_ids, bill_id on public.recurring_bill_occurrences
for each row execute function public.guard_bill_occurrence_ignored_payments();
revoke all on function public.guard_bill_occurrence_ignored_payments() from public, anon, authenticated, service_role;

-- Manual investment ledgers use the same capture receipt and transaction
-- pair as other manual accounts. Holdings and cash-flow journals are separate.
create or replace function public.manual_transfer_removal_account(p_account public.accounts, p_owner uuid, p_household uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_account.owner_user_id = p_owner and p_account.household_id = p_household
    and p_account.is_manual and p_account.type <> 'real_estate'
    and p_account.plaid_item_id is null and p_account.plaid_account_id is null
    and not p_account.is_hidden and p_account.deleted_at is null
    and p_account.merged_into_account_id is null and p_account.merged_at is null
    and public.is_manual_account_currency(p_account.currency);
$$;

create or replace function public.preview_manual_transfer_removal(p_id uuid)
returns table (
  source_id uuid, source_revision timestamptz, source_account_id uuid, source_account_revision timestamptz,
  destination_id uuid, destination_revision timestamptz, destination_account_id uuid, destination_account_revision timestamptz,
  review_revision text, blocked_reason text
)
language sql stable security definer set search_path = '' as $$
  select outgoing.id, outgoing.updated_at, source.id, source.updated_at,
    incoming.id, incoming.updated_at, destination.id, destination.updated_at,
    jsonb_build_array(reader.membership_token, outgoing.id, incoming.id, source.id, destination.id,
      extract(epoch from outgoing.updated_at), extract(epoch from incoming.updated_at),
      extract(epoch from source.updated_at), extract(epoch from destination.updated_at))::text,
    case
      when exists (select 1 from public.transaction_receipts receipt where receipt.transaction_id in (outgoing.id, incoming.id))
        then 'receipt'
      when exists (select 1 from public.family_transaction_attributions entry where entry.transaction_id in (outgoing.id, incoming.id))
        or exists (select 1 from public.family_transaction_review_assignments entry where entry.transaction_id in (outgoing.id, incoming.id))
        or exists (select 1 from public.savings_goal_transfer_receipts receipt
          where receipt.incoming_id in (outgoing.id, incoming.id) or receipt.outgoing_id in (outgoing.id, incoming.id))
        or exists (select 1 from public.recurring_bill_plans plan where plan.household_id = reader.household_id
          and (plan.source_payment_id in (outgoing.id, incoming.id) or plan.evidence_ids && array[outgoing.id, incoming.id]))
        then 'linked-activity'
    end
  from public.manual_account_recovery_principal() reader
  join public.manual_transaction_requests capture on capture.user_id = reader.owner_id and capture.household_id = reader.household_id
  join public.transactions outgoing on outgoing.id = capture.transaction_id and outgoing.household_id = reader.household_id
  join public.transactions incoming on incoming.id = capture.counterpart_id and incoming.household_id = reader.household_id
  join public.accounts source on source.id = outgoing.account_id
  join public.accounts destination on destination.id = incoming.account_id
  where p_id in (outgoing.id, incoming.id) and capture.transfer_removed_at is null
    and outgoing.transfer_pair_id = incoming.id and incoming.transfer_pair_id = outgoing.id
    and outgoing.account_id <> incoming.account_id and outgoing.date = incoming.date
    and incoming.amount_cents between 1 and 9007199254740991 and outgoing.amount_cents = -incoming.amount_cents
    and outgoing.currency = incoming.currency and outgoing.currency = source.currency and incoming.currency = destination.currency
    and public.manual_transfer_removal_account(source, reader.owner_id, reader.household_id)
    and public.manual_transfer_removal_account(destination, reader.owner_id, reader.household_id)
    and not exists (
      select 1 from public.transactions entry where entry.id in (outgoing.id, incoming.id)
        and (entry.deleted_at is not null or entry.is_pending or entry.is_hidden or entry.parent_id is not null
          or entry.has_splits or entry.plaid_split_adjustment or entry.plaid_transaction_id is not null
          or entry.plaid_pending_removed_at is not null or entry.plaid_removed_at is not null
          or entry.plaid_activity_review_id is not null or entry.authorized_date is not null)
    )
    and not exists (
      select 1 from public.transactions child where child.parent_id in (outgoing.id, incoming.id) and child.deleted_at is null
    );
$$;

create or replace function public.remove_reviewed_manual_transfer(p_id uuid, p_review_revision text, p_request_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  scope record;
  reader record;
  capture public.manual_transaction_requests%rowtype;
  review record;
  legs uuid[];
  decision jsonb;
  removed timestamptz;
  locked_count integer;
  stale constant text := 'This transfer changed or is unavailable. Review it again before removing it.';
begin
  if p_id is null or nullif(p_review_revision, '') is null or p_request_id is null then
    raise exception 'Review both transfer entries before removing them.' using errcode = '22023';
  end if;
  select * into scope from public.lock_ledger_bulk_scope();
  select * into reader from public.manual_account_recovery_principal()
    where household_id = scope.household_id and membership_token = scope.membership_token;
  if not found then raise exception 'Your transaction access could not be verified.' using errcode = '42501'; end if;

  select request.* into capture from public.manual_transaction_requests request
    where request.user_id = reader.owner_id and request.household_id = reader.household_id
      and request.transaction_id is not null and request.counterpart_id is not null
      and p_id in (request.transaction_id, request.counterpart_id);
  if not found then raise exception '%', stale using errcode = '40001'; end if;
  legs := array[capture.transaction_id, capture.counterpart_id];
  decision := jsonb_build_object('membership_token', reader.membership_token, 'id', p_id,
    'review_revision', p_review_revision, 'request_id', p_request_id);

  -- Confirm a completed request before checking whether either account is
  -- eligible for a new removal. A later account edit cannot undo the receipt.
  if capture.transfer_removed_at is not null then
    if capture.transfer_removal_review = decision and
      (select count(*) from public.transactions entry where entry.id = any(legs)
        and entry.household_id = reader.household_id and entry.deleted_at = capture.transfer_removed_at
        and entry.is_hidden and entry.transfer_pair_id is null) = 2 then
      return;
    end if;
    raise exception '%', stale using errcode = '40001';
  end if;

  -- Capture, transaction edits and attachment/evidence writers coordinate on
  -- accounts before ledger rows. Recheck every dependency under those locks.
  perform 1 from public.accounts account
    where account.id in (select entry.account_id from public.transactions entry
      where entry.id = any(legs) and entry.household_id = reader.household_id)
      and public.manual_transfer_removal_account(account, reader.owner_id, reader.household_id)
    order by account.id for update;
  get diagnostics locked_count = row_count;
  if locked_count <> 2 then raise exception '%', stale using errcode = '40001'; end if;
  perform 1 from public.transactions entry where entry.id = any(legs)
    and entry.household_id = reader.household_id
    order by entry.id for update;
  get diagnostics locked_count = row_count;
  if locked_count <> 2 then raise exception '%', stale using errcode = '40001'; end if;

  if exists (select 1 from public.manual_transaction_requests request
      where request.user_id = reader.owner_id and request.household_id = reader.household_id
        and request.transfer_removal_review is not null and request.transfer_removal_review ->> 'request_id' = p_request_id::text) then
    raise exception 'This removal request already belongs to another transfer.' using errcode = '40001';
  end if;

  select * into review from public.preview_manual_transfer_removal(p_id);
  if not found or review.review_revision is distinct from p_review_revision then
    raise exception '%', stale using errcode = '40001';
  end if;
  if review.blocked_reason = 'receipt' then
    raise exception 'A transfer entry has a receipt. Remove the attachment before removing the transfer.' using errcode = '40001';
  elsif review.blocked_reason is not null then
    raise exception 'This transfer is used by other activity. Review that link before removing the transfer.' using errcode = '40001';
  end if;

  removed := clock_timestamp();
  update public.transactions entry set deleted_at = removed, is_hidden = true, transfer_pair_id = null
    where entry.id = any(legs) and entry.household_id = reader.household_id and entry.deleted_at is null;
  get diagnostics locked_count = row_count;
  if locked_count <> 2 then raise exception '%', stale using errcode = '40001'; end if;

  update public.manual_transaction_requests request
    set transfer_removal_review = decision, transfer_removed_at = removed
    where (request.user_id, request.household_id, request.request_id) = (capture.user_id, capture.household_id, capture.request_id);
end;
$$;

do $release$
declare
  rpc text;
begin
  foreach rpc in array array['public.preview_manual_transfer_removal(uuid)', 'public.remove_reviewed_manual_transfer(uuid,text,uuid)'] loop
    if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify manual transfer removal permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261222161000', revision = null
    where singleton and contract = '20261222160000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
