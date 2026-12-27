create schema mintea_receipt_budget;
revoke all on schema mintea_receipt_budget from public, anon, authenticated, service_role;

create table mintea_receipt_budget.policy (
  singleton boolean primary key default true check (singleton),
  activated boolean not null default false,
  lifetime_limit_bytes bigint check (lifetime_limit_bytes >= 0),
  used_bytes bigint not null default 0 check (used_bytes >= 0),
  check ((activated and lifetime_limit_bytes is not null) or
    (not activated and lifetime_limit_bytes is null and used_bytes = 0))
);
insert into mintea_receipt_budget.policy default values;
revoke all on mintea_receipt_budget.policy from public, anon, authenticated, service_role;
alter table mintea_receipt_budget.policy enable row level security;

create function mintea_receipt_budget.keep_lifetime_usage()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op <> 'UPDATE' then
    raise exception 'The receipt storage allowance policy cannot be removed' using errcode = '23514';
  end if;
  if old.activated and (new.activated is not true or new.used_bytes < old.used_bytes) then
    raise exception 'The receipt storage allowance cannot be reset' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger receipt_budget_keep_lifetime_usage before update or delete on mintea_receipt_budget.policy
  for each row execute function mintea_receipt_budget.keep_lifetime_usage();
create trigger receipt_budget_keep_policy_on_truncate before truncate on mintea_receipt_budget.policy
  for each statement execute function mintea_receipt_budget.keep_lifetime_usage();

create function mintea_receipt_budget.charge_reservation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  limits mintea_receipt_budget.policy%rowtype;
begin
  -- Serialize new reservations and operator changes on the same policy row.
  select * into limits from mintea_receipt_budget.policy where singleton for update;
  if not limits.activated and limits.lifetime_limit_bytes is null and limits.used_bytes = 0 then
    return new;
  end if;
  if limits.activated and limits.used_bytes >= 0 and limits.lifetime_limit_bytes >= 0 then
    -- Subtract from the limit first so even a limit of bigint's maximum is safe.
    if new.size_bytes <= limits.lifetime_limit_bytes - limits.used_bytes then
      update mintea_receipt_budget.policy set used_bytes = used_bytes + new.size_bytes where singleton;
      if found then return new; end if;
    end if;
  end if;
  raise exception 'New receipt uploads are unavailable' using errcode = 'MTR02';
end;
$$;

create function mintea_receipt_budget.keep_reservation_size()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.size_bytes is distinct from old.size_bytes then
    raise exception 'The reserved receipt size cannot be changed' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Only inserted rows spend bytes. Returning an existing reservation or
-- skipping a duplicate insert leaves lifetime usage unchanged.
create trigger receipt_budget_charge_reservation after insert on public.transaction_receipts
  for each row execute function mintea_receipt_budget.charge_reservation();
create trigger receipt_budget_keep_reservation_size after update on public.transaction_receipts
  for each row execute function mintea_receipt_budget.keep_reservation_size();

revoke all on all functions in schema mintea_receipt_budget from public, anon, authenticated, service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261227150000', revision = null
    where singleton and contract = '20261227140000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
