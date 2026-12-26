-- Read the bill attached to the current reviewed cancellation without reopening the write request.
create function public.read_reviewed_final_bill_charge(
  p_household_id uuid, p_subscription_id uuid, p_plan_revision timestamptz, p_cancellation_date date
)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare
  viewer record;
  original_account uuid;
  saved_charge record;
  stale constant text := 'The subscription or its cancellation changed. Open the current schedule to review the final charge.';
  unavailable constant text := 'The account or bill is unavailable. Review the current schedule.';
begin
  if p_household_id is null or p_subscription_id is null or p_plan_revision is null or not isfinite(p_plan_revision)
    or p_cancellation_date is null or p_cancellation_date not between '1900-01-01' and '9999-12-31' then
    raise exception 'Review the current cancellation before checking its final charge.' using errcode = '22023';
  end if;

  select member.user_id, member.membership_token into viewer from public.family_bill_member(p_household_id) member;
  if not found then
    raise exception 'The current Bills workspace is unavailable.' using errcode = '42501';
  end if;

  select plan.account_id into original_account
  from public.recurring_bill_plans plan
  where plan.id = p_subscription_id and plan.household_id = p_household_id and plan.user_id = viewer.user_id
    and plan.state = 'tracked' and plan.classification = 'subscription' and plan.card_account_id is null
    and plan.updated_at = p_plan_revision and plan.cancellation_effective_date = p_cancellation_date;
  if not found then raise exception '%', stale using errcode = '40001'; end if;

  if original_account is not null and not exists (
    select 1 from public.accounts account where account.id = original_account and account.household_id = p_household_id
      and account.id in (select public.current_visible_account_ids()) and not account.is_hidden
  ) then raise exception '%', unavailable using errcode = '40001'; end if;

  select request.reader_id, request.household_id, request.membership_token, request.request_id, request.bill_id into saved_charge
  from public.reviewed_final_bill_charge_requests request
  where request.subscription_id = p_subscription_id and request.cancellation_date = p_cancellation_date
    and request.bill_id is not null;
  if not found then return null; end if;

  -- A surviving charge outside the current viewer or membership is unavailable.
  -- Do not mistake it for an empty slot and invite a duplicate save.
  if saved_charge.reader_id is distinct from viewer.user_id
    or saved_charge.household_id is distinct from p_household_id
    or saved_charge.membership_token is distinct from viewer.membership_token
    or saved_charge.bill_id is distinct from saved_charge.request_id
    or saved_charge.bill_id = p_subscription_id then
    raise exception '%', unavailable using errcode = '40001';
  end if;

  if not exists (
    select 1 from public.recurring_bill_plans bill
    where bill.id = saved_charge.bill_id and bill.household_id = p_household_id and bill.user_id = viewer.user_id
      and bill.state = 'tracked' and bill.card_account_id is null
      and (bill.account_id is null or exists (
        select 1 from public.accounts account where account.id = bill.account_id and account.household_id = p_household_id
          and account.id in (select public.current_visible_account_ids()) and not account.is_hidden
      ))
  ) then raise exception '%', unavailable using errcode = '40001'; end if;
  return saved_charge.bill_id;
end;
$$;

revoke all on function public.read_reviewed_final_bill_charge(uuid, uuid, timestamptz, date)
  from public, anon, authenticated, service_role;
grant execute on function public.read_reviewed_final_bill_charge(uuid, uuid, timestamptz, date)
  to authenticated;

-- A request can outlive its bill. Only a confirmed absence can allow the same ID to be retried.
create function public.check_reviewed_final_bill_charge_request(p_household_id uuid, p_request_id uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  scope record;
  viewer record;
  receipt record;
  unavailable constant text := 'Could not verify the final charge. Check your Bills workspace.';
begin
  if p_household_id is null or p_request_id is null then
    raise exception 'The pending final charge request is required.' using errcode = '22023';
  end if;
  -- Wait behind a save that is committing this request. A fresh snapshot after
  -- the writer's household lock prevents a pending receipt looking absent.
  select * into scope from public.lock_ledger_bulk_scope();
  if scope.household_id is distinct from p_household_id then
    raise exception '%', unavailable using errcode = '42501';
  end if;
  select member.user_id, member.membership_token into viewer from public.family_bill_member(p_household_id) member
    where member.membership_token = scope.membership_token;
  if not found then raise exception '%', unavailable using errcode = '42501'; end if;

  select request.household_id, request.membership_token, request.bill_id, request.subscription_id into receipt
  from public.reviewed_final_bill_charge_requests request
  where request.reader_id = viewer.user_id and request.request_id = p_request_id;
  if not found then return 'missing'; end if;
  if receipt.household_id is distinct from p_household_id or receipt.membership_token is distinct from viewer.membership_token then
    raise exception '%', unavailable using errcode = '40001';
  end if;
  if receipt.bill_id is null then return 'deleted'; end if;
  if receipt.bill_id <> p_request_id or receipt.subscription_id = p_request_id or not exists (
    select 1 from public.recurring_bill_plans bill
    where bill.id = receipt.bill_id and bill.household_id = p_household_id and bill.user_id = viewer.user_id
      and bill.state = 'tracked' and bill.card_account_id is null
      and (bill.account_id is null or exists (
        select 1 from public.accounts account where account.id = bill.account_id and account.household_id = p_household_id
          and account.id in (select public.current_visible_account_ids()) and not account.is_hidden
      ))
  ) then raise exception '%', unavailable using errcode = '40001'; end if;
  return 'saved';
end;
$$;

revoke all on function public.check_reviewed_final_bill_charge_request(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.check_reviewed_final_bill_charge_request(uuid, uuid) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226083000', revision = null
    where singleton and contract = '20261226075000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
