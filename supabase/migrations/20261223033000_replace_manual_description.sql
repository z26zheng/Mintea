-- Preserve the original capture fingerprint and IDs. A replacement receipt
-- remembers the latest request and resulting revision without storing its text.
alter table public.manual_transaction_requests
  add column last_description_request_id uuid,
  add column last_description_request_hash bytea,
  add column last_description_result_revision text;

create index manual_transaction_requests_description_primary_idx
  on public.manual_transaction_requests (household_id, transaction_id) where transaction_id is not null;
create index manual_transaction_requests_description_counterpart_idx
  on public.manual_transaction_requests (household_id, counterpart_id) where counterpart_id is not null;

create function public.can_replace_manual_description_entry(p_entry public.transactions)
returns boolean language sql stable set search_path = '' as $$
  select p_entry.deleted_at is null and not p_entry.is_pending
    and p_entry.parent_id is null and not p_entry.has_splits
    and p_entry.plaid_transaction_id is null and p_entry.authorized_date is null
    and p_entry.plaid_pending_removed_at is null and p_entry.plaid_removed_at is null
    and p_entry.plaid_activity_review_id is null and not p_entry.plaid_split_adjustment
    and not exists (select 1 from public.transactions child where child.parent_id = p_entry.id);
$$;

create function public.manual_description_review_scope(p_id uuid)
returns table (
  entry_ids uuid[], account_ids uuid[], entry_revision timestamptz, review_revision text,
  scope text, current_visibility text, counterpart_visibility text,
  capture_user_id uuid, capture_request_id text
)
language sql stable set search_path = '' as $$
  select case when other.id is null then array[entry.id] else array[entry.id, other.id] end,
    case when other_account.id is null then array[account.id] else array[account.id, other_account.id] end,
    entry.updated_at,
    encode(sha256(convert_to(jsonb_build_array(reader.household_id, reader.membership_token,
      capture.user_id, capture.request_id,
      entry.id, extract(epoch from entry.updated_at), account.id, extract(epoch from account.updated_at), account.visibility,
      other.id, extract(epoch from other.updated_at), other_account.id, extract(epoch from other_account.updated_at), other_account.visibility,
      case when account.visibility = 'family' or other_account.visibility = 'family' then (
        select jsonb_agg(jsonb_build_array(member.user_id, member.membership_token) order by member.user_id)
        from public.household_members member where member.household_id = reader.household_id
      ) end
    )::text, 'UTF8')), 'hex'),
    case when other.id is null then 'transaction' else 'transfer' end,
    case account.visibility when 'family' then 'shared' else 'private' end,
    case other_account.visibility when 'family' then 'shared' when 'private' then 'private' end,
    capture.user_id, capture.request_id
  from public.manual_account_recovery_principal() reader
  join public.transactions entry on entry.id = p_id and entry.household_id = reader.household_id
  join public.accounts account on account.id = entry.account_id and account.household_id = reader.household_id
    and account.owner_user_id = reader.owner_id and account.deleted_at is null
    and account.merged_into_account_id is null and account.merged_at is null
  join public.manual_transaction_requests capture on capture.household_id = reader.household_id
    and (capture.transaction_id = entry.id or capture.counterpart_id = entry.id)
  left join public.transactions other on other.id = entry.transfer_pair_id and other.household_id = reader.household_id
  left join public.accounts other_account on other_account.id = other.account_id and other_account.household_id = reader.household_id
  where public.can_replace_manual_description_entry(entry) and capture.transfer_removed_at is null
    and (
      -- A Family member can record ordinary activity in a shared account.
      -- The right to replace its description follows current account ownership.
      (capture.transaction_id = entry.id and capture.counterpart_id is null and entry.transfer_pair_id is null
        and not exists (select 1 from public.transactions linked where linked.transfer_pair_id = entry.id and linked.deleted_at is null))
      or
      (capture.user_id = reader.owner_id
        and ((capture.transaction_id = entry.id and capture.counterpart_id = other.id)
          or (capture.counterpart_id = entry.id and capture.transaction_id = other.id))
        and other.transfer_pair_id = entry.id and other.account_id <> entry.account_id
        and other.date = entry.date and other.currency = entry.currency
        and entry.amount_cents <> 0 and entry.amount_cents::numeric = -other.amount_cents::numeric
        and public.can_replace_manual_description_entry(other)
        and account.is_manual and account.plaid_item_id is null and account.plaid_account_id is null
        and other_account.owner_user_id = reader.owner_id
        and other_account.is_manual and other_account.plaid_item_id is null and other_account.plaid_account_id is null
        and other_account.deleted_at is null and other_account.merged_into_account_id is null and other_account.merged_at is null)
    );
$$;

create function public.preview_manual_description_replacement(p_id uuid, p_revision timestamptz)
returns table (review_revision text, scope text, current_visibility text, counterpart_visibility text)
language sql stable security definer set search_path = '' as $$
  select reviewed.review_revision, reviewed.scope, reviewed.current_visibility, reviewed.counterpart_visibility
  from public.manual_description_review_scope(p_id) reviewed where reviewed.entry_revision = p_revision;
$$;

create function public.replace_reviewed_manual_description(
  p_id uuid, p_review_revision text, p_description text, p_request_id uuid
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reader record;
  candidate record;
  reviewed record;
  capture public.manual_transaction_requests%rowtype;
  replacement text := regexp_replace(p_description, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  request_hash bytea;
  result_revision text;
  locked_count integer;
  stale constant text := 'This transaction or its sharing changed. Review the description again.';
begin
  if p_id is null or p_review_revision is null or p_review_revision !~ '^[0-9a-f]{64}$' or p_request_id is null then
    raise exception 'Review the transaction before replacing its description.' using errcode = '22023';
  end if;
  if replacement is null or char_length(replacement) not between 1 and 200 then
    raise exception 'Enter a description of 1 to 200 characters.' using errcode = '22023';
  end if;

  -- The household lock also protects against Family audience changes. Lock
  -- accounts before ledger entries, in the same order as the other editors.
  select * into reader from public.lock_ledger_bulk_scope();
  select * into candidate from public.manual_description_review_scope(p_id);
  if not found then raise exception '%', stale using errcode = '40001'; end if;

  perform 1 from public.accounts account where account.id = any(candidate.account_ids)
    and account.household_id = reader.household_id and account.owner_user_id = auth.uid()
    order by account.id for update;
  get diagnostics locked_count = row_count;
  if locked_count <> cardinality(candidate.account_ids) then raise exception '%', stale using errcode = '40001'; end if;
  perform 1 from public.transactions entry where entry.id = any(candidate.entry_ids)
    and entry.account_id = any(candidate.account_ids) and entry.household_id = reader.household_id
    order by entry.id for update;
  get diagnostics locked_count = row_count;
  if locked_count <> cardinality(candidate.entry_ids) then raise exception '%', stale using errcode = '40001'; end if;

  select * into reviewed from public.manual_description_review_scope(p_id);
  if not found or reviewed.entry_ids is distinct from candidate.entry_ids
      or reviewed.account_ids is distinct from candidate.account_ids then
    raise exception '%', stale using errcode = '40001';
  end if;

  select request.* into strict capture from public.manual_transaction_requests request
    where request.household_id = reader.household_id and request.user_id = reviewed.capture_user_id
      and request.request_id = reviewed.capture_request_id;
  request_hash := sha256(convert_to(jsonb_build_array(auth.uid(), reader.membership_token,
    p_id, p_review_revision, replacement)::text, 'UTF8'));
  if capture.last_description_request_id = p_request_id then
    if capture.last_description_request_hash = request_hash
      and capture.last_description_result_revision = reviewed.review_revision then return; end if;
    raise exception '%', stale using errcode = '40001';
  end if;
  if reviewed.review_revision <> p_review_revision then raise exception '%', stale using errcode = '40001'; end if;

  -- Advance both row revisions even when the text already matches. An older
  -- standard editor or its Undo must not be able to restore a prior label.
  update public.transactions entry set description = replacement, original_description = replacement
    where entry.id = any(reviewed.entry_ids) and entry.household_id = reader.household_id;
  select result.review_revision into strict result_revision from public.manual_description_review_scope(p_id) result;
  update public.manual_transaction_requests request set last_description_request_id = p_request_id,
    last_description_request_hash = request_hash, last_description_result_revision = result_revision
    where (request.household_id, request.user_id, request.request_id) = (capture.household_id, capture.user_id, capture.request_id);
end;
$$;

revoke all on function public.can_replace_manual_description_entry(public.transactions), public.manual_description_review_scope(uuid),
  public.preview_manual_description_replacement(uuid, timestamptz), public.replace_reviewed_manual_description(uuid, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.preview_manual_description_replacement(uuid, timestamptz),
  public.replace_reviewed_manual_description(uuid, text, text, uuid) to authenticated;

do $release$
declare rpc text;
begin
  foreach rpc in array array['public.preview_manual_description_replacement(uuid,timestamptz)',
    'public.replace_reviewed_manual_description(uuid,text,text,uuid)']
  loop
    if not has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify manual description replacement permissions for %', rpc;
    end if;
  end loop;
  foreach rpc in array array['public.can_replace_manual_description_entry(public.transactions)',
    'public.manual_description_review_scope(uuid)']
  loop
    if has_function_privilege('authenticated', rpc, 'EXECUTE') or has_function_privilege('anon', rpc, 'EXECUTE')
      or has_function_privilege('service_role', rpc, 'EXECUTE') then
      raise exception 'Could not verify private manual description helper permissions for %', rpc;
    end if;
  end loop;
  update mintea_deploy.backend set contract = '20261223033000', revision = null
    where singleton and contract = '20261223022000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
