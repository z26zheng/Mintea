export const familyVisibilityRelease = '20261228065000';
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${familyVisibilityRelease}')`;
const audienceMigration = `${familyVisibilityRelease}_bind_family_visibility_to_memberships.sql`;
const reviewMigration = '20261221005400_review_family_account_visibility.sql';
const audienceFields = ['other_members', 'audience_key'];
const overviewFields = ['account_id', 'name', 'institution_name', 'mask', 'account_type', 'subtype', 'currency',
  'balance_cents', 'is_asset', 'is_hidden', 'visibility', 'updated_at', ...audienceFields,
  'posted_count', 'pending_count', 'hidden_count', 'split_count', 'balance_count', 'rule_count', 'holding_count', 'has_property'];

export function familyVisibilityGuard(migrationDigest) {
  const functions = [
    ['family_visibility_audience', 'uuid,uuid', 'sql', 's', audienceMigration, false, ['p_reader_id'], audienceFields],
    ['preview_family_account_visibility', 'uuid,uuid[]', 'plpgsql', 's', reviewMigration, true, ['p_account_ids'], overviewFields],
    ['apply_family_account_visibility', 'uuid,text,jsonb', 'plpgsql', 'v', reviewMigration, true, ['p_audience_key', 'p_changes'],
      ['account_id', 'visibility', 'updated_at']],
  ].map(([name, inputs, language, volatility, migration, callable, args, outputs]) => {
    const names = ['p_household_id', ...args, ...outputs].map((field) => `'${field}'`).join(', ');
    const modes = ["'i'", ...args.map(() => "'i'"), ...outputs.map(() => "'t'")].join(', ');
    return `('public.${name}(${inputs})', '${language}', '${volatility}', '${migrationDigest(migration, name)}', ${callable},
        array[${names}], array[${modes}]::"char"[])`;
  });

  return `
  (split_part(public.mintea_release_version(), '@', 1) < '${familyVisibilityRelease}' or ${applied})
  and (not ${applied} or not exists (
    select 1 from (values ${functions.join(',\n      ')}) expected(signature, language, volatility, digest, callable, names, modes)
    where not exists (
      select 1 from pg_catalog.pg_proc routine
      join pg_catalog.pg_language lang on lang.oid = routine.prolang
      where routine.oid = to_regprocedure(expected.signature) and routine.prokind = 'f'
        and lang.lanname = expected.language and routine.provolatile::text = expected.volatility
        and routine.prosecdef = expected.callable and routine.proretset and routine.prorettype = 'record'::regtype
        and routine.proargnames = expected.names and routine.proargmodes = expected.modes
        and routine.pronargdefaults = 0 and routine.provariadic = 0 and not routine.proisstrict
        and routine.proparallel = 'u' and not routine.proleakproof
        and routine.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(routine.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and has_function_privilege('authenticated', routine.oid, 'EXECUTE') = expected.callable
        and not has_function_privilege('anon', routine.oid, 'EXECUTE')
        and (expected.callable or not has_function_privilege('service_role', routine.oid, 'EXECUTE'))
        and (not expected.callable or has_function_privilege(routine.proowner,
          to_regprocedure('public.family_visibility_audience(uuid,uuid)'), 'EXECUTE'))
        and not exists (
          select 1 from pg_catalog.pg_proc other where other.pronamespace = routine.pronamespace
            and other.proname = routine.proname and other.oid <> routine.oid
        )
    )
  ))`;
}

const familyLaunchMigration = '20261228085600_hold_new_family_access.sql';
const launchVersion = familyLaunchMigration.slice(0, 14);
const launchApplied = `exists (select from supabase_migrations.schema_migrations where version = '${launchVersion}')`;

// Prevent a stale client or an earlier review from expanding a household.
// Verify only schema and effective permissions, without reading any roster.
export function familyLaunchGuard(migrationDigest) {
  const entrypoints = ['create_family_invitation(text,text)', 'preview_family_invitation(text)',
    'preview_family_invitation_base(text)', 'accept_family_invitation(text)',
    'accept_reviewed_family_invitation(text,text)'];
  const roles = "(values ('anon'),('authenticated'),('service_role')) api(role)";
  return `
    ((split_part(public.mintea_release_version(), '@', 1) >= '${launchVersion}') = ${launchApplied})
    and (not ${launchApplied} or (
      not exists (
        select from (values ${entrypoints.map(name => "('public." + name + "')").join(',')}) expected(signature)
        where not exists (
          select from pg_proc p where p.oid = to_regprocedure(expected.signature)
            and not exists (select from pg_proc other where other.pronamespace = p.pronamespace
              and other.proname = p.proname and other.oid <> p.oid)
            and not exists (select from ${roles} where has_function_privilege(api.role,p.oid,'EXECUTE'))
            and not exists (select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
              where a.grantee <> p.proowner)
        )
      )
      and has_function_privilege('authenticated',to_regprocedure('public.revoke_family_invitation(uuid)'),'EXECUTE')
      and exists (
        select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        join pg_language l on l.oid = p.prolang
        where p.oid = to_regprocedure('mintea_family_launch.hold_new_access()')
          and p.proowner = n.nspowner and n.nspowner = (select nspowner from pg_namespace where nspname = 'mintea_registration')
          and p.prosecdef and p.provolatile = 'v' and p.proconfig = array['search_path=""']
          and p.prokind = 'f' and p.prorettype = 'trigger'::regtype and not p.proretset and l.lanname = 'plpgsql'
          and p.proparallel = 'u' and not p.proleakproof and not p.proisstrict
          and not exists (select from ${roles} where has_schema_privilege(api.role,n.oid,'USAGE,CREATE')
            or has_function_privilege(api.role,p.oid,'EXECUTE'))
          and not exists (select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee <> p.proowner)
          and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex')
            = '${migrationDigest(familyLaunchMigration, 'hold_new_access', 'mintea_family_launch')}'
      )
      and not exists (
        select from (values
          ('family_invitations','hold_family_invitation','accepted_at,accepted_by'),
          ('household_members','hold_family_join','household_id,user_id'),
          ('accounts','hold_family_sharing','visibility,household_id,deleted_at,merged_into_account_id')
        ) expected(relation,name,columns)
        where not exists (
          select from pg_trigger t where t.tgrelid = to_regclass('public.' || expected.relation)
            and t.tgname = expected.name and t.tgtype = 21 and t.tgenabled = 'O' and not t.tgisinternal
            and t.tgfoid = to_regprocedure('mintea_family_launch.hold_new_access()')
            and t.tgqual is null and t.tgnargs = 0 and not t.tgdeferrable
            and (select string_agg(a.attname,',' order by col.n)
              from unnest(t.tgattr) with ordinality col(num,n)
              join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = col.num and not a.attisdropped) = expected.columns
        )
      )
    ))`;
}
