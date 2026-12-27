-- Manual-account rules are a distinct opt-in using the existing rule editor.
alter table public.transaction_rules add column manual_account_only boolean not null default false;

-- Retain the file's transfer marker for rule review without classifying or pairing the entry.
alter table public.transactions add column source_transfer boolean not null default false;

create schema mintea_manual_rules;
revoke all on schema mintea_manual_rules from public, anon, authenticated, service_role;

create function mintea_manual_rules.eligible_account(p_account public.accounts, p_owner_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_account.owner_user_id = p_owner_id and p_account.visibility = 'private'
    and p_account.type in ('depository', 'credit') and p_account.is_manual
    and p_account.plaid_item_id is null and p_account.plaid_account_id is null
    and p_account.deleted_at is null and p_account.merged_into_account_id is null and p_account.merged_at is null
    and not p_account.is_hidden;
$$;

-- Shared accounts retain the legacy rule policy, but sharing a manual account
-- cannot disclose the owner's saved manual rules to other household members.
create policy transaction_rules_manual_owner on public.transaction_rules as restrictive
  for all to authenticated
  using (not manual_account_only or exists (
    select 1 from public.accounts a where a.id = transaction_rules.account_id and a.owner_user_id = (select auth.uid())
  ))
  with check (not manual_account_only or exists (
    select 1 from public.accounts a where a.id = transaction_rules.account_id and a.owner_user_id = (select auth.uid())
  ));

-- Existing clients use security-definer routines for rule management. Apply
-- the same owner check as the table policy at the first account lookup,
-- before returning a revision or evaluating any settings. The older editor
-- has no manual-rule consent screen. Do not let a second household member
-- use its save or no-change response to inspect private manual rules.
do $legacy_rule_scope$
declare
  target regprocedure;
  definition text;
  anchor text;
  restriction text;
  start_at integer;
begin
  for target, anchor, restriction in
    select routine, 'where rule.id = p_rule_id and ', '(not rule.manual_account_only or account.owner_user_id = (select auth.uid())) and '
    from unnest(array[
      'public.transaction_rule_history_preview(uuid)'::regprocedure,
      'public.review_transaction_rule_history_v2(uuid,timestamptz,date,date)'::regprocedure,
      'public.apply_reviewed_transaction_rule_history(uuid,uuid)'::regprocedure,
      'public.update_transaction_rule_settings(uuid,timestamptz,text,bigint,bigint,text,boolean)'::regprocedure,
      'public.update_transaction_rule_conditions(uuid,timestamptz,text,bigint,bigint,text)'::regprocedure,
      'public.update_transaction_rule_tag(uuid,timestamptz,uuid)'::regprocedure,
      'public.apply_reviewed_transaction_rule_action(uuid,timestamptz,text)'::regprocedure
    ]) as readers(routine)
    union all
    select 'public.save_transaction_rule(uuid,uuid,uuid,boolean)'::regprocedure,
      'where source.id = p_transaction_id and ', '(not candidate.is_manual or candidate.owner_user_id = (select auth.uid())) and '
  loop
    definition := pg_get_functiondef(target);
    start_at := position(anchor in definition);
    if start_at = 0 then raise exception 'Could not verify the account lookup in %', target; end if;
    execute overlay(definition placing restriction from start_at + length(anchor) for 0);
  end loop;
end
$legacy_rule_scope$;

-- The existing settings RPCs are definers. Keep owner-only access even if
-- the account has become visible to the family. FK cascades retain their
-- legacy cleanup behavior.
create function mintea_manual_rules.guard_rule()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.manual_account_only and pg_trigger_depth() = 1 and (select auth.uid()) is not null and not exists (
    select 1 from public.accounts a where a.id = old.account_id and a.owner_user_id = (select auth.uid())
  ) then
    raise exception 'This rule is unavailable.' using errcode = 'P0002';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  -- A foreign currency can be a valid condition for a linked account, but a
  -- manual capture or statement row must use the destination's currency.
  if old.manual_account_only and new.match_currency is not null
    and new.match_currency is distinct from old.match_currency and not exists (
      select 1 from public.accounts a where a.id = old.account_id and a.currency = new.match_currency
    ) then
    raise exception 'Use the manual account currency for this rule.' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger transaction_rules_guard_manual_scope before update or delete on public.transaction_rules
  for each row execute function mintea_manual_rules.guard_rule();

-- A same-value legacy upsert can still re-enable a rule without checking its
-- revision. Reject assignment writes by those old entry points altogether.
create function mintea_manual_rules.guard_assignment()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.manual_account_only or new.manual_account_only then
    raise exception 'Create a new manual rule from a saved transaction to change this match or assignment.' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger transaction_rules_guard_manual_assignment
  before update of account_id, household_id, match_description, match_description_normalized, merchant_id, category_id, manual_account_only
  on public.transaction_rules for each row execute function mintea_manual_rules.guard_assignment();

-- Old rule lookup callers include Plaid import and reviewed history. The
-- private manual-account lookup below is the only matcher for opted-in rows.
create or replace function public.transaction_rule_matches(
  p_rule public.transaction_rules, p_description text, p_amount_cents bigint, p_currency text
)
returns boolean language sql stable set search_path = '' as $$
  select not p_rule.manual_account_only and p_rule.enabled and (p_rule.merchant_id is not null or p_rule.category_id is not null
      or p_rule.tag_id is not null or p_rule.flag_for_review)
    and nullif(btrim(p_description), '') is not null
    and p_rule.match_description_normalized = public.normalize_transaction_match(p_description)
    and (p_rule.match_direction = 'any' or (p_rule.match_direction = 'outflow' and p_amount_cents < 0)
      or (p_rule.match_direction = 'inflow' and p_amount_cents > 0))
    and (p_rule.match_currency is null or p_rule.match_currency = btrim(p_currency))
    and (p_rule.match_min_cents is null or abs(p_amount_cents::numeric) >= p_rule.match_min_cents)
    and (p_rule.match_max_cents is null or abs(p_amount_cents::numeric) <= p_rule.match_max_cents)
    and public.transaction_rule_allowed_category(p_rule.category_id);
$$;

-- Use the stored description and the same database collation as rule creation.
create function public.read_manual_account_rule(p_transaction_id uuid, p_source_revision timestamptz)
returns table (id uuid, manual_account_only boolean)
language sql stable security invoker set search_path = '' as $$
  select rule.id, rule.manual_account_only
  from public.transactions entry
  join public.accounts account on account.id = entry.account_id and account.household_id = entry.household_id
  join public.transaction_rules rule on rule.account_id = account.id and rule.household_id = account.household_id
    and rule.match_description_normalized = public.normalize_transaction_match(
      coalesce(nullif(btrim(entry.original_description), ''), btrim(entry.description)))
  join public.profiles profile on profile.id = (select auth.uid()) and profile.household_id = account.household_id
  join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
  where entry.id = p_transaction_id and entry.updated_at = p_source_revision
    and entry.deleted_at is null and not entry.is_hidden and not entry.is_pending and not entry.has_splits
    and not entry.source_transfer
    and entry.parent_id is null and entry.transfer_pair_id is null and entry.amount_cents <> 0
    and entry.plaid_transaction_id is null and entry.currency = account.currency
    and public.transaction_rule_allowed_category(entry.category_id)
    and coalesce(entry.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    and mintea_manual_rules.eligible_account(account, profile.id) and member.role in ('owner', 'member')
    and (select public.financial_mfa_authorized());
$$;

create function public.create_manual_account_rule(
  p_transaction_id uuid, p_source_revision timestamptz, p_account_id uuid, p_match_description text,
  p_merchant_id uuid, p_category_id uuid, p_tag_id uuid, p_flag_for_review boolean
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  active_household uuid;
  account public.accounts%rowtype;
  source public.transactions%rowtype;
  raw_description text;
  created_rule uuid;
begin
  if reader is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  if p_source_revision is null or not isfinite(p_source_revision) or p_flag_for_review is null
    or (p_merchant_id is null and p_category_id is null and p_tag_id is null and not p_flag_for_review) then
    raise exception 'Choose a saved transaction and at least one rule action.' using errcode = '22023';
  end if;

  select profile.household_id into active_household
  from public.profiles profile join public.household_members member
    on member.user_id = profile.id and member.household_id = profile.household_id
  where profile.id = reader and member.role in ('owner', 'member')
  for share of profile, member;

  select a.* into account from public.accounts a
  where a.id = p_account_id and a.household_id = active_household
    and mintea_manual_rules.eligible_account(a, reader)
  for update;
  if not found then raise exception 'This account is unavailable.' using errcode = 'P0002'; end if;

  select t.* into source from public.transactions t
  where t.id = p_transaction_id and t.account_id = account.id and t.household_id = account.household_id
    and t.deleted_at is null and not t.is_hidden and not t.is_pending and not t.has_splits
    and not t.source_transfer
    and t.parent_id is null and t.transfer_pair_id is null and t.amount_cents <> 0
    and t.plaid_transaction_id is null and t.currency = account.currency
    and public.transaction_rule_allowed_category(t.category_id)
    and coalesce(t.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
  for update;
  raw_description := coalesce(nullif(btrim(source.original_description), ''), btrim(source.description));
  if not found or source.updated_at is distinct from p_source_revision
    or raw_description is distinct from p_match_description
    or nullif(btrim(public.normalize_transaction_match(raw_description)), '') is null then
    raise exception 'The saved transaction changed or is unavailable. Refresh it before saving the rule.' using errcode = '40001';
  end if;
  if (p_merchant_id is not null and p_merchant_id is distinct from source.merchant_id)
    or (p_category_id is not null and p_category_id is distinct from source.category_id) then
    raise exception 'Choose the merchant and category already saved on this transaction.' using errcode = '22023';
  end if;
  if p_tag_id is not null and not exists (
    select 1 from public.tags tag where tag.id = p_tag_id and tag.household_id = active_household
  ) then
    raise exception 'Choose a tag from this household.' using errcode = '22023';
  end if;

  insert into public.transaction_rules (household_id, account_id, name, match_description, match_description_normalized,
    match_direction, match_currency, merchant_id, category_id, tag_id, flag_for_review, manual_account_only)
  values (active_household, account.id, concat_ws(' · ',
      case when p_merchant_id is not null then 'Assign merchant' end,
      case when p_category_id is not null then 'Assign category' end,
      case when p_tag_id is not null then 'Apply tag' end,
      case when p_flag_for_review then 'Flag for review' end),
    raw_description, '', case when source.amount_cents < 0 then 'outflow' else 'inflow' end,
    source.currency, p_merchant_id, p_category_id, p_tag_id, p_flag_for_review, true)
  on conflict (account_id, match_description_normalized) do nothing returning id into created_rule;
  if not found then raise exception 'A rule already exists for this description.' using errcode = '23505'; end if;
  return created_rule;
end;
$$;

-- This read-only matcher is safe for the invoker-based file writers. It
-- requires the currently owned account and never processes a linked feed.
create function mintea_manual_rules.actions(
  p_household_id uuid, p_account_id uuid, p_description text, p_amount_cents bigint,
  p_currency text, p_category_id uuid
)
returns table (merchant_id uuid, category_id uuid, tag_id uuid, flag_for_review boolean)
language sql stable set search_path = '' as $$
  select rule.merchant_id, rule.category_id, rule.tag_id, rule.flag_for_review
  from public.transaction_rules rule join public.accounts account
    on account.id = rule.account_id and account.household_id = rule.household_id
  where rule.account_id = p_account_id and rule.household_id = p_household_id
    and rule.manual_account_only and rule.enabled and p_amount_cents <> 0
    and mintea_manual_rules.eligible_account(account, (select auth.uid()))
    and p_currency = account.currency::text and exists (
      select 1 from public.profiles profile join public.household_members member
        on member.user_id = profile.id and member.household_id = profile.household_id
      where profile.id = (select auth.uid()) and profile.household_id = p_household_id and member.role in ('owner', 'member')
    )
    and coalesce((select public.financial_mfa_authorized()), false)
    and public.transaction_rule_allowed_category(p_category_id)
    and rule.match_description_normalized = public.normalize_transaction_match(p_description)
    and (rule.match_direction = 'any' or (rule.match_direction = 'outflow' and p_amount_cents < 0)
      or (rule.match_direction = 'inflow' and p_amount_cents > 0))
    and (rule.match_currency is null or rule.match_currency = p_currency)
    and (rule.match_min_cents is null or abs(p_amount_cents::numeric) >= rule.match_min_cents)
    and (rule.match_max_cents is null or abs(p_amount_cents::numeric) <= rule.match_max_cents)
    and public.transaction_rule_allowed_category(rule.category_id);
$$;

create function mintea_manual_rules.apply_capture()
returns trigger language plpgsql set search_path = '' as $$
declare
  source public.transactions%rowtype;
  actions record;
begin
  if new.user_id is distinct from (select auth.uid()) then return null; end if;
  select t.* into source from public.transactions t
  where t.id = new.transaction_id and t.household_id = new.household_id
    and t.deleted_at is null and not t.is_hidden and not t.is_pending and not t.has_splits
    and t.parent_id is null and t.transfer_pair_id is null and t.plaid_transaction_id is null;
  if not found then return null; end if;

  select * into actions from mintea_manual_rules.actions(source.household_id, source.account_id,
    coalesce(nullif(btrim(source.original_description), ''), btrim(source.description)),
    source.amount_cents, source.currency, source.category_id);
  if not found then return null; end if;

  update public.transactions t
  set merchant_id = case when t.merchant_overridden then t.merchant_id else coalesce(t.merchant_id, actions.merchant_id) end,
      category_id = case when t.category_overridden then t.category_id else coalesce(t.category_id, actions.category_id) end,
      needs_review = t.needs_review or (not t.review_overridden and actions.flag_for_review)
  where t.id = source.id and (
    (t.merchant_id is null and not t.merchant_overridden and actions.merchant_id is not null)
    or (t.category_id is null and not t.category_overridden and actions.category_id is not null)
    or (not t.needs_review and not t.review_overridden and actions.flag_for_review)
  );
  if actions.tag_id is not null
    and not exists (select 1 from public.transaction_tags tag where tag.transaction_id = source.id)
    and public.transaction_rule_tag_needed(source.id, actions.tag_id) then
    insert into public.transaction_tags (household_id, transaction_id, tag_id)
    values (source.household_id, source.id, actions.tag_id)
    on conflict (transaction_id, tag_id) do nothing;
  end if;
  return null;
end;
$$;

-- The capture receipt is finalized after both transfer legs and any explicit
-- tags. Replays return the receipt without updating it.
create trigger manual_capture_apply_opted_in_rules
after update of transaction_id on public.manual_transaction_requests
for each row when (old.transaction_id is null and new.transaction_id is not null and new.counterpart_id is null)
execute function mintea_manual_rules.apply_capture();

revoke all on all functions in schema mintea_manual_rules from public, anon, authenticated, service_role;
grant usage on schema mintea_manual_rules to authenticated;
grant execute on function mintea_manual_rules.eligible_account(public.accounts, uuid),
  mintea_manual_rules.actions(uuid, uuid, text, bigint, text, uuid) to authenticated;
revoke all on function public.read_manual_account_rule(uuid, timestamptz),
  public.create_manual_account_rule(uuid, timestamptz, uuid, text, uuid, uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.read_manual_account_rule(uuid, timestamptz),
  public.create_manual_account_rule(uuid, timestamptz, uuid, text, uuid, uuid, uuid, boolean)
  to authenticated;

-- Preserve the reviewed file APIs, authorization, replay behavior and RLS.
-- Replace only each final ledger INSERT. The plan can attach a rule tag to
-- newly returned IDs without a callable write helper that could target old rows.
do $file_rules$
declare
  target regprocedure;
  definition text;
  insertion text[];
  source_projection text[];
  marked_rows text;
  defaults text;
  replacement text;
  insertion_pattern constant text := $pattern$  insert into public\.transactions \(([^)]*)\)\n(  select [^;]+);\n  get diagnostics written = row_count;$pattern$;
  source_pattern constant text := $pattern$(\n +from jsonb_to_recordset\(p_rows\) (?:as )?([a-z]+)\([^)]*)\)$pattern$;
begin
  foreach target in array array[
    'public.import_reviewed_csv_transactions_v3(uuid,text,jsonb,integer[],integer[],integer[],integer[])'::regprocedure,
    'public.import_reviewed_csv_transactions_v4(uuid,text,jsonb,integer[],integer[],integer[],integer[],jsonb)'::regprocedure,
    'public.import_reviewed_bank_statement(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)'::regprocedure,
    'public.import_reviewed_apple_card(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if (select count(*) from regexp_matches(definition, insertion_pattern, 'g')) <> 1
      or position(E'  written integer;\nbegin' in definition) = 0 then
      raise exception 'Could not verify the existing statement insert in %', target;
    end if;
    insertion := regexp_match(definition, insertion_pattern);
    source_projection := regexp_match(insertion[2], source_pattern);
    if source_projection is null then raise exception 'Could not verify source rows in %', target; end if;
    -- The reviewed Apple Card writer already projects a typed payment
    -- flag. Keep it after the reader changes or clears the category.
    marked_rows := replace(insertion[2], source_projection[1] || ')', format(
      ', (%s.transfer_candidate is not distinct from ''true''::jsonb%s)%s, transfer_candidate jsonb)',
      source_projection[2], case when position('card_payment boolean' in source_projection[1]) > 0
        then format(' or %s.card_payment is true', source_projection[2]) else '' end, source_projection[1]));
    defaults := case when position('category_id' in insertion[1]) = 0
      then ', null::uuid as category_id, false as category_overridden' else '' end;
    replacement := format($insert$  with file_rows (%s, source_transfer) as (
%s
  ), proposed as (
    select file_rows.*%s from file_rows
  ), planned as materialized (
    select gen_random_uuid() as id, proposed.*,
      rule.merchant_id, coalesce(proposed.category_id,
        case when not proposed.category_overridden then rule.category_id end) as assigned_category_id,
      rule.tag_id, proposed.needs_review or coalesce(rule.flag_for_review, false) as assigned_review
    from proposed
    left join lateral mintea_manual_rules.actions(proposed.household_id, proposed.account_id,
      coalesce(nullif(btrim(proposed.original_description), ''), btrim(proposed.description)),
      proposed.amount_cents, proposed.currency, proposed.category_id) rule
      on not proposed.is_hidden and not proposed.source_transfer
  ), saved as (
    insert into public.transactions (id, household_id, account_id, date, amount_cents, currency, description,
      original_description, is_hidden, needs_review, merchant_id, category_id, category_overridden, source_transfer)
    select id, household_id, account_id, date, amount_cents, currency, description, original_description,
      is_hidden, assigned_review, merchant_id, assigned_category_id, category_overridden, source_transfer
    from planned returning id
  )
  select count(*)::integer,
    array_agg(saved.id order by saved.id) filter (where planned.tag_id is not null),
    array_agg(planned.tag_id order by saved.id) filter (where planned.tag_id is not null)
  into written, rule_entry_ids, rule_tag_ids from saved join planned using (id);
  if rule_entry_ids is not null then
    insert into public.transaction_tags (household_id, transaction_id, tag_id)
    select entry.household_id, entry.id, tags.tag_id
    from unnest(rule_entry_ids, rule_tag_ids) tags(transaction_id, tag_id)
    join public.transactions entry on entry.id = tags.transaction_id
    on conflict (transaction_id, tag_id) do nothing;
  end if;$insert$, insertion[1], marked_rows, defaults);

    -- Use literal replacement so regex replacement escapes cannot change
    -- any of the existing projected values.
    definition := replace(definition, (regexp_match(definition, '(' || insertion_pattern || ')'))[1], replacement);
    definition := replace(definition, E'  written integer;\nbegin',
      E'  written integer;\n  rule_entry_ids uuid[];\n  rule_tag_ids uuid[];\nbegin');
    execute definition;
  end loop;
end
$file_rules$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227090000', revision = null
    where singleton and contract = '20261227080000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
