// Read the deployment catalog only. Never query customer receipts, account
// grants, invitation batches or current provider configuration in a probe.
const plaidMigration = '20261228072000_reconcile_plaid_permissions.sql';
const retentionMigration = '20261228073000_minimize_stale_family_invitations.sql';
const expiryMigration = '20261228085550_review_account_declaration_and_expired_records.sql';
const consentMigration = '20261228074000_version_rentcast_monthly_consent.sql';
export const legacyHoldMigration = '20261228078000_hold_legacy_plaid_permissions.sql';
export const plaidCutoverRelease = legacyHoldMigration.slice(0, 14);
export const monthlyConsentRelease = consentMigration.slice(0, 14);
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
  const file = replaced.has(schema + '.' + name) ? plaidMigration
    : schema === 'public' && name === 'claim_rentcast_estimate' ? consentMigration : null;
  const digest = file ? `case when ${installed(file)} then '${migrationDigest(file, name, schema)}' else ${original} end` : original;
  return schema === 'public' && name === 'get_visible_bank_connections'
    ? `case when ${installed(legacyHoldMigration)} then '${migrationDigest(legacyHoldMigration, name, schema)}' else ${digest} end`
    : digest;
}

function privateTable(relation, key, fields, references, checks) {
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
      and not exists (select 1 from (values ${checks.map(expression => `($privacy_check$${expression}$privacy_check$)`).join(', ')}) expected(expr)
        where not exists (select 1 from pg_constraint c where c.conrelid = t.oid and c.contype = 'c'
          and c.convalidated and pg_get_expr(c.conbin, c.conrelid) = expected.expr))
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
    const original = `'${migrationDigest(file, name, schema)}'`;
    const digest = name === 'begin_plaid_permission_review'
      ? `case when ${installed(legacyHoldMigration)} then '${migrationDigest(legacyHoldMigration, name, schema)}' else ${original} end`
      : original;
    return `('${signature}', '${names}', '${result}'::regtype, ${access === 'worker'}, ${access === 'reader'}, ${access !== 'private'},
      ${access === 'operator'}, '${vol}', '${lang}', ${columns}, ${digest})`;
  }).join(',\n        ');
  return `not exists (
    select 1 from (values ${expected}) spec(signature, names, result, worker, reader, definer, operator_only, volatility, language, fields, digest)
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
          where has_function_privilege(client.role, p.oid, 'EXECUTE') <> ((spec.worker and client.role = 'service_role')
              or (spec.reader and client.role = 'authenticated'))
            or has_function_privilege(client.role, p.oid, 'EXECUTE WITH GRANT OPTION'))
        and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee <> p.proowner and (a.is_grantable or
            (not spec.operator_only and not ((spec.worker and a.grantee = 'service_role'::regrole::oid)
              or (spec.reader and a.grantee = 'authenticated'::regrole::oid)))))
        and not exists (select 1 from pg_proc other where other.pronamespace = p.pronamespace
          and other.proname = p.proname and other.oid <> p.oid)
    )
  )`;
}

export function plaidPermissionGuard(migrationDigest) {
  const legacy = gate(legacyHoldMigration, installed(plaidMigration));
  return `(${legacy} and ${gate(plaidMigration, `
    ${privateTable('mintea_plaid_permissions.scopes', 'item_id', [
      ['item_id','uuid',true], ['revision','uuid',true], ['review','text',false],
      ['item_revision','timestamptz',true], ['repair_lease','uuid',false], ['account_ids','text[]',false],
      ['excluded_ids','text[]',true,"'{}'::text[]"], ['transactions_allowed','boolean',true,'true'],
      ['balances_allowed','boolean',true,'true'],
    ], [['item_id','public.plaid_items','id']], [
      "((NOT (review IS DISTINCT FROM 'RECONNECT'::text)) = (repair_lease IS NOT NULL))",
      '((review IS NOT NULL) OR (account_ids IS NOT NULL))',
      '((array_position(account_ids, NULL::text) IS NULL) AND (array_position(excluded_ids, NULL::text) IS NULL))',
      "(review = ANY (ARRAY['USER_ACCOUNT_REVOKED'::text, 'CONSENT_UPDATED'::text, 'LOGIN_REPAIRED'::text, 'RECONNECT'::text]))",
    ])}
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
  `)})`;
}

function validIndex(schema, relation, name, definition, unique = false) {
  return `exists (select 1 from pg_index i where i.indrelid = to_regclass('${schema}.${relation}')
    and i.indexrelid = to_regclass('${schema}.${name}') and i.indisvalid and i.indisready and i.indislive
    and i.indisunique = ${unique} and i.indimmediate and not i.indisexclusion
    and pg_get_indexdef(i.indexrelid) =
      $index$CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${schema}.${relation} USING btree ${definition}$index$)`;
}

export function inviteRetentionGuard(migrationDigest) {
  const schema = 'mintea_family_invite_retention';
  return gate(retentionMigration, `
    exists (select 1 from pg_namespace n where n.nspname = '${schema}'
      and not exists (select 1 from ${clients} where has_schema_privilege(client.role, n.oid, 'USAGE, CREATE')))
    and ${validIndex('public', 'family_invitations', 'family_invitations_retention_idx',
      '(household_id, COALESCE(revoked_at, expires_at), id) WHERE ((accepted_at IS NULL) AND (accepted_by IS NULL))')}
    and ${functions(migrationDigest, retentionMigration, schema, [
      [schema + '.prune(uuid,timestamptz,integer,text)',
        'p_household_id,p_cutoff,p_limit,p_review_digest,expired_count,revoked_count,applied_count,review_digest',
        'record', 'operator', 'v', 'plpgsql', 'integer,integer,integer,text'],
    ])}
  `);
}

export function accountRetentionGuard(migrationDigest) {
  const schema = 'mintea_ephemeral_retention';
  return gate(expiryMigration, `
    exists (select from pg_namespace n where n.nspname = '${schema}'
      and n.nspowner = (select nspowner from pg_namespace where nspname = 'mintea_registration')
      and not exists (select from ${clients} where has_schema_privilege(client.role, n.oid, 'USAGE, CREATE')))
    and ${validIndex('mintea_registration', 'pending_signup', 'signup_expiry', '(declared_at)')}
    and ${functions(migrationDigest, expiryMigration, schema, [
      [schema + '.prune(text,timestamptz,integer,text)',
        'p_kind,p_cutoff,p_limit,p_review_digest,eligible_count,applied_count,review_digest',
        'record', 'operator', 'v', 'plpgsql', 'integer,integer,text'],
      ['public.read_mintea_declaration()', '', 'text', 'reader', 's'],
    ])}
  `);
}

export function monthlyPropertyConsentGuard(migrationDigest) {
  const schema = 'mintea_property_estimates';
  const scopeArgs = 'p_owner_id,p_household_id,p_session_id,p_aal,p_account_id';
  return gate(consentMigration, `
    ${privateTable(schema + '.monthly_consents', 'id', [
      ['id','uuid',true], ['owner_id','uuid',true], ['household_id','uuid',true],
      ['membership_token','uuid',true], ['account_id','uuid',true], ['disclosure_version','text',true],
      ['reviewed_revision','timestamptz',true], ['granted_at','timestamptz',true], ['withdrawn_at','timestamptz',false],
    ], [
      ['owner_id','auth.users','id'], ['household_id','public.households','id'], ['account_id','public.property_details','account_id'],
    ], ['isfinite(reviewed_revision)', '((withdrawn_at IS NULL) OR (withdrawn_at >= granted_at))'])}
    and ${validIndex(schema, 'monthly_consents', 'monthly_estimate_one_open_consent', '(account_id) WHERE (withdrawn_at IS NULL)', true)}
    and ${['account','household','owner'].map(key => validIndex(schema, 'monthly_consents',
      'monthly_estimate_consents_' + key, '(' + key + '_id)')).join('\n    and ')}
    and exists (select 1 from pg_trigger t where t.tgrelid = to_regclass('public.property_details')
      and t.tgname = 'rentcast_project_monthly_consent' and t.tgenabled in ('O','A') and not t.tgisinternal
      and t.tgfoid = to_regprocedure('mintea_property_estimates.project_monthly_consent()') and t.tgnargs = 0
      and split_part(pg_get_triggerdef(t.oid), ' EXECUTE FUNCTION ', 1) =
        $trigger$CREATE TRIGGER rentcast_project_monthly_consent BEFORE INSERT OR UPDATE OF rentcast_consent_at, address_line, city, state, postal_code, property_type, bedrooms, bathrooms, square_footage, household_id ON public.property_details FOR EACH ROW$trigger$)
    and ${functions(migrationDigest, consentMigration, schema, [
      [schema + '.monthly_disclosure()', '', 'jsonb', 'private', 'i', 'sql'],
      [schema + '.active_monthly_consent(uuid)', 'p_account_id', 'uuid', 'private', 's', 'sql'],
      [schema + '.project_monthly_consent()', '', 'trigger', 'private'],
      [schema + '.lock_monthly_consent_scope(uuid,uuid,uuid,text,uuid)', scopeArgs + ',membership_token,updated_at',
        'record', 'private', 'v', 'plpgsql', 'uuid,timestamptz'],
      ['public.read_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid)', scopeArgs, 'jsonb', 'worker'],
      ['public.change_rentcast_monthly_consent(uuid,uuid,uuid,text,uuid,text,text,timestamptz,uuid)',
        scopeArgs + ',p_decision,p_disclosure_version,p_expected_updated_at,p_reference', 'jsonb', 'worker'],
      ['public.save_rentcast_property_value(uuid,uuid,uuid,timestamptz,bigint,bigint,bigint,boolean,boolean)',
        'p_household_id,p_account_id,p_owner_id,p_expected_updated_at,p_value_cents,p_low_cents,p_high_cents,p_monthly,p_bulk',
        'void', 'worker'],
    ])}
  `);
}
