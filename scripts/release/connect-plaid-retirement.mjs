const release = '20261228050000';
const migration = `${release}_reconcile_lapsed_connect_plaid.sql`;
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')`;

const privateSchema = 'mintea_connect_retirement';
const routines = [
  ['remember_paid_exchange', '', 'trigger', privateSchema],
  ['remember_paid_item', '', 'trigger', privateSchema],
  ['paid_time_remains', 'uuid', 'boolean', privateSchema],
  ['checkout_open', 'uuid', 'boolean', privateSchema],
  ['terminal_evidence', 'uuid,timestamptz', 'boolean', privateSchema],
  ['billing_changed', '', 'trigger', privateSchema],
  ['sales_ready', '', 'boolean', privateSchema],
  ['sweep_connect_plaid_retirement', '', 'timestamptz'],
  ['list_connect_plaid_retirement', '', 'record'],
  ['approve_connect_plaid_retirement', 'uuid', 'boolean'],
  ['claim_connect_plaid_retirement', 'uuid', 'record'],
  ['finish_connect_plaid_retirement', 'uuid,uuid,boolean', 'text'],
  ['retain_connect_plaid_after_review', 'uuid,uuid', 'boolean'],
  ['confirm_connect_plaid_retirement_monitor', 'timestamptz', 'boolean'],
];

export function connectPlaidRetirementGuard(migrationDigest) {
  const expected = routines.map(([name, args, result, schema = 'public']) =>
    `('${schema}.${name}(${args})', '${result}'::regtype, ${schema === 'public'}, ${result === 'record'},
      '${migrationDigest(migration, name, schema)}')`).join(',\n');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${release}' or ${applied})
    and (not ${applied} or (
      exists (select 1 from pg_namespace n where n.nspname = '${privateSchema}'
        and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
          where has_schema_privilege(client.role, n.oid, 'USAGE, CREATE'))
        and not exists (select 1 from (values ('paid_exchanges'), ('jobs'), ('monitor')) expected(name)
          where not exists (select 1 from pg_class r where r.relnamespace = n.oid and r.relname = expected.name
            and r.relkind = 'r' and r.relrowsecurity and r.relowner = n.nspowner
            and not exists (select 1 from pg_policy p where p.polrelid = r.oid)
            and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
              where has_table_privilege(client.role, r.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                or has_any_column_privilege(client.role, r.oid, 'SELECT, INSERT, UPDATE, REFERENCES')))))
      and not exists (select 1 from (values ${expected}) expected(signature, result, worker, tabular, digest)
        where not exists (select 1 from pg_proc p where p.oid = to_regprocedure(expected.signature)
          and p.proowner = (select nspowner from pg_namespace where nspname = '${privateSchema}')
          and p.prokind = 'f' and p.prorettype = expected.result and p.proretset = expected.tabular and p.prosecdef = expected.worker
          and p.proconfig = array['search_path=""'] and p.pronargdefaults = 0
          and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) client(role)
            where has_function_privilege(client.role, p.oid, 'EXECUTE') <> (expected.worker and client.role = 'service_role')
              or has_function_privilege(client.role, p.oid, 'EXECUTE WITH GRANT OPTION'))))
      and not exists (select 1 from (values
        ('public.plaid_exchange_requests', 'connect_remember_paid_exchange', 'remember_paid_exchange', 5, array[]::text[]),
        ('public.plaid_exchange_requests', 'connect_remember_paid_item', 'remember_paid_item', 17, array['local_item_id']),
        ('mintea_billing.subscriptions', 'connect_retirement_billing_changed', 'billing_changed', 23,
          array['status','paid_through','grace_through','provider_closed'])
        ) expected(relation, name, routine, trigger_type, watched)
        where not exists (select 1 from pg_trigger t where t.tgrelid = to_regclass(expected.relation)
          and t.tgname = expected.name and t.tgtype = expected.trigger_type and t.tgenabled in ('O','A')
          and not t.tgisinternal and t.tgqual is null and t.tgnargs = 0
          and t.tgconstraint = 0 and not t.tgdeferrable and not t.tginitdeferred
          and t.tgoldtable is null and t.tgnewtable is null
          and expected.watched = array(
            select a.attname::text from unnest(t.tgattr) with ordinality col(num,pos)
            join pg_catalog.pg_attribute a on a.attrelid = t.tgrelid and a.attnum = col.num and not a.attisdropped
            order by col.pos)
          and t.tgfoid = to_regprocedure('${privateSchema}.' || expected.routine || '()')))
    ))
  `;
}
