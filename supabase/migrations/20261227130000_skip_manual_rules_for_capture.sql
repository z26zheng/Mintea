-- Store the rule choice with the private receipt. Keep the original payload
-- hash so existing recordings and clients can still replay exactly.
alter table public.manual_transaction_requests add column skip_saved_rules boolean not null default false;

drop function public.capture_manual_transaction(uuid, text, text, uuid, text, date, bigint, text, text, uuid, uuid[], uuid, text, text);

create function public.capture_manual_transaction(
  p_household_id uuid,
  p_request_id text,
  p_kind text,
  p_account_id uuid,
  p_currency text,
  p_date date,
  p_amount_cents bigint,
  p_description text,
  p_notes text default null,
  p_category_id uuid default null,
  p_tag_ids uuid[] default '{}',
  p_transfer_account_id uuid default null,
  p_expected_account_visibility text default 'unreviewed',
  p_expected_transfer_visibility text default 'unreviewed',
  p_skip_saved_rules boolean default false
)
returns table (transaction_id uuid, counterpart_id uuid)
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  caller_id uuid := auth.uid();
  source_account public.accounts%rowtype;
  destination_account public.accounts%rowtype;
  receipt public.manual_transaction_requests%rowtype;
  primary_id uuid;
  secondary_id uuid;
  tag_ids uuid[];
  category_id_to_record uuid := p_category_id;
  description_to_record text := nullif(btrim(coalesce(p_description, '')), '');
  notes_to_record text := nullif(btrim(coalesce(p_notes, '')), '');
  request_hash bytea;
begin
  if caller_id is null or p_household_id is null then
    raise exception 'Your household could not be verified' using errcode = '42501';
  end if;

  perform 1
    from public.profiles profile
    join public.household_members member
      on member.user_id = profile.id and member.household_id = profile.household_id
   where profile.id = caller_id and profile.household_id = p_household_id
     and (not p_skip_saved_rules or member.role in ('owner', 'member'))
   for share of profile for key share of member;
  if not found then
    raise exception 'Your household could not be verified' using errcode = '42501';
  end if;

  if p_request_id is null or p_request_id !~ '^[A-Za-z0-9-]{16,96}$'
     or p_kind is null or p_kind not in ('expense', 'income', 'transfer')
     or p_account_id is null or p_currency is null or p_skip_saved_rules is null
     or p_date is null or p_date not between date '1900-01-01' and date '9999-12-31'
     or p_amount_cents is null or p_amount_cents not between 1 and 9007199254740991
     or char_length(description_to_record) > 200 or char_length(notes_to_record) > 2000
     or coalesce(cardinality(p_tag_ids), 0) > 100 or array_position(p_tag_ids, null) is not null then
    raise exception 'Check the date, amount, and transaction details' using errcode = '22023';
  end if;

  if p_kind = 'transfer' then
    if p_transfer_account_id is null or p_transfer_account_id = p_account_id or p_category_id is not null then
      raise exception 'Choose two different manual accounts for the transfer' using errcode = '22023';
    end if;
    description_to_record := coalesce(description_to_record, 'Transfer');
  elsif p_transfer_account_id is not null or description_to_record is null then
    raise exception 'Enter a description for this transaction' using errcode = '22023';
  end if;

  -- Stable ordering gives concurrent captures the same request identity
  -- regardless of the order in which the user selected tags.
  select coalesce(array_agg(distinct tag order by tag), '{}'::uuid[])
    into tag_ids from unnest(coalesce(p_tag_ids, '{}'::uuid[])) as chosen(tag);

  request_hash := sha256(convert_to(jsonb_build_object(
    'kind', p_kind, 'account_id', p_account_id, 'destination_id', p_transfer_account_id,
    'currency', p_currency, 'date', p_date, 'amount_cents', p_amount_cents,
    'description', description_to_record, 'notes', notes_to_record,
    'category_id', p_category_id, 'tag_ids', tag_ids
  )::text, 'UTF8'));

  insert into public.manual_transaction_requests (user_id, household_id, request_id, payload_hash, skip_saved_rules)
  values (caller_id, p_household_id, p_request_id, request_hash, p_skip_saved_rules)
  on conflict (user_id, household_id, request_id) do nothing
  returning * into receipt;

  if not found then
    select existing.* into receipt
      from public.manual_transaction_requests existing
     where existing.user_id = caller_id and existing.household_id = p_household_id
       and existing.request_id = p_request_id;
    if receipt.payload_hash is distinct from request_hash
        or receipt.skip_saved_rules is distinct from p_skip_saved_rules
        or not exists (
          select 1 from public.transactions t
           where t.id = receipt.transaction_id and t.deleted_at is null
             and t.account_id in (select public.current_visible_account_ids())
        )
        or (p_kind = 'transfer' and not exists (
          select 1 from public.transactions t
           where t.id = receipt.counterpart_id and t.deleted_at is null
             and t.account_id in (select public.current_visible_account_ids())
        )) then
      raise exception 'This form already recorded activity. Check Transactions before saving another entry.' using errcode = '23505';
    end if;
    return query select receipt.transaction_id, receipt.counterpart_id;
    return;
  end if;

  -- Lock both accounts in the same order, and keep their currency and
  -- visibility stable until the new ledger rows commit.
  perform 1 from public.accounts account
   where account.household_id = p_household_id and account.id in (p_account_id, p_transfer_account_id)
   order by account.id for share;

  select account.* into source_account
    from public.accounts account
   where account.id = p_account_id and account.household_id = p_household_id
     and account.deleted_at is null and not account.is_hidden and account.type <> 'real_estate'
     and (account.owner_user_id = caller_id or account.visibility = 'family');
  if not found then
    raise exception 'Choose an available account for this transaction' using errcode = 'P0002';
  end if;
  if p_currency is distinct from source_account.currency::text or not public.is_manual_account_currency(p_currency) then
    raise exception 'Choose an account with a supported currency and try again' using errcode = '22023';
  end if;

  if p_kind = 'transfer' then
    select account.* into destination_account
      from public.accounts account
     where account.id = p_transfer_account_id and account.household_id = p_household_id
       and account.owner_user_id = caller_id and account.is_manual and account.plaid_item_id is null
       and account.deleted_at is null and not account.is_hidden and account.type <> 'real_estate';
    if not found or source_account.owner_user_id <> caller_id or not source_account.is_manual
        or source_account.plaid_item_id is not null or destination_account.currency <> source_account.currency then
      raise exception 'Transfers require two available manual accounts you own in the same currency' using errcode = '22023';
    end if;

    select category.id into category_id_to_record
      from public.categories category
      join public.category_groups category_group on category_group.id = category.group_id
      and category_group.household_id = p_household_id
     where category.household_id = p_household_id and category_group.type = 'transfer'
     order by (category.system_key is not distinct from 'transfer') desc,
       category_group.display_order, category.display_order, category.id
     limit 1;
  elsif p_category_id is not null and not exists (
    select 1 from public.categories category
     where category.id = p_category_id and category.household_id = p_household_id
  ) then
    raise exception 'Choose a category from this household' using errcode = '22023';
  end if;

  -- The account locks above last until commit. Only check *new* captures.
  -- A retry of a committed request returns the authorized receipt above
  -- without writing again, even if an account has since changed audience.
  if (p_expected_account_visibility = 'unreviewed' and source_account.visibility::text <> 'private')
      or (p_kind = 'transfer' and p_expected_transfer_visibility = 'unreviewed'
          and destination_account.visibility::text <> 'private') then
    raise exception 'Update Mintea before recording an entry in a shared account.' using errcode = '22023';
  end if;
  if (p_expected_account_visibility is distinct from 'unreviewed'
        and source_account.visibility::text is distinct from p_expected_account_visibility)
      or (p_kind = 'transfer' and p_expected_transfer_visibility is distinct from 'unreviewed'
        and destination_account.visibility::text is distinct from p_expected_transfer_visibility) then
    raise exception 'Account sharing changed. Review who can see this entry before recording it.' using errcode = 'MT409';
  end if;

  if p_skip_saved_rules and (p_kind = 'transfer' or p_expected_account_visibility is distinct from 'private'
      or mintea_manual_rules.eligible_account(source_account, caller_id) is not true
      or public.transaction_rule_allowed_category(p_category_id) is not true) then
    raise exception 'You can skip saved rules only for an entry in a private manual account you own.' using errcode = '22023';
  end if;

  insert into public.transactions (
    household_id, account_id, date, amount_cents, currency, description, original_description,
    category_id, notes, needs_review
  ) values (
    p_household_id, source_account.id, p_date,
    case when p_kind = 'income' then p_amount_cents else -p_amount_cents end,
    source_account.currency, description_to_record, description_to_record, category_id_to_record,
    notes_to_record, false
  ) returning id into primary_id;

  if p_kind = 'transfer' then
    insert into public.transactions (
      household_id, account_id, date, amount_cents, currency, description, original_description,
      category_id, notes, needs_review
    ) values (
      p_household_id, destination_account.id, p_date, p_amount_cents,
      destination_account.currency, description_to_record, description_to_record,
      category_id_to_record, notes_to_record, false
    ) returning id into secondary_id;
    perform public.link_transfer_pair(primary_id, secondary_id);
    perform public.set_transaction_tags(secondary_id, tag_ids);
  end if;
  perform public.set_transaction_tags(primary_id, tag_ids);

  update public.manual_transaction_requests as request
     set transaction_id = primary_id, counterpart_id = secondary_id
   where request.user_id = caller_id and request.household_id = p_household_id
     and request.request_id = p_request_id;

  return query select primary_id, secondary_id;
end;
$$;

revoke all on function public.capture_manual_transaction(uuid, text, text, uuid, text, date, bigint, text, text, uuid, uuid[], uuid, text, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.capture_manual_transaction(uuid, text, text, uuid, text, date, bigint, text, text, uuid, uuid[], uuid, text, text, boolean)
  to authenticated;

drop trigger manual_capture_apply_opted_in_rules on public.manual_transaction_requests;
create trigger manual_capture_apply_opted_in_rules
  after update of transaction_id on public.manual_transaction_requests
  for each row when (old.transaction_id is null and new.transaction_id is not null
    and new.counterpart_id is null and not new.skip_saved_rules)
  execute function mintea_manual_rules.apply_capture();

do $release$
begin
  update mintea_deploy.backend set contract = '20261227130000', revision = null
    where singleton and contract = '20261227120000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
