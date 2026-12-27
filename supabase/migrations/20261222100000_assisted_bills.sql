-- Concierge intake has no provider credentials, external communications or payment authority.
create schema bill_concierge;
revoke all on schema bill_concierge from public, anon, authenticated, service_role;

create table bill_concierge.settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false
);
insert into bill_concierge.settings default values;

create table bill_concierge.providers (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name text not null check (char_length(name) between 2 and 60),
  market text not null check (char_length(market) between 2 and 40),
  url text not null check (char_length(url) <= 220 and url ~ '^https://([a-z0-9]+[a-z0-9-]*\.)+[a-z]{2,}(/[A-Za-z0-9/_~.-]*)?$'),
  channel text not null check (channel in ('online', 'support', 'app_store')),
  currencies text[] not null check (cardinality(currencies) between 1 and 10 and array_to_string(currencies, ',') ~ '^[A-Z]{3}(,[A-Z]{3})*$' and array_position(currencies, null) is null),
  cancellation boolean not null default false,
  negotiation boolean not null default false,
  enabled boolean not null default false
);

create table bill_concierge.staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  available_until timestamptz
);

create table bill_concierge.cases (
  id uuid primary key,
  reference_id uuid not null unique default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  household_id uuid references public.households(id) on delete set null,
  bill_id uuid references public.recurring_bill_plans(id) on delete set null,
  reviewed_bill_id uuid not null,
  bill_revision timestamptz not null,
  membership_token uuid not null,
  provider_id text not null references bill_concierge.providers(id),
  provider jsonb not null,
  kind text not null check (kind in ('cancel', 'negotiate')),
  currency text not null,
  baseline_monthly_cents bigint,
  consent_version integer not null check (consent_version = 1),
  created_at timestamptz not null,
  expires_at timestamptz not null,
  assigned_to uuid references bill_concierge.staff(user_id) on delete set null,
  assigned_until timestamptz,
  status text not null default 'queued' check (status in ('queued','working','ready','withdrawn','closed')),
  result jsonb,
  resolution jsonb,
  revision integer not null default 1
);
create unique index assisted_bill_active_schedule on bill_concierge.cases (bill_id)
  where status in ('queued','working','ready');
create index assisted_bill_owner_history on bill_concierge.cases (user_id, created_at desc, id desc);
create index assisted_bill_active_queue on bill_concierge.cases (created_at, id) where status in ('queued','working');
create index assisted_bill_lease on bill_concierge.cases (assigned_to) where status = 'working';

create table bill_concierge.events (
  case_id uuid not null references bill_concierge.cases(id) on delete cascade,
  revision integer not null,
  actor_id uuid references auth.users(id) on delete set null,
  request_id uuid not null,
  action text not null,
  details jsonb,
  occurred_at timestamptz not null default statement_timestamp(),
  primary key (case_id, revision),
  unique (case_id, request_id)
);

alter table bill_concierge.settings enable row level security;
alter table bill_concierge.providers enable row level security;
alter table bill_concierge.staff enable row level security;
alter table bill_concierge.cases enable row level security;
alter table bill_concierge.events enable row level security;

create function bill_concierge.identity()
returns uuid language plpgsql stable set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if actor is null or not public.financial_mfa_authorized()
    or exists (select from public.account_deletion_requests deleting where deleting.user_id = actor) then
    raise exception 'This request requires your current Mintea session.' using errcode = '42501';
  end if;
  return actor;
end;
$$;

create function bill_concierge.staff_identity()
returns uuid language plpgsql stable set search_path = '' as $$
declare
  actor uuid := bill_concierge.identity();
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if claims->>'aal' is distinct from 'aal2'
    or not exists (select from auth.sessions s where s.id = nullif(claims->>'session_id','')::uuid and s.user_id = actor and s.aal = 'aal2')
    or not exists (select from bill_concierge.staff st where st.user_id = actor and st.enabled) then
    raise exception 'A verified concierge staff session is required.' using errcode = '42501';
  end if;
  return actor;
end;
$$;

create function bill_concierge.is_enabled()
returns boolean language sql stable set search_path = '' as $$
  select coalesce((select cfg.enabled from bill_concierge.settings cfg where cfg.singleton), false);
$$;

create function bill_concierge.provider_view(p bill_concierge.providers)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'market', p.market, 'url', p.url, 'channel', p.channel);
$$;

create function bill_concierge.provider_supports(p bill_concierge.providers, requested text, currency text)
returns boolean language sql immutable set search_path = '' as $$
  select p.enabled and currency = any(p.currencies)
    and ((requested = 'cancel' and p.cancellation) or (requested = 'negotiate' and p.negotiation));
$$;

create function bill_concierge.current_scope(
  owner_id uuid, household uuid, bill uuid, plan_revision timestamptz, member_token uuid, requested text
)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.recurring_bill_plans p
    join public.profiles profile on profile.id = p.user_id and profile.household_id = p.household_id
    join public.household_members member on member.user_id = p.user_id and member.household_id = p.household_id
    where p.id = bill and p.user_id = owner_id and p.household_id = household
      and p.updated_at = plan_revision and member.membership_token = member_token
      and p.state = 'tracked' and p.card_account_id is null and p.cancellation_effective_date is null
      and (requested = 'negotiate' or (requested = 'cancel' and p.classification = 'subscription'))
      and not exists (select 1 from public.account_deletion_requests deleting where deleting.user_id = owner_id)
      and (p.account_id is null or exists (
        select 1 from public.accounts a where a.id = p.account_id and a.owner_user_id = owner_id
          and a.household_id = p.household_id and a.deleted_at is null and a.merged_into_account_id is null
      ))
  );
$$;

create function bill_concierge.scope_is_current(c bill_concierge.cases)
returns boolean language sql stable set search_path = '' as $$
  select c.expires_at > statement_timestamp()
    and bill_concierge.current_scope(c.user_id, c.household_id, c.bill_id, c.bill_revision, c.membership_token, c.kind)
    and exists (
      select from bill_concierge.providers p where p.id = c.provider_id
        and bill_concierge.provider_supports(p, c.kind, c.currency)
        and bill_concierge.provider_view(p) = c.provider
    );
$$;

create function bill_concierge.intake_is_open(actor uuid)
returns boolean language sql stable set search_path = '' as $$
  select bill_concierge.is_enabled()
    and exists (
      select from bill_concierge.staff st where st.enabled and st.user_id <> actor
        and st.available_until > statement_timestamp()
        and not exists (select from public.account_deletion_requests d where d.user_id = st.user_id)
    )
    and (select count(*) from bill_concierge.cases q where q.status in ('queued','working')
      and bill_concierge.scope_is_current(q)) < 50;
$$;

create function bill_concierge.assignment_is_current(c bill_concierge.cases)
returns boolean language sql stable set search_path = '' as $$
  select c.assigned_to is not null and c.assigned_until > statement_timestamp()
    and exists (select from bill_concierge.staff s where s.user_id = c.assigned_to and s.enabled
      and not exists (select from public.account_deletion_requests d where d.user_id = s.user_id));
$$;

create function bill_concierge.reference(c bill_concierge.cases)
returns text language sql immutable set search_path = '' as $$
  select 'MT-' || upper(replace(c.reference_id::text, '-', ''));
$$;

create function bill_concierge.record_event(
  c bill_concierge.cases, actor uuid, request_id uuid, event_action text, event_details jsonb
)
returns uuid language sql volatile set search_path = '' as $$
  insert into bill_concierge.events (case_id, revision, actor_id, request_id, action, details)
    values (c.id, c.revision, actor, request_id, event_action, event_details)
    returning case_id;
$$;

create function bill_concierge.replayed(
  c bill_concierge.cases, actor uuid, request_key uuid, event_action text, event_details jsonb
)
returns boolean language plpgsql stable set search_path = '' as $$
declare e bill_concierge.events;
begin
  select * into e from bill_concierge.events where case_id = c.id and request_id = request_key;
  if not found then return false; end if;
  if e.actor_id is distinct from actor or e.action is distinct from event_action
      or e.details is distinct from event_details then
    raise exception 'This request ID was already used.' using errcode = '22023';
  end if;
  return true;
end;
$$;

create function public.assisted_bill_options(p_bill_id uuid, p_plan_revision timestamptz, p_kind text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.identity();
  plan public.recurring_bill_plans;
  member_token uuid;
  options jsonb;
begin
  select * into plan from public.recurring_bill_plans where id = p_bill_id and user_id = actor;
  select membership_token into member_token from public.household_members
    where user_id = actor and household_id = plan.household_id;
  if not bill_concierge.current_scope(actor, plan.household_id, p_bill_id, p_plan_revision, member_token, p_kind)
     or not bill_concierge.intake_is_open(actor) then
    return '[]'::jsonb;
  end if;
  select jsonb_agg(bill_concierge.provider_view(p) order by p.name, p.market, p.id)
    into options from bill_concierge.providers p where bill_concierge.provider_supports(p, p_kind, plan.currency);
  return coalesce(options, '[]'::jsonb);
end;
$$;

create function public.assisted_bill_submit(
  p_case_id uuid, p_bill_id uuid, p_plan_revision timestamptz, p_kind text, p_provider jsonb, p_consent_version integer
)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.identity();
  plan public.recurring_bill_plans;
  provider bill_concierge.providers;
  c bill_concierge.cases;
  member_token uuid;
begin
  if p_case_id is null or jsonb_typeof(p_provider) is distinct from 'object' or pg_column_size(p_provider) > 512 or p_consent_version is distinct from 1 or p_kind is null or p_kind not in ('cancel','negotiate') then
    raise exception 'Review and authorize the current request.' using errcode = '22023';
  end if;
  -- A short singleton lock bounds intake and serializes the same submission across retries.
  perform from bill_concierge.settings where singleton for update;
  select * into c from bill_concierge.cases where id = p_case_id and user_id = actor;
  if found then
    if c.reviewed_bill_id is distinct from p_bill_id or c.bill_revision is distinct from p_plan_revision
        or c.kind is distinct from p_kind or c.provider is distinct from p_provider then
      raise exception 'This request ID was already used.' using errcode = '22023';
    end if;
    return c.id;
  end if;

  select * into plan from public.recurring_bill_plans where id = p_bill_id and user_id = actor for share;
  select membership_token into member_token from public.household_members where user_id = actor and household_id = plan.household_id;
  if not bill_concierge.current_scope(actor, plan.household_id, p_bill_id, p_plan_revision, member_token, p_kind) then
    raise exception 'This bill changed. Review the latest schedule to continue.' using errcode = '40001';
  end if;
  select * into provider from bill_concierge.providers where id = p_provider->>'id' for share;
  if not found or bill_concierge.provider_view(provider) is distinct from p_provider
     or not bill_concierge.provider_supports(provider, p_kind, plan.currency)
     or not bill_concierge.intake_is_open(actor) then
    raise exception 'Concierge intake is unavailable right now. Use the provider steps or try again later.' using errcode = '55000';
  end if;
  if exists (select from bill_concierge.cases q where q.bill_id = plan.id and q.status in ('queued','working','ready'))
      or (select count(*) from bill_concierge.cases q where q.user_id = actor and q.status in ('queued','working','ready')) >= 5 then
    raise exception 'Open your private requests to close or manage an existing request first.' using errcode = '23505';
  end if;

  insert into bill_concierge.cases
    (id, user_id, household_id, bill_id, reviewed_bill_id, bill_revision, membership_token,
     provider_id, provider, kind, currency, baseline_monthly_cents, consent_version, created_at, expires_at)
  values
    (p_case_id, actor, plan.household_id, plan.id, plan.id, plan.updated_at, member_token,
     provider.id, bill_concierge.provider_view(provider), p_kind, plan.currency,
     case when p_kind = 'negotiate' and plan.cadence = 'monthly' then plan.amount_cents end,
     p_consent_version, statement_timestamp(), statement_timestamp() + interval '14 days')
  returning * into c;
  return bill_concierge.record_event(c, actor, p_case_id, 'submitted', null);
end;
$$;

create function bill_concierge.owner_view(c bill_concierge.cases)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',c.id,'bill_id',case when c.household_id = (
      select p.household_id from public.profiles p where p.id = c.user_id
    ) then c.bill_id end,
    'provider',c.provider,'reference',bill_concierge.reference(c),'kind',c.kind,'currency',c.currency,
    'baseline_monthly_cents',c.baseline_monthly_cents,'consent_version',c.consent_version,
    'created_at',c.created_at,'expires_at',c.expires_at,'revision',c.revision,
    'status',case when c.status = 'working' and not bill_concierge.assignment_is_current(c) then 'queued' else c.status end,
    'authorized',c.status in ('queued','working','ready') and bill_concierge.scope_is_current(c),
    'result',c.result,'resolution',c.resolution,
    'history', (select jsonb_agg(jsonb_build_object('revision',e.revision,'action',e.action,'occurred_at',e.occurred_at)
       order by e.revision) from bill_concierge.events e where e.case_id = c.id));
$$;

create function public.assisted_bill_history(p_before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := bill_concierge.identity(); cursor_at timestamptz;
begin
  if p_before_id is not null then
    select c.created_at into cursor_at from bill_concierge.cases c where c.id = p_before_id and c.user_id = actor;
    if not found then raise exception 'Can’t continue this page.' using errcode = '22023'; end if;
  end if;
  return coalesce((select jsonb_agg(bill_concierge.owner_view(page.item) order by page.created_at desc, page.id desc)
    from (
      select c as item, c.created_at, c.id from bill_concierge.cases c where c.user_id = actor
        and (p_before_id is null or (c.created_at,c.id) < (cursor_at,p_before_id))
      order by c.created_at desc,c.id desc limit 20
    ) page), '[]'::jsonb);
end;
$$;

create function public.assisted_bill_resolve(p_case_id uuid, p_revision integer, p_request_id uuid,
  p_action text, p_confirmation_date date default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.identity();
  current_day date := (statement_timestamp() at time zone 'UTC')::date;
  details jsonb := case when p_confirmation_date is not null then jsonb_build_object('date',p_confirmation_date) end;
  c bill_concierge.cases;
begin
  if p_revision is null or p_request_id is null or p_action is null
      or p_action not in ('withdrawn','closed_without_change','confirmed_cancelled','confirmed_offer') then
    raise exception 'Choose a request outcome.' using errcode = '22023';
  end if;
  select * into c from bill_concierge.cases where id = p_case_id and user_id = actor for update;
  if not found then raise exception 'Request unavailable.' using errcode = '42501'; end if;
  if bill_concierge.replayed(c, actor, p_request_id, p_action, details) then return c.id; end if;
  if (c.revision <> p_revision and p_action <> 'withdrawn') or c.status not in ('queued','working','ready') then
    raise exception 'This request changed. Review the latest status.' using errcode = '40001';
  end if;
  if (p_action = 'confirmed_cancelled' and (
       c.kind <> 'cancel' or p_confirmation_date is null or p_confirmation_date < '1900-01-01'
       or p_confirmation_date > current_day + 730
     )) or (p_action = 'confirmed_offer' and (
       c.kind <> 'negotiate' or c.result->>'type' is distinct from 'quote' or p_confirmation_date is null
       or p_confirmation_date < (select (occurred_at at time zone 'UTC')::date
         from bill_concierge.events where case_id = c.id and action = 'quote') or p_confirmation_date > current_day
       or p_confirmation_date > (c.result->>'expires_on')::date
     )) or (p_action in ('withdrawn','closed_without_change') and p_confirmation_date is not null) then
    raise exception 'Review what the provider confirmed before recording an outcome.' using errcode = '22023';
  end if;
  update bill_concierge.cases set
    status = case when p_action = 'withdrawn' then 'withdrawn' else 'closed' end,
    assigned_to = null, assigned_until = null,
    resolution = jsonb_build_object('action',p_action,'date',p_confirmation_date), revision = c.revision + 1
    where id = c.id returning * into c;
  return bill_concierge.record_event(c, actor, p_request_id, p_action, details);
end;
$$;

create function public.assisted_bill_staff_shift(p_on_duty boolean)
returns timestamptz language plpgsql volatile security definer set search_path = '' as $$
declare actor uuid := bill_concierge.staff_identity(); shift_end timestamptz;
begin
  if p_on_duty is null then raise exception 'Choose whether you are on duty.' using errcode = '22023'; end if;
  update bill_concierge.staff set available_until =
    case when p_on_duty then statement_timestamp() + interval '4 hours' end
    where user_id = actor and enabled returning available_until into shift_end;
  if not found then raise exception 'Staff access is unavailable.' using errcode = '42501'; end if;
  return shift_end;
end;
$$;

create function bill_concierge.staff_view(c bill_concierge.cases)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',c.id,'revision',c.revision,'kind',c.kind,'provider',c.provider,
    'reference',bill_concierge.reference(c),'created_at',c.created_at,'expires_at',c.expires_at,'status',c.status,
    'currency',c.currency,'assigned_until',c.assigned_until,
    'contacted',exists (select from bill_concierge.events e where e.case_id = c.id and e.action = 'provider_contacted'));
$$;

create function public.assisted_bill_staff_queue()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  shift_end timestamptz;
  intake_enabled boolean := bill_concierge.is_enabled();
  available jsonb;
  assigned jsonb;
begin
  select available_until into shift_end from bill_concierge.staff where user_id = actor;
  if intake_enabled and shift_end > statement_timestamp() then
    select jsonb_agg(bill_concierge.staff_view(c.item) order by c.created_at,c.id) into available
    from (
      select q as item, q.created_at, q.id from bill_concierge.cases q
      where q.user_id <> actor and q.status in ('queued','working') and bill_concierge.scope_is_current(q)
        and not bill_concierge.assignment_is_current(q)
      order by q.created_at,q.id limit 50
    ) c;
    select jsonb_agg(bill_concierge.staff_view(c) order by c.created_at,c.id) into assigned
    from bill_concierge.cases c
    where c.assigned_to = actor and c.user_id <> actor and c.status = 'working'
      and c.assigned_until > statement_timestamp() and bill_concierge.scope_is_current(c);
  end if;
  return jsonb_build_object('available_until',shift_end,'intake_enabled',intake_enabled,
    'queue',coalesce(available,'[]'::jsonb),'assigned',coalesce(assigned,'[]'::jsonb));
end;
$$;

create function bill_concierge.valid_quote(quote jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  field text;
  expiry date;
  current_day date := (statement_timestamp() at time zone 'UTC')::date;
  introductory integer;
  term integer;
begin
  if not (quote ?& array['monthly_cents','intro_cents','intro_months','setup_cents','exit_cents',
      'commitment_months','expires_on','renewal','service','verified_terms'])
      or (select count(*) from jsonb_object_keys(quote)) <> 10
      or quote->'verified_terms' is distinct from 'true'::jsonb
      or coalesce(quote->>'expires_on','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or coalesce(quote->>'renewal','') not in ('month_to_month','ends')
      or coalesce(quote->>'service','') not in ('same','reduced','bundle') then return false;
  end if;
  foreach field in array array['monthly_cents','setup_cents','exit_cents'] loop
    if jsonb_typeof(quote->field) <> 'number' or coalesce(quote->>field,'') !~ '^[0-9]{1,9}$' then return false; end if;
  end loop;
  foreach field in array array['intro_months','commitment_months'] loop
    if jsonb_typeof(quote->field) <> 'number' or coalesce(quote->>field,'') !~ '^[0-9]{1,2}$'
      or (quote->>field)::int > 36 then return false; end if;
  end loop;
  introductory := (quote->>'intro_months')::int;
  term := (quote->>'commitment_months')::int;
  if introductory = 0 and quote->'intro_cents' <> 'null'::jsonb then return false; end if;
  if introductory > 0 and (jsonb_typeof(quote->'intro_cents') <> 'number'
    or coalesce(quote->>'intro_cents','') !~ '^[0-9]{1,9}$'
    or (quote->>'intro_cents')::int >= (quote->>'monthly_cents')::int) then return false; end if;
  if (quote->>'renewal' = 'ends' and (term = 0 or introductory > term))
     or (term = 0 and (quote->>'exit_cents')::int <> 0) then return false; end if;
  expiry := (quote->>'expires_on')::date;
  return expiry >= current_day and expiry <= current_day + 90;
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation or numeric_value_out_of_range then
  return false;
end;
$$;

create function public.assisted_bill_staff_case(p_case_id uuid, p_revision integer, p_request_id uuid,
  p_action text, p_result jsonb default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  c bill_concierge.cases;
  staff_on_duty boolean;
begin
  if p_revision is null or p_request_id is null or p_action is null
      or p_action not in ('claim','release','provider_contacted','cancellation_steps','quote','unavailable')
      or (p_result is not null and (jsonb_typeof(p_result) <> 'object' or pg_column_size(p_result) > 1024)) then
    raise exception 'This concierge action has invalid details.' using errcode = '22023';
  end if;
  perform from bill_concierge.settings where singleton for share;
  select enabled and available_until > statement_timestamp() into staff_on_duty
    from bill_concierge.staff where user_id = actor for update;
  if not bill_concierge.is_enabled() or staff_on_duty is distinct from true then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
  end if;

  select * into c from bill_concierge.cases where id = p_case_id and user_id <> actor;
  if not found then raise exception 'Request unavailable.' using errcode = '42501'; end if;
  -- Read and lock the consent inputs before the case, in intake order.
  perform from public.recurring_bill_plans where id = c.bill_id for share;
  perform from bill_concierge.providers where id = c.provider_id for share;
  select * into c from bill_concierge.cases where id = p_case_id and user_id <> actor for update;
  if not found or not bill_concierge.scope_is_current(c) then
    raise exception 'Request unavailable.' using errcode = '42501';
  end if;
  if bill_concierge.replayed(c, actor, p_request_id, p_action, p_result) then return c.id; end if;
  if c.revision <> p_revision or c.status not in ('queued','working') then
    raise exception 'This request changed. Review the latest status.' using errcode = '40001';
  end if;
  -- Bound retries that produce new revisions but always let customers withdraw.
  if c.revision >= 100 then raise exception 'This request reached its review limit.' using errcode = '55000'; end if;

  if p_action = 'claim' then
    if p_result is not null then raise exception 'This action takes no details.' using errcode = '22023'; end if;
    if bill_concierge.assignment_is_current(c) then
      raise exception 'This request is already assigned.' using errcode = '40001';
    end if;
    if (select count(*) from bill_concierge.cases owned where owned.assigned_to = actor
        and owned.status = 'working' and owned.assigned_until > statement_timestamp()
        and bill_concierge.scope_is_current(owned)) >= 12 then
      raise exception 'Complete or release a request before claiming more.' using errcode = '55000';
    end if;
    update bill_concierge.cases set status = 'working', assigned_to = actor,
      assigned_until = least(expires_at, statement_timestamp() + interval '24 hours'), revision = c.revision + 1
      where id = c.id returning * into c;
    return bill_concierge.record_event(c, actor, p_request_id, p_action, p_result);
  end if;

  if c.status <> 'working' or c.assigned_to is distinct from actor or c.assigned_until <= statement_timestamp() then
    raise exception 'This request is no longer assigned to you.' using errcode = '42501';
  end if;
  if p_action in ('provider_contacted','release') then
    if p_result is not null then raise exception 'This action takes no details.' using errcode = '22023'; end if;
    if p_action = 'provider_contacted' and exists (select from bill_concierge.events e
      where e.case_id = c.id and e.action = p_action and e.actor_id = actor and e.revision >
        (select max(claim.revision) from bill_concierge.events claim where claim.case_id = c.id and claim.action = 'claim')) then
      raise exception 'Provider contact is already recorded for this assignment.' using errcode = '40001';
    end if;
    update bill_concierge.cases set
      status = case when p_action = 'release' then 'queued' else status end,
      assigned_to = case when p_action = 'release' then null else assigned_to end,
      assigned_until = case when p_action = 'release' then null else assigned_until end,
      revision = c.revision + 1 where id = c.id returning * into c;
    return bill_concierge.record_event(c, actor, p_request_id, p_action, p_result);
  end if;

  if p_result is null or (
    (p_action = 'quote' and (c.kind <> 'negotiate' or not bill_concierge.valid_quote(p_result))) or
    (p_action = 'cancellation_steps' and (c.kind <> 'cancel' or
      (select count(*) from jsonb_object_keys(p_result)) <> 1
      or coalesce(p_result->>'next_step','') <> case c.provider->>'channel'
        when 'online' then 'cancel_online' when 'support' then 'contact_support' else 'store_subscription' end)) or
    (p_action = 'unavailable' and ((select count(*) from jsonb_object_keys(p_result)) <> 1
      or coalesce(p_result->>'reason','') not in ('provider_declined','owner_required','no_eligible_offer','terms_unverified')
      or (c.kind = 'cancel' and p_result->>'reason' = 'no_eligible_offer')))
  ) then
    raise exception 'Enter complete, verified provider terms or use the appropriate handoff.' using errcode = '22023';
  end if;
  update bill_concierge.cases set status = 'ready', assigned_to = null, assigned_until = null,
    result = p_result || jsonb_build_object('type',p_action), revision = c.revision + 1
    where id = c.id returning * into c;
  return bill_concierge.record_event(c, actor, p_request_id, p_action, p_result);
end;
$$;

revoke all on all tables in schema bill_concierge from public, anon, authenticated, service_role;
revoke all on all functions in schema bill_concierge from public, anon, authenticated, service_role;
revoke all on function public.assisted_bill_options(uuid,timestamptz,text),
  public.assisted_bill_submit(uuid,uuid,timestamptz,text,jsonb,integer),
  public.assisted_bill_history(uuid), public.assisted_bill_resolve(uuid,integer,uuid,text,date),
  public.assisted_bill_staff_shift(boolean), public.assisted_bill_staff_queue(),
  public.assisted_bill_staff_case(uuid,integer,uuid,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.assisted_bill_options(uuid,timestamptz,text),
  public.assisted_bill_submit(uuid,uuid,timestamptz,text,jsonb,integer),
  public.assisted_bill_history(uuid), public.assisted_bill_resolve(uuid,integer,uuid,text,date),
  public.assisted_bill_staff_shift(boolean), public.assisted_bill_staff_queue(),
  public.assisted_bill_staff_case(uuid,integer,uuid,text,jsonb)
  to authenticated;
