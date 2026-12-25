const migration = '20261225143000_bound_manual_transaction_moves.sql';
const preparation = '20261225143500_guard_manual_move_preparation.sql';
const versionedMove = '20261225144000_version_manual_transaction_moves.sql';
const preview = 'preview_manual_transaction_move';
const reviewArgs = [
  ['p_id', 'uuid'], ['p_revision', 'timestamptz'],
  ['p_source_id', 'uuid'], ['p_source_revision', 'timestamptz'],
  ['p_destination_id', 'uuid'], ['p_destination_revision', 'timestamptz'],
];
const moveArgs = [...reviewArgs, ['p_request_id', 'uuid']];
const worker = 'process_manual_transaction_move';
const signatureFor = (name, args) => `public.${name}(${args.map(([, type]) => type).join(',')})`;
const workerSignature = signatureFor(worker, [...moveArgs, ['p_action', 'text']]);
const functions = [
  [preview, reviewArgs.slice(0, 2), 'sql', 'record', true, preparation],
  ['prepare_manual_transaction_move', [...reviewArgs, ['p_review_generation', 'integer']], 'plpgsql', 'uuid', true, preparation],
  ['move_manual_transaction', moveArgs, 'plpgsql', 'uuid', true, versionedMove],
  ['move_manual_transaction_v2', moveArgs, 'plpgsql', 'uuid', true, versionedMove],
  ['check_manual_transaction_move', moveArgs, 'sql', 'text', true],
  [worker, [...moveArgs, ['p_action', 'text']], 'plpgsql', 'text', false],
];

export function transactionMoveGuard(migrationDigest) {
  const rpcRows = functions.map(([name, args, language, result, callable, source = migration]) => {
    const outputs = name === preview
      ? ['source_id', 'source_revision', 'destination_id', 'destination_revision', 'review_generation'] : [];
    const names = [...args.map(([param]) => param), ...outputs].map((param) => `'${param}'`).join(', ');
    const settings = callable ? `array['search_path=""']` : `array['search_path=""', 'TimeZone=UTC']`;
    return `('${signatureFor(name, args)}', array[${names}], '${language}', '${result}'::regtype, ${settings},
        '${migrationDigest(source, name)}', ${callable}, ${name === preview})`;
  }).join(',\n      ');

  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261225141500')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225143000')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225143500')
  and exists (select 1 from supabase_migrations.schema_migrations where version = '20261225144000')
  and to_regclass('public.retired_manual_transaction_moves') is null
  and not exists (
    select 1 from pg_catalog.pg_proc obsolete
    where obsolete.pronamespace = 'public'::regnamespace and obsolete.proname = 'settle_manual_transaction_move'
  )
  and not exists (
    select 1 from (values
      ${rpcRows}
    ) as expected(signature, arg_names, language, return_type, settings, digest, callable, is_preview)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure(expected.signature)
        and lang.lanname = expected.language and rpc.prokind = 'f'
        and rpc.provolatile::text = case when expected.is_preview then 's' else 'v' end
        and rpc.prosecdef and not rpc.proisstrict and rpc.proretset = expected.is_preview and not rpc.proleakproof
        and rpc.proparallel = 'u' and rpc.prorettype = expected.return_type
        and rpc.proargnames = expected.arg_names
        and case when expected.is_preview then
          rpc.proargmodes = array['i','i','t','t','t','t','t']::"char"[]
          and rpc.proallargtypes = array['uuid'::regtype, 'timestamptz'::regtype, 'uuid'::regtype,
            'timestamptz'::regtype, 'uuid'::regtype, 'timestamptz'::regtype, 'integer'::regtype]::oid[]
          else rpc.proargmodes is null and rpc.proallargtypes is null end
        and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and rpc.proconfig = expected.settings
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.callable
        and (not expected.callable or has_function_privilege(rpc.proowner,
          to_regprocedure('${workerSignature}'), 'EXECUTE') is true)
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
    join pg_catalog.pg_proc worker on worker.oid = to_regprocedure('${workerSignature}')
      and worker.proowner = receipt.relowner
    where receipt.oid = to_regclass('public.manual_transaction_requests')
      and receipt.relkind = 'r' and receipt.relpersistence = 'p' and receipt.relrowsecurity and not receipt.relforcerowsecurity
      and exists (
        select 1 from pg_catalog.pg_attribute generation
        join pg_catalog.pg_attrdef def on def.adrelid = generation.attrelid and def.adnum = generation.attnum
        where generation.attrelid = receipt.oid and generation.attname = 'move_review_generation'
          and generation.atttypid = 'integer'::regtype and generation.attnotnull and not generation.attisdropped
          and generation.attidentity = '' and generation.attgenerated = '' and generation.atthasdef
          and pg_get_expr(def.adbin, def.adrelid) = '0'
      )
      and not exists (
        select 1 from (values ('pending_move_review', 'jsonb'::regtype), ('pending_move_expires_at', 'timestamptz'::regtype),
          ('last_move_review', 'jsonb'::regtype), ('last_move_revision', 'timestamptz'::regtype)) expected(column_name, data_type)
        where not exists (
          select 1 from pg_catalog.pg_attribute column_shape
          where column_shape.attrelid = receipt.oid and column_shape.attname = expected.column_name
            and column_shape.atttypid = expected.data_type and column_shape.atttypmod = -1
            and not column_shape.attisdropped and not column_shape.attnotnull and not column_shape.atthasdef
            and column_shape.attidentity = '' and column_shape.attgenerated = ''
        )
      )
      and exists (
        select 1 from pg_catalog.pg_constraint primary_key
        join pg_catalog.pg_index primary_index on primary_index.indexrelid = primary_key.conindid
          and primary_index.indisprimary and primary_index.indisvalid and primary_index.indisready
        where primary_key.conrelid = receipt.oid and primary_key.contype = 'p'
          and primary_key.convalidated and not primary_key.condeferrable
          and pg_get_constraintdef(primary_key.oid) = 'PRIMARY KEY (user_id, household_id, request_id)'
      )
      and exists (
        select 1 from pg_catalog.pg_constraint pair
        where pair.conrelid = receipt.oid and pair.conname = 'manual_transaction_requests_move_authorization_pair'
          and pair.contype = 'c' and pair.convalidated and not pair.connoinherit
          and regexp_replace(pg_get_expr(pair.conbin, pair.conrelid), '[[:space:]()]', '', 'g')
            = 'pending_move_reviewISNULL=pending_move_expires_atISNULL'
      )
      and exists (
        select 1 from pg_catalog.pg_policy gate
        where gate.polrelid = receipt.oid and gate.polname = 'financial_mfa_gate'
          and gate.polcmd = '*' and not gate.polpermissive and gate.polroles = array['authenticated'::regrole::oid]
          and regexp_replace(replace(pg_get_expr(gate.polqual, gate.polrelid),
            ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
            in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
          and regexp_replace(replace(pg_get_expr(gate.polwithcheck, gate.polrelid),
            ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
            in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
      )
      and not exists (
        select 1 from (values ('anon'), ('authenticated')) as api(role_name)
        where has_table_privilege(api.role_name, receipt.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          or has_any_column_privilege(api.role_name, receipt.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
      )
  )`;
}
