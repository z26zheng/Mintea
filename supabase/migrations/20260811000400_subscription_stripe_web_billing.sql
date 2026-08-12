-- P12.3: provider-agnostic web billing with Stripe Billing.
--
-- Stripe owns checkout, tax calculation, payment retries, invoices, and the
-- customer portal. Mintea keeps a durable event inbox, the provider
-- subscription ledger, and one household entitlement projection. Price IDs are
-- deployment configuration, never client input.

create table public.subscription_checkout_sessions (
  id                    uuid primary key default gen_random_uuid(),
  household_id          uuid not null references public.households (id) on delete cascade,
  user_id               uuid references auth.users (id) on delete set null,
  plan_id               uuid not null references public.subscription_plans (id) on delete restrict,
  stripe_price_id       text not null,
  idempotency_key       text not null,
  stripe_session_id     text unique,
  stripe_customer_id    text,
  status                text not null default 'creating'
    check (status in ('creating', 'open', 'completed', 'expired', 'failed')),
  checkout_url          text,
  failure_code          text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (household_id, idempotency_key)
);

create index subscription_checkout_sessions_household_idx
  on public.subscription_checkout_sessions (household_id, created_at desc);

create trigger subscription_checkout_sessions_updated_at
before update on public.subscription_checkout_sessions
for each row execute function public.set_updated_at();

alter table public.subscription_checkout_sessions enable row level security;
revoke all on public.subscription_checkout_sessions from anon, authenticated;

-- The browser and the Stripe webhook never write mappings. The checkout
-- function calls this service-only primitive after resolving a server-owned
-- Stripe price ID from its environment.
create or replace function public.configure_stripe_price_mapping(
  p_plan_identifier text,
  p_price_id text
)
returns public.subscription_plan_products
language plpgsql
security definer
set search_path = public
as $$
declare
  mapped public.subscription_plan_products;
  plan_id uuid;
  price_id text := nullif(btrim(coalesce(p_price_id, '')), '');
begin
  if price_id is null then
    raise exception 'Stripe price id is required' using errcode = '22023';
  end if;

  select plan.id
    into plan_id
    from public.subscription_plans as plan
   where plan.identifier = p_plan_identifier
     and plan.is_active;

  if plan_id is null then
    raise exception 'Subscription plan is not configured' using errcode = '22023';
  end if;

  insert into public.subscription_plan_products (
    plan_id,
    provider,
    store,
    product_identifier,
    entitlement_identifier,
    is_active
  )
  values (
    plan_id,
    'stripe',
    'web',
    price_id,
    'premium',
    true
  )
  on conflict (provider, store, product_identifier) do update
    set plan_id = excluded.plan_id,
        entitlement_identifier = excluded.entitlement_identifier,
        is_active = true,
        updated_at = now()
  returning * into mapped;

  return mapped;
end;
$$;

revoke all on function public.configure_stripe_price_mapping(text, text) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.configure_stripe_price_mapping(text, text) to service_role;
  end if;
end;
$$;

-- ------------------------------------------------------- shared projection
--
-- P12.2 already materializes RevenueCat events in the same ledger. Projecting
-- from that ledger after every successfully applied event makes the second rail
-- safe: a native event cannot revoke a still-live Stripe subscription, and a
-- Stripe event cannot revoke a still-live native subscription. Detailed grace,
-- retry, ownership-transfer, and overlap-credit policy remains P12.4.
create or replace function public.project_subscription_entitlement(
  p_household_id uuid
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  selected_subscription record;
  latest_subscription record;
  current_source text;
  current_status text;
begin
  select entitlement.source, entitlement.status
    into current_source, current_status
    from public.household_entitlements as entitlement
   where entitlement.household_id = p_household_id;

  if current_source is null then
    return null;
  end if;

  -- P12.1 grandfathering and a future operator override are stronger than any
  -- provider feed. Do not let a webhook rewrite either.
  if current_source in ('grandfathered', 'manual') then
    return current_status;
  end if;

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
           provider_event_at = selected_subscription.last_event_at,
           provider_event_id = selected_subscription.last_event_id,
           updated_at = now()
     where entitlement.household_id = p_household_id;

    return selected_subscription.status;
  end if;

  select subscription.*
    into latest_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.household_id = p_household_id
   order by subscription.last_event_at desc,
            subscription.provider_subscription_id
   limit 1;

  if latest_subscription.provider_subscription_id is not null then
    current_status := case
      when latest_subscription.status = 'refunded' then 'refunded'
      else 'lapsed'
    end;

    update public.household_entitlements as entitlement
       set plan_id = latest_subscription.plan_id,
           status = current_status,
           source = latest_subscription.provider,
           period_start = latest_subscription.period_start,
           period_end = latest_subscription.period_end,
           billing_owner_user_id = latest_subscription.billing_owner_user_id,
           provider = latest_subscription.provider,
           provider_customer_id = latest_subscription.provider_customer_id,
           provider_subscription_id = latest_subscription.provider_subscription_id,
           provider_product_id = latest_subscription.provider_product_id,
           provider_event_at = latest_subscription.last_event_at,
           provider_event_id = latest_subscription.last_event_id,
           updated_at = now()
     where entitlement.household_id = p_household_id;

    return current_status;
  end if;

  update public.household_entitlements as entitlement
     set status = 'free',
         source = 'system',
         plan_id = null,
         period_start = null,
         period_end = null,
         billing_owner_user_id = null,
         provider = null,
         provider_customer_id = null,
         provider_subscription_id = null,
         provider_product_id = null,
         provider_event_at = null,
         provider_event_id = null,
         updated_at = now()
   where entitlement.household_id = p_household_id;

  return 'free';
end;
$$;

revoke all on function public.project_subscription_entitlement(uuid) from public;

-- P12.2 writes the ledger and then marks its event applied. Running the shared
-- projection at that point lets P12.3 coexist with native billing without
-- replacing P12.2's established webhook function.
create or replace function public.project_subscription_entitlement_after_event()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  projected_status text;
begin
  if new.processing_result = 'applied'
     and old.processing_result is distinct from 'applied'
     and new.household_id is not null then
    projected_status := public.project_subscription_entitlement(new.household_id);

    if projected_status is not null
       and new.entitlement_status is distinct from projected_status then
      update public.subscription_events as event
         set entitlement_status = projected_status
       where event.provider = new.provider
         and event.provider_event_id = new.provider_event_id;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.project_subscription_entitlement_after_event() from public;

create trigger subscription_events_project_entitlement
after update of processing_result on public.subscription_events
for each row execute function public.project_subscription_entitlement_after_event();

-- -------------------------------------------------------- Stripe event path

create or replace function public.apply_stripe_event(
  p_event_id                 text,
  p_event_type               text,
  p_app_user_id              uuid,
  p_provider_customer_id     text,
  p_provider_subscription_id text,
  p_product_id               text,
  p_stripe_status            text,
  p_period_start             timestamptz,
  p_period_end               timestamptz,
  p_cancel_at_period_end     boolean,
  p_event_at                 timestamptz,
  p_payload                  jsonb
)
returns table (
  result             text,
  household_id       uuid,
  entitlement_status text
)
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  normalized_event_id text := nullif(btrim(coalesce(p_event_id, '')), '');
  normalized_type text := lower(btrim(coalesce(p_event_type, '')));
  normalized_customer text := nullif(btrim(coalesce(p_provider_customer_id, '')), '');
  normalized_subscription text := nullif(btrim(coalesce(p_provider_subscription_id, '')), '');
  normalized_product text := nullif(btrim(coalesce(p_product_id, '')), '');
  event_at timestamptz := coalesce(p_event_at, now());
  target_household uuid;
  mapped_plan_id uuid;
  existing_event_household uuid;
  existing_event_status text;
  inserted_event_id text;
  existing_subscription record;
  selected_plan_id uuid;
  selected_product_id text;
  resolved_period_start timestamptz;
  resolved_period_end timestamptz;
  event_status text;
  projected_status text;
  normalized_stripe_status text := lower(btrim(coalesce(p_stripe_status, '')));
begin
  if normalized_event_id is null then
    raise exception 'Stripe event id is required' using errcode = '22023';
  end if;
  if normalized_type = '' then
    raise exception 'Stripe event type is required' using errcode = '22023';
  end if;
  if normalized_subscription is null then
    raise exception 'Stripe subscription id is required' using errcode = '22023';
  end if;

  insert into public.subscription_events (
    provider,
    provider_event_id,
    app_user_id,
    event_type,
    environment,
    store,
    occurred_at,
    payload
  )
  values (
    'stripe',
    normalized_event_id,
    p_app_user_id,
    normalized_type,
    'production',
    'web',
    event_at,
    coalesce(p_payload, '{}'::jsonb)
  )
  on conflict (provider, provider_event_id) do nothing
  returning provider_event_id into inserted_event_id;

  if inserted_event_id is null then
    select event.household_id, event.entitlement_status
      into existing_event_household, existing_event_status
      from public.subscription_events as event
     where event.provider = 'stripe'
       and event.provider_event_id = normalized_event_id;

    return query select 'duplicate', existing_event_household, existing_event_status;
    return;
  end if;

  select profile.household_id
    into target_household
    from public.profiles as profile
   where profile.id = p_app_user_id;

  if target_household is null then
    select subscription.household_id
      into target_household
      from public.subscription_provider_subscriptions as subscription
     where subscription.provider = 'stripe'
       and (
         subscription.provider_subscription_id = normalized_subscription
         or (
           normalized_customer is not null
           and subscription.provider_customer_id = normalized_customer
         )
       )
     order by subscription.last_event_at desc
     limit 1;
  end if;

  if target_household is null then
    update public.subscription_events
       set processing_result = 'ignored', processed_at = now()
     where provider = 'stripe'
       and provider_event_id = normalized_event_id;
    return query select 'ignored', null::uuid, null::text;
    return;
  end if;

  select subscription.*
    into existing_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.provider = 'stripe'
     and subscription.provider_subscription_id = normalized_subscription
   for update;

  if existing_subscription.last_event_at is not null
     and event_at < existing_subscription.last_event_at then
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'stale',
           entitlement_status = existing_subscription.status,
           processed_at = now()
     where provider = 'stripe'
       and provider_event_id = normalized_event_id;
    return query select 'stale', target_household, existing_subscription.status;
    return;
  end if;

  select product.plan_id
    into mapped_plan_id
    from public.subscription_plan_products as product
   where product.provider = 'stripe'
     and product.store = 'web'
     and product.product_identifier = normalized_product
     and product.is_active;

  selected_plan_id := coalesce(mapped_plan_id, existing_subscription.plan_id);
  selected_product_id := coalesce(
    normalized_product,
    existing_subscription.provider_product_id
  );

  if selected_plan_id is null or selected_product_id is null then
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'ignored',
           processed_at = now()
     where provider = 'stripe'
       and provider_event_id = normalized_event_id;
    return query select 'ignored', target_household, null::text;
    return;
  end if;

  if normalized_type = 'checkout.session.completed' then
    event_status := case
      when normalized_stripe_status in ('trialing', 'past_due') then normalized_stripe_status
      else 'active'
    end;
  elsif normalized_type = 'invoice.paid' then
    event_status := 'active';
  elsif normalized_type = 'invoice.payment_failed' then
    event_status := 'past_due';
  elsif normalized_type = 'charge.refunded' then
    event_status := 'refunded';
  elsif normalized_type = 'customer.subscription.deleted' then
    event_status := 'lapsed';
  elsif normalized_stripe_status in ('trialing', 'active', 'past_due') then
    event_status := case
      when p_cancel_at_period_end then 'cancelling'
      else normalized_stripe_status
    end;
  elsif normalized_stripe_status in (
    'canceled', 'cancelled', 'unpaid', 'incomplete_expired'
  ) then
    event_status := 'lapsed';
  else
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'ignored',
           processed_at = now()
     where provider = 'stripe'
       and provider_event_id = normalized_event_id;
    return query select 'ignored', target_household, null::text;
    return;
  end if;

  resolved_period_start := coalesce(
    p_period_start,
    existing_subscription.period_start,
    event_at
  );
  resolved_period_end := coalesce(p_period_end, existing_subscription.period_end);

  insert into public.subscription_provider_subscriptions (
    provider_subscription_id,
    provider,
    household_id,
    plan_id,
    status,
    environment,
    store,
    period_start,
    period_end,
    billing_owner_user_id,
    provider_customer_id,
    provider_product_id,
    last_event_at,
    last_event_id
  )
  values (
    normalized_subscription,
    'stripe',
    target_household,
    selected_plan_id,
    event_status,
    'production',
    'web',
    resolved_period_start,
    resolved_period_end,
    coalesce(p_app_user_id, existing_subscription.billing_owner_user_id),
    coalesce(normalized_customer, existing_subscription.provider_customer_id),
    selected_product_id,
    event_at,
    normalized_event_id
  )
  on conflict (provider, provider_subscription_id) do update
    set household_id = excluded.household_id,
        plan_id = excluded.plan_id,
        status = excluded.status,
        period_start = excluded.period_start,
        period_end = excluded.period_end,
        billing_owner_user_id = excluded.billing_owner_user_id,
        provider_customer_id = excluded.provider_customer_id,
        provider_product_id = excluded.provider_product_id,
        last_event_at = excluded.last_event_at,
        last_event_id = excluded.last_event_id,
        updated_at = now();

  if normalized_type = 'checkout.session.completed' then
    update public.subscription_checkout_sessions as checkout
       set stripe_session_id = p_payload #>> '{data,object,id}',
           stripe_customer_id = normalized_customer,
           status = 'completed',
           updated_at = now()
     where checkout.household_id = target_household
       and checkout.status in ('creating', 'open')
       and (
         checkout.stripe_session_id = p_payload #>> '{data,object,id}'
         or (
           checkout.status = 'creating'
           and checkout.stripe_price_id = selected_product_id
         )
       );
  end if;

  projected_status := public.project_subscription_entitlement(target_household);

  update public.subscription_events
     set household_id = target_household,
         processing_result = 'applied',
         entitlement_status = coalesce(projected_status, event_status),
         processed_at = now()
   where provider = 'stripe'
     and provider_event_id = normalized_event_id;

  return query
  select 'applied', target_household, coalesce(projected_status, event_status);
end;
$$;

revoke all on function public.apply_stripe_event(
  text, text, uuid, text, text, text, text, timestamptz, timestamptz,
  boolean, timestamptz, jsonb
) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.apply_stripe_event(
      text, text, uuid, text, text, text, text, timestamptz, timestamptz,
      boolean, timestamptz, jsonb
    ) to service_role;
  end if;
end;
$$;
