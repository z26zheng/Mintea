-- Availability belongs to the verified session that started the current shift.
-- Supabase removes the Auth session on sign-out. Existing shifts must be restarted.
alter table bill_concierge.staff
  add column shift_session_id uuid references auth.sessions(id) on delete set null;
create index bill_concierge_shift_session on bill_concierge.staff (shift_session_id)
  where shift_session_id is not null;

create function bill_concierge.request_session_id()
returns uuid language sql stable set search_path = '' as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id', '')::uuid;
$$;

create function bill_concierge.live_shift(st bill_concierge.staff)
returns boolean language sql stable set search_path = '' as $$
  select st.enabled and coalesce(st.available_until > statement_timestamp(), false)
    and exists (
      select from auth.sessions s where s.id = st.shift_session_id and s.user_id = st.user_id and s.aal = 'aal2'
    )
    and not exists (select from public.account_deletion_requests d where d.user_id = st.user_id);
$$;

create function bill_concierge.shift_end_for_request(actor uuid)
returns timestamptz language sql stable set search_path = '' as $$
  select st.available_until from bill_concierge.staff st where st.user_id = actor
    and st.shift_session_id = bill_concierge.request_session_id()
    and bill_concierge.live_shift(st);
$$;

create or replace function bill_concierge.intake_is_open(actor uuid)
returns boolean language sql stable set search_path = '' as $$
  select bill_concierge.is_enabled()
    and exists (
      select from bill_concierge.staff st where st.user_id <> actor
        and bill_concierge.live_shift(st)
    )
    and (select count(*) from bill_concierge.cases q where q.status in ('queued','working')
      and bill_concierge.scope_is_current(q)) < 50;
$$;

create or replace function bill_concierge.assignment_is_current(c bill_concierge.cases)
returns boolean language sql stable set search_path = '' as $$
  select c.assigned_to is not null and c.assigned_until > statement_timestamp()
    and exists (select from bill_concierge.staff s where s.user_id = c.assigned_to and bill_concierge.live_shift(s));
$$;

create or replace function public.assisted_bill_staff_shift(p_on_duty boolean)
returns timestamptz language plpgsql volatile security definer set search_path = '' as $$
declare actor uuid := bill_concierge.staff_identity(); shift_end timestamptz;
begin
  if p_on_duty is null then raise exception 'Choose whether you are on duty.' using errcode = '22023'; end if;
  update bill_concierge.staff set
    available_until = case when p_on_duty then statement_timestamp() + interval '4 hours' end,
    shift_session_id = case when p_on_duty then bill_concierge.request_session_id() end
    where user_id = actor and enabled returning available_until into shift_end;
  if not found then raise exception 'Staff access is unavailable.' using errcode = '42501'; end if;
  return shift_end;
end;
$$;

create or replace function public.assisted_bill_staff_queue()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  shift_end timestamptz;
  intake_enabled boolean := bill_concierge.is_enabled();
  available jsonb;
  assigned jsonb;
begin
  shift_end := bill_concierge.shift_end_for_request(actor);
  if intake_enabled and shift_end is not null then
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

create or replace function public.assisted_bill_staff_case(p_case_id uuid, p_revision integer, p_request_id uuid,
  p_action text, p_result jsonb default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  c bill_concierge.cases;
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

create or replace function public.assisted_bill_staff_prepare_contact(p_case_id uuid, p_revision integer, p_reference text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  c bill_concierge.cases;
  shift_end timestamptz;
  checked_until timestamptz;
begin
  shift_end := bill_concierge.shift_end_for_request(actor);
  if not bill_concierge.is_enabled() or shift_end is null then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
  end if;
  select * into c from bill_concierge.cases where id = p_case_id and assigned_to = actor and user_id <> actor;
  if not found or c.status <> 'working' or c.assigned_until <= statement_timestamp()
      or not bill_concierge.scope_is_current(c) then
    raise exception 'This assignment is no longer available.' using errcode = '42501';
  end if;
  if c.revision is distinct from p_revision or bill_concierge.reference(c) is distinct from p_reference then
    raise exception 'The request changed. Verify the current assignment.' using errcode = '40001';
  end if;
  checked_until := least(shift_end, c.assigned_until, c.expires_at, statement_timestamp() + interval '5 minutes');
  return jsonb_build_object('case_id',c.id,'revision',c.revision,'kind',c.kind,'provider',c.provider,
    'reference',bill_concierge.reference(c),'checked_until',checked_until);
end;
$$;

create or replace function bill_concierge.owner_view(c bill_concierge.cases)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',c.id,'bill_id',case when c.household_id = (
      select p.household_id from public.profiles p where p.id = c.user_id
    ) then c.bill_id end,
    'provider',c.provider,'reference',bill_concierge.reference(c),'kind',c.kind,'currency',c.currency,
    'baseline_monthly_cents',c.baseline_monthly_cents,'consent_version',c.consent_version,
    'created_at',c.created_at,'expires_at',c.expires_at,'revision',c.revision,
    'status',case when c.status = 'working' and not bill_concierge.assignment_is_current(c) then 'queued' else c.status end,
    'authorized',c.status in ('queued','working','ready') and bill_concierge.scope_is_current(c),
    'service_paused',not bill_concierge.is_enabled(),
    'result',c.result,'resolution',c.resolution,
    'history', (select jsonb_agg(jsonb_build_object('revision',e.revision,'action',e.action,'occurred_at',e.occurred_at)
       order by e.revision) from bill_concierge.events e where e.case_id = c.id));
$$;

-- Keep the older list contract during the client rollout. New intake can locate a
-- request even when the original schedule or provider authorization has changed.
create function public.assisted_bill_intake_state(p_bill_id uuid, p_plan_revision timestamptz, p_kind text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := bill_concierge.identity(); active_id uuid;
begin
  select c.id into active_id from bill_concierge.cases c
    where c.user_id = actor and c.bill_id = p_bill_id and c.status in ('queued','working','ready');
  return jsonb_build_object('open_request_id',active_id,
    'providers',case when active_id is null then public.assisted_bill_options(p_bill_id,p_plan_revision,p_kind)
      else '[]'::jsonb end);
end;
$$;

create function public.assisted_bill_request(p_case_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare actor uuid := bill_concierge.identity();
begin
  return (select bill_concierge.owner_view(c) from bill_concierge.cases c where c.id = p_case_id and c.user_id = actor);
end;
$$;

-- Case data is removed with the rest of the financial database records, before
-- the later Auth deletion. Pending deletion is already a consent/access gate.
create function bill_concierge.finish_owner_cleanup()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from bill_concierge.cases where user_id = new.user_id;
  delete from bill_concierge.staff where user_id = new.user_id;
  return new;
end;
$$;
create trigger bill_concierge_finish_owner_cleanup
  after update of database_completed_at on public.account_deletion_requests
  for each row when (old.database_completed_at is null and new.database_completed_at is not null)
  execute function bill_concierge.finish_owner_cleanup();

delete from bill_concierge.cases c using public.account_deletion_requests d
  where c.user_id = d.user_id and d.database_completed_at is not null;
delete from bill_concierge.staff s using public.account_deletion_requests d
  where s.user_id = d.user_id and d.database_completed_at is not null;

revoke all on function bill_concierge.request_session_id(), bill_concierge.live_shift(bill_concierge.staff),
  bill_concierge.shift_end_for_request(uuid), bill_concierge.finish_owner_cleanup(),
  public.assisted_bill_intake_state(uuid,timestamptz,text), public.assisted_bill_request(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.assisted_bill_intake_state(uuid,timestamptz,text), public.assisted_bill_request(uuid)
  to authenticated;
