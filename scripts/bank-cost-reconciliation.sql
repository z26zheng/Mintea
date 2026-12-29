-- Read-only operator snapshot. See docs/BANK_COST_RECONCILIATION.md.
begin read only;
set local search_path = pg_catalog;
-- Fail rather than allow RLS to silently turn a project count into a partial count.
set local row_security = off;
set local statement_timeout = '30s';

-- begin inventory query
with environments(environment) as (
  values ('production'), ('sandbox')
), saved as (
  select i.id, i.plaid_environment as environment, i.status,
    i.disconnect_requested_at is not null as disconnect_requested, i.setup_pending,
    sha256(convert_to(i.plaid_item_id, 'UTF8')) as item_digest,
    exists (select 1 from public.plaid_disconnect_receipts d
      where d.item_id = i.id and d.owner_user_id = i.owner_user_id and d.household_id = i.household_id
        and d.provider_removed_at is not null)
    or exists (select 1 from public.account_deletion_requests d
      where d.household_id = i.household_id and i.id = any(d.disconnected_item_ids)) as removal_receipt
  from public.plaid_items i
), receipts as (
  select r.environment, sha256(convert_to(r.provider_item_id, 'UTF8')) as item_digest,
    r.local_item_id, r.closed_at, r.terminal_reason,
    r.session_id is null or r.legacy_closed_at is not null as legacy
  from public.plaid_exchange_requests r
), confirmed_removed as (
  select item_digest from mintea_plaid_escrow.removed_items where provider_confirmed
  union
  select item_digest from saved where removal_receipt
), local_accounts as (
  select a.plaid_item_id, count(*) as linked_rows
  from public.accounts a
  where a.plaid_item_id is not null and a.deleted_at is null and a.merged_into_account_id is null
  group by a.plaid_item_id
), saved_counts as (
  select s.environment,
    count(*) filter (where removed.item_digest is null) as candidates,
    count(*) filter (where removed.item_digest is not null) as confirmed_removed,
    count(*) filter (where removed.item_digest is null and s.disconnect_requested) as disconnect_requested,
    count(*) filter (where removed.item_digest is null and s.setup_pending) as setup_pending,
    count(*) filter (where removed.item_digest is null and a.linked_rows is null) as without_linked_accounts,
    coalesce(sum(a.linked_rows) filter (where removed.item_digest is null), 0) as linked_accounts,
    count(*) filter (where removed.item_digest is null and s.status = 'good') as good,
    count(*) filter (where removed.item_digest is null and s.status = 'login_required') as login_required,
    count(*) filter (where removed.item_digest is null and s.status = 'pending_expiration') as pending_expiration,
    count(*) filter (where removed.item_digest is null and s.status = 'error') as error,
    count(*) filter (where removed.item_digest is null and s.status = 'revoked') as revoked
  from saved s
  left join confirmed_removed removed using (item_digest)
  left join local_accounts a on a.plaid_item_id = s.id
  group by s.environment
), unresolved_receipts as (
  select r.* from receipts r
  where not exists (select 1 from confirmed_removed removed where removed.item_digest = r.item_digest)
), detached as (
  -- Attached receipts survive some local Item deletions. A duplicate receipt
  -- can also show that a formerly saved Item existed. Count each known provider
  -- identity once per recorded environment, even if multiple receipts remain.
  select r.environment, count(distinct r.item_digest) as candidates
  from unresolved_receipts r
  where r.item_digest is not null
    and (r.closed_at is null or r.local_item_id is not null or r.terminal_reason = 'existing_item')
    and not exists (select 1 from saved s where s.environment = r.environment and s.item_digest = r.item_digest)
  group by r.environment
), open_exchanges as (
  select r.environment, count(*) filter (where r.item_digest is null) as unidentified,
    count(*) filter (where r.legacy) as legacy
  from unresolved_receipts r where r.local_item_id is null and r.closed_at is null
  group by r.environment
), unattributed as (
  -- Tombstones contain only a digest and a confirmation flag. Without a
  -- matching surviving row, their original environment cannot be assigned.
  select count(*) as unresolved_fences
  from mintea_plaid_escrow.removed_items retired
  where not retired.provider_confirmed
    and not exists (select 1 from confirmed_removed removed where removed.item_digest = retired.item_digest)
    and not exists (select 1 from saved s where s.item_digest = retired.item_digest)
    and not exists (select 1 from receipts r where r.item_digest = retired.item_digest)
), totals as (
  select jsonb_object_agg(e.environment, jsonb_build_object(
    'saved_item_candidates', coalesce(s.candidates, 0),
    'saved_items_with_confirmed_removal', coalesce(s.confirmed_removed, 0),
    'saved_candidates_with_disconnect_requested', coalesce(s.disconnect_requested, 0),
    'saved_candidates_with_setup_pending', coalesce(s.setup_pending, 0),
    'saved_candidates_without_linked_accounts', coalesce(s.without_linked_accounts, 0),
    'linked_financial_account_rows', coalesce(s.linked_accounts, 0),
    'saved_candidate_status', jsonb_build_object(
      'good', coalesce(s.good, 0), 'login_required', coalesce(s.login_required, 0),
      'pending_expiration', coalesce(s.pending_expiration, 0), 'error', coalesce(s.error, 0),
      'revoked', coalesce(s.revoked, 0)
    ),
    'known_detached_item_candidates', coalesce(d.candidates, 0),
    'unidentified_open_exchange_receipts', coalesce(o.unidentified, 0),
    'legacy_open_exchange_receipts', coalesce(o.legacy, 0)
  )) as by_environment
  from environments e
  left join saved_counts s using (environment)
  left join detached d using (environment)
  left join open_exchanges o using (environment)
)
select totals.by_environment || jsonb_build_object(
  'snapshot_utc', to_char(statement_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'unattributed_local_removal_fences', unattributed.unresolved_fences
) as bank_cost_reconciliation
from totals cross join unattributed;
-- end inventory query

commit;
