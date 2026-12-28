// Read the deployment catalog only. Never query customer receipts, account
// grants, invitation batches or current provider configuration in a probe.
const plaidMigration = '20261228072000_reconcile_plaid_permissions.sql';
const installed = file => `exists (select 1 from supabase_migrations.schema_migrations where version = '${file.slice(0, 14)}')`;
const gate = (file, checks) => `(
  (split_part(public.mintea_release_version(), '@', 1) < '${file.slice(0, 14)}' or ${installed(file)})
  and (not ${installed(file)} or (${checks}))
)`;
const clients = `(values ('anon'), ('authenticated'), ('service_role')) client(role)`;

const replaced = new Set([
  'public.read_plaid_automation_budget_v1', 'public.apply_reviewed_plaid_transaction_sync',
  'public.apply_reviewed_plaid_transaction_sync_with_history', 'public.finish_plaid_setup',
  'public.get_visible_bank_connections', 'mintea_plaid_balance.begin_plaid_balance_observation',
  'mintea_connect.apply_plaid_balance_observation', 'mintea_connect.has_paid_checkout_bank',
  'mintea_connect_balance.item_is_eligible',
]);

// Prior contracts still need their original checks during a rolling upgrade.
export function privacyDigest(migrationDigest, schema, name, original) {
  const file = replaced.has(schema + '.' + name) ? plaidMigration : null;
  return file ? `case when ${installed(file)} then '${migrationDigest(file, name, schema)}' else ${original} end` : original;
}

function privateTable(relation, key, fields, references) {
  const attributes = fields.map(([name, type, required, initial]) =>
    `('${name}', '${type}'::regtype, ${required}, ${initial ? `$default$${initial}$default$` : 'null::text'})`);
  return `exists (
    select 1 from pg_class t join pg_namespace n on n.oid = t.relnamespace
    where t.oid = to_regclass('${relation}') and t.relkind = 'r' and t.relpersistence = 'p'
      and t.relrowsecurity and not t.relforcerowsecurity and t.relowner = n.nspowner
      and not exists (select 1 from pg_policy p where p.polrelid = t.oid)
      and not exists (select 1 from pg_trigger tr where tr.tgrelid = t.oid and not tr.tgisinternal)
      and not exists (select 1 from ${clients}
        where has_schema_privilege(client.role, n.oid, 'USAGE, CREATE')
          or has_table_privilege(client.role, t.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
          or has_any_column_privilege(client.role, t.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))
      and (select count(*) from pg_attribute a where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped) = ${fields.length}
      and not exists (select 1 from (values ${attributes.join(', ')}) spec(name, type, required, initial)
        where not exists (
          select 1 from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
          where a.attrelid = t.oid and a.attname = spec.name and a.atttypid = spec.type
            and not a.attisdropped and a.attnotnull = spec.required and a.attidentity = '' and a.attgenerated = ''
            and pg_get_expr(d.adbin, d.adrelid) is not distinct from spec.initial))
      and exists (select 1 from pg_constraint c join pg_attribute a on a.attrelid = t.oid
        where c.conrelid = t.oid and c.contype = 'p' and c.convalidated and not c.condeferrable
          and c.conkey = array[a.attnum] and a.attname = '${key}')
      and not exists (select 1 from (values ${references.map(([column, to, field]) =>
        `('${column}', '${to}', '${field}')`).join(', ')}) fk(name, target, field)
        where not exists (select 1 from pg_constraint c
          join pg_attribute a on a.attrelid = c.conrelid and a.attname = fk.name
          join pg_attribute b on b.attrelid = c.confrelid and b.attname = fk.field
          where c.conrelid = t.oid and c.contype = 'f' and c.convalidated and not c.condeferrable
            and c.confrelid = to_regclass(fk.target) and c.confdeltype = 'c'
            and c.conkey = array[a.attnum] and c.confkey = array[b.attnum]
            and not exists (select 1 from pg_trigger tr where tr.tgconstraint = c.oid and tr.tgenabled not in ('O','A'))))
  )`;
}

function functions(migrationDigest, file, ownerSchema, declarations) {
  const expected = declarations.map(([signature, names, result, access, vol = 'v', lang = 'plpgsql', outputs = '']) => {
    const [schema, name] = signature.split('(')[0].split('.');
    const types = signature.slice(signature.indexOf('(') + 1, -1);
    const columns = outputs ? `array[${[...types.split(','), ...outputs.split(',')].map(type => `to_regtype('${type}')`).join(',')}]::regtype[]` : 'null::regtype[]';
    return `('${signature}', '${names}', '${result}'::regtype, ${access === 'worker'}, ${access !== 'private'},
      ${access === 'operator'}, '${vol}', '${lang}', ${columns}, '${migrationDigest(file, name, schema)}')`;
  }).join(',\n        ');
  return `not exists (
    select 1 from (values ${expected}) spec(signature, names, result, worker, definer, operator_only, volatility, language, fields, digest)
    where not exists (
      select 1 from pg_proc p join pg_language l on l.oid = p.prolang
      where p.oid = to_regprocedure(spec.signature) and p.prokind = 'f'
        and p.proowner = (select nspowner from pg_namespace where nspname = '${ownerSchema}')
        and p.prosecdef = spec.definer and p.provolatile::text = spec.volatility and l.lanname = spec.language
        and p.prorettype = spec.result and p.proretset = (spec.fields is not null)
        and coalesce(array_to_string(p.proargnames, ','), '') = spec.names
        and p.proallargtypes::regtype[] is not distinct from spec.fields
        and (case when spec.fields is null then p.proargmodes is null else
          array_to_string(p.proargmodes, '') = repeat('i',p.pronargs) || repeat('t',cardinality(spec.fields)-p.pronargs) end)
        and p.proparallel = 'u' and not p.proleakproof and not p.proisstrict and p.provariadic = 0
        and (case when spec.operator_only then p.pronargdefaults = 1
          and pg_get_expr(p.proargdefaults, 0) = 'NULL::text'
          and p.proconfig = array['search_path=""','TimeZone=UTC']
          else p.pronargdefaults = 0 and p.proconfig = array['search_path=""'] end)
        and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = spec.digest
        and not exists (select 1 from ${clients}
          where has_function_privilege(client.role, p.oid, 'EXECUTE') <> (spec.worker and client.role = 'service_role')
            or has_function_privilege(client.role, p.oid, 'EXECUTE WITH GRANT OPTION'))
        and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee <> p.proowner and (a.is_grantable or
            (not spec.operator_only and (not spec.worker or a.grantee <> 'service_role'::regrole::oid))))
        and not exists (select 1 from pg_proc other where other.pronamespace = p.pronamespace
          and other.proname = p.proname and other.oid <> p.oid)
    )
  )`;
}

export function plaidPermissionGuard(migrationDigest) {
  return gate(plaidMigration, `
    ${privateTable('mintea_plaid_permissions.scopes', 'item_id', [
      ['item_id','uuid',true], ['revision','uuid',true], ['review','text',false],
      ['item_revision','timestamptz',true], ['repair_lease','uuid',false], ['account_ids','text[]',false],
      ['excluded_ids','text[]',true,"'{}'::text[]"], ['transactions_allowed','boolean',true,'true'],
      ['balances_allowed','boolean',true,'true'],
    ], [['item_id','public.plaid_items','id']])}
    and exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.plaid_items')
      and t.tgname = 'plaid_full_withdrawal' and t.tgenabled in ('O','A') and not t.tgisinternal
      and t.tgfoid = to_regprocedure('mintea_plaid_permissions.withdraw()') and t.tgnargs = 0
      and split_part(pg_get_triggerdef(t.oid), ' EXECUTE FUNCTION ', 1) =
        $trigger$CREATE TRIGGER plaid_full_withdrawal BEFORE UPDATE OF status ON public.plaid_items FOR EACH ROW WHEN ((new.status = 'revoked'::plaid_item_status))$trigger$)
    and ${functions(migrationDigest, plaidMigration, 'mintea_plaid_permissions', [
      ['mintea_plaid_permissions.withdraw()', '', 'trigger', 'trigger'],
      ['mintea_plaid_permissions.authorized(public.plaid_items,text,text)', 'p_item,p_kind,p_account_id', 'boolean', 'private', 's', 'sql'],
      ['mintea_plaid_permissions.budget_ms(public.plaid_items,timestamptz)', 'p_item,p_end', 'bigint', 'private', 's'],
      ['public.begin_plaid_permission_review(uuid,uuid,text,text,text,text,uuid,timestamptz,uuid)',
        'p_item_id,p_household_id,p_provider_item_id,p_environment,p_reason,p_revoked_account_id,p_owner_id,p_expected_updated_at,p_lease_id',
        'jsonb', 'worker'],
      ['public.finish_plaid_permission_review(uuid,uuid,uuid,text,timestamptz,text[],boolean,boolean)',
        'p_item_id,p_household_id,p_review_id,p_outcome,p_expires_at,p_account_ids,p_transactions_allowed,p_balances_allowed',
        'text', 'worker'],
      ['public.read_plaid_permission_dispatch(uuid,uuid,text,uuid,timestamptz,timestamptz)',
        'p_item_id,p_household_id,p_kind,p_claim_id,p_observation_at,p_expires_at', 'jsonb', 'worker','s'],
      ['public.apply_scoped_plaid_transaction_sync(uuid,uuid,text,text,timestamptz,jsonb,jsonb,text[],boolean,uuid)',
        'p_item_id,p_household_id,p_start_cursor,p_next_cursor,p_started_at,p_accounts,p_changes,p_removed,p_initial_history_complete,p_permission_revision,' +
        'applied,added,modified,removed,accounts_imported,review_required', 'record', 'worker','v','plpgsql',
        'boolean,integer,integer,integer,integer,boolean'],
    ])}
  `);
}
