-- A rule still occupies one exact description per account. Conditions can
-- narrow that rule without creating competing order-dependent rules.
alter table public.transaction_rules
  add column match_direction text not null default 'any'
    check (match_direction in ('any','outflow','inflow')),
  add column match_min_cents bigint check (match_min_cents between 0 and 9007199254740991),
  add column match_max_cents bigint check (match_max_cents between 0 and 9007199254740991),
  add column match_currency text check (match_currency ~ '^[A-Z]{3}$'),
  add constraint transaction_rules_match_range_order check (match_min_cents <= match_max_cents),
  add constraint transaction_rules_match_range_currency check (
    (match_currency is null) = (match_min_cents is null and match_max_cents is null)
  );

create function public.transaction_rule_allowed_category(p_category_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select not exists (
    select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
    where category.id = p_category_id and category_group.type = 'transfer'
  );
$$;

update public.transaction_rules
set enabled = false
where enabled and not public.transaction_rule_allowed_category(category_id);

create function public.guard_transaction_rule_action()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.enabled and not public.transaction_rule_allowed_category(new.category_id) then
    raise exception 'Choose a non-transfer category for an automation rule' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger transaction_rules_guard_transfer_action
before insert or update of enabled, category_id on public.transaction_rules
for each row execute function public.guard_transaction_rule_action();

create function public.transaction_rule_matches(
  p_rule public.transaction_rules, p_description text, p_amount_cents bigint, p_currency text
)
returns boolean language sql stable set search_path = '' as $$
  select p_rule.enabled and (p_rule.merchant_id is not null or p_rule.category_id is not null)
    and nullif(btrim(p_description), '') is not null
    and p_rule.match_description_normalized = public.normalize_transaction_match(p_description)
    and (p_rule.match_direction = 'any' or (p_rule.match_direction = 'outflow' and p_amount_cents < 0)
      or (p_rule.match_direction = 'inflow' and p_amount_cents > 0))
    and (p_rule.match_currency is null or p_rule.match_currency = btrim(p_currency))
    and (p_rule.match_min_cents is null or abs(p_amount_cents::numeric) >= p_rule.match_min_cents)
    and (p_rule.match_max_cents is null or abs(p_amount_cents::numeric) <= p_rule.match_max_cents)
    and public.transaction_rule_allowed_category(p_rule.category_id);
$$;

create function public.update_transaction_rule_conditions(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_direction text,
  p_min_cents bigint, p_max_cents bigint, p_currency text
)
returns setof public.transaction_rules language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  account_currency text;
begin
  if not public.financial_mfa_authorized() then
    raise exception 'Verify your authenticator to access Mintea.' using errcode = '42501';
  end if;
  select account.currency::text into account_currency
  from public.transaction_rules rule
  join public.accounts account on account.id = rule.account_id and account.household_id = rule.household_id
  where rule.id = p_rule_id and account.id in (select public.current_visible_account_ids())
  for update of account;
  if not found then raise exception 'Rule not found' using errcode = 'P0002'; end if;

  select rule.* into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id in (select public.current_visible_account_ids()) for update;
  if not found or selected.updated_at is distinct from p_expected_updated_at then
    raise exception 'The rule changed. Refresh it before saving.' using errcode = '40001';
  end if;
  if p_direction is null or p_direction not in ('any','inflow','outflow')
    or p_min_cents not between 0 and 9007199254740991 or p_max_cents not between 0 and 9007199254740991
    or p_min_cents > p_max_cents
    or ((p_min_cents is not null or p_max_cents is not null) and p_currency is distinct from account_currency)
    or ((p_min_cents is null and p_max_cents is null) and p_currency is not null) then
    raise exception 'Enter a valid amount range in the account currency' using errcode = '22023';
  end if;
  return query update public.transaction_rules rule
    set match_direction = p_direction, match_min_cents = p_min_cents, match_max_cents = p_max_cents, match_currency = p_currency
    where rule.id = selected.id
    returning rule.*;
end;
$$;

-- Exclude split families altogether. Rewriting a split parent can make its
-- merchant disagree with the annotations on its separately reported children.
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
    and ((p_rule.merchant_id is not null and t.merchant_id is distinct from p_rule.merchant_id)
      or (p_rule.category_id is not null and t.category_id is distinct from p_rule.category_id));
$$;

revoke all on function public.transaction_rule_history_candidates(public.transaction_rules) from public, anon, authenticated;
create or replace function public.transaction_rule_history_preview(p_rule_id uuid)
returns table (account_name text, updated_at timestamptz, matched_transaction_count bigint)
language sql stable security definer set search_path = '' as $$
  select account.name, rule.updated_at, (select count(*) from public.transaction_rule_history_candidates(rule))
  from public.transaction_rules rule
  join public.accounts account on account.id = rule.account_id and account.household_id = rule.household_id
  where rule.id = p_rule_id and rule.enabled and public.financial_mfa_authorized()
    and account.id in (select public.current_visible_account_ids());
$$;

-- An older client cannot confirm an exact row set. Keep its preview readable
-- during rollout, while preventing the count-only write from applying changes.
create or replace function public.apply_transaction_rule_history(
  p_rule_id uuid, p_expected_updated_at timestamptz, p_expected_count bigint
)
returns bigint language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.transaction_rule_history_preview(p_rule_id)) then
    raise exception 'Rule not found' using errcode = 'P0002';
  end if;
  raise exception 'Reopen this rule in the current app and review its matching transactions.' using errcode = '40001';
end;
$$;

create table public.transaction_rule_history_reviews (
  rule_id uuid not null references public.transaction_rules(id) on delete cascade,
  reviewer_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  from_date date,
  through_date date,
  rule_updated_at timestamptz not null,
  reviewed_rows jsonb not null,
  expires_at timestamptz not null,
  applied_count integer,
  primary key (rule_id, reviewer_id)
);
alter table public.transaction_rule_history_reviews enable row level security;
create policy financial_mfa_gate on public.transaction_rule_history_reviews as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on public.transaction_rule_history_reviews from public, anon, authenticated;

create function public.review_transaction_rule_history(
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
    select * from public.transaction_rule_history_candidates(selected) t
      where (p_from is null or t.date >= p_from) and (p_through is null or t.date <= p_through)
      order by t.date desc, t.id limit 251
  )
  select count(*)::integer, coalesce(jsonb_agg(jsonb_build_array(t.id, extract(epoch from t.updated_at)) order by t.id), '[]'::jsonb),
    (select coalesce(jsonb_agg(jsonb_build_object(
      'id', sample.id, 'date', sample.date, 'description', sample.description,
      'amount_cents', sample.amount_cents, 'currency', sample.currency,
      'merchant_name', merchant.name, 'category_name', category.name
    ) order by sample.date desc, sample.id), '[]'::jsonb)
    from (select * from matching order by date desc, id limit 5) sample
    left join public.merchants merchant on merchant.id = sample.merchant_id and merchant.household_id = sample.household_id
      and merchant.account_id = sample.account_id
    left join public.categories category on category.id = sample.category_id and category.household_id = sample.household_id)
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

create function public.apply_reviewed_transaction_rule_history(p_rule_id uuid, p_review_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  selected public.transaction_rules%rowtype;
  reviewer uuid := auth.uid();
  reviewed public.transaction_rule_history_reviews%rowtype;
  target_account uuid;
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
  select rule.* into selected from public.transaction_rules rule
    where rule.id = p_rule_id and rule.account_id = target_account for update;

  select review.* into reviewed from public.transaction_rule_history_reviews review
    where review.id = p_review_id and review.rule_id = p_rule_id
      and review.reviewer_id = reviewer and review.household_id = selected.household_id for update;
  if not found then raise exception 'Preview these transactions again before applying the rule.' using errcode = '40001'; end if;
  if reviewed.applied_count is not null then return reviewed.applied_count; end if;
  if not selected.enabled or reviewed.expires_at <= clock_timestamp() or selected.updated_at is distinct from reviewed.rule_updated_at then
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
  select coalesce(jsonb_agg(jsonb_build_array(t.id, extract(epoch from t.updated_at)) order by t.id), '[]'::jsonb), array_agg(t.id)
  into versions, ids from candidate t;
  if versions is distinct from reviewed.reviewed_rows then
    raise exception 'The matching transactions changed. Preview them again.' using errcode = '40001';
  end if;

  update public.transactions t set merchant_id = coalesce(selected.merchant_id, t.merchant_id),
    merchant_overridden = selected.merchant_id is not null or t.merchant_overridden,
    category_id = coalesce(selected.category_id, t.category_id)
    where t.id = any(ids);
  get diagnostics modified = row_count;
  update public.transaction_rules rule
    set historical_application_count = historical_application_count + modified, last_applied_at = statement_timestamp()
    where rule.id = selected.id;
  update public.transaction_rule_history_reviews review set applied_count = modified where review.id = reviewed.id;
  return modified;
end;
$$;

create function public.transaction_rule_suggestions()
returns table (account_name text, transaction_id uuid, bank_description text, observed_count integer, merchant_name text)
language sql stable security definer set search_path = '' as $$
  with repeated as (
    select t.account_id, public.normalize_transaction_match(t.original_description) as normalized,
      (array_agg(t.id order by t.date desc, t.id))[1] as transaction_id,
      (array_agg(t.original_description order by t.date desc, t.id))[1] as bank_description,
      (array_agg(m.name order by t.date desc, t.id))[1] as merchant_name,
      count(*)::integer as observed_count, max(t.date) as last_date
    from public.transactions t
    join public.merchants m on m.id = t.merchant_id and m.account_id = t.account_id and m.household_id = t.household_id
    where public.financial_mfa_authorized() and t.account_id in (select public.current_visible_account_ids())
      and t.plaid_transaction_id is not null and t.merchant_overridden and not t.needs_review
      and t.date >= current_date - 120 and coalesce(btrim(t.original_description), '') <> ''
      and t.deleted_at is null and not t.is_pending and not t.is_hidden and not t.has_splits and t.parent_id is null
      and t.transfer_pair_id is null and public.transaction_rule_allowed_category(t.category_id)
      and coalesce(t.plaid_category->>'primary', '') not in ('TRANSFER_IN', 'TRANSFER_OUT')
    group by t.account_id, public.normalize_transaction_match(t.original_description)
    having count(*) >= 2 and count(distinct t.merchant_id) = 1 and count(distinct coalesce(t.category_id::text, '')) = 1
  )
  select account.name, repeated.transaction_id, repeated.bank_description, repeated.observed_count, repeated.merchant_name
  from repeated join public.accounts account on account.id = repeated.account_id
  where not exists (select 1 from public.transaction_rules rule where rule.account_id = repeated.account_id
    and rule.match_description_normalized = repeated.normalized)
  order by repeated.observed_count desc, repeated.last_date desc, repeated.transaction_id
  limit 6;
$$;

revoke all on function public.update_transaction_rule_conditions(uuid, timestamptz, text, bigint, bigint, text),
  public.review_transaction_rule_history(uuid,date,date), public.apply_reviewed_transaction_rule_history(uuid,uuid),
  public.transaction_rule_suggestions() from public, anon;
grant execute on function public.update_transaction_rule_conditions(uuid, timestamptz, text, bigint, bigint, text),
  public.review_transaction_rule_history(uuid,date,date), public.apply_reviewed_transaction_rule_history(uuid,uuid),
  public.transaction_rule_suggestions() to authenticated;
