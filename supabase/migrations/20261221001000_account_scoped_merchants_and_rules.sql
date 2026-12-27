-- Account-scoped merchant identities keep private and shared references independent.
alter table public.merchants
  add column account_id uuid references public.accounts(id) on delete cascade,
  drop constraint merchants_household_id_name_key;
drop index public.merchants_household_folded_name_idx;

create temporary table merchant_account_map as
with references_by_account as (
  select distinct transaction.account_id, merchant.id, merchant.household_id,
         merchant.name, merchant.logo_url, merchant.default_category_id, merchant.created_at
  from public.transactions transaction
  join public.merchants merchant
    on merchant.id = transaction.merchant_id
   and merchant.household_id = transaction.household_id
  join public.accounts account
    on account.id = transaction.account_id
   and account.household_id = merchant.household_id
), classified as (
  select *, count(*) over (partition by id) as account_count
  from references_by_account
), canonical as (
  select distinct on (account_id, lower(name))
         account_id, name, household_id, created_at,
         case when account_count = 1 then id else gen_random_uuid() end as scoped_id,
         case when account_count = 1 then logo_url end as logo_url,
         case when account_count = 1 then default_category_id end as default_category_id
  from classified
  order by account_id, lower(name), account_count, created_at, id
)
select classified.id as legacy_id, canonical.*
from classified
join canonical using (account_id)
where lower(classified.name) = lower(canonical.name);

update public.merchants merchant
set account_id = scoped.account_id
from merchant_account_map scoped
where merchant.id = scoped.scoped_id;

insert into public.merchants
  (id, account_id, household_id, name, logo_url, default_category_id, created_at)
select distinct scoped_id, account_id, household_id, name, logo_url, default_category_id, created_at
from merchant_account_map scoped
where not exists (select 1 from public.merchants merchant where merchant.id = scoped.scoped_id);

create unique index merchants_account_folded_name_idx
  on public.merchants (account_id, lower(name));

alter table public.transaction_rules
  add column account_id uuid references public.accounts(id) on delete cascade,
  drop constraint transaction_rules_household_id_match_description_normalized_key;
drop index public.transaction_rules_household_enabled_idx;

-- A legacy rule has no recorded origin. Keep it only when all known roots
-- point to one live account and an eligible transaction corroborates its action.
-- Use that transaction's bank text and its independently scoped merchant.
with candidates as (
  select rule.id as rule_id, account.id as account_id, account.deleted_at as account_deleted_at,
         transaction.id as transaction_id, transaction.date, transaction.merchant_id,
         transaction.merchant_overridden, transaction.category_id, transaction.has_splits,
         transaction.deleted_at, transaction.is_hidden, transaction.is_pending,
         coalesce(nullif(trim(transaction.original_description), ''), transaction.description) as bank_text
  from public.transaction_rules rule
  join public.transactions transaction
    on transaction.household_id = rule.household_id
   and transaction.parent_id is null
   and public.normalize_transaction_match(
     coalesce(nullif(trim(transaction.original_description), ''), transaction.description)
   ) = rule.match_description_normalized
  join public.accounts account
    on account.id = transaction.account_id
   and account.household_id = rule.household_id
), unique_scope as (
  select rule_id from candidates
  group by rule_id having count(distinct account_id) = 1
), verified as (
  select distinct on (rule.id) rule.id, candidate.account_id, candidate.bank_text,
         scoped.scoped_id as merchant_id, scoped.name as merchant_name, category.name as category_name
  from public.transaction_rules rule
  join unique_scope on unique_scope.rule_id = rule.id
  join candidates candidate on candidate.rule_id = rule.id
  left join merchant_account_map scoped
    on scoped.legacy_id = rule.merchant_id and scoped.account_id = candidate.account_id
  left join public.categories category
    on category.id = rule.category_id and category.household_id = rule.household_id
  where candidate.account_deleted_at is null
    and candidate.deleted_at is null
    and not candidate.is_hidden
    and not candidate.is_pending
    and (rule.merchant_id is null or (
      candidate.merchant_id = rule.merchant_id
      and candidate.merchant_overridden and scoped.scoped_id is not null
    ))
    and (rule.category_id is null or (
      candidate.category_id = rule.category_id
      and not candidate.has_splits and category.id is not null
    ))
  order by rule.id, candidate.date desc, candidate.transaction_id
)
update public.transaction_rules rule
set account_id = verified.account_id,
    match_description = verified.bank_text,
    name = concat_ws(' and ', 'Merchant: ' || verified.merchant_name, 'Category: ' || verified.category_name),
    merchant_id = verified.merchant_id
from verified
where rule.id = verified.id;

update public.transaction_rules
set enabled = enabled and account_id is not null,
    historical_application_count = 0,
    last_applied_at = null;

update public.transactions transaction
set merchant_id = scoped.scoped_id
from merchant_account_map scoped
where transaction.merchant_id = scoped.legacy_id
  and transaction.account_id = scoped.account_id
  and transaction.merchant_id <> scoped.scoped_id;

-- Discard stale cross-household relations, while keeping the original bank text.
update public.transactions transaction
set merchant_id = null
from public.merchants merchant
where merchant.id = transaction.merchant_id
  and merchant.account_id is distinct from transaction.account_id;

drop table merchant_account_map;

alter table public.transaction_rules
  add unique (account_id, match_description_normalized);
create index transaction_rules_merchant_idx on public.transaction_rules (merchant_id);
create index transactions_account_rule_match_idx on public.transactions (
  account_id,
  public.normalize_transaction_match(coalesce(nullif(trim(original_description), ''), description))
) where parent_id is null and deleted_at is null and not is_hidden and not is_pending;

drop policy merchants_rw on public.merchants;
drop policy transaction_rules_rw on public.transaction_rules;
revoke all on public.merchants, public.transaction_rules from public, anon, authenticated;
grant select on public.merchants, public.transaction_rules to authenticated;
grant update (enabled), delete on public.transaction_rules to authenticated;

create policy scoped_transaction_rules on public.transaction_rules
  for all to authenticated
  using (account_id in (select public.current_visible_account_ids()))
  with check (account_id in (select public.current_visible_account_ids()));

create policy scoped_merchant_reads on public.merchants
  for select to authenticated
  using (
    account_id in (select public.current_visible_account_ids())
    and (
      exists (select 1 from public.accounts account
              where account.id = merchants.account_id and account.owner_user_id = (select auth.uid()))
      or exists (select 1 from public.transactions transaction
                 where transaction.account_id = merchants.account_id and transaction.merchant_id = merchants.id
                   and transaction.deleted_at is null)
      or exists (select 1 from public.transaction_rules rule
                 where rule.account_id = merchants.account_id and rule.merchant_id = merchants.id)
    )
  );

-- Caller-facing reuse is limited to names visibly in use on a family account.
create function public.merchant_has_shared_reference(p_merchant_id uuid, p_account_id uuid)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.accounts account
    join public.transactions transaction on transaction.account_id = account.id
    where account.id = p_account_id and account.visibility = 'family'
      and account.deleted_at is null
      and transaction.merchant_id = p_merchant_id
      and transaction.deleted_at is null and not transaction.is_hidden
  );
$$;

create function public.resolve_account_merchant(
  p_household_id uuid, p_account_id uuid, p_name text, p_logo_url text default null
)
returns public.merchants
language plpgsql
set search_path = public, pg_temp
as $$
declare
  merchant public.merchants%rowtype;
begin
  if nullif(trim(p_name), '') is null then return null; end if;
  select existing.* into merchant
  from public.merchants existing
  where existing.account_id = p_account_id and lower(existing.name) = lower(p_name);

  if found then return merchant; end if;

  insert into public.merchants as existing (household_id, account_id, name, logo_url)
  values (p_household_id, p_account_id, p_name, p_logo_url)
  on conflict (account_id, lower(name)) do update set name = existing.name
  returning existing.* into merchant;
  return merchant;
end;
$$;

create function public.transaction_merchant_options(p_transaction_id uuid)
returns setof public.merchants
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select distinct on (lower(merchant.name)) merchant.*
  from public.transactions source
  join public.merchants merchant on merchant.household_id = source.household_id
  where source.id = p_transaction_id and source.deleted_at is null
    and (
      merchant.account_id = source.account_id
      or public.merchant_has_shared_reference(merchant.id, merchant.account_id)
    )
  order by lower(merchant.name), (merchant.id = source.merchant_id) desc,
           (merchant.account_id = source.account_id) desc, merchant.id;
$$;

create function public.merchant_for_transaction(
  p_transaction_id uuid, p_name text, p_shared_merchant_id uuid default null
)
returns setof public.merchants
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  source public.transactions%rowtype;
  shared_merchant public.merchants%rowtype;
  merchant_name text;
begin
  select transaction.* into source
  from public.transactions transaction
  where transaction.id = p_transaction_id and transaction.deleted_at is null
    and transaction.account_id in (select public.current_visible_account_ids());
  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  if p_shared_merchant_id is not null then
    select merchant.* into shared_merchant
    from public.merchants merchant
    where merchant.id = p_shared_merchant_id and merchant.household_id = source.household_id
      and (
        merchant.account_id = source.account_id
        or public.merchant_has_shared_reference(merchant.id, merchant.account_id)
      );
    if not found then
      raise exception 'Merchant is unavailable on this account' using errcode = '22023';
    end if;
    merchant_name := shared_merchant.name;
  else
    merchant_name := trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  end if;
  if merchant_name = '' then
    raise exception 'Enter a merchant name' using errcode = '22023';
  end if;
  return query select * from public.resolve_account_merchant(
    source.household_id, source.account_id, merchant_name, shared_merchant.logo_url
  );
end;
$$;

-- Scope every changed relation, including moves during duplicate-account merge.
-- The source name may only be carried across from a reference the caller can see.
create function public.scope_transaction_merchant()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  merchant public.merchants%rowtype;
begin
  if new.merchant_id is null then return new; end if;
  if current_setting('role') = 'authenticated' and (
    new.account_id not in (select public.current_visible_account_ids())
    or new.household_id not in (select public.current_household_ids())
  ) then
    raise exception 'Transaction account violates row-level security' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.merchant_id = old.merchant_id
      and new.account_id = old.account_id and new.household_id = old.household_id then
    return new;
  end if;

  select candidate.* into merchant from public.merchants candidate
  where candidate.id = new.merchant_id and candidate.household_id = new.household_id;

  if merchant.account_id = new.account_id then return new; end if;
  if merchant.account_id in (select public.current_visible_account_ids()) and (
    public.merchant_has_shared_reference(merchant.id, merchant.account_id)
    or (tg_op = 'UPDATE' and old.account_id = merchant.account_id and old.merchant_id = merchant.id)
    or (tg_op = 'UPDATE' and exists (
      -- Duplicate-account merge may carry a name onto an existing counterpart.
      select 1 from public.transactions source
      where source.account_id = merchant.account_id and source.merchant_id = merchant.id
        and source.deleted_at is null and source.parent_id is null and old.parent_id is null
        and source.is_pending = old.is_pending
        and source.date = old.date and source.amount_cents = old.amount_cents
        and source.currency = old.currency
        and regexp_replace(lower(coalesce(source.original_description, source.description)), '[^a-z0-9]+', '', 'g')
          = regexp_replace(lower(coalesce(old.original_description, old.description)), '[^a-z0-9]+', '', 'g')
    ))
  ) then
    new.merchant_id := (public.resolve_account_merchant(
      new.household_id, new.account_id, merchant.name, merchant.logo_url
    )).id;
    return new;
  end if;
  raise exception 'Merchant is unavailable on this account' using errcode = '22023';
end;
$$;

create trigger transactions_scope_merchant
before insert or update of merchant_id, account_id, household_id on public.transactions
for each row execute function public.scope_transaction_merchant();

revoke all on function public.merchant_has_shared_reference(uuid, uuid),
  public.resolve_account_merchant(uuid, uuid, text, text), public.transaction_merchant_options(uuid),
  public.merchant_for_transaction(uuid, text, uuid), public.scope_transaction_merchant()
  from public, anon, authenticated;
grant execute on function public.merchant_has_shared_reference(uuid, uuid),
  public.transaction_merchant_options(uuid), public.merchant_for_transaction(uuid, text, uuid)
  to authenticated;

create or replace function public.validate_transaction_rule_scope()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.account_id is null or not exists (
    select 1 from public.accounts account
    where account.id = new.account_id and account.household_id = new.household_id
  ) then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  if new.merchant_id is not null and not exists (
    select 1 from public.merchants merchant
    where merchant.id = new.merchant_id and merchant.account_id = new.account_id
  ) then
    raise exception 'Merchant is unavailable on this account' using errcode = '22023';
  end if;
  if new.category_id is not null and not exists (
    select 1 from public.categories category
    where category.id = new.category_id and category.household_id = new.household_id
  ) then
    raise exception 'Category does not belong to this household' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger transaction_rules_validate_scope on public.transaction_rules;
create trigger transaction_rules_validate_scope
before insert or update of account_id, household_id, merchant_id, category_id
on public.transaction_rules
for each row execute function public.validate_transaction_rule_scope();

create or replace function public.transaction_rule_preview(p_transaction_id uuid)
returns table (
  match_description text, matched_transaction_count bigint,
  existing_rule_id uuid, existing_rule_enabled boolean
)
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  source public.transactions%rowtype;
  normalized_match text;
begin
  select transaction.* into source from public.transactions transaction
  where transaction.id = p_transaction_id and transaction.account_id in (select public.current_visible_account_ids())
    and transaction.deleted_at is null and transaction.parent_id is null;

  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  match_description := coalesce(nullif(trim(source.original_description), ''), source.description);
  normalized_match := public.normalize_transaction_match(match_description);
  if normalized_match = '' then
    raise exception 'This transaction has no description to match' using errcode = '22023';
  end if;

  select rule.id, rule.enabled
  into existing_rule_id, existing_rule_enabled
  from public.transaction_rules rule
  where rule.account_id = source.account_id and rule.match_description_normalized = normalized_match;

  select count(*) into matched_transaction_count
  from public.transactions candidate
  where candidate.account_id = source.account_id
    and candidate.deleted_at is null and candidate.parent_id is null
    and not candidate.is_hidden and not candidate.is_pending
    and public.normalize_transaction_match(
      coalesce(nullif(trim(candidate.original_description), ''), candidate.description)
    ) = normalized_match;
  return next;
end;
$$;

-- Keep the legacy argument for clients during deployment. History updates now
-- require a fresh rule preview and a dedicated confirmation.
create or replace function public.save_transaction_rule(
  p_transaction_id uuid, p_merchant_id uuid, p_category_id uuid, p_apply_to_existing boolean default false
)
returns table (rule_id uuid, matched_transaction_count bigint, updated_transaction_count bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  account public.accounts%rowtype;
  preview record;
  merchant_name text;
  category_name text;
begin
  if p_merchant_id is null and p_category_id is null then
    raise exception 'Choose a merchant or category before creating a rule' using errcode = '22023';
  end if;

  select candidate.* into account
  from public.accounts candidate
  join public.transactions source on source.account_id = candidate.id
    and source.household_id = candidate.household_id
  where source.id = p_transaction_id and candidate.deleted_at is null
    and candidate.household_id in (select public.current_household_ids())
    and (candidate.visibility = 'family' or candidate.owner_user_id = auth.uid())
  for update of candidate;

  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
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

create function public.transaction_rule_history_candidates(p_rule public.transaction_rules)
returns setof public.transactions
language sql
stable
set search_path = public, pg_temp
as $$
  select candidate.*
  from public.transactions candidate
  where candidate.account_id = p_rule.account_id
    and candidate.deleted_at is null and candidate.parent_id is null
    and not candidate.is_hidden and not candidate.is_pending
    and public.normalize_transaction_match(
      coalesce(nullif(trim(candidate.original_description), ''), candidate.description)
    ) = p_rule.match_description_normalized
    and (
      (p_rule.merchant_id is not null and (
        candidate.merchant_id is distinct from p_rule.merchant_id
        or not candidate.merchant_overridden or candidate.needs_review
      ))
      or (p_rule.category_id is not null and not candidate.has_splits and (
        candidate.category_id is distinct from p_rule.category_id or candidate.needs_review
      ))
    );
$$;

create function public.transaction_rule_history_preview(p_rule_id uuid)
returns table (account_name text, updated_at timestamptz, matched_transaction_count bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select account.name, rule.updated_at,
         (select count(*) from public.transaction_rule_history_candidates(rule))
  from public.transaction_rules rule
  join public.accounts account on account.id = rule.account_id
  where rule.id = p_rule_id and rule.enabled;
$$;

create function public.apply_transaction_rule_history(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_expected_count bigint
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  selected_rule public.transaction_rules%rowtype;
  scoped_account_id uuid;
  match_ids uuid[];
  affected_count bigint;
begin
  select account.id into scoped_account_id
  from public.accounts account
  join public.transaction_rules rule on rule.account_id = account.id
  where rule.id = p_rule_id and account.deleted_at is null
    and account.household_id in (select public.current_household_ids())
    and (account.visibility = 'family' or account.owner_user_id = auth.uid())
  for update of account;

  if not found then
    raise exception 'Rule not found' using errcode = 'P0002';
  end if;

  select rule.* into selected_rule from public.transaction_rules rule
  where rule.id = p_rule_id and rule.account_id = scoped_account_id and rule.enabled
  for update;

  if not found or selected_rule.updated_at is distinct from p_expected_updated_at then
    raise exception 'The rule changed. Preview it again.' using errcode = '40001';
  end if;

  select array(
    select transaction.id
    from public.transactions transaction
    where transaction.id in (
      select candidate.id from public.transaction_rule_history_candidates(selected_rule) candidate
    )
    order by transaction.id for update
  ) into match_ids;

  if p_expected_count is distinct from cardinality(match_ids)::bigint then
    raise exception 'The matching transactions changed. Preview them again.' using errcode = '40001';
  end if;
  if cardinality(match_ids) = 0 then return 0; end if;

  update public.transactions candidate
  set merchant_id = coalesce(selected_rule.merchant_id, candidate.merchant_id),
      merchant_overridden = selected_rule.merchant_id is not null or candidate.merchant_overridden,
      category_id = case when not candidate.has_splits
                         then coalesce(selected_rule.category_id, candidate.category_id)
                         else candidate.category_id end,
      needs_review = false
  where candidate.id = any(match_ids)
    and candidate.id in (
      select eligible.id from public.transaction_rule_history_candidates(selected_rule) eligible
    );
  get diagnostics affected_count = row_count;

  if affected_count <> p_expected_count then
    raise exception 'The matching transactions changed. Preview them again.' using errcode = '40001';
  end if;

  update public.transaction_rules
  set historical_application_count = historical_application_count + affected_count, last_applied_at = now()
  where id = p_rule_id;
  return affected_count;
end;
$$;

revoke all on function public.transaction_rule_history_candidates(public.transaction_rules),
  public.transaction_rule_history_preview(uuid), public.apply_transaction_rule_history(uuid, timestamptz, bigint)
  from public, anon, authenticated;
grant execute on function public.transaction_rule_history_candidates(public.transaction_rules),
  public.transaction_rule_history_preview(uuid), public.apply_transaction_rule_history(uuid, timestamptz, bigint)
  to authenticated;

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

    -- Resolve the rule from the locked target account. Older Edge clients
    -- still send precomputed rule fields during rollout. Discard those fields.
    select rule.* into cleanup_rule
      from public.transaction_rules rule
     where rule.account_id = target_account.id
       and rule.enabled
       and rule.match_description_normalized = public.normalize_transaction_match(incoming.original_description);

    bank_merchant_id := cleanup_rule.merchant_id;

    if current_transaction.id is null and pending_transaction.id is not null then
      -- Keep Mintea's UUID so tags, splits, and references survive posting.
      current_transaction := pending_transaction;
    elsif current_transaction.id is not null and pending_transaction.id is not null
        and current_transaction.id <> pending_transaction.id then
      -- A prior, non-atomic sync may already have inserted the posted row.
      -- Preserve both copies' existing edits where they can coexist.
      insert into public.transaction_tags (household_id, transaction_id, tag_id)
      select p_household_id, current_transaction.id, tag.tag_id
        from public.transaction_tags tag
       where tag.transaction_id = pending_transaction.id
      on conflict (transaction_id, tag_id) do nothing;

      if pending_transaction.has_splits and not current_transaction.has_splits
          and current_transaction.deleted_at is null and current_transaction.transfer_pair_id is null then
        update public.transactions child
           set parent_id = current_transaction.id, date = current_transaction.date,
               is_pending = current_transaction.is_pending, currency = current_transaction.currency
         where child.parent_id = pending_transaction.id;
      end if;

      update public.transactions pending
         set deleted_at = coalesce(pending.deleted_at, now())
       where pending.id = pending_transaction.id;
    end if;

    if current_transaction.id is not null then
      -- Preserve an existing add from a replay. A modification and a pending
      -- row becoming posted still refresh the provider-owned fields.
      if incoming.operation = 'added' and pending_transaction.id is null
          and current_transaction.plaid_pending_removed_at is null then
        continue;
      end if;

      if pending_transaction.id is not null and not current_transaction.merchant_overridden
          and bank_merchant_id is null then
        bank_merchant_id := (public.resolve_account_merchant(
          p_household_id, target_account.id, incoming.merchant_name, incoming.merchant_logo
        )).id;
      end if;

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
               when pending_transaction.id is not null and not transaction.merchant_overridden
                 then coalesce(bank_merchant_id, transaction.merchant_id)
               else transaction.merchant_id end,
             merchant_overridden = transaction.merchant_overridden or
               (pending_transaction.id is not null and cleanup_rule.merchant_id is not null),
             category_id = case
               when pending_transaction.id is not null and transaction.needs_review
                    and not transaction.has_splits and cleanup_rule.category_id is not null
                 then cleanup_rule.category_id
               else transaction.category_id end,
             notes = coalesce(transaction.notes, pending_transaction.notes),
             needs_review = transaction.currency <> incoming.currency or (
               transaction.needs_review and (
                 pending_transaction.id is null or cleanup_rule.id is null
                 or (cleanup_rule.merchant_id is null and transaction.has_splits)
               )
             ),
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
        cleanup_rule.id is null,
        incoming.is_pending, cleanup_rule.merchant_id is not null, incoming.plaid_category
      );
      added := added + 1;
      continue;
    end if;

    live_id := current_transaction.id;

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

revoke all on function public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
  from public, anon, authenticated;
do $$
begin
  -- Standalone Postgres development can run migrations without Supabase's
  -- service role. In Supabase this role is the sole API caller of the RPC.
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])
      to service_role;
  end if;
end;
$$;
