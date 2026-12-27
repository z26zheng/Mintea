-- Match the reviewed membership instances before creating a Family-visible
-- account. The household lock also serializes invitation acceptance and exit.
create function public.check_new_account_sharing_audience(
  p_household_id uuid, p_request_id text, p_expected_readers uuid[], p_property boolean
)
returns void language plpgsql set search_path = '' as $$
declare
  reader uuid := auth.uid();
  current_readers uuid[];
begin
  if not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your authenticator before sharing an account.' using errcode = '42501';
  end if;
  perform 1 from public.profiles profile where profile.id = reader and profile.household_id = p_household_id for share;
  if not found then raise exception 'The current household could not be verified. Reopen the account form.' using errcode = '42501'; end if;
  perform 1 from public.households household where household.id = p_household_id for no key update;
  if not found or not exists (
    select 1 from public.household_members member where member.household_id = p_household_id and member.user_id = reader
  ) then
    raise exception 'The current household could not be verified. Reopen the account form.' using errcode = '42501';
  end if;

  -- The original create functions still match the full payload on retry.
  -- Once a request has committed, replaying it cannot share a new account.
  perform 1 from public.accounts account where account.household_id = p_household_id and account.owner_user_id = reader
    and case when p_property then account.property_create_request_id else account.manual_create_request_id end = p_request_id
    for key share;
  if found then return; end if;

  select coalesce(array_agg(member.membership_token order by member.membership_token), '{}'::uuid[]) into current_readers
  from public.household_members member where member.household_id = p_household_id and member.user_id <> reader;
  if p_expected_readers is distinct from current_readers then
    raise exception 'Family membership changed or was not reviewed. Review who can see this account before sharing.' using errcode = '40001';
  end if;
end;
$$;
revoke all on function public.check_new_account_sharing_audience(uuid, text, uuid[], boolean) from public, anon, authenticated;

alter function public.create_manual_account_in_currency(uuid, text, text, public.account_type, boolean, bigint, text, text, text, text)
  rename to create_manual_account_in_currency_internal;
revoke all on function public.create_manual_account_in_currency_internal(uuid, text, text, public.account_type, boolean, bigint, text, text, text, text)
  from public, anon, authenticated;

create function public.create_manual_account_in_currency(
  p_household_id uuid, p_request_id text, p_name text, p_type public.account_type,
  p_is_asset boolean, p_balance_cents bigint, p_currency text, p_visibility text,
  p_expected_default_currency text, p_subtype text default null, p_expected_readers uuid[] default null
)
returns setof public.accounts language plpgsql security definer set search_path = '' as $$
begin
  if p_visibility = 'family' then
    perform public.check_new_account_sharing_audience(p_household_id, p_request_id, p_expected_readers, false);
  end if;
  return query select * from public.create_manual_account_in_currency_internal(
    p_household_id, p_request_id, p_name, p_type, p_is_asset, p_balance_cents, p_currency, p_visibility,
    p_expected_default_currency, p_subtype
  );
end;
$$;
revoke all on function public.create_manual_account_in_currency(uuid, text, text, public.account_type, boolean, bigint, text, text, text, text, uuid[])
  from public, anon, authenticated;
grant execute on function public.create_manual_account_in_currency(uuid, text, text, public.account_type, boolean, bigint, text, text, text, text, uuid[])
  to authenticated;

create or replace function public.create_manual_account(
  p_household_id uuid, p_request_id text, p_name text, p_type public.account_type,
  p_is_asset boolean, p_balance_cents bigint, p_currency text, p_visibility text, p_subtype text default null
)
returns setof public.accounts language sql security invoker set search_path = '' as $$
  select * from public.create_manual_account_in_currency(
    p_household_id, p_request_id, p_name, p_type, p_is_asset, p_balance_cents, p_currency, p_visibility, p_currency, p_subtype, null
  );
$$;

alter function public.create_property_account(uuid, text, jsonb) rename to create_property_account_internal;
revoke all on function public.create_property_account_internal(uuid, text, jsonb) from public, anon, authenticated;

create function public.create_property_account(
  p_household_id uuid, p_request_id text, p_details jsonb, p_expected_readers uuid[] default null
)
returns table (account jsonb, property jsonb) language plpgsql security definer set search_path = '' as $$
begin
  if p_details->>'visibility' = 'family' then
    perform public.check_new_account_sharing_audience(p_household_id, p_request_id, p_expected_readers, true);
  end if;
  return query select * from public.create_property_account_internal(p_household_id, p_request_id, p_details);
end;
$$;
revoke all on function public.create_property_account(uuid, text, jsonb, uuid[]) from public, anon, authenticated;
grant execute on function public.create_property_account(uuid, text, jsonb, uuid[]) to authenticated;

notify pgrst, 'reload schema';
