-- Before permission reconciliation, the webhook could acknowledge a partial
-- withdrawal without recording it. A saved Item without a scope does not
-- establish which accounts or products it can still access. Hold the existing
-- Production inventory until its owner verifies access through reconnect.
-- Keep the existing Item, credentials, balances, cursor and any claims.
with legacy as materialized (
  select i.id, i.updated_at from public.plaid_items i
  where i.plaid_environment = 'production' and i.disconnect_requested_at is null
    and not exists (select 1 from mintea_plaid_permissions.scopes s where s.item_id = i.id)
  order by i.id for update of i
), held as (
  insert into mintea_plaid_permissions.scopes
    (item_id, revision, item_revision, account_ids, transactions_allowed, balances_allowed)
  select id, gen_random_uuid(), updated_at, '{}', false, false from legacy
  on conflict (item_id) do nothing
  returning item_id
)
update public.plaid_activity_reviews r set obsolete_at = clock_timestamp()
from held join public.plaid_items i on i.id = held.item_id
where r.item_id = i.id and r.household_id = i.household_id
  and r.obsolete_at is null and r.applied_at is null;

-- Project the permission hold before setup or balance-only warnings so the
-- owner can reconnect. Preserve the stored warnings and stronger bank errors.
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
           case when permission.blocked and (item.status = 'good' or (item.status = 'error'
                and item.error_code in ('INITIAL_SETUP_PENDING','BALANCE_REFRESH_UNSUPPORTED'))) then 'BANK_PERMISSION_REVIEW'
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

create or replace function public.notification_connection_conditions(
  p_household_id uuid, p_user_id uuid, p_as_of timestamptz
)
returns table (reconnect boolean, critical boolean, stale boolean)
language sql stable security definer set search_path = '' as $$
  with items as (
    select i.status, i.error_code, i.consent_expires_at, i.last_synced_at,
      i.status = 'good' or (i.status = 'error' and
        coalesce(i.error_code in ('INITIAL_SETUP_PENDING','BALANCE_REFRESH_UNSUPPORTED'), false)) as check_consent,
      i.error_code in ('ITEM_NOT_SUPPORTED','INSTITUTION_NO_LONGER_SUPPORTED','SETUP_ACCOUNTS_UNSUPPORTED') as unsupported,
      i.setup_pending or i.cached_balance_error_code is not null
        or (i.plaid_environment <> 'production' and i.realtime_balance_error_code is not null) as limited,
      (i.status = 'good' or (i.status = 'error'
        and coalesce(i.error_code in ('INITIAL_SETUP_PENDING','BALANCE_REFRESH_UNSUPPORTED'), false)))
        and s.item_id is not null
        and (s.review is not null or cardinality(s.account_ids) = 0 or not s.transactions_allowed) as blocked,
      i.status = 'good' and s.item_id is not null and (not s.balances_allowed or exists (
        select 1 from public.accounts a where a.plaid_item_id = i.id
          and a.household_id = i.household_id and a.owner_user_id = i.owner_user_id
          and a.deleted_at is null and a.merged_into_account_id is null
          and a.plaid_account_id is not null and not (a.plaid_account_id = any(s.account_ids))
      )) as reduced
    from public.plaid_items i
    left join mintea_plaid_permissions.scopes s on s.item_id = i.id
    where i.household_id = p_household_id and i.owner_user_id = p_user_id
      and i.disconnect_requested_at is null and exists (
        select 1 from public.household_members m where m.household_id = p_household_id and m.user_id = p_user_id
      )
  )
  select coalesce(bool_or(not check_consent or blocked or (reduced and not limited)
      or consent_expires_at <= p_as_of + interval '336 hours'), false),
    coalesce(bool_or(blocked or consent_expires_at <= p_as_of or (not check_consent and
      (status <> 'pending_expiration' or unsupported))), false),
    coalesce(bool_or(status = 'good' and not limited and not blocked and not reduced
      and (consent_expires_at is null or consent_expires_at > p_as_of + interval '336 hours')
      and last_synced_at <= p_as_of - interval '120 hours'), false)
  from items;
$$;

create or replace function public.begin_plaid_permission_review(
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

  -- A closed grant can be widened only by the owner's repair. No signed
  -- permission notice needs an unfiltered account snapshot for this state.
  if target.plaid_environment = 'production' and p_reason <> 'RECONNECT' and exists (
    select 1 from mintea_plaid_permissions.scopes s where s.item_id = target.id
      and cardinality(s.account_ids) = 0 and not s.transactions_allowed and not s.balances_allowed
  ) then
    if p_reason in ('USER_ACCOUNT_REVOKED','CONSENT_UPDATED') then
      -- The Item lock also protects repair finalization. Retire the pending
      -- snapshot before acknowledging a possible withdrawal to the provider.
      update mintea_plaid_permissions.scopes set revision = gen_random_uuid(), review = null, repair_lease = null
        where item_id = target.id and review = 'RECONNECT';
    end if;
    return jsonb_build_object('held', true);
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

do $release$
begin
  update mintea_deploy.backend set contract = '20261228078000', revision = null
    where singleton and contract = '20261228077000';
  if not found then raise exception 'Could not verify the previous Mintea backend contract'; end if;
end
$release$;
notify pgrst, 'reload schema';
