-- Read-only operator snapshot. See docs/INSTITUTION_RELIABILITY.md.
begin read only;
set local search_path = pg_catalog;
-- Fail rather than silently producing partial figures through a scoped RLS policy.
set local row_security = off;
set local statement_timeout = '30s';

with settings as (
  select statement_timestamp() as as_of, 10 as minimum_cell_size
), saved_items as (
  select case when item.plaid_institution_id ~ '^ins_[0-9]{1,20}$'
              then item.plaid_institution_id end as institution_id,
    item.owner_user_id, item.household_id, item.setup_pending, item.last_synced_at, settings.as_of,
    case
      when health.unsupported then 'unsupported'
      when item.status = 'revoked' or item.consent_expires_at <= settings.as_of then 'revoked_or_expired'
      when item.status = 'login_required' or (item.status = 'error' and item.error_code in (
        'ITEM_LOGIN_REQUIRED', 'INVALID_CREDENTIALS', 'INVALID_MFA', 'INSUFFICIENT_CREDENTIALS', 'ITEM_LOCKED'
      )) then 'sign_in_required'
      when item.status = 'error' and not health.setup_only then 'other_item_error'
      when item.status = 'pending_expiration' or health.consent_due then 'consent_expiring'
      when not health.setup_only and coalesce(item.realtime_balance_error_code, item.cached_balance_error_code) is not null then 'unsupported'
      else 'no_recorded_issue'
    end as current_issue,
    case
      when health.unsupported then false
      -- Account discovery can remain pending after the owner has renewed consent.
      when item.status = 'good' or health.setup_only then health.consent_due
      else true
    end as reconnect_suggested
  from public.plaid_items item cross join settings
  cross join lateral (values (
    item.status = 'error' and item.error_code is not distinct from 'INITIAL_SETUP_PENDING',
    item.status <> 'good' and item.error_code in ('ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED', 'SETUP_ACCOUNTS_UNSUPPORTED'),
    coalesce(item.consent_expires_at <= settings.as_of + interval '336 hours', false)
  )) as health(setup_only, unsupported, consent_due)
  where item.plaid_environment = 'production' and item.disconnect_requested_at is null
), observations as (
  select item.institution_id, item.owner_user_id, item.household_id, metric.name, metric.present
  from saved_items item
  cross join lateral (values
    ('recorded_failure', item.current_issue not in ('no_recorded_issue', 'consent_expiring')),
    ('unsupported', item.current_issue = 'unsupported'),
    ('revoked_or_expired', item.current_issue = 'revoked_or_expired'),
    ('sign_in_required', item.current_issue = 'sign_in_required'),
    ('other_item_error', item.current_issue = 'other_item_error'),
    ('consent_expiring', item.current_issue = 'consent_expiring'),
    ('reconnect_suggested', item.reconnect_suggested),
    ('setup_pending', item.setup_pending),
    ('no_observed_transaction_sync', item.last_synced_at is null or item.last_synced_at > item.as_of),
    ('stale_transaction_sync', coalesce(item.last_synced_at <= item.as_of - interval '120 hours', false)),
    ('recent_transaction_sync', coalesce(item.last_synced_at > item.as_of - interval '120 hours'
      and item.last_synced_at <= item.as_of, false))
  ) as metric(name, present)
  where item.institution_id is not null
  union all
  select 'all', owner_user_id, household_id, 'missing_institution_id', institution_id is null
  from saved_items
), owner_metrics as (
  select institution_id, name, owner_user_id, bool_or(present) as affected
  from observations
  group by institution_id, name, owner_user_id
), metric_counts as (
  select owner.institution_id, owner.name,
    count(distinct owner.owner_user_id) as owners,
    count(distinct item.household_id) as households,
    count(distinct owner.owner_user_id) filter (where owner.affected) as affected_owners,
    count(distinct item.household_id) filter (where item.present) as affected_households,
    count(distinct item.household_id) filter (where not owner.affected) as unaffected_households
  from owner_metrics owner
  join observations item using (institution_id, name, owner_user_id)
  group by owner.institution_id, owner.name
), released as (
  select institution_id, name,
    case when owners < 50 then '20-49' when owners < 100 then '50-99'
      when owners < 250 then '100-249' else '250+' end as owner_cohort,
    case when affected_owners >= settings.minimum_cell_size and affected_households >= settings.minimum_cell_size
      and owners - affected_owners >= settings.minimum_cell_size and unaffected_households >= settings.minimum_cell_size
      then case when 4 * affected_owners < owners then '0-24%'
        when 2 * affected_owners < owners then '25-49%'
        when 4 * affected_owners < 3 * owners then '50-74%'
        else '75-100%' end
    end as prevalence
  from metric_counts cross join settings
  where owners >= 2 * settings.minimum_cell_size and households >= 2 * settings.minimum_cell_size
), institutions as (
  select institution_id, owner_cohort, jsonb_object_agg(name, prevalence) as metrics
  from released where institution_id <> 'all'
  group by institution_id, owner_cohort
)
select jsonb_pretty(jsonb_build_object(
  'scope', 'Saved production Plaid connections excluding requested disconnects',
  'snapshot_utc', to_char(settings.as_of at time zone 'UTC', 'YYYY-MM-DD'),
  'coverage', case when exists (select 1 from institutions) then 'institution cohorts available'
    else 'no institution cohort met the disclosure threshold' end,
  'owners_with_an_unmapped_item', (select prevalence from released where institution_id = 'all'),
  'institutions', coalesce((select jsonb_agg(jsonb_build_object(
    'plaid_institution_id', institution_id, 'connected_owner_cohort', owner_cohort, 'prevalence', metrics
  ) order by metrics ->> 'unsupported' desc nulls last,
             metrics ->> 'recorded_failure' desc nulls last, institution_id) from institutions), '[]'::jsonb)
)) as institution_reliability
from settings;

commit;
