-- An out-of-date desk must not end a shift that moved to another Auth session.
create or replace function public.assisted_bill_staff_shift(p_on_duty boolean)
returns timestamptz language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  request_session uuid := bill_concierge.request_session_id();
  current_shift bill_concierge.staff;
  shift_end timestamptz;
begin
  if p_on_duty is null then raise exception 'Choose whether you are on duty.' using errcode = '22023'; end if;
  select * into current_shift from bill_concierge.staff where user_id = actor and enabled for update;
  if not found then raise exception 'Staff access is unavailable.' using errcode = '42501'; end if;

  if not p_on_duty and current_shift.shift_session_id is distinct from request_session then
    if bill_concierge.live_shift(current_shift) then
      raise exception 'The active shift belongs to another sign-in.' using errcode = '40001';
    end if;
    return null;
  end if;

  update bill_concierge.staff set
    available_until = case when p_on_duty then statement_timestamp() + interval '4 hours' end,
    shift_session_id = case when p_on_duty then request_session end
    where user_id = actor returning available_until into shift_end;
  return shift_end;
end;
$$;

-- Use publication time for owner history even if a case write waited on a lock.
alter table bill_concierge.events alter column occurred_at set default clock_timestamp();

-- Evidence is the current assignee's recorded provider contact after the latest claim.
-- Earlier contacts remain visible in owner history without satisfying a later assignment.
create function bill_concierge.assignment_contact_recorded(c bill_concierge.cases)
returns boolean language sql stable set search_path = '' as $$
  with latest_claim as (
    select e.actor_id, e.revision from bill_concierge.events e
    where e.case_id = c.id and e.action = 'claim' and e.revision <= c.revision
    order by e.revision desc limit 1
  )
  select exists (
    select from latest_claim claim join bill_concierge.events contact on contact.case_id = c.id
    where claim.actor_id = c.assigned_to and contact.actor_id = claim.actor_id
      and contact.action = 'provider_contacted' and contact.revision > claim.revision
      and contact.revision <= c.revision
  );
$$;

revoke all on function bill_concierge.assignment_contact_recorded(bill_concierge.cases)
  from public, anon, authenticated, service_role;

create or replace function bill_concierge.staff_view(c bill_concierge.cases)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',c.id,'revision',c.revision,'kind',c.kind,'provider',c.provider,
    'reference',bill_concierge.reference(c),'created_at',c.created_at,'expires_at',c.expires_at,'status',c.status,
    'currency',c.currency,'assigned_until',c.assigned_until,
    'contacted',bill_concierge.assignment_contact_recorded(c));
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
  if not found or not bill_concierge.scope_is_current(c) then
    raise exception 'Request unavailable.' using errcode = '42501';
  end if;
  -- Waiting for the owner or provider must not extend a shift or consent.
  checked_at := clock_timestamp();
  if coalesce(bill_concierge.shift_end_for_request(actor) > checked_at, false) is false then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
  end if;
  if c.expires_at <= checked_at then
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
        and owned.status = 'working' and owned.assigned_until > checked_at
        and bill_concierge.scope_is_current(owned)) >= 12 then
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261225170000', revision = null
    where singleton and contract = '20261225165000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
