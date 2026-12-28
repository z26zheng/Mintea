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
export const launchHoldSql = `select (${conditions.join('\n  and ')}) is true as held`;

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
