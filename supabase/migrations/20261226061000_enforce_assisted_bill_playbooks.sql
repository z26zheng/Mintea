-- The same locked provider row holds the approved scope and its expiry.
-- No existing provider or request is grandfathered into desk authority.
alter table bill_concierge.providers
  add column scope_version uuid not null default gen_random_uuid(),
  add column playbook_scope jsonb,
  add column playbook_reviewed_on date,
  add column playbook_review_through date,
  add constraint bill_concierge_playbook_review_window check (
    (playbook_scope is null and playbook_reviewed_on is null and playbook_review_through is null)
    or (playbook_scope is not null and jsonb_typeof(playbook_scope) = 'object'
      and playbook_reviewed_on is not null and playbook_review_through is not null
      and isfinite(playbook_reviewed_on) and isfinite(playbook_review_through)
      and playbook_review_through - playbook_reviewed_on between 0 and 89)
  );

create function bill_concierge.provider_scope(p bill_concierge.providers)
returns jsonb language sql immutable set search_path = '' as $$
  select bill_concierge.provider_view(p) || jsonb_build_object(
    'currencies', array(select distinct currency collate "C" from unnest(p.currencies) currency order by 1),
    'cancellation', p.cancellation, 'negotiation', p.negotiation);
$$;

-- The option binds consent to this version while keeping public provider fields.
create function bill_concierge.provider_option(p bill_concierge.providers)
returns jsonb language sql immutable set search_path = '' as $$
  select bill_concierge.provider_view(p) || jsonb_build_object('scope_version', p.scope_version);
$$;

create function bill_concierge.playbook_state(p bill_concierge.providers, checked_at timestamptz)
returns text language sql stable set search_path = '' as $$
  select case
    when p.playbook_scope is null then 'missing'
    when p.playbook_scope is distinct from bill_concierge.provider_scope(p) then 'changed'
    when checked_at is null or (checked_at at time zone 'UTC')::date
        not between p.playbook_reviewed_on and p.playbook_review_through then 'out_of_date'
    else 'covered'
  end;
$$;

create function bill_concierge.revise_provider_scope()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if bill_concierge.provider_scope(new) is distinct from bill_concierge.provider_scope(old)
      or (old.enabled and not new.enabled) then
    new.scope_version := gen_random_uuid();
    new.playbook_scope := null;
    new.playbook_reviewed_on := null;
    new.playbook_review_through := null;
  elsif old.playbook_scope is not null and (
      new.playbook_scope is distinct from old.playbook_scope
      or ((new.playbook_reviewed_on, new.playbook_review_through)
          is distinct from (old.playbook_reviewed_on, old.playbook_review_through)
        and bill_concierge.playbook_state(old, clock_timestamp()) <> 'covered')) then
    -- A renewal while coverage is uninterrupted can keep this scope version.
    new.scope_version := gen_random_uuid();
  else
    new.scope_version := old.scope_version;
  end if;
  return new;
end;
$$;

create trigger bill_concierge_revise_provider_scope
before update on bill_concierge.providers
for each row execute function bill_concierge.revise_provider_scope();

-- Called by a database maintainer with the exact scope from approved evidence.
-- Evidence and the playbook itself stay in the private operations workspace.
create function bill_concierge.approve_provider_playbook(
  provider_id text, approved_scope jsonb, reviewed_on date, review_through date
)
returns void language plpgsql volatile security invoker set search_path = '' as $$
declare
  provider bill_concierge.providers;
  today date;
begin
  select * into provider from bill_concierge.providers where id = provider_id for update;
  today := (clock_timestamp() at time zone 'UTC')::date;
  if provider.id is null or approved_scope is distinct from bill_concierge.provider_scope(provider)
      or not (provider.cancellation or provider.negotiation)
      or reviewed_on is null or review_through is null or not isfinite(reviewed_on) or not isfinite(review_through)
      or today not between reviewed_on and review_through
      or review_through - reviewed_on not between 0 and 89 then
    raise exception 'Approve the current provider scope and a valid review window.' using errcode = '22023';
  end if;

  update bill_concierge.providers set playbook_scope = approved_scope,
    playbook_reviewed_on = reviewed_on, playbook_review_through = review_through
    where id = provider.id;
end;
$$;

create function bill_concierge.scope_is_current_at(c bill_concierge.cases, checked_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select c.expires_at > checked_at
    and bill_concierge.current_scope(c.user_id, c.household_id, c.bill_id, c.bill_revision, c.membership_token, c.kind)
    and exists (
      select from bill_concierge.providers p where p.id = c.provider_id
        and bill_concierge.provider_supports(p, c.kind, c.currency)
        and bill_concierge.provider_option(p) = c.provider
        and bill_concierge.playbook_state(p, checked_at) = 'covered'
    );
$$;

create or replace function bill_concierge.scope_is_current(c bill_concierge.cases)
returns boolean language sql stable set search_path = '' as $$
  select bill_concierge.scope_is_current_at(c, statement_timestamp());
$$;

create function bill_concierge.intake_is_open_at(actor uuid, checked_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select bill_concierge.is_enabled()
    and exists (
      select from bill_concierge.staff st where st.user_id <> actor
        and bill_concierge.live_shift(st) and st.available_until > checked_at
    )
    and (select count(*) from bill_concierge.cases q where q.status in ('queued','working')
      and bill_concierge.scope_is_current_at(q, checked_at)) < 50;
$$;

create or replace function bill_concierge.intake_is_open(actor uuid)
returns boolean language sql stable set search_path = '' as $$
  select bill_concierge.intake_is_open_at(actor, statement_timestamp());
$$;

revoke all on function bill_concierge.provider_scope(bill_concierge.providers),
  bill_concierge.provider_option(bill_concierge.providers), bill_concierge.playbook_state(bill_concierge.providers,timestamptz),
  bill_concierge.revise_provider_scope(), bill_concierge.approve_provider_playbook(text,jsonb,date,date),
  bill_concierge.scope_is_current_at(bill_concierge.cases,timestamptz), bill_concierge.intake_is_open_at(uuid,timestamptz)
  from public, anon, authenticated, service_role;

create or replace function public.assisted_bill_options(p_bill_id uuid, p_plan_revision timestamptz, p_kind text)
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
  select jsonb_agg(bill_concierge.provider_option(p) order by p.name, p.market, p.id)
    into options from bill_concierge.providers p where bill_concierge.provider_supports(p, p_kind, plan.currency)
      and bill_concierge.playbook_state(p, statement_timestamp()) = 'covered';
  return coalesce(options, '[]'::jsonb);
end;
$$;

create or replace function public.assisted_bill_submit(
  p_case_id uuid, p_bill_id uuid, p_plan_revision timestamptz, p_kind text, p_provider jsonb, p_consent_version integer
)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.identity();
  plan public.recurring_bill_plans;
  provider bill_concierge.providers;
  c bill_concierge.cases;
  member_token uuid;
  checked_at timestamptz;
begin
  if p_case_id is null or jsonb_typeof(p_provider) is distinct from 'object' or pg_column_size(p_provider) > 1024 or p_consent_version is distinct from 1 or p_kind is null or p_kind not in ('cancel','negotiate') then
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
  checked_at := clock_timestamp();
  if provider.id is null or bill_concierge.provider_option(provider) is distinct from p_provider
     or bill_concierge.playbook_state(provider, checked_at) <> 'covered'
     or not bill_concierge.provider_supports(provider, p_kind, plan.currency)
     or not bill_concierge.intake_is_open_at(actor, checked_at) then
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
     provider.id, p_provider, p_kind, plan.currency,
     case when p_kind = 'negotiate' and plan.cadence = 'monthly' then plan.amount_cents end,
     p_consent_version, checked_at, checked_at + interval '14 days')
  returning * into c;
  return bill_concierge.record_event(c, actor, p_case_id, 'submitted', null);
end;
$$;

create or replace function public.assisted_bill_staff_case(p_case_id uuid, p_revision integer, p_request_id uuid,
  p_action text, p_result jsonb default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  c bill_concierge.cases;
  checked_at timestamptz;
begin
  if p_revision is null or p_request_id is null or p_action is null
      or p_action not in ('claim','release','provider_contacted','cancellation_steps','quote','unavailable')
      or (p_result is not null and (jsonb_typeof(p_result) <> 'object' or pg_column_size(p_result) > 1024)) then
    raise exception 'This concierge action has invalid details.' using errcode = '22023';
  end if;
  perform from bill_concierge.settings where singleton for share;
  perform from bill_concierge.staff where user_id = actor for update;
  if not bill_concierge.is_enabled() or bill_concierge.shift_end_for_request(actor) is null then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
  end if;

  select * into c from bill_concierge.cases where id = p_case_id and user_id <> actor;
  if not found then raise exception 'Request unavailable.' using errcode = '42501'; end if;
  -- Read and lock the consent inputs before the case, in intake order.
  perform from public.recurring_bill_plans where id = c.bill_id for share;
  perform from bill_concierge.providers where id = c.provider_id for share;
  select * into c from bill_concierge.cases where id = p_case_id and user_id <> actor for update;
  -- Evaluate permission against wall time after every required lock is acquired.
  checked_at := clock_timestamp();
  if c.id is null or not bill_concierge.scope_is_current_at(c, checked_at) then
    raise exception 'Request unavailable.' using errcode = '42501';
  end if;
  if coalesce(bill_concierge.shift_end_for_request(actor) > checked_at, false) is false then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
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
        and owned.status = 'working' and owned.assigned_until > checked_at
        and bill_concierge.scope_is_current_at(owned, checked_at)) >= 12 then
      raise exception 'Complete or release a request before claiming more.' using errcode = '55000';
    end if;
    update bill_concierge.cases set status = 'working', assigned_to = actor,
      assigned_until = least(expires_at, checked_at + interval '24 hours'), revision = c.revision + 1
      where id = c.id returning * into c;
    return bill_concierge.record_event(c, actor, p_request_id, p_action, p_result);
  end if;

  if c.status <> 'working' or c.assigned_to is distinct from actor or c.assigned_until <= checked_at then
    raise exception 'This request is no longer assigned to you.' using errcode = '42501';
  end if;
  if p_action in ('provider_contacted','release') then
    if p_result is not null then raise exception 'This action takes no details.' using errcode = '22023'; end if;
    if p_action = 'provider_contacted' and bill_concierge.assignment_contact_recorded(c) then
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
  -- The structural quote validator uses the statement's UTC date. After a
  -- lock wait, that day may already have ended. Only parse a validated quote.
  if p_action = 'quote' and (p_result->>'expires_on')::date < (checked_at at time zone 'UTC')::date then
    raise exception 'The quote expired. Verify a current offer.' using errcode = '22023';
  end if;
  if p_action = 'quote' and not bill_concierge.assignment_contact_recorded(c) then
    raise exception 'Record provider contact for this assignment before publishing an offer.' using errcode = 'PT409';
  end if;
  update bill_concierge.cases set status = 'ready', assigned_to = null, assigned_until = null,
    result = p_result || jsonb_build_object('type',p_action), revision = c.revision + 1
    where id = c.id returning * into c;
  return bill_concierge.record_event(c, actor, p_request_id, p_action, p_result);
end;
$$;

create or replace function public.assisted_bill_staff_prepare_contact(p_case_id uuid, p_revision integer, p_reference text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  c bill_concierge.cases;
  provider bill_concierge.providers;
  checked_at timestamptz;
  shift_end timestamptz;
  checked_until timestamptz;
begin
  perform from bill_concierge.settings where singleton for share;
  perform from bill_concierge.staff where user_id = actor for share;
  shift_end := bill_concierge.shift_end_for_request(actor);
  if not bill_concierge.is_enabled() or shift_end is null then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
  end if;
  select * into c from bill_concierge.cases where id = p_case_id and assigned_to = actor and user_id <> actor;
  if not found then
    raise exception 'This assignment is no longer available.' using errcode = '42501';
  end if;
  perform from public.recurring_bill_plans where id = c.bill_id for share;
  select * into provider from bill_concierge.providers where id = c.provider_id for share;
  select * into c from bill_concierge.cases where id = p_case_id and assigned_to = actor and user_id <> actor for share;
  checked_at := clock_timestamp();
  if coalesce(shift_end <= checked_at, true) then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
  end if;
  if c.id is null or c.status <> 'working' or c.assigned_until <= checked_at
      or not bill_concierge.scope_is_current_at(c, checked_at) then
    raise exception 'This assignment is no longer available.' using errcode = '42501';
  end if;
  if c.revision is distinct from p_revision or bill_concierge.reference(c) is distinct from p_reference then
    raise exception 'The request changed. Verify the current assignment.' using errcode = '40001';
  end if;
  checked_until := least(shift_end, c.assigned_until, c.expires_at, checked_at + interval '5 minutes',
    ((provider.playbook_review_through + 1)::timestamp at time zone 'UTC'));
  return jsonb_build_object('case_id',c.id,'revision',c.revision,'kind',c.kind,'provider',c.provider,
    'reference',bill_concierge.reference(c),'checked_until',checked_until);
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226061000', revision = null
    where singleton and contract = '20261226013500';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
