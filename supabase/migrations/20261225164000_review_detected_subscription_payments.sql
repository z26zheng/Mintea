-- Later renewals on private subscriptions tracked from estimates can be reviewed.
-- The original evidence stays associated with the subscription that saved it.
create or replace function public.reviewed_bill_payment_evidence(
  plan public.recurring_bill_plans, occurrence public.recurring_bill_occurrences, account public.accounts,
  payment public.transactions, p_nominal_date date, p_membership_token uuid, p_timezone text, p_allow_ignored boolean
)
returns setof public.reviewed_bill_payment_proof language sql stable set search_path = '' set timezone = 'UTC'
as $$
  select plan.id, p_nominal_date, payment.id, payment.date, -payment.amount_cents,
    plan.updated_at, occurrence.updated_at, payment.updated_at,
    encode(sha256(convert_to(jsonb_build_array(plan.id, p_nominal_date, due.date, plan.updated_at,
      occurrence.updated_at, account.id, account.updated_at, payment.id, payment.updated_at,
      p_membership_token, p_timezone, -payment.amount_cents)::text, 'UTF8')), 'hex'),
    payment.description
  from lateral (select public.reviewed_bill_payment_amount(plan, p_nominal_date) as cents) expected
  cross join lateral (select coalesce(occurrence.moved_date, p_nominal_date) as date) due
  cross join lateral (select plan.classification = 'subscription' and plan.source_payment_id is not null as detected) subscription
  cross join lateral (
    -- The original match required an exact amount and an eligible payee.
    -- Keep the same receipt when the price changes or the anchor ages out.
    select subscription.detected and exists (
      select 1 from public.reviewed_bill_payment_matches matched
      where matched.reader_id = plan.user_id and matched.household_id = plan.household_id
        and matched.membership_token = p_membership_token and matched.account_id = account.id
        and matched.bill_id = plan.id and matched.nominal_date = p_nominal_date
        and matched.payment_id = payment.id and matched.payment_revision = payment.updated_at
        and ((matched.retired_at is null and matched.occurrence_revision is not distinct from occurrence.updated_at)
          or p_allow_ignored)
    ) as recorded
  ) confirmation
  where expected.cents is not null and coalesce(occurrence.status, 'expected') = 'expected'
    and (plan.cancellation_effective_date is null
      or greatest(p_nominal_date, due.date) < plan.cancellation_effective_date)
    and account.id = plan.account_id and account.owner_user_id = plan.user_id
    and account.household_id = plan.household_id and account.visibility = 'private'
    and not account.is_hidden and account.deleted_at is null and account.merged_into_account_id is null
    and account.type <> 'real_estate' and upper(btrim(account.currency)) = plan.currency
    and payment.account_id = account.id and payment.household_id = plan.household_id
    and payment.date between due.date - 7 and due.date + 7
    and payment.date <= (statement_timestamp() at time zone p_timezone)::date
    and payment.amount_cents between -1000000000000 and -1 and upper(btrim(payment.currency)) = plan.currency
    and (payment.amount_cents = -expected.cents or confirmation.recorded)
    and payment.deleted_at is null and not payment.is_pending and not payment.is_hidden
    and payment.parent_id is null and payment.transfer_pair_id is null
    and (p_allow_ignored or not (payment.id = any(coalesce(occurrence.ignored_payment_ids, '{}'::uuid[]))))
    and (not subscription.detected or (
      not payment.has_splits
      and (confirmation.recorded or (
        not exists (
          select 1 from public.recurring_bill_plans saved
          where saved.user_id = plan.user_id and saved.household_id = plan.household_id
            and saved.account_id = account.id and saved.currency = plan.currency
            and payment.id = any(saved.evidence_ids)
        )
        and exists (
          select 1 from public.reviewed_bill_inference_payee(payment) renewal
          where renewal.payee_key = plan.cancellation_payee_key or exists (
            select 1
            from (
              select unnest(plan.evidence_ids) as payment_id, null::timestamptz as revision, null::date as due_date
              union all
              -- Check the earlier journal entry directly. Reading its proof
              -- here would recurse through this same function.
              select prior.payment_id, prior.payment_revision, coalesce(mark.moved_date, prior.nominal_date)
              from public.reviewed_bill_payment_matches prior
              left join public.recurring_bill_occurrences mark on mark.bill_id = prior.bill_id
                and mark.nominal_date = prior.nominal_date
              where prior.reader_id = plan.user_id and prior.household_id = plan.household_id
                and prior.membership_token = p_membership_token and prior.account_id = account.id
                and prior.bill_id = plan.id and prior.nominal_date < p_nominal_date
                and prior.retired_at is null and mark.updated_at is not distinct from prior.occurrence_revision
                and coalesce(mark.status, 'expected') = 'expected'
                and not (prior.payment_id = any(coalesce(mark.ignored_payment_ids, '{}'::uuid[])))
                and public.reviewed_bill_payment_amount(plan, prior.nominal_date) is not null
                and (plan.cancellation_effective_date is null
                  or greatest(prior.nominal_date, mark.moved_date) < plan.cancellation_effective_date)
            ) evidence
            join public.transactions observed on observed.id = evidence.payment_id
            cross join lateral public.reviewed_bill_inference_payee(observed) source
            where source.payee_key = renewal.payee_key
              and observed.household_id = plan.household_id and observed.account_id = account.id
              and observed.date between ((statement_timestamp() at time zone p_timezone)::date - interval '37 months')::date
                and (statement_timestamp() at time zone p_timezone)::date
              and upper(btrim(observed.currency)) = plan.currency and observed.amount_cents < 0
              and observed.deleted_at is null and not observed.is_pending and not observed.is_hidden
              and observed.parent_id is null and not observed.has_splits and observed.transfer_pair_id is null
              and (evidence.revision is null or (
                observed.updated_at = evidence.revision and observed.date < payment.date
                and observed.amount_cents >= -1000000000000
                and observed.date between evidence.due_date - 7 and evidence.due_date + 7
              ))
              and (observed.category_id is null or exists (
                select 1 from public.categories category
                join public.category_groups category_group on category_group.id = category.group_id
                where category.id = observed.category_id and category.household_id = plan.household_id
                  and category_group.household_id = plan.household_id and category_group.type = 'expense'
              ))
          )
        )
      ))
    ))
    and (payment.category_id is null or exists (
      select 1 from public.categories category join public.category_groups category_group on category_group.id = category.group_id
      where category.id = payment.category_id and category.household_id = plan.household_id
        and category_group.household_id = plan.household_id and category_group.type = 'expense'
    ));
$$;

create or replace function public.retire_reviewed_bill_payment_matches()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'accounts' then
    update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
      where match.account_id = old.id and match.retired_at is null;
  elsif tg_table_name = 'recurring_bill_occurrences' then
    if tg_op <> 'INSERT' then
      update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
        where match.bill_id = old.bill_id and match.nominal_date = old.nominal_date and match.retired_at is null;
    end if;
    if tg_op <> 'DELETE' then
      update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
        where match.bill_id = new.bill_id and match.nominal_date = new.nominal_date and match.retired_at is null;
    end if;
  else
    update public.reviewed_bill_payment_matches match set retired_at = clock_timestamp()
      where match.bill_id = old.id and match.retired_at is null and (
        (old.user_id, old.household_id, old.account_id, old.card_account_id, old.currency, old.state,
          old.cadence, old.anchor_date, old.month_anchor_day, old.classification, old.name, old.source_payment_id)
        is distinct from
        (new.user_id, new.household_id, new.account_id, new.card_account_id, new.currency, new.state,
          new.cadence, new.anchor_date, new.month_anchor_day, new.classification, new.name, new.source_payment_id)
        or (old.cancellation_effective_date is distinct from new.cancellation_effective_date
          and new.cancellation_effective_date <= greatest(match.nominal_date, (
            select occurrence.moved_date from public.recurring_bill_occurrences occurrence
            where occurrence.bill_id = match.bill_id and occurrence.nominal_date = match.nominal_date
          )))
        or (not (new.classification = 'subscription' and new.source_payment_id is not null)
          and public.reviewed_bill_payment_amount(old, match.nominal_date)
            is distinct from public.reviewed_bill_payment_amount(new, match.nominal_date))
      );
  end if;
  return null;
end;
$$;

-- Retain the amount edit boundary for detected plans so older ledger rows
-- remain visible without proposing a change back to a previous price.
create or replace function public.record_manual_subscription_price()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  effective_from date;
begin
  if tg_op = 'INSERT' then
    new.subscription_price_history := '[]';
    return new;
  end if;

  if new.classification <> 'subscription' or new.card_account_id is not null
    or (new.user_id, new.household_id, new.currency, new.cadence, new.anchor_date,
        coalesce(new.month_anchor_day, extract(day from new.anchor_date)::smallint), new.classification,
        new.source_payment_id, new.card_account_id)
    is distinct from
       (old.user_id, old.household_id, old.currency, old.cadence, old.anchor_date,
        coalesce(old.month_anchor_day, extract(day from old.anchor_date)::smallint), old.classification,
        old.source_payment_id, old.card_account_id) then
    new.subscription_price_history := '[]';
    return new;
  end if;

  -- The account-deletion trigger can detach the schedule and rename it to
  -- avoid a collision. The price history contains dates and amounts only.
  if new.source_payment_id is null and old.account_id is not null and new.account_id is null and new.state = 'hidden'
    and new.cancellation_payee_key is null and new.amount_cents = old.amount_cents
    and current_user not in ('anon', 'authenticated', 'service_role') and pg_trigger_depth() > 1 then
    if exists (
      select 1 from public.accounts account
      join public.account_deletion_requests request
        on request.household_id = account.household_id and request.user_id = account.owner_user_id
      where account.id = old.account_id and account.household_id = old.household_id
        and account.owner_user_id <> old.user_id
        and request.outcome = 'left-household' and request.database_completed_at is null
    ) then
      new.subscription_price_history := old.subscription_price_history;
      return new;
    end if;
  end if;

  -- An unlinked schedule can carry earlier prices only when the system has
  -- detached it. Retain those prices on restore and reset them on relink.
  if new.account_id is distinct from old.account_id
    or public.recurring_bill_normalized_payee(new.name) <> public.recurring_bill_normalized_payee(old.name)
    or (new.account_id is null and old.subscription_price_history = '[]'::jsonb) then
    new.subscription_price_history := '[]';
    return new;
  end if;

  -- The manual review RPC can supply a nominal boundary from its validated charge.
  -- Clients can edit the amount directly but cannot write price history.
  if new.source_payment_id is null and current_user not in ('anon', 'authenticated', 'service_role') then
    effective_from := (new.subscription_price_history ->> 'reviewed_effective_from')::date;
  end if;
  new.subscription_price_history := old.subscription_price_history;
  if new.amount_cents = old.amount_cents then return new; end if;
  if effective_from is null then
    select (statement_timestamp() at time zone household.timezone)::date
      into effective_from from public.households household where household.id = old.household_id;
  end if;

  if effective_from > coalesce((old.subscription_price_history -> -1 ->> 'before')::date,
      case when new.source_payment_id is null then old.anchor_date else date '1900-01-01' end) then
    new.subscription_price_history := old.subscription_price_history ||
      jsonb_build_array(jsonb_build_object('before', effective_from, 'amount_cents', old.amount_cents));
  end if;
  return new;
end;
$$;

-- These are internal proof and trigger functions. Keep the same access
-- even on installations with additional default function privileges.
revoke all on function
  public.reviewed_bill_payment_evidence(public.recurring_bill_plans, public.recurring_bill_occurrences,
    public.accounts, public.transactions, date, uuid, text, boolean),
  public.retire_reviewed_bill_payment_matches(),
  public.record_manual_subscription_price()
  from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225164000', revision = null
    where singleton and contract = '20261225161000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
