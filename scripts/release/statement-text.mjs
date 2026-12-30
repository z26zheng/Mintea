import { migrationDigest } from './migration-digest.mjs';

export const statementTextRelease = '20261230020000';
const release = statementTextRelease;
const migration = release + '_minimize_statement_card_numbers.sql';
const schema = 'mintea_statement_guard';
const alphabet = migrationDigest(migration, 'decimal_alphabet', schema);
const detector = migrationDigest(migration, 'contains_card', schema);
const trigger = migrationDigest(migration, 'check_transaction_text', schema);
const labels = migrationDigest(migration, 'check_ledger_label', schema);

// Old workers can synchronously write account names or merchant text and
// could stall a bank cursor at a rejected row. Drain them with the previous
// cutovers, before installing the storage checks. No new pause on fresh DBs.
export function statementCutoverWorkers({ populated, plan }) {
  if (!populated || plan.latest >= statementTextRelease) return [];
  return ['plaid-exchange', 'plaid-sync', 'plaid-webhook',
    ...(plan.latest >= '20261224100000' ? ['simplefin-connect'] : [])];
}

// Check metadata only. Never run the classifier on historical descriptions
// or send a sample through a hosted API during release verification.
export const statementTextGuardSql = `exists (
  select 1 from supabase_migrations.schema_migrations where version = '${release}'
) and exists (
  select 1 from pg_catalog.pg_namespace n
  where n.nspname = '${schema}'
    and n.nspowner = (select nspowner from pg_catalog.pg_namespace where nspname = 'mintea_deploy')
    and not exists (
      select 1 from pg_catalog.aclexplode(coalesce(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) a
      where a.grantee <> n.nspowner
    )
    and not exists (
      select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role_name)
      where has_schema_privilege(client.role_name, n.oid, 'USAGE,CREATE')
    )
    and not exists (
      select 1 from (values
        ('decimal_alphabet()', 'text'::regtype, 'i', 's', false, null, 'sql', '${alphabet}'),
        ('contains_card(text)', 'boolean'::regtype, 'i', 's', false, array['p_text'], 'plpgsql', '${detector}'),
        ('check_transaction_text()', 'trigger'::regtype, 'v', 'u', true, null, 'plpgsql', '${trigger}'),
        ('check_ledger_label()', 'trigger'::regtype, 'v', 'u', true, null, 'plpgsql', '${labels}')
      ) expected(signature, result_type, volatility, parallelism, definer, names, implementation, digest)
      where not exists (
        select 1 from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
        where p.oid = to_regprocedure('${schema}.' || expected.signature)
          and p.pronamespace = n.oid and p.proowner = n.nspowner and l.lanname = expected.implementation
          and p.prokind = 'f' and not p.proretset and not p.proleakproof and not p.proisstrict
          and p.provolatile::text = expected.volatility and p.proparallel::text = expected.parallelism
          and p.prosecdef = expected.definer and p.prorettype = expected.result_type
          and p.proconfig = array['search_path=""'] and p.pronargdefaults = 0 and p.provariadic = 0
          and p.proargnames is not distinct from expected.names and p.proargmodes is null
          and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and not exists (select from pg_catalog.pg_proc other where other.pronamespace = n.oid
            and other.proname = p.proname and other.oid <> p.oid)
          and not exists (select from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
            where a.grantee <> p.proowner)
          and not exists (
            select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role_name)
            where has_function_privilege(client.role_name, p.oid, 'EXECUTE')
          )
      )
    )
    and not exists (
      select from (values
        ('transactions', array['description','notes','original_description']),
        ('accounts', array['mask','name','official_name','subtype']),
        ('plaid_items', array['institution_name']),
        ('merchants', array['logo_url','name']),
        ('categories', array['name']),
        ('category_groups', array['name']),
        ('tags', array['name']),
        ('transaction_rules', array['match_description','name']),
        ('activity_saved_searches', array['name','settings'])
      ) expected(relation, fields)
      where not exists (
        select from pg_catalog.pg_trigger t join pg_catalog.pg_class ledger on ledger.oid = t.tgrelid
        where ledger.oid = to_regclass('public.' || expected.relation)
          and ledger.relkind = 'r' and ledger.relrowsecurity
          and t.tgname = expected.relation || '_guard_statement_card_numbers'
          and t.tgfoid = to_regprocedure('${schema}.' || case when expected.relation = 'transactions'
            then 'check_transaction_text()' else 'check_ledger_label()' end)
          and t.tgtype = 23 and t.tgenabled = 'O' and not t.tgisinternal
          and t.tgqual is null and t.tgnargs = 0 and t.tgconstraint = 0
          and array(
            select a.attname::text from unnest(t.tgattr) col(num) join pg_catalog.pg_attribute a
              on a.attrelid = ledger.oid and a.attnum = col.num and not a.attisdropped
            order by a.attname collate "C"
          ) = expected.fields
      )
    )
)`;
