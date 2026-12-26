-- Publishing removes the assignment. An interrupted client can confirm only
-- its own exact, still-authorized result without fetching a former case.
create function public.assisted_bill_staff_published(
  p_case_id uuid, p_revision integer, p_request_id uuid, p_action text, p_result jsonb
)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.staff_identity();
  checked_at timestamptz := statement_timestamp();
begin
  if not bill_concierge.is_enabled() or bill_concierge.shift_end_for_request(actor) is null then
    raise exception 'Concierge is paused or your shift ended.' using errcode = '55000';
  end if;
  if p_case_id is null or p_request_id is null or p_revision is null or p_revision < 1
    or p_action is null or p_action not in ('quote', 'cancellation_steps', 'unavailable')
    or p_result is null or jsonb_typeof(p_result) <> 'object' or pg_column_size(p_result) > 1024 then
    return false;
  end if;

  return exists (
    select from bill_concierge.events e
    join bill_concierge.cases c on c.id = e.case_id and c.revision = e.revision
    where e.case_id = p_case_id and e.request_id = p_request_id and e.actor_id = actor
      and e.revision - 1 = p_revision and e.action = p_action and e.details = p_result
      and c.status = 'ready' and c.user_id <> actor
      and c.result = (p_result || jsonb_build_object('type', p_action))
      and bill_concierge.scope_is_current_at(c, checked_at)
  );
end;
$$;

revoke all on function public.assisted_bill_staff_published(uuid,integer,uuid,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.assisted_bill_staff_published(uuid,integer,uuid,text,jsonb) to authenticated;

do $release$
begin
  update mintea_deploy.backend set contract = '20261226102500', revision = null
    where singleton and contract = '20261226101000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
