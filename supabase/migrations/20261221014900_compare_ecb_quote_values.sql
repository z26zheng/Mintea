-- The daily and 90-day ECB feeds may publish different trailing zeros for
-- the same quote. Retain the first text received, compare exact decimals on
-- replay and continue to reject any changed quote. Keep the original grants.
create or replace function public.import_ecb_reference_rates(p_publications json)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  publication json;
  publication_date date;
  publication_rates jsonb;
  seen_dates date[] := '{}';
  inserted integer := 0;
begin
  if json_typeof(p_publications) is distinct from 'array' then
    raise exception 'Expected a list of ECB publications.' using errcode = '22023';
  end if;
  if json_array_length(p_publications) not between 1 and 90 then
    raise exception 'Expected 1 to 90 ECB publications.' using errcode = '22023';
  end if;

  -- A consistent write order avoids deadlocks between simultaneous backfills.
  for publication in select value from json_array_elements(p_publications) order by value ->> 'published_on' loop
    if json_typeof(publication) is distinct from 'object' then
      raise exception 'Invalid ECB publication.' using errcode = '22023';
    end if;
    if (select array_agg(key order by key collate "C") from json_object_keys(publication) key)
        is distinct from array['published_on', 'rates']
      or json_typeof(publication -> 'published_on') is distinct from 'string'
      or publication ->> 'published_on' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or not public.valid_ecb_reference_rates(publication -> 'rates') then
      raise exception 'Invalid or incomplete ECB publication.' using errcode = '22023';
    end if;
    publication_date := (publication ->> 'published_on')::date;
    if publication_date > (statement_timestamp() at time zone 'Europe/Berlin')::date
      or publication_date = any(seen_dates) then
      raise exception 'Unexpected or duplicate ECB publication date.' using errcode = '22023';
    end if;
    seen_dates := array_append(seen_dates, publication_date);
    publication_rates := (publication -> 'rates')::jsonb;

    insert into public.ecb_reference_rate_sets (published_on, rates)
    values (publication_date, publication_rates)
    on conflict (published_on) do nothing;
    if found then
      inserted := inserted + 1;
    elsif not exists (select 1 from public.ecb_reference_rate_sets existing
      where existing.published_on = publication_date
        and not exists (
          select 1 from jsonb_each_text(existing.rates) saved(currency, rate)
          full join jsonb_each_text(publication_rates) incoming(currency, rate) using (currency)
          where saved.rate::numeric is distinct from incoming.rate::numeric
        )) then
      raise exception 'ECB publication % differs from the stored rates.', publication_date using errcode = '23505';
    end if;
  end loop;
  return inserted;
end;
$$;
