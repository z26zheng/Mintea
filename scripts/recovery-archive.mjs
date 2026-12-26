// Operator-only, outside the build and deployment workflow. See docs/RECOVERY_ARCHIVE.md.
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import project from './production-supabase.json' with { type: 'json' };
import { assertRecoveryManifestsMatch, captureRecoveryManifest } from './release/recovery-manifest.mjs';
import { assertCapturePaths, openRecoveryCopy, saveRecoveryCopy } from './release/recovery-archive.mjs';
import {
  assertIsolated, dumpSnapshot, isolatedDatabase, readSnapshot, restoreIsolated, sourceDatabase,
} from './release/recovery-postgres.mjs';

// Keep the runtime inventory inside the encrypted copy. Role passwords and
// connection configuration do not belong here. Recreate roles independently
// with logins disabled on the offline rehearsal cluster.
const inventorySql = `
  with covered as (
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
      datcollversion, pg_database_collation_actual_version(oid)) from pg_database
      where datname = current_database()) as locale,
    (select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'public') as public_owner,
    (select jsonb_agg(jsonb_build_array(e.extname, e.extversion, n.nspname) order by e.extname collate "C")
      from pg_extension e join pg_namespace n on e.extnamespace = n.oid) as extensions,
    (select jsonb_agg(jsonb_build_array(rolname, rolinherit, rolbypassrls, rolsuper)
      order by rolname collate "C") from pg_roles) as roles,
    (select coalesce(jsonb_agg(pair order by pair::text collate "C"), '[]'::jsonb) from (
      select jsonb_build_array(pg_get_userbyid(roleid), pg_get_userbyid(member),
        admin_option, inherit_option, set_option) as pair from pg_auth_members) as grants) as memberships,
    (select encode(sha256(convert_to(coalesce(jsonb_agg(item order by item::text collate "C"), '[]'::jsonb)::text,
      'UTF8')), 'hex') from definitions) as code,
    not exists (select from pg_largeobject_metadata) as no_large_objects
`;

async function runtimeInventory(query) {
  const [runtime] = await query(inventorySql);
  if (runtime?.major !== 17 || runtime.no_large_objects !== true || !Array.isArray(runtime.roles)
    || !Array.isArray(runtime.memberships) || !Array.isArray(runtime.locale)
    || runtime.locale.length !== 7 || runtime.locale[5] !== runtime.locale[6] || !runtime.public_owner
    || !Array.isArray(runtime.extensions) || !/^[a-f0-9]{64}$/.test(runtime.code ?? '')) {
    throw new Error('Unverified PostgreSQL runtime or out-of-scope large objects.');
  }
  return runtime;
}

async function snapshotDetails(query) {
  const manifest = await captureRecoveryManifest(query);
  return { manifest, runtime: await runtimeInventory(query) };
}

export function assertRuntimeReady(expected, actual) {
  // The empty rehearsal database will not yet have the archived routines or triggers.
  for (const key of ['major', 'locale', 'public_owner', 'extensions', 'roles', 'memberships', 'no_large_objects']) {
    if (!Object.hasOwn(expected, key) || !isDeepStrictEqual(expected[key], actual[key])) {
      throw new Error('Rehearsal role, extension or database prerequisites differ.');
    }
  }
}

export function compareRecoveryState(expected, actual) {
  assertRecoveryManifestsMatch(expected.manifest, actual.manifest);
  if (!isDeepStrictEqual(expected.runtime, actual.runtime)) throw new Error('Recovery runtime drift.');
}

export async function captureDatabase(source, paths) {
  assertCapturePaths(paths);
  let dump;
  try {
    const metadata = await readSnapshot(source, async query => {
      const [snapshot] = await query(`select pg_export_snapshot() as id, not pg_is_in_recovery() as primary_server,
        to_char(transaction_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as captured`);
      if (snapshot?.primary_server !== true) throw new Error('Expected the approved primary database.');
      const details = await snapshotDetails(query);
      dump = await dumpSnapshot(source, snapshot.id, details.manifest.schemas);
      // Sequences do not participate in snapshot isolation. Read them again after the copy.
      compareRecoveryState(details, await snapshotDetails(query));
      return { version: 1, project: project.projectRef, captured: snapshot.captured, ...details };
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
  const paths = { keyPath: env.MINTEA_RECOVERY_KEY_FILE, file: env.MINTEA_RECOVERY_ARCHIVE };
  if (operation === 'capture') {
    const captured = await captureDatabase(sourceDatabase(env, signal), paths);
    return 'Encrypted copy checked at ' + captured + '. Verify an isolated restore and final writes separately.';
  }
  if (!['check-local', 'restore-local', 'verify-local', 'compare-source'].includes(operation)) throw new Error('Unknown operation.');
  const { metadata, dump } = openRecoveryCopy(paths);
  try {
    if (metadata?.project !== project.projectRef || metadata.version !== 1 || metadata.manifest?.storageObjectsPresent !== false) {
      throw new Error('Wrong recovery target.');
    }
    assertRecoveryManifestsMatch(metadata.manifest, metadata.manifest);
    const local = operation !== 'compare-source';
    const target = local ? isolatedDatabase(env, signal) : sourceDatabase(env, signal);
    const checkRuntime = async query => assertRuntimeReady(metadata.runtime, await runtimeInventory(query));
    if (operation === 'check-local') {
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
  } catch {
    // Filesystem errors, SQL diagnostics and pg_dump output may all contain private information.
    console.error('Recovery check incomplete. Review private configuration, permissions, tool versions and snapshot coverage locally.');
    process.exitCode = 1;
  }
}
