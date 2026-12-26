// A short-lived Family preview was applied between two notification releases.
// Preserve those records without ever offering the retired SQL to "db push".
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import project from '../production-supabase.json' with { type: 'json' };

const directory = new URL('../../supabase/', import.meta.url);
const canonical = readdirSync(new URL('migrations/', directory)).filter(name => name.endsWith('.sql')).sort();
export const canonicalVersions = canonical.map(name => name.slice(0, 14));
const bridge = '20260809000800';

// Unmodified SQL from aaf64e1f3334366d0204beb10be8eb50d5d329f1. Used for
// digest checks and disposable upgrade tests only. Never replay in production.
const archived = new Map([
  ['20260809000300_family_views.sql', 'ce26f0a57b95ea5609423180bf327637de2fcbf2b2bcd58ae83ce4765d3e2464'],
  ['20260809000400_family_owner_controls.sql', 'a93cbce4fb58051c5be6149cabb52f0672b41ab69ad8c4056219034ba081fa82'],
  ['20260809000500_family_collaboration_reconciled.sql', '52d722f0e8560c44ff8902f2a54790c98ae12294566814ec617f3df3f3a5f1f5'],
]);
export const legacyFiles = [...archived.keys()];
const legacyVersions = legacyFiles.map(name => name.slice(0, 14));
const mixed = [...canonicalVersions, ...legacyVersions].sort();
const digest = source => createHash('sha256').update(source).digest('hex');
const erasureSource = readFileSync(new URL('migrations/' + bridge + '_reconcile_legacy_family_schema.sql', directory), 'utf8')
  .replaceAll('\r\n', '\n').split('$redact$');
if (erasureSource.length !== 3) throw new Error('Unexpected Family erasure function.');
const signatures = [];
const previewRoutines = [];
for (const [file, expected] of archived) {
  const source = readFileSync(new URL('legacy-family/' + file, directory), 'utf8').replaceAll('\r\n', '\n');
  if (digest(source) !== expected) throw new Error('Unexpected historical Family SQL. Check the archive.');
  for (const [, name, parameters, options, body] of source.matchAll(
    /^create or replace function public\.(\w+)\(([^)]*)\)([\s\S]*?)^as \$\$([\s\S]*?)^\$\$;/gm,
  )) {
    const inputs = parameters.split(',').map(input => input.trim()).filter(Boolean).map(input => input.split(/\s+/));
    const identity = 'public.' + name + '(' + inputs.map(input => input[1]).join(',') + ')';
    const argNames = inputs.length ? "array['" + inputs.map(input => input[0]).join("','") + "']" : 'array[]::text[]';
    const defaults = inputs.filter(input => input[2] === 'default').length;
    const retired = !['set_account_sharing_defaults', 'transfer_candidates', 'link_transfer_pair', 'unlink_transfer_pair'].includes(name);
    signatures.push("('" + name + "', '" + digest(body) + "', " + retired + ")");
    previewRoutines.push(`('${name}', '${identity}', ${argNames}, ${defaults}, ${/security definer/i.test(options)}, ${retired}, '${digest(body)}')`);
  }
}
if (signatures.length !== 26 || !canonicalVersions.includes(bridge) || new Set(mixed).size !== mixed.length) {
  throw new Error('Unexpected legacy Family migration inputs.');
}

// Compare the stored bodies on the server. Only flags and versions leave PostgreSQL.
// A newly created project may not have a schema_migrations table yet.
export const historyCatalogSql = `
  with historical(name, digest, retired) as (values
    ${signatures.join(',\n    ')}
  ), bodies as (
    select n.nspname as schema, p.proname as name, p.oid,
      encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') as digest
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on p.pronamespace = n.oid
    where n.nspname in ('public', 'mintea_legacy_family') and p.proname in (select name from historical)
  ), archived_tables as (
    select c.oid, c.relrowsecurity from pg_catalog.pg_class c
    where c.relnamespace = to_regnamespace('mintea_legacy_family') and c.relkind = 'r'
      and c.relname in ('family_activity_events', 'budget_plan_contributions', 'transaction_review_assignees', 'budget_plan_authors')
  )
  select to_regclass('supabase_migrations.schema_migrations') is not null as ledger,
    to_regclass('public.notification_states') is not null as notification_states,
    to_regclass('public.notifications') is not null as notifications,
    to_regclass('public.family_activity_events') is not null as family_activity,
    to_regclass('public.budget_plan_contributions') is not null as contributions,
    to_regprocedure('public.current_view_account_ids(text)') is not null as family_views,
    exists(select from pg_catalog.pg_policies where schemaname = 'public' and tablename = 'accounts'
      and policyname = 'accounts_update_owner') as owner_controls,
    exists(select from bodies b join historical h using (name)
      where b.schema = 'public' and h.retired and
        (b.name not in ('financial_chart_series', 'net_worth_series') or b.digest = h.digest)) as public_legacy,
    not exists(select from historical h where not exists (
      select from bodies b where b.schema = 'public' and b.name = h.name and b.digest = h.digest
    )) as definitions_match,
    coalesce(has_table_privilege(current_user, to_regclass('auth.users'), 'TRIGGER'), false) as can_install_erasure,
    exists (
      select from pg_catalog.pg_trigger t join pg_catalog.pg_proc p on p.oid = t.tgfoid
      where t.tgrelid = to_regclass('auth.users') and t.tgname = 'auth_user_redact_legacy_family_activity'
        and t.tgtype = 11 and t.tgenabled = 'O' and not t.tgisinternal and t.tgnargs = 0 and t.tgqual is null
        and p.oid = to_regprocedure('mintea_legacy_family.redact_deleted_auth_user()') and p.prosecdef
        and p.proconfig = array['search_path=""', 'row_security=off']
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${digest(erasureSource[1])}'
        and not exists(select from (values ('anon'), ('authenticated'), ('service_role')) api(role_name)
          where has_function_privilege(api.role_name, p.oid, 'EXECUTE'))
    ) as erasure_installed,
    to_regnamespace('mintea_legacy_family') is not null as archive,
    (select count(*) = 4 and bool_and(relrowsecurity) from archived_tables)
      and not exists(select from historical h where h.retired and not exists (
        select from bodies b where b.schema = 'mintea_legacy_family' and b.name = h.name and b.digest = h.digest))
      and not exists(select from (values ('anon'), ('authenticated'), ('service_role')) api(role_name)
        where has_schema_privilege(api.role_name, to_regnamespace('mintea_legacy_family'), 'USAGE')
          or exists(select from archived_tables t where has_table_privilege(api.role_name, t.oid, 'SELECT'))
          or exists(select from bodies b where b.schema = 'mintea_legacy_family'
            and has_function_privilege(api.role_name, b.oid, 'EXECUTE'))) as archive_private`;

// Only run this against the unreconciled Family preview. A migration dry run
// selects files but never evaluates the bridge's catalog and ownership checks.
export const legacyBridgeCatalogSql = `
  with routines(name, identity, arguments, defaults, definer, retired, digest) as (values
    ${previewRoutines.join(',\n    ')}
  ), resolved as (
    select r.*, p.oid, p.proowner, p.proacl, p.prokind, p.prosecdef, p.proargnames, p.pronargdefaults,
      encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') as actual_digest
    from routines r left join pg_catalog.pg_proc p on p.oid = to_regprocedure(r.identity)
  ), tables_to_change(name, archive) as (values
    ('accounts', false), ('account_balances', false), ('budget_category_plans', false),
    ('household_members', false), ('property_details', false), ('transactions', false),
    ('family_activity_events', true), ('budget_plan_contributions', true)
  ), relations as (
    select e.*, c.oid, c.relowner, c.relacl, c.relrowsecurity, c.relkind
    from tables_to_change e left join pg_catalog.pg_class c on c.oid = to_regclass('public.' || e.name)
  ), keys(relation, column_name, target, action) as (values
    ('family_activity_events', 'household_id', 'public.households', 'c'),
    ('family_activity_events', 'actor_user_id', 'auth.users', 'n'),
    ('family_activity_events', 'subject_user_id', 'auth.users', 'n'),
    ('family_activity_events', 'account_id', 'public.accounts', 'n'),
    ('family_activity_events', 'transaction_id', 'public.transactions', 'n'),
    ('budget_plan_contributions', 'household_id', 'public.households', 'c'),
    ('budget_plan_contributions', 'plan_id', 'public.budget_category_plans', 'c'),
    ('budget_plan_contributions', 'user_id', 'auth.users', 'c'),
    ('transactions', 'review_assignee_user_id', 'auth.users', 'n'),
    ('budget_category_plans', 'created_by_user_id', 'auth.users', 'n')
  ), triggers(relation, name, routine, timing, columns) as (values
    ('household_members', 'family_membership_activity', 'audit_family_membership', 29, array['role']),
    ('accounts', 'family_account_activity', 'audit_family_account_change', 17, array['owner_user_id','visibility']),
    ('transactions', 'family_review_activity', 'audit_family_review_change', 17, array['needs_review','review_assignee_user_id']),
    ('budget_category_plans', 'family_budget_activity', 'audit_family_budget_change', 29, array[]::text[]),
    ('accounts', 'accounts_set_sharing_defaults', 'set_account_sharing_defaults', 23,
      array['household_id','owner_user_id','plaid_item_id','visibility'])
  ), policies(relation, name, command) as (values
    ('accounts', 'accounts_update_owner', 'w'),
    ('account_balances', 'account_balances_read', 'r'),
    ('account_balances', 'account_balances_insert_owner', 'a'),
    ('account_balances', 'account_balances_update_owner', 'w'),
    ('account_balances', 'account_balances_delete_owner', 'd'),
    ('property_details', 'property_details_read', 'r'),
    ('property_details', 'property_details_insert_owner', 'a'),
    ('property_details', 'property_details_update_owner', 'w'),
    ('property_details', 'property_details_delete_owner', 'd'),
    ('family_activity_events', 'family_activity_read', 'r'),
    ('budget_plan_contributions', 'budget_plan_contributions_rw', '*')
  ), api as (
    select oid, rolname, rolsuper from pg_catalog.pg_roles where rolname in ('anon', 'authenticated', 'service_role')
  ), archive_grants(acl) as (
    select coalesce(proacl, acldefault('f', proowner)) from resolved
    where retired or name = 'set_account_sharing_defaults'
    union all select relacl from relations where archive
    union all select a.attacl from pg_catalog.pg_attribute a join relations r on r.oid = a.attrelid
      where r.archive and a.attnum > 0 and not a.attisdropped
    union all select defaclacl from pg_catalog.pg_default_acl
      where defaclrole = current_user::regrole and defaclnamespace = 0 and defaclobjtype in ('n', 'r', 'f')
  )
  select not exists (
    select from resolved r where r.oid is null or r.prokind <> 'f'
      or r.actual_digest <> r.digest or r.prosecdef <> r.definer or r.pronargdefaults <> r.defaults
      or (cardinality(r.arguments) > 0 and r.proargnames[1:cardinality(r.arguments)] is distinct from r.arguments)
      or (r.retired and r.name not in ('financial_chart_series', 'net_worth_series') and exists (
        select from pg_catalog.pg_proc other
        where other.pronamespace = to_regnamespace('public') and other.proname = r.name and other.oid <> r.oid
      ))
  ) as routine_signatures,
  not exists (
    select from relations r where r.oid is null or r.relkind not in ('r', 'p')
      or (r.archive and (r.relkind <> 'r' or not r.relrowsecurity or row_security_active(r.oid)))
  ) and not exists (
    select from keys k join relations r on r.name = k.relation
    where not exists (
      select from pg_catalog.pg_attribute a join pg_catalog.pg_constraint f on f.conrelid = a.attrelid
      join pg_catalog.pg_attribute target on target.attrelid = f.confrelid and f.confkey = array[target.attnum]
      where a.attrelid = r.oid and a.attname = k.column_name
        and a.atttypid = 'uuid'::regtype and a.attnum > 0 and not a.attisdropped
        and (k.action <> 'n' or not a.attnotnull)
        and f.contype = 'f' and f.conkey = array[a.attnum] and f.convalidated
        and f.confrelid = to_regclass(k.target) and f.confdeltype::text = k.action
        and target.attname = 'id' and not target.attisdropped
    )
  ) as archive_relations,
  not exists (
    select from triggers e join relations r on r.name = e.relation join resolved p on p.name = e.routine
    where not exists (
      select from pg_catalog.pg_trigger t
      where t.tgrelid = r.oid and t.tgname = e.name and t.tgfoid = p.oid and t.tgtype = e.timing
        and t.tgenabled = 'O' and not t.tgisinternal and t.tgnargs = 0 and t.tgqual is null
        and array(
          select a.attname::text from pg_catalog.pg_attribute a
          where a.attrelid = t.tgrelid and a.attnum = any(t.tgattr)
          order by a.attname::text collate "C"
        ) = e.columns
    )
  ) and not exists (
    select from pg_catalog.pg_trigger
    where tgrelid = to_regclass('auth.users') and tgname = 'auth_user_redact_legacy_family_activity'
  ) as trigger_layout,
  not exists (
    select from policies e join relations r on r.name = e.relation where not exists (
      select from pg_catalog.pg_policy p where p.polrelid = r.oid and p.polname = e.name
        and p.polcmd::text = e.command and p.polpermissive
        and p.polroles = array[(select oid from api where rolname = 'authenticated')]
    )
  ) and not exists (
    select from pg_catalog.pg_policy p join relations r on r.oid = p.polrelid
    where (r.name, p.polname) in (
      ('accounts', 'accounts_update'), ('account_balances', 'account_balances_rw'),
      ('property_details', 'property_details_rw')
    ) or (
      p.polpermissive and (r.name in ('account_balances', 'property_details') or (r.name = 'accounts' and p.polcmd in ('w', '*')))
      and not exists(select from policies e where e.relation = r.name and e.name = p.polname)
      and exists(select from unnest(p.polroles) as recipient(role_id)
        where case when recipient.role_id = 0 then true else pg_has_role('authenticated', recipient.role_id, 'USAGE') end)
    )
  ) as policy_layout,
  has_database_privilege(current_database(), 'CREATE') and has_schema_privilege('public', 'CREATE')
    and coalesce(has_schema_privilege(to_regnamespace('auth'), 'USAGE'), false)
    and exists(select from pg_catalog.pg_attribute a
      where a.attrelid = to_regclass('auth.users') and a.attname = 'id' and not a.attisdropped
        and has_column_privilege(a.attrelid, a.attnum, 'REFERENCES'))
    and not exists(select from relations r where not coalesce(pg_has_role(r.relowner, 'USAGE'), false))
    and not exists(select from resolved r where (r.retired or r.name = 'set_account_sharing_defaults')
      and not coalesce(pg_has_role(r.proowner, 'USAGE'), false)) as migration_permissions,
  (select count(*) = 3 and not bool_or(rolsuper) from api) and not exists (
    select from archive_grants source cross join lateral aclexplode(source.acl) acl cross join api
    where case when acl.grantee = 0 or acl.grantee in (select oid from api) then false
      else pg_has_role(api.oid, acl.grantee, 'USAGE') end
  ) as archive_permissions`;

function singleRow(run, sql) {
  const raw = JSON.parse(run(['db', 'query', '--linked', '--output', 'json', '--agent', 'no', sql], true));
  const rows = Array.isArray(raw) ? raw : raw?.rows;
  if (rows?.length !== 1 || !rows[0]) throw new Error('Unexpected migration catalog result.');
  return rows[0];
}

const objects = ['notification_states', 'notifications', 'family_activity', 'contributions', 'family_views', 'owner_controls'];
export function checkMigrationHistory(run, log = () => {}) {
  const row = singleRow(run, historyCatalogSql);
  if (['ledger', ...objects, 'public_legacy', 'definitions_match', 'archive', 'archive_private', 'can_install_erasure', 'erasure_installed']
    .some(key => typeof row[key] !== 'boolean')) throw new Error('Unexpected migration catalog flags.');
  const versions = row.ledger ? singleRow(run, `
    select coalesce(json_agg(version order by version), '[]'::json) as versions
    from supabase_migrations.schema_migrations`).versions : [];
  if (!Array.isArray(versions) || !versions.every(v => typeof v === 'string' && /^\d{14}$/.test(v))) {
    throw new Error('Unexpected migration history.');
  }
  const extra = versions.filter(v => !canonicalVersions.includes(v));
  const gaps = canonicalVersions.filter(v => v < versions.at(-1) && !versions.includes(v));
  log(`Hosted history contains ${versions.length} migrations through ${versions.at(-1) ?? 'none'}.`);
  for (const [label, values] of [['Hosted-only versions', extra], ['Gaps in hosted history', gaps]]) {
    if (values.length) log(label + ' ' + values.slice(0, 15).join(', '));
  }
  log('Detected legacy objects ' + objects.filter(key => row[key]).join(', '));
  const expected = extra.length ? mixed : canonicalVersions;
  if (versions.some((v, index) => v !== expected[index]) ||
      (extra.length && !versions.includes('20260809000600'))) {
    throw new Error('Unexpected migration history. Resolve gaps or unrecognized versions before deploying.');
  }
  const publicObjects = [row.family_activity, row.contributions, row.family_views, row.public_legacy];
  if (!extra.length) {
    if (row.archive || row.owner_controls || publicObjects.some(Boolean)) {
      throw new Error('Unexpected migration catalog. Family objects have no matching history.');
    }
  } else if (versions.includes(bridge)) {
    if (!row.archive || !row.archive_private || !row.erasure_installed || !row.owner_controls || publicObjects.some(Boolean)) {
      throw new Error('Unexpected migration catalog. Check the private Family archive and retired APIs.');
    }
    log('Verified the private Family archive and retired API definitions.');
  } else {
    if (row.archive || !row.definitions_match || !row.public_legacy || !objects.every(key => row[key])) {
      throw new Error('Unexpected migration catalog. The Family preview does not match the archived definitions.');
    }
    if (!row.can_install_erasure) {
      throw new Error('Unexpected migration catalog. The migration role cannot install the Family erasure trigger.');
    }
    const bridge = singleRow(run, legacyBridgeCatalogSql);
    const failures = Object.entries({
      routine_signatures: 'function signatures',
      archive_relations: 'archive tables or foreign keys',
      trigger_layout: 'trigger definitions',
      policy_layout: 'row policies',
      migration_permissions: 'migration privileges',
      archive_permissions: 'inherited archive grants',
    }).filter(([key]) => bridge[key] !== true).map(([, label]) => label);
    if (failures.length) throw new Error('Unexpected migration catalog. Check Family preview ' + failures.join(', ') + '.');
    log('Verified the Family preview definitions, policies, triggers, archive keys and migration privileges.');
  }
  return { legacy: extra.length > 0, count: versions.length, latest: versions.at(-1) ?? null, complete: versions.length === expected.length };
}

// A CLI workdir contains the committed migration files and three non-replayable
// placeholders. If the history changes between validation and the push, running
// a placeholder must abort instead of marking a historical version as applied.
export function pushMigrations(run, plan, dryRun) {
  const args = ['db', 'push', '--linked', ...(dryRun ? ['--dry-run'] : []), '--yes'];
  if (!plan.legacy) return run(args);
  const temp = mkdtempSync(join(tmpdir(), 'mintea-migrations-'));
  try {
    const base = join(temp, 'supabase');
    const migrations = join(base, 'migrations');
    mkdirSync(migrations, { recursive: true });
    copyFileSync(new URL('config.toml', directory), join(base, 'config.toml'));
    cpSync(new URL('templates/', directory), join(base, 'templates'), { recursive: true });
    for (const name of canonical) copyFileSync(new URL('migrations/' + name, directory), join(migrations, name));
    for (const name of legacyFiles) {
      writeFileSync(join(migrations, name), "do $$ begin raise exception 'Historical Family migrations cannot be replayed'; end $$;\n", { flag: 'wx' });
    }
    run(['link', '--project-ref', project.projectRef, '--yes', '--workdir', temp]);
    return run([...args, '--workdir', temp]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
