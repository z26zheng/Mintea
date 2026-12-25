const migration = '20261225141500_check_manual_transaction_move.sql';
const moveArgs = [
  ['p_id', 'uuid'], ['p_revision', 'timestamptz'],
  ['p_source_id', 'uuid'], ['p_source_revision', 'timestamptz'],
  ['p_destination_id', 'uuid'], ['p_destination_revision', 'timestamptz'],
  ['p_request_id', 'uuid'],
];
const functions = [
  ['move_manual_transaction', moveArgs, 'plpgsql', 'uuid', true],
  ['check_manual_transaction_move', moveArgs, 'sql', 'text', true],
  ['settle_manual_transaction_move', [...moveArgs, ['p_check_only', 'boolean']], 'plpgsql', 'text', false],
];

export function transactionMoveGuard(migrationDigest) {
  const rpcRows = functions.map(([name, args, language, result, callable]) => {
    const signature = `public.${name}(${args.map(([, type]) => type).join(',')})`;
    const names = args.map(([param]) => `'${param}'`).join(', ');
    const settings = callable ? `array['search_path=""']` : `array['search_path=""', 'TimeZone=UTC']`;
    return `('${signature}', array[${names}], '${language}', '${result}'::regtype, ${settings},
        '${migrationDigest(migration, name)}', ${callable})`;
  }).join(',\n      ');

  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225141500')
  and not exists (
    select 1 from (values
      ${rpcRows}
    ) as expected(signature, arg_names, language, return_type, settings, digest, callable)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure(expected.signature)
        and lang.lanname = expected.language and rpc.prokind = 'f' and rpc.provolatile = 'v'
        and rpc.prosecdef and not rpc.proisstrict and not rpc.proretset and not rpc.proleakproof
        and rpc.proparallel = 'u' and rpc.prorettype = expected.return_type
        and rpc.proargnames = expected.arg_names and rpc.proargmodes is null
        and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and rpc.proconfig = expected.settings
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.callable
        and (not expected.callable or has_function_privilege(rpc.proowner,
          to_regprocedure('public.settle_manual_transaction_move(uuid,timestamptz,uuid,timestamptz,uuid,timestamptz,uuid,boolean)'),
          'EXECUTE') is true)
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
          where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
            and (acl.is_grantable or not (expected.callable and acl.grantee = 'authenticated'::regrole::oid))
        )
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
    )
  )
  and exists (
    select 1 from pg_catalog.pg_class receipt
    join pg_catalog.pg_attribute transaction_id on transaction_id.attrelid = receipt.oid
      and transaction_id.attname = 'transaction_id'
    join pg_catalog.pg_attribute request_id on request_id.attrelid = receipt.oid
      and request_id.attname = 'request_id'
    join pg_catalog.pg_constraint primary_key on primary_key.conrelid = receipt.oid
      and primary_key.contype = 'p' and primary_key.convalidated and not primary_key.condeferrable
      and primary_key.conkey = array[transaction_id.attnum, request_id.attnum]
    join pg_catalog.pg_index primary_index on primary_index.indexrelid = primary_key.conindid
      and primary_index.indisprimary and primary_index.indisvalid
    join pg_catalog.pg_proc settlement on settlement.oid =
      to_regprocedure('public.settle_manual_transaction_move(uuid,timestamptz,uuid,timestamptz,uuid,timestamptz,uuid,boolean)')
      and settlement.proowner = receipt.relowner
    where receipt.oid = to_regclass('public.retired_manual_transaction_moves')
      and receipt.relkind = 'r' and receipt.relpersistence = 'p' and receipt.relrowsecurity and not receipt.relforcerowsecurity
      and transaction_id.atttypid = 'uuid'::regtype and request_id.atttypid = 'uuid'::regtype
      and exists (
        select 1 from pg_catalog.pg_policy gate
        where gate.polrelid = receipt.oid and gate.polname = 'financial_mfa_gate'
          and gate.polcmd = '*' and not gate.polpermissive and 'authenticated'::regrole::oid = any(gate.polroles)
          and regexp_replace(replace(pg_get_expr(gate.polqual, gate.polrelid),
            ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
            in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
          and regexp_replace(replace(pg_get_expr(gate.polwithcheck, gate.polrelid),
            ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
            in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
      )
      and not exists (
        select 1 from (values ('anon'), ('authenticated'), ('service_role')) as api(role_name)
        where has_table_privilege(api.role_name, receipt.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          or has_any_column_privilege(api.role_name, receipt.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
      )
      and exists (
        select 1 from pg_catalog.pg_constraint link
        join pg_catalog.pg_attribute transaction_key on transaction_key.attrelid = link.confrelid and transaction_key.attname = 'id'
        where link.conrelid = receipt.oid and link.contype = 'f' and link.convalidated and link.confdeltype = 'c'
          and link.conkey = array[transaction_id.attnum] and link.confkey = array[transaction_key.attnum]
          and link.confrelid = to_regclass('public.transactions')
      )
  )`;
}
