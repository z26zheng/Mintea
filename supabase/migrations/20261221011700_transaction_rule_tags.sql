-- Tags are additive and use the same account and bank-description match as
-- merchant/category actions. Removing a tag from the catalog retires only
-- that action. An otherwise empty rule is paused.
alter table public.transaction_rules
  add column tag_id uuid references public.tags(id) on delete set null,
  drop constraint transaction_rules_has_action,
  add constraint transaction_rules_has_action check (
    not enabled or merchant_id is not null or category_id is not null or tag_id is not null
  );
create index transaction_rules_tag_idx on public.transaction_rules(tag_id) where tag_id is not null;

create function public.guard_transaction_rule_tag()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.tag_id is not null and not exists (
    select 1 from public.tags tag where tag.id = new.tag_id and tag.household_id = new.household_id
  ) then
    raise exception 'Choose a tag from this household.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and old.tag_id is not null and new.tag_id is null
    and new.category_id is null and new.merchant_id is null then
    new.enabled := false;
  end if;
  return new;
end;
$$;
create trigger transaction_rules_guard_tag
before insert or update of tag_id, household_id on public.transaction_rules
for each row execute function public.guard_transaction_rule_tag();

-- Tags the viewer explicitly removed are never re-added by automation.
-- Deleting either source row removes its private suppression record.
create table public.transaction_rule_tag_removals (
  transaction_id uuid not null references public.transactions(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  primary key (transaction_id, tag_id)
);
create index transaction_rule_tag_removals_tag_idx on public.transaction_rule_tag_removals(tag_id);
alter table public.transaction_rule_tag_removals enable row level security;
revoke all on public.transaction_rule_tag_removals from public, anon, authenticated;

create function public.remember_transaction_tag_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op in ('DELETE', 'UPDATE') then
    insert into public.transaction_rule_tag_removals(transaction_id, tag_id)
    select old.transaction_id, old.tag_id
    where exists (select 1 from public.transactions t where t.id = old.transaction_id and t.household_id = old.household_id)
      and exists (select 1 from public.tags tag where tag.id = old.tag_id and tag.household_id = old.household_id)
    on conflict do nothing;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    delete from public.transaction_rule_tag_removals
    where transaction_id = new.transaction_id and tag_id = new.tag_id;
  end if;
  return null;
end;
$$;
create trigger transaction_tags_remember_choice
after insert or delete or update of transaction_id, tag_id on public.transaction_tags
for each row execute function public.remember_transaction_tag_change();

create function public.transaction_rule_tag_needed(p_transaction_id uuid, p_tag_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_tag_id is not null
    and not exists (select 1 from public.transaction_tags t where t.transaction_id = p_transaction_id and t.tag_id = p_tag_id)
    and not exists (select 1 from public.transaction_rule_tag_removals r where r.transaction_id = p_transaction_id and r.tag_id = p_tag_id);
$$;

create function public.transaction_rule_tag_source(p_transaction_id uuid)
returns table (
  source_revision timestamptz, household_id uuid, account_name text, bank_description text, rule_id uuid
)
language sql stable security invoker set search_path = '' as $$
  select t.updated_at, account.household_id, account.name, t.original_description, rule.id
  from public.transactions t
  join public.accounts account on account.id = t.account_id and account.household_id = t.household_id
  left join public.transaction_rules rule on rule.account_id = account.id
    and rule.match_description_normalized = public.normalize_transaction_match(t.original_description)
  where t.id = p_transaction_id and t.account_id in (select public.current_visible_account_ids())
    and (select public.financial_mfa_authorized())
    and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    and t.plaid_transaction_id is not null and nullif(btrim(t.original_description), '') is not null
    and t.deleted_at is null and not t.is_hidden and not t.is_pending and t.parent_id is null
    and not t.has_splits and t.transfer_pair_id is null
    and public.transaction_rule_allowed_category(t.category_id)
    and coalesce(t.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT');
$$;

create function public.create_transaction_rule_tag(
  p_transaction_id uuid, p_source_revision timestamptz, p_tag_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  source public.transactions%rowtype;
  target_household uuid;
  rule_id uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;

  select tag.household_id into target_household
  from public.tags tag where tag.id = p_tag_id and tag.household_id in (select public.current_household_ids())
  for key share;
  if not found then raise exception 'This tag is unavailable.' using errcode = '22023'; end if;

  perform 1 from public.accounts account join public.transactions t on t.account_id = account.id
  where t.id = p_transaction_id and account.household_id = target_household
    and account.id in (select public.current_visible_account_ids())
  for update of account;
  if not found then raise exception 'This transaction is unavailable.' using errcode = 'P0002'; end if;

  select * into source from public.transactions t where t.id = p_transaction_id and t.household_id = target_household for update;
  if source.updated_at is distinct from p_source_revision or not exists (
    select 1 from public.transaction_rule_tag_source(p_transaction_id) eligible where eligible.rule_id is null
  ) then
    raise exception 'The transaction or its rule changed. Refresh before saving.' using errcode = '40001';
  end if;

  insert into public.transaction_rules (household_id, account_id, name, match_description, match_description_normalized, tag_id)
  values (source.household_id, source.account_id, 'Apply tag', source.original_description, '', p_tag_id)
  on conflict (account_id, match_description_normalized) do nothing returning id into rule_id;
  if not found then raise exception 'A rule already exists for this match.' using errcode = '40001'; end if;
  return rule_id;
end;
$$;

create function public.update_transaction_rule_tag(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_tag_id uuid
)
returns setof public.transaction_rules language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  target_account uuid;
  tag_household uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if p_tag_id is not null then
    select tag.household_id into tag_household from public.tags tag
    where tag.id = p_tag_id and tag.household_id in (select public.current_household_ids()) for key share;
    if not found then raise exception 'This tag is unavailable.' using errcode = '22023'; end if;
  end if;

  select account.id into target_account
  from public.transaction_rules rule join public.accounts account on account.id = rule.account_id
  where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids())
    and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
  for update of account;
  if not found then raise exception 'This rule is unavailable.' using errcode = 'P0002'; end if;

  select * into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id = target_account for update;
  if not found or selected.updated_at is distinct from p_expected_updated_at then
    raise exception 'This rule changed. Refresh before saving.' using errcode = '40001';
  end if;
  if p_tag_id is not null and tag_household is distinct from selected.household_id then
    raise exception 'Choose a tag from this household.' using errcode = '22023';
  end if;
  if p_tag_id is null and selected.merchant_id is null and selected.category_id is null then
    raise exception 'Choose a tag or delete this rule.' using errcode = '22023';
  end if;

  return query update public.transaction_rules rule set tag_id = p_tag_id where rule.id = selected.id returning rule.*;
end;
$$;

revoke all on function public.guard_transaction_rule_tag(), public.remember_transaction_tag_change(),
  public.transaction_rule_tag_needed(uuid, uuid) from public, anon, authenticated;
revoke all on function public.transaction_rule_tag_source(uuid), public.create_transaction_rule_tag(uuid, timestamptz, uuid),
  public.update_transaction_rule_tag(uuid, timestamptz, uuid) from public, anon;
grant execute on function public.transaction_rule_tag_source(uuid), public.create_transaction_rule_tag(uuid, timestamptz, uuid),
  public.update_transaction_rule_tag(uuid, timestamptz, uuid) to authenticated;

create or replace function public.transaction_rule_matches(
  p_rule public.transaction_rules, p_description text, p_amount_cents bigint, p_currency text
)
returns boolean language sql stable set search_path = '' as $$
  select p_rule.enabled and (p_rule.merchant_id is not null or p_rule.category_id is not null or p_rule.tag_id is not null)
    and nullif(btrim(p_description), '') is not null
    and p_rule.match_description_normalized = public.normalize_transaction_match(p_description)
    and (p_rule.match_direction = 'any' or (p_rule.match_direction = 'outflow' and p_amount_cents < 0)
      or (p_rule.match_direction = 'inflow' and p_amount_cents > 0))
    and (p_rule.match_currency is null or p_rule.match_currency = btrim(p_currency))
    and (p_rule.match_min_cents is null or abs(p_amount_cents::numeric) >= p_rule.match_min_cents)
    and (p_rule.match_max_cents is null or abs(p_amount_cents::numeric) <= p_rule.match_max_cents)
    and public.transaction_rule_allowed_category(p_rule.category_id);
$$;


create or replace function public.transaction_rule_history_candidates(p_rule public.transaction_rules)
returns setof public.transactions language sql stable set search_path = '' as $$
  select t.* from public.transactions t
  where t.account_id = p_rule.account_id and t.household_id = p_rule.household_id
    and t.deleted_at is null and t.parent_id is null and not t.has_splits
    and not t.is_hidden and not t.is_pending and t.transfer_pair_id is null
    and public.transaction_rule_allowed_category(t.category_id)
    and coalesce(t.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    and public.normalize_transaction_match(coalesce(nullif(btrim(t.original_description), ''), t.description)) = p_rule.match_description_normalized
    and public.transaction_rule_matches(p_rule, coalesce(nullif(btrim(t.original_description), ''), t.description),
      t.amount_cents, t.currency)
    and not exists (select 1 from public.manual_transaction_requests receipt
      where receipt.household_id = t.household_id and (receipt.transaction_id = t.id or receipt.counterpart_id = t.id))
    and ((p_rule.merchant_id is not null and t.merchant_id is distinct from p_rule.merchant_id
        and not (t.merchant_overridden and t.merchant_id is null))
      or (p_rule.category_id is not null and not t.category_overridden
        and t.category_id is distinct from p_rule.category_id)
      or public.transaction_rule_tag_needed(t.id, p_rule.tag_id));
$$;

create or replace function public.apply_reviewed_transaction_rule_history(p_rule_id uuid, p_review_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  reviewer uuid := auth.uid();
  reviewed public.transaction_rule_history_reviews%rowtype;
  target_account uuid;
  target_tag uuid;
  ids uuid[];
  versions jsonb;
  modified integer;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;

  select account.id into target_account from public.transaction_rules rule
    join public.accounts account on account.id = rule.account_id and account.household_id = rule.household_id
    where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids()) for update of account;
  if not found then raise exception 'Rule not found' using errcode = 'P0002'; end if;
  select rule.tag_id into target_tag from public.transaction_rules rule where rule.id = p_rule_id;
  if target_tag is not null then
    perform 1 from public.tags tag where tag.id = target_tag for key share;
  end if;
  select rule.* into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id = target_account for update;

  select review.* into reviewed from public.transaction_rule_history_reviews review
    where review.id = p_review_id and review.rule_id = p_rule_id
      and review.reviewer_id = reviewer and review.household_id = selected.household_id for update;
  if not found then raise exception 'Preview these transactions again before applying the rule.' using errcode = '40001'; end if;
  if reviewed.applied_count is not null then return reviewed.applied_count; end if;
  if selected.tag_id is distinct from target_tag or not selected.enabled or reviewed.expires_at <= clock_timestamp() or selected.updated_at is distinct from reviewed.rule_updated_at then
    raise exception 'The rule or review changed. Preview it again.' using errcode = '40001';
  end if;

  perform 1 from public.transactions t where t.id in (
    select (reviewed_item->>0)::uuid from jsonb_array_elements(reviewed.reviewed_rows) reviewed_item
  ) order by t.id for update;

  with candidate as (
    select * from public.transaction_rule_history_candidates(selected) t
      where (reviewed.from_date is null or t.date >= reviewed.from_date)
        and (reviewed.through_date is null or t.date <= reviewed.through_date)
      order by t.date desc, t.id limit 251
  )
  select coalesce(jsonb_agg(jsonb_build_array(t.id, extract(epoch from t.updated_at), public.transaction_rule_tag_needed(t.id, selected.tag_id)) order by t.id), '[]'::jsonb), array_agg(t.id)
  into versions, ids from candidate t;
  if versions is distinct from reviewed.reviewed_rows then
    raise exception 'The matching transactions changed. Preview them again.' using errcode = '40001';
  end if;

  update public.transactions t
    set merchant_id = case when t.merchant_overridden and t.merchant_id is null then null
        else coalesce(selected.merchant_id, t.merchant_id) end,
      merchant_overridden = selected.merchant_id is not null or t.merchant_overridden,
      category_id = case when not t.category_overridden then coalesce(selected.category_id, t.category_id)
        else t.category_id end
    where t.id = any(ids) and (
      (selected.merchant_id is not null and t.merchant_id is distinct from selected.merchant_id
        and not (t.merchant_overridden and t.merchant_id is null))
      or (selected.category_id is not null and not t.category_overridden and t.category_id is distinct from selected.category_id)
    );

  insert into public.transaction_tags(household_id, transaction_id, tag_id)
  select selected.household_id, target.id, selected.tag_id
  from unnest(ids) target(id)
  where public.transaction_rule_tag_needed(target.id, selected.tag_id)
  on conflict do nothing;
  modified := cardinality(ids);
  update public.transaction_rules rule
    set historical_application_count = historical_application_count + modified, last_applied_at = statement_timestamp()
    where rule.id = selected.id;
  update public.transaction_rule_history_reviews review set applied_count = modified where review.id = reviewed.id;
  return modified;
end;
$$;

create or replace function public.review_transaction_rule_history(
  p_rule_id uuid, p_from date default null, p_through date default null
)
returns table (
  review_id uuid, account_name text, matched_transaction_count integer, over_limit boolean,
  expires_at timestamptz, samples jsonb
)
language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  reviewer uuid := auth.uid();
  account_label text;
  versions jsonb;
  examples jsonb;
  count_found integer;
  valid_until timestamptz := statement_timestamp() + interval '10 minutes';
  confirmation uuid;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if (p_from is not null and not isfinite(p_from)) or (p_through is not null and not isfinite(p_through))
    or p_from > p_through then raise exception 'Choose a valid date range' using errcode = '22023'; end if;

  select rule.* into selected from public.transaction_rules rule
  where rule.id = p_rule_id and rule.enabled and rule.account_id in (select public.current_visible_account_ids());
  if not found then raise exception 'Rule not found or paused' using errcode = 'P0002'; end if;
  select account.name into account_label from public.accounts account
    where account.id = selected.account_id and account.household_id = selected.household_id;

  with matching as materialized (
    select t.*, count(*) over () as total from public.transaction_rule_history_candidates(selected) t
      where (p_from is null or t.date >= p_from) and (p_through is null or t.date <= p_through)
      order by t.date desc, t.id limit 250
  )
  select coalesce(max(t.total), 0)::integer, coalesce(jsonb_agg(jsonb_build_array(t.id, extract(epoch from t.updated_at), public.transaction_rule_tag_needed(t.id, selected.tag_id)) order by t.id), '[]'::jsonb),
    (select coalesce(jsonb_agg(jsonb_build_object(
      'id', sample.id, 'date', sample.date, 'description', sample.description,
      'amount_cents', sample.amount_cents, 'currency', sample.currency,
      'merchant_name', merchant.name, 'category_name', category.name,
      'tag_to_add', case when public.transaction_rule_tag_needed(sample.id, selected.tag_id) then tag.name end
    ) order by sample.date desc, sample.id), '[]'::jsonb)
    from (select * from matching order by date desc, id limit 5) sample
    left join public.merchants merchant on merchant.id = sample.merchant_id and merchant.household_id = sample.household_id
      and merchant.account_id = sample.account_id
    left join public.categories category on category.id = sample.category_id and category.household_id = sample.household_id
    left join public.tags tag on tag.id = selected.tag_id and tag.household_id = sample.household_id)
  into count_found, versions, examples from matching t;

  if count_found between 1 and 250 then
    insert into public.transaction_rule_history_reviews as review
      (rule_id, reviewer_id, household_id, from_date, through_date, rule_updated_at, reviewed_rows, expires_at)
    values (selected.id, reviewer, selected.household_id, p_from, p_through, selected.updated_at, versions, valid_until)
    on conflict (rule_id, reviewer_id) do update set id = gen_random_uuid(),
      from_date = excluded.from_date, through_date = excluded.through_date, rule_updated_at = excluded.rule_updated_at,
      reviewed_rows = excluded.reviewed_rows, expires_at = excluded.expires_at, applied_count = null
    returning review.id into confirmation;
  else
    delete from public.transaction_rule_history_reviews prior where prior.rule_id = selected.id and prior.reviewer_id = reviewer;
  end if;

  return query select confirmation, account_label, count_found, count_found > 250,
    case when confirmation is not null then valid_until end, examples;
end;
$$;


create or replace function public.apply_plaid_transaction_sync(
  p_item_id uuid,
  p_household_id uuid,
  p_start_cursor text,
  p_next_cursor text,
  p_started_at timestamptz,
  p_accounts jsonb,
  p_changes jsonb,
  p_removed text[]
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  target_item public.plaid_items%rowtype;
  target_account public.accounts%rowtype;
  incoming record;
  current_transaction public.transactions%rowtype;
  pending_transaction public.transactions%rowtype;
  posting_pending boolean;
  apply_rule_merchant boolean;
  apply_rule_category boolean;
  live_id uuid;
  bank_merchant_id uuid;
  cleanup_rule public.transaction_rules%rowtype;
  adjustment_cents bigint;
  pending_removed integer;
  preserve_status boolean;
begin
  applied := false;
  added := 0;
  modified := 0;
  removed := 0;
  accounts_imported := 0;

  select item.*
    into target_item
    from public.plaid_items item
   where item.id = p_item_id
     and item.household_id = p_household_id
   for update;

  if not found then
    raise exception 'The connection no longer exists' using errcode = 'MTS02';
  end if;
  if target_item.transactions_cursor is distinct from p_start_cursor then
    return next;
    return;
  end if;

  -- An Item event observed after the provider request began stays authoritative.
  preserve_status := target_item.updated_at > p_started_at and target_item.status <> 'good';
  if preserve_status and target_item.status = 'revoked' then
    raise exception 'The bank revoked access during sync' using errcode = 'MTS01';
  end if;

  with imported as (
    insert into public.accounts (
      household_id, owner_user_id, visibility, plaid_item_id, plaid_account_id,
      name, official_name, mask, type, subtype, currency, current_balance_cents,
      available_balance_cents, limit_cents, is_asset, is_manual
    )
    select
      p_household_id, target_item.owner_user_id, 'private', p_item_id, a.plaid_account_id,
      a.name, a.official_name, a.mask, a.type, a.subtype, a.currency,
      a.current_balance_cents, a.available_balance_cents, a.limit_cents, a.is_asset, false
    from jsonb_to_recordset(p_accounts) as a(
      plaid_account_id text, name text, official_name text, mask text, type public.account_type,
      subtype text, currency text, current_balance_cents bigint, available_balance_cents bigint,
      limit_cents bigint, is_asset boolean
    )
    on conflict (plaid_item_id, plaid_account_id) do nothing
    returning id, current_balance_cents
  )
  insert into public.account_balances (household_id, account_id, date, balance_cents)
  select p_household_id, imported.id, (now() at time zone household.timezone)::date,
         imported.current_balance_cents
    from imported
    join public.households household on household.id = p_household_id
  on conflict (account_id, date) do nothing;
  get diagnostics accounts_imported = row_count;

  for incoming in
    select *
      from jsonb_to_recordset(p_changes) as change(
        plaid_transaction_id text, pending_transaction_id text, plaid_account_id text,
        date date, authorized_date date, amount_cents bigint, currency text,
        original_description text, merchant_name text, merchant_logo text,
        bank_category_id uuid,
        is_pending boolean, plaid_category jsonb, operation text
      )
     order by change.is_pending desc
  loop
    select account.*
      into target_account
      from public.accounts account
     where account.plaid_item_id = p_item_id
       and account.household_id = p_household_id
       and account.plaid_account_id = incoming.plaid_account_id
     for update;

    if not found then
      raise exception 'A Plaid account could not be resolved' using errcode = 'P0002';
    end if;
    -- An account the user removed has a durable provider-id tombstone.
    if target_account.deleted_at is not null then continue; end if;

    select transaction.*
      into current_transaction
      from public.transactions transaction
     where transaction.plaid_transaction_id = incoming.plaid_transaction_id
       and transaction.account_id = target_account.id
     for update;

    if incoming.pending_transaction_id is not null and not incoming.is_pending then
      select transaction.*
        into pending_transaction
        from public.transactions transaction
       where transaction.plaid_transaction_id = incoming.pending_transaction_id
         and transaction.account_id = target_account.id
         and transaction.is_pending
       for update;
    else
      pending_transaction := null;
    end if;

    posting_pending := not incoming.is_pending and (pending_transaction.id is not null
      or coalesce(current_transaction.is_pending, false));

    -- Resolve the rule from the locked target account. Older Edge clients
    -- still send precomputed rule fields during rollout. Discard those fields.
    select rule.* into cleanup_rule
      from public.transaction_rules rule
     where rule.account_id = target_account.id
       and rule.match_description_normalized = public.normalize_transaction_match(incoming.original_description)
       and rule.household_id = target_account.household_id
       and not incoming.is_pending
       and coalesce(incoming.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
       and public.transaction_rule_allowed_category(incoming.bank_category_id)
       and (current_transaction.id is null or (
         (current_transaction.deleted_at is null or current_transaction.deleted_at = current_transaction.plaid_pending_removed_at)
         and not current_transaction.is_hidden and not current_transaction.has_splits
         and current_transaction.transfer_pair_id is null and not current_transaction.amount_overridden
         and public.transaction_rule_allowed_category(current_transaction.category_id)
       ))
       and (pending_transaction.id is null or (
         (pending_transaction.deleted_at is null or pending_transaction.deleted_at = pending_transaction.plaid_pending_removed_at)
         and not pending_transaction.is_hidden and not pending_transaction.has_splits
         and pending_transaction.transfer_pair_id is null and not pending_transaction.amount_overridden
         and public.transaction_rule_allowed_category(pending_transaction.category_id)
       ))
       and public.transaction_rule_matches(rule, incoming.original_description, incoming.amount_cents, incoming.currency);

    bank_merchant_id := cleanup_rule.merchant_id;

    if current_transaction.id is null and pending_transaction.id is not null then
      -- Keep Mintea's UUID so tags, splits, and references survive posting.
      current_transaction := pending_transaction;
    elsif current_transaction.id is not null and pending_transaction.id is not null
        and current_transaction.id <> pending_transaction.id then
      -- A prior, non-atomic sync may already have inserted the posted row.
      -- Preserve both copies' existing edits where they can coexist.
      insert into public.transaction_rule_tag_removals(transaction_id, tag_id)
      select current_transaction.id, removal.tag_id
      from public.transaction_rule_tag_removals removal
      where removal.transaction_id = pending_transaction.id and not exists (
        select 1 from public.transaction_tags tag where tag.transaction_id = current_transaction.id and tag.tag_id = removal.tag_id
      )
      on conflict do nothing;
      insert into public.transaction_tags (household_id, transaction_id, tag_id)
      select p_household_id, current_transaction.id, tag.tag_id
        from public.transaction_tags tag
       where tag.transaction_id = pending_transaction.id
         and public.transaction_rule_tag_needed(current_transaction.id, tag.tag_id)
      on conflict (transaction_id, tag_id) do nothing;

      if pending_transaction.has_splits and not current_transaction.has_splits
          and current_transaction.deleted_at is null and current_transaction.transfer_pair_id is null then
        update public.transactions child
           set parent_id = current_transaction.id, date = current_transaction.date,
               is_pending = current_transaction.is_pending, currency = current_transaction.currency
         where child.parent_id = pending_transaction.id;
      end if;

      -- When an older sync left both copies, retain explicit choices from the
      -- pending row unless the posted copy already has its own user choice.
      if pending_transaction.deleted_at is null or
          pending_transaction.deleted_at = pending_transaction.plaid_pending_removed_at then
        if not current_transaction.review_overridden and (pending_transaction.review_overridden
          or (pending_transaction.category_overridden and not current_transaction.category_overridden)) then
          current_transaction.needs_review := pending_transaction.needs_review;
          current_transaction.review_overridden := pending_transaction.review_overridden;
        end if;
        if pending_transaction.category_overridden and not current_transaction.category_overridden then
          current_transaction.category_id := pending_transaction.category_id;
          current_transaction.category_overridden := true;
        end if;
      end if;

      update public.transactions pending
         set deleted_at = coalesce(pending.deleted_at, now())
       where pending.id = pending_transaction.id;
    end if;

    if current_transaction.id is not null then
      -- Preserve an existing add from a replay. A modification and a pending
      -- row becoming posted still refresh the provider-owned fields.
      if incoming.operation = 'added' and not posting_pending
          and current_transaction.plaid_pending_removed_at is null then
        continue;
      end if;

      if posting_pending and not current_transaction.merchant_overridden
          and bank_merchant_id is null then
        bank_merchant_id := (public.resolve_account_merchant(
          p_household_id, target_account.id, incoming.merchant_name, incoming.merchant_logo
        )).id;
      end if;

      apply_rule_merchant := posting_pending and cleanup_rule.merchant_id is not null and not current_transaction.merchant_overridden;
      apply_rule_category := posting_pending and cleanup_rule.category_id is not null and current_transaction.needs_review
        and not current_transaction.category_overridden
        and (current_transaction.category_id is null or current_transaction.category_id is not distinct from incoming.bank_category_id);

      update public.transactions transaction
         set plaid_transaction_id = incoming.plaid_transaction_id,
             date = case when transaction.date_overridden then transaction.date else incoming.date end,
             amount_cents = case when transaction.amount_overridden then transaction.amount_cents else incoming.amount_cents end,
             currency = case when transaction.amount_overridden then transaction.currency else incoming.currency end,
             authorized_date = incoming.authorized_date,
             original_description = incoming.original_description,
             is_pending = incoming.is_pending,
             plaid_category = incoming.plaid_category,
             merchant_id = case
               when posting_pending and not transaction.merchant_overridden
                 then coalesce(bank_merchant_id, transaction.merchant_id)
               else transaction.merchant_id end,
             merchant_overridden = transaction.merchant_overridden or apply_rule_merchant,
             category_id = case when apply_rule_category then cleanup_rule.category_id else current_transaction.category_id end,
             category_overridden = current_transaction.category_overridden,
             notes = coalesce(transaction.notes, pending_transaction.notes),
             needs_review = transaction.currency <> incoming.currency or (
               current_transaction.needs_review and (
                 current_transaction.category_overridden or current_transaction.review_overridden
                 or not (apply_rule_merchant or apply_rule_category)
               )
             ),
             review_overridden = current_transaction.review_overridden,
             deleted_at = case
               when transaction.deleted_at = transaction.plaid_pending_removed_at then null
               else transaction.deleted_at end,
             plaid_pending_removed_at = null
       where transaction.id = current_transaction.id
       returning transaction.* into current_transaction;
      modified := modified + 1;
    else
      -- A modified row may be absent after an earlier failed sync. Current
      -- provider fields are sufficient to repair that gap as a fresh insert.
      if bank_merchant_id is null then
        bank_merchant_id := (public.resolve_account_merchant(
          p_household_id, target_account.id, incoming.merchant_name, incoming.merchant_logo
        )).id;
      end if;

      insert into public.transactions (
        household_id, account_id, plaid_transaction_id, date, authorized_date,
        amount_cents, currency, merchant_id, description, original_description,
        category_id, needs_review, is_pending, merchant_overridden, plaid_category
      ) values (
        p_household_id, target_account.id, incoming.plaid_transaction_id, incoming.date,
        incoming.authorized_date, incoming.amount_cents, incoming.currency,
        bank_merchant_id, coalesce(nullif(incoming.merchant_name, ''), incoming.original_description),
        incoming.original_description,
        coalesce(cleanup_rule.category_id, incoming.bank_category_id),
        cleanup_rule.merchant_id is null and cleanup_rule.category_id is null,
        incoming.is_pending, cleanup_rule.merchant_id is not null, incoming.plaid_category
      ) returning * into current_transaction;
      if cleanup_rule.tag_id is not null then
        insert into public.transaction_tags(household_id, transaction_id, tag_id)
        select p_household_id, current_transaction.id, tag.id from public.tags tag
        where tag.id = cleanup_rule.tag_id and tag.household_id = p_household_id
        on conflict do nothing;
      end if;
      added := added + 1;
      continue;
    end if;

    live_id := current_transaction.id;
    if posting_pending and current_transaction.deleted_at is null
      and public.transaction_rule_tag_needed(live_id, cleanup_rule.tag_id) then
      insert into public.transaction_tags(household_id, transaction_id, tag_id)
      select p_household_id, live_id, tag.id from public.tags tag
      where tag.id = cleanup_rule.tag_id and tag.household_id = p_household_id
      on conflict do nothing;
    end if;

    if current_transaction.has_splits and current_transaction.deleted_at is null then
      -- Child reporting state follows the posted parent even on deployments
      -- whose original split trigger only propagated the date.
      update public.transactions child
         set is_pending = current_transaction.is_pending, currency = current_transaction.currency
       where child.parent_id = live_id
         and (child.is_pending is distinct from current_transaction.is_pending
           or child.currency is distinct from current_transaction.currency);

      select current_transaction.amount_cents - coalesce(sum(child.amount_cents), 0)
        into adjustment_cents
        from public.transactions child
       where child.parent_id = live_id
         and not child.plaid_split_adjustment
         and child.deleted_at is null;

      if adjustment_cents = 0 then
        delete from public.transactions child
         where child.parent_id = live_id and child.plaid_split_adjustment;
      else
        insert into public.transactions (
          household_id, account_id, parent_id, date, amount_cents, currency,
          description, is_pending, is_hidden, needs_review, plaid_split_adjustment
        ) values (
          p_household_id, target_account.id, live_id, current_transaction.date,
          adjustment_cents, current_transaction.currency, 'Bank amount adjustment',
          current_transaction.is_pending, current_transaction.is_hidden, false, true
        )
        on conflict (parent_id) where plaid_split_adjustment do update
          set amount_cents = excluded.amount_cents, is_pending = excluded.is_pending,
              is_hidden = excluded.is_hidden, currency = excluded.currency;

        update public.transactions set needs_review = true where id = live_id;
      end if;
    end if;
  end loop;

  -- Pending removal can arrive before its posted replacement in a separate
  -- delta. Keep the pending row out of the ledger without losing its edits.
  update public.transactions transaction
     set deleted_at = now(), plaid_pending_removed_at = now()
    from public.accounts account
   where account.plaid_item_id = p_item_id
     and transaction.account_id = account.id
     and transaction.plaid_transaction_id = any(p_removed)
     and transaction.deleted_at is null
     and transaction.is_pending;
  get diagnostics pending_removed = row_count;

  -- Older clients could create posted-looking children for a pending parent.
  -- A provider-side pending removal should take those allocations out of
  -- cash flow as well while the in-place posting reference remains available.
  update public.transactions child
     set is_pending = true
    from public.transactions parent
    join public.accounts account on account.id = parent.account_id
   where account.plaid_item_id = p_item_id
     and parent.plaid_transaction_id = any(p_removed)
     and parent.plaid_pending_removed_at = now()
     and child.parent_id = parent.id
     and not child.is_pending;

  delete from public.transactions transaction using public.accounts account
   where account.plaid_item_id = p_item_id
     and transaction.account_id = account.id
     and transaction.plaid_transaction_id = any(p_removed)
     and transaction.deleted_at is null
     and not transaction.is_pending;
  get diagnostics removed = row_count;
  removed := removed + pending_removed;

  update public.plaid_items item
     set transactions_cursor = p_next_cursor,
         last_synced_at = greatest(item.last_synced_at, clock_timestamp()),
         status = case when preserve_status then item.status else 'good' end,
         error_code = case when preserve_status then item.error_code else null end,
         error_message = case when preserve_status then item.error_message else null end
   where item.id = p_item_id;

  applied := true;
  return next;
end;
$$;
