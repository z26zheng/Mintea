-- Record the date on the provider's confirmation in the owner's chosen calendar.
-- Quote publication and expiration still refer to UTC instants.
create function public.assisted_bill_resolve_local(
  p_case_id uuid, p_revision integer, p_request_id uuid, p_action text, p_confirmation_date date, p_time_zone text
)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := bill_concierge.identity();
  checked_at timestamptz := statement_timestamp();
  details jsonb := case when p_confirmation_date is not null then jsonb_build_object('date',p_confirmation_date) end;
  c bill_concierge.cases;
  current_day date;
  published_at timestamptz;
  expiration_day date;
  expires_at_utc timestamptz;
begin
  if p_revision is null or p_request_id is null or p_action is null
      or p_action not in ('withdrawn','closed_without_change','confirmed_cancelled','confirmed_offer') then
    raise exception 'Choose a request outcome.' using errcode = '22023';
  end if;
  if not public.is_valid_reporting_timezone(p_time_zone) then
    raise exception 'Choose a valid reporting time zone.' using errcode = '22023';
  end if;

  select * into c from bill_concierge.cases where id = p_case_id and user_id = actor for update;
  if not found then raise exception 'Request unavailable.' using errcode = '42501'; end if;
  -- The date is the receipt. A valid zone can change between exact retries.
  if bill_concierge.replayed(c, actor, p_request_id, p_action, details) then return c.id; end if;
  if (c.revision <> p_revision and p_action <> 'withdrawn') or c.status not in ('queued','working','ready') then
    raise exception 'This request changed. Review the latest status.' using errcode = '40001';
  end if;

  current_day := (checked_at at time zone p_time_zone)::date;
  if p_action = 'confirmed_offer' and jsonb_typeof(c.result) = 'object' and c.result->>'type' = 'quote' then
    select min(e.occurred_at) into published_at from bill_concierge.events e
    where e.case_id = c.id and e.action = 'quote'
    having count(*) = 1 and bool_and(e.revision = c.revision and e.details = (c.result - 'type'));

    if (c.result->>'expires_on') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      begin
        expiration_day := (c.result->>'expires_on')::date;
      exception when invalid_datetime_format or datetime_field_overflow then
        expiration_day := null;
      end;
    end if;
    expires_at_utc := ((expiration_day + 1)::timestamp at time zone 'UTC') - interval '1 microsecond';
  end if;

  if not coalesce(case p_action
    when 'confirmed_cancelled' then c.kind = 'cancel'
      and p_confirmation_date between date '1900-01-01' and current_day + 730
    when 'confirmed_offer' then c.kind = 'negotiate' and c.result->>'type' = 'quote'
      and isfinite(published_at) and published_at between c.created_at and least(checked_at, expires_at_utc)
      and p_confirmation_date between (published_at at time zone p_time_zone)::date
        and least(current_day, (expires_at_utc at time zone p_time_zone)::date)
      and expires_at_utc is not null
    else p_confirmation_date is null
  end, false) then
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

revoke all on function public.assisted_bill_resolve_local(uuid,integer,uuid,text,date,text)
  from public, anon, authenticated, service_role;
grant execute on function public.assisted_bill_resolve_local(uuid,integer,uuid,text,date,text)
  to authenticated;

create or replace function public.assisted_bill_resolve(p_case_id uuid, p_revision integer, p_request_id uuid,
  p_action text, p_confirmation_date date default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
begin
  return public.assisted_bill_resolve_local(p_case_id, p_revision, p_request_id, p_action, p_confirmation_date, 'UTC');
end;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225213500', revision = null
    where singleton and contract = '20261225180000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
