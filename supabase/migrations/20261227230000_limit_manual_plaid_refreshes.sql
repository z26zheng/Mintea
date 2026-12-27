-- Each Item has one lease for authenticated refresh requests across devices.
-- Verified webhooks have their own dispatch path and do not claim a lease.
create schema mintea_plaid_refresh;
revoke all on schema mintea_plaid_refresh from public, anon, authenticated, service_role;

create table mintea_plaid_refresh.requests (
  item_id uuid primary key references public.plaid_items(id) on delete cascade,
  lease_id uuid,
  expires_at timestamptz not null,
  reconnect boolean not null,
  succeeded boolean,
  check ((lease_id is null) = (succeeded is not null))
);
alter table mintea_plaid_refresh.requests enable row level security;
revoke all on mintea_plaid_refresh.requests from public, anon, authenticated, service_role;

create function public.claim_manual_plaid_refresh(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_lease_id uuid, p_reconnect boolean
)
returns table (outcome text, retry_after_seconds integer)
language plpgsql security definer set search_path = '' as $$
declare
  existing mintea_plaid_refresh.requests%rowtype;
  checked_at timestamptz;
begin
  if p_lease_id is null or p_reconnect is null then
    return query select 'unavailable', null::integer;
    return;
  end if;

  -- Take the Item lock before the lease row, in the order deletion uses.
  -- Existing Plaid writes never lock the lease or wait for the provider here.
  perform 1 from public.plaid_items item
    join public.profiles profile on profile.id = p_owner_id and profile.household_id = item.household_id
    join public.household_members member on member.user_id = profile.id and member.household_id = item.household_id
    where item.id = p_item_id and item.household_id = p_household_id and item.owner_user_id = p_owner_id
      and item.disconnect_requested_at is null and (p_reconnect or item.status <> 'revoked')
    for update of item;
  if not found then
    return query select 'unavailable', null::integer;
    return;
  end if;

  select * into existing from mintea_plaid_refresh.requests request where request.item_id = p_item_id for update;
  checked_at := clock_timestamp();
  -- A repair can try promptly after an ordinary failure. It still waits for
  -- active work and has its own backoff if consent verification fails again.
  if existing.expires_at > checked_at and not (
    p_reconnect and not existing.reconnect and existing.succeeded is false
  ) then
    return query select case when existing.lease_id is not null then 'in_progress'
      when existing.succeeded then 'recent' else 'retry_later' end,
      ceil(extract(epoch from existing.expires_at - checked_at))::integer;
    return;
  end if;

  -- The Edge worker stops provider dispatch within the documented 400-second
  -- maximum worker lifetime. Leave a margin before another lease can start.
  insert into mintea_plaid_refresh.requests (item_id, lease_id, expires_at, reconnect, succeeded)
    values (p_item_id, p_lease_id, checked_at + interval '420 seconds', p_reconnect, null)
    on conflict (item_id) do update set lease_id = excluded.lease_id, expires_at = excluded.expires_at,
      reconnect = excluded.reconnect, succeeded = null;
  return query select 'granted', null::integer;
end;
$$;

create function public.finish_manual_plaid_refresh(p_item_id uuid, p_lease_id uuid, p_succeeded boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_succeeded is null then return false; end if;
  update mintea_plaid_refresh.requests request
    set lease_id = null, succeeded = p_succeeded,
      expires_at = clock_timestamp() + case when p_succeeded then interval '60 seconds' else interval '10 seconds' end
    where request.item_id = p_item_id and request.lease_id = p_lease_id and request.expires_at > clock_timestamp();
  return found;
end;
$$;

revoke all on function public.claim_manual_plaid_refresh(uuid, uuid, uuid, uuid, boolean),
  public.finish_manual_plaid_refresh(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.claim_manual_plaid_refresh(uuid, uuid, uuid, uuid, boolean),
  public.finish_manual_plaid_refresh(uuid, uuid, boolean) to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227230000', revision = null
    where singleton and contract = '20261227220000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
