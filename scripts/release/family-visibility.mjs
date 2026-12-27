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
