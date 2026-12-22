-- ECB euro foreign exchange reference rates, published for information only.
-- https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html
-- https://www.ecb.europa.eu/home/disclaimer/html/index.en.html
create function public.valid_ecb_reference_rates(p_rates json)
returns boolean
language sql immutable
set search_path = ''
as $$
  select case when json_typeof(p_rates) = 'object' then (
    -- The current published ECB basket. A missing, duplicate or new currency
    -- requires review before we accept the publication as complete.
    select coalesce(array_agg(quote.currency order by quote.currency collate "C") = array[
      'AUD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'GBP', 'HKD', 'HUF',
      'IDR', 'ILS', 'INR', 'ISK', 'JPY', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD',
      'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'USD', 'ZAR'
    ] and bool_and(json_typeof(quote.rate) = 'string'
      and quote.rate #>> '{}' ~ '^[0-9]{1,12}(\.[0-9]{1,16})?$'
      and quote.rate #>> '{}' ~ '[1-9]'), false)
    from json_each(p_rates) quote(currency, rate)
  ) else false end;
$$;

create table public.ecb_reference_rate_sets (
  published_on date primary key check (isfinite(published_on) and published_on >= date '1999-01-04'
    and extract(isodow from published_on) between 1 and 5),
  rates jsonb not null check (public.valid_ecb_reference_rates(rates::json))
);

alter table public.ecb_reference_rate_sets enable row level security;
revoke all on public.ecb_reference_rate_sets from public, anon, authenticated;

-- Called via a direct database connection by the migration administrator.
-- Retain JSON until validation so duplicate keys cannot be silently collapsed.
create function public.import_ecb_reference_rates(p_publications json)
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
      where existing.published_on = publication_date and existing.rates = publication_rates) then
      raise exception 'ECB publication % differs from the stored rates.', publication_date using errcode = '23505';
    end if;
  end loop;
  return inserted;
end;
$$;

create function public.read_reference_rates(p_as_of date)
returns table (published_on date, source text, base_currency text, rates jsonb)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not coalesce(public.financial_mfa_authorized(), false) or not exists (
    select 1 from public.profiles profile
    join public.household_members member on member.user_id = profile.id and member.household_id = profile.household_id
    where profile.id = (select auth.uid())
  ) then
    raise exception 'Your current household access could not be verified.' using errcode = '42501';
  end if;
  if p_as_of is null or not isfinite(p_as_of) then
    raise exception 'Choose a valid date for reference rates.' using errcode = '22023';
  end if;

  return query
    select publication.published_on, 'ecb'::text, 'EUR'::text, publication.rates || '{"EUR":"1"}'::jsonb
    from public.ecb_reference_rate_sets publication
    where publication.published_on <= least(p_as_of, (statement_timestamp() at time zone 'Europe/Berlin')::date)
    order by publication.published_on desc limit 1;
end;
$$;

revoke all on function public.valid_ecb_reference_rates(json), public.import_ecb_reference_rates(json),
  public.read_reference_rates(date) from public, anon, authenticated;
grant execute on function public.read_reference_rates(date) to authenticated;

do $$
begin
  if to_regrole('service_role') is not null then
    revoke all on public.ecb_reference_rate_sets from service_role;
    revoke all on function public.valid_ecb_reference_rates(json), public.import_ecb_reference_rates(json),
      public.read_reference_rates(date) from service_role;
  end if;
end;
$$;
