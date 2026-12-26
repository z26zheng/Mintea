// Check the applied migration with catalog reads only. In particular, never
// call an operator function or obtain a provider credential during a deploy.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const migration = '20261225081000_fence_plaid_exchange_cleanup.sql';
const sql = readFileSync(new URL('../../supabase/migrations/' + migration, import.meta.url), 'utf8')
  .replaceAll('\r\n', '\n');
const service = [
  'public.read_plaid_exchange_status(uuid,uuid,text,uuid,text)',
  'public.review_saved_plaid_exchange(uuid,uuid,text,uuid,text)',
  'public.finish_saved_plaid_exchange(uuid,uuid,text,uuid,text,text,text)',
  'public.begin_plaid_exchange(uuid,uuid,text,text,uuid,text)',
  'public.stage_plaid_exchange(uuid,text,uuid,text,text)',
  'public.attach_plaid_exchange(uuid,uuid,text,uuid,text,text,uuid,text)',
  'public.close_plaid_exchange_without_grant(uuid,text,uuid,text)',
  'public.record_plaid_disconnect_provider(uuid,uuid,uuid,uuid)',
  'public.record_account_deletion_disconnect(uuid,uuid)',
];
const privateFunctions = [
  'public.plaid_exchange_scope_is_current(uuid,uuid,text,uuid,text)',
  'public.guard_plaid_item_against_escrow_cleanup()',
  'public.guard_account_deletion_during_plaid_exchange()',
  'public.guard_unresolved_plaid_exchange_parent()',
  'public.preview_account_deletion(uuid)',
  'public.household_join_resource_blockers(uuid,uuid)',
  'mintea_plaid_escrow.item_requires_reconciliation(text)',
  'mintea_plaid_escrow.lock_saved_exchange_candidate(uuid,uuid,text,uuid)',
  'mintea_plaid_escrow.saved_exchange_selector(uuid,timestamptz)',
  'mintea_plaid_escrow.has_open_exchange(uuid,uuid,boolean)',
  'mintea_plaid_escrow.bump_review_id()',
  'mintea_plaid_escrow.retire_item(text,boolean)',
  'mintea_plaid_escrow.retire_deleted_item()',
  'mintea_plaid_escrow.review_exchange(uuid)',
  'mintea_plaid_escrow.resolve_reviewed_exchange(uuid,text,text,text,text)',
  'mintea_plaid_escrow.claim_reviewed_cleanup(uuid,text,text,text)',
  'mintea_plaid_escrow.finish_reviewed_cleanup(uuid,text,text,text)',
];
const readers = ['public.preview_family_exit(uuid)'];
const bodies = [...sql.matchAll(/create (?:or replace )?function ([\w.]+)\([\s\S]*?\)\s*returns([\s\S]*?)\bas \$\$([\s\S]*?)\$\$;/gi)];
const signatures = [...service, ...privateFunctions, ...readers];
if (bodies.length !== signatures.length) throw new Error('Update the bank authorization release checks for the changed functions.');
const functions = signatures.map(signature => {
  const matches = bodies.filter(([, name]) => signature.startsWith(name + '('));
  if (matches.length !== 1) throw new Error('Expected one definition for ' + signature);
  const [, , header, body] = matches[0];
  const digest = createHash('sha256').update(body).digest('hex');
  const definer = /security definer/i.test(header);
  const volatility = /\bimmutable\b/i.test(header) ? 'i' : /\bstable\b/i.test(header) ? 's' : 'v';
  const strict = /\bstrict\b/i.test(header);
  return `('${signature}', '${digest}', ${definer}, '${volatility}', ${strict}, ${service.includes(signature)}, ${readers.includes(signature)})`;
}).join(',\n      ');

export const plaidExchangeGuard = `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225081000')
  and to_regprocedure('public.close_plaid_exchange(uuid,text,uuid,boolean)') is null
  and not exists (
    select 1 from (values
      ${functions}
    ) as expected(signature, digest, definer, volatility, is_strict, worker, reader)
    where not exists (
      select 1 from pg_catalog.pg_proc p where p.oid = to_regprocedure(expected.signature)
        and p.prokind = 'f' and p.prosecdef = expected.definer and p.provolatile::text = expected.volatility
        and p.pronargdefaults = 0 and p.provariadic = 0 and p.proisstrict = expected.is_strict
        and p.proconfig = array['search_path=""']
        and encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = expected.digest
        and not has_function_privilege('anon', p.oid, 'EXECUTE')
        and has_function_privilege('authenticated', p.oid, 'EXECUTE') = expected.reader
        and has_function_privilege('service_role', p.oid, 'EXECUTE') = expected.worker
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
    )
  )
  and exists (
    select 1 from pg_catalog.pg_class r where r.oid = to_regclass('public.plaid_exchange_requests')
      and r.relkind = 'r' and r.relrowsecurity
      and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) as role(name)
        where has_table_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES')
          or has_any_column_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
      and not exists (
        select 1 from (values ('session_id', 'uuid'::regtype), ('membership_token', 'uuid'::regtype),
          ('staged_at', 'timestamptz'::regtype), ('legacy_closed_at', 'timestamptz'::regtype)) as expected(name, type_oid)
        where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = r.oid
          and a.attname = expected.name and a.atttypid = expected.type_oid and not a.attisdropped
          and not a.attnotnull and not a.atthasdef)
      )
      and exists (select 1 from pg_catalog.pg_attribute a
        join pg_catalog.pg_constraint c on c.conrelid = a.attrelid and c.conkey = array[a.attnum]
        where a.attrelid = r.oid and a.attname = 'review_id' and a.attnotnull and not a.attisdropped
          and a.atttypid = 'uuid'::regtype and c.contype = 'u' and c.convalidated)
      and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = r.oid
        and c.conname = 'plaid_exchange_cleanup_reservation' and c.contype = 'c' and c.convalidated)
      and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = r.oid
        and c.conname = 'plaid_exchange_receipt_origin' and c.contype = 'c' and c.convalidated)
      and exists (select 1 from pg_catalog.pg_index i where i.indrelid = r.oid
        and i.indexrelid = to_regclass('public.plaid_exchange_staged_item') and i.indisunique
        and i.indisvalid and i.indisready and i.indnkeyatts = 2
        and pg_get_indexdef(i.indexrelid, 1, true) = 'environment'
        and pg_get_indexdef(i.indexrelid, 2, true) = 'provider_item_id'
        and regexp_replace(lower(pg_get_expr(i.indpred, i.indrelid)), '[()[:space:]]', '', 'g')
          = 'provider_access_tokenisnotnullandnotreconciliation_required')
  )
  and not exists (
    select 1 from (values ('mintea_plaid_escrow.removed_items'),
      ('mintea_plaid_escrow.saved_exchange_confirmations')) as expected(name)
    where not exists (
      select 1 from pg_catalog.pg_class r where r.oid = to_regclass(expected.name)
        and r.relkind = 'r' and r.relrowsecurity
        and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) as role(name)
          where has_schema_privilege(role.name, r.relnamespace, 'USAGE, CREATE')
            or has_table_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES')
            or has_any_column_privilege(role.name, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
    )
  )
  and exists (
    select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass('mintea_plaid_escrow.saved_exchange_confirmations')
      and c.confrelid = to_regclass('public.plaid_exchange_requests') and c.contype = 'f'
      and c.confdeltype = 'c' and c.convalidated
      and pg_get_constraintdef(c.oid) like 'FOREIGN KEY (owner_user_id, token_fingerprint) REFERENCES %plaid_exchange_requests(owner_user_id, token_fingerprint) ON DELETE CASCADE'
  )
  and not exists (
    select 1 from (values
      ('auth.users', 'auth_user_wait_for_plaid_exchange', 'public.guard_unresolved_plaid_exchange_parent()', 11),
      ('public.households', 'household_wait_for_plaid_exchange', 'public.guard_unresolved_plaid_exchange_parent()', 11),
      ('public.plaid_items', 'plaid_item_keep_retirement_fence', 'mintea_plaid_escrow.retire_deleted_item()', 11),
      ('public.plaid_items', 'plaid_item_wait_for_escrow_cleanup', 'public.guard_plaid_item_against_escrow_cleanup()', 23),
      ('public.plaid_exchange_requests', 'plaid_exchange_review_changed', 'mintea_plaid_escrow.bump_review_id()', 19),
      ('public.account_deletion_requests', 'account_deletion_wait_for_plaid_exchange', 'public.guard_account_deletion_during_plaid_exchange()', 7)
    ) as expected(rel, name, handler, events) where not exists (
      select 1 from pg_catalog.pg_trigger g where g.tgrelid = to_regclass(expected.rel)
        and g.tgname = expected.name and g.tgfoid = to_regprocedure(expected.handler)
        and g.tgtype = expected.events and not g.tgisinternal and g.tgenabled in ('O', 'A')
        and (g.tgqual is not null) = (g.tgname = 'plaid_exchange_review_changed')
        and (select coalesce(array_agg(a.attname::text order by a.attname::text collate "C"), '{}'::text[])
          from pg_catalog.pg_attribute a where a.attrelid = g.tgrelid and a.attnum = any(g.tgattr))
          = case when g.tgname = 'plaid_item_wait_for_escrow_cleanup'
            then array['plaid_environment','plaid_item_id'] else '{}'::text[] end
    )
  )`;
