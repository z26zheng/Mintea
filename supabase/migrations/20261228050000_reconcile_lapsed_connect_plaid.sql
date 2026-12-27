create schema mintea_connect_retirement;
revoke all on schema mintea_connect_retirement from public, anon, authenticated, service_role;

-- The paid Link window is pruned after reconciliation. Keep only enough
-- evidence to mark an Item actually created by this exact paid exchange.
create table mintea_connect_retirement.paid_exchanges (
  attempt_id uuid primary key
);
create table mintea_connect_retirement.jobs (
  item_id uuid primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  owner_id uuid references auth.users(id) on delete set null,
  membership_token uuid not null,
  item_digest bytea not null check (octet_length(item_digest) = 32),
  state text not null default 'watching'
    check (state in ('watching','review','ready','dispatching','uncertain','completed')),
  approved_at timestamptz,
  attempt_id uuid,
  protect_until timestamptz,
  check ((attempt_id is null) = (protect_until is null)),
  check ((state in ('dispatching','uncertain')) = (attempt_id is not null))
);
create index connect_plaid_retirement_household on mintea_connect_retirement.jobs(household_id);
create table mintea_connect_retirement.monitor (
  singleton boolean primary key default true check (singleton),
  swept_at timestamptz,
  reviewed_at timestamptz
);
insert into mintea_connect_retirement.monitor default values;

alter table mintea_connect_retirement.paid_exchanges enable row level security;
alter table mintea_connect_retirement.jobs enable row level security;
alter table mintea_connect_retirement.monitor enable row level security;
revoke all on all tables in schema mintea_connect_retirement from public, anon, authenticated, service_role;

create function mintea_connect_retirement.remember_paid_exchange()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.environment = 'production' and exists (
    select 1 from mintea_connect.link_starts l where l.household_id = new.household_id and l.paid and l.claimed
      and l.public_digest = decode(new.token_fingerprint, 'hex')
      and l.scope_digest = sha256(convert_to(new.owner_user_id::text || new.session_id::text || new.membership_token::text, 'UTF8'))
  ) then
    insert into mintea_connect_retirement.paid_exchanges values (new.attempt_id) on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger connect_remember_paid_exchange after insert on public.plaid_exchange_requests
  for each row execute function mintea_connect_retirement.remember_paid_exchange();

-- An escrow receipt that was staged before this deployment can still be
-- proved while the original paid Link mapping exists. Previously attached
-- Items need operator inventory review. An existing Item can be reattached
-- by a later paid grant, so that later receipt cannot classify it.
insert into mintea_connect_retirement.paid_exchanges(attempt_id)
select r.attempt_id from public.plaid_exchange_requests r
join mintea_connect.link_starts l on l.household_id = r.household_id and l.paid and l.claimed
  and l.public_digest = decode(r.token_fingerprint, 'hex')
  and l.scope_digest = sha256(convert_to(r.owner_user_id::text || r.session_id::text || r.membership_token::text, 'UTF8'))
where r.environment = 'production' and r.local_item_id is null and r.closed_at is null
on conflict do nothing;

create function mintea_connect_retirement.remember_paid_item()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.local_item_id is null and new.local_item_id is not null and old.provider_access_token is not null then
    -- In the attachment RPC only a new Item row is written in this
    -- transaction. The existing-Item branch only checks its credentials.
    insert into mintea_connect_retirement.jobs(item_id, household_id, owner_id, membership_token, item_digest)
    select i.id, i.household_id, i.owner_user_id, new.membership_token, sha256(convert_to(i.plaid_item_id, 'UTF8'))
    from public.plaid_items i join mintea_connect_retirement.paid_exchanges e on e.attempt_id = new.attempt_id
    where i.id = new.local_item_id and i.plaid_environment = 'production'
      and i.household_id = new.household_id and i.owner_user_id = new.owner_user_id
      and i.plaid_item_id = new.provider_item_id and i.xmin = pg_current_xact_id()::xid
    on conflict do nothing;
    delete from mintea_connect_retirement.paid_exchanges e where e.attempt_id = new.attempt_id;
  end if;
  return new;
end;
$$;
create trigger connect_remember_paid_item after update of local_item_id on public.plaid_exchange_requests
  for each row execute function mintea_connect_retirement.remember_paid_item();

create function mintea_connect_retirement.paid_time_remains(p_household_id uuid)
returns boolean language sql set search_path = '' as $$
  -- Even after payer departure, keep an Item while a paid period, grace
  -- period, or previously scheduled storefront charge remains possible.
  select exists (
    select 1 from mintea_billing.subscriptions s join mintea_billing.checkouts c on c.id = s.checkout_id
    where c.household_id = p_household_id and s.environment = 'production'
      and (s.store_next_cadence is not null or
        mintea_billing.subscription_end(s.status, s.paid_through, s.grace_through) > clock_timestamp())
  );
$$;

create function mintea_connect_retirement.checkout_open(p_household_id uuid)
returns boolean language sql set search_path = '' as $$
  select exists (select 1 from mintea_billing.checkouts c where c.household_id = p_household_id
    and c.resolved_at is null and c.released_at is null);
$$;

create function mintea_connect_retirement.terminal_evidence(p_household_id uuid, p_after timestamptz)
returns boolean language sql set search_path = '' as $$
  select coalesce((
    select s.provider_closed and s.store_next_cadence is null
      and s.status in ('lapsed','refunded','revoked') and s.verified_at > p_after
    from mintea_billing.subscriptions s join mintea_billing.checkouts c on c.id = s.checkout_id
    where c.household_id = p_household_id and s.environment = 'production'
    order by s.verified_at desc limit 1
  ), false);
$$;

create function mintea_connect_retirement.billing_changed()
returns trigger language plpgsql set search_path = '' as $$
declare home uuid;
begin
  select b.household_id into home from mintea_billing.subjects b where b.id = new.subject_id;
  if mintea_billing.subscription_end(new.status, new.paid_through, new.grace_through) > clock_timestamp() then
    if exists (select 1 from mintea_connect_retirement.jobs j where j.household_id = home
        and j.state in ('dispatching','uncertain') and j.protect_until > clock_timestamp()) then
      -- Billing already holds the household policy lock. A verified purchase
      -- retries after the short provider-removal window.
      raise exception 'Provider retirement is being verified' using errcode = '55P03';
    end if;
    update mintea_connect_retirement.jobs set state = 'watching', approved_at = null
      where household_id = home and state in ('review','ready');
  elsif new.status in ('lapsed','refunded','revoked') then
    update mintea_connect_retirement.jobs set state = 'review', approved_at = null
      where household_id = home and state in ('watching','ready');
  end if;
  return new;
end;
$$;
create trigger connect_retirement_billing_changed before insert or update of status, paid_through, grace_through, provider_closed
  on mintea_billing.subscriptions for each row execute function mintea_connect_retirement.billing_changed();

create function public.sweep_connect_plaid_retirement()
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare swept timestamptz := clock_timestamp();
begin
  perform 1 from mintea_connect_retirement.monitor where singleton for update;
  update mintea_connect_retirement.jobs set state = 'uncertain'
    where state = 'dispatching' and protect_until <= swept;
  update mintea_connect_retirement.jobs j set state = 'completed', attempt_id = null, protect_until = null, approved_at = null
    from public.plaid_disconnect_receipts d where d.item_id = j.item_id and d.household_id = j.household_id
      and d.owner_user_id = j.owner_id and d.completed_at is not null and d.provider_removed_at is not null
      and j.state <> 'completed';
  update mintea_connect_retirement.jobs j set state = 'completed', attempt_id = null, protect_until = null, approved_at = null
    from mintea_plaid_escrow.removed_items r where r.item_digest = j.item_digest and r.provider_confirmed
      and j.state <> 'completed' and not exists (select 1 from public.plaid_items i where i.id = j.item_id);
  update mintea_connect_retirement.jobs j set state = case
      when mintea_connect_retirement.paid_time_remains(j.household_id) then 'watching'
      when not mintea_connect_retirement.checkout_open(j.household_id)
        and mintea_connect_retirement.terminal_evidence(j.household_id, case
          when j.approved_at > swept - interval '5 minutes' then '-infinity'::timestamptz
          else swept - interval '15 minutes' end)
        then 'ready'
      else 'review' end
    where j.state in ('watching','review','ready');
  update mintea_connect_retirement.monitor set swept_at = swept, reviewed_at = null where singleton;
  return swept;
end;
$$;

create function public.list_connect_plaid_retirement()
returns table (item_id uuid, household_id uuid, state text, attempt_id uuid)
language sql stable security definer set search_path = '' as $$
  select j.item_id, j.household_id, j.state, j.attempt_id
  from mintea_connect_retirement.jobs j where j.state not in ('watching','completed')
  order by j.household_id, j.item_id;
$$;

create function public.approve_connect_plaid_retirement(p_item_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare home uuid;
begin
  select j.household_id into home from mintea_connect_retirement.jobs j where j.item_id = p_item_id;
  perform 1 from mintea_billing.policy p where p.household_id = home for update;
  if not found or mintea_connect_retirement.paid_time_remains(home)
    or mintea_connect_retirement.checkout_open(home)
    or not mintea_connect_retirement.terminal_evidence(home, '-infinity') then return false; end if;
  update mintea_connect_retirement.jobs set state = 'ready', approved_at = clock_timestamp()
    where item_id = p_item_id and state in ('review','ready');
  return found;
end;
$$;

create function public.claim_connect_plaid_retirement(p_item_id uuid)
returns table (attempt_id uuid, access_token text, dispatch_window_ms integer)
language plpgsql security definer set search_path = '' as $$
declare
  job mintea_connect_retirement.jobs%rowtype;
  target public.plaid_items%rowtype;
  claim record;
  claim_time timestamptz;
begin
  select * into job from mintea_connect_retirement.jobs j where j.item_id = p_item_id;
  if not found or job.owner_id is null then return; end if;

  -- Scope locks precede the billing policy and disconnect locks. Never adopt
  -- a user-initiated disconnect or operate on a moved/replaced Item.
  perform 1 from auth.users u where u.id = job.owner_id for key share nowait;
  if not found then return; end if;
  perform 1 from public.profiles p where p.id = job.owner_id and p.household_id = job.household_id for share nowait;
  if not found then return; end if;
  perform 1 from public.households h where h.id = job.household_id and h.plaid_environment = 'production' for share nowait;
  if not found then return; end if;
  perform 1 from public.household_members m where m.household_id = job.household_id and m.user_id = job.owner_id
    and m.membership_token = job.membership_token and m.role in ('owner','member') for share nowait;
  if not found then return; end if;
  perform 1 from mintea_billing.policy p where p.household_id = job.household_id for update;
  if not found then return; end if;

  select * into job from mintea_connect_retirement.jobs j where j.item_id = p_item_id for update;
  if job.state <> 'ready' or mintea_connect_retirement.paid_time_remains(job.household_id)
    or mintea_connect_retirement.checkout_open(job.household_id)
    or not mintea_connect_retirement.terminal_evidence(job.household_id, case
      when job.approved_at > clock_timestamp() - interval '5 minutes' then '-infinity'::timestamptz
      else clock_timestamp() - interval '15 minutes' end)
    or exists (select 1 from public.account_deletion_requests d where d.user_id = job.owner_id
      or (d.household_id = job.household_id and d.outcome = 'household-deleted' and d.database_completed_at is null))
    then return; end if;

  if not pg_try_advisory_xact_lock(hashtextextended(p_item_id::text, 11769)) then return; end if;
  select * into target from public.plaid_items i where i.id = p_item_id and i.household_id = job.household_id
    and i.owner_user_id = job.owner_id and i.plaid_environment = 'production' and i.disconnect_requested_at is null
    and sha256(convert_to(i.plaid_item_id, 'UTF8')) = job.item_digest for update nowait;
  if not found then return; end if;
  select * into strict claim from public.begin_plaid_disconnect(target.id, target.household_id, target.owner_user_id, 'keep');
  if claim.state <> 'provider' or claim.attempt_id is null or claim.access_token is null or claim.environment <> 'production' then
    raise exception 'The paid connection needs review before removal' using errcode = '55000';
  end if;

  claim_time := clock_timestamp();
  update mintea_connect_retirement.jobs set state = 'dispatching', attempt_id = claim.attempt_id,
    protect_until = claim_time + interval '60 seconds', approved_at = null where item_id = p_item_id;
  return query select claim.attempt_id, claim.access_token,
    floor(extract(epoch from (claim_time + interval '15 seconds' - clock_timestamp())) * 1000)::integer;
exception when lock_not_available then
  return;
end;
$$;

create function public.finish_connect_plaid_retirement(p_item_id uuid, p_attempt_id uuid, p_provider_confirmed boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare job mintea_connect_retirement.jobs%rowtype;
begin
  select * into job from mintea_connect_retirement.jobs j where j.item_id = p_item_id for update;
  if not found then return 'unavailable'; end if;
  if job.state = 'completed' then return 'completed'; end if;
  if job.attempt_id is distinct from p_attempt_id or job.state not in ('dispatching','uncertain') then return 'unavailable'; end if;
  if p_provider_confirmed is not true then
    update mintea_connect_retirement.jobs set state = 'uncertain' where item_id = p_item_id;
    return 'uncertain';
  end if;

  if not pg_try_advisory_xact_lock(hashtextextended(p_item_id::text, 11769)) then return 'unavailable'; end if;
  if not exists (select 1 from public.plaid_items i where i.id = job.item_id and i.household_id = job.household_id
      and i.owner_user_id = job.owner_id and i.plaid_environment = 'production'
      and sha256(convert_to(i.plaid_item_id, 'UTF8')) = job.item_digest) then return 'unavailable'; end if;
  if not public.record_plaid_disconnect_provider(job.item_id, job.household_id, job.owner_id, p_attempt_id) then
    return 'unavailable';
  end if;
  perform public.finish_plaid_disconnect(job.item_id, job.household_id, job.owner_id, p_attempt_id);
  update mintea_connect_retirement.jobs set state = 'completed', attempt_id = null, protect_until = null
    where item_id = p_item_id;
  return 'completed';
end;
$$;

-- Use only after an operator confirms the exact grant is still connected
-- and that no earlier provider request can complete. Clear only our receipt.
create function public.retain_connect_plaid_after_review(p_item_id uuid, p_attempt_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare job mintea_connect_retirement.jobs%rowtype;
begin
  select * into job from mintea_connect_retirement.jobs j where j.item_id = p_item_id for update;
  if not found or job.state <> 'uncertain' or job.attempt_id is distinct from p_attempt_id
    or job.protect_until > clock_timestamp() then return false; end if;
  if not exists (select 1 from public.household_members m join public.profiles p on p.id = m.user_id
    and p.household_id = m.household_id where m.household_id = job.household_id and m.user_id = job.owner_id
    and m.membership_token = job.membership_token) then return false; end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_item_id::text, 11769)) then return false; end if;
  perform 1 from public.plaid_items i where i.id = job.item_id and i.household_id = job.household_id
    and i.owner_user_id = job.owner_id and i.plaid_environment = 'production'
    and i.disconnect_requested_at is not null and sha256(convert_to(i.plaid_item_id, 'UTF8')) = job.item_digest
    for update nowait;
  if not found or exists (select 1 from public.account_deletion_requests d where d.user_id = job.owner_id
    or (d.household_id = job.household_id and d.outcome = 'household-deleted' and d.database_completed_at is null))
    then return false; end if;
  delete from public.plaid_disconnect_receipts r where r.item_id = job.item_id and r.owner_user_id = job.owner_id
    and r.household_id = job.household_id and r.mode = 'keep' and r.attempt_id = p_attempt_id
    and r.provider_removed_at is null and r.completed_at is null and r.lease_expires_at <= clock_timestamp();
  if not found then return false; end if;
  update public.plaid_items set disconnect_requested_at = null, balance_health_started_at = null,
    balance_observation_invalid_through = greatest(balance_observation_invalid_through, balance_observation_started_at)
    where id = job.item_id;
  update mintea_connect_retirement.jobs set state = 'review', attempt_id = null, protect_until = null
    where item_id = job.item_id;
  return true;
exception when lock_not_available then
  return false;
end;
$$;

create function public.confirm_connect_plaid_retirement_monitor(p_swept_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update mintea_connect_retirement.monitor m set reviewed_at = clock_timestamp()
    where m.singleton and m.swept_at = p_swept_at and m.swept_at > clock_timestamp() - interval '24 hours'
      and not exists (select 1 from mintea_connect_retirement.jobs j where j.state not in ('watching','completed'));
  return found;
end;
$$;

create function mintea_connect_retirement.sales_ready()
returns boolean language sql set search_path = '' as $$
  select exists (select 1 from mintea_connect_retirement.monitor m where m.singleton
    and m.swept_at > clock_timestamp() - interval '24 hours' and m.reviewed_at >= m.swept_at)
    and not exists (select 1 from mintea_connect_retirement.jobs j
      where j.state <> 'completed' and (j.state <> 'watching' or not mintea_connect_retirement.paid_time_remains(j.household_id)));
$$;

revoke all on all functions in schema mintea_connect_retirement from public, anon, authenticated, service_role;
revoke all on function public.sweep_connect_plaid_retirement(), public.list_connect_plaid_retirement(),
  public.approve_connect_plaid_retirement(uuid), public.claim_connect_plaid_retirement(uuid),
  public.finish_connect_plaid_retirement(uuid,uuid,boolean), public.retain_connect_plaid_after_review(uuid,uuid),
  public.confirm_connect_plaid_retirement_monitor(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.sweep_connect_plaid_retirement(), public.list_connect_plaid_retirement(),
  public.approve_connect_plaid_retirement(uuid), public.claim_connect_plaid_retirement(uuid),
  public.finish_connect_plaid_retirement(uuid,uuid,boolean), public.retain_connect_plaid_after_review(uuid,uuid),
  public.confirm_connect_plaid_retirement_monitor(timestamptz)
  to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228050000', revision = null
    where singleton and contract = '20261228040000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
