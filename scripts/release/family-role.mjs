import { inviteRetentionGuard } from './privacy-guards.mjs';

export const familyRoleRelease = '20261228066000';
const applied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${familyRoleRelease}')`;
const migration = `${familyRoleRelease}_review_family_member_role_changes.sql`;

export function familyRoleGuard(migrationDigest) {
  const fields = (names, types) => names.map((name, index) => [name, types[index]]);
  const roleOutputs = fields(['user_id', 'role'], ['uuid', 'text']);
  const functions = [
    ['get_reviewable_family_members', 'sql', 's', [['p_household_id', 'uuid']],
      fields(['user_id', 'email', 'display_name', 'role', 'joined_at', 'membership_token'],
        ['uuid', 'text', 'text', 'text', 'timestamptz', 'uuid'])],
    ['update_reviewed_family_member_role', 'plpgsql', 'v',
      fields(['p_household_id', 'p_actor_membership_token', 'p_user_id', 'p_target_membership_token', 'p_expected_role', 'p_role'],
        ['uuid', 'uuid', 'uuid', 'uuid', 'text', 'text']), roleOutputs],
    ['update_family_member_role', 'plpgsql', 'v', [['p_user_id', 'uuid'], ['p_role', 'text']], roleOutputs],
  ].map(([name, language, volatility, inputs, outputs]) => {
    const args = [...inputs, ...outputs];
    const signature = inputs.map(([, type]) => type).join(',');
    const names = args.map(([field]) => `'${field}'`).join(', ');
    const types = args.map(([, type]) => `'${type}'::regtype::oid`).join(', ');
    const modes = [...inputs.map(() => "'i'"), ...outputs.map(() => "'t'")].join(', ');
    return `('public.${name}(${signature})', '${language}', '${volatility}', '${migrationDigest(migration, name)}',
      array[${names}], array[${types}], array[${modes}]::"char"[])`;
  });

  return `
  ${inviteRetentionGuard(migrationDigest)}
  and (split_part(public.mintea_release_version(), '@', 1) < '${familyRoleRelease}' or ${applied})
  and (not ${applied} or not exists (
    select 1 from (values ${functions.join(',\n      ')}) expected(signature, language, volatility, digest, names, types, modes)
    where not exists (
      select 1 from pg_catalog.pg_proc routine
      join pg_catalog.pg_language lang on lang.oid = routine.prolang
      where routine.oid = to_regprocedure(expected.signature) and routine.prokind = 'f'
        and lang.lanname = expected.language and routine.provolatile::text = expected.volatility
        and routine.prosecdef and routine.proretset and routine.prorettype = 'record'::regtype
        and routine.proargnames = expected.names and routine.proallargtypes = expected.types
        and routine.proargmodes = expected.modes and routine.pronargdefaults = 0
        and routine.provariadic = 0 and not routine.proisstrict
        and routine.proparallel = 'u' and not routine.proleakproof
        and routine.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(routine.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and has_function_privilege('authenticated', routine.oid, 'EXECUTE')
        and not has_function_privilege('anon', routine.oid, 'EXECUTE')
        and not has_function_privilege('service_role', routine.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.pg_proc other where other.pronamespace = routine.pronamespace
            and other.proname = routine.proname and other.oid <> routine.oid
        )
    )
  ))`;
}
