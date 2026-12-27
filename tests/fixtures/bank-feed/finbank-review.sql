-- This extension of pilot.sql is installed only in the disposable FinBank test.
create function public.stage_finbank_review_pilot(
  p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid,
  p_source jsonb, p_finbank_source jsonb, p_start_date date, p_through_date date, p_postings jsonb, p_selected integer[]
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  utc_today date := (clock_timestamp() at time zone 'UTC')::date;
  source mintea_bank_pilot.connections%rowtype;
  observed jsonb;
  selected jsonb;
begin
  if p_start_date is null or p_through_date is null or not isfinite(p_start_date) or not isfinite(p_through_date)
    or p_start_date < date '2000-01-01' or p_through_date - p_start_date not between 0 and 30 or p_through_date >= utc_today
    or jsonb_typeof(p_source) is distinct from 'object' or octet_length(p_source::text) > 65536
    or jsonb_typeof(p_finbank_source) is distinct from 'object' or octet_length(p_finbank_source::text) > 1024 then
    raise exception 'Provide a bounded observed FinBank batch.' using errcode = '22023';
  end if;

  source := mintea_bank_pilot.lock_source(p_owner, p_household, p_session, p_aal, p_connection);
  observed := mintea_bank_pilot.source_snapshot(source);
  if observed is distinct from p_source or source.finbank_source is distinct from p_finbank_source then
    raise exception 'The FinBank source or destination changed.' using errcode = '40001';
  end if;

  p_postings := mintea_bank_pilot.normalize_postings(p_postings, 'USD', true);
  if exists (select 1 from jsonb_array_elements(p_postings) item
    where item->>'id' !~ '^[1-9][0-9]{0,15}$'
      or (item->>'date')::date not between date '1900-01-01' and utc_today
      or coalesce((item->>'transactionDate')::date, (item->>'date')::date) not between p_start_date and p_through_date
  ) then raise exception 'A posting is outside the FinBank observation.' using errcode = '22023'; end if;

  if p_selected is null or cardinality(p_selected) not between 1 and jsonb_array_length(p_postings)
    or cardinality(p_selected) <> (select count(distinct position) from unnest(p_selected) choice(position))
    or exists (select 1 from unnest(p_selected) choice(position) where position not between 1 and jsonb_array_length(p_postings)) then
    raise exception 'Choose specific observed FinBank rows.' using errcode = '22023';
  end if;
  select jsonb_agg(item order by position) into selected
  from jsonb_array_elements(p_postings) with ordinality posting(item, position)
  where position = any(p_selected);

  return mintea_bank_pilot.stage_review(source, p_session, observed, null, p_start_date, p_through_date, selected)
    || jsonb_build_object('coverage', 'observed');
end;
$$;

revoke all on function public.stage_finbank_review_pilot(uuid, uuid, uuid, text, uuid, jsonb, jsonb, date, date, jsonb, integer[])
  from public, anon, authenticated, service_role;
grant execute on function public.stage_finbank_review_pilot(uuid, uuid, uuid, text, uuid, jsonb, jsonb, date, date, jsonb, integer[])
  to service_role;
