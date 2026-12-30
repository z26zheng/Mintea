-- Block new or changed statement text before it can enter the ledger.
-- The import receipts keep request digests and line metadata.
create schema mintea_statement_guard;
revoke all on schema mintea_statement_guard from public, anon, authenticated, service_role;

-- PostgreSQL can fold this immutable, input-free expression when planning
-- the call. Do not rebuild or sort a Unicode table for each accented label.
-- Unicode 17 decimal zeroes, excluding ASCII, as in paymentCardNumber.mjs.
create function mintea_statement_guard.decimal_alphabet()
returns text
language sql immutable parallel safe
set search_path = ''
as $$
  select string_agg(chr(z + d), '' order by z, d)
    from unnest(array[
      1632, 1776, 1984, 2406, 2534, 2662, 2790, 2918, 3046, 3174, 3302,
      3430, 3558, 3664, 3792, 3872, 4160, 4240, 6112, 6160, 6470, 6608,
      6784, 6800, 6992, 7088, 7232, 7248, 42528, 43216, 43264, 43472, 43504,
      43600, 44016, 65296, 66720, 68912, 68928, 69734, 69872, 69942, 70096, 70384,
      70736, 70864, 71248, 71360, 71376, 71386, 71472, 71904, 72016, 72688, 72784,
      73040, 73120, 73184, 73552, 90416, 92768, 92864, 93008, 93552, 118000, 120782,
      120792, 120802, 120812, 120822, 123200, 123632, 124144, 124401, 125264, 130032
    ]) as zeros(z) cross join generate_series(0, 9) as digits(d);
$$;

-- Same formatting separators and group boundaries as paymentCardNumber.mjs.
-- No locale, issuer lookup or stored samples.
create function mintea_statement_guard.contains_card(p_text text)
returns boolean
language plpgsql immutable parallel safe
set search_path = ''
as $$
declare
  normalized text := p_text;
  digit_map text;
  size integer := char_length(p_text);
  separators text;
  segment text[];
  token text[];
  pair text[];
  date_label constant text := '^(?:(?:19|20)[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[1-9]|1[0-2])/(?:0[1-9]|[12][0-9]|3[01])/(?:19|20)[0-9]{2}|(?:0[1-9]|[12][0-9]|3[01])/(?:0[1-9]|1[0-2])/(?:19|20)[0-9]{2})$';
  short_label constant text := '^[0-9]{1,4}(?:[.][0-9]{2})?$';
  window_digits text := '';
  starts integer := 0;
  quartets integer := 0;
  possible_twelve boolean := false;
  digit integer;
  total integer;
  len integer;
  repeated boolean;
begin
  if p_text is null or size < 12 then return false; end if;
  if octet_length(p_text) <> size then
    -- Each non-ASCII character consumes at least one extra UTF-8 byte.
    -- Often even counting all of those bytes leaves too few possible digits.
    if octet_length(p_text) - size + regexp_count(p_text collate "C", '[0-9]') < 12 then return false; end if;
    digit_map := mintea_statement_guard.decimal_alphabet();
    separators := U&'\0085\00a0\00ad\061c\1680\180e\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\200b\200c\200d\200e\200f\2010\2011\2012\2013\2014\2015\2028\2029\202a\202b\202c\202d\202e\202f\205f\2060\2066\2067\2068\2069\2212\3000\fe63\feff\ff0d\ff0e\ff0f\058a\05be\1400\1806\2e17\2e1a\2e3a\2e3b\2e40\2e5d\301c\3030\30a0\fe31\fe32\fe58\+010d6e\+010ead';
    normalized := translate(p_text, digit_map || separators,
      repeat('0123456789', char_length(digit_map) / 10) || repeat(' ', char_length(separators)));
  end if;
  if normalized collate "C" !~ '[0-9]' then return false; end if;
  -- Check numeric runs separately. An unrelated order ID elsewhere
  -- does not change how a date paired with a short suffix is interpreted.
  for segment in select regexp_matches(normalized collate "C", '[0-9][0-9[:space:]./-]*', 'g') loop
    if char_length(segment[1]) < 12 then continue; end if;
    if segment[1] collate "C" ~ '[-/]' then
      pair := regexp_match(segment[1] collate "C", '^([0-9][0-9./-]*)[ \t]+([0-9](?:[0-9./-]*[0-9])?)[^0-9]*$');
      if pair is not null and (
        (pair[1] collate "C" ~ date_label and (pair[2] collate "C" ~ date_label or pair[2] collate "C" ~ short_label))
        or (pair[1] collate "C" ~ short_label and pair[2] collate "C" ~ date_label)
      ) then continue; end if;
    end if;
    -- Each bit marks a whole digit group's start counting from the right.
    -- Never look inside a longer uninterrupted reference. The rolling suffix
    -- still recognizes a grouped number beside a date or a store number.
    starts := 0;
    quartets := 0;
    window_digits := '';
    possible_twelve := false;
    for token in select regexp_matches(segment[1] collate "C", '[0-9]+', 'g') loop
      len := char_length(token[1]);
      -- Do not treat either three-group substring of a four-by-four
      -- reference as an independent twelve-digit number.
      if possible_twelve and len <> 4 then return true; end if;
      possible_twelve := false;
      quartets := case when len = 4 then quartets + 1 else 0 end;
      if len <= 19 then
        window_digits := right(window_digits || token[1], 19);
        starts := ((starts << len) | (1 << (len - 1))) & 524287;
        if char_length(window_digits) >= 12 then
          total := 0;
          repeated := true;
          for i in 1..char_length(window_digits) loop
            digit := ascii(substr(window_digits, char_length(window_digits) - i + 1, 1)) - 48;
            if digit <> ascii(right(window_digits, 1)) - 48 then repeated := false; end if;
            if i % 2 = 0 then
              digit := digit * 2;
              if digit > 9 then digit := digit - 9; end if;
            end if;
            total := total + digit;
            if i >= 12 and not repeated and (starts & (1 << (i - 1))) <> 0 and total % 10 = 0 then
              if i <> 12 or quartets < 3 then return true; end if;
              possible_twelve := quartets = 3;
            end if;
          end loop;
        end if;
      else
        window_digits := '';
        starts := 0;
      end if;
    end loop;
    if possible_twelve then return true; end if;
  end loop;
  return false;
end;
$$;

create function mintea_statement_guard.check_transaction_text()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  previous_description text;
  previous_original_description text;
  previous_notes text;
begin
  -- Only a bank import without either usable label needs a display name.
  -- Leave the original null so no saved rule can match a common placeholder.
  if tg_op = 'INSERT' and new.plaid_transaction_id is not null and new.description is null
      and new.original_description is null then
    new.description := 'Bank description withheld';
  end if;
  -- Unchanged fields on older rows stay untouched, including on restore,
  -- category edits and corrections that replace only one text field.
  if tg_op = 'UPDATE' then
    previous_description := old.description;
    previous_original_description := old.original_description;
    previous_notes := old.notes;
  end if;

  if (new.description is distinct from previous_description
      and mintea_statement_guard.contains_card(new.description))
    or (new.original_description is distinct from previous_original_description
      and mintea_statement_guard.contains_card(new.original_description))
    or (new.notes is distinct from previous_notes
      and mintea_statement_guard.contains_card(new.notes)) then
    raise exception 'Remove any full payment card numbers before saving.' using errcode = '22023';
  end if;
  return new;
end
$$;

-- Older apps also save labels separately from a reviewed import. Check
-- the actual text, not IDs, dates, monetary amounts or opaque request keys.
-- OLD has null fields on INSERT. A rename can fix one legacy field at a time.
create function mintea_statement_guard.check_ledger_label()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  blocked boolean := false;
begin
  if tg_table_name = 'plaid_items' then
    blocked := new.institution_name is distinct from old.institution_name
      and mintea_statement_guard.contains_card(new.institution_name);
  else
    blocked := new.name is distinct from old.name and mintea_statement_guard.contains_card(new.name);
  end if;
  if tg_table_name = 'accounts' then
    blocked := blocked
      or (new.official_name is distinct from old.official_name and mintea_statement_guard.contains_card(new.official_name))
      or (new.mask is distinct from old.mask and mintea_statement_guard.contains_card(new.mask))
      or (new.subtype is distinct from old.subtype and mintea_statement_guard.contains_card(new.subtype));
  elsif tg_table_name = 'merchants' then
    blocked := blocked or (new.logo_url is distinct from old.logo_url and mintea_statement_guard.contains_card(new.logo_url));
  elsif tg_table_name = 'transaction_rules' then
    blocked := blocked or (new.match_description is distinct from old.match_description
      and mintea_statement_guard.contains_card(new.match_description));
  elsif tg_table_name = 'activity_saved_searches' then
    blocked := blocked or (new.settings->>'query' is distinct from old.settings->>'query'
      and mintea_statement_guard.contains_card(new.settings->>'query'));
  end if;
  if blocked then
    raise exception 'Remove any full payment card numbers before saving.' using errcode = '22023';
  end if;
  return new;
end
$$;

revoke all on function mintea_statement_guard.decimal_alphabet(), mintea_statement_guard.contains_card(text),
    mintea_statement_guard.check_transaction_text(), mintea_statement_guard.check_ledger_label()
  from public, anon, authenticated, service_role;

create trigger transactions_guard_statement_card_numbers
  before insert or update of description, original_description, notes on public.transactions
  for each row execute function mintea_statement_guard.check_transaction_text();

create trigger accounts_guard_statement_card_numbers
  before insert or update of name, official_name, mask, subtype on public.accounts
  for each row execute function mintea_statement_guard.check_ledger_label();
create trigger plaid_items_guard_statement_card_numbers
  before insert or update of institution_name on public.plaid_items
  for each row execute function mintea_statement_guard.check_ledger_label();
create trigger merchants_guard_statement_card_numbers
  before insert or update of name, logo_url on public.merchants
  for each row execute function mintea_statement_guard.check_ledger_label();
create trigger category_groups_guard_statement_card_numbers
  before insert or update of name on public.category_groups
  for each row execute function mintea_statement_guard.check_ledger_label();
create trigger categories_guard_statement_card_numbers
  before insert or update of name on public.categories
  for each row execute function mintea_statement_guard.check_ledger_label();
create trigger tags_guard_statement_card_numbers
  before insert or update of name on public.tags
  for each row execute function mintea_statement_guard.check_ledger_label();
create trigger transaction_rules_guard_statement_card_numbers
  before insert or update of name, match_description on public.transaction_rules
  for each row execute function mintea_statement_guard.check_ledger_label();
create trigger activity_saved_searches_guard_statement_card_numbers
  before insert or update of name, settings on public.activity_saved_searches
  for each row execute function mintea_statement_guard.check_ledger_label();

do $release$
begin
  update mintea_deploy.backend set contract = '20261230020000', revision = null
    where singleton and contract = '20261229012000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;

notify pgrst, 'reload schema';
