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
  checkpoint text check (checkpoint ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  foreign key (household_id, owner_id) references public.household_members(household_id, user_id) on delete cascade,
  unique (owner_id, household_id, provider, environment, external_account_id)
);

create table mintea_bank_pilot.batches (
  connection_id uuid not null references mintea_bank_pilot.connections(id) on delete cascade,
  id uuid not null,
  next_checkpoint text not null,
  proof bytea not null,
  inserted integer not null,
  primary key (connection_id, id),
  unique (connection_id, next_checkpoint)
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
alter table mintea_bank_pilot.postings enable row level security;
revoke all on all tables in schema mintea_bank_pilot from public, anon, authenticated, service_role;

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
create function mintea_bank_pilot.require_reader(p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_sync boolean)
returns uuid language plpgsql set search_path = '' as $$
declare viewer public.household_members%rowtype;
begin
  select member.* into viewer from public.profiles profile
  join public.household_members member on member.household_id = profile.household_id and member.user_id = profile.id
  join public.households household on household.id = profile.household_id
  where profile.id = p_owner and profile.household_id = p_household
    and (not p_sync or household.plaid_environment = 'sandbox')
  for share of profile, member, household;
  if not found or (p_sync and viewer.role not in ('owner', 'member')) or p_aal is null or p_aal not in ('aal1', 'aal2')
    or public.financial_mfa_authorized_for_session(p_owner, p_session, p_aal) is not true
    or exists (select 1 from public.account_deletion_requests request where request.user_id = p_owner
      or (request.household_id = p_household and request.outcome = 'household-deleted' and request.database_completed_at is null)) then
    raise exception 'Verify the fixture feed owner.' using errcode = '42501';
  end if;
  perform 1 from auth.sessions session where session.id = p_session and session.user_id = p_owner
    and coalesce((to_jsonb(session)->>'not_after')::timestamptz > clock_timestamp(), true)
    and (p_aal <> 'aal2' or session.aal::text = 'aal2') for share;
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

create function public.read_bank_feed_pilot(p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare source mintea_bank_pilot.connections := mintea_bank_pilot.lock_source(p_owner, p_household, p_session, p_aal, p_connection);
begin
  return jsonb_build_object('externalAccountId', source.external_account_id, 'currency', source.currency, 'checkpoint', source.checkpoint);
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

create function public.commit_bank_feed_pilot(
  p_owner uuid, p_household uuid, p_session uuid, p_aal text, p_connection uuid, p_batch uuid,
  p_external_account text, p_expected_checkpoint text, p_next_checkpoint text, p_complete boolean, p_postings jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  source mintea_bank_pilot.connections%rowtype;
  receipt mintea_bank_pilot.batches%rowtype;
  batch_proof bytea;
  posting record;
  existing mintea_bank_pilot.postings%rowtype;
  transaction_id uuid;
  inserted integer := 0;
begin
  if p_batch is null or p_complete is not true or p_next_checkpoint is null
    or p_next_checkpoint !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' or p_next_checkpoint is not distinct from p_expected_checkpoint
    or (p_expected_checkpoint is not null and p_expected_checkpoint !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$')
    or jsonb_typeof(p_postings) is distinct from 'array' or octet_length(p_postings::text) > 1048576 then
    raise exception 'Provide a complete fixture posting batch.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_postings) > 500 or exists (
    select 1 from jsonb_array_elements(p_postings) item
    where jsonb_typeof(item) <> 'object' or not (item ?& array['id', 'date', 'amountCents', 'currency', 'description', 'posted'])
      or item - array['id', 'date', 'amountCents', 'currency', 'description', 'posted'] <> '{}'::jsonb
      or jsonb_typeof(item->'id') <> 'string' or item->>'id' !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
      or jsonb_typeof(item->'date') <> 'string' or item->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or jsonb_typeof(item->'amountCents') <> 'number' or item->>'amountCents' !~ '^-?[0-9]{1,13}$'
      or jsonb_typeof(item->'currency') <> 'string' or item->>'currency' !~ '^[A-Z]{3}$'
      or jsonb_typeof(item->'description') <> 'string' or length(btrim(item->>'description')) not between 1 and 512
      or item->>'description' ~ '[[:cntrl:]]' or item->'posted' is distinct from 'true'::jsonb
  ) or exists (select 1 from jsonb_array_elements(p_postings) item group by item->>'id' having count(*) > 1) then
    raise exception 'The fixture batch contains invalid postings.' using errcode = '22023';
  end if;

  source := mintea_bank_pilot.lock_source(p_owner, p_household, p_session, p_aal, p_connection);
  if source.external_account_id is distinct from p_external_account then
    raise exception 'The fixture feed account changed.' using errcode = '40001';
  end if;
  select sha256(convert_to(jsonb_build_array(p_expected_checkpoint, p_next_checkpoint, coalesce(jsonb_agg(item order by item->>'id'), '[]'::jsonb))::text, 'UTF8'))
    into batch_proof from jsonb_array_elements(p_postings) item;
  select * into receipt from mintea_bank_pilot.batches where connection_id = source.id and id = p_batch;
  if found then
    if receipt.proof is distinct from batch_proof then raise exception 'The fixture batch changed.' using errcode = '40001'; end if;
    return jsonb_build_object('inserted', receipt.inserted, 'replayed', true);
  end if;
  if source.checkpoint is distinct from p_expected_checkpoint or exists (
    select 1 from mintea_bank_pilot.batches where connection_id = source.id and next_checkpoint = p_next_checkpoint
  ) then raise exception 'The fixture feed checkpoint changed.' using errcode = '40001'; end if;

  -- Existing observations and older-client edits belong to the original rows.
  -- A changed bank payload pauses the batch for later correction review.
  for posting in select item->>'id' as id, (item->>'date')::date as date,
      (item->>'amountCents')::bigint as cents, item->>'currency' as currency, item->>'description' as description,
      sha256(convert_to(item::text, 'UTF8')) as proof from jsonb_array_elements(p_postings) item
  loop
    if posting.currency is distinct from source.currency or abs(posting.cents) not between 1 and 1000000000000
      or posting.date < date '1900-01-01' or posting.date > current_date then
      raise exception 'The fixture posting date, currency or amount is unsupported.' using errcode = '22023';
    end if;
    select * into existing from mintea_bank_pilot.postings where connection_id = source.id and external_id = posting.id;
    if found then
      if existing.proof is distinct from posting.proof then raise exception 'A fixture posting needs correction review.' using errcode = '40001'; end if;
      continue;
    end if;
    if exists (
      select 1 from public.transactions entry join public.accounts account on account.id = entry.account_id
      where entry.household_id = p_household and account.household_id = p_household and account.owner_user_id = p_owner
        and account.type in ('depository', 'credit') and account.currency::text = source.currency
        and account.deleted_at is null and account.merged_into_account_id is null and account.merged_at is null
        and entry.date = posting.date and entry.amount_cents = posting.cents and entry.currency::text = source.currency
        and entry.deleted_at is null and entry.parent_id is null
        and not exists (select 1 from mintea_bank_pilot.postings saved where saved.connection_id = source.id and saved.transaction_id = entry.id)
    ) then raise exception 'A fixture posting may already be in the ledger.' using errcode = '40001'; end if;
    insert into public.transactions (household_id, account_id, date, amount_cents, currency, description, original_description, needs_review)
      values (p_household, source.account_id, posting.date, posting.cents, source.currency, posting.description, posting.description, true)
      returning id into transaction_id;
    insert into mintea_bank_pilot.postings values (source.id, posting.id, transaction_id, posting.proof);
    inserted := inserted + 1;
  end loop;

  perform mintea_bank_pilot.require_reader(p_owner, p_household, p_session, p_aal, true);
  if source.consent_expires_at <= clock_timestamp() then
    raise exception 'The fixture feed consent expired.' using errcode = '40001';
  end if;
  insert into mintea_bank_pilot.batches values (source.id, p_batch, p_next_checkpoint, batch_proof, inserted);
  update mintea_bank_pilot.connections set checkpoint = p_next_checkpoint where id = source.id;
  return jsonb_build_object('inserted', inserted, 'replayed', false);
end;
$$;

revoke all on all functions in schema mintea_bank_pilot from public, anon, authenticated, service_role;
revoke all on function public.read_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.revoke_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.commit_bank_feed_pilot(uuid, uuid, uuid, text, uuid, uuid, text, text, text, boolean, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.read_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.revoke_bank_feed_pilot(uuid, uuid, uuid, text, uuid),
  public.commit_bank_feed_pilot(uuid, uuid, uuid, text, uuid, uuid, text, text, text, boolean, jsonb) to service_role;
