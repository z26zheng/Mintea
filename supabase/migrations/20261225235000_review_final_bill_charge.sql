-- Keep the one-time charge and the reviewed cancellation in one transaction.
create table public.reviewed_final_bill_charge_requests (
  reader_id uuid not null,
  household_id uuid not null,
  membership_token uuid not null,
  request_id uuid not null,
  subscription_id uuid not null,
  cancellation_date date not null,
  bill_id uuid references public.recurring_bill_plans(id) on delete set null,
  payload_digest bytea not null,
  primary key (reader_id, request_id),
  foreign key (household_id, reader_id) references public.household_members(household_id, user_id) on delete cascade
);
create unique index reviewed_final_bill_charge_one_live_bill
  on public.reviewed_final_bill_charge_requests (subscription_id, cancellation_date) where bill_id is not null;
create index reviewed_final_bill_charge_bill on public.reviewed_final_bill_charge_requests (bill_id) where bill_id is not null;
create index reviewed_final_bill_charge_member on public.reviewed_final_bill_charge_requests (household_id, reader_id);
alter table public.reviewed_final_bill_charge_requests enable row level security;
-- Keep the standard financial assurance check even on private receipt
-- tables. This restrictive policy grants no direct access.
create policy financial_mfa_gate on public.reviewed_final_bill_charge_requests as restrictive for all to authenticated
  using ((select public.financial_mfa_authorized())) with check ((select public.financial_mfa_authorized()));
revoke all on table public.reviewed_final_bill_charge_requests from public, anon, authenticated, service_role;

create function public.save_reviewed_final_bill_charge(
  p_household_id uuid, p_request_id uuid, p_subscription_id uuid, p_plan_revision timestamptz,
  p_cancellation_date date, p_name text, p_amount_cents bigint, p_currency text,
  p_due_date date, p_account_id uuid
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  reader uuid := auth.uid();
  scope record;
  original_account uuid;
  saved_account uuid;
  subscription public.recurring_bill_plans%rowtype;
  previous public.reviewed_final_bill_charge_requests%rowtype;
  payload bytea;
  stale constant text := 'The subscription or its cancellation changed. Open the current schedule to review the final charge.';
  unavailable constant text := 'The account or bill is unavailable. Review the current schedule.';
begin
  if p_household_id is null or p_request_id is null or p_subscription_id is null or p_request_id = p_subscription_id
    or p_plan_revision is null or not isfinite(p_plan_revision)
    or p_cancellation_date is null or p_cancellation_date not between '1900-01-01' and '9999-12-31'
    or p_due_date is null or p_due_date not between p_cancellation_date and '9999-12-31'
    or p_name is null or length(btrim(p_name)) not between 1 and 120
    or p_amount_cents is null or p_amount_cents not between 1 and 1000000000000
    or p_currency is null or p_currency !~ '^[A-Z]{3}$'
  then raise exception 'Review the final charge name, date, currency, and amount.' using errcode = '22023'; end if;

  select * into scope from public.lock_ledger_bulk_scope();
  if scope.household_id is distinct from p_household_id then
    raise exception 'The current Bills workspace is unavailable.' using errcode = '42501';
  end if;
  payload := sha256(convert_to(jsonb_build_array(p_subscription_id, extract(epoch from p_plan_revision),
    p_cancellation_date, btrim(p_name), p_amount_cents, p_currency, p_due_date, p_account_id)::text, 'UTF8'));

  select plan.account_id into original_account from public.recurring_bill_plans plan
  where plan.id = p_subscription_id and plan.user_id = reader and plan.household_id = p_household_id;
  if not found then raise exception '%', stale using errcode = '40001'; end if;

  select request.* into previous from public.reviewed_final_bill_charge_requests request
  where request.reader_id = reader and request.request_id = p_request_id;
  if found then
    if previous.household_id <> p_household_id or previous.membership_token <> scope.membership_token
      or previous.payload_digest is distinct from payload or previous.bill_id is null then
      raise exception 'This final charge request has already been used. Check the saved schedule.' using errcode = '40001';
    end if;
    select plan.account_id into saved_account from public.recurring_bill_plans plan
    where plan.id = previous.bill_id and plan.user_id = reader and plan.household_id = p_household_id;
    if not found then raise exception '%', unavailable using errcode = '40001'; end if;
  end if;

  -- Use account-before-plan locking for account moves, visibility edits and deletion.
  perform 1 from public.accounts account
  where account.id in (original_account, p_account_id, saved_account) and account.household_id = p_household_id
    and account.id in (select public.current_visible_account_ids())
  order by account.id for share;
  select plan.* into subscription from public.recurring_bill_plans plan
  where plan.id = p_subscription_id and plan.user_id = reader and plan.household_id = p_household_id
  for update;
  if not found or subscription.account_id is distinct from original_account then
    raise exception '%', stale using errcode = '40001';
  end if;
  if original_account is not null and not exists (
    select 1 from public.accounts account where account.id = original_account and account.household_id = p_household_id
      and account.id in (select public.current_visible_account_ids()) and not account.is_hidden
  ) then raise exception '%', unavailable using errcode = '40001'; end if;

  if previous.request_id is not null then
    -- Confirm a committed result by ID while it remains visible to the same reader.
    perform 1 from public.recurring_bill_plans plan
    where plan.id = previous.bill_id and plan.user_id = reader and plan.household_id = p_household_id
      and plan.account_id is not distinct from saved_account
      and (saved_account is null or saved_account in (select public.current_visible_account_ids()))
    for share;
    if not found then raise exception '%', unavailable using errcode = '40001'; end if;
    return previous.bill_id;
  end if;

  if subscription.state <> 'tracked' or subscription.classification <> 'subscription' or subscription.card_account_id is not null
    or subscription.updated_at is distinct from p_plan_revision
    or subscription.cancellation_effective_date is distinct from p_cancellation_date then
    raise exception '%', stale using errcode = '40001';
  end if;
  if p_account_id is not null and not exists (
    select 1 from public.accounts account where account.id = p_account_id and account.household_id = p_household_id
      and account.id in (select public.current_visible_account_ids()) and not account.is_hidden and account.type <> 'real_estate'
  ) then raise exception '%', unavailable using errcode = '40001'; end if;
  if exists (
    select 1 from public.reviewed_final_bill_charge_requests request
    where request.subscription_id = p_subscription_id and request.cancellation_date = p_cancellation_date
      and request.bill_id is not null
  ) then raise exception 'A final charge already exists for this cancellation. Find it in Manage.' using errcode = '23505'; end if;

  insert into public.recurring_bill_plans (id, household_id, user_id, account_id, name, amount_cents, currency,
    cadence, anchor_date, classification, state)
  values (p_request_id, p_household_id, reader, p_account_id, btrim(p_name), p_amount_cents, p_currency,
    'once', p_due_date, 'bill', 'tracked');
  insert into public.reviewed_final_bill_charge_requests (reader_id, household_id, membership_token, request_id,
    subscription_id, cancellation_date, bill_id, payload_digest)
  values (reader, p_household_id, scope.membership_token, p_request_id,
    p_subscription_id, p_cancellation_date, p_request_id, payload);
  return p_request_id;
end;
$$;

revoke all on function public.save_reviewed_final_bill_charge(uuid, uuid, uuid, timestamptz, date, text, bigint, text, date, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.save_reviewed_final_bill_charge(uuid, uuid, uuid, timestamptz, date, text, bigint, text, date, uuid)
  to authenticated;
do $release$
begin
  update mintea_deploy.backend set contract = '20261225235000', revision = null
    where singleton and contract = '20261225231000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
