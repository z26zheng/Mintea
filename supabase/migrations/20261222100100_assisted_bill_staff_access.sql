-- Settings can check staff access without downloading anything from the desk.
create function public.assisted_bill_staff_access()
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  perform bill_concierge.staff_identity();
  return true;
exception when insufficient_privilege then
  return false;
end;
$$;

-- Check an exact assignment and provider-facing reference before a human handoff.
create function public.assisted_bill_staff_prepare_contact(p_case_id uuid, p_revision integer, p_reference text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  c bill_concierge.cases;
  shift_end timestamptz;
  checked_until timestamptz;
begin
  select s.available_until into shift_end from bill_concierge.staff s where s.user_id = actor and s.enabled;
  if not bill_concierge.is_enabled() or shift_end is null or shift_end <= statement_timestamp() then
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

revoke all on function public.assisted_bill_staff_access(), public.assisted_bill_staff_prepare_contact(uuid,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function public.assisted_bill_staff_access(), public.assisted_bill_staff_prepare_contact(uuid,integer,text)
  to authenticated;

-- Desk contact status describes the current assignment. Earlier contacts stay in case history.
create or replace function bill_concierge.staff_view(c bill_concierge.cases)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',c.id,'revision',c.revision,'kind',c.kind,'provider',c.provider,
    'reference',bill_concierge.reference(c),'created_at',c.created_at,'expires_at',c.expires_at,'status',c.status,
    'currency',c.currency,'assigned_until',c.assigned_until,
    'contacted',exists (select from bill_concierge.events e where e.case_id = c.id and e.action = 'provider_contacted'
      and e.revision > (select max(claim.revision) from bill_concierge.events claim where claim.case_id = c.id and claim.action = 'claim')));
$$;
