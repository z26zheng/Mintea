-- Keep only the latest eligible correction per transaction. A changed row
-- revision invalidates the evidence. The ledger remains the source of labels.
create table public.transaction_category_corrections (
  transaction_id uuid primary key references public.transactions(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  revision timestamptz not null
);

create index transaction_category_corrections_lookup
  on public.transaction_category_corrections(user_id, account_id, revision desc);
alter table public.transaction_category_corrections enable row level security;
revoke all on public.transaction_category_corrections from public, anon, authenticated;
create policy financial_mfa_gate on public.transaction_category_corrections
  as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized()))
  with check ((select public.financial_mfa_authorized()));

create function public.is_category_suggestion_purchase(p_entry public.transactions)
returns boolean language sql stable set search_path = '' as $$
  select p_entry.plaid_transaction_id is not null and p_entry.amount_cents < 0
    and p_entry.deleted_at is null and not p_entry.is_pending and not p_entry.is_hidden
    and p_entry.parent_id is null and not p_entry.has_splits and p_entry.transfer_pair_id is null
    and coalesce(p_entry.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS')
    and public.normalize_transaction_match(p_entry.original_description) ~ '[[:alpha:]]'
    and public.transaction_rule_allowed_category(p_entry.category_id)
    and exists (select 1 from public.merchants m where m.id = p_entry.merchant_id
      and m.account_id = p_entry.account_id and m.household_id = p_entry.household_id);
$$;

create function public.transaction_category_suggestion(p_transaction_id uuid, p_expected_updated_at timestamptz)
returns table (category_id uuid, correction_count integer)
language sql stable security definer set search_path = '' as $$
  with candidate as (
    select t.*, public.normalize_transaction_match(t.original_description) as bank_match
    from public.transactions t
    join public.accounts a on a.id = t.account_id and a.household_id = t.household_id
    where t.id = p_transaction_id and t.updated_at = p_expected_updated_at
      and (select public.financial_mfa_authorized())
      and a.owner_user_id = (select auth.uid()) and a.visibility = 'private' and not a.is_hidden
      and a.merged_into_account_id is null and a.id in (select public.current_visible_account_ids())
      and not exists (select 1 from public.account_deletion_requests request where request.user_id = a.owner_user_id)
      and not t.category_overridden and (t.needs_review or t.category_id is null)
      and t.date between current_date - 120 and current_date
      and public.is_category_suggestion_purchase(t)
      and not exists (select 1 from public.transaction_rules r where r.account_id = a.id
        and r.household_id = t.household_id and r.category_id is not null
        and public.transaction_rule_matches(r, t.original_description, t.amount_cents, t.currency))
  ), consensus as (
    select (array_agg(distinct t.category_id))[1] as category_id, count(*)::integer as correction_count
    from candidate c
    join public.transaction_category_corrections correction
      on correction.user_id = (select auth.uid()) and correction.account_id = c.account_id
      and correction.revision >= statement_timestamp() - interval '120 days'
    join public.transactions t on t.id = correction.transaction_id and t.updated_at = correction.revision
      and t.household_id = c.household_id and t.account_id = c.account_id
      and t.merchant_id = c.merchant_id and t.currency = c.currency and t.id <> c.id
    where t.category_overridden and t.date between current_date - 120 and current_date
      and public.normalize_transaction_match(t.original_description) = c.bank_match
      and public.is_category_suggestion_purchase(t)
    having count(distinct t.date) >= 3 and count(t.category_id) = count(*) and count(distinct t.category_id) = 1
      and bool_or(t.date >= current_date - 45 and correction.revision >= statement_timestamp() - interval '45 days')
  )
  select c.category_id, c.correction_count from consensus c
  join public.categories category on category.id = c.category_id
  join public.category_groups g on g.id = category.group_id and g.household_id = category.household_id
  join candidate target on target.household_id = category.household_id
  where g.type = 'expense' and c.category_id is distinct from target.category_id;
$$;

revoke all on function public.is_category_suggestion_purchase(public.transactions) from public, anon, authenticated;
revoke all on function public.transaction_category_suggestion(uuid, timestamptz) from public, anon;
grant execute on function public.transaction_category_suggestion(uuid, timestamptz) to authenticated;

-- Retain the existing editor signature and all of its atomic edit semantics.
-- The new marker is consumed here and never reaches the underlying writer.
alter function public.save_transaction_edit(uuid, timestamptz, jsonb, uuid[], timestamptz, boolean)
  rename to save_transaction_edit_internal;
revoke all on function public.save_transaction_edit_internal(uuid, timestamptz, jsonb, uuid[], timestamptz, boolean)
  from public, anon, authenticated;

create function public.save_transaction_edit(
  p_transaction_id uuid, p_expected_updated_at timestamptz, p_patch jsonb,
  p_expected_tag_ids uuid[] default null, p_expected_counterpart_updated_at timestamptz default null,
  p_allow_unlink boolean default false
)
returns table (transaction jsonb, context jsonb)
language plpgsql security definer set search_path = '' as $$
declare
  chosen_suggestion boolean := jsonb_typeof(p_patch) = 'object' and p_patch ? 'category_suggestion_count';
  source public.transactions%rowtype;
  saved public.transactions%rowtype;
  edited record;
  scoped_account uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if chosen_suggestion and (jsonb_typeof(p_patch->'category_suggestion_count') is distinct from 'number'
    or jsonb_typeof(p_patch->'category_id') is distinct from 'string'
    or p_patch ?| array['category_overridden','date','amount_cents','merchant_id','merchant_name','is_hidden','rule']) then
    raise exception 'Choose the category again after changing the transaction details.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_patch) = 'object' and p_patch ? 'category_id' then
    -- Match the original save and serialise evidence edits and suggestions by account.
    select a.id into scoped_account from public.transactions t
    join public.accounts a on a.id = t.account_id and a.household_id = t.household_id
    where t.id = p_transaction_id and a.owner_user_id = auth.uid() and a.visibility = 'private'
      and not a.is_hidden and a.merged_into_account_id is null
      and t.updated_at = p_expected_updated_at and a.id in (select public.current_visible_account_ids())
      and t.transfer_pair_id is null and public.is_category_suggestion_purchase(t)
    for update of a;
    select t.* into source from public.transactions t where t.id = p_transaction_id and t.account_id = scoped_account
      and t.updated_at = p_expected_updated_at and public.is_category_suggestion_purchase(t);

    if scoped_account is not null and source.id is null then
      raise exception 'This transaction changed while you were editing. Reload it before saving.' using errcode = '40001';
    end if;
    if chosen_suggestion and (source.id is null or not exists (
      select 1 from public.transaction_category_suggestion(p_transaction_id, p_expected_updated_at) suggestion
      where suggestion.category_id::text = p_patch->>'category_id'
        and to_jsonb(suggestion.correction_count) = p_patch->'category_suggestion_count'
    )) then
      raise exception 'The category suggestion changed. Reload the transaction to review it again.' using errcode = '40001';
    end if;
  end if;

  select * into edited from public.save_transaction_edit_internal(p_transaction_id, p_expected_updated_at,
    case when chosen_suggestion then p_patch - 'category_suggestion_count' else p_patch end,
    p_expected_tag_ids, p_expected_counterpart_updated_at, p_allow_unlink);

  -- An undo, a rule edit, or accepting a suggestion is not new evidence.
  if source.id is not null and not chosen_suggestion and not (p_patch ?| array['category_overridden','rule']) then
    select t.* into saved from public.transactions t where t.id = source.id and t.account_id = source.account_id
      and t.household_id = source.household_id and public.is_category_suggestion_purchase(t);
    if saved.id is not null and saved.category_overridden and saved.category_id is distinct from source.category_id then
      insert into public.transaction_category_corrections(transaction_id, account_id, user_id, revision)
      values (saved.id, saved.account_id, auth.uid(), saved.updated_at)
      on conflict (transaction_id) do update
        set account_id = excluded.account_id, user_id = excluded.user_id, revision = excluded.revision;
    end if;
  end if;

  return query select edited.transaction, edited.context;
end;
$$;

revoke all on function public.save_transaction_edit(uuid, timestamptz, jsonb, uuid[], timestamptz, boolean) from public, anon;
grant execute on function public.save_transaction_edit(uuid, timestamptz, jsonb, uuid[], timestamptz, boolean) to authenticated;
