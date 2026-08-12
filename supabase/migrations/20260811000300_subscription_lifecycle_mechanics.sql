-- P12.4: lifecycle state mechanics.
--
-- The stores and RevenueCat calculate proration, retry timing, and price-change
-- consent. Mintea records those provider decisions and applies one household
-- entitlement projection; it does not recreate either store's billing engine.

-- ------------------------------------------------------- lifecycle settings

create table public.subscription_lifecycle_settings (
  id                         boolean primary key default true check (id),
  grace_period_days          integer not null default 7
    check (grace_period_days between 0 and 90),
  billing_retry_schedule_hours integer[] not null default array[0, 24, 72, 120]
    check (cardinality(billing_retry_schedule_hours) > 0),
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);

insert into public.subscription_lifecycle_settings (
  id,
  grace_period_days,
  billing_retry_schedule_hours
)
values (true, 7, array[0, 24, 72, 120]);

create trigger subscription_lifecycle_settings_updated_at
before update on public.subscription_lifecycle_settings
for each row execute function public.set_updated_at();

alter table public.subscription_lifecycle_settings enable row level security;
revoke all on public.subscription_lifecycle_settings from anon, authenticated;

-- A single subscription group is required for App Store plan changes. The
-- store still owns the actual product/base-plan configuration.
alter table public.subscription_plans
  add column trial_length_days integer not null default 0
    check (trial_length_days between 0 and 365),
  add column store_subscription_group text not null default 'mintea-premium';

comment on column public.subscription_plans.trial_length_days is
  'Store-configured trial length. Eligibility is tracked per store account, not per household.';

comment on column public.subscription_plans.store_subscription_group is
  'App Store subscription group / Play subscription product family used for plan changes.';

-- ------------------------------------------------------ entitlement metadata

alter table public.household_entitlements
  add column provider_store text
    check (provider_store is null or provider_store in ('app_store', 'play_store', 'test_store', 'web')),
  add column provider_ownership text not null default 'unknown'
    check (provider_ownership in ('purchased', 'family_shared', 'unknown')),
  add column grace_period_started_at timestamptz,
  add column billing_retry_count integer not null default 0
    check (billing_retry_count >= 0),
  add column last_billing_retry_at timestamptz,
  add column billing_owner_departed_at timestamptz,
  add column reconciliation_credit_seconds_applied bigint not null default 0
    check (reconciliation_credit_seconds_applied >= 0);

-- Provider-specific rows remain the source for reconciliation; this trigger
-- copies the store onto the household projection once the provider row exists.
create or replace function public.project_subscription_lifecycle_metadata()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  mapped_store text;
begin
  if new.provider = 'revenuecat'
     and new.provider_subscription_id is not null then
    select subscription.store
      into mapped_store
      from public.subscription_provider_subscriptions as subscription
     where subscription.provider = 'revenuecat'
       and subscription.provider_subscription_id = new.provider_subscription_id;

    new.provider_store := mapped_store;
  elsif new.provider is distinct from 'revenuecat' then
    new.provider_store := null;
  end if;

  if new.status = 'past_due' then
    if tg_op = 'INSERT' then
      new.grace_period_started_at := coalesce(new.grace_period_started_at, now());
      new.billing_retry_count := coalesce(new.billing_retry_count, 0);
    elsif old.status is distinct from 'past_due' then
      new.grace_period_started_at := coalesce(new.grace_period_started_at, now());
      new.billing_retry_count := coalesce(new.billing_retry_count, 0);
    end if;
  else
    new.grace_period_started_at := null;
    new.billing_retry_count := 0;
    new.last_billing_retry_at := null;
  end if;

  if new.status in ('trialing', 'active', 'cancelling', 'past_due')
     and new.billing_owner_user_id is not null then
    new.billing_owner_departed_at := null;
  end if;

  return new;
end;
$$;

revoke all on function public.project_subscription_lifecycle_metadata() from public;

create trigger household_entitlements_lifecycle_metadata
before insert or update on public.household_entitlements
for each row execute function public.project_subscription_lifecycle_metadata();

alter table public.subscription_provider_subscriptions
  add column ownership_type text not null default 'unknown'
    check (ownership_type in ('purchased', 'family_shared', 'unknown'));

-- ------------------------------------------------------ overlap credit ledger

create table public.subscription_reconciliation_credits (
  provider                    text not null check (provider in ('revenuecat', 'stripe')),
  provider_subscription_id    text not null,
  household_id                uuid not null references public.households (id) on delete cascade,
  primary_subscription_id     text not null,
  credited_seconds             bigint not null default 0
    check (credited_seconds >= 0),
  credited_at                 timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  primary key (provider, provider_subscription_id)
);

alter table public.subscription_reconciliation_credits enable row level security;
revoke all on public.subscription_reconciliation_credits from anon, authenticated;

create or replace function public.reconcile_subscription_credits(
  p_household_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  primary_id text;
  secondary record;
  remaining_seconds bigint;
begin
  select subscription.provider_subscription_id
    into primary_id
    from public.subscription_provider_subscriptions as subscription
   where subscription.provider = 'revenuecat'
     and subscription.household_id = p_household_id
     and subscription.status in ('trialing', 'active', 'cancelling', 'past_due')
     and (
       subscription.period_end is null
       or subscription.period_end > now()
     )
   order by
     (subscription.period_end is null) desc,
     subscription.period_end desc nulls last,
     subscription.last_event_at desc,
     subscription.provider_subscription_id
   limit 1;

  if primary_id is null then return; end if;

  for secondary in
    select subscription.*
      from public.subscription_provider_subscriptions as subscription
     where subscription.provider = 'revenuecat'
       and subscription.household_id = p_household_id
       and subscription.provider_subscription_id <> primary_id
       and subscription.status in ('trialing', 'active', 'cancelling', 'past_due')
       and (
         subscription.period_end is null
         or subscription.period_end > now()
       )
  loop
    remaining_seconds := greatest(
      0,
      extract(epoch from coalesce(secondary.period_end, now()) - now())
    )::bigint;

    insert into public.subscription_reconciliation_credits (
      provider,
      provider_subscription_id,
      household_id,
      primary_subscription_id,
      credited_seconds
    )
    values (
      'revenuecat',
      secondary.provider_subscription_id,
      p_household_id,
      primary_id,
      remaining_seconds
    )
    on conflict (provider, provider_subscription_id) do update
      set household_id = excluded.household_id,
          primary_subscription_id = excluded.primary_subscription_id,
          credited_seconds = greatest(
            subscription_reconciliation_credits.credited_seconds,
            excluded.credited_seconds
          ),
          updated_at = now();
  end loop;
end;
$$;

revoke all on function public.reconcile_subscription_credits(uuid) from public;

create or replace function public.subscription_provider_credit_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.reconcile_subscription_credits(new.household_id);
  return new;
end;
$$;

revoke all on function public.subscription_provider_credit_trigger() from public;

create trigger provider_subscription_reconcile_credit
after insert or update on public.subscription_provider_subscriptions
for each row execute function public.subscription_provider_credit_trigger();

-- Projection updates from P12.2 reset period_end to the provider's current
-- period. Reapply accumulated overlap credit exactly once per provider event.
create or replace function public.apply_subscription_reconciliation_credit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  credit_seconds bigint;
begin
  if new.source <> 'revenuecat'
     or new.provider_event_id is null
     or (
       tg_op <> 'INSERT'
       and old.provider_event_id is not distinct from new.provider_event_id
     ) then
    return new;
  end if;

  select coalesce(sum(credit.credited_seconds), 0)::bigint
    into credit_seconds
    from public.subscription_reconciliation_credits as credit
   where credit.household_id = new.household_id
     and credit.provider = 'revenuecat';

  if credit_seconds > 0 then
    new.period_end := coalesce(new.period_end, now())
      + make_interval(secs => credit_seconds::double precision);
    new.reconciliation_credit_seconds_applied := credit_seconds;
  end if;

  if credit_seconds > 0
     and new.status in ('lapsed', 'refunded')
     and new.period_end > now() then
    new.status := 'active';
  end if;

  return new;
end;
$$;

revoke all on function public.apply_subscription_reconciliation_credit() from public;

create trigger household_entitlements_reconciliation_credit
before insert or update on public.household_entitlements
for each row execute function public.apply_subscription_reconciliation_credit();

-- --------------------------------------------------------- trial eligibility

create table public.subscription_trial_uses (
  provider              text not null check (provider in ('revenuecat', 'stripe')),
  store                 text not null check (store in ('app_store', 'play_store', 'test_store', 'web')),
  -- Keep the provider-account history after a Mintea account is deleted so a
  -- recreated account cannot silently regain the store trial.
  user_id               uuid not null,
  subscription_group    text not null,
  provider_event_id     text not null,
  used_at               timestamptz not null,
  primary key (provider, store, user_id, subscription_group),
  unique (provider, provider_event_id)
);

alter table public.subscription_trial_uses enable row level security;
revoke all on public.subscription_trial_uses from anon, authenticated;

create or replace function public.subscription_trial_eligible(
  p_store text,
  p_subscription_group text
)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select auth.uid() is not null
     and not exists (
       select 1
         from public.subscription_trial_uses as trial
        where trial.provider = 'revenuecat'
          and trial.store = lower(p_store)
          and trial.user_id = auth.uid()
          and trial.subscription_group = p_subscription_group
     );
$$;

revoke all on function public.subscription_trial_eligible(text, text) from public;
grant execute on function public.subscription_trial_eligible(text, text) to authenticated;

-- A trial is consumed by the store account that made it, not by every member
-- of the household. RevenueCat's raw event is already in the inbox when this
-- trigger runs, so the provider event id remains the idempotency key.
create or replace function public.record_subscription_trial_use()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  event jsonb := coalesce(new.payload -> 'event', new.payload);
  period_type text := upper(coalesce(event ->> 'period_type', ''));
  product_plan_group text;
begin
  if new.provider <> 'revenuecat'
     or new.app_user_id is null
     or new.event_type not in ('INITIAL_PURCHASE', 'NON_RENEWING_PURCHASE')
     or period_type not in ('TRIAL', 'INTRO') then
    return new;
  end if;

  select plan.store_subscription_group
    into product_plan_group
    from public.subscription_plan_products as product
    join public.subscription_plans as plan on plan.id = product.plan_id
   where product.provider = 'revenuecat'
     and product.store = new.store
     and product.product_identifier = event ->> 'product_id'
   limit 1;

  if product_plan_group is null then
    return new;
  end if;

  insert into public.subscription_trial_uses (
    provider,
    store,
    user_id,
    subscription_group,
    provider_event_id,
    used_at
  )
  values (
    'revenuecat',
    new.store,
    new.app_user_id,
    product_plan_group,
    new.provider_event_id,
    new.occurred_at
  )
  on conflict do nothing;

  return new;
end;
$$;

revoke all on function public.record_subscription_trial_use() from public;

create trigger subscription_events_record_trial
after insert on public.subscription_events
for each row execute function public.record_subscription_trial_use();

-- ----------------------------------------------------- price/plan change feed

create table public.subscription_plan_change_events (
  id                         uuid primary key default gen_random_uuid(),
  household_id               uuid references public.households (id) on delete set null,
  provider                   text not null check (provider in ('revenuecat', 'stripe')),
  provider_event_id          text not null,
  provider_subscription_id   text not null,
  from_product_identifier    text,
  to_product_identifier      text not null,
  from_plan_id               uuid references public.subscription_plans (id) on delete set null,
  to_plan_id                 uuid references public.subscription_plans (id) on delete set null,
  provider_amount_micros     bigint,
  proration_currency         char(3),
  effective_at               timestamptz,
  provider_payload            jsonb not null,
  created_at                 timestamptz not null default now(),
  unique (provider, provider_event_id)
);

alter table public.subscription_plan_change_events enable row level security;
revoke all on public.subscription_plan_change_events from anon, authenticated;

create or replace function public.record_subscription_plan_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  event jsonb := coalesce(new.payload -> 'event', new.payload);
  mapped_plan_id uuid;
begin
  if new.provider <> 'revenuecat'
     or new.event_type <> 'PRODUCT_CHANGE' then
    return new;
  end if;

  select product.plan_id
    into mapped_plan_id
    from public.subscription_plan_products as product
   where product.provider = 'revenuecat'
     and product.store = new.store
     and product.product_identifier = event ->> 'product_id'
   limit 1;

  insert into public.subscription_plan_change_events (
    household_id,
    provider,
    provider_event_id,
    provider_subscription_id,
    to_product_identifier,
    to_plan_id,
    provider_amount_micros,
    proration_currency,
    effective_at,
    provider_payload
  )
  values (
    coalesce(
      new.household_id,
      (select profile.household_id
         from public.profiles as profile
        where profile.id = new.app_user_id)
    ),
    new.provider,
    new.provider_event_id,
    coalesce(
      event ->> 'subscription_id',
      event ->> 'original_transaction_id',
      event ->> 'transaction_id',
      new.provider_event_id
    ),
    event ->> 'product_id',
    mapped_plan_id,
    nullif(
      coalesce(
        event ->> 'proration_amount_micros',
        event ->> 'price_increase_amount_micros',
        event ->> 'price_change_amount_micros'
      ),
      ''
    )::bigint,
    nullif(event ->> 'currency', ''),
    coalesce(
      to_timestamp(nullif(event ->> 'effective_at_ms', '')::double precision / 1000),
      new.occurred_at
    ),
    new.payload
  )
  on conflict (provider, provider_event_id) do nothing;

  return new;
end;
$$;

revoke all on function public.record_subscription_plan_change() from public;

create trigger subscription_events_record_plan_change
after insert on public.subscription_events
for each row execute function public.record_subscription_plan_change();

-- The inbox row is inserted before the event-application RPC resolves its
-- household. This second trigger adds the household and advances the retry
-- counter when that resolution update arrives, once only.
create or replace function public.record_subscription_billing_retry()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.provider = 'revenuecat'
     and new.event_type = 'BILLING_ISSUE'
     and new.household_id is not null
     and old.household_id is distinct from new.household_id then
    update public.household_entitlements as entitlement
       set billing_retry_count = entitlement.billing_retry_count + 1,
           last_billing_retry_at = new.occurred_at,
           updated_at = now()
     where entitlement.household_id = new.household_id
       and entitlement.status = 'past_due';
  end if;

  return new;
end;
$$;

revoke all on function public.record_subscription_billing_retry() from public;

create trigger subscription_events_record_billing_retry
after update of household_id on public.subscription_events
for each row execute function public.record_subscription_billing_retry();

-- ---------------------------------------------------------- billing transfer

create table public.subscription_billing_transfers (
  id                  uuid primary key default gen_random_uuid(),
  household_id        uuid not null references public.households (id) on delete cascade,
  from_user_id        uuid references auth.users (id) on delete set null,
  to_user_id          uuid references auth.users (id) on delete set null,
  initiated_by        uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now()
);

alter table public.subscription_billing_transfers enable row level security;
revoke all on public.subscription_billing_transfers from anon, authenticated;

create or replace function public.transfer_subscription_billing_owner(
  p_new_owner_user_id uuid
)
returns table (
  household_id          uuid,
  billing_owner_user_id  uuid
)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  caller uuid := auth.uid();
  target_household uuid;
  current_owner uuid;
  caller_is_owner boolean;
begin
  if caller is null then
    raise exception 'You must be signed in to transfer billing ownership'
      using errcode = '28000';
  end if;

  if p_new_owner_user_id is null then
    raise exception 'Choose a billing owner' using errcode = '22023';
  end if;

  select profile.household_id
    into target_household
    from public.profiles as profile
   where profile.id = caller;

  if target_household is null then
    raise exception 'Your Mintea profile is not ready yet' using errcode = 'P0002';
  end if;

  if not exists (
    select 1
      from public.household_members as member
     where member.household_id = target_household
       and member.user_id = p_new_owner_user_id
  ) then
    raise exception 'The new billing owner must be a family member'
      using errcode = '42501';
  end if;

  select entitlement.billing_owner_user_id
    into current_owner
    from public.household_entitlements as entitlement
   where entitlement.household_id = target_household
   for update;

  select exists (
    select 1
      from public.household_members as member
     where member.household_id = target_household
       and member.user_id = caller
       and member.role = 'owner'
  )
    into caller_is_owner;

  if current_owner is not null
     and current_owner <> caller
     and not caller_is_owner then
    raise exception 'Only the current billing owner or a family owner can transfer billing'
      using errcode = '42501';
  end if;

  insert into public.subscription_billing_transfers (
    household_id,
    from_user_id,
    to_user_id,
    initiated_by
  )
  values (
    target_household,
    current_owner,
    p_new_owner_user_id,
    caller
  );

  update public.household_entitlements as entitlement
     set billing_owner_user_id = p_new_owner_user_id,
         billing_owner_departed_at = null,
         updated_at = now()
   where entitlement.household_id = target_household;

  update public.subscription_provider_subscriptions as subscription
     set billing_owner_user_id = p_new_owner_user_id,
         updated_at = now()
   where subscription.household_id = target_household;

  return query
  select target_household, p_new_owner_user_id;
end;
$$;

revoke all on function public.transfer_subscription_billing_owner(uuid) from public;
grant execute on function public.transfer_subscription_billing_owner(uuid) to authenticated;

-- A provider renewal must not silently move billing ownership back to the
-- person whose store account originally bought the subscription after an
-- explicit household transfer.
create or replace function public.preserve_transferred_billing_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  household_owner uuid;
begin
  select entitlement.billing_owner_user_id
    into household_owner
    from public.household_entitlements as entitlement
   where entitlement.household_id = new.household_id
     and entitlement.source = 'revenuecat';

  if household_owner is not null
     and new.ownership_type <> 'family_shared' then
    new.billing_owner_user_id := household_owner;
  end if;

  return new;
end;
$$;

revoke all on function public.preserve_transferred_billing_owner() from public;

create trigger provider_subscription_preserve_billing_owner
before insert or update on public.subscription_provider_subscriptions
for each row execute function public.preserve_transferred_billing_owner();

-- A provider account follows its Mintea user when a P6.3 departure moves that
-- user to a new household. Re-project the household left behind so it does
-- not retain a paid entitlement merely because the provider row's primary key
-- was updated in place.
create or replace function public.refresh_subscription_entitlement_for_household(
  p_household_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  selected_subscription record;
  latest_subscription record;
  is_grandfathered boolean;
begin
  select entitlement.source = 'grandfathered'
    into is_grandfathered
    from public.household_entitlements as entitlement
   where entitlement.household_id = p_household_id;

  if is_grandfathered then return; end if;

  select subscription.*
    into selected_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.household_id = p_household_id
     and subscription.status in ('trialing', 'active', 'cancelling', 'past_due')
     and (
       subscription.period_end is null
       or subscription.period_end > now()
     )
   order by
     (subscription.period_end is null) desc,
     subscription.period_end desc nulls last,
     subscription.last_event_at desc,
     subscription.provider_subscription_id
   limit 1;

  if selected_subscription.provider_subscription_id is not null then
    update public.household_entitlements as entitlement
       set plan_id = selected_subscription.plan_id,
           status = selected_subscription.status,
           source = selected_subscription.provider,
           period_start = selected_subscription.period_start,
           period_end = selected_subscription.period_end,
           billing_owner_user_id = selected_subscription.billing_owner_user_id,
           provider = selected_subscription.provider,
           provider_customer_id = selected_subscription.provider_customer_id,
           provider_subscription_id = selected_subscription.provider_subscription_id,
           provider_product_id = selected_subscription.provider_product_id,
           provider_store = selected_subscription.store,
           provider_ownership = selected_subscription.ownership_type,
           provider_event_at = selected_subscription.last_event_at,
           provider_event_id = selected_subscription.last_event_id,
           updated_at = now()
     where entitlement.household_id = p_household_id;
    return;
  end if;

  select subscription.*
    into latest_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.household_id = p_household_id
   order by subscription.last_event_at desc,
            subscription.provider_subscription_id
   limit 1;

  if latest_subscription.provider_subscription_id is not null then
    update public.household_entitlements as entitlement
       set plan_id = latest_subscription.plan_id,
           status = case
             when latest_subscription.status = 'refunded' then 'refunded'
             else 'lapsed'
           end,
           source = latest_subscription.provider,
           period_start = latest_subscription.period_start,
           period_end = latest_subscription.period_end,
           billing_owner_user_id = latest_subscription.billing_owner_user_id,
           provider = latest_subscription.provider,
           provider_customer_id = latest_subscription.provider_customer_id,
           provider_subscription_id = latest_subscription.provider_subscription_id,
           provider_product_id = latest_subscription.provider_product_id,
           provider_store = latest_subscription.store,
           provider_ownership = latest_subscription.ownership_type,
           provider_event_at = latest_subscription.last_event_at,
           provider_event_id = latest_subscription.last_event_id,
           updated_at = now()
     where entitlement.household_id = p_household_id;
  else
    update public.household_entitlements as entitlement
       set status = 'lapsed',
           source = 'system',
           plan_id = null,
           period_start = null,
           period_end = null,
           billing_owner_user_id = null,
           provider = null,
           provider_customer_id = null,
           provider_subscription_id = null,
           provider_product_id = null,
           provider_store = null,
           provider_ownership = 'unknown',
           provider_event_at = null,
           provider_event_id = null,
           updated_at = now()
     where entitlement.household_id = p_household_id;
  end if;
end;
$$;

revoke all on function public.refresh_subscription_entitlement_for_household(uuid) from public;

create or replace function public.refresh_subscription_entitlement_after_move()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.household_id is distinct from new.household_id then
    update public.subscription_reconciliation_credits as credit
       set household_id = new.household_id,
           updated_at = now()
    where credit.provider = new.provider
       and credit.provider_subscription_id = new.provider_subscription_id
       and credit.household_id = old.household_id;

    perform public.refresh_subscription_entitlement_for_household(old.household_id);
    perform public.refresh_subscription_entitlement_for_household(new.household_id);
  end if;
  return new;
end;
$$;

revoke all on function public.refresh_subscription_entitlement_after_move() from public;

create trigger provider_subscription_household_move
after update of household_id on public.subscription_provider_subscriptions
for each row execute function public.refresh_subscription_entitlement_after_move();

-- P6.3's leave operation can use this hook without teaching the membership
-- table about billing. A departing payer gets the same configurable grace
-- window as a failed payment; a later transfer or provider event clears it.
create or replace function public.mark_billing_owner_departure()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.household_entitlements as entitlement
     set status = case
           when entitlement.status in ('trialing', 'active', 'cancelling', 'past_due')
             then 'past_due'
           else entitlement.status
         end,
         grace_period_started_at = coalesce(entitlement.grace_period_started_at, now()),
         billing_owner_departed_at = coalesce(entitlement.billing_owner_departed_at, now()),
         billing_owner_user_id = null,
         billing_retry_count = 0,
         last_billing_retry_at = null,
         updated_at = now()
   where entitlement.household_id = old.household_id
     and entitlement.billing_owner_user_id = old.user_id
     and entitlement.source in ('revenuecat', 'stripe');

  update public.subscription_provider_subscriptions as subscription
     set billing_owner_user_id = null,
         updated_at = now()
   where subscription.household_id = old.household_id
     and subscription.billing_owner_user_id = old.user_id;

  return old;
end;
$$;

revoke all on function public.mark_billing_owner_departure() from public;

create trigger household_members_billing_owner_departure
before delete on public.household_members
for each row execute function public.mark_billing_owner_departure();

-- ------------------------------------------------------- helper replacement

create or replace function public.current_entitled_household_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select entitlement.household_id
    from public.household_entitlements as entitlement
    cross join public.subscription_lifecycle_settings as settings
   where entitlement.household_id in (select public.current_household_ids())
     and (
       entitlement.billing_owner_departed_at is null
       or entitlement.billing_owner_departed_at
         + make_interval(days => settings.grace_period_days) > now()
     )
     and (
       (
         entitlement.status in ('trialing', 'active', 'cancelling')
         and (
           entitlement.period_end is null
           or entitlement.period_end > now()
         )
       )
       or (
         entitlement.status = 'past_due'
         and (
           (
             entitlement.period_end is not null
             and entitlement.period_end > now()
           )
           or (
             entitlement.period_end is null
             and entitlement.grace_period_started_at is not null
             and entitlement.grace_period_started_at
               + make_interval(days => settings.grace_period_days) > now()
           )
         )
       )
     );
$$;

revoke all on function public.current_entitled_household_ids() from public;
grant execute on function public.current_entitled_household_ids() to authenticated;

-- The service-role scheduler can call this periodically. The state transition
-- is also safe when the provider webhook is delayed: data stays intact, but
-- an expired paid period no longer reads as entitled.
create or replace function public.advance_subscription_lifecycle()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  changed integer;
begin
  update public.household_entitlements as entitlement
     set status = 'lapsed',
         updated_at = now()
   where entitlement.source in ('revenuecat', 'stripe')
     and entitlement.status in ('trialing', 'active', 'cancelling', 'past_due')
     and (
       (
         entitlement.billing_owner_departed_at is not null
         and entitlement.billing_owner_departed_at
           + make_interval(days => (
             select settings.grace_period_days
               from public.subscription_lifecycle_settings as settings
              where settings.id = true
           )) <= now()
       )
       or
       (
         entitlement.period_end is not null
         and entitlement.period_end <= now()
       )
       or (
         entitlement.status = 'past_due'
         and entitlement.period_end is null
         and entitlement.grace_period_started_at is not null
         and entitlement.grace_period_started_at
           + make_interval(days => (
             select settings.grace_period_days
               from public.subscription_lifecycle_settings as settings
              where settings.id = true
           )) <= now()
       )
     );

  get diagnostics changed = row_count;
  return changed;
end;
$$;

revoke all on function public.advance_subscription_lifecycle() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.advance_subscription_lifecycle() to service_role;
  end if;
end;
$$;

-- The retry schedule is exposed as provider-work metadata, never as an
-- authorization shortcut. RevenueCat remains responsible for sending the
-- actual retry and billing state events.
create or replace function public.subscription_billing_retries_due()
returns table (
  household_id              uuid,
  provider_subscription_id  text,
  retry_number              integer,
  retry_at                  timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select entitlement.household_id,
         subscription.provider_subscription_id,
         entitlement.billing_retry_count + 1,
         entitlement.grace_period_started_at
           + make_interval(hours => (
             settings.billing_retry_schedule_hours[
               least(
                 entitlement.billing_retry_count + 1,
                 cardinality(settings.billing_retry_schedule_hours)
               )
             ]
           ))
    from public.household_entitlements as entitlement
    join public.subscription_provider_subscriptions as subscription
      on subscription.household_id = entitlement.household_id
     and subscription.provider = entitlement.provider
     and subscription.provider_subscription_id = entitlement.provider_subscription_id
    cross join public.subscription_lifecycle_settings as settings
   where entitlement.status = 'past_due'
     and entitlement.grace_period_started_at is not null
     and entitlement.billing_retry_count < cardinality(settings.billing_retry_schedule_hours)
     and entitlement.grace_period_started_at
       + make_interval(hours => (
         settings.billing_retry_schedule_hours[
           least(
             entitlement.billing_retry_count + 1,
             cardinality(settings.billing_retry_schedule_hours)
           )
         ]
       )) <= now();
$$;

revoke all on function public.subscription_billing_retries_due() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.subscription_billing_retries_due() to service_role;
  end if;
end;
$$;

-- ----------------------------------------------------- price change records

create table public.subscription_price_change_events (
  id                          uuid primary key default gen_random_uuid(),
  household_id                uuid references public.households (id) on delete set null,
  provider                    text not null check (provider in ('revenuecat', 'stripe')),
  provider_event_id           text not null,
  provider_subscription_id    text not null,
  product_identifier          text,
  provider_amount_micros      bigint,
  currency                    char(3),
  consent_status              text not null default 'unknown'
    check (consent_status in ('unknown', 'pending', 'accepted', 'declined', 'not_required')),
  effective_at                timestamptz,
  provider_payload            jsonb not null,
  created_at                  timestamptz not null default now(),
  unique (provider, provider_event_id)
);

alter table public.subscription_price_change_events enable row level security;
revoke all on public.subscription_price_change_events from anon, authenticated;

create or replace function public.record_subscription_price_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  event jsonb := coalesce(new.payload -> 'event', new.payload);
  amount_text text;
  consent text;
begin
  if new.provider <> 'revenuecat'
     or new.event_type not in ('PRICE_CHANGE', 'PRICE_CHANGE_CONSENT') then
    return new;
  end if;

  amount_text := nullif(
    coalesce(
      event ->> 'price_change_amount_micros',
      event ->> 'price_increase_amount_micros',
      event ->> 'new_price_micros'
    ),
    ''
  );
  consent := lower(coalesce(
    event ->> 'price_change_status',
    event ->> 'consent_status',
    'unknown'
  ));
  if consent not in ('pending', 'accepted', 'declined', 'not_required') then
    consent := 'unknown';
  end if;

  insert into public.subscription_price_change_events (
    household_id,
    provider,
    provider_event_id,
    provider_subscription_id,
    product_identifier,
    provider_amount_micros,
    currency,
    consent_status,
    effective_at,
    provider_payload
  )
  values (
    coalesce(
      new.household_id,
      (select profile.household_id
         from public.profiles as profile
        where profile.id = new.app_user_id)
    ),
    new.provider,
    new.provider_event_id,
    coalesce(
      event ->> 'subscription_id',
      event ->> 'original_transaction_id',
      event ->> 'transaction_id',
      new.provider_event_id
    ),
    nullif(event ->> 'product_id', ''),
    amount_text::bigint,
    nullif(upper(event ->> 'currency'), ''),
    consent,
    coalesce(
      to_timestamp(nullif(event ->> 'effective_at_ms', '')::double precision / 1000),
      new.occurred_at
    ),
    new.payload
  )
  on conflict (provider, provider_event_id) do update
    set household_id = excluded.household_id,
        product_identifier = excluded.product_identifier,
        provider_amount_micros = excluded.provider_amount_micros,
        currency = excluded.currency,
        consent_status = excluded.consent_status,
        effective_at = excluded.effective_at,
        provider_payload = excluded.provider_payload;

  return new;
end;
$$;

revoke all on function public.record_subscription_price_change() from public;

create trigger subscription_events_record_price_change
after insert on public.subscription_events
for each row execute function public.record_subscription_price_change();

-- --------------------------------------------------------- P11 billing alerts

create or replace function public.queue_subscription_billing_notification()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  recipient record;
  notification_title text;
  notification_message text;
  notification_severity text;
  notification_icon text;
  event_notification_key text;
begin
  if old.status is not distinct from new.status
     or new.status not in ('past_due', 'lapsed', 'refunded') then
    return new;
  end if;

  if new.status = 'past_due' then
    notification_title := 'Payment needs attention';
    notification_message :=
      'Your Mintea subscription is in its billing grace period. Update payment in your store account to keep premium access.';
    notification_severity := 'warning';
    notification_icon := 'card-outline';
  elsif new.status = 'refunded' then
    notification_title := 'Subscription refunded';
    notification_message :=
      'Your subscription was refunded. Your data is safe, and Mintea has returned the household to the free tier.';
    notification_severity := 'info';
    notification_icon := 'arrow-undo-outline';
  else
    notification_title := 'Subscription ended';
    notification_message :=
      'Your paid subscription ended. Your data is safe and remains available on Mintea''s free tier.';
    notification_severity := 'info';
    notification_icon := 'calendar-outline';
  end if;

  event_notification_key := 'event:subscription-billing:'
    || new.household_id::text || ':'
    || new.status || ':'
    || coalesce(new.provider_event_id, to_char(now(), 'YYYYMMDDHH24MISSMS'));

  for recipient in
    select member.user_id
      from public.household_members as member
     where member.household_id = new.household_id
  loop
    insert into public.notifications (
      household_id,
      recipient_user_id,
      notification_key,
      notification_class,
      notification_kind,
      severity,
      icon,
      title,
      message,
      action_label,
      href,
      payload,
      occurred_at
    )
    values (
      new.household_id,
      recipient.user_id,
      event_notification_key,
      'event',
      'subscription-billing',
      notification_severity,
      notification_icon,
      notification_title,
      notification_message,
      'Review billing',
      '/settings',
      jsonb_build_object(
        'status', new.status,
        'provider', new.provider,
        'provider_event_id', new.provider_event_id
      ),
      now()
    )
    on conflict (recipient_user_id, notification_key) do nothing;
  end loop;

  return new;
end;
$$;

revoke all on function public.queue_subscription_billing_notification() from public;

create trigger household_entitlements_subscription_notification
after update on public.household_entitlements
for each row execute function public.queue_subscription_billing_notification();

create table public.subscription_observability_alerts (
  id                    uuid primary key default gen_random_uuid(),
  alert_key             text not null unique,
  provider              text not null check (provider in ('revenuecat', 'stripe')),
  kind                  text not null check (kind in ('webhook_failure', 'entitlement_drift')),
  household_id          uuid references public.households (id) on delete set null,
  provider_event_id     text,
  message               text not null,
  metadata              jsonb not null default '{}'::jsonb,
  status                text not null default 'open' check (status in ('open', 'resolved')),
  first_seen_at         timestamptz not null default now(),
  last_seen_at          timestamptz not null default now(),
  resolved_at           timestamptz
);

create index subscription_observability_alerts_open_idx
  on public.subscription_observability_alerts (status, last_seen_at desc);

alter table public.subscription_observability_alerts enable row level security;
revoke all on public.subscription_observability_alerts from anon, authenticated;

create or replace function public.record_subscription_webhook_failure(
  p_provider text,
  p_provider_event_id text,
  p_message text,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_provider not in ('revenuecat', 'stripe') then
    raise exception 'Subscription provider is invalid' using errcode = '22023';
  end if;

  insert into public.subscription_observability_alerts (
    alert_key,
    provider,
    kind,
    provider_event_id,
    message,
    metadata
  )
  values (
    'webhook-failure:' || p_provider || ':' || coalesce(p_provider_event_id, 'unknown'),
    p_provider,
    'webhook_failure',
    nullif(p_provider_event_id, ''),
    coalesce(nullif(p_message, ''), 'Subscription webhook processing failed'),
    coalesce(p_metadata, '{}'::jsonb)
  )
  on conflict (alert_key) do update
    set message = excluded.message,
        metadata = excluded.metadata,
        status = 'open',
        last_seen_at = now(),
        resolved_at = null;
end;
$$;

revoke all on function public.record_subscription_webhook_failure(text, text, text, jsonb) from public;

-- This check is intentionally callable by an operator/scheduler rather than a
-- client. The provider ledger and the household projection are both durable,
-- so a delayed or failed webhook becomes an alert instead of silent drift.
create or replace function public.reconcile_subscription_entitlement_drift()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  entitlement record;
  expected record;
  drift_key text;
  changed integer := 0;
begin
  for entitlement in
    select *
      from public.household_entitlements
     where source in ('revenuecat', 'stripe')
  loop
    select subscription.*
      into expected
      from public.subscription_provider_subscriptions as subscription
     where subscription.household_id = entitlement.household_id
       and subscription.provider = entitlement.source
       and subscription.status in ('trialing', 'active', 'cancelling', 'past_due')
       and (
         subscription.period_end is null
         or subscription.period_end > now()
       )
     order by
       (subscription.period_end is null) desc,
       subscription.period_end desc nulls last,
       subscription.last_event_at desc,
       subscription.provider_subscription_id
     limit 1;

    if expected.provider_subscription_id is distinct from entitlement.provider_subscription_id
       or expected.status is distinct from entitlement.status
       or expected.plan_id is distinct from entitlement.plan_id then
      drift_key := 'entitlement-drift:' || entitlement.household_id::text;
      insert into public.subscription_observability_alerts (
        alert_key,
        provider,
        kind,
        household_id,
        provider_event_id,
        message,
        metadata
      )
      values (
        drift_key,
        entitlement.source,
        'entitlement_drift',
        entitlement.household_id,
        entitlement.provider_event_id,
        'Household entitlement does not match the provider subscription ledger',
        jsonb_build_object(
          'expected_subscription_id', expected.provider_subscription_id,
          'actual_subscription_id', entitlement.provider_subscription_id,
          'expected_status', expected.status,
          'actual_status', entitlement.status,
          'expected_plan_id', expected.plan_id,
          'actual_plan_id', entitlement.plan_id
        )
      )
      on conflict (alert_key) do update
        set provider_event_id = excluded.provider_event_id,
            message = excluded.message,
            metadata = excluded.metadata,
            status = 'open',
            last_seen_at = now(),
            resolved_at = null;
      changed := changed + 1;
    else
      update public.subscription_observability_alerts
         set status = 'resolved',
             resolved_at = coalesce(resolved_at, now()),
             last_seen_at = now()
       where alert_key = 'entitlement-drift:' || entitlement.household_id::text
         and status = 'open';
    end if;
  end loop;

  return changed;
end;
$$;

revoke all on function public.reconcile_subscription_entitlement_drift() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.record_subscription_webhook_failure(
      text, text, text, jsonb
    ) to service_role;
    grant execute on function public.reconcile_subscription_entitlement_drift() to service_role;
  end if;
end;
$$;

-- RevenueCat exposes Apple Family Sharing as a provider ownership property.
-- Keep the subscriber in the household mapping, but do not treat that member
-- as the payer: cancellation instructions belong to the family organiser's
-- Apple account and ownership must remain distinct in the ledger.
create or replace function public.apply_revenuecat_event(
  p_event_id                 text,
  p_event_type               text,
  p_app_user_id              uuid,
  p_product_id               text,
  p_entitlement_ids          text[],
  p_store                    text,
  p_environment              text,
  p_provider_customer_id     text,
  p_provider_subscription_id text,
  p_period_type              text,
  p_period_start             timestamptz,
  p_period_end               timestamptz,
  p_event_at                 timestamptz,
  p_cancel_reason            text,
  p_expiration_reason        text,
  p_ownership_type           text,
  p_payload                  jsonb
)
returns table (
  result             text,
  household_id      uuid,
  entitlement_status text
)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  applied record;
  normalized_ownership text := lower(btrim(coalesce(p_ownership_type, 'unknown')));
begin
  if normalized_ownership not in ('purchased', 'family_shared', 'unknown') then
    raise exception 'RevenueCat ownership type is invalid' using errcode = '22023';
  end if;

  select *
    into applied
    from public.apply_revenuecat_event(
      p_event_id,
      p_event_type,
      p_app_user_id,
      p_product_id,
      p_entitlement_ids,
      p_store,
      p_environment,
      p_provider_customer_id,
      p_provider_subscription_id,
      p_period_type,
      p_period_start,
      p_period_end,
      p_event_at,
      p_cancel_reason,
      p_expiration_reason,
      p_payload
    )
   limit 1;

  if applied.result = 'applied' then
    update public.subscription_provider_subscriptions as subscription
       set ownership_type = normalized_ownership,
           billing_owner_user_id = case
             when normalized_ownership = 'family_shared' then null
             else p_app_user_id
           end,
           updated_at = now()
     where subscription.provider = 'revenuecat'
       and subscription.provider_subscription_id = p_provider_subscription_id;

    update public.household_entitlements as entitlement
       set provider_ownership = normalized_ownership,
           billing_owner_user_id = case
             when normalized_ownership = 'family_shared' then null
             else p_app_user_id
           end,
           updated_at = now()
     where entitlement.household_id = applied.household_id
       and entitlement.source = 'revenuecat'
       and entitlement.provider_subscription_id = p_provider_subscription_id;
  end if;

  return query
  select applied.result, applied.household_id, applied.entitlement_status;
end;
$$;

revoke all on function public.apply_revenuecat_event(
  text, text, uuid, text, text[], text, text, text, text,
  text, timestamptz, timestamptz, timestamptz, text, text, text, jsonb
) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.apply_revenuecat_event(
      text, text, uuid, text, text[], text, text, text, text,
      text, timestamptz, timestamptz, timestamptz, text, text, text, jsonb
    ) to service_role;
  end if;
end;
$$;
