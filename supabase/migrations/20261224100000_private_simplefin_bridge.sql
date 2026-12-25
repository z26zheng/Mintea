-- An optional, read-only connection belongs to its creator, never the family.
-- No statements, bank identifiers, setup tokens or plaintext credentials here.
create schema mintea_bridge;
revoke all on schema mintea_bridge from public, anon, authenticated, service_role;

create table mintea_bridge.connections (
  owner_id uuid not null,
  household_id uuid not null,
  connection_id uuid not null unique,
  envelope text check (octet_length(envelope) between 48 and 4096
    and envelope ~ '^v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]+={0,2}$'),
  claiming_until timestamptz,
  refresh_after timestamptz,
  primary key (owner_id, household_id),
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade,
  check ((claiming_until is null) = (envelope is not null)),
  check (refresh_after is null or envelope is not null)
);
alter table mintea_bridge.connections enable row level security;
revoke all on mintea_bridge.connections from public, anon, authenticated, service_role;

-- Never carry a grant to a different family, even if an old membership
-- temporarily remains during an account move.
create function mintea_bridge.drop_old_connection()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from mintea_bridge.connections where owner_id = old.id and household_id = old.household_id;
  return old;
end
$$;
revoke all on function mintea_bridge.drop_old_connection() from public, anon, authenticated, service_role;
create trigger clear_previous_bridge_household after update of household_id on public.profiles
  for each row when (new.household_id is distinct from old.household_id)
  execute function mintea_bridge.drop_old_connection();
create trigger clear_deleted_bridge_profile after delete on public.profiles
  for each row execute function mintea_bridge.drop_old_connection();

-- The authenticated Edge handler supplies verified bearer claims. Re-check
-- the live session, MFA, membership and reporting day on both sides of I/O.
-- A one-time claim takes a short lease before contacting SimpleFIN. Only a
-- reserved read can obtain the ciphertext. Each such read consumes its slot
-- before the network request, including timeouts and concurrent attempts.
create function public.simplefin_connection_action(
  p_action text, p_owner uuid, p_household uuid, p_session uuid, p_aal text,
  p_connection uuid, p_envelope text, p_calendar text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  calendar text;
  membership text;
  current_link mintea_bridge.connections%rowtype;
  moment timestamptz;
begin
  if p_action is null or p_action not in ('status','begin','finish','read','verify','forget')
    or ((p_action in ('status','begin')) <> (p_connection is null))
    or ((p_action = 'finish') <> (p_envelope is not null))
    or ((p_action = 'verify') <> (p_calendar is not null)) then
    raise exception 'Invalid connection request' using errcode = '22023';
  end if;

  select h.timezone, m.role into calendar, membership
  from public.profiles p
    join public.household_members m on m.household_id = p.household_id and m.user_id = p.id
    join public.households h on h.id = p.household_id
  where p.id = p_owner and p.household_id = p_household
  for update of p for share of m, h;

  if not found or calendar is null or
    (p_action not in ('forget','status') and membership not in ('owner','member')) or
    p_aal is null or p_aal not in ('aal1','aal2') or
    not exists (select 1 from auth.sessions s where s.id = p_session and s.user_id = p_owner
      and coalesce((to_jsonb(s)->>'not_after')::timestamptz > clock_timestamp(), true)
      and (p_aal <> 'aal2' or s.aal::text = 'aal2')) or
    public.financial_mfa_authorized_for_session(p_owner, p_session, p_aal) is not true then
    raise exception 'Verify the connection owner' using errcode = '42501';
  end if;

  select * into current_link from mintea_bridge.connections
    where owner_id = p_owner and household_id = p_household for update;
  moment := clock_timestamp();

  if p_action = 'begin' then
    if current_link.envelope is not null or current_link.claiming_until > moment then
      raise exception 'Connection already exists or is being linked' using errcode = '40001';
    end if;
    insert into mintea_bridge.connections(owner_id, household_id, connection_id, claiming_until)
      values (p_owner, p_household, gen_random_uuid(), moment + interval '1 minute')
      on conflict (owner_id, household_id) do update
        set connection_id = excluded.connection_id, claiming_until = excluded.claiming_until
      returning * into current_link;
    return jsonb_build_object('connectionId', current_link.connection_id);
  elsif p_action <> 'status' then
    if current_link.connection_id is distinct from p_connection then
      raise exception 'Connection changed' using errcode = '40001';
    end if;
    if p_action = 'finish' then
      if current_link.claiming_until is null or current_link.claiming_until <= moment then
        raise exception 'Connection claim expired' using errcode = '40001';
      end if;
      update mintea_bridge.connections set envelope = p_envelope, claiming_until = null
        where connection_id = p_connection returning * into current_link;
    elsif current_link.envelope is null then
      raise exception 'Connection not ready' using errcode = '40001';
    elsif p_action = 'forget' then
      delete from mintea_bridge.connections where connection_id = p_connection;
      current_link := null;
    elsif p_action = 'read' then
      if current_link.refresh_after > moment then
        raise exception 'Refresh later' using errcode = '54000';
      end if;
      update mintea_bridge.connections set refresh_after = moment + interval '1 hour'
        where connection_id = p_connection returning * into current_link;
      return jsonb_build_object('envelope',current_link.envelope,'calendar',calendar);
    elsif calendar is distinct from p_calendar then
      raise exception 'Reporting timezone changed' using errcode = '40001';
    end if;
  end if;

  -- Report only whether a setup attempt is still in flight or needs review.
  -- A one-time provider token may have been consumed even if the grant was
  -- never saved. Never return a provisional connection ID to a client.
  return jsonb_build_object(
    'eligible', membership in ('owner','member'),
    'connectionId', case when current_link.envelope is not null then current_link.connection_id end,
    'refreshAfter', current_link.refresh_after
  ) || case when current_link.claiming_until is not null then
    jsonb_build_object('claimState', case when current_link.claiming_until > moment then 'pending' else 'unconfirmed' end)
  else '{}'::jsonb end;
end
$$;

revoke all on function public.simplefin_connection_action(text,uuid,uuid,uuid,text,uuid,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.simplefin_connection_action(text,uuid,uuid,uuid,text,uuid,text,text)
  to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261224100000', revision = null
    where singleton and contract = '20261224090000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;

notify pgrst, 'reload schema';
