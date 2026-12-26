// Operator-only, outside the build and deployment workflow. See docs/RECOVERY_ARCHIVE.md.
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import project from './production-supabase.json' with { type: 'json' };
import {
  assertRecoveryManifestsMatch, captureRecoveryManifest, readRecoveryCoverage, readRecoverySnapshotState, RecoveryCoverageError,
} from './release/recovery-manifest.mjs';
import { assertCapturePaths, openRecoveryCopy, saveRecoveryCopy, saveRecoveryPrerequisites } from './release/recovery-archive.mjs';
import {
  assertIsolated, checkRecoveryClients, dumpSnapshot, isolatedDatabase, readSnapshot, RecoveryPostgresError,
  restoreIsolated, sourceDatabase,
} from './release/recovery-postgres.mjs';

const archiveMetadataVersion = 3;

// Keep the runtime inventory inside the encrypted copy. Record only the
// recognized gateway setting outcome, never the value of an arbitrary setting.
const inventorySql = `
  with current_db as (
    select * from pg_database where datname = current_database()
  ), database_privileges as (
    select jsonb_build_array(pg_get_userbyid(g.grantor),
      case when g.grantee <> 0 then pg_get_userbyid(g.grantee) end,
      g.privilege_type, g.is_grantable) as item
    from current_db db cross join lateral aclexplode(coalesce(db.datacl, acldefault('d', db.datdba))) as g
  ), gateway_settings as (
    select setting, c.setrole, c.setdatabase
    from pg_db_role_setting c cross join unnest(c.setconfig) settings(setting)
    where c.setrole in (0, (select oid from pg_roles where rolname = 'authenticator'))
      and c.setdatabase in (0, (select oid from current_db))
      and split_part(setting, '=', 1) = 'pgrst.db_pre_request'
  ), global_defaults as (
    select jsonb_build_array(pg_get_userbyid(d.defaclrole), d.defaclobjtype, coalesce((
      select jsonb_agg(grant_item order by grant_item::text collate "C")
      from (
        select jsonb_build_array(pg_get_userbyid(g.grantor),
          case when g.grantee <> 0 then pg_get_userbyid(g.grantee) end,
          g.privilege_type, g.is_grantable) as grant_item
        from aclexplode(d.defaclacl) as g
      ) as grants
    ), '[]'::jsonb)) as item
    from pg_default_acl d where d.defaclnamespace = 0
  ), covered as (
    select oid, nspname from pg_namespace
    where nspname in ('public', 'auth', 'storage', 'supabase_migrations', 'bill_concierge')
      or starts_with(nspname::text, 'mintea_')
  ), definitions as (
    select jsonb_build_array('routine', p.oid::regprocedure::text, p.prokind, p.prosecdef,
      pg_get_userbyid(p.proowner), pg_get_functiondef(p.oid)) as item
    from pg_proc p join covered n on n.oid = p.pronamespace where p.prokind in ('p', 'f', 'w')
    union all
    select jsonb_build_array('routine grant', p.oid::regprocedure::text,
      pg_get_userbyid(a.grantor), case when a.grantee <> 0 then pg_get_userbyid(a.grantee) end,
      a.privilege_type, a.is_grantable)
    from pg_proc p join covered n on n.oid = p.pronamespace
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    union all
    select jsonb_build_array('trigger', t.tgenabled, pg_get_triggerdef(t.oid, false))
    from pg_trigger t join pg_class r on r.oid = t.tgrelid
    join covered n on n.oid = r.relnamespace where not t.tgisinternal
  )
  select current_setting('server_version_num')::integer / 10000 as major,
    (select jsonb_build_array(datcollate, datctype, datlocprovider, datlocale, daticurules,
      datcollversion, pg_database_collation_actual_version(oid)) from current_db) as locale,
    (select pg_get_userbyid(datdba) from current_db) as database_owner,
    (select coalesce(jsonb_agg(item order by item::text collate "C"), '[]'::jsonb)
      from database_privileges) as database_acl,
    (select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'public') as public_owner,
    (select jsonb_agg(jsonb_build_array(e.extname, e.extversion, n.nspname) order by e.extname collate "C")
      from pg_extension e join pg_namespace n on e.extnamespace = n.oid) as extensions,
    (select jsonb_agg(jsonb_build_array(rolname, rolinherit, rolbypassrls, rolsuper)
      order by rolname collate "C") from pg_roles) as roles,
    (select coalesce(jsonb_agg(pair order by pair::text collate "C"), '[]'::jsonb) from (
      select jsonb_build_array(pg_get_userbyid(roleid), pg_get_userbyid(member),
        admin_option, inherit_option, set_option) as pair from pg_auth_members) as grants) as memberships,
    case when exists (select from gateway_settings where setting not in (
      'pgrst.db_pre_request=public.enforce_financial_mfa', 'pgrst.db_pre_request=')) then 'unsupported'
    else coalesce((select case setting
      when 'pgrst.db_pre_request=public.enforce_financial_mfa' then 'mintea_mfa'
      else 'absent'
    end from gateway_settings
    order by (setrole <> 0) desc, (setdatabase <> 0) desc limit 1), 'absent') end as gateway_hook,
    to_regprocedure('public.enforce_financial_mfa()') is not null as mfa_function_present,
    (select coalesce(jsonb_agg(item order by item::text collate "C"), '[]'::jsonb)
      from global_defaults) as global_default_acl,
    (select encode(sha256(convert_to(coalesce(jsonb_agg(item order by item::text collate "C"), '[]'::jsonb)::text,
      'UTF8')), 'hex') from definitions) as code,
    not exists (select from pg_largeobject_metadata) as no_large_objects
`;

// Messages constructed here use only fixed labels. Child processes and driver
// errors continue to receive the generic CLI diagnostic.
class RecoveryDiagnostic extends Error {}

export async function readRecoveryRuntime(query) {
  const [runtime] = await query(inventorySql);
  if (runtime?.major !== 17 || runtime.no_large_objects !== true || !Array.isArray(runtime.roles)
    || !Array.isArray(runtime.memberships) || !Array.isArray(runtime.locale)
    || runtime.locale.length !== 7 || runtime.locale[5] !== runtime.locale[6] || !runtime.public_owner
    || typeof runtime.database_owner !== 'string' || !runtime.database_owner || !Array.isArray(runtime.database_acl)
    || !Array.isArray(runtime.extensions) || !/^[a-f0-9]{64}$/.test(runtime.code ?? '')
    || !['absent', 'mintea_mfa', 'unsupported'].includes(runtime.gateway_hook)
    || typeof runtime.mfa_function_present !== 'boolean' || !Array.isArray(runtime.global_default_acl)) {
    throw new RecoveryDiagnostic('Unverified PostgreSQL runtime. Check the server version, database collation and large-object coverage.');
  }
  return runtime;
}

async function readSnapshotRuntime(query) {
  const runtime = await readRecoveryRuntime(query);
  if (runtime.gateway_hook !== (runtime.mfa_function_present ? 'mintea_mfa' : 'absent')) {
    throw gatewayMismatch();
  }
  return runtime;
}

async function verifyGatewayHistory(query, runtime) {
  if (!runtime.mfa_function_present) {
    const [state] = await query(`select exists (select from supabase_migrations.schema_migrations
      where version = '20261221002900') as mfa_migration_applied`);
    if (state?.mfa_migration_applied !== false) throw gatewayMismatch();
  }
}

async function snapshotDetails(query) {
  const runtime = await readSnapshotRuntime(query);
  const manifest = await captureRecoveryManifest(query);
  await verifyGatewayHistory(query, runtime);
  return { manifest, runtime };
}

function gatewayMismatch() {
  return new RecoveryDiagnostic('The source or restore has an unsupported or missing PostgREST MFA pre-request hook. Verify gateway configuration privately.');
}

const prerequisiteLabels = {
  major: 'PostgreSQL version', locale: 'database collation',
  database_owner: 'database ownership', database_acl: 'database privileges', public_owner: 'public schema ownership',
  extensions: 'installed extensions', roles: 'database roles', memberships: 'role memberships',
  no_large_objects: 'large-object coverage', gateway_hook: 'the PostgREST MFA pre-request hook',
  global_default_acl: 'global default privileges',
};

export function assertRuntimeReady(expected, actual) {
  // The hook can be configured on an empty rehearsal target before its routine
  // exists. Archived routine and trigger definitions are checked after restore.
  const differences = Object.entries(prerequisiteLabels).filter(([key]) => !expected || !actual ||
    !Object.hasOwn(expected, key) || !isDeepStrictEqual(expected[key], actual[key])).map(([, label]) => label);
  if (differences.length) {
    throw new RecoveryDiagnostic('Rehearsal prerequisites differ. Check ' + differences.join(', ') + '.');
  }
}

const text = value => typeof value === 'string';
const nullableText = value => value === null || text(value);
const flag = value => typeof value === 'boolean';

// Project the authenticated catalog values into a data-only file. Validate
// each tuple so unexpected archive fields cannot become part of the export.
function inventoryRows(rows, shape) {
  if (!Array.isArray(rows)) throw new Error('Invalid recovery prerequisites.');
  const fields = Object.entries(shape);
  return rows.map(row => {
    if (!Array.isArray(row) || row.length !== fields.length || !fields.every(([, valid], i) => valid(row[i]))) {
      throw new Error('Invalid recovery prerequisite entry.');
    }
    return Object.fromEntries(fields.map(([field], i) => [field, row[i]]));
  });
}

function describePrerequisites(runtime) {
  if (runtime?.major !== 17 || !text(runtime.database_owner) || !runtime.database_owner
    || !text(runtime.public_owner) || runtime.no_large_objects !== true
    || !flag(runtime.mfa_function_present)
    || runtime.gateway_hook !== (runtime.mfa_function_present ? 'mintea_mfa' : 'absent')) {
    throw new Error('Unverified recovery prerequisites.');
  }
  const [collation] = inventoryRows([runtime.locale], {
    collate: text, ctype: text, provider: text, locale: nullableText, icuRules: nullableText,
    version: nullableText, actualVersion: nullableText,
  });
  if (collation.version !== collation.actualVersion) throw new Error('Unverified database collation.');
  const privilegeFields = { grantor: text, grantee: nullableText, privilege: text, grantable: flag };
  return {
    version: 2,
    postgresqlMajor: runtime.major,
    encoding: 'UTF8',
    collation,
    databaseOwner: runtime.database_owner,
    databasePrivileges: inventoryRows(runtime.database_acl, privilegeFields),
    publicSchemaOwner: runtime.public_owner,
    postgrestPreRequest: runtime.gateway_hook,
    extensions: inventoryRows(runtime.extensions, { name: text, version: text, schema: text }),
    roles: inventoryRows(runtime.roles, { name: text, inherit: flag, bypassRls: flag, superuser: flag }),
    memberships: inventoryRows(runtime.memberships, { role: text, member: text, admin: flag, inherit: flag, set: flag }),
    globalDefaultPrivileges: inventoryRows(runtime.global_default_acl,
      { role: text, objectType: text, grants: Array.isArray }).map(({ role, objectType, grants }) => ({
      role,
      objectType,
      grants: inventoryRows(grants, privilegeFields),
    })),
  };
}

export function compareRecoveryState(expected, actual) {
  assertRuntimeReady(expected.runtime, actual.runtime);
  if (!isDeepStrictEqual(expected.runtime, actual.runtime)) {
    throw new RecoveryDiagnostic('Recovery runtime differs. Check routine and trigger definitions.');
  }
  assertRecoveryManifestsMatch(expected.manifest, actual.manifest);
}

async function exportPrimarySnapshot(query) {
  const [snapshot] = await query(`select pg_export_snapshot() as id, not pg_is_in_recovery() as primary_server,
    to_char(transaction_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as captured`);
  if (snapshot?.primary_server !== true) throw new RecoveryDiagnostic('Expected the approved primary database.');
  if (typeof snapshot.id !== 'string' || !snapshot.id) throw new RecoveryDiagnostic('Could not verify the exported recovery snapshot.');
  return snapshot;
}

export async function checkRecoverySource(source) {
  checkRecoveryClients(source);
  let stage = 'export';
  try {
    await readSnapshot(source, async query => {
      const { id } = await exportPrimarySnapshot(query);
      const [backend, , snapshot] = await readRecoverySnapshotState(query);
      stage = 'import';
      await readSnapshot(source, async imported => {
        const [otherBackend, , otherSnapshot] = await readRecoverySnapshotState(imported);
        if (otherBackend === backend || otherSnapshot !== snapshot) {
          throw new RecoveryDiagnostic('A separate read-only session could not verify the exported recovery snapshot.');
        }
        stage = 'coverage';
        const runtime = await readSnapshotRuntime(imported);
        await readRecoveryCoverage(imported);
        await verifyGatewayHistory(imported, runtime);
      }, { importSnapshot: id });
    });
  } catch (error) {
    if (error instanceof RecoveryDiagnostic || error instanceof RecoveryCoverageError || error instanceof RecoveryPostgresError) {
      throw error;
    }
    throw new RecoveryDiagnostic({
      export: 'Could not open the approved PostgreSQL connection and export a read-only snapshot. Check network, TLS and role authentication.',
      import: 'Could not import the snapshot in a second read-only connection. Verify session pooling and connection capacity.',
      coverage: 'Could not verify the source catalog and Storage coverage using the approved recovery reader.',
    }[stage]);
  }
}

export async function captureDatabase(source, paths) {
  assertCapturePaths(paths);
  let dump;
  try {
    const metadata = await readSnapshot(source, async query => {
      const snapshot = await exportPrimarySnapshot(query);
      const details = await snapshotDetails(query);
      dump = await dumpSnapshot(source, snapshot.id, details.manifest.schemas);
      // Sequences do not participate in snapshot isolation. Read them again after the copy.
      compareRecoveryState(details, await snapshotDetails(query));
      return { version: archiveMetadataVersion, project: project.projectRef, captured: snapshot.captured, ...details };
    });
    source.signal?.throwIfAborted();
    saveRecoveryCopy(paths, metadata, dump);
    const reopened = openRecoveryCopy(paths);
    try {
      if (!reopened.dump.equals(dump) || !isDeepStrictEqual(reopened.metadata, metadata)) throw new Error('Readback failed.');
    } finally {
      reopened.dump.fill(0);
    }
    return metadata.captured;
  } finally {
    dump?.fill(0);
  }
}

export async function verifyDatabase(target, expected, local) {
  return readSnapshot(target, async query => {
    if (local) await assertIsolated(query, target, false);
    else {
      const [state] = await query('select not pg_is_in_recovery() as primary_server');
      if (state?.primary_server !== true) throw new Error('Expected the approved primary database.');
    }
    compareRecoveryState(expected, await snapshotDetails(query));
  });
}

export async function runRecovery(operation, env, signal) {
  signal?.throwIfAborted();
  if (operation === 'check-source') {
    await checkRecoverySource(sourceDatabase(env, signal));
    return 'Source checks passed. PostgreSQL 17 clients are available, a second read-only session imported the snapshot, covered tables and sequences allow unfiltered reads, and the Storage object catalog is empty. No archive was created.';
  }
  const paths = { keyPath: env.MINTEA_RECOVERY_KEY_FILE, file: env.MINTEA_RECOVERY_ARCHIVE };
  if (operation === 'capture') {
    const captured = await captureDatabase(sourceDatabase(env, signal), paths);
    return 'Encrypted copy checked at ' + captured + '. Verify an isolated restore and final writes separately.';
  }
  if (!['export-prerequisites', 'check-local', 'restore-local', 'verify-local', 'compare-source'].includes(operation)) {
    throw new Error('Unknown operation.');
  }
  const { metadata, dump } = openRecoveryCopy(paths);
  try {
    if (metadata?.project !== project.projectRef || metadata.manifest?.storageObjectsPresent !== false) {
      throw new Error('Wrong recovery target.');
    }
    if (metadata.version !== archiveMetadataVersion) {
      throw new RecoveryDiagnostic('This archive lacks current gateway or privilege coverage. Use a verified copy with the current recovery checks.');
    }
    assertRecoveryManifestsMatch(metadata.manifest, metadata.manifest);
    if (operation === 'export-prerequisites') {
      signal?.throwIfAborted();
      saveRecoveryPrerequisites(env.MINTEA_RECOVERY_PREREQUISITES_FILE, describePrerequisites(metadata.runtime));
      return 'Saved the private restore prerequisites.';
    }
    const local = operation !== 'compare-source';
    const target = local ? isolatedDatabase(env, signal) : sourceDatabase(env, signal);
    const checkRuntime = async query => assertRuntimeReady(metadata.runtime, await readRecoveryRuntime(query));
    if (operation === 'check-local') {
      checkRecoveryClients(target);
      await readSnapshot(target, async query => {
        await assertIsolated(query, target, true);
        await checkRuntime(query);
      });
      return 'Rehearsal prerequisites match. The archive has not been restored.';
    }
    if (operation === 'restore-local') await restoreIsolated(env, dump, checkRuntime, signal);
    await verifyDatabase(target, metadata, local);
    return local ? 'Isolated restore matches the covered snapshot. Verify application access and managed services separately.'
      : 'Current source snapshot matches the covered copy. This observation cannot establish continuous write coverage.';
  } finally {
    dump.fill(0);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => controller.abort());
  try {
    if (process.argv.length !== 3) throw new Error('Expected one operation.');
    console.log(await runRecovery(process.argv[2], process.env, controller.signal));
  } catch (error) {
    // Filesystem errors, SQL diagnostics and pg_dump output may all contain private information.
    const safe = error instanceof RecoveryDiagnostic || error instanceof RecoveryCoverageError || error instanceof RecoveryPostgresError;
    console.error(safe ? error.message
      : 'Recovery check incomplete. Review private configuration, permissions, tool versions and snapshot coverage locally.');
    process.exitCode = 1;
  }
}
