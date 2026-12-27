-- A single word or punctuated reference should use the same Unicode form
-- as a multiword search. Keep every literal match inside one visible field.
create or replace function public.ledger_matches_literal(p_entry public.transactions, p_search text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select case
    when strpos(entry.description, criteria.needle) > 0
      or strpos(entry.original_description, criteria.needle) > 0
      or strpos(entry.notes, criteria.needle) > 0
      or strpos(entry.merchant_name, criteria.needle) > 0 then true
    when char_length(p_search) between 3 and 160 then (
      select case when words.query ~ '^[[:alpha:]]+( [[:alpha:]]+){1,7}$' then
        regexp_split_to_array(concat_ws(' ', entry.description, entry.original_description,
          entry.notes, entry.merchant_name) collate pg_catalog.pg_c_utf8, '[^[:alnum:]]+')
          @> string_to_array(words.query, ' ')
        else false end
      from (select btrim(regexp_replace(criteria.needle, '[[:space:]]+', ' ', 'g')) as query) words
    )
    else false end
  from (values (lower(normalize(p_search, NFC) collate pg_catalog.pg_c_utf8))) criteria(needle)
  left join public.merchants merchant
    on merchant.id = p_entry.merchant_id and merchant.household_id = p_entry.household_id
  cross join lateral (
    select lower(normalize(p_entry.description, NFC) collate pg_catalog.pg_c_utf8) as description,
      lower(normalize(p_entry.original_description, NFC) collate pg_catalog.pg_c_utf8) as original_description,
      lower(normalize(p_entry.notes, NFC) collate pg_catalog.pg_c_utf8) as notes,
      lower(normalize(merchant.name, NFC) collate pg_catalog.pg_c_utf8) as merchant_name
  ) entry;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225180000', revision = null
    where singleton and contract = '20261225171000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
