import { createHash } from 'node:crypto';

// Apply these settings on the same connection after BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY.
export const recoverySnapshotSettingsSql = `
set local search_path = pg_catalog, pg_temp;
set local row_security = off;
set local timezone = 'UTC';
set local datestyle = 'ISO, YMD';
set local intervalstyle = 'postgres';
set local extra_float_digits = 3;
set local bytea_output = 'hex';
set local lc_monetary = 'C';
`;

const snapshotSql = `
  select current_setting('server_version_num')::integer between 170000 and 179999
    and current_setting('server_encoding') = 'UTF8'
    and current_setting('transaction_isolation') = 'repeatable read'
    and current_setting('transaction_read_only') = 'on'
    and current_setting('search_path') = 'pg_catalog, pg_temp'
    and current_setting('row_security') = 'off'
    and current_setting('TimeZone') = 'UTC'
    and current_setting('DateStyle') = 'ISO, YMD'
    and current_setting('IntervalStyle') = 'postgres'
    and current_setting('extra_float_digits') = '3'
    and current_setting('bytea_output') = 'hex'
    and current_setting('lc_monetary') = 'C' as compatible,
    pg_backend_pid()::text as backend, transaction_timestamp()::text as started,
    pg_current_snapshot()::text as snapshot
`;

const catalogSql = `
  with schemas as (
    select oid, nspname::text as name, nspowner, nspacl
    from pg_namespace
    where nspname in ('public', 'auth', 'storage', 'supabase_migrations', 'bill_concierge')
      or starts_with(nspname::text, 'mintea_')
  ), relations as (
    select relation.*, schemas.name as schema_name, relation.relname::text as relation_name
    from pg_class as relation join schemas on schemas.oid = relation.relnamespace
  ), named_types as (
    select data_type.*, schemas.name as schema_name, typname::text as type_name
    from pg_type as data_type join schemas on schemas.oid = data_type.typnamespace
    where typtype in ('d', 'e')
      or exists (select from relations where oid = typrelid and relkind = 'c')
  ), columns as (
    select relation.schema_name, relation.relation_name, column_info.*, default_info.adbin
    from relations as relation
    join pg_attribute as column_info on column_info.attrelid = relation.oid
    left join pg_attrdef as default_info
      on default_info.adrelid = relation.oid and default_info.adnum = column_info.attnum
    where relation.relkind in ('r', 'p', 'v', 'c') and column_info.attnum > 0 and not column_info.attisdropped
  ), collations as (
    select collation_info.*, collation_schema.nspname as schema_name
    from pg_collation as collation_info
    join pg_namespace as collation_schema on collation_schema.oid = collation_info.collnamespace
    where exists (select from schemas where oid = collnamespace)
      or exists (select from columns where attcollation = collation_info.oid)
      or exists (select from named_types where typcollation = collation_info.oid)
  ), privileges as (
    select jsonb_build_array('schema', schemas.name) as object_key, access.*
    from schemas cross join lateral aclexplode(coalesce(nspacl, acldefault('n', nspowner))) as access
    union all
    select jsonb_build_array('relation', schema_name, relation_name), access.*
    from relations cross join lateral aclexplode(coalesce(relacl,
      acldefault(case when relkind = 'S' then 's' else 'r' end::"char", relowner))) as access
    where relkind in ('r', 'p', 'v', 'S')
    union all
    select jsonb_build_array('type', schema_name, type_name), access.*
    from named_types
    cross join lateral aclexplode(coalesce(typacl, acldefault('T', typowner))) as access
    union all
    select jsonb_build_array('column', schema_name, relation_name, attname), access.*
    from columns cross join lateral aclexplode(attacl) as access
    union all
    select jsonb_build_array('schema default privileges', schemas.name, pg_get_userbyid(d.defaclrole), d.defaclobjtype), access.*
    from schemas join pg_default_acl d on d.defaclnamespace = schemas.oid
    cross join lateral aclexplode(d.defaclacl) as access
  ), policies as (
    select schema_name, relation_name, pg_policy.*
    from relations join pg_policy on pg_policy.polrelid = relations.oid
  ), role_refs as (
    select nspowner as oid from schemas
    union select relowner from relations
    union select typowner from named_types
    union select collowner from collations
    union select grantor from privileges
    union select grantee from privileges
    union select unnest(polroles) from policies
  ), sequenced_columns as (
    select sequence.schema_name, sequence.relation_name, referenced_schema.nspname as table_schema,
      referenced_table.relname as table_name, referenced_column.attname as column_name, dependency.deptype
    from relations as sequence
    join pg_depend as dependency on dependency.classid = 'pg_class'::regclass and dependency.objid = sequence.oid
      and dependency.refclassid = 'pg_class'::regclass and dependency.refobjsubid > 0 and dependency.deptype in ('a', 'i')
    join pg_class as referenced_table on referenced_table.oid = dependency.refobjid
    join pg_namespace as referenced_schema on referenced_schema.oid = referenced_table.relnamespace
    join pg_attribute as referenced_column
      on referenced_column.attrelid = referenced_table.oid and referenced_column.attnum = dependency.refobjsubid
    where sequence.relkind = 'S'
  ), inheritance as (
    select parent_schema.nspname as parent_schema, parent.relname as parent_name,
      child_schema.nspname as child_schema, child.relname as child_name, inhseqno, inhdetachpending,
      exists (select from schemas where oid = parent.relnamespace) as parent_covered,
      exists (select from schemas where oid = child.relnamespace) as child_covered
    from pg_inherits join pg_class as parent on parent.oid = inhparent
    join pg_namespace as parent_schema on parent_schema.oid = parent.relnamespace
    join pg_class as child on child.oid = inhrelid
    join pg_namespace as child_schema on child_schema.oid = child.relnamespace
  ), metadata as (
    select jsonb_build_array('schema', name, pg_get_userbyid(nspowner)) as item from schemas
    union all
    select jsonb_build_array('relation', schema_name, relation_name, relkind, relpersistence,
      pg_get_userbyid(relowner), relrowsecurity, relforcerowsecurity, relreplident,
      (select jsonb_agg(option order by option collate "C") from unnest(reloptions) as config(option)),
      case when relkind = 'v' then pg_get_viewdef(oid, false) end,
      case when relkind = 'p' then pg_get_partkeydef(oid) end,
      pg_get_expr(relpartbound, oid, false))
    from relations
    union all
    select jsonb_build_array('columns', columns.schema_name, relation_name, jsonb_agg(jsonb_build_array(
      attname, format_type(atttypid, atttypmod), attnotnull, attidentity, attgenerated,
      collations.schema_name, collname, pg_get_expr(adbin, attrelid, false)) order by attnum))
    from columns left join collations on collations.oid = attcollation
    group by columns.schema_name, relation_name
    union all
    select jsonb_build_array('type', named_types.schema_name, type_name, typtype, pg_get_userbyid(typowner),
      case when typtype = 'e' then (
        select jsonb_agg(enumlabel order by enumsortorder) from pg_enum where enumtypid = named_types.oid
      ) end,
      case when typtype = 'd' then jsonb_build_array(format_type(typbasetype, typtypmod), typnotnull,
        coalesce(pg_get_expr(typdefaultbin, 0, false), typdefault), collations.schema_name, collname) end)
    from named_types left join collations on collations.oid = typcollation
    union all
    select jsonb_build_array('domain constraint', schema_name, type_name, conname, convalidated,
      pg_get_constraintdef(pg_constraint.oid, false))
    from named_types join pg_constraint on contypid = named_types.oid
    where typtype = 'd'
    union all
    select jsonb_build_array('collation', schema_name, collname, pg_get_userbyid(collowner), collprovider,
      collisdeterministic, collencoding, collcollate, collctype, colllocale, collicurules, collversion,
      case when collprovider <> 'd' then pg_collation_actual_version(oid) end)
    from collations
    union all
    select jsonb_build_array('grant', object_key, pg_get_userbyid(grantor),
      case when grantee <> 0 then pg_get_userbyid(grantee) end, privilege_type, is_grantable)
    from privileges
    union all
    select jsonb_build_array('policy', schema_name, relation_name, polname, polcmd, polpermissive,
      (select jsonb_agg(role_name order by role_name collate "C" nulls first) from (
        select case when role_oid <> 0 then pg_get_userbyid(role_oid)::text end as role_name
        from unnest(polroles) as assigned(role_oid)
      ) as names), pg_get_expr(polqual, polrelid, false), pg_get_expr(polwithcheck, polrelid, false))
    from policies
    union all
    select jsonb_build_array('sequence', schema_name, relation_name, format_type(seqtypid, null),
      seqstart, seqincrement, seqmin, seqmax, seqcache, seqcycle)
    from relations join pg_sequence on seqrelid = relations.oid
    union all
    select jsonb_build_array('sequence ownership', schema_name, relation_name, table_schema, table_name, column_name, deptype)
    from sequenced_columns
    union all
    select jsonb_build_array('inheritance', parent_schema, parent_name, child_schema, child_name, inhseqno, inhdetachpending)
    from inheritance where parent_covered and child_covered
    union all
    select jsonb_build_array('constraint', schema_name, relation_name, conname, convalidated, pg_get_constraintdef(pg_constraint.oid, false))
    from relations join pg_constraint on conrelid = relations.oid
    union all
    select jsonb_build_array('index', schema_name, relation_name, indisvalid, indisready, indisreplident,
      pg_get_indexdef(indexrelid, 0, false))
    from relations join pg_index on indexrelid = relations.oid
  )
  select (select coalesce(jsonb_agg(name), '[]'::jsonb) from schemas) as schemas,
    (select coalesce(jsonb_agg(pg_get_userbyid(oid)), '[]'::jsonb) from role_refs where oid <> 0) as roles,
    (select coalesce(jsonb_agg(jsonb_build_object('schema', schema_name, 'name', relation_name, 'kind', relkind)), '[]'::jsonb)
      from relations) as relations,
    exists (select from schemas where not has_schema_privilege(oid, 'USAGE')) as missing_usage,
    exists (select from relations where case
      when relkind = 'S' then not has_sequence_privilege(oid, 'SELECT')
      when relkind in ('r', 'p') then not has_table_privilege(oid, 'SELECT') else false end) as missing_select,
    exists (select from relations where relkind in ('r', 'p') and row_security_active(oid::regclass)) as active_rls,
    exists (select from inheritance where parent_covered <> child_covered or (parent_covered and inhdetachpending))
      or exists (select from sequenced_columns where not exists (select from schemas where name = table_schema))
      as unsupported_dependencies,
    (select encode(sha256(convert_to(coalesce(jsonb_agg(item order by item::text collate "C"), '[]'::jsonb)::text,
      'UTF8')), 'hex') from metadata) as metadata_digest
`;

// The psql adapter receives one compact result per table. The sort and aggregates
// operate on binary row digests, with fixed-size chunks to bound aggregation of row digests.
function tableDigestSql(relation) {
  return `
    with row_hashes as (
      select sha256(convert_to(row(recovery_row.*)::text, 'UTF8')) as digest
      from only ${relation} as recovery_row
    ), ordered as (
      select digest, (row_number() over (order by digest) - 1) / 4096 as chunk from row_hashes
    ), chunks as (
      select chunk, count(*) as rows, sha256(string_agg(digest, ''::bytea order by digest)) as digest
      from ordered group by chunk
    )
    select coalesce(sum(rows), 0)::text as row_count,
      encode(sha256(coalesce(string_agg(digest, ''::bytea order by chunk), ''::bytea)), 'hex') as digest
    from chunks
  `;
}

const requiredTables = [
  ['auth', 'users'], ['auth', 'identities'], ['storage', 'buckets'], ['storage', 'objects'],
  ['supabase_migrations', 'schema_migrations'],
];
const requiredSchemas = ['public', 'auth', 'storage', 'supabase_migrations'];
const manifestVersion = 2;
const tableKinds = new Set(['r', 'p']);
const relationKinds = new Set(['r', 'p', 'S', 'v', 'i', 'I', 'c']);
const digestPattern = /^[a-f0-9]{64}$/;
const unsignedInteger = /^(?:0|[1-9][0-9]*)$/;
const signedInteger = /^(?:0|-?[1-9][0-9]*)$/;

function validIdentifier(value) {
  // Keep identifiers safe through the SQL parser and a line-oriented psql adapter.
  return typeof value === 'string' && value.length > 0 && !/[\\\p{Cc}\p{Zl}\p{Zp}]/u.test(value);
}

function quotedIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"';
}

function coveredSchema(name) {
  return requiredSchemas.includes(name) || name === 'bill_concierge' || name.startsWith('mintea_');
}

function validNames(names) {
  return Array.isArray(names) && names.every(validIdentifier) && new Set(names).size === names.length;
}

function includesRequiredSchemas(schemas) {
  return requiredSchemas.every(schema => schemas.includes(schema));
}

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function unexpectedOutput() {
  return new Error('The recovery query returned unexpected output.');
}

async function singleRow(query, sql, keys) {
  let rows;
  try {
    rows = await query(sql);
  } catch {
    throw new Error('A read-only recovery query failed.');
  }
  if (!Array.isArray(rows) || rows.length !== 1 || !exactKeys(rows[0], keys)) throw unexpectedOutput();
  return rows[0];
}

export class RecoveryCoverageError extends Error {}

export async function readRecoverySnapshotState(query) {
  const row = await singleRow(query, snapshotSql, ['compatible', 'backend', 'started', 'snapshot']);
  if (typeof row.compatible !== 'boolean' || !['backend', 'started', 'snapshot'].every(key => typeof row[key] === 'string' && row[key])) {
    throw unexpectedOutput();
  }
  if (!row.compatible) throw new RecoveryCoverageError('Recovery verification requires a normalized PostgreSQL 17 read-only repeatable-read transaction.');
  return [row.backend, row.started, row.snapshot];
}

async function readCatalog(query) {
  const flags = ['missing_usage', 'missing_select', 'active_rls', 'unsupported_dependencies'];
  const row = await singleRow(query, catalogSql, ['schemas', 'roles', 'relations', 'metadata_digest', ...flags]);
  if (!validNames(row.schemas) || !row.schemas.every(coveredSchema) || !validNames(row.roles)
    || !Array.isArray(row.relations) || typeof row.metadata_digest !== 'string' || !digestPattern.test(row.metadata_digest)
    || !flags.every(flag => typeof row[flag] === 'boolean')) throw unexpectedOutput();
  if (row.missing_usage) throw new RecoveryCoverageError('The recovery reader lacks USAGE on a covered schema.');
  if (row.missing_select) throw new RecoveryCoverageError('The recovery reader lacks SELECT on a covered table or sequence.');
  if (row.active_rls) throw new RecoveryCoverageError('Row-level security can filter a covered recovery table.');
  if (row.unsupported_dependencies) throw new RecoveryCoverageError('A covered relation has an unsupported cross-schema or pending dependency.');

  const relations = new Map();
  for (const relation of row.relations) {
    if (!exactKeys(relation, ['schema', 'name', 'kind']) || !row.schemas.includes(relation.schema)
      || !validIdentifier(relation.name) || typeof relation.kind !== 'string') throw unexpectedOutput();
    if (!relationKinds.has(relation.kind)) throw new RecoveryCoverageError('The recovery inventory contains an unsupported relation type.');
    const qualifiedName = quotedIdentifier(relation.schema) + '.' + quotedIdentifier(relation.name);
    if (relations.has(qualifiedName)) throw unexpectedOutput();
    relations.set(qualifiedName, relation.kind);
  }
  if (!includesRequiredSchemas(row.schemas) || !requiredTables.every(([schema, table]) => tableKinds.has(relations.get(
    quotedIdentifier(schema) + '.' + quotedIdentifier(table))))) {
    throw new RecoveryCoverageError('Required application, Auth, Storage or migration catalog coverage is missing.');
  }
  return { schemas: row.schemas.toSorted(), roles: row.roles.toSorted(), relations, metadataDigest: row.metadata_digest };
}

async function sequenceState(query, relation) {
  const row = await singleRow(query, `select last_value::text, is_called from ${relation}`, ['last_value', 'is_called']);
  if (typeof row.last_value !== 'string' || !signedInteger.test(row.last_value) || typeof row.is_called !== 'boolean') {
    throw unexpectedOutput();
  }
  return [row.last_value, row.is_called];
}

// Storage acknowledgement belongs to the caller's separate verification of the backing bytes.
export async function readRecoveryCoverage(query, { storageObjectsVerified = false } = {}) {
  const catalog = await readCatalog(query);
  const storage = await singleRow(query,
    'select exists (select from storage.objects) as objects_present', ['objects_present']);
  if (typeof storage.objects_present !== 'boolean') throw unexpectedOutput();
  if (storage.objects_present && storageObjectsVerified !== true) {
    throw new RecoveryCoverageError('Nonempty Storage requires separate verification of backing object bytes.');
  }
  return { ...catalog, storageObjectsPresent: storage.objects_present };
}

export async function captureRecoveryManifest(query, options) {
  const started = await readRecoverySnapshotState(query);
  const { schemas, roles, relations, metadataDigest, storageObjectsPresent } = await readRecoveryCoverage(query, options);

  const digests = createHash('sha256');
  const sequenceStates = new Map();
  const relationOrder = [...relations.keys()].sort();
  for (const relation of relationOrder) {
    if (relations.get(relation) !== 'S') continue;
    sequenceStates.set(relation, await sequenceState(query, relation));
  }
  for (const relation of relationOrder) {
    if (!tableKinds.has(relations.get(relation))) continue;
    const row = await singleRow(query, tableDigestSql(relation), ['row_count', 'digest']);
    if (typeof row.row_count !== 'string' || !unsignedInteger.test(row.row_count)
      || typeof row.digest !== 'string' || !digestPattern.test(row.digest)) throw unexpectedOutput();
    digests.update(JSON.stringify(['table', relation, row.row_count, row.digest]));
  }
  for (const [relation, first] of sequenceStates) {
    const last = await sequenceState(query, relation);
    if (last[0] !== first[0] || last[1] !== first[1]) throw new Error('A sequence changed during recovery verification.');
    digests.update(JSON.stringify(['sequence', relation, ...first]));
  }
  const finished = await readRecoverySnapshotState(query);
  if (finished.some((value, index) => value !== started[index])) {
    throw new Error('The recovery snapshot transaction changed during verification.');
  }
  digests.update(JSON.stringify(['catalog', metadataDigest]));
  return { version: manifestVersion, schemas, roles, digest: digests.digest('hex'), storageObjectsPresent };
}

export function assertRecoveryManifestsMatch(source, restored) {
  for (const manifest of [source, restored]) {
    if (!exactKeys(manifest, ['version', 'schemas', 'roles', 'digest', 'storageObjectsPresent']) || manifest.version !== manifestVersion
      || !validNames(manifest.schemas) || !manifest.schemas.every(coveredSchema) || !includesRequiredSchemas(manifest.schemas)
      || !validNames(manifest.roles)
      || typeof manifest.digest !== 'string' || !digestPattern.test(manifest.digest)
      || typeof manifest.storageObjectsPresent !== 'boolean') throw new Error('A recovery manifest is invalid.');
  }
  if (source.digest !== restored.digest || source.storageObjectsPresent !== restored.storageObjectsPresent
    || JSON.stringify(source.schemas.toSorted()) !== JSON.stringify(restored.schemas.toSorted())
    || JSON.stringify(source.roles.toSorted()) !== JSON.stringify(restored.roles.toSorted())) {
    throw new Error('The restored database does not match the recovery manifest.');
  }
}
