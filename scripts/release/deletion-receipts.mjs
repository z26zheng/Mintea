const release = '20261228064000';
const migration = `${release}_private_account_deletion_receipts.sql`;
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')`;
export const bindingRelease = '20261228085000';
const bindingMigration = bindingRelease + '_bind_deletion_receipt_to_request.sql';
const bindingApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${bindingRelease}')`;
const functions = [
  ['public', 'prepare_account_deletion_with_receipt', 'uuid,text,text', 'p_user_id,p_review_revision,p_receipt_digest', 'jsonb', 'service_role'],
  ['public', 'check_account_deletion_receipt', 'text', 'p_receipt_token', 'boolean', 'anon'],
  ['mintea_account_deletion', 'record_outcome_receipt', '', '', 'trigger', ''],
];

export function deletionReceiptGuard(migrationDigest) {
  const expected = functions.map(([schema, name, args, names, result, caller]) =>
    `('${schema}.${name}(${args})','${names}','${result}'::regtype,'${caller}',
      case when ${bindingApplied} then '${migrationDigest(bindingMigration, name, schema)}'
        else '${migrationDigest(migration, name, schema)}' end)`
  ).join(',\n        ');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${release}' or ${applied})
    and (split_part(public.mintea_release_version(), '@', 1) < '${bindingRelease}' or ${bindingApplied})
    and (not ${bindingApplied} or ${applied})
    and (not ${applied} or (
      exists (
        select 1 from pg_catalog.pg_class t
        join pg_catalog.pg_namespace n on n.oid = t.relnamespace
        where t.oid = to_regclass('mintea_account_deletion.outcome_receipts') and t.relkind = 'r' and t.relrowsecurity
          and t.relowner = n.nspowner and t.relpersistence = 'p' and not t.relforcerowsecurity
          and not exists (select 1 from pg_catalog.pg_policy where polrelid = t.oid)
          and not exists (select 1 from (values ('anon'),('authenticated'),('service_role')) api(role)
            where has_schema_privilege(api.role, n.oid, 'USAGE,CREATE')
              or has_table_privilege(api.role, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              or has_any_column_privilege(api.role, t.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
          and (select count(*) from pg_catalog.pg_attribute a
            where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) = case when ${bindingApplied} then 4 else 2 end
          and not exists (select 1 from (values
              ('token_digest','text',true,false),('expires_at','timestamptz',not ${bindingApplied},false),
              ('pending_user_id','uuid',false,true),('is_confirmed','boolean',true,true)
            ) field(name,type,required,bound)
            where (not field.bound or ${bindingApplied}) and not exists (
              select 1 from pg_catalog.pg_attribute a where a.attrelid = t.oid and a.attname = field.name
                and a.atttypid = to_regtype(field.type) and a.attnotnull = field.required and not a.atthasdef
                and a.attnum > 0 and not a.attisdropped))
          and (not ${bindingApplied} or (
            exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = t.oid and c.contype = 'c'
              and c.convalidated and c.conname = 'outcome_receipts_state' and pg_get_constraintdef(c.oid) =
                'CHECK ((((pending_user_id IS NOT NULL) AND (expires_at IS NULL) AND (NOT is_confirmed)) OR ((pending_user_id IS NULL) AND (expires_at IS NOT NULL) AND isfinite(expires_at))))')
            and exists (
              select 1 from pg_catalog.pg_constraint c
              join pg_catalog.pg_attribute pending on pending.attrelid = c.conrelid and pending.attnum = c.conkey[1]
              join pg_catalog.pg_attribute request on request.attrelid = c.confrelid and request.attnum = c.confkey[1]
              where c.conrelid = t.oid and c.confrelid = to_regclass('public.account_deletion_requests')
                and c.contype = 'f' and c.convalidated and c.condeferrable and c.condeferred
                and c.confdeltype = 'a' and c.confupdtype = 'a' and cardinality(c.conkey) = 1
                and pending.attname = 'pending_user_id' and request.attname = 'user_id'
                and not exists (select 1 from pg_catalog.pg_trigger g
                  where g.tgconstraint = c.oid and g.tgenabled not in ('O','A'))
            )
            and exists (
              select 1 from pg_catalog.pg_index i join pg_catalog.pg_attribute a
                on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
              where i.indrelid = t.oid and i.indexrelid = to_regclass('mintea_account_deletion.outcome_receipts_pending_user')
                and i.indisvalid and i.indisready and i.indislive and not i.indisunique and i.indnatts = 1
                and a.attname = 'pending_user_id' and pg_get_expr(i.indpred,i.indrelid) = '(pending_user_id IS NOT NULL)'
            )
          ))
          and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = t.oid and c.contype = 'p'
            and c.convalidated and pg_get_constraintdef(c.oid) = 'PRIMARY KEY (token_digest)')
          and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = t.oid and c.contype = 'c'
            and c.convalidated and pg_get_constraintdef(c.oid) = 'CHECK ((token_digest ~ ''^[0-9a-f]{64}$''::text))')
      )
      and exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.account_deletion_requests')
        and a.attname = 'outcome_receipt_digests' and a.atttypid = 'text[]'::regtype and a.attnotnull and not a.attisdropped)
      and exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = to_regclass('public.account_deletion_requests')
        and c.contype = 'c' and c.convalidated
        and pg_get_constraintdef(c.oid) = 'CHECK ((cardinality(outcome_receipt_digests) <= 16))')
      and exists (
        select 1 from pg_catalog.pg_constraint c
        join pg_catalog.pg_attribute request on request.attrelid = c.conrelid and request.attnum = c.conkey[1]
        join pg_catalog.pg_attribute identity on identity.attrelid = c.confrelid and identity.attnum = c.confkey[1]
        where c.conrelid = to_regclass('public.account_deletion_requests') and c.confrelid = to_regclass('auth.users')
          and c.contype = 'f' and c.confdeltype = 'c' and c.convalidated and cardinality(c.conkey) = 1
          and request.attname = 'user_id' and identity.attname = 'id'
      )
      and exists (select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass('public.account_deletion_requests')
        and t.tgname = 'account_deletion_record_outcome_receipt' and t.tgtype = 9 and t.tgenabled in ('O','A')
        and t.tgfoid = to_regprocedure('mintea_account_deletion.record_outcome_receipt()') and not t.tgisinternal
        and t.tgqual is null and t.tgnargs = 0 and t.tgattr = ''::int2vector)
      and not exists (select 1 from (values
        ${expected}
      ) expected(signature,names,result,caller,digest)
      where not exists (
        select 1 from pg_catalog.pg_proc p join pg_catalog.pg_language lang on lang.oid = p.prolang
        where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f'
          and p.prosecdef and not p.proretset and not p.proisstrict and not p.proleakproof
          and p.proowner = (select relowner from pg_catalog.pg_class where oid = to_regclass('mintea_account_deletion.outcome_receipts'))
          and p.proargnames is not distinct from string_to_array(nullif(expected.names, ''), ',')
          and p.proargmodes is null and p.pronargdefaults = 0 and p.provariadic = 0 and p.proconfig = array['search_path=""']
          and lang.lanname = 'plpgsql' and p.provolatile = 'v' and p.prorettype = expected.result
          and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
          and has_function_privilege('service_role', p.oid, 'EXECUTE') = (expected.caller = 'service_role')
          and has_function_privilege('anon', p.oid, 'EXECUTE') = (expected.caller = 'anon')
          and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
          and not exists (select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
            where acl.grantee <> p.proowner and acl.privilege_type = 'EXECUTE'
              and (acl.is_grantable or acl.grantee is distinct from to_regrole(nullif(expected.caller, ''))::oid))
          and not exists (select 1 from pg_catalog.pg_proc other
            where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
      ))
    ))`;
}
