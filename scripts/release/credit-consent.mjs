// Check the login-bound credit workflow in the catalog without calling
// a provider or reading a consent record. Only the worker can operate it.
const release = '20261228061000';
const migration = `${release}_bind_credit_consent_to_login.sql`;
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${release}')`;
const claimArguments = ['uuid,uuid,text,text,uuid,text,text',
  'p_owner,p_session,p_mode,p_action,p_id,p_bureau,p_disclosure'];
const finishArguments = 'uuid,uuid,uuid,uuid,boolean,uuid,uuid,timestamptz';
const finishNames = 'p_owner,p_session,p_id,p_claim,p_ok,p_provider_user,p_connection_id,p_challenge_until';
const functions = [
  ['mintea_credit', 'allowed_mode', 'uuid,uuid', 'p_owner,p_session', 'text', 'sql', 'v', false],
  ['public', 'credit_report_status', 'uuid,uuid', 'p_owner,p_session', 'jsonb', 'plpgsql', 's', true],
  ['public', 'claim_credit_report_action', ...claimArguments, 'jsonb', 'plpgsql', 'v', true],
  // The old claim is the inner lock and reservation helper. A direct
  // service_role grant here would bypass the new login check.
  ['public', 'claim_credit_report_action_v1', ...claimArguments, 'jsonb', 'plpgsql', 'v', false,
    '20261222120100_one_time_credit_reports.sql', 'claim_credit_report_action'],
  // The existing eight-argument adapter forwards to the verified completion.
  ['public', 'finish_credit_report_action', finishArguments, finishNames, 'boolean', 'sql', 'v', true,
    '20261222120200_credit_report_recovery.sql'],
  ['public', 'finish_credit_report_action', finishArguments + ',text,text,boolean',
    finishNames + ',p_connect_outcome,p_cleanup_outcome,p_report_available',
    'boolean', 'plpgsql', 'v', true],
];

export function creditConsentGuard(migrationDigest) {
  const definitions = functions.map(([schema, name, args, names, result, language, volatility, worker,
    file = migration, originalName = name]) => {
    const types = args.split(',');
    const parameters = names.split(',').map((param, i) => param + ' ' + types[i]).join(', ');
    return `('${schema}.${name}(${args})', '${names}', '${result}'::regtype, '${language}', '${volatility}', ${worker},
      '${migrationDigest(file, originalName, schema, undefined, parameters)}')`;
  }).join(',\n      ');
  return `
    (split_part(public.mintea_release_version(), '@', 1) < '${release}' or ${applied})
    and (not ${applied} or (
      exists (
        select 1 from pg_catalog.pg_attribute a
        join pg_catalog.pg_class c on c.oid = a.attrelid
        where c.oid = to_regclass('mintea_credit.consents') and c.relkind = 'r' and c.relrowsecurity
          and a.attname = 'login_session_id' and a.atttypid = 'uuid'::regtype and a.attnum > 0
          and not a.attisdropped and not a.attnotnull and not a.atthasdef
          and not exists (select 1 from pg_catalog.pg_policy where polrelid = c.oid)
          and not exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role)
            where has_table_privilege(api.role, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
              or has_any_column_privilege(api.role, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
      ) and not exists (
        with declarations(signature, names, result, language, volatility, worker, digest) as (values
          ${definitions}
        )
        select 1 from declarations expected
        where not exists (
          select 1 from pg_catalog.pg_proc rpc
          join pg_catalog.pg_language lang on lang.oid = rpc.prolang
          where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f'
            and rpc.prosecdef and not rpc.proretset and not rpc.proisstrict and not rpc.proleakproof
            and rpc.proowner = (select relowner from pg_catalog.pg_class where oid = to_regclass('mintea_credit.consents'))
            and rpc.proargnames = string_to_array(expected.names, ',') and rpc.proargmodes is null
            and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and rpc.proconfig = array['search_path=""']
            and lang.lanname = expected.language and rpc.provolatile::text = expected.volatility
            and rpc.prorettype = expected.result
            and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
            and has_function_privilege('service_role', rpc.oid, 'EXECUTE') = expected.worker
            and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
            and not has_function_privilege('authenticated', rpc.oid, 'EXECUTE')
            and not exists (
              select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
              where acl.grantee <> rpc.proowner and acl.privilege_type = 'EXECUTE'
                and (acl.is_grantable or not (expected.worker and acl.grantee = 'service_role'::regrole::oid))
            )
            and not exists (select 1 from pg_catalog.pg_proc other
              where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname
                and not exists (select 1 from declarations d where to_regprocedure(d.signature) = other.oid))
        )
      )
    ))`;
}
