// Inspect the catalog only. Release checks must never record a price or select
// a reader's private payment on their behalf.
import { familyRoleRelease } from './family-role.mjs';

const migration = '20261226182000_review_self_service_subscription_rate.sql';
const evidenceMigration = '20261226233000_exclude_transfers_from_subscription_evidence.sql';
const functions = [
  ['read_subscription_rate_reviews', 'p_household_id uuid', 'read',
    'id uuid,bill_id uuid,plan_revision timestamptz,baseline_cents bigint,confirmed_cents bigint,first_charge_on date,' +
    'currency text,cadence text,comparable boolean,revision integer,current boolean,evidence_needs_review boolean,' +
    'payment_id uuid,payment_date date,payment_cents bigint,payment_revision timestamptz'],
  ['list_subscription_rate_review_payments', 'p_household_id uuid,p_review_id uuid,p_revision integer', 'read',
    'payment_id uuid,payment_revision timestamptz,payment_date date,payment_cents bigint,description text'],
  ['create_subscription_rate_review',
    'p_household_id uuid,p_bill_id uuid,p_plan_revision timestamptz,p_currency text,p_review_id uuid,' +
    'p_confirmed_cents bigint,p_first_charge_on date,p_comparable boolean', 'write'],
  ['confirm_subscription_rate_review_payment',
    'p_household_id uuid,p_review_id uuid,p_revision integer,p_payment_id uuid,p_payment_revision timestamptz', 'write'],
  ['remove_subscription_rate_review', 'p_household_id uuid,p_review_id uuid,p_revision integer', 'write'],
  ['finish_subscription_rate_review_create', 'p_household_id uuid,p_review_id uuid', 'write'],
  ['adopt_manual_subscription_price',
    'p_household_id uuid,p_bill_id uuid,p_plan_revision timestamptz,p_nominal_date date,p_due_date date,p_reporting_date date,' +
    'p_payment_id uuid,p_payment_date date,p_amount_cents bigint', 'write', null, 'boolean'],
  ['subscription_rate_plan_is_private', 'plan public.recurring_bill_plans,funding public.accounts', 'helper'],
  ['subscription_rate_payment_is_eligible',
    'review public.subscription_rate_reviews,plan public.recurring_bill_plans,payment public.transactions,reporting_day date', 'helper'],
  ['subscription_rate_debit_has_current_claim',
    'review public.subscription_rate_reviews,payment public.transactions,reporting_day date', 'helper'],
  ['subscription_rate_payment_has_duplicate',
    'review public.subscription_rate_reviews,plan public.recurring_bill_plans,payment public.transactions,reporting_day date', 'helper'],
  ['lock_subscription_rate_member', 'p_household_id uuid', 'lock', 'user_id uuid,membership_token uuid,timezone text'],
  ['invalidate_subscription_rate_plan', '', 'trigger'],
  ['invalidate_subscription_rate_payment', '', 'trigger'],
  ['invalidate_subscription_rate_debit', '', 'trigger'],
];

const triggers = [
  ['recurring_bill_plans', 'invalidate_subscription_rate_plan',
    ['household_id', 'user_id', 'account_id', 'name', 'amount_cents', 'currency', 'cadence', 'anchor_date',
      'month_anchor_day', 'state', 'classification', 'cancellation_effective_date', 'cancellation_payee_key',
      'subscription_price_history', 'source_payment_id', 'evidence_ids', 'card_account_id']],
  ['accounts', 'invalidate_subscription_rate_payment',
    ['visibility', 'owner_user_id', 'household_id', 'is_hidden', 'deleted_at', 'merged_into_account_id', 'type', 'currency']],
  ['transactions', 'invalidate_updated_subscription_rate_debit', ['updated_at'], 'invalidate_subscription_rate_debit'],
  ['transactions', 'invalidate_deleted_subscription_rate_debit', [], 'invalidate_subscription_rate_debit', 9],
];

export function subscriptionRateReviewGuard(migrationDigest) {
  const args = (spec) => spec ? spec.split(',').map((column) => column.split(' ')) : [];
  const functionsSql = functions.map(([name, inputs, kind, outputs, resultType]) => {
    const parameters = args(inputs);
    const columns = [...parameters, ...args(outputs)];
    const signature = parameters.map(([, type]) => type).join(',');
    const names = columns.map(([key]) => key).join(',');
    const table = Boolean(outputs);
    const callable = kind === 'read' || kind === 'write';
    const sql = kind === 'read' || kind === 'helper';
    const result = resultType ?? { read: 'record', write: 'void', helper: 'boolean', trigger: 'trigger', lock: 'record' }[kind];
    const modes = table
      ? `array[${columns.map((_, index) => index < parameters.length ? "'i'" : "'t'").join(',')}]::"char"[]`
      : 'null::"char"[]';
    const types = table
      ? `array[${columns.map(([, type]) => `'${type}'::regtype`).join(',')}]::oid[]`
      : 'null::oid[]';
    const source = name === 'subscription_rate_payment_is_eligible' ? evidenceMigration : migration;
    const digest = name === 'lock_subscription_rate_member'
      ? `case when exists (select 1 from supabase_migrations.schema_migrations where version = '${familyRoleRelease}')
          then '${migrationDigest(familyRoleRelease + '_review_family_member_role_changes.sql', name)}'
          else '${migrationDigest(source, name)}' end`
      : `'${migrationDigest(source, name)}'`;
    return `('public.${name}(${signature})', '${names}', ${callable}, ${callable || kind === 'trigger'}, '${sql ? 'sql' : 'plpgsql'}',
        '${sql ? 's' : 'v'}', '${result}'::regtype, ${table}, ${modes}, ${types}, ${digest})`;
  }).join(',\n      ');
  const triggersSql = triggers.map(([table, name, columns, fn = name, kind = 17]) => {
    const condition = columns.map(column => `old.${column}ISDISTINCTFROMnew.${column}`).join('OR');
    const predicate = condition ? `'WHEN${condition}EXECUTEFUNCTION'` : 'null';
    return `('public.${table}', '${name}', 'public.${fn}()', ${kind}, ${predicate})`;
  }).join(',\n      ');

  return `
  exists (select 1 from supabase_migrations.schema_migrations where version = '20261226182000')
  and not exists (
    select 1 from (values ('public.subscription_rate_reviews'), ('public.subscription_rate_review_requests')) private(name)
    where not exists (
      select 1 from pg_catalog.pg_class rel
      where rel.oid = to_regclass(private.name) and rel.relkind = 'r' and rel.relrowsecurity and not rel.relforcerowsecurity
        and exists (
          select 1 from pg_catalog.pg_policy gate
          where gate.polrelid = rel.oid and gate.polname = 'financial_mfa_gate'
            and gate.polcmd = '*' and not gate.polpermissive and gate.polroles = array['authenticated'::regrole::oid]
            and regexp_replace(replace(pg_get_expr(gate.polqual, gate.polrelid),
              ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
              in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
            and regexp_replace(replace(pg_get_expr(gate.polwithcheck, gate.polrelid),
              ' AS financial_mfa_authorized', ''), '[[:space:]]', '', 'g')
              in ('(SELECTfinancial_mfa_authorized())', '(SELECTpublic.financial_mfa_authorized())')
            and exists (
              select 1 from pg_catalog.pg_depend dependency
              where dependency.classid = 'pg_catalog.pg_policy'::regclass and dependency.objid = gate.oid
                and dependency.refclassid = 'pg_catalog.pg_proc'::regclass
                and dependency.refobjid = to_regprocedure('public.financial_mfa_authorized()')
            )
        )
        and not exists (
          select 1 from pg_catalog.pg_policy p
          where p.polrelid = rel.oid and p.polname <> 'financial_mfa_gate'
        )
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rel.relacl, pg_catalog.acldefault('r', rel.relowner))) acl
          where acl.grantee <> rel.relowner
        )
        and not exists (
          select 1 from pg_catalog.pg_attribute col, lateral pg_catalog.aclexplode(col.attacl) acl
          where col.attrelid = rel.oid and not col.attisdropped and acl.grantee <> rel.relowner
        )
        and not exists (
          select 1 from (values ('anon'), ('authenticated'), ('service_role')) api(role_name)
          where has_table_privilege(api.role_name, rel.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             or has_any_column_privilege(api.role_name, rel.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
        )
    )
  )
  and not exists (
    select 1 from (values
      ('subscription_rate_review_requests', 'PRIMARY KEY (reader_id, id)'),
      ('subscription_rate_review_requests', 'FOREIGN KEY (reader_id) REFERENCES auth.users(id) ON DELETE CASCADE'),
      ('subscription_rate_reviews', 'PRIMARY KEY (id)'),
      ('subscription_rate_reviews', 'UNIQUE (bill_id)'),
      ('subscription_rate_reviews', 'UNIQUE (payment_id)'),
      ('subscription_rate_reviews', 'FOREIGN KEY (reader_id) REFERENCES auth.users(id) ON DELETE CASCADE'),
      ('subscription_rate_reviews', 'FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE'),
      ('subscription_rate_reviews', 'FOREIGN KEY (bill_id) REFERENCES recurring_bill_plans(id) ON DELETE CASCADE'),
      ('subscription_rate_reviews', 'FOREIGN KEY (household_id, reader_id) REFERENCES household_members(household_id, user_id) ON DELETE CASCADE')
    ) expected(relation, definition)
    where not exists (
      select 1 from pg_catalog.pg_constraint c
      where c.conrelid = to_regclass('public.' || expected.relation) and c.convalidated and not c.condeferrable
        and replace(pg_get_constraintdef(c.oid), 'REFERENCES public.', 'REFERENCES ') = expected.definition
        and not exists (select 1 from pg_catalog.pg_trigger fk where fk.tgconstraint = c.oid and fk.tgenabled not in ('O','A'))
    )
  )
  and not exists (
    select 1 from (values
      ${triggersSql}
    ) expected(relation, name, handler, kind, condition)
    where not exists (
      select 1 from pg_catalog.pg_trigger tr
      where tr.tgrelid = to_regclass(expected.relation) and tr.tgname = expected.name
        and tr.tgfoid = to_regprocedure(expected.handler) and tr.tgenabled in ('O','A')
        and tr.tgtype = expected.kind and tr.tgattr = ''::int2vector and tr.tgnargs = 0 and not tr.tgisinternal
        and case when expected.condition is null then tr.tgqual is null
          else tr.tgqual is not null
            and position(expected.condition in regexp_replace(pg_get_triggerdef(tr.oid), '[[:space:]()]', '', 'g')) > 0 end
    )
  )
  and not exists (
    select 1 from (values
      ${functionsSql}
    ) expected(signature, names, callable, definer, language, volatility, result_type, is_set, modes, types, digest)
    where not exists (
      select 1 from pg_catalog.pg_proc rpc
      join pg_catalog.pg_language lang on lang.oid = rpc.prolang
      where rpc.oid = to_regprocedure(expected.signature) and rpc.prokind = 'f' and lang.lanname = expected.language
        and rpc.proargnames is not distinct from string_to_array(nullif(expected.names, ''), ',')
        and rpc.proargmodes is not distinct from expected.modes and rpc.proallargtypes is not distinct from expected.types
        and rpc.pronargdefaults = 0 and rpc.provariadic = 0 and rpc.proretset = expected.is_set
        and rpc.prorettype = expected.result_type and rpc.prosecdef = expected.definer and not rpc.proisstrict
        and not rpc.proleakproof and rpc.proparallel = 'u' and rpc.proconfig = array['search_path=""']
        and rpc.provolatile::text = expected.volatility
        and encode(sha256(convert_to(replace(rpc.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = expected.digest
        and has_function_privilege('authenticated', rpc.oid, 'EXECUTE') = expected.callable
        and not has_function_privilege('anon', rpc.oid, 'EXECUTE')
        and not has_function_privilege('service_role', rpc.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.aclexplode(coalesce(rpc.proacl, pg_catalog.acldefault('f', rpc.proowner))) acl
          where acl.privilege_type = 'EXECUTE' and acl.grantee <> rpc.proowner
            and (acl.is_grantable or not (expected.callable and acl.grantee = 'authenticated'::regrole::oid))
        )
        and not exists (select 1 from pg_catalog.pg_proc other
          where other.pronamespace = rpc.pronamespace and other.proname = rpc.proname and other.oid <> rpc.oid)
    )
  )`;
}
