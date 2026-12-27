-- Every household receives the same category. Adding a shared category on
-- the first private import would tell other members that an import occurred.
create function mintea_statement_import.seed_card_credits()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.is_system and new.system_key = 'uncategorized' then
    insert into public.categories (household_id, group_id, name, display_order, system_key, is_system)
    select new.household_id, bucket.id, 'Refunds & credits', 2, 'card_refund', true
    from public.category_groups bucket
    where bucket.id = new.group_id and bucket.household_id = new.household_id and bucket.type = 'expense'
    on conflict (household_id, system_key) do nothing;
  end if;
  return null;
end;
$$;
revoke all on function mintea_statement_import.seed_card_credits() from public, anon, authenticated, service_role;
create trigger seed_card_credits after insert on public.categories
  for each row execute function mintea_statement_import.seed_card_credits();

-- Preserve custom names and assignments. Prefer the expense group with
-- Uncategorized, even if the group has been renamed.
insert into public.categories (household_id, group_id, name, display_order, system_key, is_system)
select distinct on (bucket.household_id) bucket.household_id, bucket.id, 'Refunds & credits', 2, 'card_refund', true
from public.category_groups bucket
left join public.categories fallback on fallback.household_id = bucket.household_id and fallback.group_id = bucket.id
  and fallback.system_key = 'uncategorized' and fallback.is_system
where bucket.type = 'expense'
order by bucket.household_id, fallback.id is null, bucket.display_order, bucket.id
on conflict (household_id, system_key) do nothing;

-- Joining a Family compares the original household to this exact template.
-- Recompute it from the signup path, never from a member's edited categories.
do $refresh$
declare
  bootstrap uuid;
begin
  insert into public.households (name) values ('Signup template') returning id into bootstrap;
  perform public.seed_default_categories(bootstrap);
  update public.family_bootstrap_category_configuration
    set configuration = public.household_category_configuration(bootstrap)
    where singleton;
  if not found then raise exception 'Missing Family signup category template'; end if;
  delete from public.households where id = bootstrap;
end
$refresh$;

-- Use the issuer's explicit Payment row type. A merchant description or a
-- positive amount alone cannot distinguish a payment from a refund.
create function public.import_reviewed_apple_card(
  p_account_id uuid, p_currency text, p_rows jsonb, p_format text, p_reader_id uuid, p_request_id uuid,
  p_destination jsonb, p_approved_lines integer[] default null, p_reviewed_possible_lines integer[] default null,
  p_override_lines integer[] default null, p_reviewed_pending_lines integer[] default null,
  p_previous_request_id uuid default null
)
returns table (
  new_lines integer[], exact_match_lines integer[], possible_match_lines integer[],
  pending_match_lines integer[], pending_match_deadlines jsonb, inserted_count integer, preview_changed boolean,
  statement_saved boolean
)
language plpgsql security invoker set search_path = '' as $$
declare
  preview record;
  card_household uuid;
  payment_category uuid;
  credit_category uuid;
  expected integer[];
  review_key uuid;
  approval_hash bytea;
  written integer;
begin
  if p_format is distinct from 'apple-card' then
    raise exception 'Choose an Apple Card statement.' using errcode = '22023';
  end if;
  -- The shared matcher verifies MFA, the signed-in owner, account, payment
  -- currency, dates, pending holds, previous requests and the exact input
  -- digest. Its account lock lasts through the insert and receipt below.
  select * into strict preview from public.import_reviewed_bank_statement(
    p_account_id, p_currency, p_rows, p_format, p_reader_id, p_request_id, p_destination,
    p_previous_request_id => p_previous_request_id
  );
  if exists (
    select 1 from jsonb_array_elements(p_rows) as r(value)
    where r.value ? 'card_payment' and (
      r.value->'card_payment' is distinct from 'true'::jsonb or (r.value->>'amount_cents')::numeric <= 0
    )
  ) then
    raise exception 'Check the type and amount of each card payment.' using errcode = '22023';
  end if;

  if p_approved_lines is null then
    return query select preview.new_lines, preview.exact_match_lines, preview.possible_match_lines,
      preview.pending_match_lines, preview.pending_match_deadlines, preview.inserted_count,
      preview.preview_changed, preview.statement_saved;
    return;
  end if;
  approval_hash := sha256(convert_to(jsonb_build_array(
    p_approved_lines, p_reviewed_possible_lines, p_reviewed_pending_lines, p_override_lines
  )::text, 'UTF8'));
  if preview.statement_saved then
    -- A lost response must not apply a second category assignment or write.
    select cardinality(receipt.inserted_lines) into written from mintea_statement_import.receipts receipt
    where receipt.reader_id = p_reader_id and receipt.request_id = p_request_id
      and receipt.account_id = p_account_id and receipt.approval_digest = approval_hash;
    if not found then
      raise exception 'This statement request has already been used. Review the import again.' using errcode = '40001';
    end if;
    return query select preview.new_lines, preview.exact_match_lines, preview.possible_match_lines,
      preview.pending_match_lines, preview.pending_match_deadlines, written, false, true;
    return;
  end if;

  expected := array(select distinct line from unnest(preview.new_lines || p_override_lines) entry(line) order by line);
  if p_override_lines is null or p_approved_lines is distinct from expected
    or p_reviewed_possible_lines is distinct from preview.possible_match_lines
    or p_reviewed_pending_lines is distinct from preview.pending_match_lines
    or not (p_override_lines <@ preview.possible_match_lines)
    or cardinality(p_override_lines) <> (select count(distinct line) from unnest(p_override_lines) entry(line))
    or cardinality(expected) = 0 then
    return query select preview.new_lines, preview.exact_match_lines, preview.possible_match_lines,
      preview.pending_match_lines, preview.pending_match_deadlines, 0, true, false;
    return;
  end if;

  select account.household_id into strict card_household from public.accounts account
    where account.id = p_account_id and account.owner_user_id = p_reader_id;
  if exists (
    select 1 from jsonb_to_recordset(p_rows) r(line integer, card_payment boolean)
    join unnest(expected) approved(line) using (line) where r.card_payment
  ) then
    select category.id into payment_category from public.categories category
    join public.category_groups bucket on bucket.id = category.group_id and bucket.household_id = card_household
    where category.household_id = card_household and category.system_key = 'credit_card_payment'
      and category.is_system and bucket.type = 'transfer'
    for share of category, bucket nowait;
    if not found then
      raise exception 'The Credit Card Payment transfer category is unavailable. Move it to a transfer group in Categories, or choose the file again and skip payments.' using errcode = '40001';
    end if;
  end if;
  -- Wallet accepts only purchases, payments and refunds/credits. A positive
  -- nonpayment is an expense credit, even when its memo says PAYMENT.
  if exists (
    select 1 from jsonb_to_recordset(p_rows) r(line integer, amount_cents bigint, card_payment boolean)
    join unnest(expected) approved(line) using (line) where r.amount_cents > 0 and r.card_payment is not true
  ) then
    select category.id into credit_category from public.categories category
    join public.category_groups bucket on bucket.id = category.group_id and bucket.household_id = card_household
    where category.household_id = card_household and category.system_key = 'card_refund'
      and category.is_system and bucket.type = 'expense'
    for share of category, bucket nowait;
    if not found then
      raise exception 'Refunds & credits needs an expense group. Check Categories, or choose the file again and skip refunds and credits.' using errcode = '40001';
    end if;
  end if;
  if p_previous_request_id is not null then
    select receipt.review_id into strict review_key from mintea_statement_import.receipts receipt
    where receipt.reader_id = p_reader_id and receipt.request_id = p_previous_request_id
      and receipt.account_id = p_account_id;
  end if;
  insert into mintea_statement_import.receipts (
    reader_id, household_id, request_id, previous_request_id, review_id, account_id, input_digest, approval_digest, inserted_lines
  ) values (
    p_reader_id, card_household, p_request_id, p_previous_request_id, coalesce(review_key, p_request_id), p_account_id,
    sha256(convert_to(jsonb_build_array(p_account_id, p_currency, p_format, p_destination, p_rows)::text, 'UTF8')),
    approval_hash, expected
  );
  insert into public.transactions (
    household_id, account_id, date, amount_cents, currency, description, original_description,
    is_hidden, needs_review, category_id, category_overridden
  )
  select card_household, p_account_id, r.date, r.amount_cents, p_currency, btrim(r.description),
    coalesce(nullif(btrim(r.original_description), ''), btrim(r.description)), coalesce(r.hidden, false), true,
    case when r.card_payment then payment_category when r.amount_cents > 0 then credit_category end,
    r.amount_cents > 0
  from jsonb_to_recordset(p_rows) r(line integer, date date, amount_cents bigint, description text,
    original_description text, hidden boolean, card_payment boolean)
  join unnest(expected) approved(line) using (line);
  get diagnostics written = row_count;
  if written <> cardinality(expected) then
    raise exception 'The reviewed rows changed. Review the statement again.' using errcode = '40001';
  end if;
  return query select preview.new_lines, preview.exact_match_lines, preview.possible_match_lines,
    preview.pending_match_lines, preview.pending_match_deadlines, written, false, true;
end;
$$;
revoke all on function public.import_reviewed_apple_card(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.import_reviewed_apple_card(uuid,text,jsonb,text,uuid,uuid,jsonb,integer[],integer[],integer[],integer[],uuid)
  to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226002000', revision = null
    where singleton and contract = '20261226000500';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
