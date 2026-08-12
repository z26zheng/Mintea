-- P12.2: RevenueCat product mapping, authenticated event ingestion, and
-- household-scoped sandboxing.
--
-- RevenueCat is a receipt/lifecycle feed. The provider subscription ledger
-- below is deliberately separate from household_entitlements so two live
-- store subscriptions can be reconciled without letting an expiration from
-- one subscription revoke the other.

alter table public.households
  add column subscription_environment text not null default 'production'
    check (subscription_environment in ('sandbox', 'production'));

comment on column public.households.subscription_environment is
  'Which RevenueCat environment this household accepts. Operator-set: not writable by clients.';

-- ------------------------------------------------------------ product mapping

create table public.subscription_plan_products (
  id                    uuid primary key default gen_random_uuid(),
  plan_id               uuid not null references public.subscription_plans (id) on delete restrict,
  provider              text not null check (provider in ('revenuecat', 'stripe')),
  store                 text not null check (store in ('app_store', 'play_store', 'test_store', 'web')),
  product_identifier    text not null,
  entitlement_identifier text not null default 'premium',
  is_active             boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (provider, store, product_identifier)
);

create index subscription_plan_products_lookup_idx
  on public.subscription_plan_products (
    provider,
    store,
    product_identifier,
    entitlement_identifier
  )
  where is_active;

create trigger subscription_plan_products_updated_at
before update on public.subscription_plan_products
for each row execute function public.set_updated_at();

-- The same product identifiers are used on App Store, Play Store, and the
-- RevenueCat Test Store. Test Store is intentionally a separate store value:
-- a sandbox event can never be accepted by a production household.
insert into public.subscription_plan_products (
  plan_id,
  provider,
  store,
  product_identifier,
  entitlement_identifier
)
select
  plan.id,
  'revenuecat',
  product.store,
  product.product_identifier,
  'premium'
from public.subscription_plans as plan
cross join (
  values
    ('premium_monthly', 'app_store', 'com.mintea.app.premium.monthly'),
    ('premium_monthly', 'play_store', 'com.mintea.app.premium.monthly'),
    ('premium_monthly', 'test_store', 'com.mintea.app.premium.monthly'),
    ('premium_annual', 'app_store', 'com.mintea.app.premium.annual'),
    ('premium_annual', 'play_store', 'com.mintea.app.premium.annual'),
    ('premium_annual', 'test_store', 'com.mintea.app.premium.annual')
) as product(plan_identifier, store, product_identifier)
where plan.identifier = product.plan_identifier
on conflict (provider, store, product_identifier) do nothing;

alter table public.subscription_plan_products enable row level security;
revoke all on public.subscription_plan_products from anon, authenticated;

-- -------------------------------------------------------------- event inbox

create table public.subscription_events (
  provider             text not null check (provider in ('revenuecat', 'stripe')),
  provider_event_id    text not null,
  household_id         uuid references public.households (id) on delete set null,
  app_user_id          uuid references auth.users (id) on delete set null,
  event_type           text not null,
  environment          text not null check (environment in ('sandbox', 'production')),
  store                text not null check (store in ('app_store', 'play_store', 'test_store', 'web')),
  occurred_at          timestamptz not null,
  processing_result    text,
  entitlement_status   text,
  payload              jsonb not null,
  received_at          timestamptz not null default now(),
  processed_at         timestamptz,
  primary key (provider, provider_event_id)
);

create index subscription_events_household_idx
  on public.subscription_events (household_id, occurred_at desc);

alter table public.subscription_events enable row level security;
revoke all on public.subscription_events from anon, authenticated;

-- ------------------------------------------------------ provider subscriptions

create table public.subscription_provider_subscriptions (
  provider_subscription_id text not null,
  provider                 text not null check (provider in ('revenuecat', 'stripe')),
  household_id             uuid not null references public.households (id) on delete cascade,
  plan_id                  uuid not null references public.subscription_plans (id) on delete restrict,
  status                   text not null check (status in (
    'free', 'trialing', 'active', 'cancelling',
    'past_due', 'lapsed', 'refunded'
  )),
  environment              text not null check (environment in ('sandbox', 'production')),
  store                    text not null check (store in ('app_store', 'play_store', 'test_store', 'web')),
  period_start             timestamptz not null,
  period_end               timestamptz,
  billing_owner_user_id    uuid references auth.users (id) on delete set null,
  provider_customer_id     text,
  provider_product_id      text not null,
  last_event_at            timestamptz not null,
  last_event_id            text not null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  primary key (provider, provider_subscription_id),
  check (period_end is null or period_end >= period_start)
);

create index subscription_provider_subscriptions_household_idx
  on public.subscription_provider_subscriptions (
    household_id,
    environment,
    status,
    period_end
  );

create trigger subscription_provider_subscriptions_updated_at
before update on public.subscription_provider_subscriptions
for each row execute function public.set_updated_at();

alter table public.subscription_provider_subscriptions enable row level security;
revoke all on public.subscription_provider_subscriptions from anon, authenticated;

-- Provider event metadata on the household projection is useful for support
-- and makes the last applied feed item visible without exposing the inbox.
alter table public.household_entitlements
  add column provider_event_at timestamptz,
  add column provider_event_id text;

-- --------------------------------------------------------- event application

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
  p_payload                 jsonb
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
  normalized_event_id text := nullif(btrim(coalesce(p_event_id, '')), '');
  normalized_event_type text := upper(btrim(coalesce(p_event_type, '')));
  normalized_store text := lower(btrim(coalesce(p_store, '')));
  normalized_environment text := lower(btrim(coalesce(p_environment, '')));
  normalized_product_id text := nullif(btrim(coalesce(p_product_id, '')), '');
  normalized_subscription_id text := nullif(btrim(coalesce(p_provider_subscription_id, '')), '');
  event_at timestamptz := coalesce(p_event_at, now());
  target_household uuid;
  household_environment text;
  mapped_plan_id uuid;
  mapped_entitlement_id text;
  existing_event_result text;
  existing_event_household uuid;
  existing_event_status text;
  inserted_event_id text;
  event_status text;
  existing_subscription record;
  selected_subscription record;
  latest_subscription record;
  resolved_period_start timestamptz;
  resolved_period_end timestamptz;
  is_grandfathered boolean;
begin
  if normalized_event_id is null then
    raise exception 'RevenueCat event id is required' using errcode = '22023';
  end if;

  if normalized_event_type = '' then
    raise exception 'RevenueCat event type is required' using errcode = '22023';
  end if;

  if normalized_environment not in ('sandbox', 'production') then
    raise exception 'RevenueCat event environment is invalid' using errcode = '22023';
  end if;

  if normalized_store not in ('app_store', 'play_store', 'test_store') then
    raise exception 'RevenueCat event store is invalid' using errcode = '22023';
  end if;

  if normalized_product_id is null then
    raise exception 'RevenueCat product id is required' using errcode = '22023';
  end if;

  if normalized_subscription_id is null then
    raise exception 'RevenueCat subscription id is required' using errcode = '22023';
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
    'revenuecat',
    normalized_event_id,
    p_app_user_id,
    normalized_event_type,
    normalized_environment,
    normalized_store,
    event_at,
    coalesce(p_payload, '{}'::jsonb)
  )
  on conflict (provider, provider_event_id) do nothing
  returning provider_event_id into inserted_event_id;

  if inserted_event_id is null then
    select event.processing_result,
           event.household_id,
           event.entitlement_status
      into existing_event_result,
           existing_event_household,
           existing_event_status
      from public.subscription_events as event
     where event.provider = 'revenuecat'
       and event.provider_event_id = normalized_event_id;

    return query
    select 'duplicate', existing_event_household, existing_event_status;
    return;
  end if;

  select profile.household_id
    into target_household
    from public.profiles as profile
   where profile.id = p_app_user_id;

  if target_household is null then
    update public.subscription_events
       set processing_result = 'ignored',
           processed_at = now()
     where provider = 'revenuecat'
       and provider_event_id = normalized_event_id;

    return query select 'ignored', null::uuid, null::text;
    return;
  end if;

  select household.subscription_environment
    into household_environment
    from public.households as household
   where household.id = target_household;

  if household_environment is distinct from normalized_environment then
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'ignored',
           processed_at = now()
     where provider = 'revenuecat'
       and provider_event_id = normalized_event_id;

    return query select 'ignored', target_household, null::text;
    return;
  end if;

  select product.plan_id, product.entitlement_identifier
    into mapped_plan_id, mapped_entitlement_id
    from public.subscription_plan_products as product
   where product.provider = 'revenuecat'
     and product.store = normalized_store
     and product.product_identifier = normalized_product_id
     and product.is_active
     and product.entitlement_identifier = any(coalesce(p_entitlement_ids, '{}'::text[]))
   limit 1;

  if mapped_plan_id is null then
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'ignored',
           processed_at = now()
     where provider = 'revenuecat'
       and provider_event_id = normalized_event_id;

    return query select 'ignored', target_household, null::text;
    return;
  end if;

  -- This list is deliberately closed. A newly introduced provider event is
  -- recorded and acknowledged, but cannot grant or revoke access until its
  -- semantics are reviewed here.
  if normalized_event_type in (
    'INITIAL_PURCHASE',
    'RENEWAL',
    'PRODUCT_CHANGE',
    'UNCANCELLATION',
    'NON_RENEWING_PURCHASE',
    'SUBSCRIPTION_EXTENDED',
    'PURCHASE_REDEEMED',
    'TRANSFER',
    'TEMPORARY_ENTITLEMENT_GRANT'
  ) then
    if upper(coalesce(p_period_type, '')) in ('TRIAL', 'INTRO') then
      event_status := 'trialing';
    else
      event_status := 'active';
    end if;
  elsif normalized_event_type = 'CANCELLATION' then
    event_status := case
      when p_period_end is null or p_period_end > now() then 'cancelling'
      else 'lapsed'
    end;
  elsif normalized_event_type = 'BILLING_ISSUE' then
    event_status := case
      when p_period_end is null or p_period_end > now() then 'past_due'
      else 'lapsed'
    end;
  elsif normalized_event_type = 'EXPIRATION' then
    event_status := case
      when upper(coalesce(p_expiration_reason, '')) in
        ('REFUND', 'CHARGEBACK', 'CUSTOMER_SUPPORT') then 'refunded'
      else 'lapsed'
    end;
  elsif normalized_event_type = 'REFUND' then
    event_status := 'refunded';
  elsif normalized_event_type = 'REFUND_REVERSED' then
    event_status := case
      when p_period_end is null or p_period_end > now() then 'active'
      else 'lapsed'
    end;
  elsif normalized_event_type = 'SUBSCRIPTION_PAUSED' then
    event_status := case
      when p_period_end is null or p_period_end > now() then 'past_due'
      else 'lapsed'
    end;
  else
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'ignored',
           processed_at = now()
     where provider = 'revenuecat'
       and provider_event_id = normalized_event_id;

    return query select 'ignored', target_household, null::text;
    return;
  end if;

  select subscription.*
    into existing_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.provider = 'revenuecat'
     and subscription.provider_subscription_id = normalized_subscription_id
   for update;

  if existing_subscription.last_event_at is not null
     and event_at < existing_subscription.last_event_at then
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'stale',
           entitlement_status = existing_subscription.status,
           processed_at = now()
     where provider = 'revenuecat'
       and provider_event_id = normalized_event_id;

    return query
    select 'stale', target_household, existing_subscription.status;
    return;
  end if;

  resolved_period_start := coalesce(
    p_period_start,
    existing_subscription.period_start,
    event_at
  );
  resolved_period_end := coalesce(
    p_period_end,
    existing_subscription.period_end
  );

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
    normalized_subscription_id,
    'revenuecat',
    target_household,
    mapped_plan_id,
    event_status,
    normalized_environment,
    normalized_store,
    resolved_period_start,
    resolved_period_end,
    p_app_user_id,
    p_provider_customer_id,
    normalized_product_id,
    event_at,
    normalized_event_id
  )
  on conflict (provider, provider_subscription_id) do update
    set household_id = excluded.household_id,
        plan_id = excluded.plan_id,
        status = excluded.status,
        environment = excluded.environment,
        store = excluded.store,
        period_start = excluded.period_start,
        period_end = excluded.period_end,
        billing_owner_user_id = excluded.billing_owner_user_id,
        provider_customer_id = excluded.provider_customer_id,
        provider_product_id = excluded.provider_product_id,
        last_event_at = excluded.last_event_at,
        last_event_id = excluded.last_event_id,
        updated_at = now();

  select subscription.*
    into selected_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.provider = 'revenuecat'
     and subscription.provider_subscription_id = normalized_subscription_id;

  select entitlement.source = 'grandfathered'
    into is_grandfathered
    from public.household_entitlements as entitlement
   where entitlement.household_id = target_household;

  if is_grandfathered then
    -- An old household remains entitled indefinitely even if a later store
    -- subscription is refunded. Keep the provider ledger for reconciliation,
    -- but do not let provider churn revoke the grandfathered boundary.
    update public.subscription_events
       set household_id = target_household,
           processing_result = 'applied',
           entitlement_status = 'active',
           processed_at = now()
     where provider = 'revenuecat'
       and provider_event_id = normalized_event_id;

    return query select 'applied', target_household, 'active'::text;
    return;
  end if;

  -- Reconcile all non-expired subscriptions for this household. The one with
  -- the longest remaining period wins; ties use the most recently observed
  -- provider event. This means one cancelled/refunded subscription cannot
  -- revoke a second live subscription.
  select subscription.*
    into selected_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.provider = 'revenuecat'
     and subscription.household_id = target_household
     and subscription.environment = normalized_environment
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
           source = 'revenuecat',
           period_start = selected_subscription.period_start,
           period_end = selected_subscription.period_end,
           billing_owner_user_id = selected_subscription.billing_owner_user_id,
           provider = 'revenuecat',
           provider_customer_id = selected_subscription.provider_customer_id,
           provider_subscription_id = selected_subscription.provider_subscription_id,
           provider_product_id = selected_subscription.provider_product_id,
           provider_event_at = selected_subscription.last_event_at,
           provider_event_id = selected_subscription.last_event_id,
           updated_at = now()
     where entitlement.household_id = target_household
       and entitlement.source in ('system', 'revenuecat');

    update public.subscription_events
       set household_id = target_household,
           processing_result = 'applied',
           entitlement_status = selected_subscription.status,
           processed_at = now()
     where provider = 'revenuecat'
       and provider_event_id = normalized_event_id;

    return query
    select 'applied', target_household, selected_subscription.status;
    return;
  end if;

  select subscription.*
    into latest_subscription
    from public.subscription_provider_subscriptions as subscription
   where subscription.provider = 'revenuecat'
     and subscription.household_id = target_household
     and subscription.environment = normalized_environment
   order by subscription.last_event_at desc,
            subscription.provider_subscription_id
   limit 1;

  -- There is no live subscription left. A refund is distinct from ordinary
  -- lapse so P13 can explain the state and support can reconcile it.
  event_status := case
    when latest_subscription.status = 'refunded' then 'refunded'
    else 'lapsed'
  end;

  update public.household_entitlements as entitlement
     set plan_id = latest_subscription.plan_id,
         status = event_status,
         source = 'revenuecat',
         period_start = latest_subscription.period_start,
         period_end = latest_subscription.period_end,
         billing_owner_user_id = latest_subscription.billing_owner_user_id,
         provider = 'revenuecat',
         provider_customer_id = latest_subscription.provider_customer_id,
         provider_subscription_id = latest_subscription.provider_subscription_id,
         provider_product_id = latest_subscription.provider_product_id,
         provider_event_at = latest_subscription.last_event_at,
         provider_event_id = latest_subscription.last_event_id,
         updated_at = now()
   where entitlement.household_id = target_household
     and entitlement.source in ('system', 'revenuecat');

  update public.subscription_events
     set household_id = target_household,
         processing_result = 'applied',
         entitlement_status = event_status,
         processed_at = now()
   where provider = 'revenuecat'
     and provider_event_id = normalized_event_id;

  return query select 'applied', target_household, event_status;
end;
$$;

revoke all on function public.apply_revenuecat_event(
  text, text, uuid, text, text[], text, text, text, text,
  text, timestamptz, timestamptz, timestamptz, text, text, jsonb
) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.apply_revenuecat_event(
      text, text, uuid, text, text[], text, text, text, text,
      text, timestamptz, timestamptz, timestamptz, text, text, jsonb
    ) to service_role;
  end if;
end;
$$;
