-- The old editor requests history application with an unversioned rule
-- upsert. It can still create a future rule, but cannot overwrite or enable a
-- rule another session may have changed since the old editor opened.
create or replace function public.save_transaction_rule(
  p_transaction_id uuid, p_merchant_id uuid, p_category_id uuid, p_apply_to_existing boolean default false
)
returns table (rule_id uuid, matched_transaction_count bigint, updated_transaction_count bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  account public.accounts%rowtype;
  existing_rule public.transaction_rules%rowtype;
  preview record;
  merchant_name text;
  category_name text;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if p_merchant_id is null and p_category_id is null then
    raise exception 'Choose a merchant or category before creating a rule' using errcode = '22023';
  end if;

  select candidate.* into account
  from public.accounts candidate
  join public.transactions source on source.account_id = candidate.id
    and source.household_id = candidate.household_id
  where source.id = p_transaction_id and candidate.deleted_at is null
    and not candidate.is_hidden and candidate.merged_into_account_id is null
    and candidate.household_id in (select public.current_household_ids())
    and (candidate.visibility = 'family' or candidate.owner_user_id = auth.uid())
  for update of candidate;

  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  perform 1 from public.transactions source
  where source.id = p_transaction_id and source.account_id = account.id
    and source.household_id = account.household_id and source.deleted_at is null
    and not source.is_hidden and not source.is_pending and not source.has_splits
    and source.parent_id is null and source.transfer_pair_id is null
    and public.transaction_rule_allowed_category(source.category_id)
    and coalesce(source.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
  for update;
  if not found then
    raise exception 'Choose a posted transaction eligible for rules.' using errcode = '22023';
  end if;

  select * into preview from public.transaction_rule_preview(p_transaction_id);

  if p_merchant_id is not null then
    select merchant.name into merchant_name from public.merchants merchant
    where merchant.id = p_merchant_id and merchant.account_id = account.id;
    if not found then
      raise exception 'Merchant is unavailable on this account' using errcode = '22023';
    end if;
  end if;
  if p_category_id is not null then
    select category.name into category_name from public.categories category
    where category.id = p_category_id and category.household_id = account.household_id;
    if not found then
      raise exception 'Category does not belong to this household' using errcode = '22023';
    end if;
  end if;

  if p_apply_to_existing is true and preview.existing_rule_id is not null then
    select rule.* into existing_rule from public.transaction_rules rule
    where rule.id = preview.existing_rule_id for update;
    if found then
      if existing_rule.enabled and existing_rule.merchant_id is not distinct from p_merchant_id
        and existing_rule.category_id is not distinct from p_category_id then
        return query select existing_rule.id, preview.matched_transaction_count, 0::bigint;
        return;
      end if;
      raise exception 'Update or reopen Mintea to change this existing rule.' using errcode = '40001';
    end if;
  end if;

  insert into public.transaction_rules (
    household_id, account_id, name, match_description, match_description_normalized, merchant_id, category_id, enabled
  ) values (
    account.household_id, account.id, concat_ws(' and ', 'Merchant: ' || merchant_name, 'Category: ' || category_name),
    preview.match_description, '', p_merchant_id, p_category_id, true
  )
  on conflict (account_id, match_description_normalized) do update set
    name = excluded.name, match_description = excluded.match_description,
    merchant_id = excluded.merchant_id, category_id = excluded.category_id, enabled = true
  returning id into rule_id;
  matched_transaction_count := preview.matched_transaction_count;
  updated_transaction_count := 0;
  return next;
end;
$$;

-- A direct write does not carry a required revision. Use the reviewed action
-- for both toggling and deleting rules, including on shared accounts.
create function public.reject_direct_transaction_rule_write()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = 'authenticated' then
    raise exception 'Update or reopen Mintea to change this rule.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.reject_direct_transaction_rule_write() from public, anon, authenticated;
create trigger transaction_rules_reject_direct_write before update or delete on public.transaction_rules
for each row execute function public.reject_direct_transaction_rule_write();

create function public.apply_reviewed_transaction_rule_action(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_action text
)
returns setof public.transaction_rules
language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if p_expected_updated_at is null or p_action is null or p_action not in ('enable', 'disable', 'delete') then
    raise exception 'Review the rule before changing it.' using errcode = '22023';
  end if;

  perform 1 from public.accounts account join public.transaction_rules rule
    on rule.account_id = account.id and rule.household_id = account.household_id
  where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids())
    and account.merged_into_account_id is null and not account.is_hidden
  for update of account;
  if found then
    select rule.* into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id in (select public.current_visible_account_ids()) for update;
  end if;
  if selected.id is null or selected.updated_at is distinct from p_expected_updated_at then
    raise exception 'The rule changed or is unavailable. Refresh it before continuing.' using errcode = '40001';
  end if;

  if p_action = 'delete' then
    return query delete from public.transaction_rules rule where rule.id = selected.id returning rule.*;
  else
    return query update public.transaction_rules rule set enabled = (p_action = 'enable')
      where rule.id = selected.id returning rule.*;
  end if;
end;
$$;
revoke all on function public.apply_reviewed_transaction_rule_action(uuid, timestamptz, text) from public, anon;
grant execute on function public.apply_reviewed_transaction_rule_action(uuid, timestamptz, text) to authenticated;

notify pgrst, 'reload schema';
