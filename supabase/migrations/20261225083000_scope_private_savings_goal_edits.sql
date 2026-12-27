-- Bind reviewed goal writes to the reader and household that opened the
-- editor. Keep the existing RPCs available for older clients.
create function public.lock_savings_goal_edit_scope(p_reader_id uuid, p_household_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if p_reader_id is null or p_reader_id is distinct from auth.uid()
      or p_household_id is null or not coalesce(public.financial_mfa_authorized(), false) then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;

  -- A household move cannot change the legacy RPC's workspace until the
  -- transaction finishes. Keep the membership live for the same interval.
  perform 1 from public.profiles profile
    where profile.id = p_reader_id and profile.household_id = p_household_id for share;
  if not found then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  perform 1 from public.household_members member
    where member.user_id = p_reader_id and member.household_id = p_household_id for share;
  if not found then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
end;
$$;

create function public.save_scoped_savings_goal(
  p_reader_id uuid, p_household_id uuid, p_goal_id uuid, p_revision integer,
  p_request_id text, p_name text, p_target_cents bigint, p_saved_cents bigint, p_monthly_cents bigint, p_target_date date
)
returns setof public.savings_goals language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_savings_goal_edit_scope(p_reader_id, p_household_id);
  return query select * from public.save_savings_goal(
    p_goal_id, p_revision, p_request_id, p_name, p_target_cents, p_saved_cents, p_monthly_cents, p_target_date
  );
end;
$$;

create function public.delete_scoped_savings_goal(
  p_reader_id uuid, p_household_id uuid, p_goal_id uuid, p_revision integer
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.lock_savings_goal_edit_scope(p_reader_id, p_household_id);
  perform public.delete_savings_goal(p_goal_id, p_revision);
end;
$$;

revoke all on function public.lock_savings_goal_edit_scope(uuid, uuid),
  public.save_scoped_savings_goal(uuid, uuid, uuid, integer, text, text, bigint, bigint, bigint, date),
  public.delete_scoped_savings_goal(uuid, uuid, uuid, integer)
from public, anon, authenticated, service_role;
grant execute on function public.save_scoped_savings_goal(uuid, uuid, uuid, integer, text, text, bigint, bigint, bigint, date),
  public.delete_scoped_savings_goal(uuid, uuid, uuid, integer)
to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225083000', revision = null
    where singleton and contract = '20261225082000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
