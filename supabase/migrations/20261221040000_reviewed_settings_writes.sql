-- An edited phone is private. Compare the prior value in a POST RPC body
-- while retaining the existing owner-only plaid_items update policy.
create function public.set_reviewed_plaid_phone(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid,
  p_expected_phone text, p_phone text
) returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  if p_phone is not null and p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Enter a valid phone number or clear the field.' using errcode = '22023';
  end if;

  -- Join and exit lock the profile before changing its active household.
  perform 1 from public.profiles profile
    where profile.id = p_owner_id and profile.id = (select auth.uid()) and profile.household_id = p_household_id
    for share;
  if not found then return false; end if;

  update public.plaid_items as item set plaid_phone_number = p_phone
    where item.id = p_item_id and item.household_id = p_household_id
      and item.owner_user_id = p_owner_id and item.owner_user_id = (select auth.uid())
      and item.plaid_phone_number is not distinct from p_expected_phone;
  return found;
end;
$$;

-- Keep the original RPC available for deployed clients. New clients bind the
-- change to the reader, household and calendar that were actually reviewed.
create function public.set_reviewed_reporting_timezone(
  p_user_id uuid, p_household_id uuid, p_expected_timezone text, p_timezone text
) returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or auth.uid() is distinct from p_user_id
    or not coalesce(public.financial_mfa_authorized(), false)
  then
    return false;
  end if;

  if not exists (
    select 1 from public.profiles profile join public.household_members member
      on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = p_user_id and profile.household_id = p_household_id
  ) then
    return false;
  end if;

  -- Serialize calendar changes on the household. A membership operation may
  -- already hold a profile lock while waiting for this household; fail fast
  -- in that case and let the user retry after that operation completes.
  perform 1 from public.households household
    where household.id = p_household_id and household.timezone = p_expected_timezone
    for no key update;
  if not found then return false; end if;

  perform 1 from public.profiles profile where profile.household_id = p_household_id
    order by profile.id for no key update nowait;
  if not exists (
    select 1 from public.profiles profile join public.household_members member
      on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = p_user_id and profile.household_id = p_household_id
  ) then
    return false;
  end if;

  perform public.set_reporting_timezone(p_timezone);
  return true;
exception when lock_not_available then
  raise exception 'Your household settings are being updated. Try again shortly.' using errcode = '40001';
end;
$$;

revoke all on function public.set_reviewed_plaid_phone(uuid, uuid, uuid, text, text),
  public.set_reviewed_reporting_timezone(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.set_reviewed_plaid_phone(uuid, uuid, uuid, text, text),
  public.set_reviewed_reporting_timezone(uuid, uuid, text, text) to authenticated;
notify pgrst, 'reload schema';
