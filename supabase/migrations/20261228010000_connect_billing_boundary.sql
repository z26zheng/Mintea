create schema mintea_billing;
revoke all on schema mintea_billing from public, anon, authenticated, service_role;

-- A row identifies an explicitly managed household. Pausing checkout does
-- not remove the row or end an already verified paid term.
create table mintea_billing.policy (
  household_id uuid primary key references public.households(id) on delete cascade,
  checkout_enabled boolean not null default false,
  funded_through timestamptz check (isfinite(funded_through)),
  legacy_automation_through timestamptz check (isfinite(legacy_automation_through))
);

create function mintea_billing.keep_policy()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    -- Serialize the first opt-in with admissions through the legacy path.
    perform 1 from mintea_plaid_pilot.policy where singleton for update;
    if new.checkout_enabled then
      raise exception 'Connect checkout must be paused at opt-in' using errcode = '23514';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' and not exists (select 1 from public.households where id = old.household_id) then
    return old;
  end if;
  if tg_op <> 'UPDATE' then
    raise exception 'Connect billing remains managed until household deletion' using errcode = '23514';
  end if;
  if new.household_id is distinct from old.household_id then
    raise exception 'The Connect billing policy cannot change households' using errcode = '23514';
  end if;
  if new.legacy_automation_through is not null and (old.legacy_automation_through is null
      or new.legacy_automation_through > old.legacy_automation_through) then
    raise exception 'The existing bank transition cannot be extended' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger connect_keep_billing_policy before insert or update or delete on mintea_billing.policy
  for each row execute function mintea_billing.keep_policy();
create trigger connect_keep_billing_policy_on_truncate before truncate on mintea_billing.policy
  for each statement execute function mintea_billing.keep_policy();

-- Carry only the existing bank authorizations that the operator funded for
-- the transition. A new Item or a new household membership cannot use them.
create table mintea_billing.legacy_automation_items (
  item_id uuid primary key references public.plaid_items(id) on delete cascade,
  household_id uuid not null references mintea_billing.policy(household_id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  membership_token uuid not null
);
create index connect_legacy_automation_household on mintea_billing.legacy_automation_items(household_id);
alter table mintea_billing.legacy_automation_items enable row level security;

create function mintea_billing.capture_legacy_automation_items()
returns trigger language plpgsql set search_path = '' as $$
declare
  item_count integer;
  checked_at timestamptz;
begin
  insert into mintea_billing.legacy_automation_items (item_id, household_id, owner_id, membership_token)
    select i.id, i.household_id, i.owner_user_id, member.membership_token from public.plaid_items i
    join public.households h on h.id = i.household_id and h.plaid_environment = 'production'
    join public.profiles profile on profile.id = i.owner_user_id and profile.household_id = i.household_id
    join public.household_members member on member.user_id = i.owner_user_id and member.household_id = i.household_id
      and member.role in ('owner','member')
    join public.plaid_item_secrets secret on secret.item_id = i.id and nullif(secret.access_token, '') is not null
    where i.household_id = new.household_id and i.plaid_environment = 'production'
      and i.disconnect_requested_at is null and i.status <> 'revoked'
      and not exists (select 1 from public.account_deletion_requests deletion where deletion.user_id = i.owner_user_id);
  get diagnostics item_count = row_count;
  if item_count = 0 and new.legacy_automation_through is null then return new; end if;

  perform 1 from mintea_connect.policy p where p.household_id = new.household_id and p.enabled for share;
  if found then
    checked_at := clock_timestamp();
    perform 1 from mintea_connect.provider_windows w
      where w.household_id = new.household_id and w.starts_at <= checked_at and w.ends_at > checked_at
        and item_count between 1 and w.carried_slots and new.legacy_automation_through > checked_at
        and new.legacy_automation_through <= w.ends_at and new.legacy_automation_through <= new.funded_through
        and mintea_connect.window_evidence_is_consistent(w)
      for share;
    if found then return new; end if;
  end if;
  raise exception 'Fund the existing bank transition before Connect opt-in' using errcode = '23514';
end;
$$;

create trigger connect_capture_legacy_automation after insert on mintea_billing.policy
  for each row execute function mintea_billing.capture_legacy_automation_items();

create table mintea_billing.budget (
  singleton boolean primary key default true check (singleton),
  checkout_limit integer check (checkout_limit > 0),
  reviewed_model text check (reviewed_model ~ '^[0-9a-f]{64}$'),
  reviewed_at timestamptz check (isfinite(reviewed_at)),
  reviewed_checkout_through timestamptz check (isfinite(reviewed_checkout_through)),
  reviewed_opening_service_days integer check (reviewed_opening_service_days between 0 and 28),
  window_start timestamptz,
  requests integer not null default 0 check (requests between 0 and 120),
  issued integer not null default 0 check (issued >= 0),
  check (checkout_limit is null or checkout_limit >= issued),
  check ((reviewed_checkout_through is null) = (reviewed_opening_service_days is null))
);
insert into mintea_billing.budget default values;

-- The initial model covers these exact cohorts and provider windows.
create table mintea_billing.opening_windows (
  household_id uuid primary key references mintea_billing.policy(household_id) on delete cascade,
  reviewed_model text not null check (reviewed_model ~ '^[0-9a-f]{64}$'),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  check (isfinite(starts_at) and isfinite(ends_at) and ends_at > starts_at)
);
alter table mintea_billing.opening_windows enable row level security;

create function mintea_billing.keep_budget()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op <> 'UPDATE' or new.issued < old.issued then
    raise exception 'The checkout budget cannot be reset' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger connect_keep_billing_budget before update or delete on mintea_billing.budget
  for each row execute function mintea_billing.keep_budget();
create trigger connect_keep_billing_budget_on_truncate before truncate on mintea_billing.budget
  for each statement execute function mintea_billing.keep_budget();

create table mintea_billing.pacing (
  household_id uuid not null references public.households(id) on delete cascade,
  action text not null,
  last_request timestamptz not null,
  primary key (household_id, action)
);
alter table mintea_billing.pacing enable row level security;

create table mintea_billing.subjects (
  id uuid primary key default gen_random_uuid(),
  payer_id uuid references auth.users(id) on delete set null,
  household_id uuid references public.households(id) on delete set null,
  unique (payer_id, household_id)
);
create table mintea_billing.checkouts (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references mintea_billing.subjects(id),
  household_id uuid references public.households(id) on delete set null,
  membership_token uuid not null,
  source text not null check (source in ('stripe','apple','google')),
  cadence text not null check (cadence in ('monthly','annual')),
  created_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > created_at),
  resolved_at timestamptz,
  released_at timestamptz,
  -- Only a funded reservation or an owner-reviewed renewal can set this.
  -- A provider decision is still required before releasing the authorization.
  funding_review text check (funding_review ~ '^[0-9a-f]{64}$'),
  stripe_session text unique check (source = 'stripe' or stripe_session is null),
  check (resolved_at is null or released_at is null)
);
create unique index connect_open_household_checkout on mintea_billing.checkouts(household_id)
  where resolved_at is null and released_at is null;
create table mintea_billing.restores (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references mintea_billing.subjects(id) on delete cascade,
  membership_token uuid not null,
  source text not null check (source in ('stripe','apple','google')),
  expires_at timestamptz not null
);
create table mintea_billing.subscriptions (
  source text not null check (source in ('stripe','apple','google')),
  environment text not null check (environment in ('production','sandbox')),
  lineage_digest bytea not null check (octet_length(lineage_digest) = 32),
  subject_id uuid not null references mintea_billing.subjects(id),
  checkout_id uuid not null unique references mintea_billing.checkouts(id),
  -- Stripe needs its subscription ID to look up an existing customer.
  -- The digest remains reserved after deletion; the raw reference does not.
  source_reference text check (source = 'stripe' or source_reference is null),
  offer text not null default 'connect-us-499-4999-2-logins-1-check-v1'
    check (offer = 'connect-us-499-4999-2-logins-1-check-v1'),
  cadence text not null check (cadence in ('monthly','annual')),
  status text not null check (status in ('pending','active','cancelling','past_due','lapsed','refunded','revoked')),
  verified_at timestamptz not null,
  paid_through timestamptz,
  grace_through timestamptz,
  -- Expiry, refunds and failed collections alone do not prove that a
  -- subscription stopped billing. Keep one possible charge per household.
  provider_closed boolean not null default false,
  -- Store the last verified Stripe period and a one-way charge fingerprint.
  stripe_payment_term jsonb check (source = 'stripe' or stripe_payment_term is null),
  -- Retain the last fully verified native period across a lapse or a refund.
  store_period_end timestamptz check (store_period_end is null or (source <> 'stripe' and isfinite(store_period_end))),
  store_service_end timestamptz check (store_service_end is null or (source <> 'stripe' and isfinite(store_service_end))),
  store_period_start timestamptz check (store_period_start is null or (source <> 'stripe' and isfinite(store_period_start))),
  store_app text check (store_app is null or (source <> 'stripe' and store_app ~ '^app[A-Za-z0-9_-]{1,252}$')),
  store_transaction text check (store_transaction is null or (source <> 'stripe' and store_transaction ~ '^[a-f0-9]{64}$')),
  store_next_cadence text check (store_next_cadence is null or (source <> 'stripe' and store_next_cadence in ('monthly','annual'))),
  store_signal text check (store_signal is null or (source <> 'stripe' and store_signal in ('refund','reversal'))),
  store_signal_at timestamptz check (store_signal_at is null or (source <> 'stripe' and isfinite(store_signal_at))),
  store_transition_review jsonb check (store_transition_review is null or source <> 'stripe'),
  store_signal_transaction text check (store_signal_transaction is null or (source <> 'stripe' and store_signal_transaction ~ '^[a-f0-9]{64}$')),
  check (not provider_closed or status in ('lapsed','refunded','revoked')),
  primary key (source, environment, lineage_digest)
);
create index connect_subscriptions_subject on mintea_billing.subscriptions(subject_id);
-- Keep old native lineage identities reserved after the provider switches
-- the active subscription attached to an already authorized purchase.
create table mintea_billing.retired_store_lineages (
  source text not null check (source in ('apple','google')),
  lineage_digest bytea not null check (octet_length(lineage_digest) = 32),
  checkout_id uuid not null references mintea_billing.checkouts(id),
  primary key (source, lineage_digest)
);
create table mintea_billing.events (
  event_digest bytea primary key check (octet_length(event_digest) = 32),
  snapshot_digest bytea not null check (octet_length(snapshot_digest) = 32)
);

alter table mintea_billing.policy enable row level security;
alter table mintea_billing.budget enable row level security;
alter table mintea_billing.subjects enable row level security;
alter table mintea_billing.checkouts enable row level security;
alter table mintea_billing.restores enable row level security;
alter table mintea_billing.subscriptions enable row level security;
alter table mintea_billing.events enable row level security;
alter table mintea_billing.retired_store_lineages enable row level security;
revoke all on all tables in schema mintea_billing from public, anon, authenticated, service_role;

create function mintea_billing.keep_subject()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.id <> old.id or (new.payer_id is not null and new.payer_id is distinct from old.payer_id)
    or (new.household_id is not null and new.household_id is distinct from old.household_id) then
    raise exception 'A billing subject cannot be reassigned' using errcode = '23514';
  end if;
  if new.payer_id is null or new.household_id is null then
    update mintea_billing.subscriptions set source_reference = null, store_app = null,
      store_transaction = null, store_period_start = null, store_signal = null, store_signal_at = null,
      store_signal_transaction = null where subject_id = old.id;
    update mintea_billing.checkouts set stripe_session = null where subject_id = old.id;
    delete from mintea_billing.restores where subject_id = old.id;
  end if;
  return new;
end;
$$;
create trigger connect_keep_billing_subject before update on mintea_billing.subjects
  for each row execute function mintea_billing.keep_subject();

create function mintea_billing.is_managed(p_household_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from mintea_billing.policy p where p.household_id = p_household_id);
$$;

create function mintea_billing.subscription_end(p_status text, p_paid_through timestamptz, p_grace_through timestamptz)
returns timestamptz language sql immutable set search_path = '' as $$
  select case when p_status in ('active','cancelling') then p_paid_through
    when p_status = 'past_due' then p_grace_through end;
$$;

create function mintea_billing.coverage_ends_at(p_household_id uuid)
returns timestamptz language sql volatile set search_path = '' as $$
  select max(ending) from mintea_billing.subscriptions s
  join mintea_billing.subjects subject on subject.id = s.subject_id
  join mintea_billing.checkouts c on c.id = s.checkout_id
  join public.profiles p on p.id = subject.payer_id and p.household_id = subject.household_id
  join public.households h on h.id = p.household_id and h.plaid_environment = 'production'
  join public.household_members m on m.user_id = p.id and m.household_id = h.id
    and m.membership_token = c.membership_token and m.role in ('owner','member')
  cross join lateral (select mintea_billing.subscription_end(s.status, s.paid_through, s.grace_through) as ending) term
  where h.id = p_household_id and s.environment = 'production' and ending > clock_timestamp()
    and mintea_billing.is_managed(h.id)
    and not exists (select 1 from public.account_deletion_requests d where d.user_id = p.id
      or (d.household_id = h.id and d.outcome = 'household-deleted' and d.database_completed_at is null));
$$;

create function mintea_billing.bank_automation_ends_at(p_household_id uuid, p_item_id uuid)
returns timestamptz language sql volatile set search_path = '' as $$
  select coalesce(mintea_billing.coverage_ends_at(p_household_id), (
    select least(p.legacy_automation_through, p.funded_through) from mintea_billing.legacy_automation_items grant_item
    join mintea_billing.policy p on p.household_id = grant_item.household_id
    join public.plaid_items i on i.id = grant_item.item_id and i.household_id = grant_item.household_id
      and i.owner_user_id = grant_item.owner_id
    join public.profiles profile on profile.id = i.owner_user_id and profile.household_id = i.household_id
    join public.household_members member on member.user_id = i.owner_user_id and member.household_id = i.household_id
      and member.membership_token = grant_item.membership_token and member.role in ('owner','member')
    where grant_item.household_id = p_household_id and grant_item.item_id = p_item_id
      and p.legacy_automation_through > clock_timestamp() and p.funded_through > clock_timestamp()
      and not exists (select 1 from public.account_deletion_requests d where d.user_id = i.owner_user_id
        or (d.household_id = p_household_id and d.outcome = 'household-deleted' and d.database_completed_at is null))
  ));
$$;

create function mintea_billing.current_membership(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text
) returns public.household_members language plpgsql set search_path = '' as $$
declare
  environment text;
  member public.household_members%rowtype;
begin
  select h.plaid_environment::text into environment from public.households h where h.id = p_household_id;
  if environment is null or public.plaid_exchange_scope_is_current(
      p_user_id, p_household_id, environment, p_session_id, p_aal) is not true then
    raise exception 'Could not verify the billing scope' using errcode = '42501';
  end if;
  select * into strict member from public.household_members m
    where m.user_id = p_user_id and m.household_id = p_household_id;
  return member;
end;
$$;

create function mintea_billing.bank_checkout_ready(p_household_id uuid)
returns boolean language plpgsql set search_path = '' as $$
declare ready boolean;
begin
  -- The later bank admission contract supplies the funded capacity check.
  -- This billing migration cannot enable checkout in its absence.
  if to_regprocedure('mintea_connect.paid_checkout_available(uuid)') is null then return false; end if;
  execute 'select mintea_connect.paid_checkout_available($1)' into ready using p_household_id;
  return ready is true;
end;
$$;

create function mintea_billing.opening_is_funded(p_household_id uuid)
returns boolean language sql set search_path = '' as $$
  select exists (
    select 1 from mintea_billing.budget budget
    join mintea_billing.opening_windows approved on approved.reviewed_model = budget.reviewed_model
    join mintea_billing.policy billing on billing.household_id = approved.household_id
    join mintea_connect.provider_windows actual on actual.household_id = approved.household_id
      and actual.starts_at = approved.starts_at and actual.ends_at = approved.ends_at
    where budget.singleton and approved.household_id = p_household_id
      and budget.reviewed_checkout_through > clock_timestamp()
      and actual.starts_at <= clock_timestamp() and actual.ends_at > clock_timestamp() and actual.reviewed_carry is null
      and actual.ends_at >= budget.reviewed_checkout_through + budget.reviewed_opening_service_days * interval '24 hours'
      -- The latest checkout lease ends by this boundary. Cover even the
      -- longest accepted annual term in absolute hours across DST changes.
      and billing.funded_through >= budget.reviewed_checkout_through + 368 * interval '24 hours'
  );
$$;

create function mintea_billing.checkout_available(p_household_id uuid)
returns boolean language sql set search_path = '' as $$
  select exists (
    select 1 from mintea_billing.policy p cross join mintea_billing.budget b
    join public.households h on h.id = p_household_id and h.plaid_environment = 'production'
    where p.household_id = p_household_id and p.checkout_enabled and p.funded_through > clock_timestamp()
      and b.singleton and b.issued < b.checkout_limit
      and b.reviewed_checkout_through >= clock_timestamp() + interval '60 minutes'
      and mintea_billing.opening_is_funded(p_household_id)
      and not exists (select 1 from mintea_billing.checkouts c where c.household_id = p_household_id
        and c.resolved_at is null and c.released_at is null)
      and not exists (select 1 from mintea_billing.subscriptions s
        join mintea_billing.checkouts c on c.id = s.checkout_id
        where c.household_id = p_household_id and s.environment = 'production'
          and (not s.provider_closed or s.store_next_cadence is not null))
      and mintea_billing.coverage_ends_at(p_household_id) is null
      and mintea_billing.bank_checkout_ready(p_household_id)
  );
$$;

create function public.read_connect_billing(p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text)
returns table (status text, checkout_available boolean, is_billing_owner boolean, purchase_source text,
  cadence text, coverage_ends_at timestamptz, provider_open boolean)
language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  coverage_ends_at := mintea_billing.coverage_ends_at(p_household_id);
  select s.status, s.source, s.cadence, subject.payer_id = p_user_id, not s.provider_closed or s.store_next_cadence is not null
    into status, purchase_source, cadence, is_billing_owner, provider_open
    from mintea_billing.subscriptions s join mintea_billing.subjects subject on subject.id = s.subject_id
    join mintea_billing.checkouts c on c.id = s.checkout_id
    join public.household_members payer on payer.user_id = subject.payer_id and payer.household_id = subject.household_id
      and payer.membership_token = c.membership_token
    where subject.household_id = p_household_id and s.environment = 'production'
    order by (coverage_ends_at is not null and
      mintea_billing.subscription_end(s.status, s.paid_through, s.grace_through) is not distinct from coverage_ends_at) desc,
      (s.provider_closed and s.store_next_cadence is null), s.verified_at desc limit 1;
  if exists (select 1 from mintea_billing.checkouts c where c.household_id = p_household_id
      and c.released_at is null and c.resolved_at is null) then
    status := 'checkout_pending';
  elsif coverage_ends_at is null and status in ('active','cancelling','past_due') then
    status := 'lapsed';
  end if;
  status := coalesce(status, 'free');
  is_billing_owner := coalesce(is_billing_owner, false);
  provider_open := coalesce(provider_open, false);
  checkout_available := member.role = 'owner' and mintea_billing.checkout_available(p_household_id);
  return next;
end;
$$;

-- Record an operator's private store evidence that a scheduled, past-due
-- change cannot collect or renew. Only the exact outstanding hold may clear.
create function mintea_billing.resolve_reviewed_store_transition(
  p_checkout uuid, p_cadence text, p_boundary timestamptz, p_review_digest text
)
returns boolean language plpgsql set search_path = '' as $$
declare evidence jsonb;
begin
  if p_cadence is null or p_cadence not in ('monthly','annual') or p_boundary is null
    or not isfinite(p_boundary) or p_boundary > clock_timestamp()
    or p_review_digest is null or p_review_digest !~ '^[a-f0-9]{64}$' then return false; end if;
  perform 1 from mintea_billing.policy p join mintea_billing.checkouts c on c.household_id = p.household_id
    join mintea_billing.subjects subject on subject.id = c.subject_id and subject.household_id = c.household_id
    where c.id = p_checkout and subject.payer_id is not null for update of p;
  if not found then return false; end if;

  evidence := jsonb_build_object('cadence', p_cadence, 'boundary', extract(epoch from p_boundary), 'digest', p_review_digest);
  update mintea_billing.subscriptions set store_next_cadence = null, store_transition_review = evidence,
    verified_at = greatest(verified_at, clock_timestamp())
    where checkout_id = p_checkout and source in ('apple','google') and environment = 'production'
      and provider_closed and store_next_cadence = p_cadence and store_period_end = p_boundary;
  return found or exists (select 1 from mintea_billing.subscriptions s where s.checkout_id = p_checkout
    and s.provider_closed and s.store_next_cadence is null and s.store_transition_review = evidence);
end;
$$;

create function public.begin_connect_checkout(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_source text, p_cadence text, p_model text
) returns table (billing_subject uuid, checkout_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  member public.household_members%rowtype;
  started timestamptz;
  reviewed_end timestamptz;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  if member.role <> 'owner' or p_source is null or p_source not in ('stripe','apple','google')
    or p_cadence is null or p_cadence not in ('monthly','annual') then return; end if;
  select b.reviewed_checkout_through into reviewed_end from mintea_billing.budget b where b.singleton for update;
  perform 1 from mintea_billing.policy p where p.household_id = p_household_id for update;
  if mintea_billing.checkout_available(p_household_id) is not true then return; end if;
  -- Check the current approval after locking the checkout budget, household,
  -- and provider window. The preceding Edge check may have expired in flight.
  if to_regclass('mintea_billing.monitor') is null then return; end if;
  perform 1 from mintea_billing.monitor where singleton for share;
  perform 1 from mintea_plaid_balance.policy where singleton for share;
  if public.connect_sales_funded(p_user_id, p_household_id, p_session_id, p_aal, p_model) is not true then return; end if;
  started := clock_timestamp();
  if reviewed_end is null or started + interval '60 minutes' > reviewed_end
    or mintea_billing.opening_is_funded(p_household_id) is not true then return; end if;
  insert into mintea_billing.subjects (payer_id, household_id) values (p_user_id, p_household_id)
    on conflict (payer_id, household_id) do nothing;
  select s.id into strict billing_subject from mintea_billing.subjects s
    where s.payer_id = p_user_id and s.household_id = p_household_id;
  insert into mintea_billing.checkouts as c
    (subject_id, household_id, membership_token, source, cadence, created_at, expires_at, funding_review)
    values (billing_subject, p_household_id, member.membership_token, p_source, p_cadence,
      started, started + interval '60 minutes', (select renewal_review from mintea_billing.monitor where singleton))
    returning c.id, c.expires_at into checkout_id, expires_at;
  update mintea_billing.budget set issued = issued + 1 where singleton;
  return next;
end;
$$;

create function public.release_connect_checkout(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_checkout_id uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  if member.role <> 'owner' then return false; end if;
  perform 1 from mintea_billing.policy p where p.household_id = p_household_id for update;
  -- Service callers must first confirm the provider cannot complete this
  -- checkout. Expiry alone is never proof of cancellation or nonpayment.
  update mintea_billing.checkouts c set stripe_session = null, released_at = coalesce(c.released_at, clock_timestamp())
    from mintea_billing.subjects s
    where c.id = p_checkout_id and c.household_id = p_household_id and c.membership_token = member.membership_token
      and c.subject_id = s.id and s.payer_id = p_user_id and c.resolved_at is null
      and not exists (select 1 from mintea_billing.subscriptions subscription where subscription.checkout_id = c.id);
  return found;
end;
$$;

create function public.read_connect_billing_owner(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_source text
) returns table (billing_subject uuid, source_reference text)
language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  if p_source is null or p_source not in ('stripe','apple','google') then return; end if;
  if member.role = 'owner' and mintea_billing.is_managed(p_household_id) then
    insert into mintea_billing.subjects (payer_id, household_id) values (p_user_id, p_household_id)
      on conflict (payer_id, household_id) do nothing;
  end if;
  return query select s.id, subscription.source_reference
    from mintea_billing.subjects s left join lateral (
      select p.source_reference, p.checkout_id from mintea_billing.subscriptions p
      join mintea_billing.checkouts c on c.id = p.checkout_id and c.membership_token = member.membership_token
      where p.subject_id = s.id and p.source = p_source and p.environment = 'production'
      order by (p.provider_closed and p.store_next_cadence is null), p.verified_at desc limit 1
    ) subscription on true
    where s.payer_id = p_user_id and s.household_id = p_household_id
      -- An unresolved checkout remains verifiable after a role change or
      -- lease expiry, within the purchaser's original membership and source.
      and (member.role = 'owner' or subscription.checkout_id is not null or exists (
        select 1 from mintea_billing.checkouts c where c.subject_id = s.id and c.household_id = p_household_id
          and c.membership_token = member.membership_token and c.source = p_source
          and c.resolved_at is null and c.released_at is null
      ));
end;
$$;

-- Only the original checkout owner can resume an open hosted session.
-- Never send the raw Stripe session ID to a different client or household.
create function public.read_connect_pending_checkout(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text
) returns table (billing_subject uuid, checkout_id uuid, source text, cadence text, expires_at timestamptz,
    stripe_session text, can_resume boolean)
language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  return query select s.id, c.id, c.source, c.cadence, c.expires_at, c.stripe_session,
    (member.role = 'owner' and c.expires_at > clock_timestamp() and
      not exists (select 1 from mintea_billing.subscriptions p where p.checkout_id = c.id))
    from mintea_billing.checkouts c join mintea_billing.subjects s on s.id = c.subject_id
    where c.household_id = p_household_id and c.membership_token = member.membership_token
      and s.payer_id = p_user_id and s.household_id = p_household_id
      and c.resolved_at is null and c.released_at is null;
end;
$$;

-- Record provider evidence even when the browser disappears. This does
-- not authorize a URL handoff. Recheck the login separately before that.
create function public.record_connect_stripe_session(
  p_billing_subject uuid, p_checkout_id uuid, p_stripe_session text, p_expired boolean
) returns boolean language plpgsql security definer set search_path = '' as $$
declare home uuid;
begin
  if p_expired is null or p_stripe_session is null or length(p_stripe_session) > 255
      or p_stripe_session !~ '^cs_live_[A-Za-z0-9_]+$' then return false; end if;
  select s.household_id into home from mintea_billing.subjects s
    where s.id = p_billing_subject and s.payer_id is not null;
  if home is null then return false; end if;
  perform 1 from mintea_billing.policy p where p.household_id = home for update;
  if not found then return false; end if;
  update mintea_billing.checkouts c set
    stripe_session = case when p_expired then null else p_stripe_session end,
    released_at = case when p_expired then coalesce(c.released_at, clock_timestamp()) end
    where c.id = p_checkout_id and c.subject_id = p_billing_subject and c.household_id = home
      and c.source = 'stripe' and c.resolved_at is null and (p_expired or c.released_at is null)
      and (c.stripe_session is null or c.stripe_session = p_stripe_session)
      and not exists (select 1 from mintea_billing.subscriptions s where s.checkout_id = c.id)
      and exists (select 1 from mintea_billing.subjects s where s.id = p_billing_subject
        and s.household_id = home and s.payer_id is not null);
  return found;
exception when unique_violation then return false;
end;
$$;

-- Provider status checks, restore and management are explicit operations.
-- Passive plan reads are local. No retries inside a provider's rate window.
create function public.reserve_connect_billing_request(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_action text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
  at_time timestamptz := clock_timestamp();
  started timestamptz := date_trunc('minute', at_time);
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  if p_action is null or p_action not in ('confirm','checkout','restore','resume','manage') then return false; end if;
  if not mintea_billing.is_managed(p_household_id) then return false; end if;
  if member.role <> 'owner' and not exists (
    select 1 from mintea_billing.subjects s join mintea_billing.checkouts c on c.subject_id = s.id
    where s.payer_id = p_user_id and s.household_id = p_household_id and c.membership_token = member.membership_token
  ) then return false; end if;
  insert into mintea_billing.pacing as pace(household_id, action, last_request)
    values (p_household_id, p_action, at_time)
    on conflict (household_id, action) do update set last_request = excluded.last_request
    where pace.last_request <= at_time - interval '5 seconds';
  if not found then return false; end if;
  update mintea_billing.budget set window_start = started, requests =
    case when window_start = started then requests + 1 else 1 end
    where singleton and (window_start is null or window_start < started or
      (window_start = started and requests < 120));
  return found;
end;
$$;

-- Hold sales until the audited offer, provider limits and balance policy
-- can cover the maximum advertised use. Pausing sales never revokes access.
create function public.connect_sales_funded(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_model text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
  operations_ready boolean;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  if to_regprocedure('mintea_billing.closure_sales_ready()') is null
    or to_regprocedure('mintea_billing.renewal_sales_ready()') is null then return false; end if;
  execute 'select mintea_billing.closure_sales_ready() and mintea_billing.renewal_sales_ready()' into operations_ready;
  if operations_ready is not true then return false; end if;
  if member.role <> 'owner' or p_model is null or p_model !~ '^[0-9a-f]{64}$' then return false; end if;
  return exists (
    select 1 from mintea_billing.policy p cross join mintea_billing.budget b
      cross join mintea_plaid_balance.policy limits
    where p.household_id = p_household_id and p.checkout_enabled
      and b.singleton and b.reviewed_model = p_model and b.reviewed_at <= clock_timestamp()
      and b.reviewed_at > clock_timestamp() - interval '30 days'
      and mintea_billing.opening_is_funded(p_household_id)
      and b.checkout_limit is not null and b.issued <= b.checkout_limit
      and limits.singleton and limits.enabled and limits.household_monthly_limit >= 2
      and limits.service_monthly_limit >= 2 * b.checkout_limit::bigint
  );
end;
$$;

create function public.begin_connect_restore(
  p_user_id uuid, p_household_id uuid, p_session_id uuid, p_aal text, p_source text
) returns table (billing_subject uuid, restore_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare member public.household_members%rowtype;
begin
  member := mintea_billing.current_membership(p_user_id, p_household_id, p_session_id, p_aal);
  select owner.billing_subject into billing_subject
    from public.read_connect_billing_owner(p_user_id, p_household_id, p_session_id, p_aal, p_source) owner;
  if billing_subject is null then return; end if;
  insert into mintea_billing.restores as r (subject_id, membership_token, source, expires_at)
    values (billing_subject, member.membership_token, p_source, clock_timestamp() + interval '60 minutes')
    returning r.id, r.expires_at into restore_id, expires_at;
  return next;
end;
$$;

create function public.apply_verified_connect_event(
  p_source text, p_environment text, p_event_id text, p_lineage text, p_billing_subject uuid,
  p_checkout_id uuid, p_restore_id uuid, p_cadence text, p_status text, p_purchased_at timestamptz,
  p_verified_at timestamptz, p_paid_through timestamptz, p_grace_through timestamptz, p_provider_closed boolean,
  p_stripe_term jsonb default null, p_store_period_start timestamptz default null, p_store_evidence jsonb default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  subject mintea_billing.subjects%rowtype;
  checkout mintea_billing.checkouts%rowtype;
  subscription mintea_billing.subscriptions%rowtype;
  member public.household_members%rowtype;
  lineage bytea;
  event_key bytea;
  snapshot bytea;
  previous bytea;
  ending timestamptz;
  existing_end timestamptz;
  existing boolean;
  stripe_term jsonb;
  same_stripe_term boolean := false;
  later_stripe_term boolean := false;
  restores_paid_term boolean := false;
  later_store_term boolean := false;
  store_transition boolean := false;
  store_reversal boolean := false;
  native_app text;
  native_transaction text;
  native_next text;
  native_predecessor text;
  native_signal text;
  native_signal_at timestamptz;
  native_key bigint;
  predecessor_key bigint;
begin
  if p_source is null or p_source not in ('stripe','apple','google')
    or p_environment is distinct from 'production'
    or p_event_id is null or length(p_event_id) > 255 or p_event_id !~ '^[A-Za-z0-9._:=+/-]+$'
    or p_lineage is null or length(p_lineage) > 512 or p_lineage !~ '^[A-Za-z0-9._:=+/-]+$'
    or p_cadence is null or p_cadence not in ('monthly','annual')
    or p_status is null or p_status not in ('pending','active','cancelling','past_due','lapsed','refunded','revoked')
    or p_provider_closed is null or (p_provider_closed and p_status not in ('lapsed','refunded','revoked'))
    or p_verified_at is null or not isfinite(p_verified_at) or p_verified_at > clock_timestamp() + interval '5 minutes'
    or p_purchased_at is null or not isfinite(p_purchased_at) or p_purchased_at > p_verified_at
    or (p_status in ('active','cancelling') and p_paid_through is null)
    or (p_paid_through is not null and (not isfinite(p_paid_through) or p_paid_through <= p_purchased_at
      or p_paid_through > p_verified_at + interval '2 years'))
    or (p_grace_through is not null and (not isfinite(p_grace_through) or p_paid_through is null
      or p_grace_through < p_paid_through or p_grace_through > p_paid_through + interval '90 days')) then return false; end if;

  -- Only the server verifier can supply a positive store payment period.
  -- Do not infer one from a pending notification, SDK result or restore.
  if p_store_period_start is not null and (
      p_source = 'stripe' or p_status not in ('active','cancelling','past_due')
      or not isfinite(p_store_period_start) or p_store_period_start < p_purchased_at
      or p_store_period_start > p_verified_at or p_paid_through is null
      or extract(epoch from p_paid_through - p_store_period_start) not between
        case when p_cadence = 'monthly' then 27 else 364 end * 86400 and
        case when p_cadence = 'monthly' then 33 else 368 end * 86400
    ) then return false; end if;

  if p_store_evidence is not null then
    if p_source = 'stripe' or jsonb_typeof(p_store_evidence) is distinct from 'object'
      or p_store_evidence - array['app','transaction','nextCadence','predecessor','signal','signalAt'] <> '{}'::jsonb
      or coalesce(p_store_evidence->>'app', '') !~ '^app[A-Za-z0-9_-]{1,252}$'
      or coalesce(p_store_evidence->>'transaction', '') !~ '^[a-f0-9]{64}$' then return false; end if;
    native_app := p_store_evidence->>'app';
    native_transaction := p_store_evidence->>'transaction';
    native_next := p_store_evidence->>'nextCadence';
    native_predecessor := p_store_evidence->>'predecessor';
    native_signal := p_store_evidence->>'signal';
    if (native_next is not null and (native_next not in ('monthly','annual') or native_next = p_cadence
        or p_store_period_start is null or p_status <> 'active'))
      or (native_predecessor is not null and (native_predecessor !~ '^sub[A-Za-z0-9_-]{1,240}$'
        or native_predecessor = p_lineage or p_store_period_start is null))
      or ((native_signal is null) <> (p_store_evidence->>'signalAt' is null))
      or (native_signal is not null and (native_signal not in ('refund','reversal')
        or coalesce(p_store_evidence->>'signalAt', '') !~ '^[1-9][0-9]{0,13}$'
        or (native_signal = 'refund' and p_status <> 'refunded')
        or (native_signal = 'reversal' and (p_source <> 'apple' or p_store_period_start is null))
      )) then return false; end if;
    if native_signal is not null then
      native_signal_at := to_timestamp((p_store_evidence->>'signalAt')::bigint / 1000.0);
      if native_signal_at < p_purchased_at or native_signal_at > p_verified_at then return false; end if;
    end if;
  end if;

  if p_stripe_term is not null then
    if p_source <> 'stripe' or jsonb_typeof(p_stripe_term) is distinct from 'object'
      or p_stripe_term - array['charge','start','end','disputeWon'] <> '{}'::jsonb
      or coalesce(p_stripe_term->>'charge', '') !~ '^[a-f0-9]{64}$'
      or jsonb_typeof(p_stripe_term->'start') is distinct from 'number'
      or jsonb_typeof(p_stripe_term->'end') is distinct from 'number'
      or coalesce(p_stripe_term->>'start', '') !~ '^[1-9][0-9]{0,11}$'
      or coalesce(p_stripe_term->>'end', '') !~ '^[1-9][0-9]{0,11}$'
      or jsonb_typeof(p_stripe_term->'disputeWon') is distinct from 'boolean' then return false; end if;
    if (p_stripe_term->>'start')::bigint < extract(epoch from p_purchased_at)
      or (p_stripe_term->>'start')::bigint > extract(epoch from p_verified_at)
      or (p_stripe_term->>'end')::bigint <= (p_stripe_term->>'start')::bigint
      or (p_stripe_term->>'end')::bigint > (p_stripe_term->>'start')::bigint + 400 * 86400
      or extract(epoch from p_paid_through) > (p_stripe_term->>'end')::bigint
      or extract(epoch from p_grace_through) > (p_stripe_term->>'end')::bigint then return false; end if;
    stripe_term := p_stripe_term - 'disputeWon';
  end if;

  if p_source <> 'stripe' then
    -- The current and retired ledgers use separate unique indexes. Serialize
    -- both identities before looking in either ledger, even across households.
    native_key := hashtextextended('mintea-store-lineage:' || p_source || ':' || p_lineage, 0);
    predecessor_key := hashtextextended('mintea-store-lineage:' || p_source || ':' ||
      coalesce(native_predecessor, p_lineage), 0);
    if not pg_try_advisory_xact_lock(least(native_key, predecessor_key)) then return false; end if;
    if native_key <> predecessor_key and
      not pg_try_advisory_xact_lock(greatest(native_key, predecessor_key)) then return false; end if;
  end if;

  lineage := sha256(convert_to(p_lineage, 'UTF8'));
  event_key := sha256(convert_to(jsonb_build_array(p_source, p_environment, p_event_id)::text, 'UTF8'));
  snapshot := sha256(convert_to(jsonb_build_array(p_lineage, p_billing_subject, p_cadence, p_status, p_provider_closed,
    extract(epoch from p_purchased_at), extract(epoch from p_verified_at), extract(epoch from p_paid_through),
    extract(epoch from p_grace_through), p_stripe_term, extract(epoch from p_store_period_start), p_store_evidence)::text, 'UTF8'));
  select * into subject from mintea_billing.subjects s where s.id = p_billing_subject;
  if not found or subject.household_id is null or subject.payer_id is null then return false; end if;

  -- Keep parent/member locks in the same order as the existing enrollment
  -- scope. Event delivery may race a Family departure or account deletion.
  perform 1 from auth.users u where u.id = subject.payer_id for key share nowait;
  if not found then return false; end if;
  perform 1 from public.profiles p where p.id = subject.payer_id for update nowait;
  perform 1 from public.households h where h.id = subject.household_id and h.plaid_environment = 'production'
    for share nowait;
  if not found then return false; end if;
  select * into member from public.household_members m where m.user_id = subject.payer_id
    and m.household_id = subject.household_id for share nowait;
  perform 1 from mintea_billing.policy p where p.household_id = subject.household_id for update;
  if not found then return false; end if;

  select c.* into checkout from mintea_billing.checkouts c
    join mintea_billing.retired_store_lineages retired on retired.checkout_id = c.id
    where retired.source = p_source and retired.lineage_digest = lineage;
  if found then
    return checkout.subject_id = subject.id and checkout.household_id = subject.household_id
      and checkout.membership_token is not distinct from member.membership_token;
  end if;

  select * into subscription from mintea_billing.subscriptions s
    where s.source = p_source and s.environment = p_environment and s.lineage_digest = lineage for update;
  existing := found;
  if existing then
    if subscription.subject_id <> subject.id
      or (p_checkout_id is not null and subscription.checkout_id <> p_checkout_id) then return false; end if;
    if p_restore_id is not null and not exists (
      select 1 from mintea_billing.restores r where r.id = p_restore_id and r.subject_id = subject.id
        and r.source = p_source and r.membership_token = member.membership_token and r.expires_at > clock_timestamp()
    ) then return false; end if;
    select e.snapshot_digest into previous from mintea_billing.events e where e.event_digest = event_key;
    if found then return previous = snapshot; end if;
    if p_verified_at <= subscription.verified_at
      or (native_app is not null and subscription.store_app is not null and native_app <> subscription.store_app) then return false; end if;
    if native_signal_at is not null and native_signal_at <= subscription.store_signal_at then
      -- Fresh provider reads must not let an older refund/reversal notification change the term.
      return native_transaction = subscription.store_signal_transaction and exists (
        select 1 from mintea_billing.checkouts current_checkout where current_checkout.id = subscription.checkout_id
          and current_checkout.subject_id = subject.id and current_checkout.household_id = subject.household_id
          and current_checkout.membership_token = member.membership_token);
    end if;
    if native_transaction is not null and p_store_period_start is null
      and native_transaction <> subscription.store_transaction then return false; end if;
    store_reversal := native_signal = 'reversal' and subscription.status = 'refunded'
      and mintea_billing.subscription_end(p_status, p_paid_through, p_grace_through) > clock_timestamp()
      and subscription.store_signal = 'refund' and subscription.store_signal_at < native_signal_at
      and subscription.store_signal_transaction = native_transaction and subscription.store_transaction = native_transaction
      and subscription.store_app = native_app and subscription.store_period_start = p_store_period_start
      and subscription.store_period_end = p_paid_through and subscription.cadence = p_cadence
      and not exists (select 1 from mintea_billing.checkouts other
        left join mintea_billing.subscriptions s on s.checkout_id = other.id and s.environment = 'production'
        where other.household_id = subject.household_id and other.id <> subscription.checkout_id
          and other.released_at is null and (other.resolved_at is null or s.provider_closed is not true
            or s.store_next_cadence is not null));
    if (native_signal = 'reversal' and store_reversal is not true)
      or (subscription.provider_closed and not p_provider_closed and store_reversal is not true) then return false; end if;
    -- A store may change cadence at renewal without a second in-app
    -- checkout. It must be the same lineage and a new, non-overlapping
    -- full-price paid period. A replay cannot shorten the verified period.
    later_store_term := p_store_period_start is not null and subscription.store_period_end is not null
      and p_store_period_start >= subscription.store_period_end;
    if (subscription.cadence <> p_cadence and not later_store_term)
      or (subscription.store_period_end is not null and p_status in ('active','cancelling','past_due')
        and (p_store_period_start is null or p_paid_through < subscription.store_period_end)) then return false; end if;
    if stripe_term is not null and subscription.stripe_payment_term is not null then
      same_stripe_term := stripe_term = subscription.stripe_payment_term;
      later_stripe_term := (stripe_term->>'start')::bigint >= (subscription.stripe_payment_term->>'end')::bigint
        and stripe_term->>'charge' <> subscription.stripe_payment_term->>'charge';
      if not (same_stripe_term or later_stripe_term) then return false; end if;
    end if;
    if subscription.status in ('refunded','revoked') and p_status in ('pending','active','cancelling','past_due') then
      -- An older positive observation cannot restore a denied payment. An
      -- independent later payment or Stripe winning the exact disputed
      -- charge can cover a subscription that still bills under this lineage.
      restores_paid_term := p_status <> 'pending' and p_paid_through is not null and
        (store_reversal or later_store_term or later_stripe_term or (same_stripe_term and subscription.status = 'revoked' and
          (p_stripe_term->>'disputeWon')::boolean));
      if restores_paid_term is not true then return false; end if;
    end if;
    select * into strict checkout from mintea_billing.checkouts c where c.id = subscription.checkout_id;
  else
    -- The one-hour lease limits starting a purchase. Ask to Buy and Play
    -- pending orders can complete later. Bind a fully verified native charge
    -- only to the original, still-unresolved owner authorization. A restore
    -- cannot replace it, change stores or claim another household's payment.
    if member.membership_token is null or member.role not in ('owner','member')
      or (p_source = 'stripe' and p_checkout_id is null) then return false; end if;
    if p_restore_id is not null and (p_store_period_start is null or not exists (
      select 1 from mintea_billing.restores r where r.id = p_restore_id and r.subject_id = subject.id
        and r.source = p_source and r.membership_token = member.membership_token and r.expires_at > clock_timestamp()
    )) then return false; end if;
    select * into checkout from mintea_billing.checkouts c
      where c.subject_id = subject.id and c.household_id = subject.household_id
        and c.membership_token = member.membership_token and c.source = p_source and c.cadence = p_cadence
        and (p_checkout_id is null or c.id = p_checkout_id)
        and date_trunc('second', c.created_at) <= p_purchased_at
        and (p_purchased_at < c.expires_at or p_store_period_start is not null)
        and c.released_at is null and c.resolved_at is null;
    if not found then
      if native_predecessor is null or p_status not in ('active','cancelling','past_due')
        or p_store_period_start is null or native_signal is not null then return false; end if;
      select * into subscription from mintea_billing.subscriptions prior
        where prior.source = p_source and prior.environment = p_environment
          and prior.lineage_digest = sha256(convert_to(native_predecessor, 'UTF8'))
          and prior.subject_id = subject.id and prior.store_app = native_app
          and prior.store_next_cadence = p_cadence and prior.cadence <> p_cadence
          and prior.store_period_end = p_purchased_at and prior.verified_at < p_verified_at
          and prior.status not in ('pending','refunded','revoked')
          and prior.store_service_end <= p_purchased_at for update;
      if not found then return false; end if;
      select * into checkout from mintea_billing.checkouts c where c.id = subscription.checkout_id
        and c.subject_id = subject.id and c.household_id = subject.household_id
        and c.membership_token = member.membership_token and c.resolved_at is not null and c.released_at is null
        and (p_checkout_id is null or c.id = p_checkout_id);
      if not found or exists (select 1 from mintea_billing.checkouts other
        left join mintea_billing.subscriptions s on s.checkout_id = other.id and s.environment = 'production'
        where other.household_id = subject.household_id and other.id <> subscription.checkout_id
          and other.released_at is null and (other.resolved_at is null or s.provider_closed is not true
            or s.store_next_cadence is not null)) then return false; end if;
      store_transition := true;
      existing := true;
    elsif native_signal = 'reversal' then return false;
    end if;
  end if;

  ending := mintea_billing.subscription_end(p_status, p_paid_through, p_grace_through);
  if ending > clock_timestamp() then
    if member.membership_token is distinct from checkout.membership_token or member.role not in ('owner','member')
      or not exists (select 1 from public.profiles p where p.id = subject.payer_id and p.household_id = subject.household_id)
      or exists (select 1 from public.account_deletion_requests d where d.user_id = subject.payer_id
        or (d.household_id = subject.household_id and d.outcome = 'household-deleted' and d.database_completed_at is null)) then
      return false;
    end if;
    existing_end := mintea_billing.coverage_ends_at(subject.household_id);
    if existing_end is not null and (not existing or
        mintea_billing.subscription_end(subscription.status, subscription.paid_through, subscription.grace_through)
          is distinct from existing_end) then return false; end if;
    -- The household has entered paid service. A lapse or payer departure can
    -- never reopen the earlier authorization, even before its old deadline.
    delete from mintea_billing.legacy_automation_items grant_item where grant_item.household_id = subject.household_id;
  end if;

  insert into mintea_billing.events values (event_key, snapshot);
  if existing then
    if store_transition then
      insert into mintea_billing.retired_store_lineages (source, lineage_digest, checkout_id)
        values (p_source, subscription.lineage_digest, subscription.checkout_id);
    end if;
    update mintea_billing.subscriptions s set
      lineage_digest = lineage,
      status =
      case when subscription.status in ('refunded','revoked') and restores_paid_term is not true
          and (p_source <> 'stripe' or p_status <> 'refunded') then subscription.status else p_status end,
      provider_closed = p_provider_closed, verified_at = p_verified_at, cadence = p_cadence,
      store_period_end = case when p_store_period_start is not null then p_paid_through else subscription.store_period_end end,
      store_service_end = case when p_store_period_start is not null then greatest(p_paid_through, p_grace_through)
        else subscription.store_service_end end,
      store_period_start = coalesce(p_store_period_start, subscription.store_period_start),
      store_app = coalesce(native_app, subscription.store_app),
      store_transaction = case when p_store_period_start is not null then coalesce(native_transaction, subscription.store_transaction)
        else subscription.store_transaction end,
      store_next_cadence = case when p_store_period_start is not null then native_next else subscription.store_next_cadence end,
      store_signal = coalesce(native_signal, subscription.store_signal),
      store_signal_at = coalesce(native_signal_at, subscription.store_signal_at),
      store_signal_transaction = case when native_signal is not null then native_transaction else subscription.store_signal_transaction end,
      stripe_payment_term = coalesce(stripe_term, subscription.stripe_payment_term),
      paid_through = p_paid_through, grace_through = p_grace_through
      where s.source = p_source and s.environment = p_environment and s.lineage_digest = subscription.lineage_digest;
  else
    insert into mintea_billing.subscriptions
      (source, environment, lineage_digest, subject_id, checkout_id, source_reference, cadence, status, verified_at,
        paid_through, grace_through, provider_closed, stripe_payment_term, store_period_end, store_period_start, store_service_end,
        store_app, store_transaction, store_next_cadence, store_signal, store_signal_at, store_signal_transaction)
      values (p_source, p_environment, lineage, subject.id, checkout.id, case when p_source = 'stripe' then p_lineage end,
        p_cadence, p_status, p_verified_at, p_paid_through, p_grace_through, p_provider_closed, stripe_term,
        case when p_store_period_start is not null then p_paid_through end, p_store_period_start,
        case when p_store_period_start is not null then greatest(p_paid_through, p_grace_through) end,
        native_app, case when p_store_period_start is not null then native_transaction end, native_next,
        native_signal, native_signal_at, case when native_signal is not null then native_transaction end);
  end if;
  if p_status <> 'pending' then
    update mintea_billing.checkouts c set stripe_session = null, resolved_at = coalesce(c.resolved_at, clock_timestamp()) where c.id = checkout.id;
  end if;
  return true;
exception when unique_violation or lock_not_available then
  return false;
end;
$$;

revoke all on all functions in schema mintea_billing from public, anon, authenticated, service_role;
revoke all on function public.read_connect_billing(uuid,uuid,uuid,text),
  public.begin_connect_checkout(uuid,uuid,uuid,text,text,text,text),
  public.release_connect_checkout(uuid,uuid,uuid,text,uuid),
  public.read_connect_billing_owner(uuid,uuid,uuid,text,text),
  public.read_connect_pending_checkout(uuid,uuid,uuid,text),
  public.record_connect_stripe_session(uuid,uuid,text,boolean),
  public.reserve_connect_billing_request(uuid,uuid,uuid,text,text),
  public.connect_sales_funded(uuid,uuid,uuid,text,text),
  public.begin_connect_restore(uuid,uuid,uuid,text,text),
  public.apply_verified_connect_event(text,text,text,text,uuid,uuid,uuid,text,text,timestamptz,timestamptz,timestamptz,timestamptz,boolean,jsonb,timestamptz,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.read_connect_billing(uuid,uuid,uuid,text),
  public.begin_connect_checkout(uuid,uuid,uuid,text,text,text,text),
  public.release_connect_checkout(uuid,uuid,uuid,text,uuid),
  public.read_connect_billing_owner(uuid,uuid,uuid,text,text),
  public.read_connect_pending_checkout(uuid,uuid,uuid,text),
  public.record_connect_stripe_session(uuid,uuid,text,boolean),
  public.reserve_connect_billing_request(uuid,uuid,uuid,text,text),
  public.connect_sales_funded(uuid,uuid,uuid,text,text),
  public.begin_connect_restore(uuid,uuid,uuid,text,text),
  public.apply_verified_connect_event(text,text,text,text,uuid,uuid,uuid,text,text,timestamptz,timestamptz,timestamptz,timestamptz,boolean,jsonb,timestamptz,jsonb)
  to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228010000', revision = null
    where singleton and contract = '20261227230000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
