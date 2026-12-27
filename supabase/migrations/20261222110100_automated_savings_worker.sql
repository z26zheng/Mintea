-- The scheduler and the processor have separate durable steps. Once authorized,
-- an occurrence is never eligible for submission again. An interrupted worker
-- can only look it up using the same occurrence ID.
create function public.pause_automated_savings_for_prerequisites(p_rule_id uuid, p_now timestamptz)
returns void language plpgsql set search_path = '' as $$
declare
  change public.automated_savings_rules%rowtype;
begin
  update public.automated_savings_rules set status = 'paused', reason = 'prerequisites',
    revision = revision + 1, changed_at = p_now where id = p_rule_id and status = 'active'
    returning * into change;
  if found then
    insert into public.automated_savings_rule_events (rule_id, revision, action, reason, recorded_at)
      values (change.id, change.revision, 'paused', 'prerequisites', p_now);
    update public.automated_savings_occurrences set status = 'skipped', reason = 'prerequisites',
      lease_token = null, lease_until = null, check_after = null, updated_at = p_now
      where rule_id = p_rule_id and status = 'scheduled';
  end if;
end;
$$;

create function public.pause_automated_savings_after_link_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  affected record;
begin
  if tg_op = 'UPDATE' and new.account_id is not distinct from old.account_id then return new; end if;
  for affected in select id from public.automated_savings_rules
    where goal_id = old.goal_id and status = 'active'
  loop
    perform public.pause_automated_savings_for_prerequisites(affected.id, statement_timestamp());
  end loop;
  return old;
end;
$$;
create trigger pause_automated_savings_after_link_change
  after update of account_id or delete on public.savings_goal_account_links
  for each row execute function public.pause_automated_savings_after_link_change();

create function public.stage_automated_savings(p_provider text, p_limit integer default 20)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  rule public.automated_savings_rules%rowtype;
  completed record;
  due_date date;
  today date;
  staged integer := 0;
  now_at timestamptz := statement_timestamp();
begin
  if p_provider is null or p_provider not in ('simulator', 'dwolla-sandbox')
      or p_limit is null or p_limit not between 1 and 50 then
    raise exception 'Invalid savings worker request.' using errcode = '22023';
  end if;
  insert into public.automated_savings_worker_health(provider, last_seen_at)
    values(p_provider, now_at) on conflict (provider) do update
    set last_seen_at = greatest(excluded.last_seen_at, automated_savings_worker_health.last_seen_at);
  delete from public.automated_savings_previews where id in (
    select id from public.automated_savings_previews where expires_at <= now_at
      order by expires_at limit 100 for update skip locked
  );

  for rule in select candidate.* from public.automated_savings_rules candidate
    join public.automated_savings_programs program on program.household_id = candidate.household_id
      and program.provider = candidate.provider and program.active
   where candidate.provider = p_provider and candidate.status = 'active'
     and candidate.next_due_on <= (now_at at time zone candidate.timezone)::date
   order by candidate.next_due_on, candidate.id limit p_limit for update of candidate skip locked
  loop
    today := (now_at at time zone rule.timezone)::date;
    due_date := rule.next_due_on;
    while due_date <= today and due_date <= rule.end_on and rule.committed_cents + rule.amount_cents <= rule.cap_cents loop
      insert into public.automated_savings_occurrences (rule_id, due_on, amount_cents, provider, source_id,
        status, reason, check_after)
      values (rule.id, due_date, rule.amount_cents, rule.provider, rule.source_id,
        case when due_date < today then 'skipped' else 'scheduled' end,
        case when due_date < today then 'missed-date' end,
        case when due_date = today then now_at end)
      on conflict (rule_id, due_on) do nothing;
      if found then staged := staged + 1; end if;
      due_date := public.automated_savings_next_date(due_date, rule.start_on, rule.cadence);
    end loop;
    update public.automated_savings_rules set next_due_on = case when due_date <= rule.end_on then due_date end
      where id = rule.id;
  end loop;

  for rule in select candidate.* from public.automated_savings_rules candidate
   where candidate.provider = p_provider and candidate.status = 'active'
     and ((candidate.next_due_on is null) or (candidate.committed_cents + candidate.amount_cents > candidate.cap_cents))
     and not exists (select 1 from public.automated_savings_occurrences occurrence
       where occurrence.rule_id = candidate.id and occurrence.status = 'scheduled')
   order by candidate.id limit p_limit for update skip locked
  loop
    update public.automated_savings_rules set status = 'completed',
      reason = case when committed_cents + amount_cents > cap_cents then 'cap' else 'ended' end,
      next_due_on = null, revision = revision + 1, changed_at = now_at
      where id = rule.id returning id, revision, reason into completed;
    insert into public.automated_savings_rule_events(rule_id, revision, action, reason, recorded_at)
      values (completed.id, completed.revision, 'completed', completed.reason, now_at);
  end loop;
  return staged;
end;
$$;

create function public.claim_automated_savings(p_provider text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  occurrence public.automated_savings_occurrences%rowtype;
  rule public.automated_savings_rules%rowtype;
  now_at timestamptz := statement_timestamp();
begin
  select * into occurrence from public.automated_savings_occurrences candidate
    where candidate.provider = p_provider
      and candidate.status in ('scheduled', 'submitting', 'pending', 'unknown', 'settled')
      and candidate.check_after <= now_at
      and (candidate.lease_until is null or candidate.lease_until <= now_at)
    order by candidate.check_after, (candidate.status <> 'scheduled'), candidate.id
    limit 1 for update skip locked;
  if not found then return null; end if;
  select * into strict rule from public.automated_savings_rules where id = occurrence.rule_id;
  update public.automated_savings_occurrences set lease_token = gen_random_uuid(), lease_until = now_at + interval '2 minutes'
    where id = occurrence.id returning * into occurrence;
  return jsonb_build_object(
    'kind', case when occurrence.status = 'scheduled' then 'evaluate' else 'reconcile' end,
    'checkAvailability', occurrence.status = 'scheduled' and rule.status = 'active'
      and occurrence.due_on = (now_at at time zone rule.timezone)::date
      and public.automated_savings_rule_ready(rule, now_at),
    'leaseToken', occurrence.lease_token, 'providerTransferId', occurrence.provider_transfer_id,
    'intent', jsonb_build_object(
      'id', occurrence.id, 'provider', rule.provider, 'customerReference', rule.customer_reference,
      'source', jsonb_build_object('reference', rule.source_reference, 'verificationId', rule.source_verification_id),
      'destination', jsonb_build_object('reference', rule.destination_reference, 'verificationId', rule.destination_verification_id),
      'currency', 'USD', 'amountCents', occurrence.amount_cents, 'reserveCents', rule.reserve_cents,
      'scheduledOn', occurrence.due_on
    )
  );
end;
$$;

create function public.authorize_automated_savings_submission(
  p_id uuid, p_lease uuid, p_available_cents bigint, p_observed_at timestamptz
)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  occurrence public.automated_savings_occurrences%rowtype;
  rule public.automated_savings_rules%rowtype;
  rule_id uuid;
  blocked text;
  now_at timestamptz;
  deadline timestamptz;
begin
  select work.rule_id into rule_id from public.automated_savings_occurrences work where work.id = p_id;
  if not found then return null; end if;
  select * into rule from public.automated_savings_rules where id = rule_id;
  if not found then return null; end if;

  -- Follow existing profile/goal locks before taking rule locks. Holding the
  -- current profile also serializes with account deletion preparation.
  perform 1 from public.profiles where id = rule.owner_user_id for share;
  perform 1 from public.households where id = rule.household_id for share;
  perform 1 from public.household_members
    where user_id = rule.owner_user_id and household_id = rule.household_id for share;
  perform 1 from public.savings_goals where id = rule.goal_id for share;
  select * into rule from public.automated_savings_rules where id = rule_id for update;
  if not found then return null; end if;
  select * into occurrence from public.automated_savings_occurrences where id = p_id for update;
  if not found then return null; end if;
  perform 1 from public.automated_savings_programs where household_id = rule.household_id for share;
  perform 1 from public.accounts where id in (rule.source_id, rule.destination_id) order by id for share;
  -- Serialize authorization for one verified source across all rules.
  perform 1 from public.automated_savings_bindings where account_id in (rule.source_id, rule.destination_id)
    order by account_id for update;

  now_at := clock_timestamp();
  if occurrence.status <> 'scheduled' or p_lease is null or occurrence.lease_token is distinct from p_lease
      or occurrence.lease_until <= now_at then return null; end if;
  if rule.status <> 'active' then
    blocked := 'inactive';
  elsif occurrence.due_on <> (now_at at time zone rule.timezone)::date then
    blocked := 'missed-date';
  elsif not public.automated_savings_rule_ready(rule, now_at) then
    blocked := 'prerequisites';
    perform public.pause_automated_savings_for_prerequisites(rule.id, now_at);
  elsif rule.committed_cents + occurrence.amount_cents > rule.cap_cents then
    blocked := 'cap';
  elsif exists (select 1 from public.automated_savings_occurrences work
    where work.source_id = rule.source_id and work.status in ('submitting', 'pending', 'unknown')) then
    blocked := 'another-transfer';
  elsif p_available_cents is null or p_available_cents not between 0 and 1000000000000
      or p_observed_at is null or p_observed_at < now_at - interval '5 minutes' or p_observed_at > now_at
      or exists (select 1 from public.automated_savings_occurrences work where work.source_id = rule.source_id
        and greatest(work.authorized_at, work.terminal_seen_at) >= p_observed_at) then
    blocked := 'unverified-balance';
  elsif p_available_cents - occurrence.amount_cents < rule.reserve_cents then
    blocked := 'reserve';
  end if;

  if blocked is not null then
    update public.automated_savings_occurrences set status = 'skipped', reason = blocked, check_after = null,
      lease_token = null, lease_until = null, updated_at = now_at where id = p_id;
    return null;
  end if;

  -- Reserve the amount permanently against this mandate's user-approved cap,
  -- including ambiguous submissions and returns. Never refund cap after a try.
  update public.automated_savings_rules set committed_cents = committed_cents + occurrence.amount_cents
    where id = rule.id;
  deadline := least(occurrence.lease_until, now_at + interval '45 seconds',
    (occurrence.due_on + 1)::timestamp at time zone rule.timezone);
  update public.automated_savings_occurrences set status = 'submitting', authorized_at = now_at,
    submit_by = deadline, check_after = now_at, updated_at = now_at where id = p_id;
  return deadline;
end;
$$;

create function public.record_automated_savings_observation(
  p_id uuid, p_lease uuid, p_status text, p_transfer_id text, p_requires_review boolean default false
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  occurrence public.automated_savings_occurrences%rowtype;
  recorded_status text;
  transfer_id text;
  now_at timestamptz := clock_timestamp();
begin
  select * into occurrence from public.automated_savings_occurrences where id = p_id for update;
  if not found or p_lease is null or occurrence.lease_token is distinct from p_lease
      or occurrence.lease_until <= now_at or occurrence.authorized_at is null
      or occurrence.status not in ('submitting', 'pending', 'unknown', 'settled')
      or p_status is null or p_status not in ('pending', 'settled', 'failed', 'returned', 'unknown') then
    return false;
  end if;

  transfer_id := coalesce(occurrence.provider_transfer_id, p_transfer_id);
  recorded_status := p_status;
  if (p_transfer_id is not null and (length(p_transfer_id) not between 1 and 256 or
        (occurrence.provider_transfer_id is not null and occurrence.provider_transfer_id <> p_transfer_id)))
      or (p_status in ('pending', 'settled', 'returned') and p_transfer_id is null) then
    recorded_status := 'unknown';
    transfer_id := occurrence.provider_transfer_id;
  end if;
  -- A transient loss of visibility cannot undo a previously observed settlement.
  if occurrence.status = 'settled' and recorded_status <> 'returned'
      and not (p_requires_review is true and p_status = 'unknown' and p_transfer_id is not null
        and p_transfer_id is not distinct from occurrence.provider_transfer_id) then
    recorded_status := 'settled';
  end if;

  update public.automated_savings_occurrences set status = recorded_status,
    provider_transfer_id = transfer_id, updated_at = now_at, lease_token = null, lease_until = null,
    terminal_seen_at = case when recorded_status in ('settled', 'failed', 'returned') and recorded_status <> status
      then now_at else terminal_seen_at end,
    reason = case when recorded_status in ('failed', 'returned') then 'provider' end,
    check_after = case
      when recorded_status in ('pending', 'unknown') then now_at + interval '5 minutes'
      when recorded_status = 'settled' and occurrence.provider = 'dwolla-sandbox'
        and now_at < occurrence.authorized_at + interval '65 days' then
          least(now_at + interval '1 day', occurrence.authorized_at + interval '65 days')
    end
    where id = p_id;
  return true;
exception when unique_violation then
  -- Treat a response that reuses another occurrence's provider ID as ambiguous.
  update public.automated_savings_occurrences set lease_token = null, lease_until = null,
    status = case when status = 'settled' then 'settled' else 'unknown' end,
    check_after = now_at + interval '5 minutes', updated_at = now_at
    where id = p_id and lease_token = p_lease;
  return false;
end;
$$;

-- The simulator's private balances and hold records are deliberately separate
-- from accounts, account_balances and transactions. They are never shown as a
-- real deposit and never receive or resolve real provider credentials.
create table public.automated_savings_simulator_accounts (
  account_id uuid primary key references public.automated_savings_bindings(account_id) on delete cascade,
  available_cents bigint not null check (available_cents between 0 and 1000000000000),
  behavior text not null default 'settle' check (behavior in ('settle', 'decline', 'timeout', 'return'))
);
create table public.automated_savings_simulator_entries (
  occurrence_id uuid primary key references public.automated_savings_occurrences(id) on delete cascade,
  status text not null check (status in ('pending', 'settled', 'failed', 'returned')),
  outcome text not null check (outcome in ('settled', 'failed', 'returned')),
  ready_at timestamptz not null
);
alter table public.automated_savings_simulator_accounts enable row level security;
alter table public.automated_savings_simulator_entries enable row level security;
revoke all on public.automated_savings_simulator_accounts, public.automated_savings_simulator_entries
  from public, anon, authenticated, service_role;

create function public.read_automated_savings_simulator_balance(p_id uuid, p_lease uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('availableCents', balance.available_cents, 'observedAt', statement_timestamp())
  from public.automated_savings_occurrences work
  join public.automated_savings_rules rule on rule.id = work.rule_id
  join public.automated_savings_simulator_accounts balance on balance.account_id = work.source_id
  where work.id = p_id and work.lease_token = p_lease and work.lease_until > statement_timestamp()
    and work.provider = 'simulator' and work.status = 'scheduled'
    and public.automated_savings_rule_ready(rule, statement_timestamp());
$$;

create function public.run_automated_savings_simulator(p_id uuid, p_lease uuid, p_submit boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  occurrence public.automated_savings_occurrences%rowtype;
  entry public.automated_savings_simulator_entries%rowtype;
  source public.automated_savings_simulator_accounts%rowtype;
  rule public.automated_savings_rules%rowtype;
  destination_available bigint;
  now_at timestamptz;
begin
  select * into occurrence from public.automated_savings_occurrences where id = p_id and provider = 'simulator' for update;
  now_at := clock_timestamp();
  if not found or p_lease is null or occurrence.lease_token is distinct from p_lease
      or occurrence.lease_until <= now_at or occurrence.authorized_at is null
      or p_submit is null or (p_submit and (occurrence.status <> 'submitting' or occurrence.submit_by <= now_at)) then
    return jsonb_build_object('state', 'unknown', 'transferId', null);
  end if;

  select * into entry from public.automated_savings_simulator_entries where occurrence_id = p_id for update;
  select * into strict rule from public.automated_savings_rules where id = occurrence.rule_id;
  if entry.occurrence_id is null and p_submit then
    perform 1 from public.automated_savings_simulator_accounts
      where account_id in (rule.source_id, rule.destination_id) order by account_id for update;
    select * into source from public.automated_savings_simulator_accounts where account_id = rule.source_id;
    select available_cents into destination_available from public.automated_savings_simulator_accounts
      where account_id = rule.destination_id;
    if source.account_id is null or destination_available is null or source.behavior = 'decline'
        or destination_available > 1000000000000 - occurrence.amount_cents
        or source.available_cents - occurrence.amount_cents < rule.reserve_cents then
      insert into public.automated_savings_simulator_entries values (p_id, 'failed', 'failed', now_at)
        returning * into entry;
    else
      update public.automated_savings_simulator_accounts set available_cents = available_cents - occurrence.amount_cents
        where account_id = rule.source_id;
      insert into public.automated_savings_simulator_entries values (p_id, 'pending',
        case when source.behavior = 'return' then 'returned' else 'settled' end, now_at + interval '1 minute')
        returning * into entry;
      if source.behavior = 'timeout' then
        return jsonb_build_object('state', 'unknown', 'transferId', null);
      end if;
    end if;
  elsif entry.occurrence_id is null then
    -- Only the isolated simulator can definitively prove absence from its
    -- entire submission log. A real provider needs its own authoritative proof.
    return jsonb_build_object('state', 'failed', 'transferId', null);
  elsif not p_submit and entry.status = 'pending' and now_at >= entry.ready_at then
    if entry.outcome = 'returned' then
      update public.automated_savings_simulator_accounts set available_cents = available_cents + occurrence.amount_cents
        where account_id = rule.source_id;
      if not found then return jsonb_build_object('state', 'unknown', 'transferId', null); end if;
    else
      update public.automated_savings_simulator_accounts set available_cents = available_cents + occurrence.amount_cents
        where account_id = rule.destination_id;
      if not found then return jsonb_build_object('state', 'unknown', 'transferId', null); end if;
    end if;
    update public.automated_savings_simulator_entries set status = outcome where occurrence_id = p_id
      returning * into entry;
  end if;
  return jsonb_build_object('state', entry.status, 'transferId', 'sim-' || entry.occurrence_id);
end;
$$;

revoke all on function public.pause_automated_savings_for_prerequisites(uuid, timestamptz),
  public.pause_automated_savings_after_link_change(),
  public.stage_automated_savings(text, integer),
  public.claim_automated_savings(text),
  public.authorize_automated_savings_submission(uuid, uuid, bigint, timestamptz),
  public.record_automated_savings_observation(uuid, uuid, text, text, boolean),
  public.read_automated_savings_simulator_balance(uuid, uuid),
  public.run_automated_savings_simulator(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.stage_automated_savings(text, integer),
  public.claim_automated_savings(text),
  public.authorize_automated_savings_submission(uuid, uuid, bigint, timestamptz),
  public.record_automated_savings_observation(uuid, uuid, text, text, boolean),
  public.read_automated_savings_simulator_balance(uuid, uuid),
  public.run_automated_savings_simulator(uuid, uuid, boolean)
  to service_role;

notify pgrst, 'reload schema';
