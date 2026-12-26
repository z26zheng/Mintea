-- Keep literal search for exact fragments and references. For a plain phrase,
-- each word may occur in a different field of this same visible ledger row.
-- The page readers still decide which originals and allocations are visible.
-- Use PostgreSQL 17's built-in Unicode character classes for the fallback
-- even when the database default is C. Keep the original literal collation.
create or replace function public.ledger_matches_literal(p_entry public.transactions, p_search text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select case
    when literal.matches then true
    when char_length(p_search) between 3 and 160 then (
      select case when words.query ~ '^[[:alpha:]]+( [[:alpha:]]+){1,7}$' then
        literal.matches or (
          regexp_split_to_array(lower(normalize(concat_ws(' ', p_entry.description, p_entry.original_description,
            p_entry.notes, merchant.name), NFC) collate pg_catalog.pg_c_utf8), '[^[:alnum:]]+')
            @> string_to_array(words.query, ' ')
        )
        else literal.matches end
      from (select btrim(regexp_replace(lower(normalize(p_search, NFC) collate pg_catalog.pg_c_utf8),
        '[[:space:]]+', ' ', 'g')) as query) words
    )
    else literal.matches end
  from (values (lower(p_entry.description), lower(p_entry.original_description), lower(p_entry.notes)))
    entry(description, original_description, notes)
  left join public.merchants merchant on merchant.id = p_entry.merchant_id and merchant.household_id = p_entry.household_id
  cross join lateral (
    select strpos(entry.description, p_search) > 0
      or strpos(entry.original_description, p_search) > 0
      or strpos(entry.notes, p_search) > 0
      or coalesce(strpos(lower(merchant.name), p_search) > 0, false) as matches
  ) literal;
$$;

do $release$
begin
  update mintea_deploy.backend set contract = '20261225060000', revision = null
    where singleton and contract = '20261224120000';
  if not found then
    raise exception 'Could not verify the previous Mintea backend contract';
  end if;
end
$release$;
notify pgrst, 'reload schema';
