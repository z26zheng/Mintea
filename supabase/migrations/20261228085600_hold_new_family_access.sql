-- This release has no approved path to collect a new invitee's address,
-- expand a household or expose private financial history to a new audience.
-- Keep the existing roster, invitation revocation, role review, separation,
-- visibility reduction, export and deletion available.
revoke all on function public.create_family_invitation(text,text),
  public.preview_family_invitation(text), public.preview_family_invitation_base(text),
  public.accept_family_invitation(text), public.accept_reviewed_family_invitation(text,text)
  from public, anon, authenticated, service_role;

create schema mintea_family_launch;
revoke all on schema mintea_family_launch from public, anon, authenticated, service_role;

-- Fence changes at the tables too. A previously started RPC, reviewed batch
-- or legacy writer must not publish even a single new record. AFTER observes
-- the final row after defaults and other BEFORE triggers. Any denial rolls
-- back the entire operation, including associated notices and history.
create function mintea_family_launch.hold_new_access()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'family_invitations' then
    if tg_op = 'INSERT' or (new.accepted_at is not null and old.accepted_at is null)
        or (new.accepted_by is not null and new.accepted_by is distinct from old.accepted_by) then
      raise exception 'Family invitations are paused.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'household_members' then
    -- A new solo household is still needed for signup and for leaving.
    -- A role change alone does not add an audience.
    if tg_op = 'INSERT' or new.household_id is distinct from old.household_id
        or new.user_id is distinct from old.user_id then
      perform 1 from public.households where id = new.household_id for update;
      if new.role <> 'owner' or exists (
        select from public.household_members where household_id = new.household_id and user_id <> new.user_id
      ) or exists (
        select from public.accounts where household_id = new.household_id and owner_user_id <> new.user_id
      ) then
        raise exception 'Joining a Family is paused.' using errcode = '42501';
      end if;
    end if;
  elsif tg_table_name = 'accounts' then
    if new.visibility = 'family' and (tg_op = 'INSERT' or old.visibility <> 'family'
        or new.household_id is distinct from old.household_id
        or (old.deleted_at is not null and new.deleted_at is null)
        or (old.merged_into_account_id is not null and new.merged_into_account_id is null)) then
      raise exception 'New Family sharing is paused. Keep the account private.' using errcode = '42501';
    end if;
  else
    raise exception 'Unrecognized Family access change.' using errcode = '42501';
  end if;
  return null;
end;
$$;
revoke all on function mintea_family_launch.hold_new_access() from public, anon, authenticated, service_role;

create trigger hold_family_invitation after insert or update of accepted_at,accepted_by
  on public.family_invitations for each row execute function mintea_family_launch.hold_new_access();
create trigger hold_family_join after insert or update of household_id,user_id
  on public.household_members for each row execute function mintea_family_launch.hold_new_access();
create trigger hold_family_sharing after insert or update of visibility,household_id,deleted_at,merged_into_account_id
  on public.accounts for each row execute function mintea_family_launch.hold_new_access();

do $release$
begin
  update mintea_deploy.backend set contract = '20261228085600', revision = null
    where singleton and contract = '20261228085550';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
