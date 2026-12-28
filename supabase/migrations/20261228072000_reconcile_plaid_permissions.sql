-- A signed notice closes the old permission window *before* contacting Plaid.
-- The private row is current state, not a second ledger or a webhook archive.
-- Never infer deletion, a billable Item removal or a new grant from a notice.
create schema mintea_plaid_permissions;
revoke all on schema mintea_plaid_permissions from public, anon, authenticated, service_role;

create table mintea_plaid_permissions.scopes (
  item_id uuid primary key references public.plaid_items(id) on delete cascade,
  revision uuid not null,
  review text check (review in ('USER_ACCOUNT_REVOKED','CONSENT_UPDATED','LOGIN_REPAIRED','RECONNECT')),
  item_revision timestamptz not null,
  repair_lease uuid,
  check ((review is not distinct from 'RECONNECT') = (repair_lease is not null)),
  account_ids text[],
  excluded_ids text[] not null default '{}',
  transactions_allowed boolean not null default true,
  balances_allowed boolean not null default true,
  check (review is not null or account_ids is not null),
  check (array_position(account_ids, null) is null and array_position(excluded_ids, null) is null)
);
alter table mintea_plaid_permissions.scopes enable row level security;
revoke all on mintea_plaid_permissions.scopes from public, anon, authenticated, service_role;

-- Preserve an empty grant for a revoked Item even if a retiring worker
-- later writes a healthy status. No prior provider IDs need to survive it.
insert into mintea_plaid_permissions.scopes
  (item_id, revision, item_revision, account_ids, transactions_allowed, balances_allowed)
  select id, gen_random_uuid(), updated_at, '{}', false, false from public.plaid_items where status = 'revoked';

-- Both a signed full withdrawal and a verified provider denial close any
-- outstanding repair. This also covers repeated withdrawal while revoked.
create function mintea_plaid_permissions.withdraw()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.balance_health_started_at := null;
  new.balance_observation_invalid_through := greatest(old.balance_observation_invalid_through, old.balance_observation_started_at);
  insert into mintea_plaid_permissions.scopes
    (item_id, revision, item_revision, account_ids, transactions_allowed, balances_allowed)
    values (old.id, gen_random_uuid(), old.updated_at, '{}', false, false)
    on conflict (item_id) do update set revision = excluded.revision, review = null, repair_lease = null,
      item_revision = excluded.item_revision, account_ids = '{}', excluded_ids = '{}',
      transactions_allowed = false, balances_allowed = false;
  update public.plaid_activity_reviews r set obsolete_at = clock_timestamp()
    where r.item_id = old.id and r.household_id = old.household_id and r.obsolete_at is null and r.applied_at is null;
  return new;
end;
$$;
create trigger plaid_full_withdrawal before update of status on public.plaid_items
for each row when (new.status = 'revoked') execute function mintea_plaid_permissions.withdraw();

-- Only the signed webhook and the authenticated owner's repair worker can
-- claim a review. A second claim takes precedence even for the same notice.
-- Never hold a database lock across a provider request.
create function public.begin_plaid_permission_review(
  p_item_id uuid, p_household_id uuid, p_provider_item_id text, p_environment text,
  p_reason text, p_revoked_account_id text, p_owner_id uuid, p_expected_updated_at timestamptz, p_lease_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  claim uuid := gen_random_uuid();
  token text;
  withdrawn text[] := '{}';
begin
  if p_reason is null or p_reason not in ('USER_ACCOUNT_REVOKED','CONSENT_UPDATED','LOGIN_REPAIRED','RECONNECT')
    or (p_revoked_account_id is not null and (p_reason <> 'USER_ACCOUNT_REVOKED'
      or btrim(p_revoked_account_id) = '' or length(p_revoked_account_id) > 512)) then
    raise exception 'Invalid bank permission review' using errcode = '22023';
  end if;
  select i.* into target from public.plaid_items i
    where i.id = p_item_id and i.household_id = p_household_id and i.plaid_item_id = p_provider_item_id
      and i.plaid_environment::text = p_environment and i.disconnect_requested_at is null
    for update;
  if not found then return null; end if;
  if p_reason = 'LOGIN_REPAIRED' and target.status <> 'login_required' then return null; end if;
  if p_reason = 'RECONNECT' then
    if target.owner_user_id is distinct from p_owner_id or target.updated_at is distinct from p_expected_updated_at
      or not exists (select 1 from public.profiles p join public.household_members m
        on m.user_id = p.id and m.household_id = p.household_id
        where p.id = target.owner_user_id and p.household_id = target.household_id)
      or not exists (select 1 from mintea_plaid_refresh.requests r where r.item_id = target.id and r.reconnect
        and r.lease_id = p_lease_id and r.expires_at > clock_timestamp()) then return null; end if;
  elsif target.status = 'revoked' or p_owner_id is not null or p_expected_updated_at is not null or p_lease_id is not null then
    return null;
  end if;

  -- Preserve the real-time cooldown, cursor, user history, and prior warnings.
  update public.plaid_items set balance_health_started_at = null,
    balance_observation_invalid_through = greatest(balance_observation_invalid_through, balance_observation_started_at)
    where id = target.id returning * into target;
  if p_revoked_account_id is not null then
    withdrawn := array[p_revoked_account_id];
    update public.plaid_activity_reviews r set obsolete_at = clock_timestamp()
      from public.accounts a where r.item_id = target.id and r.household_id = target.household_id
        and r.account_id = a.id and a.plaid_item_id = target.id and a.household_id = target.household_id
        and a.plaid_account_id = p_revoked_account_id and r.obsolete_at is null and r.applied_at is null;
  end if;
  insert into mintea_plaid_permissions.scopes as s (item_id, revision, review, item_revision, repair_lease, excluded_ids)
    values (target.id, claim, p_reason, target.updated_at, p_lease_id, withdrawn)
    on conflict (item_id) do update set revision = excluded.revision, review = excluded.review,
      item_revision = excluded.item_revision, repair_lease = excluded.repair_lease,
      excluded_ids = array(select distinct id from unnest(s.excluded_ids || excluded.excluded_ids) id);
  select s.access_token into token from public.plaid_item_secrets s where s.item_id = target.id;
  return jsonb_build_object('review_id', claim, 'access_token', token, 'consent_expires_at', target.consent_expires_at);
end;
$$;

-- Filter each product separately. Bank Link requests Transactions. A changed
-- product grant cannot be replaced by an account list or a fresh login alone.
create function public.finish_plaid_permission_review(
  p_item_id uuid, p_household_id uuid, p_review_id uuid, p_outcome text, p_expires_at timestamptz,
  p_account_ids text[], p_transactions_allowed boolean, p_balances_allowed boolean
) returns text language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  prior mintea_plaid_permissions.scopes%rowtype;
  permitted text[];
  repair boolean;
  clear_warning boolean;
  grant_end timestamptz;
begin
  select i.* into target from public.plaid_items i
    where i.id = p_item_id and i.household_id = p_household_id and i.disconnect_requested_at is null for update;
  if not found then return 'superseded'; end if;
  select s.* into prior from mintea_plaid_permissions.scopes s
    where s.item_id = target.id and s.revision = p_review_id and s.review is not null for update;
  if not found then return 'superseded'; end if;
  repair := prior.review = 'RECONNECT';
  if target.status = 'revoked' and not repair then return 'superseded'; end if;
  if target.updated_at is distinct from prior.item_revision then return 'changed'; end if;
  if repair and not exists (select 1 from mintea_plaid_refresh.requests r
    where r.item_id = target.id and r.lease_id = prior.repair_lease and r.reconnect
      and r.expires_at > clock_timestamp() for share) then return 'superseded'; end if;
  if p_outcome is null or p_outcome not in ('verified','expired','revoked','deferred','restricted')
      or (p_expires_at is not null and not isfinite(p_expires_at)) then
    raise exception 'Invalid bank permission result' using errcode = '22023';
  end if;
  if p_outcome = 'revoked' then
    update public.plaid_items set status = 'revoked', error_code = 'USER_PERMISSION_REVOKED',
      error_message = null, balance_health_started_at = null where id = target.id;
    return 'revoked';
  end if;

  -- A new authoritative expiry can extend a time-limited grant. A missing
  -- date on a notice or unrelated account event cannot lift a known deadline.
  grant_end := case when repair then p_expires_at
    when prior.review in ('USER_ACCOUNT_REVOKED','LOGIN_REPAIRED') then least(p_expires_at, target.consent_expires_at)
    else coalesce(p_expires_at, target.consent_expires_at) end;
  if p_outcome = 'expired' and (grant_end is null or grant_end > clock_timestamp()) then
    raise exception 'Unconfirmed bank permission expiry' using errcode = '22023';
  end if;
  if p_outcome <> 'verified' or grant_end <= clock_timestamp() then
    -- Leave the review closed to normal reads. A later consent notification
    -- or an explicit owner repair can retry without a ledger write.
    update mintea_plaid_permissions.scopes set revision = gen_random_uuid(),
      transactions_allowed = transactions_allowed and p_outcome <> 'restricted',
      balances_allowed = balances_allowed and p_outcome <> 'restricted'
      where item_id = target.id;
    if p_outcome = 'restricted' then
      update public.plaid_activity_reviews r set obsolete_at = clock_timestamp()
        where r.item_id = target.id and r.household_id = target.household_id
          and r.obsolete_at is null and r.applied_at is null;
    end if;
    update public.plaid_items set consent_expires_at = grant_end where id = target.id;
    if grant_end <= clock_timestamp() then return 'expired'; end if;
    return p_outcome;
  end if;
  if p_transactions_allowed is null or p_balances_allowed is null or p_account_ids is null
    or coalesce(array_ndims(p_account_ids), 1) <> 1 or cardinality(p_account_ids) > 1000
    or exists (select 1 from unnest(p_account_ids) a(id)
      where id is null or length(id) > 512 or btrim(id) = '' or btrim(id) <> id)
    or cardinality(p_account_ids) <> (select count(distinct id) from unnest(p_account_ids) a(id)) then
    raise exception 'Invalid bank permission scope' using errcode = '22023';
  end if;
  -- Notifications can narrow scope, never revive a withdrawn account. Only
  -- the owner's verified repair can replace that ceiling. Keep an explicit
  -- withdrawal even while the bank's account snapshot is catching up.
  permitted := array(select id from unnest(p_account_ids) a(id)
    where repair or ((prior.account_ids is null or id = any(prior.account_ids))
      and not (id = any(prior.excluded_ids))) order by id);
  clear_warning := cardinality(permitted) > 0 and p_transactions_allowed and prior.transactions_allowed and (
    (prior.review = 'LOGIN_REPAIRED' and target.status = 'login_required')
    or (prior.review = 'CONSENT_UPDATED' and target.status = 'pending_expiration'
      and grant_end > clock_timestamp() and grant_end > target.consent_expires_at)
  );
  update mintea_plaid_permissions.scopes set review = null, repair_lease = null, account_ids = permitted, excluded_ids = '{}',
    transactions_allowed = p_transactions_allowed and (repair or prior.transactions_allowed),
    balances_allowed = p_balances_allowed and (repair or prior.balances_allowed)
    where item_id = target.id returning * into prior;
  -- Invalidate only outstanding bank corrections for the withdrawn accounts.
  -- The matching ledger entries and applied review receipts remain intact.
  update public.plaid_activity_reviews r set obsolete_at = clock_timestamp()
    from public.accounts a where r.item_id = target.id and r.household_id = target.household_id
      and r.account_id = a.id and a.plaid_item_id = target.id and a.household_id = target.household_id
      and r.obsolete_at is null and r.applied_at is null
      and (not prior.transactions_allowed or not (a.plaid_account_id = any(permitted)));
  update public.plaid_items i set consent_expires_at = grant_end,
    status = case when repair or clear_warning then case when i.setup_pending then 'error' else 'good' end::public.plaid_item_status
      else i.status end,
    error_code = case when (repair or clear_warning) and i.setup_pending then
        case when i.error_code = 'SETUP_ACCOUNTS_UNSUPPORTED' then i.error_code else 'INITIAL_SETUP_PENDING' end
      when repair or clear_warning then null else i.error_code end,
    error_message = case when repair or clear_warning then null else i.error_message end
    where i.id = target.id;
  if cardinality(permitted) = 0 or not prior.transactions_allowed then return 'restricted'; end if;
  return 'active';
end;
$$;

-- Do not make an unreviewed Item look like a scoped one with an empty
-- allowlist. The two states have opposite meanings.
create function mintea_plaid_permissions.authorized(p_item public.plaid_items, p_kind text, p_account_id text)
returns boolean language sql stable set search_path = '' as $$
  select p_item.id is not null and p_item.status not in ('revoked','login_required') and p_item.disconnect_requested_at is null
    and (p_item.consent_expires_at is null or p_item.consent_expires_at > statement_timestamp())
    and not exists (
      select 1 from mintea_plaid_permissions.scopes s where s.item_id = p_item.id and (
        s.review is not null or coalesce(cardinality(s.account_ids), 0) = 0
        or (p_kind in ('transactions','setup') and not s.transactions_allowed)
        or (p_kind in ('balance','setup') and not s.balances_allowed)
        or (p_account_id is not null and not (p_account_id = any(s.account_ids)))
      )
    );
$$;

-- The same provider and billing limits apply to each page, metadata read
-- and cached snapshot. Item verification itself uses /item/get only.
create function mintea_plaid_permissions.budget_ms(p_item public.plaid_items, p_end timestamptz)
returns bigint language plpgsql stable set search_path = '' as $$
declare
  deadline timestamptz := p_end;
  covered timestamptz;
begin
  if p_item.plaid_environment = 'production' and mintea_billing.is_managed(p_item.household_id) is true then
    if not exists (select 1 from mintea_connect.policy p where p.household_id = p_item.household_id and p.enabled) then
      return 0;
    end if;
    covered := mintea_billing.bank_automation_ends_at(p_item.household_id, p_item.id);
    if covered is null then return 0; end if;
    deadline := least(covered, deadline);
  end if;
  if deadline is null then return null; end if;
  return least(395000, greatest(0, floor(extract(epoch from (deadline - statement_timestamp())) * 1000)))::bigint;
end;
$$;

-- Old workers cannot present a scope revision. Drain them without granting
-- unfiltered reads on a connection that has since changed permissions.
create or replace function public.read_plaid_automation_budget_v1(p_item_id uuid, p_household_id uuid)
returns bigint language plpgsql stable security definer set search_path = '' as $$
declare target public.plaid_items%rowtype;
begin
  select * into target from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id;
  if not found or not mintea_plaid_permissions.authorized(target, 'transactions', null)
    or exists (select 1 from mintea_plaid_permissions.scopes s where s.item_id = target.id) then return 0; end if;
  return mintea_plaid_permissions.budget_ms(target, target.consent_expires_at);
end;
$$;

create function public.read_plaid_permission_dispatch(
  p_item_id uuid, p_household_id uuid, p_kind text, p_claim_id uuid,
  p_observation_at timestamptz, p_expires_at timestamptz
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  scope mintea_plaid_permissions.scopes%rowtype;
  deadline timestamptz;
  budget bigint;
  paused jsonb := jsonb_build_object('budget_ms', 0);
begin
  select i.* into target from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id
    and i.disconnect_requested_at is null;
  if not found then return paused; end if;
  select s.* into scope from mintea_plaid_permissions.scopes s where s.item_id = target.id;
  deadline := target.consent_expires_at;
  if p_kind = 'review' then
    if scope.review is null or scope.revision is distinct from p_claim_id
      or target.updated_at is distinct from scope.item_revision
      or (target.status = 'revoked' and scope.review <> 'RECONNECT') then return paused; end if;
    if scope.review = 'RECONNECT' and not exists (
      select 1 from mintea_plaid_refresh.requests r where r.item_id = target.id and r.reconnect
        and r.lease_id = scope.repair_lease and r.expires_at > statement_timestamp()
    ) then return paused; end if;
    deadline := case when scope.review = 'RECONNECT' then p_expires_at
      when scope.review in ('USER_ACCOUNT_REVOKED','LOGIN_REPAIRED') then least(deadline, p_expires_at)
      else coalesce(p_expires_at, deadline) end;
    -- The review fetches the current permitted IDs only. The worker discards
    -- balances and names without sending them to a database, log or client.
    scope.account_ids := null;
  elsif p_kind in ('transactions','balance','setup','current') then
    if not mintea_plaid_permissions.authorized(target,
        case when p_kind = 'current' then 'balance' else p_kind end, null)
      or (p_observation_at is not null and (p_observation_at is distinct from target.balance_health_started_at
        or p_observation_at <= target.balance_observation_invalid_through)) then return paused; end if;
    if p_kind = 'current' and not exists (
      select 1 from mintea_connect_balance.attempts a where a.lease_id = p_claim_id
        and a.household_id = target.household_id and a.item_id = target.id and a.user_id = target.owner_user_id
        and a.state = 'pending' and a.expires_at > statement_timestamp()
        and a.started_at = target.balance_health_started_at and a.started_at = target.balance_refresh_claimed_at
    ) then return paused; end if;
  else
    return paused;
  end if;
  budget := mintea_plaid_permissions.budget_ms(target, deadline);
  if budget = 0 then return paused; end if;
  return jsonb_build_object('budget_ms', budget, 'revision', scope.revision, 'account_ids', scope.account_ids);
end;
$$;

-- The service must present the revision it read immediately before dispatch.
-- Check under the same billing, Item, and ledger locks as existing writers.
-- A delayed successful delta cannot advance the cursor across a review.
create function public.apply_scoped_plaid_transaction_sync(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[], p_initial_history_complete boolean, p_permission_revision uuid
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer, review_required boolean)
language plpgsql security definer set search_path = '' as $$
declare
  managed boolean := mintea_connect.lock_plaid_automation_commit(p_item_id, p_household_id);
  target public.plaid_items%rowtype;
  scope mintea_plaid_permissions.scopes%rowtype;
  result record;
begin
  select i.* into target from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id for update;
  if not found then raise exception 'The connection no longer exists' using errcode = 'MTS02'; end if;
  if target.disconnect_requested_at is not null then
    raise exception 'This connection is disconnecting' using errcode = 'MTS02';
  end if;
  if target.status = 'revoked' then raise exception 'The bank revoked access during sync' using errcode = 'MTS01'; end if;
  select s.* into scope from mintea_plaid_permissions.scopes s where s.item_id = target.id;
  if scope.revision is distinct from p_permission_revision
    or not mintea_plaid_permissions.authorized(target, 'transactions', null)
    or target.consent_expires_at <= clock_timestamp() then
    raise exception 'Bank refresh is paused' using errcode = 'MPC01';
  end if;
  if scope.revision is not null then
    select coalesce(jsonb_agg(entry.row order by entry.idx), '[]') into p_accounts
      from jsonb_array_elements(p_accounts) with ordinality entry(row, idx)
      where entry.row->>'plaid_account_id' = any(scope.account_ids) and scope.balances_allowed;
    select coalesce(jsonb_agg(entry.row order by entry.idx), '[]') into p_changes
      from jsonb_array_elements(p_changes) with ordinality entry(row, idx)
      where entry.row->>'plaid_account_id' = any(scope.account_ids);
    -- Removed deltas are keyed by transaction ID alone. One ID that also
    -- belongs to a withdrawn account must never tombstone its saved history.
    p_removed := array(select r.id from unnest(p_removed) r(id) where not exists (
      select 1 from public.transactions t join public.accounts a on a.id = t.account_id
        where a.plaid_item_id = target.id and t.household_id = target.household_id
          and t.plaid_transaction_id = r.id and (a.plaid_account_id = any(scope.account_ids)) is not true
    ));
  end if;
  select * into strict result from mintea_connect.apply_reviewed_plaid_transaction_sync(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed);
  if result.applied and p_initial_history_complete is true then
    update public.plaid_items set initial_history_complete = true
      where id = target.id and not initial_history_complete;
  end if;
  if managed then perform mintea_connect.assert_plaid_automation_coverage(p_household_id, p_item_id); end if;
  if target.consent_expires_at <= clock_timestamp() then
    raise exception 'Bank refresh is paused' using errcode = 'MPC01';
  end if;
  return query select result.applied, result.added, result.modified, result.removed, result.accounts_imported, result.review_required;
end;
$$;

create or replace function public.apply_reviewed_plaid_transaction_sync(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[]
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer, review_required boolean)
language plpgsql security definer set search_path = '' as $$
begin
  return query select * from public.apply_scoped_plaid_transaction_sync(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed, false, null);
end;
$$;

create or replace function public.apply_reviewed_plaid_transaction_sync_with_history(
  p_item_id uuid, p_household_id uuid, p_start_cursor text, p_next_cursor text, p_started_at timestamptz,
  p_accounts jsonb, p_changes jsonb, p_removed text[], p_initial_history_complete boolean
)
returns table (applied boolean, added integer, modified integer, removed integer, accounts_imported integer, review_required boolean)
language plpgsql security definer set search_path = '' as $$
begin
  return query select * from public.apply_scoped_plaid_transaction_sync(
    p_item_id, p_household_id, p_start_cursor, p_next_cursor, p_started_at, p_accounts, p_changes, p_removed,
    p_initial_history_complete, null);
end;
$$;

create or replace function public.finish_plaid_setup(
  p_item_id uuid, p_household_id uuid, p_owner_id uuid, p_accounts jsonb,
  p_institution_id text, p_institution_name text, p_institution_logo text,
  p_expected_updated_at timestamptz
)
returns table (accounts_linked integer, accounts_imported integer, setup_pending boolean, institution_name text)
language plpgsql security definer set search_path = '' as $$
declare
  managed boolean := mintea_connect.lock_plaid_automation_commit(p_item_id, p_household_id);
  target public.plaid_items%rowtype;
  result record;
begin
  select i.* into target from public.plaid_items i where i.id = p_item_id and i.household_id = p_household_id
    and i.owner_user_id = p_owner_id and i.disconnect_requested_at is null and i.status <> 'revoked' for update;
  if not found then raise exception 'Connection unavailable for setup' using errcode = 'MTS02'; end if;
  if not mintea_plaid_permissions.authorized(target, 'setup', null)
    or target.consent_expires_at <= clock_timestamp() then
    raise exception 'Bank refresh is paused' using errcode = 'MPC01';
  end if;
  select coalesce(jsonb_agg(entry.row order by entry.idx), '[]') into p_accounts
    from jsonb_array_elements(p_accounts) with ordinality entry(row, idx)
    where mintea_plaid_permissions.authorized(target, 'setup', entry.row->>'plaid_account_id');
  select * into strict result from mintea_connect.finish_plaid_setup(p_item_id, p_household_id, p_owner_id, p_accounts,
    p_institution_id, p_institution_name, p_institution_logo, p_expected_updated_at);
  if managed then perform mintea_connect.assert_plaid_automation_coverage(p_household_id, p_item_id); end if;
  if target.consent_expires_at <= clock_timestamp() then
    raise exception 'Bank refresh is paused' using errcode = 'MPC01';
  end if;
  return query select result.accounts_linked, result.accounts_imported, result.setup_pending, result.institution_name;
end;
$$;

create or replace function mintea_plaid_balance.begin_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_realtime boolean
)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  began timestamptz;
begin
  select * into target from public.plaid_items where id = p_item_id and household_id = p_household_id for update;
  if not found or p_realtime is null or target.consent_expires_at <= clock_timestamp()
    or not mintea_plaid_permissions.authorized(target, 'balance', null) then return null; end if;
  if not exists (select 1 from public.accounts a
    where a.plaid_item_id = target.id and a.household_id = target.household_id
      and a.owner_user_id = target.owner_user_id and a.deleted_at is null and not a.is_manual
      and a.plaid_account_id is not null and mintea_plaid_permissions.authorized(target, 'balance', a.plaid_account_id)) then
    return null;
  end if;

  if target.setup_pending then raise exception 'Bank setup is still pending' using errcode = 'MPL02'; end if;

  began := clock_timestamp();
  if greatest(target.balance_refresh_claimed_at, target.last_balance_refreshed_at) > began - interval '1 hour' then
    return null;
  end if;
  if not p_realtime and target.last_balance_refreshed_at > began - interval '24 hours' then
    return null;
  end if;
  -- A cached webhook and a paid refresh can begin on the same clock tick.
  -- Keep a strict order under the item lock, also across rejected attempts.
  -- Never skip a cooldown on account of the logical increment. If the clock
  -- has moved backwards materially, defer the request.
  began := greatest(began, greatest(target.balance_observation_started_at,
    target.last_balance_observation_at, target.balance_refresh_claimed_at) + interval '1 microsecond');
  if began > clock_timestamp() + interval '1 second' then return null; end if;
  update public.plaid_items set
    balance_observation_started_at = began,
    balance_health_started_at = began,
    balance_observation_invalid_through = case when target.balance_health_started_at is null
      then target.balance_observation_started_at else target.balance_observation_invalid_through end,
    balance_refresh_claimed_at = case when p_realtime then began else balance_refresh_claimed_at end
  where id = target.id;
  return began;
end;
$$;

create or replace function mintea_connect.apply_plaid_balance_observation(
  p_item_id uuid, p_household_id uuid, p_started_at timestamptz, p_realtime boolean, p_accounts jsonb
)
returns table (applied boolean, accounts_updated integer)
language plpgsql security definer set search_path = '' as $$
declare
  target public.plaid_items%rowtype;
  snapshot_date date;
  written integer;
  expected integer;
begin
  if p_started_at is null or p_started_at > clock_timestamp() + interval '1 second' or p_realtime is null
    or jsonb_typeof(p_accounts) is distinct from 'array' then
    raise exception 'Invalid balance observation' using errcode = '22023';
  end if;

  select * into target from public.plaid_items where id = p_item_id and household_id = p_household_id for update;
  if not found or target.consent_expires_at <= clock_timestamp()
    or not mintea_plaid_permissions.authorized(target, 'balance', null) then
    return query select false, 0;
    return;
  end if;
  -- A retry must also match the request kind. Older versions could issue
  -- one timestamp for both a cached webhook and a paid refresh.
  if target.last_balance_observation_at = p_started_at then
    if p_realtime <> (target.balance_refresh_claimed_at is not distinct from p_started_at) then
      return query select false, 0;
      return;
    end if;
    return query select true, target.last_balance_observation_count;
    return;
  end if;
  -- Clearing the health claim on an access change closes the entire
  -- window, including earlier cached requests. Reopening it cannot
  -- restore authority to any request issued before that change.
  if target.balance_health_started_at is null
      or p_started_at <= target.balance_observation_invalid_through
      or p_started_at > target.balance_health_started_at then
    return query select false, 0;
    return;
  end if;
  -- A timestamp ahead of the wall clock is valid only for the latest
  -- issued request. A superseded attempt must never overwrite its result.
  if (p_started_at > clock_timestamp() and p_started_at is distinct from target.balance_observation_started_at)
      or target.last_balance_observation_at > p_started_at
      or (p_realtime and target.balance_refresh_claimed_at is distinct from p_started_at)
      or (not p_realtime and (
        target.balance_refresh_claimed_at > p_started_at - interval '1 hour'
        or target.last_balance_refreshed_at > p_started_at - interval '24 hours'
      )) then
    return query select false, 0;
    return;
  end if;

  -- Remove out-of-scope data before validation as well as persistence.
  select coalesce(jsonb_agg(entry.row order by entry.idx), '[]') into p_accounts
    from jsonb_array_elements(p_accounts) with ordinality entry(row, idx)
    where mintea_plaid_permissions.authorized(target, 'balance', entry.row->>'plaid_account_id');
  if exists (
    select 1 from jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, current_cents numeric, available_cents numeric, limit_cents numeric)
    where nullif(btrim(a.plaid_account_id), '') is null
      or a.current_cents <> trunc(a.current_cents) or a.current_cents not between -9007199254740991 and 9007199254740991
      or a.available_cents <> trunc(a.available_cents) or a.available_cents not between -9007199254740991 and 9007199254740991
      or a.limit_cents <> trunc(a.limit_cents) or a.limit_cents not between 0 and 9007199254740991
  ) or exists (
    select 1 from jsonb_to_recordset(p_accounts) a(plaid_account_id text)
    group by a.plaid_account_id having count(*) > 1
  ) then raise exception 'Invalid or duplicate bank account balance' using errcode = '22023'; end if;

  select (p_started_at at time zone h.timezone)::date into snapshot_date from public.households h where h.id = p_household_id;
  -- Count the very same account set that can receive these observations.
  -- Take account locks in ID order after the Item lock, as account merge does.
  with eligible as materialized (
    select account.id, a.current_cents, a.available_cents, a.limit_cents, upper(a.currency) as observed_currency
    from public.accounts account
    left join jsonb_to_recordset(p_accounts) a(
      plaid_account_id text, currency text, current_cents numeric, available_cents numeric, limit_cents numeric)
      on a.plaid_account_id = account.plaid_account_id and a.current_cents is not null
      and upper(a.currency) = upper(account.currency::text)
    where account.household_id = target.household_id and account.owner_user_id = target.owner_user_id
      and account.plaid_item_id = target.id and account.plaid_account_id is not null
      and account.deleted_at is null and not account.is_manual
      and mintea_plaid_permissions.authorized(target, 'balance', account.plaid_account_id)
    order by account.id for update of account
  ), updated as (
    update public.accounts account
      set current_balance_cents = (case when account.is_asset then eligible.current_cents else -eligible.current_cents end)::bigint,
          available_balance_cents = eligible.available_cents::bigint,
          limit_cents = eligible.limit_cents::bigint
    from eligible
    where account.id = eligible.id and eligible.current_cents is not null
    returning account.id, account.current_balance_cents, eligible.observed_currency
  ), saved as (
    insert into public.account_balances (household_id, account_id, date, balance_cents, balance_currency)
    select target.household_id, updated.id, snapshot_date, updated.current_balance_cents, updated.observed_currency from updated
    on conflict (account_id, date) do update
      set household_id = excluded.household_id, balance_cents = excluded.balance_cents,
          balance_currency = excluded.balance_currency
    returning 1
  )
  select (select count(*)::integer from saved),
    (select count(*)::integer from eligible)
    into written, expected;

  update public.plaid_items set last_balance_observation_at = p_started_at,
    last_balance_observation_count = written,
    balance_health_started_at = case when p_started_at = target.balance_health_started_at then null
      else target.balance_health_started_at end,
    last_balance_observation_expected_count = expected,
    -- An old response can still fill a gap in balance history. Only the
    -- latest issued, complete observation can retire a coverage warning.
    realtime_balance_error_code = case when p_realtime and written > 0 and written = expected
      and p_started_at = target.balance_health_started_at then null else target.realtime_balance_error_code end,
    cached_balance_error_code = case when not p_realtime and written > 0 and written = expected
      and p_started_at = target.balance_health_started_at then null else target.cached_balance_error_code end,
    -- The existing webhook and foreground receipt both land here. Only a
    -- cached Production observation can change this separate advisory. An
    -- older applied result can reveal missing data, but only the current
    -- complete observation can restore coverage.
    cached_balance_incomplete = case when not p_realtime and target.plaid_environment = 'production'
      and expected > 0 and (written < expected or p_started_at = target.balance_health_started_at)
      then written < expected else target.cached_balance_incomplete end,
    last_balance_refreshed_at = case when p_realtime and written > 0 then p_started_at else last_balance_refreshed_at end
  where id = target.id;
  if target.consent_expires_at <= clock_timestamp() then
    raise exception 'Bank refresh is paused' using errcode = 'MPC01';
  end if;
  return query select true, written;
end;
$$;

create or replace function mintea_connect_balance.item_is_eligible(p_item public.plaid_items)
returns boolean language sql stable set search_path = '' as $$
  select p_item.status = 'good' and p_item.plaid_environment = 'production'
    and not p_item.setup_pending and p_item.disconnect_requested_at is null
    and p_item.realtime_balance_error_code is null
    and (p_item.consent_expires_at is null or p_item.consent_expires_at > statement_timestamp())
    and exists (select 1 from public.plaid_item_secrets s
      where s.item_id = p_item.id and nullif(s.access_token, '') is not null)
    and exists (select 1 from public.accounts a where a.plaid_item_id = p_item.id
      and a.household_id = p_item.household_id and a.owner_user_id = p_item.owner_user_id
      and a.plaid_account_id is not null and a.deleted_at is null and not a.is_manual
      and mintea_plaid_permissions.authorized(p_item, 'balance', a.plaid_account_id));
$$;

create or replace function mintea_connect.has_paid_checkout_bank(p_household_id uuid, p_checked_at timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.plaid_items i
    join public.profiles profile on profile.id = i.owner_user_id and profile.household_id = i.household_id
    join public.household_members member on member.user_id = i.owner_user_id and member.household_id = i.household_id
    where i.household_id = p_household_id and i.plaid_environment = 'production'
      and i.status = 'good' and not i.setup_pending and i.disconnect_requested_at is null
      and (i.consent_expires_at is null or i.consent_expires_at > p_checked_at + interval '25 seconds')
      and i.error_code is distinct from 'ITEM_NOT_SUPPORTED'
      and i.error_code is distinct from 'INSTITUTION_NO_LONGER_SUPPORTED'
      and i.cached_balance_error_code is null and i.realtime_balance_error_code is null
      and exists (select 1 from public.plaid_item_secrets secret
        where secret.item_id = i.id and nullif(secret.access_token, '') is not null)
      and not exists (select 1 from public.account_deletion_requests deletion where deletion.user_id = i.owner_user_id)
      and exists (select 1 from public.accounts account
        where account.plaid_item_id = i.id and account.household_id = i.household_id and account.owner_user_id = i.owner_user_id
          and account.plaid_account_id is not null and not account.is_manual
          and account.deleted_at is null and account.merged_into_account_id is null
          and mintea_plaid_permissions.authorized(i, 'setup', account.plaid_account_id))
  );
$$;

create or replace function public.get_visible_bank_connections()
returns table (
  id uuid, household_id uuid, owner_user_id uuid,
  plaid_institution_id text, institution_name text, institution_logo text,
  plaid_phone_number text, status public.plaid_item_status,
  error_code text, error_message text, last_synced_at timestamptz,
  last_balance_refreshed_at timestamptz, consent_expires_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select item.id, item.household_id, item.owner_user_id,
         item.plaid_institution_id, item.institution_name, item.institution_logo,
         case when item.owner_user_id = member.user_id then item.plaid_phone_number end,
         case when item.status = 'good' and (item.setup_pending or coverage.code is not null or permission.blocked) then 'error'::public.plaid_item_status
              else item.status end,
         case when item.owner_user_id = member.user_id then
           case when item.status = 'good' and permission.blocked then 'BANK_PERMISSION_REVIEW'
                when item.status = 'good' and item.setup_pending then 'INITIAL_SETUP_PENDING'
                when item.status = 'good' and coverage.code is not null then 'BALANCE_REFRESH_UNSUPPORTED'
                when item.status = 'good' and permission.partial then 'BANK_ACCESS_CHANGED'
                when coverage.incomplete then 'BALANCE_REFRESH_INCOMPLETE'
                else item.error_code end
           when coverage.incomplete or permission.partial then 'BANK_UPDATES_INCOMPLETE'
         end,
         case when item.owner_user_id = member.user_id and (item.status <> 'good' or (not item.setup_pending and coverage.code is null))
              then item.error_message end,
         item.last_synced_at, item.last_balance_refreshed_at, item.consent_expires_at
    from public.plaid_items item
    cross join lateral (values (
      case when item.plaid_environment = 'production' then item.cached_balance_error_code
        else coalesce(item.realtime_balance_error_code, item.cached_balance_error_code) end,
      item.plaid_environment = 'production' and item.status = 'good' and not item.setup_pending
        and item.cached_balance_error_code is null and item.cached_balance_incomplete
    )) coverage(code, incomplete)
    join public.household_members member on member.household_id = item.household_id
      and member.user_id = (select auth.uid())
    join public.profiles profile on profile.id = member.user_id and profile.household_id = item.household_id
    left join mintea_plaid_permissions.scopes s on s.item_id = item.id
    cross join lateral (values (
      s.item_id is not null and (s.review is not null or cardinality(s.account_ids) = 0 or not s.transactions_allowed),
      s.item_id is not null and (not s.balances_allowed or exists (
        select 1 from public.accounts visible
          where visible.plaid_item_id = item.id and visible.household_id = item.household_id
            and visible.owner_user_id = item.owner_user_id and visible.deleted_at is null
            and visible.merged_into_account_id is null and visible.plaid_account_id is not null
            and (member.user_id = item.owner_user_id or visible.visibility = 'family')
            and not (visible.plaid_account_id = any(s.account_ids))
      ))
    )) permission(blocked, partial)
   where item.owner_user_id = member.user_id
      or exists (
        select 1 from public.accounts a
         where a.plaid_item_id = item.id and a.household_id = item.household_id
           and a.owner_user_id = item.owner_user_id
           and a.visibility = 'family' and a.deleted_at is null and a.merged_into_account_id is null
      )
$$;

revoke all on all functions in schema mintea_plaid_permissions from public, anon, authenticated, service_role;
revoke all on function public.begin_plaid_permission_review(uuid,uuid,text,text,text,text,uuid,timestamptz,uuid),
  public.finish_plaid_permission_review(uuid,uuid,uuid,text,timestamptz,text[],boolean,boolean),
  public.read_plaid_permission_dispatch(uuid,uuid,text,uuid,timestamptz,timestamptz),
  public.apply_scoped_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[],boolean,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.begin_plaid_permission_review(uuid,uuid,text,text,text,text,uuid,timestamptz,uuid),
  public.finish_plaid_permission_review(uuid,uuid,uuid,text,timestamptz,text[],boolean,boolean),
  public.read_plaid_permission_dispatch(uuid,uuid,text,uuid,timestamptz,timestamptz),
  public.apply_scoped_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[],boolean,uuid)
  to service_role;

do $release$
begin
  update mintea_deploy.backend set contract = '20261228072000', revision = null
    where singleton and contract = '20261228071000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
