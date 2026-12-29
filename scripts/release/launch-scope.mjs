import { migrationDigest } from './migration-digest.mjs';
import { optionalEmailHeldSql, optionalEmailRelease } from './notification-email.mjs';
import { receiptPrivacyHeld } from './receipt-budget.mjs';

// Run only after the catalog checks on the fully migrated release. Check
// operator settings, never return addresses, memberships or provider IDs.
// A restricted deployment login must not mistake invisible rows for no rows.
const approvals = [
  ['public.native_push_projects', 'enabled is distinct from false'],
  ['mintea_billing.policy', 'checkout_enabled is distinct from false'],
  ['public.automated_savings_programs', "provider = 'dwolla-sandbox' and active is distinct from false"],
  ['mintea_credit.testers', "mode = 'spinwheel-sandbox' and enabled_until > statement_timestamp()"],
];
const closedPolicies = [
  'mintea_plaid_pilot.policy', 'mintea_bridge.activity_control',
  'mintea_property_estimates.policy', 'bill_concierge.settings',
];
const conditions = [
  `(select count(*) = 1 and bool_and(singleton and us_email is false and ca_outside_quebec_email is false)
    from mintea_registration.launch)`,
  receiptPrivacyHeld,
  `not pg_catalog.row_security_active('mintea_mail.optional_sender_review'::regclass)`,
  optionalEmailHeldSql,
  ...closedPolicies.map(policy =>
    `(select count(*) = 1 and bool_and(singleton and enabled is false) from ${policy})`),
  ...approvals.map(([table, active]) =>
    `(not pg_catalog.row_security_active('${table}'::regclass) and not exists (select from ${table} where ${active}))`),
];
const held = conditions.join('\n  and ');
const distributionRelease = '20261229002000';
const distributionFile = distributionRelease + '_require_current_launch_holds.sql';
// Keep the anonymous decision and the deployment role's direct check identical.
// A change to either requires an accompanying reviewed migration.
const distributionDigest = migrationDigest(distributionFile, 'mintea_distribution_version', 'public', body => {
  const expected = `
  select contract || '@' || revision
  from mintea_deploy.backend
  where singleton and revision is not null and (
    ${held.replaceAll('\n', '\n    ')}
  ) is true
`;
  if (body !== expected) throw new Error('The distribution and publication hold checks disagree.');
  return body;
});

// Check the routine without executing it under the deployment identity.
const projection = `exists (
  select from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
  join pg_catalog.pg_namespace n on n.nspname = 'mintea_deploy'
  where p.oid = to_regprocedure('public.mintea_distribution_version()') and p.proowner = n.nspowner
    and p.prokind = 'f' and l.lanname = 'sql' and p.provolatile = 's' and p.prosecdef
    and not p.proretset and not p.proleakproof and not p.proisstrict and p.proparallel = 'u'
    and p.prorettype = 'text'::regtype and p.proargnames is null
    and p.proconfig = array['search_path=""', 'row_security=off']
    and encode(sha256(convert_to(replace(p.prosrc, chr(13) || chr(10), chr(10)), 'UTF8')), 'hex') = '${distributionDigest}'
    and not exists (select from pg_catalog.pg_proc other
      where other.pronamespace = p.pronamespace and other.proname = p.proname and other.oid <> p.oid)
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
    and not has_function_privilege('service_role', p.oid, 'EXECUTE')
    and not exists (select from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f',p.proowner))) a
      where a.grantee <> p.proowner and (a.grantee <> 'anon'::regrole or a.is_grantable))
)`;
export const distributionGuardSql = `exists (
  select 1 from supabase_migrations.schema_migrations where version = '${distributionRelease}'
) and ${projection}`;

export const launchHoldSql = `select (${held}
  and ${projection}) is true as held`;

// Older workers can still admit new work, even for an already issued link,
// saved permission or queued job. Also repeat the drain after an interrupted
// publication. Original deployments only had the first seven of these workers.
const original = [
  'address-search', 'email-welcome', 'notification-dispatch', 'plaid-exchange',
  'plaid-link-token', 'plaid-sync', 'property-value',
];
const later = [
  ['20261221003100', 'transaction-receipt'],
  ['20261221013300', 'native-push-dispatch'],
  ['20261222110000', 'savings-transfer-worker'],
  ['20261222120100', 'credit-report'],
  ['20261224100000', 'simplefin-connect'],
  ['20261228010000', 'connect-billing'],
];

export function launchCutoverWorkers({ populated, published, plan }) {
  if (!populated || (published && plan.latest >= optionalEmailRelease)) return [];
  // Keep opt-out and provider feedback, billing webhooks and owner
  // disconnection running. The earlier bank fence has its own drain.
  return [...original, ...later.filter(([first]) => first <= plan.latest).map(([, name]) => name)];
}
