-- Transfer enrollment is distinct from a Plaid connection, a savings goal's
-- balance link and its manual contribution journal. There is no live provider.
create table public.automated_savings_programs (
  household_id uuid primary key references public.households(id) on delete cascade,
  provider text not null check (provider in ('simulator', 'dwolla-sandbox')),
  active boolean not null default false
);

create table public.automated_savings_bindings (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('simulator', 'dwolla-sandbox')),
  customer_reference text not null check (length(customer_reference) between 1 and 256),
  funding_reference text not null check (length(funding_reference) between 1 and 256),
  verification_id uuid not null default gen_random_uuid(),
  verified_until timestamptz not null,
  revoked_at timestamptz,
  unique (provider, funding_reference)
);
create index automated_savings_bindings_customer_idx
  on public.automated_savings_bindings(provider, customer_reference);

create table public.automated_savings_worker_health (
  provider text primary key check (provider in ('simulator', 'dwolla-sandbox')),
  last_seen_at timestamptz not null
);

create table public.automated_savings_previews (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references public.savings_goals(id) on delete cascade,
  goal_revision integer not null,
  household_id uuid not null references public.households(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  timezone text not null,
  provider text not null check (provider in ('simulator', 'dwolla-sandbox')),
  customer_reference text not null,
  source_id uuid not null,
  destination_id uuid not null,
  source_reference text not null,
  destination_reference text not null,
  source_verification_id uuid not null,
  destination_verification_id uuid not null,
  amount_cents bigint not null check (amount_cents between 1 and 100000),
  reserve_cents bigint not null check (reserve_cents between 2500 and 10000000),
  cap_cents bigint not null check (cap_cents between amount_cents and 1000000),
  cadence text not null check (cadence in ('weekly', 'biweekly', 'monthly')),
  start_on date not null,
  end_on date not null check (end_on between start_on and start_on + 365),
  terms_version integer not null check (terms_version = 1),
  expires_at timestamptz not null,
  check (source_id <> destination_id and source_reference <> destination_reference)
);
create index automated_savings_previews_owner_idx on public.automated_savings_previews(owner_user_id, goal_id);
create index automated_savings_previews_expires_idx on public.automated_savings_previews(expires_at);

create table public.automated_savings_rules (
  -- A preview ID is also its activation idempotency key. Copy the reviewed
  -- mandate into the permanent audit record, so expired previews can be purged.
  id uuid primary key,
  goal_id uuid not null references public.savings_goals(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  timezone text not null,
  provider text not null check (provider in ('simulator', 'dwolla-sandbox')),
  customer_reference text not null,
  source_id uuid not null,
  destination_id uuid not null,
  source_reference text not null,
  destination_reference text not null,
  source_verification_id uuid not null,
  destination_verification_id uuid not null,
  amount_cents bigint not null check (amount_cents between 1 and 100000),
  reserve_cents bigint not null check (reserve_cents between 2500 and 10000000),
  cap_cents bigint not null check (cap_cents between amount_cents and 1000000),
  committed_cents bigint not null default 0 check (committed_cents between 0 and cap_cents),
  cadence text not null check (cadence in ('weekly', 'biweekly', 'monthly')),
  start_on date not null,
  end_on date not null check (end_on between start_on and start_on + 365),
  next_due_on date check (next_due_on between start_on and end_on),
  terms_version integer not null check (terms_version = 1),
  accepted_at timestamptz not null,
  accepted_session_id uuid,
  status text not null default 'active' check (status in ('active', 'paused', 'revoked', 'completed')),
  reason text check (reason in ('owner', 'prerequisites', 'ended', 'cap')),
  revision integer not null default 1,
  changed_at timestamptz not null,
  check (source_id <> destination_id and source_reference <> destination_reference)
);
create unique index automated_savings_one_rule_per_goal on public.automated_savings_rules(goal_id)
  where status in ('active', 'paused');
create index automated_savings_rules_due_idx on public.automated_savings_rules(provider, next_due_on)
  where status = 'active';
create index automated_savings_rules_history_idx on public.automated_savings_rules(goal_id, accepted_at desc, id);
create index automated_savings_rules_owner_idx on public.automated_savings_rules(owner_user_id);
create index automated_savings_rules_source_idx on public.automated_savings_rules(source_id);

create table public.automated_savings_rule_events (
  rule_id uuid not null references public.automated_savings_rules(id) on delete cascade,
  revision integer not null,
  action text not null check (action in ('activated', 'paused', 'resumed', 'revoked', 'completed')),
  reason text check (reason in ('owner', 'prerequisites', 'ended', 'cap')),
  recorded_at timestamptz not null,
  primary key (rule_id, revision)
);

create table public.automated_savings_occurrences (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid not null references public.automated_savings_rules(id) on delete cascade,
  due_on date not null,
  amount_cents bigint not null check (amount_cents between 1 and 100000),
  provider text not null check (provider in ('simulator', 'dwolla-sandbox')),
  source_id uuid not null,
  status text not null check (status in ('scheduled', 'submitting', 'pending', 'unknown', 'settled', 'failed', 'returned', 'skipped')),
  reason text check (reason in ('missed-date', 'inactive', 'prerequisites', 'unverified-balance', 'reserve', 'another-transfer', 'cap', 'provider')),
  lease_token uuid,
  lease_until timestamptz,
  check_after timestamptz,
  authorized_at timestamptz,
  submit_by timestamptz,
  terminal_seen_at timestamptz,
  provider_transfer_id text check (length(provider_transfer_id) between 1 and 256),
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  unique (rule_id, due_on),
  unique (provider, provider_transfer_id)
);
create index automated_savings_occurrences_work_idx
  on public.automated_savings_occurrences(provider, check_after, lease_until)
  where status in ('scheduled', 'submitting', 'pending', 'unknown', 'settled');
create index automated_savings_occurrences_source_idx on public.automated_savings_occurrences(source_id, authorized_at desc)
  where authorized_at is not null;

do $$
declare
  relation text;
begin
  foreach relation in array array['programs', 'bindings', 'worker_health', 'previews', 'rules', 'rule_events', 'occurrences'] loop
    execute format('alter table public.%I enable row level security', 'automated_savings_' || relation);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', 'automated_savings_' || relation);
  end loop;
end;
$$;

-- Bind only independently verified synthetic accounts in explicitly enrolled
-- sandbox workspaces. A user's household role or ability to read shared
-- balances never substitutes for actual ownership of both funding sources.
create function public.automated_savings_bindings_ready(
  p_household_id uuid, p_user_id uuid, p_source_id uuid, p_destination_id uuid,
  p_provider text, p_source_generation uuid, p_destination_generation uuid,
  p_now timestamptz
)
returns boolean language sql stable set search_path = '' as $$
  select p_source_id <> p_destination_id and exists (
    select 1 from public.automated_savings_programs program
    join public.households household on household.id = program.household_id
    join public.automated_savings_worker_health worker on worker.provider = program.provider
    join public.profiles profile on profile.id = p_user_id and profile.household_id = household.id
    join public.household_members member on member.user_id = profile.id and member.household_id = household.id
    join public.automated_savings_bindings source on source.account_id = p_source_id
    join public.automated_savings_bindings dest on dest.account_id = p_destination_id
    join public.accounts source_account on source_account.id = source.account_id
    join public.accounts dest_account on dest_account.id = dest.account_id
    where program.household_id = p_household_id and program.provider = p_provider and program.active
      and household.plaid_environment = 'sandbox'
      and worker.last_seen_at between p_now - interval '15 minutes' and p_now
      and source.provider = program.provider and dest.provider = program.provider
      and source.customer_reference = dest.customer_reference and source.funding_reference <> dest.funding_reference
      and not exists (select 1 from public.automated_savings_bindings conflict
        where conflict.provider = program.provider and conflict.customer_reference = source.customer_reference
          and (conflict.owner_user_id <> p_user_id or conflict.household_id <> p_household_id))
      and source.owner_user_id = p_user_id and dest.owner_user_id = p_user_id
      and source.household_id = p_household_id and dest.household_id = p_household_id
      and source.revoked_at is null and dest.revoked_at is null
      and source.verified_until > p_now and dest.verified_until > p_now
      and source.verification_id = p_source_generation and dest.verification_id = p_destination_generation
      and source_account.owner_user_id = p_user_id and dest_account.owner_user_id = p_user_id
      and source_account.household_id = p_household_id and dest_account.household_id = p_household_id
      and source_account.is_manual and dest_account.is_manual
      and source_account.plaid_item_id is null and dest_account.plaid_item_id is null
      and source_account.plaid_account_id is null and dest_account.plaid_account_id is null
      and source_account.type = 'depository' and dest_account.type = 'depository'
      and lower(btrim(source_account.subtype)) = 'checking' and lower(btrim(dest_account.subtype)) = 'savings'
      and source_account.currency = 'USD' and dest_account.currency = 'USD'
      and source_account.is_asset and dest_account.is_asset
      and source_account.deleted_at is null and dest_account.deleted_at is null
      and source_account.merged_into_account_id is null and dest_account.merged_into_account_id is null
      and not source_account.is_hidden and not dest_account.is_hidden
      and not exists (select 1 from public.account_deletion_requests request
        where request.user_id = p_user_id or (request.household_id = p_household_id
          and request.database_completed_at is null))
  );
$$;

create function public.automated_savings_next_date(p_date date, p_start date, p_cadence text)
returns date language sql immutable strict set search_path = '' as $$
  select case p_cadence
    when 'weekly' then p_date + 7
    when 'biweekly' then p_date + 14
    when 'monthly' then public.savings_contribution_month_date(
      (date_trunc('month', p_date) + interval '1 month')::date, p_start)
  end;
$$;

create function public.automated_savings_rule_summary(p_rule public.automated_savings_rules)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_rule.id, 'revision', p_rule.revision, 'status', p_rule.status, 'reason', p_rule.reason,
    'provider', p_rule.provider, 'acceptedAt', p_rule.accepted_at, 'cadence', p_rule.cadence,
    'startOn', p_rule.start_on, 'endOn', p_rule.end_on, 'nextOn', p_rule.next_due_on,
    'timezone', p_rule.timezone, 'amountCents', p_rule.amount_cents, 'reserveCents', p_rule.reserve_cents,
    'capCents', p_rule.cap_cents, 'committedCents', p_rule.committed_cents,
    'sourceName', (select name from public.accounts where id = p_rule.source_id
      and owner_user_id = p_rule.owner_user_id and household_id = p_rule.household_id and deleted_at is null),
    'destinationName', (select name from public.accounts where id = p_rule.destination_id
      and owner_user_id = p_rule.owner_user_id and household_id = p_rule.household_id and deleted_at is null)
  );
$$;

create function public.automated_savings_choices(p_goal_id uuid, p_household_id uuid, p_user_id uuid)
returns table (
  source_id uuid, source_name text, source_reference text, source_generation uuid,
  destination_id uuid, destination_name text, destination_reference text, destination_generation uuid,
  customer_reference text, provider text
)
language sql stable set search_path = '' as $$
  select source.account_id, source_account.name, source.funding_reference, source.verification_id,
    dest.account_id, dest_account.name, dest.funding_reference, dest.verification_id,
    source.customer_reference, source.provider
  from public.savings_goal_account_links link
  join public.automated_savings_bindings dest on dest.account_id = link.account_id
  join public.automated_savings_bindings source on source.household_id = dest.household_id
    and source.owner_user_id = dest.owner_user_id and source.provider = dest.provider
    and source.customer_reference = dest.customer_reference
  join public.accounts source_account on source_account.id = source.account_id
  join public.accounts dest_account on dest_account.id = dest.account_id
  where link.goal_id = p_goal_id and link.owner_user_id = p_user_id
    and public.automated_savings_bindings_ready(p_household_id, p_user_id, source.account_id, dest.account_id,
      source.provider, source.verification_id, dest.verification_id, statement_timestamp())
  order by source_account.name, source.account_id;
$$;

create function public.read_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_before_on date default null, p_before_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  goal public.savings_goals%rowtype;
  setup jsonb;
  rules jsonb;
  history jsonb;
  events jsonb;
begin
  if auth.uid() is null or not coalesce(public.financial_mfa_authorized(), false)
      or p_household_id is distinct from public.current_savings_household_id() then
    raise exception 'Verify your current savings workspace.' using errcode = '42501';
  end if;
  select * into goal from public.savings_goals
    where id = p_goal_id and household_id = p_household_id and owner_user_id = auth.uid();
  if not found then
    raise exception 'This goal is unavailable.' using errcode = '42501';
  end if;
  if (p_before_on is null) <> (p_before_id is null) then
    raise exception 'Invalid transfer history cursor.' using errcode = '22023';
  end if;

  select jsonb_build_object('provider', min(choice.provider), 'destination', min(choice.destination_name),
      'timezone', min(household.timezone),
      'today', min((statement_timestamp() at time zone household.timezone)::date),
      'sources', jsonb_agg(jsonb_build_object('id', choice.source_id, 'name', choice.source_name)
        order by choice.source_name, choice.source_id))
    into setup
    from public.automated_savings_choices(goal.id, goal.household_id, goal.owner_user_id) choice
    join public.households household on household.id = goal.household_id
    having count(*) > 0;

  select coalesce(jsonb_agg(public.automated_savings_rule_summary(rule)
      order by (rule.status in ('active', 'paused')) desc, rule.accepted_at desc, rule.id), '[]'::jsonb)
    into rules from (
      select * from public.automated_savings_rules
        where goal_id = goal.id and owner_user_id = goal.owner_user_id and household_id = goal.household_id
        order by (status in ('active', 'paused')) desc, accepted_at desc, id limit 1
    ) rule;

  select coalesce(jsonb_agg(jsonb_build_object('id', entry.id, 'ruleId', entry.rule_id, 'date', entry.due_on,
      'amountCents', entry.amount_cents, 'status', entry.status, 'reason', entry.reason, 'provider', entry.provider)
      order by entry.due_on desc, entry.id desc), '[]'::jsonb)
    into history from (
      select occurrence.* from public.automated_savings_occurrences occurrence
        join public.automated_savings_rules rule on rule.id = occurrence.rule_id
       where rule.goal_id = goal.id and rule.owner_user_id = goal.owner_user_id and rule.household_id = goal.household_id
         and (p_before_on is null or (occurrence.due_on, occurrence.id) < (p_before_on, p_before_id))
       order by occurrence.due_on desc, occurrence.id desc limit 21
    ) entry;

  select coalesce(jsonb_agg(jsonb_build_object('action', entry.action, 'reason', entry.reason, 'at', entry.recorded_at)
    order by entry.recorded_at desc, entry.revision desc), '[]'::jsonb)
    into events from (
      select event.* from public.automated_savings_rule_events event
      join public.automated_savings_rules rule on rule.id = event.rule_id
        and rule.goal_id = goal.id and rule.owner_user_id = goal.owner_user_id and rule.household_id = goal.household_id
      order by event.recorded_at desc, event.revision desc limit 20
    ) entry;

  return jsonb_build_object('setup', setup, 'rule', rules -> 0, 'history', history, 'events', events);
end;
$$;

create function public.preview_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_goal_revision integer, p_source_id uuid,
  p_amount_cents bigint, p_reserve_cents bigint, p_cap_cents bigint, p_cadence text, p_start_on date, p_end_on date
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  binding record;
  offer public.automated_savings_previews%rowtype;
  zone text;
  today date;
  due_date date := p_start_on;
  dates date[] := '{}';
  count_dates integer := 0;
begin
  if goal.revision is distinct from p_goal_revision then
    raise exception 'This goal changed. Review the latest version.' using errcode = '40001';
  end if;
  select household.timezone, (statement_timestamp() at time zone household.timezone)::date
    into strict zone, today from public.households household where household.id = goal.household_id;
  if p_source_id is null or p_amount_cents is null or p_amount_cents not between 1 and 100000
      or p_reserve_cents is null or p_reserve_cents not between 2500 and 10000000
      or p_cap_cents is null or p_cap_cents not between p_amount_cents and 1000000
      or p_cadence is null or p_cadence not in ('weekly', 'biweekly', 'monthly')
      or p_start_on is null or p_start_on not between today + 1 and today + 90
      or p_end_on is null or p_end_on not between p_start_on and p_start_on + 365 then
    raise exception 'Review the amount, reserve, total limit and dates.' using errcode = '22023';
  end if;
  if exists (select 1 from public.automated_savings_rules where goal_id = goal.id and status in ('active', 'paused')) then
    raise exception 'Revoke the current rule before reviewing a new schedule.' using errcode = '40001';
  end if;
  select * into binding from public.automated_savings_choices(goal.id, goal.household_id, goal.owner_user_id)
    where source_id = p_source_id;
  if not found then
    raise exception 'The owned checking and linked savings accounts must both be verified for this transfer program.' using errcode = '42501';
  end if;

  while due_date <= p_end_on and (count_dates + 1) * p_amount_cents <= p_cap_cents loop
    count_dates := count_dates + 1;
    if count_dates <= 5 then dates := array_append(dates, due_date); end if;
    due_date := public.automated_savings_next_date(due_date, p_start_on, p_cadence);
  end loop;
  -- Only the latest review from this user and goal can be accepted.
  delete from public.automated_savings_previews where goal_id = goal.id and owner_user_id = goal.owner_user_id;
  insert into public.automated_savings_previews (
    goal_id, goal_revision, household_id, owner_user_id, timezone, provider, customer_reference,
    source_id, destination_id, source_reference, destination_reference, source_verification_id,
    destination_verification_id, amount_cents, reserve_cents, cap_cents, cadence, start_on, end_on,
    terms_version, expires_at
  ) values (
    goal.id, goal.revision, goal.household_id, goal.owner_user_id, zone, binding.provider, binding.customer_reference,
    binding.source_id, binding.destination_id, binding.source_reference, binding.destination_reference,
    binding.source_generation, binding.destination_generation, p_amount_cents, p_reserve_cents, p_cap_cents,
    p_cadence, p_start_on, p_end_on, 1, statement_timestamp() + interval '10 minutes'
  ) returning * into offer;
  return jsonb_build_object(
    'id', offer.id, 'provider', offer.provider, 'expiresAt', offer.expires_at,
    'sourceName', binding.source_name, 'destinationName', binding.destination_name,
    'amountCents', p_amount_cents, 'reserveCents', p_reserve_cents, 'capCents', p_cap_cents,
    'cadence', p_cadence, 'startOn', p_start_on, 'endOn', p_end_on, 'timezone', zone,
    'scheduledDates', dates, 'maxTransfers', count_dates, 'maxScheduledCents', count_dates * p_amount_cents,
    'termsVersion', offer.terms_version);
end;
$$;

create function public.activate_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_preview_id uuid, p_terms_version integer, p_consent boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  offer public.automated_savings_previews%rowtype;
  rule public.automated_savings_rules%rowtype;
  binding record;
  zone text;
  now_at timestamptz := statement_timestamp();
begin
  if p_consent is not true or p_terms_version is distinct from 1 then
    raise exception 'Accept the current transfer terms before activating.' using errcode = '22023';
  end if;
  -- A retry only acknowledges this exact mandate. It never reactivates a rule.
  select * into rule from public.automated_savings_rules
    where id = p_preview_id and goal_id = goal.id and owner_user_id = goal.owner_user_id and household_id = goal.household_id;
  if found then return public.automated_savings_rule_summary(rule); end if;

  select * into offer from public.automated_savings_previews
    where id = p_preview_id and goal_id = goal.id and owner_user_id = goal.owner_user_id and household_id = goal.household_id
    for update;
  if not found or offer.expires_at <= now_at or offer.goal_revision <> goal.revision then
    raise exception 'This review expired or the goal changed. Review the schedule again.' using errcode = '40001';
  end if;
  select timezone into strict zone from public.households where id = goal.household_id for key share;
  if offer.timezone is distinct from zone or offer.start_on <= (now_at at time zone zone)::date
      or exists (select 1 from public.automated_savings_rules where goal_id = goal.id and status in ('active', 'paused')) then
    raise exception 'The schedule changed. Review the latest dates and rule.' using errcode = '40001';
  end if;
  select * into binding from public.automated_savings_choices(goal.id, goal.household_id, goal.owner_user_id)
    where source_id = offer.source_id and destination_id = offer.destination_id
      and source_generation = offer.source_verification_id and destination_generation = offer.destination_verification_id
      and source_reference = offer.source_reference and destination_reference = offer.destination_reference
      and customer_reference = offer.customer_reference and provider = offer.provider;
  if not found then
    raise exception 'Transfer account verification changed. Review the current accounts.' using errcode = '40001';
  end if;

  insert into public.automated_savings_rules (
    id, goal_id, household_id, owner_user_id, timezone, provider, customer_reference,
    source_id, destination_id, source_reference, destination_reference, source_verification_id,
    destination_verification_id, amount_cents, reserve_cents, cap_cents, cadence,
    start_on, end_on, next_due_on, terms_version, accepted_at, accepted_session_id, changed_at
  ) values (
    offer.id, goal.id, goal.household_id, goal.owner_user_id, offer.timezone, offer.provider, offer.customer_reference,
    offer.source_id, offer.destination_id, offer.source_reference, offer.destination_reference,
    offer.source_verification_id, offer.destination_verification_id, offer.amount_cents, offer.reserve_cents, offer.cap_cents,
    offer.cadence, offer.start_on, offer.end_on, offer.start_on, offer.terms_version, now_at,
    nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id', '')::uuid, now_at
  ) returning * into rule;
  insert into public.automated_savings_rule_events (rule_id, revision, action, recorded_at)
    values (rule.id, rule.revision, 'activated', now_at);
  delete from public.automated_savings_previews where id = offer.id;
  return public.automated_savings_rule_summary(rule);
end;
$$;

-- Revalidate pinned routing, the signed-in owner's current workspace and the
-- goal's current savings link every time a rule is resumed or could submit.
create function public.automated_savings_rule_ready(p_rule public.automated_savings_rules, p_now timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.savings_goals goal
    join public.savings_goal_account_links link on link.goal_id = goal.id
    join public.households household on household.id = goal.household_id
    join public.automated_savings_bindings source on source.account_id = p_rule.source_id
    join public.automated_savings_bindings dest on dest.account_id = p_rule.destination_id
    where goal.id = p_rule.goal_id and goal.owner_user_id = p_rule.owner_user_id
      and goal.household_id = p_rule.household_id and household.timezone = p_rule.timezone
      and link.owner_user_id = goal.owner_user_id and link.account_id = p_rule.destination_id
      and source.customer_reference = p_rule.customer_reference and dest.customer_reference = p_rule.customer_reference
      and source.funding_reference = p_rule.source_reference and dest.funding_reference = p_rule.destination_reference
      and public.automated_savings_bindings_ready(p_rule.household_id, p_rule.owner_user_id, p_rule.source_id,
        p_rule.destination_id, p_rule.provider, p_rule.source_verification_id, p_rule.destination_verification_id, p_now)
  );
$$;

create function public.change_automated_savings(
  p_household_id uuid, p_goal_id uuid, p_rule_id uuid, p_revision integer, p_action text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  goal public.savings_goals := public.lock_savings_contribution_plan_goal(p_household_id, p_goal_id);
  rule public.automated_savings_rules%rowtype;
  next_date date;
  today date;
  now_at timestamptz := statement_timestamp();
begin
  select * into rule from public.automated_savings_rules
    where id = p_rule_id and goal_id = goal.id and household_id = goal.household_id and owner_user_id = goal.owner_user_id
    for update;
  if not found or p_action is null or p_action not in ('pause', 'resume', 'revoke') then
    raise exception 'This transfer rule is unavailable.' using errcode = '42501';
  end if;

  if (p_action = 'pause' and rule.status = 'paused') or (p_action = 'revoke' and rule.status = 'revoked') then
    return public.automated_savings_rule_summary(rule);
  end if;
  if rule.revision is distinct from p_revision or rule.status not in ('active', 'paused')
    or (p_action = 'resume' and rule.status <> 'paused') then
    raise exception 'This rule changed. Review its current status.' using errcode = '40001';
  end if;

  if p_action = 'resume' then
    today := (now_at at time zone rule.timezone)::date;
    if not public.automated_savings_rule_ready(rule, now_at) then
      raise exception 'Transfer prerequisites changed. Verify the accounts and schedule before resuming.' using errcode = '40001';
    end if;
    next_date := rule.next_due_on;
    while next_date <= today and next_date <= rule.end_on loop
      insert into public.automated_savings_occurrences (rule_id, due_on, amount_cents, provider, source_id, status, reason)
        values (rule.id, next_date, rule.amount_cents, rule.provider, rule.source_id, 'skipped', 'inactive')
        on conflict (rule_id, due_on) do nothing;
      next_date := public.automated_savings_next_date(next_date, rule.start_on, rule.cadence);
    end loop;
    if next_date is null or next_date > rule.end_on or rule.committed_cents + rule.amount_cents > rule.cap_cents then
      raise exception 'This schedule has no remaining transfer dates. Revoke it to create a new rule.' using errcode = '22023';
    end if;
  elsif p_action = 'pause' then
    next_date := rule.next_due_on;
  end if;

  update public.automated_savings_rules set next_due_on = next_date,
    status = case p_action when 'pause' then 'paused' when 'resume' then 'active' else 'revoked' end,
    reason = case when p_action = 'resume' then null else 'owner' end, changed_at = now_at, revision = revision + 1
    where id = rule.id returning * into rule;
  insert into public.automated_savings_rule_events (rule_id, revision, action, reason, recorded_at)
    values (rule.id, rule.revision,
      case p_action when 'pause' then 'paused' when 'resume' then 'resumed' else 'revoked' end, rule.reason, now_at);
  if p_action <> 'resume' then
    update public.automated_savings_occurrences set status = 'skipped', reason = 'inactive',
      lease_token = null, lease_until = null, updated_at = now_at
      where rule_id = rule.id and status = 'scheduled';
  end if;
  return public.automated_savings_rule_summary(rule);
end;
$$;

create function public.automated_savings_deletion_blocked(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.automated_savings_rules rule
    join public.automated_savings_occurrences occurrence on occurrence.rule_id = rule.id
    where rule.owner_user_id = p_user_id and occurrence.status in ('submitting', 'pending', 'unknown'));
$$;

-- In-flight settlement remains discoverable until reconciliation resolves it.
-- Once resolved, synthetic records follow the normal goal deletion lifecycle.
create function public.guard_automated_savings_rule_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.automated_savings_occurrences
    where rule_id = old.id and status in ('submitting', 'pending', 'unknown')) then
    raise exception 'A savings transfer is still being confirmed. Check its status before deleting this goal.' using errcode = '55000';
  end if;
  return old;
end;
$$;
create trigger guard_automated_savings_rule_delete before delete on public.automated_savings_rules
  for each row execute function public.guard_automated_savings_rule_delete();

revoke all on function public.automated_savings_bindings_ready(uuid, uuid, uuid, uuid, text, uuid, uuid, timestamptz),
  public.automated_savings_next_date(date, date, text),
  public.automated_savings_rule_summary(public.automated_savings_rules),
  public.automated_savings_choices(uuid, uuid, uuid),
  public.automated_savings_rule_ready(public.automated_savings_rules, timestamptz),
  public.read_automated_savings(uuid, uuid, date, uuid),
  public.preview_automated_savings(uuid, uuid, integer, uuid, bigint, bigint, bigint, text, date, date),
  public.activate_automated_savings(uuid, uuid, uuid, integer, boolean),
  public.change_automated_savings(uuid, uuid, uuid, integer, text),
  public.automated_savings_deletion_blocked(uuid),
  public.guard_automated_savings_rule_delete()
  from public, anon, authenticated, service_role;
grant execute on function public.read_automated_savings(uuid, uuid, date, uuid),
  public.preview_automated_savings(uuid, uuid, integer, uuid, bigint, bigint, bigint, text, date, date),
  public.activate_automated_savings(uuid, uuid, uuid, integer, boolean),
  public.change_automated_savings(uuid, uuid, uuid, integer, text)
  to authenticated;
grant execute on function public.automated_savings_deletion_blocked(uuid) to service_role;
notify pgrst, 'reload schema';
