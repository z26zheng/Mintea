-- Review and change account visibility as the account owner. Dependent rows
-- inherit access through existing RLS; these functions never copy or move data.
create function public.family_visibility_audience(p_household_id uuid, p_reader_id uuid)
returns table (other_members integer, audience_key text)
language sql
stable
set search_path = ''
as $$
  select count(*)::integer, coalesce(string_agg(member.user_id::text, ',' order by member.user_id), '')
  from public.household_members member
  where member.household_id = p_household_id and member.user_id <> p_reader_id;
$$;

create function public.preview_family_account_visibility(p_household_id uuid, p_account_ids uuid[])
returns table (
  account_id uuid, name text, institution_name text, mask text, account_type public.account_type, subtype text,
  currency text, balance_cents bigint, is_asset boolean, is_hidden boolean, visibility text, updated_at timestamptz,
  other_members integer, audience_key text, posted_count bigint, pending_count bigint, hidden_count bigint,
  split_count bigint, balance_count bigint, rule_count bigint, holding_count bigint, has_property boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  reader uuid := (select auth.uid());
begin
  if reader is null or not coalesce(public.financial_mfa_authorized(), false) or not exists (
    select 1 from public.profiles profile
    join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = reader and profile.household_id = p_household_id
  ) then
    raise exception 'Your current family access could not be verified.' using errcode = '42501';
  end if;

  if coalesce(cardinality(p_account_ids), 0) = 0 or cardinality(p_account_ids) <> (
    select count(distinct requested.id) from unnest(p_account_ids) requested(id)
  ) then
    raise exception 'Choose one or more distinct accounts.' using errcode = '22023';
  end if;

  if cardinality(p_account_ids) <> (
    select count(*) from public.accounts account
    where account.id = any(p_account_ids) and account.household_id = p_household_id and account.owner_user_id = reader
      and account.deleted_at is null and account.merged_into_account_id is null
  ) then
    raise exception 'One or more chosen accounts are unavailable.' using errcode = '42501';
  end if;

  return query
    select account.id, account.name, connection.institution_name, account.mask, account.type, account.subtype,
      account.currency::text, account.current_balance_cents, account.is_asset, account.is_hidden, account.visibility, account.updated_at,
      audience.other_members, audience.audience_key,
      ledger.posted_count, ledger.pending_count, ledger.hidden_count, ledger.split_count,
      (select count(*) from public.account_balances balance
        where balance.account_id = account.id and balance.household_id = p_household_id),
      (select count(*) from public.transaction_rules rule
        where rule.account_id = account.id and rule.household_id = p_household_id),
      (select count(*) from public.investment_holdings holding where holding.account_id = account.id),
      exists (select 1 from public.property_details property where property.account_id = account.id and property.household_id = p_household_id)
    from public.accounts account
    cross join public.family_visibility_audience(p_household_id, reader) audience
    left join public.plaid_items connection on connection.id = account.plaid_item_id
      and connection.household_id = p_household_id and connection.owner_user_id = reader
    cross join lateral (
      select count(*) filter (where entry.parent_id is null and not entry.is_hidden and not entry.is_pending) as posted_count,
        count(*) filter (where entry.parent_id is null and not entry.is_hidden and entry.is_pending) as pending_count,
        count(*) filter (where entry.parent_id is null and entry.is_hidden) as hidden_count,
        count(*) filter (where entry.parent_id is not null) as split_count
      from public.transactions entry
      where entry.account_id = account.id and entry.household_id = p_household_id and entry.deleted_at is null
    ) ledger
    where account.id = any(p_account_ids) and account.household_id = p_household_id and account.owner_user_id = reader
      and account.deleted_at is null and account.merged_into_account_id is null
    order by account.display_order, account.name, account.id;
end;
$$;

create function public.apply_family_account_visibility(p_household_id uuid, p_audience_key text, p_changes jsonb)
returns table (account_id uuid, visibility text, updated_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  reader uuid := (select auth.uid());
  family uuid;
  requested integer;
  changed integer;
  audience text;
begin
  if reader is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Your current family access could not be verified.' using errcode = '42501';
  end if;

  if jsonb_typeof(p_changes) is distinct from 'array' then
    raise exception 'Choose one or more distinct visibility changes.' using errcode = '22023';
  end if;
  requested := jsonb_array_length(p_changes);
  if requested = 0 or requested <> (
    select count(distinct item.account_id)
    from jsonb_to_recordset(p_changes) item(account_id uuid, expected_visibility text, visibility text, expected_updated_at timestamptz)
    where item.expected_visibility in ('private', 'family') and item.visibility in ('private', 'family')
      and item.expected_visibility <> item.visibility and item.expected_updated_at is not null
  ) then
    raise exception 'Choose one or more distinct visibility changes.' using errcode = '22023';
  end if;

  select profile.household_id into family from public.profiles profile where profile.id = reader for share;
  if family is distinct from p_household_id or family is null then
    raise exception 'Your current family access could not be verified.' using errcode = '42501';
  end if;

  -- Invite acceptance and prepared deletion already lock this household. This
  -- lock serializes audience edits and remains compatible with the account
  -- trigger's key-share lock, including direct updates on other accounts.
  perform 1 from public.households household where household.id = family for no key update;
  if not found or not exists (
    select 1 from public.household_members member where member.household_id = family and member.user_id = reader
  ) then
    raise exception 'Your current family access could not be verified.' using errcode = '42501';
  end if;

  select scope.audience_key into audience from public.family_visibility_audience(family, reader) scope;
  if audience is distinct from p_audience_key then
    raise exception 'Family membership changed. Review the account changes again.' using errcode = '40001';
  end if;

  perform 1 from public.accounts account
  join jsonb_to_recordset(p_changes) item(account_id uuid) on item.account_id = account.id
  where account.household_id = family and account.owner_user_id = reader
    and account.deleted_at is null and account.merged_into_account_id is null
  order by account.id for update of account;

  return query
  update public.accounts account set visibility = item.visibility
    from jsonb_to_recordset(p_changes) item(account_id uuid, expected_visibility text, visibility text, expected_updated_at timestamptz)
    where account.id = item.account_id and account.household_id = family and account.owner_user_id = reader
      and account.deleted_at is null and account.merged_into_account_id is null
      and account.visibility = item.expected_visibility and account.updated_at = item.expected_updated_at
    returning account.id, account.visibility, account.updated_at;
  get diagnostics changed = row_count;
  if changed <> requested then
    raise exception 'An account changed or is unavailable. Review the account changes again.' using errcode = '40001';
  end if;
end;
$$;

revoke all on function public.family_visibility_audience(uuid, uuid),
  public.preview_family_account_visibility(uuid, uuid[]), public.apply_family_account_visibility(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.preview_family_account_visibility(uuid, uuid[]),
  public.apply_family_account_visibility(uuid, text, jsonb) to authenticated;
