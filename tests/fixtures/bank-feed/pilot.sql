-- The fixture feed has no enrollment endpoint, provider credentials or production mode.
create schema mintea_bank_pilot;
revoke all on schema mintea_bank_pilot from public, anon, authenticated, service_role;

create table mintea_bank_pilot.connections (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider = 'fixture'),
  environment text not null check (environment = 'sandbox'),
  owner_id uuid not null,
  household_id uuid not null,
  membership_token uuid not null,
  account_id uuid not null unique references public.accounts(id) on delete cascade,
  external_account_id text not null check (external_account_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  consent_expires_at timestamptz not null check (isfinite(consent_expires_at)),
  revoked_at timestamptz,
  revision uuid not null default gen_random_uuid(),
  checkpoint text check (checkpoint ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  -- A manually provisioned FinBank binding can only produce observed reviews.
  finbank_source jsonb check (finbank_source is null or (
    checkpoint is null and currency = 'USD' and jsonb_typeof(finbank_source) = 'object'
    and finbank_source ?& array['provider', 'environment', 'ownerId', 'connectionId', 'accountId', 'institutionId', 'currency']
    and finbank_source = jsonb_build_object('provider', 'finicity', 'environment', 'sandbox', 'currency', 'USD',
      'ownerId', finbank_source->>'ownerId', 'connectionId', finbank_source->>'connectionId',
      'institutionId', finbank_source->>'institutionId', 'accountId', external_account_id)
    and external_account_id ~ '^[1-9][0-9]{0,15}$'
    and (finbank_source->>'ownerId' ~ '^[1-9][0-9]{0,15}$') is true
    and (finbank_source->>'connectionId' ~ '^[1-9][0-9]{0,15}$') is true
    and (finbank_source->>'institutionId' ~ '^[1-9][0-9]{0,15}$') is true
  )),
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade,
  unique (owner_id, household_id, provider, environment, external_account_id)
);

create table mintea_bank_pilot.batches (
  connection_id uuid not null references mintea_bank_pilot.connections(id) on delete cascade,
  id uuid not null,
  next_checkpoint text,
  session_id uuid not null,
  inserted integer not null check (inserted >= 0),
  primary key (connection_id, id),
  unique (connection_id, next_checkpoint)
);

create table mintea_bank_pilot.reviews (
  connection_id uuid primary key references mintea_bank_pilot.connections(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  session_id uuid not null,
  source_snapshot jsonb not null,
  start_date date not null,
  through_date date not null,
  next_checkpoint text,
  expires_at timestamptz not null,
  postings jsonb not null,
  new_ids text[] not null
);

create table mintea_bank_pilot.postings (
  connection_id uuid not null references mintea_bank_pilot.connections(id) on delete cascade,
  external_id text not null,
  transaction_id uuid unique references public.transactions(id) on delete set null,
  proof bytea not null,
  primary key (connection_id, external_id)
);

alter table mintea_bank_pilot.connections enable row level security;
alter table mintea_bank_pilot.batches enable row level security;
alter table mintea_bank_pilot.reviews enable row level security;
alter table mintea_bank_pilot.postings enable row level security;
revoke all on all tables in schema mintea_bank_pilot from public, anon, authenticated, service_role;

create function mintea_bank_pilot.revise_connection() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (old.finbank_source is not null or new.finbank_source is not null)
    and (old.finbank_source, old.account_id, old.owner_id, old.household_id)
      is distinct from (new.finbank_source, new.account_id, new.owner_id, new.household_id) then
    raise exception 'A FinBank source binding cannot be reassigned.' using errcode = '22023';
  end if;
  new.revision := gen_random_uuid();
  delete from mintea_bank_pilot.reviews where connection_id = old.id;
  return new;
end;
$$;

create trigger revise_bank_pilot_connection before update on mintea_bank_pilot.connections
  for each row when (old is distinct from new) execute function mintea_bank_pilot.revise_connection();

-- Account recovery or movement back to an earlier household cannot revive a grant.
create function mintea_bank_pilot.retire_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update mintea_bank_pilot.connections set revoked_at = clock_timestamp()
  where account_id = old.id and revoked_at is null;
  return new;
end;
$$;

create trigger retire_bank_pilot_account after update on public.accounts
  for each row when ((old.household_id, old.owner_user_id, old.visibility, old.currency, old.type, old.is_asset, old.is_manual,
    old.is_hidden, old.deleted_at, old.merged_into_account_id, old.merged_at, old.plaid_item_id, old.plaid_account_id)
    is distinct from (new.household_id, new.owner_user_id, new.visibility, new.currency, new.type, new.is_asset, new.is_manual,
    new.is_hidden, new.deleted_at, new.merged_into_account_id, new.merged_at, new.plaid_item_id, new.plaid_account_id))
  execute function mintea_bank_pilot.retire_account();

create function mintea_bank_pilot.retire_household() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update mintea_bank_pilot.connections set revoked_at = clock_timestamp()
  where owner_id = old.id and household_id = old.household_id and revoked_at is null;
  return new;
end;
$$;

create trigger retire_bank_pilot_household after update of household_id on public.profiles
  for each row when (old.household_id is distinct from new.household_id)
  execute function mintea_bank_pilot.retire_household();

create function mintea_bank_pilot.retire_environment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update mintea_bank_pilot.connections set revoked_at = clock_timestamp()
  where household_id = old.id and revoked_at is null;
  return new;
end;
$$;

create trigger retire_bank_pilot_environment after update of plaid_environment on public.households
  for each row when (old.plaid_environment is distinct from new.plaid_environment)
  execute function mintea_bank_pilot.retire_environment();

-- Only a trusted caller can supply the verified bearer claims. Lock the
-- active membership before an account or connection lock, including on revoke.
create function mintea_bank_pilot.require_reader(
  p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_sync boolean, p_lock boolean default true
)
returns uuid language plpgsql set search_path = '' as $$
declare viewer public.household_members%rowtype;
begin
  if p_lock then
    perform 1 from public.profiles profile
    join public.household_members member on member.household_id = profile.household_id and member.user_id = profile.id
    join public.households household on household.id = profile.household_id
    where profile.id = p_owner and profile.household_id = p_household for share of profile, member, household;
    perform 1 from auth.sessions session where session.id = p_session and session.user_id = p_owner for share;
  end if;
  select member.* into viewer from public.profiles profile
  join public.household_members member on member.household_id = profile.household_id and member.user_id = profile.id
  join public.households household on household.id = profile.household_id
  where profile.id = p_owner and profile.household_id = p_household
    and (not p_sync or household.plaid_environment = 'sandbox');
  if not found or (p_sync and viewer.role not in ('owner', 'member')) or p_aal is null or p_aal not in ('aal1', 'aal2')
    or public.financial_mfa_authorized_for_session(p_owner, p_session, p_aal) is not true
    or exists (select 1 from public.account_deletion_requests request where request.user_id = p_owner
      or (request.household_id = p_household and request.outcome = 'household-deleted' and request.database_completed_at is null)) then
    raise exception 'Verify the fixture feed owner.' using errcode = '42501';
  end if;
  perform 1 from auth.sessions session where session.id = p_session and session.user_id = p_owner
    and coalesce((to_jsonb(session)->>'not_after')::timestamptz > clock_timestamp(), true)
    and (p_aal <> 'aal2' or session.aal::text = 'aal2');
  if not found then raise exception 'Verify the fixture feed owner.' using errcode = '42501'; end if;
  return viewer.membership_token;
end;
$$;

create function mintea_bank_pilot.lock_source(p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid)
returns mintea_bank_pilot.connections language plpgsql set search_path = '' as $$
declare
  membership uuid := mintea_bank_pilot.require_reader(p_owner, p_household, p_session, p_aal, true);
  source mintea_bank_pilot.connections%rowtype;
  destination public.accounts%rowtype;
begin
  select * into source from mintea_bank_pilot.connections where id = p_connection
    and household_id = p_household and owner_id = p_owner and membership_token = membership;
  if not found then raise exception 'Verify the fixture feed owner.' using errcode = '42501'; end if;

  -- Serialize the possible-overlap check with ledger inserts and account
  -- edits on this owner's bank and card accounts in the same currency.
  perform 1 from public.accounts account where account.owner_user_id = p_owner and account.household_id = p_household
    and (account.id = source.account_id or (account.currency::text = source.currency and account.type in ('depository', 'credit')))
    order by account.id for update;
  select * into destination from public.accounts where id = source.account_id;
  if not found or destination.owner_user_id is distinct from p_owner or destination.household_id is distinct from p_household
    or destination.type <> 'depository' or not destination.is_asset or not destination.is_manual
    or destination.visibility <> 'private' or destination.is_hidden or destination.deleted_at is not null
    or destination.merged_into_account_id is not null or destination.merged_at is not null
    or destination.plaid_item_id is not null or destination.plaid_account_id is not null
    or destination.currency::text is distinct from source.currency or not public.is_manual_account_currency(source.currency) then
    raise exception 'The fixture feed destination changed.' using errcode = '40001';
  end if;

  select * into source from mintea_bank_pilot.connections where id = p_connection
    and household_id = p_household and owner_id = p_owner and membership_token = membership
    and account_id = destination.id and currency = destination.currency::text for update;
  if not found or source.revoked_at is not null or source.consent_expires_at <= clock_timestamp() then
    raise exception 'The fixture feed consent is unavailable.' using errcode = '40001';
  end if;
  perform mintea_bank_pilot.require_reader(p_owner, p_household, p_session, p_aal, true);
  return source;
end;
$$;

create function mintea_bank_pilot.reporting_day(p_household uuid) returns date
language sql set search_path = '' as $$
  select (clock_timestamp() at time zone household.timezone)::date
  from public.households household where household.id = p_household
$$;

create function mintea_bank_pilot.mask_description(label text) returns text
language sql immutable strict set search_path = '' as $$
  -- Use Unicode decimal digits and separators in every database locale.
  with characters as (
    select '[' || U&'0-9\0660-\0669\06F0-\06F9\07C0-\07C9\0966-\096F\09E6-\09EF\0A66-\0A6F\0AE6-\0AEF'
      || U&'\0B66-\0B6F\0BE6-\0BEF\0C66-\0C6F\0CE6-\0CEF\0D66-\0D6F\0DE6-\0DEF\0E50-\0E59\0ED0-\0ED9\0F20-\0F29'
      || U&'\1040-\1049\1090-\1099\17E0-\17E9\1810-\1819\1946-\194F\19D0-\19D9\1A80-\1A89\1A90-\1A99\1B50-\1B59'
      || U&'\1BB0-\1BB9\1C40-\1C49\1C50-\1C59\A620-\A629\A8D0-\A8D9\A900-\A909\A9D0-\A9D9\A9F0-\A9F9\AA50-\AA59\ABF0-\ABF9\FF10-\FF19'
      || U&'\+0104A0-\+0104A9\+010D30-\+010D39\+010D40-\+010D49\+011066-\+01106F\+0110F0-\+0110F9\+011136-\+01113F\+0111D0-\+0111D9'
      || U&'\+0112F0-\+0112F9\+011450-\+011459\+0114D0-\+0114D9\+011650-\+011659\+0116C0-\+0116C9\+0116D0-\+0116E3\+011730-\+011739'
      || U&'\+0118E0-\+0118E9\+011950-\+011959\+011BF0-\+011BF9\+011C50-\+011C59\+011D50-\+011D59\+011DA0-\+011DA9\+011DE0-\+011DE9'
      || U&'\+011F50-\+011F59\+016130-\+016139\+016A60-\+016A69\+016AC0-\+016AC9\+016B50-\+016B59\+016D70-\+016D79\+01CCF0-\+01CCF9'
      || U&'\+01D7CE-\+01D7FF\+01E140-\+01E149\+01E2F0-\+01E2F9\+01E4F0-\+01E4F9\+01E5F1-\+01E5FA\+01E950-\+01E959\+01FBF0-\+01FBF9]' as digit,
      -- Match the reader's dot, slash, Unicode space separators and Dash characters.
      U&'[ ./\00A0\1680\2000-\200A\202F\205F\3000\058A\05BE\1400\1806\2010-\2015\2053\207B\208B\2212'
      || U&'\2E17\2E1A\2E3A\2E3B\2E40\2E5D\301C\3030\30A0\FE31\FE32\FE58\FE63\FF0D\+010D6E\+010EAD-]' as separator,
      U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000' as spacing,
      U&'[\00AD\0600-\0605\061C\06DD\070F\0890-\0891\08E2\180E\200B-\200F\202A-\202E\2060-\2064\2066-\206F\FEFF\FFF9-\FFFB'
      || U&'\+0110BD\+0110CD\+013430-\+01343F\+01BCA0-\+01BCA3\+01D173-\+01D17A\+0E0001\+0E0020-\+0E007F]' as format_control
  )
  select regexp_replace(btrim(regexp_replace(label collate "C", format_control, '', 'g'), spacing),
    format('(%s%s*){6,}%s', digit, separator, digit), '••••', 'g')
  from characters
$$;

-- A snapshot identifies the reviewed source, exact destination and reporting calendar.
create function mintea_bank_pilot.source_snapshot(source mintea_bank_pilot.connections) returns jsonb
language sql set search_path = '' as $$
  select jsonb_build_object(
    'revision', source.revision, 'externalAccountId', source.external_account_id,
    'currency', source.currency, 'checkpoint', source.checkpoint,
    'destinationId', account.id, 'destinationName', account.name,
    'calendar', household.timezone, 'reportingDay', mintea_bank_pilot.reporting_day(source.household_id)
  ) || case when source.finbank_source is null then '{}'::jsonb else
    jsonb_build_object('finbankSource', source.finbank_source, 'destinationRevision', extract(epoch from account.updated_at)::text) end
  from public.accounts account join public.households household on household.id = account.household_id
  where account.id = source.account_id
$$;

create function public.read_bank_feed_pilot(p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare source mintea_bank_pilot.connections := mintea_bank_pilot.lock_source(p_owner, p_household, p_session, p_aal, p_connection);
begin
  return mintea_bank_pilot.source_snapshot(source);
end;
$$;

create function public.revoke_bank_feed_pilot(p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare membership uuid := mintea_bank_pilot.require_reader(p_owner, p_household, p_session, p_aal, false);
begin
  update mintea_bank_pilot.connections set revoked_at = coalesce(revoked_at, clock_timestamp())
  where id = p_connection and owner_id = p_owner and household_id = p_household and membership_token = membership;
  return found;
end;
$$;

-- Use the current authorized owner and membership, independently of the old
-- session, destination or grant. A check does not renew or replay a write.
create function public.check_bank_feed_pilot_receipt(
  p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid, p_review uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  membership uuid := mintea_bank_pilot.require_reader(p_owner, p_household, p_session, p_aal, false, false);
  result jsonb;
begin
  select jsonb_build_object('inserted', batch.inserted) into result
  from mintea_bank_pilot.batches batch
  join mintea_bank_pilot.connections source on source.id = batch.connection_id
  join public.household_members member on member.household_id = source.household_id and member.user_id = source.owner_id
  where batch.id = p_review and source.id = p_connection and source.household_id = p_household
    and source.owner_id = p_owner and source.membership_token = membership and member.role in ('owner', 'member');
  return result;
end;
$$;

-- The same overlap policy applies before displaying the review and under
-- the source and destination locks immediately before the ledger write.
create function mintea_bank_pilot.new_postings(source mintea_bank_pilot.connections, p_postings jsonb)
returns text[] language plpgsql set search_path = '' as $$
declare
  posting record;
  existing mintea_bank_pilot.postings%rowtype;
  new_ids text[] := '{}';
begin
  if source.finbank_source is not null and exists (
    select 1 from jsonb_array_elements(p_postings) item group by item - 'id' having count(*) > 1
  ) then raise exception 'A FinBank posting needs duplicate review.' using errcode = '40001'; end if;

  for posting in select item->>'id' as id, (item->>'date')::date as date, (item->>'transactionDate')::date as transaction_date,
      (item->>'amountCents')::bigint as cents,
      public.normalize_transaction_match(item->>'description') as description_key,
      sha256(convert_to((item - 'id')::text, 'UTF8')) as proof from jsonb_array_elements(p_postings) item
  loop
    select * into existing from mintea_bank_pilot.postings where connection_id = source.id and external_id = posting.id;
    if found then
      if existing.proof is distinct from posting.proof then raise exception 'A fixture posting needs correction review.' using errcode = '40001'; end if;
      continue;
    end if;
    -- Compare the saved provider facts even after a reader edits or deletes the ledger row.
    if source.finbank_source is not null and exists (select 1 from mintea_bank_pilot.postings saved
      where saved.connection_id = source.id and saved.proof = posting.proof
    ) then raise exception 'A FinBank posting needs duplicate review.' using errcode = '40001'; end if;
    if exists (
      select 1 from public.transactions entry join public.accounts account on account.id = entry.account_id
      cross join lateral (
        select public.normalize_transaction_match(mintea_bank_pilot.mask_description(
          coalesce(nullif(btrim(entry.original_description), ''), entry.description))) = posting.description_key as same_payee
      ) evidence
      where entry.household_id = source.household_id and account.household_id = source.household_id and account.owner_user_id = source.owner_id
        and account.type in ('depository', 'credit') and account.currency::text = source.currency
        and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
        and entry.currency::text = source.currency and entry.parent_id is null
        -- Plaid can remove a hold in an earlier delta than the settlement.
        -- A reader deletion has no matching provider removal timestamp.
        and (entry.deleted_at is null or (entry.is_pending and entry.plaid_transaction_id is not null
          and entry.deleted_at = entry.plaid_pending_removed_at
          and entry.plaid_pending_removed_at + interval '168 hours' > statement_timestamp()))
        and (
          (not entry.is_pending and entry.amount_cents = posting.cents
            and entry.date between posting.date - 1 and posting.date + 1
            and (entry.date = posting.date or (posting.description_key ~ '[[:alpha:]]' and evidence.same_payee)))
          or (entry.is_pending and (
            -- A tip can change the amount on the purchase or authorization day.
            ((posting.date in (entry.date, entry.authorized_date) or posting.transaction_date in (entry.date, entry.authorized_date))
              and (entry.amount_cents = posting.cents or (sign(entry.amount_cents) = sign(posting.cents) and evidence.same_payee)))
            or (entry.amount_cents = posting.cents and evidence.same_payee
              and (entry.date between posting.date - 7 and posting.date + 7
                or entry.authorized_date between posting.date - 7 and posting.date + 7
                or entry.date between posting.transaction_date - 7 and posting.transaction_date + 7
                or entry.authorized_date between posting.transaction_date - 7 and posting.transaction_date + 7))
          ))
        )
        and ((source.finbank_source is not null and evidence.same_payee) or not exists (
          select 1 from mintea_bank_pilot.postings saved where saved.connection_id = source.id and saved.transaction_id = entry.id
        ))
    ) then raise exception 'A fixture posting may already be in the ledger.' using errcode = '40001'; end if;
    new_ids := array_append(new_ids, posting.id);
  end loop;
  return new_ids;
end;
$$;

create function mintea_bank_pilot.normalize_postings(p_postings jsonb, p_currency text, p_observed boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  keys text[] := array['id', 'date', 'amountCents', 'currency', 'description', 'posted'];
begin
  if jsonb_typeof(p_postings) is distinct from 'array' or octet_length(p_postings::text) > 1048576 then
    raise exception 'The fixture batch contains invalid postings.' using errcode = '22023';
  end if;
  if p_observed then
    keys := array_append(keys, 'transactionDate');
  end if;
  if jsonb_array_length(p_postings) > 500 or exists (
    select 1 from jsonb_array_elements(p_postings) item
    where jsonb_typeof(item) <> 'object' or not (item ?& keys) or item - keys <> '{}'::jsonb
      or jsonb_typeof(item->'id') <> 'string' or item->>'id' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
      or jsonb_typeof(item->'date') <> 'string' or item->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or (p_observed and item->'transactionDate' <> 'null'::jsonb
        and (jsonb_typeof(item->'transactionDate') <> 'string' or item->>'transactionDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
      or jsonb_typeof(item->'amountCents') <> 'number' or item->>'amountCents' !~ '^-?[0-9]{1,13}$'
      or jsonb_typeof(item->'currency') <> 'string' or item->>'currency' !~ '^[A-Z]{3}$'
      or jsonb_typeof(item->'description') <> 'string' or length(btrim(item->>'description')) not between 1 and 512
      or item->>'description' ~ '[[:cntrl:]]' or item->'posted' is distinct from 'true'::jsonb
  ) or exists (select 1 from jsonb_array_elements(p_postings) item group by item->>'id' having count(*) > 1) then
    raise exception 'The fixture batch contains invalid postings.' using errcode = '22023';
  end if;

  if exists (select 1 from jsonb_array_elements(p_postings) item
    where item->>'currency' is distinct from p_currency
      or abs((item->>'amountCents')::bigint) not between 1 and 1000000000000
  ) then raise exception 'The fixture posting date, currency or amount is unsupported.' using errcode = '22023'; end if;

  select coalesce(jsonb_agg(jsonb_set(item, '{description}', to_jsonb(mintea_bank_pilot.mask_description(item->>'description')))
    order by position), '[]'::jsonb) into p_postings
  from jsonb_array_elements(p_postings) with ordinality posting(item, position);
  if exists (select 1 from jsonb_array_elements(p_postings) item where item->>'description' = '') then
    raise exception 'The fixture batch contains invalid postings.' using errcode = '22023';
  end if;
  return p_postings;
end;
$$;

create function mintea_bank_pilot.stage_review(
  source mintea_bank_pilot.connections, p_session uuid, observed jsonb,
  p_next_checkpoint text, p_start_date date, p_through_date date, p_postings jsonb
) returns jsonb language plpgsql set search_path = '' as $$
declare
  review mintea_bank_pilot.reviews%rowtype;
  new_ids text[];
begin
  new_ids := mintea_bank_pilot.new_postings(source, p_postings);
  if source.consent_expires_at <= clock_timestamp() then
    raise exception 'The fixture feed consent expired.' using errcode = '40001';
  end if;

  -- Only a successfully staged observation replaces the previous review.
  delete from mintea_bank_pilot.reviews where connection_id = source.id;
  insert into mintea_bank_pilot.reviews (connection_id, session_id, source_snapshot, start_date, through_date,
      next_checkpoint, expires_at, postings, new_ids)
    values (source.id, p_session, observed, p_start_date, p_through_date, p_next_checkpoint,
      least(source.consent_expires_at, clock_timestamp() + interval '10 minutes'), p_postings, new_ids)
    returning * into review;
  return jsonb_build_object(
    'reviewId', review.id, 'expiresAt', review.expires_at, 'startDate', p_start_date, 'throughDate', p_through_date,
    'destination', jsonb_build_object('id', source.account_id, 'name', observed->>'destinationName', 'currency', source.currency),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
      'date', item->'date', 'amountCents', item->'amountCents', 'currency', item->'currency', 'description', item->'description',
      'status', case when item->>'id' = any(new_ids) then 'new' else 'already-recorded' end)
      || case when item ? 'transactionDate' then jsonb_build_object('transactionDate', item->'transactionDate') else '{}'::jsonb end
      order by position), '[]'::jsonb)
      from jsonb_array_elements(p_postings) with ordinality posting(item, position))
  );
end;
$$;

create function public.stage_bank_feed_pilot(
  p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid,
  p_source jsonb, p_next_checkpoint text, p_complete boolean, p_start_date date, p_through_date date, p_postings jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  source mintea_bank_pilot.connections%rowtype;
  observed jsonb;
begin
  if p_complete is not true or p_next_checkpoint is null or p_next_checkpoint !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
    or jsonb_typeof(p_source) is distinct from 'object' or octet_length(p_source::text) > 65536
    or p_start_date is null or p_through_date is null or not isfinite(p_start_date) or not isfinite(p_through_date)
    or p_start_date < date '1900-01-01' or p_through_date - p_start_date not between 0 and 30 then
    raise exception 'Provide a complete fixture posting batch.' using errcode = '22023';
  end if;

  source := mintea_bank_pilot.lock_source(p_owner, p_household, p_session, p_aal, p_connection);
  observed := mintea_bank_pilot.source_snapshot(source);
  if observed is distinct from p_source or source.finbank_source is not null then
    raise exception 'The fixture feed source or destination changed.' using errcode = '40001';
  end if;
  if p_next_checkpoint is not distinct from source.checkpoint or exists (
    select 1 from mintea_bank_pilot.batches where connection_id = source.id and next_checkpoint = p_next_checkpoint
  ) then raise exception 'The fixture feed checkpoint changed.' using errcode = '40001'; end if;
  if p_through_date > (observed->>'reportingDay')::date then
    raise exception 'The fixture posting window ends after the reporting day.' using errcode = '22023';
  end if;

  p_postings := mintea_bank_pilot.normalize_postings(p_postings, source.currency, false);
  if exists (select 1 from jsonb_array_elements(p_postings) item
    where (item->>'date')::date not between p_start_date and p_through_date
  ) then raise exception 'The fixture posting date, currency or amount is unsupported.' using errcode = '22023'; end if;
  return mintea_bank_pilot.stage_review(source, p_session, observed, p_next_checkpoint, p_start_date, p_through_date, p_postings);
end;
$$;

-- The caller approves an opaque review ID. There is no write path whose
-- destination, source, posting facts or checkpoint can come from the approval request.
create function public.confirm_bank_feed_pilot(
  p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid, p_review uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  source mintea_bank_pilot.connections := mintea_bank_pilot.lock_source(p_owner, p_household, p_session, p_aal, p_connection);
  review mintea_bank_pilot.reviews%rowtype;
  receipt mintea_bank_pilot.batches%rowtype;
  inserted integer;
begin
  select * into receipt from mintea_bank_pilot.batches where connection_id = source.id and id = p_review;
  if found and receipt.session_id = p_session then
    return jsonb_build_object('inserted', receipt.inserted, 'replayed', true);
  end if;
  select * into review from mintea_bank_pilot.reviews
    where connection_id = source.id and id = p_review and session_id = p_session;
  if not found or (review.next_checkpoint is null) <> (source.finbank_source is not null) or review.expires_at <= clock_timestamp()
    or review.source_snapshot is distinct from mintea_bank_pilot.source_snapshot(source) then
    raise exception 'Review the current fixture feed preview.' using errcode = '40001';
  end if;
  -- The disposable database can serialize confirmation with any ledger edit,
  -- including an amount or date change that does not lock its account row.
  lock table public.transactions in share row exclusive mode;
  if review.expires_at <= clock_timestamp() then
    raise exception 'The fixture feed preview expired.' using errcode = '40001';
  end if;
  if review.source_snapshot is distinct from mintea_bank_pilot.source_snapshot(source) then
    raise exception 'Review the current fixture feed preview.' using errcode = '40001';
  end if;
  if review.new_ids is distinct from mintea_bank_pilot.new_postings(source, review.postings) then
    raise exception 'The fixture postings changed. Review them again.' using errcode = '40001';
  end if;

  with approved as materialized (
    select item->>'id' as external_id, (item->>'date')::date as date, (item->>'amountCents')::bigint as cents,
      item->>'description' as description, sha256(convert_to((item - 'id')::text, 'UTF8')) as proof,
      gen_random_uuid() as transaction_id
    from jsonb_array_elements(review.postings) item where item->>'id' = any(review.new_ids)
  ), saved as (
    insert into public.transactions (id, household_id, account_id, date, amount_cents, currency, description, original_description, needs_review)
    select transaction_id, source.household_id, source.account_id, date, cents, source.currency, description, description, true
    from approved returning id
  )
  insert into mintea_bank_pilot.postings (connection_id, external_id, transaction_id, proof)
  select source.id, posting.external_id, posting.transaction_id, posting.proof
  from approved posting join saved on saved.id = posting.transaction_id;
  get diagnostics inserted = row_count;
  if inserted <> cardinality(review.new_ids) then
    raise exception 'The fixture postings changed. Review them again.' using errcode = '40001';
  end if;

  perform mintea_bank_pilot.require_reader(p_owner, p_household, p_session, p_aal, true);
  if source.consent_expires_at <= clock_timestamp() or review.expires_at <= clock_timestamp() then
    raise exception 'The fixture feed preview expired.' using errcode = '40001';
  end if;
  if review.source_snapshot is distinct from mintea_bank_pilot.source_snapshot(source) then
    raise exception 'Review the current fixture feed preview.' using errcode = '40001';
  end if;
  insert into mintea_bank_pilot.batches (connection_id, id, next_checkpoint, session_id, inserted)
    values (source.id, review.id, review.next_checkpoint, p_session, inserted);
  if review.next_checkpoint is null then
    delete from mintea_bank_pilot.reviews where connection_id = source.id;
  else
    update mintea_bank_pilot.connections set checkpoint = review.next_checkpoint where id = source.id;
  end if;
  return jsonb_build_object('inserted', inserted, 'replayed', false);
end;
$$;

revoke all on all functions in schema mintea_bank_pilot from public, anon, authenticated, service_role;
revoke all on function public.read_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.revoke_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.stage_bank_feed_pilot(uuid, uuid, uuid, text, uuid, jsonb, text, boolean, date, date, jsonb),
  public.confirm_bank_feed_pilot(uuid, uuid, uuid, text, uuid, uuid),
  public.check_bank_feed_pilot_receipt(uuid, uuid, uuid, text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.revoke_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.stage_bank_feed_pilot(uuid, uuid, uuid, text, uuid, jsonb, text, boolean, date, date, jsonb),
  public.confirm_bank_feed_pilot(uuid, uuid, uuid, text, uuid, uuid),
  public.check_bank_feed_pilot_receipt(uuid, uuid, uuid, text, uuid, uuid) to service_role;
