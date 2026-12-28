import { optionalEmailHeldSql } from './notification-email.mjs';
import { receiptPrivacyHeld } from './receipt-budget.mjs';

export const enrollmentRelease = '20261228085500';
export const enrollmentMigration = enrollmentRelease + '_review_new_account_eligibility.sql';
export const enrollmentApplied = `exists (select from supabase_migrations.schema_migrations where version = '${enrollmentRelease}')`;

// Run only on the fully migrated contract. An empty or unexpectedly open
// launch policy must hold publication even at zero remaining capacity.
export const launchHoldSql = `select (select count(*) = 1 and bool_and(singleton and not us_email
  and not ca_outside_quebec_email) from mintea_registration.launch)
  and (${receiptPrivacyHeld})
  and (${optionalEmailHeldSql}) as held`;

export function enrollmentGuard(migrationDigest) {
  const functions = [
    ['mintea_registration', 'capacity_available', '', '', 'boolean', 'sql', 's', false, ''],
    ['mintea_registration', 'cancel_pending_signups', '', '', 'trigger', 'plpgsql', 'v', true, ''],
    ['mintea_registration', 'record_signup', 'auth.users', 'p_user', 'void', 'plpgsql', 'v', false, ''],
    ['public', 'begin_mintea_signup', 'text,boolean,text', 'p_market,p_adult,p_notice', 'uuid', 'plpgsql', 'v', true, 'anon'],
    ['public', 'withdraw_mintea_declaration', '', '', 'void', 'plpgsql', 'v', true, 'authenticated'],
    ['public', 'mintea_signup_open', '', '', 'boolean', 'sql', 's', true, 'anon,authenticated'],
  ].map(([schema, name, args, names, type, language, volatility, definer, callers]) =>
    `('${schema}.${name}(${args})','${names}','${type}'::regtype,'${language}','${volatility}'::"char",
      ${definer},'${callers}','${migrationDigest(enrollmentMigration, name, schema)}')`).join(',\n       ');
  return `
    ((split_part(public.mintea_release_version(), '@', 1) >= '${enrollmentRelease}') = ${enrollmentApplied})
    and (not ${enrollmentApplied} or (
      not exists (
        select from (values
          ${functions}
        ) expected(signature,names,result,language,volatility,definer,callers,digest)
        where not exists (
          select from pg_catalog.pg_proc p join pg_catalog.pg_language lang on p.prolang = lang.oid
          join pg_catalog.pg_namespace n on n.nspname = 'mintea_registration'
          where p.oid = to_regprocedure(expected.signature) and p.proowner = n.nspowner
            and coalesce(array_to_string(p.proargnames,','),'') = expected.names and p.pronargdefaults = 0
            and p.prorettype = expected.result and p.prokind = 'f' and lang.lanname = expected.language
            and p.prosecdef = expected.definer and p.provolatile = expected.volatility and p.proparallel = 'u'
            and not p.proretset and not p.proleakproof and not p.proisstrict and p.proconfig = array['search_path=""']
            and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
            and not exists (select from pg_catalog.pg_proc other
              where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
            and not exists (select from (values ('anon'),('authenticated'),('service_role')) api(role)
              where has_function_privilege(api.role,p.oid,'EXECUTE') <> (api.role = any(string_to_array(expected.callers,',')))
                or has_function_privilege(api.role,p.oid,'EXECUTE WITH GRANT OPTION'))
            and not exists (select from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
              where a.grantee <> p.proowner and (a.is_grantable or not exists (
                select from pg_catalog.pg_roles r where r.oid = a.grantee and r.rolname = any(string_to_array(expected.callers,',')))))
        )
      )
      and not exists (
        select from (values
          ('launch','singleton,us_email,ca_outside_quebec_email','singleton'),
          ('pending_signup','digest,market,notice,declared_at','digest'),
          ('declarations','user_id,market,notice,declared_at,registered_at,withdrawn_at','user_id')
        ) expected(relation,columns,pk)
        where not exists (
          select from pg_catalog.pg_class r join pg_catalog.pg_namespace n on r.relnamespace = n.oid
          where n.nspname = 'mintea_registration' and r.relname = expected.relation
            and r.relkind = 'r' and r.relpersistence = 'p' and r.relowner = n.nspowner
            and r.relrowsecurity and not r.relforcerowsecurity
            and not exists (select from pg_catalog.pg_policy p where p.polrelid = r.oid)
            and not exists (select from pg_catalog.aclexplode(r.relacl) a where a.grantee <> r.relowner)
            and not exists (select from (values ('anon'),('authenticated'),('service_role')) api(role)
              where has_table_privilege(api.role,r.oid,'SELECT,INSERT,UPDATE,DELETE,REFERENCES,TRIGGER,TRUNCATE')
                or has_any_column_privilege(api.role,r.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
            and (select string_agg(a.attname, ',' order by a.attnum) from pg_catalog.pg_attribute a
              where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped) = expected.columns
            and not exists (select from pg_catalog.pg_attribute a
              left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
              where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
                and (a.attnotnull <> (a.attname <> 'withdrawn_at') or a.attidentity <> '' or a.attgenerated <> ''
                  or a.atttypid <> case a.attname when 'user_id' then 'uuid'::regtype when 'digest' then 'bytea'::regtype
                    when 'market' then 'text'::regtype when 'notice' then 'text'::regtype
                    else case when r.relname = 'launch' then 'boolean'::regtype else 'timestamptz'::regtype end end
                  or pg_get_expr(d.adbin,d.adrelid) is distinct from case
                    when a.attname = 'singleton' then 'true' when r.relname = 'launch' then 'false'
                    when a.attname = 'registered_at' then 'clock_timestamp()' end
                  or exists (select from pg_catalog.aclexplode(a.attacl) acl where acl.grantee <> r.relowner)))
            and exists (select from pg_catalog.pg_constraint c where c.conrelid = r.oid and c.contype = 'p'
              and c.convalidated and pg_get_constraintdef(c.oid) = 'PRIMARY KEY (' || expected.pk || ')')
        )
      )
      and exists (select from pg_catalog.pg_constraint c where c.conrelid = to_regclass('mintea_registration.declarations')
        and c.confrelid = to_regclass('auth.users') and c.contype = 'f' and c.confdeltype = 'c'
        and c.convalidated and c.conkey = array[1]::smallint[]
        and c.confkey = array[(select attnum from pg_catalog.pg_attribute
          where attrelid = c.confrelid and attname = 'id' and not attisdropped)]
        and not exists (select from pg_catalog.pg_trigger g where g.tgconstraint = c.oid and g.tgenabled not in ('O','A')))
      and exists (select from pg_catalog.pg_trigger t where t.tgrelid = to_regclass('mintea_registration.launch')
        and t.tgname = 'invalidate_signup_forms' and t.tgtype = 60 and t.tgenabled = 'O' and not t.tgisinternal
        and t.tgfoid = to_regprocedure('mintea_registration.cancel_pending_signups()')
        and t.tgqual is null and t.tgnargs = 0 and t.tgattr::text = '')
    ))`;
}
