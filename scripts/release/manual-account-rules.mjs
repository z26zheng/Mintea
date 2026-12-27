import { readFileSync } from 'node:fs';

const revision = '20261227090000';
const migration = revision + '_manual_account_rules.sql';
const sql = readFileSync(new URL('../../supabase/migrations/' + migration, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const projection = sql.split('$insert$')[1];
const insertion = /  insert into public\.transactions \(([^)]*)\)\n(  select [^;]+);\n  get diagnostics written = row_count;/g;
const sourceProjection = /(\n +from jsonb_to_recordset\(p_rows\) (?:as )?([a-z]+)\([^)]*)\)/;
const declarations = '  written integer;\nbegin';
export const manualRulesApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '${revision}')`;
export const manualCaptureSkipApplied = `exists (select 1 from supabase_migrations.schema_migrations where version = '20261227130000')`;

// PostgreSQL retains the original file writer's signature and applies a
// targeted replacement to the final INSERT. Derive the deployed body from
// that same projection to verify the entire writer, including its old guards.
export function withManualRules(body) {
  const matches = [...body.matchAll(insertion)];
  if (!projection || projection.split('%s').length !== 4 || matches.length !== 1 ||
      body.split(declarations).length !== 2) throw new Error('Check the file import projection for manual rules.');
  const [[original, columns, rows]] = matches;
  if (!sourceProjection.test(rows)) throw new Error('Check the source rows for manual rules.');
  const markedRows = rows.replace(sourceProjection, (_, source, alias) => {
    const payment = source.includes('card_payment boolean') ? ` or ${alias}.card_payment is true` : '';
    return `, (${alias}.transfer_candidate is not distinct from 'true'::jsonb${payment})${source}, transfer_candidate jsonb)`;
  });
  const defaults = columns.includes('category_id') ? '' : ', null::uuid as category_id, false as category_overridden';
  const values = [columns, markedRows, defaults];
  return body.replace(original, () => projection.replace(/%s/g, () => values.shift()))
    .replace(declarations, '  written integer;\n  rule_entry_ids uuid[];\n  rule_tag_ids uuid[];\nbegin');
}

// The older readers run with definer rights. Validate the entire function
// after the scope condition has been added at the first account lookup.
function reviewedReaders(migrationDigest) {
  const actions = '20261221021000_review_transaction_rule_actions.sql';
  const legacy = '20261221045300_review_legacy_rule_writes.sql';
  return [
    ['transaction_rule_history_preview', 'uuid', '20261221004100_reviewed_account_automation.sql'],
    ['review_transaction_rule_history_v2', 'uuid,timestamptz,date,date', actions],
    ['apply_reviewed_transaction_rule_history', 'uuid,uuid', actions],
    ['update_transaction_rule_settings', 'uuid,timestamptz,text,bigint,bigint,text,boolean', actions],
    ['update_transaction_rule_conditions', 'uuid,timestamptz,text,bigint,bigint,text', actions],
    ['update_transaction_rule_tag', 'uuid,timestamptz,uuid', actions],
    ['apply_reviewed_transaction_rule_action', 'uuid,timestamptz,text', legacy],
    ['save_transaction_rule', 'uuid,uuid,uuid,boolean', legacy],
  ].map(([name, args, filename]) => {
    const save = name === 'save_transaction_rule';
    const anchor = save ? 'where source.id = p_transaction_id and ' : 'where rule.id = p_rule_id and ';
    const condition = save ? '(not candidate.is_manual or candidate.owner_user_id = (select auth.uid())) and '
      : '(not rule.manual_account_only or account.owner_user_id = (select auth.uid())) and ';
    const digest = migrationDigest(filename, name, 'public', (body) => {
      if (!body.includes(anchor)) throw new Error('Missing the account lookup in ' + name);
      return body.replace(anchor, anchor + condition);
    });
    return `('public.${name}(${args})', '${digest}')`;
  }).join(',\n      ');
}

export function manualRuleGuard(migrationDigest) {
  const functions = [
    ['public', 'create_manual_account_rule', 'uuid,timestamptz,uuid,text,uuid,uuid,uuid,boolean', 'uuid', 'plpgsql', 'v', true, true],
    ['public', 'read_manual_account_rule', 'uuid,timestamptz', 'record', 'sql', 's', false, true],
    ['public', 'transaction_rule_matches', 'public.transaction_rules,text,bigint,text', 'boolean', 'sql', 's', false, null],
    ['mintea_manual_rules', 'eligible_account', 'public.accounts,uuid', 'boolean', 'sql', 's', false, true],
    ['mintea_manual_rules', 'actions', 'uuid,uuid,text,bigint,text,uuid', 'record', 'sql', 's', false, true],
    ...['guard_rule', 'guard_assignment', 'apply_capture'].map(name =>
      ['mintea_manual_rules', name, '', 'trigger', 'plpgsql', 'v', false, false]),
  ];
  const signatures = functions.map(([schema, name, args, returns, language, volatility, definer, reader]) =>
    `('${schema}.${name}(${args})', '${returns}'::regtype, '${language}', '${volatility}', ${definer},
      ${reader}, '${migrationDigest(migration, name, schema)}')`).join(',\n      ');
  return `
  ${manualRulesApplied}
  and split_part(public.mintea_release_version(), '@', 1) >= '${revision}'
  and exists (
    select 1 from pg_catalog.pg_namespace s where s.nspname = 'mintea_manual_rules'
      and has_schema_privilege('authenticated', s.oid, 'USAGE')
      and not has_schema_privilege('authenticated', s.oid, 'CREATE')
      and not has_schema_privilege('anon', s.oid, 'USAGE, CREATE')
      and not has_schema_privilege('service_role', s.oid, 'USAGE, CREATE')
  )
  and not exists (
    select 1 from (values
      ${reviewedReaders(migrationDigest)}
    ) readers(signature, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc p where p.oid = to_regprocedure(readers.signature)
        and p.prosecdef and p.proconfig = array['search_path=""']
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = readers.digest
        and has_function_privilege('authenticated', p.oid, 'EXECUTE')
        and not has_function_privilege('authenticated', p.oid, 'EXECUTE WITH GRANT OPTION')
        and not has_function_privilege('anon', p.oid, 'EXECUTE')
        and not has_function_privilege('service_role', p.oid, 'EXECUTE')
        and not exists (select 1 from pg_catalog.pg_proc extra where extra.pronamespace = p.pronamespace
          and extra.proname = p.proname and extra.oid <> p.oid)
    )
  )
  and not exists (
    select 1 from (values
      ${signatures}
    ) expected(signature, result, language, volatility, definer, reader, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc p join pg_catalog.pg_language lang on lang.oid = p.prolang
      where p.oid = to_regprocedure(expected.signature) and p.prokind = 'f'
        and p.prorettype = expected.result and p.proretset = (p.proname in ('actions','read_manual_account_rule'))
        and p.provolatile::text = expected.volatility and lang.lanname = expected.language
        and p.prosecdef = expected.definer and not p.proisstrict and p.provariadic = 0
        and p.pronargdefaults = 0 and p.proconfig = array['search_path=""']
        and not p.proleakproof and p.proparallel = 'u'
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and (p.proname <> 'create_manual_account_rule' or p.proargnames = array[
          'p_transaction_id','p_source_revision','p_account_id','p_match_description',
          'p_merchant_id','p_category_id','p_tag_id','p_flag_for_review'])
        and (p.proname <> 'read_manual_account_rule' or p.proargnames = array[
          'p_transaction_id','p_source_revision','id','manual_account_only'])
        and (expected.reader is null or (
          has_function_privilege('authenticated', p.oid, 'EXECUTE') = expected.reader
          and not has_function_privilege('authenticated', p.oid, 'EXECUTE WITH GRANT OPTION')
          and not has_function_privilege('anon', p.oid, 'EXECUTE')
          and not has_function_privilege('service_role', p.oid, 'EXECUTE')
        ))
        and not exists (select 1 from pg_catalog.pg_proc extra where extra.pronamespace = p.pronamespace
          and extra.proname = p.proname and extra.oid <> p.oid)
    )
  )
  and exists (
    select 1 from pg_catalog.pg_class rules
    join pg_catalog.pg_attribute col on col.attrelid = rules.oid
    join pg_catalog.pg_attrdef d on d.adrelid = col.attrelid and d.adnum = col.attnum
    join pg_catalog.pg_policy pol on pol.polrelid = rules.oid
    where rules.oid = to_regclass('public.transaction_rules') and rules.relrowsecurity
      and col.attname = 'manual_account_only' and not col.attisdropped and col.attnotnull
      and col.atttypid = 'boolean'::regtype and pg_get_expr(d.adbin, d.adrelid) = 'false'
      and pol.polname = 'transaction_rules_manual_owner' and not pol.polpermissive and pol.polcmd = '*'
      and pol.polroles = array['authenticated'::regrole]::oid[]
      and regexp_replace(replace(replace(pg_get_expr(pol.polqual, rules.oid), ' FROM public.accounts ', ' FROM accounts '),
        ' AS uid', ''), '[[:space:]()]', '', 'g')
        = 'NOTmanual_account_onlyOREXISTSSELECT1FROMaccountsaWHEREa.id=transaction_rules.account_idANDa.owner_user_id=SELECTauth.uid'
      and exists (
        select 1 from pg_catalog.pg_depend dep where dep.classid = 'pg_catalog.pg_policy'::regclass
          and dep.objid = pol.oid and dep.refclassid = 'pg_catalog.pg_proc'::regclass
          and dep.refobjid = to_regprocedure('auth.uid()')
      )
      and pg_get_expr(pol.polqual, rules.oid) = pg_get_expr(pol.polwithcheck, rules.oid)
      and has_column_privilege('authenticated', rules.oid, col.attnum, 'SELECT')
      and not has_column_privilege('authenticated', rules.oid, col.attnum, 'INSERT,UPDATE')
      and not has_column_privilege('anon', rules.oid, col.attnum, 'SELECT,INSERT,UPDATE')
  )
  and exists (
    select 1 from pg_catalog.pg_attribute col
    join pg_catalog.pg_attrdef d on d.adrelid = col.attrelid and d.adnum = col.attnum
    where col.attrelid = to_regclass('public.transactions') and col.attname = 'source_transfer'
      and not col.attisdropped and col.attnotnull
      and col.atttypid = 'boolean'::regtype and pg_get_expr(d.adbin, d.adrelid) = 'false'
  )
  and not exists (
    select 1 from (values
      ('public.transaction_rules', 'transaction_rules_guard_manual_scope', 'guard_rule', 27, '{}'::text[]),
      ('public.transaction_rules', 'transaction_rules_guard_manual_assignment', 'guard_assignment', 19,
        array['account_id','category_id','household_id','manual_account_only','match_description','match_description_normalized','merchant_id']),
      ('public.manual_transaction_requests', 'manual_capture_apply_opted_in_rules', 'apply_capture', 17, array['transaction_id'])
    ) expected(relation, name, handler, kind, columns)
    where not exists (
      select 1 from pg_catalog.pg_trigger t where t.tgrelid = to_regclass(expected.relation)
        and t.tgname = expected.name and t.tgenabled = 'O' and t.tgtype = expected.kind
        and t.tgfoid = to_regprocedure('mintea_manual_rules.' || expected.handler || '()')
        and not t.tgisinternal and t.tgnargs = 0
        and (select coalesce(array_agg(a.attname::text order by a.attname::text collate "C"), '{}'::text[])
          from pg_catalog.pg_attribute a where a.attrelid = t.tgrelid and a.attnum = any(t.tgattr)) = expected.columns
        and case when expected.handler <> 'apply_capture' then t.tgqual is null
          else t.tgqual is not null and position(
            'WHENold.transaction_idISNULLANDnew.transaction_idISNOTNULLANDnew.counterpart_idISNULL' ||
            case when ${manualCaptureSkipApplied} then 'ANDNOTnew.skip_saved_rules' else '' end || 'EXECUTEFUNCTION'
            in regexp_replace(pg_get_triggerdef(t.oid), '[[:space:]()]', '', 'g')) > 0 end
    )
  )`;
}
