/**
 * How healthy a bank connection is, and what the user should do about it.
 *
 * A stale balance that looks current is the worst failure this app can have —
 * every total, chart and budget downstream inherits it silently. So staleness
 * is treated as a first-class state rather than something the user infers from
 * a date, and every unhealthy state names an action.
 *
 * Free of relative runtime imports so it stays unit-testable under Node's type
 * stripping; the row type below is type-only and erases away.
 */
import type { BankConnection, PlaidItemRow } from '../types/database';

export type ConnectionSeverity = 'ok' | 'info' | 'warning' | 'critical';

export type ConnectionHealth = {
  severity: ConnectionSeverity;
  /** Short status for a badge. */
  label: string;
  /** One sentence on what is wrong, in the user's terms. */
  detail: string;
  /** Recovery option, if one is available. */
  action: 'reconnect' | 'review-connection' | 'import-statement' | null;
};

type ConnectionAssessment = Pick<PlaidItemRow,
  'status' | 'error_code' | 'error_message' | 'last_synced_at' | 'consent_expires_at'>;

/** Past this, a connection that reports success is still not trustworthy. */
export const STALE_AFTER_DAYS = 5;

/** Plaid consent expiry becomes worth warning about this far ahead. */
export const CONSENT_WARNING_DAYS = 14;

const DAY_MS = 86_400_000;

export function daysBetween(from: Date, to: Date): number {
  return Math.floor((to.getTime() - from.getTime()) / DAY_MS);
}

/**
 * Plaid's error codes are precise but not for humans. These cover the states a
 * user can act on; anything else falls back to the message Plaid supplied so a
 * new code is never swallowed silently.
 */
const ERROR_COPY: Record<string, string> = {
  ITEM_LOGIN_REQUIRED:
    'Your bank needs you to sign in again before it will share new data.',
  PENDING_EXPIRATION:
    'Your bank is about to withdraw access. Reconnect to keep this account updating.',
  ITEM_LOCKED:
    'Your bank has locked the account, usually after too many sign-in attempts. Unlock it with the bank, then reconnect.',
  INVALID_CREDENTIALS:
    'The saved sign-in details no longer work. Reconnect to enter them again.',
  INVALID_MFA:
    'The two-factor response was not accepted. Reconnect to try again.',
  INSUFFICIENT_CREDENTIALS:
    'Your bank asked for more information than was provided. Reconnect to finish.',
  USER_PERMISSION_REVOKED:
    'Access was revoked at the bank. Reconnect to restore it.',
};

/** Which statuses the user can resolve by re-authenticating. */
const RECONNECTABLE = new Set([
  'login_required',
  'pending_expiration',
  'revoked',
  'error',
]);

export const isUnsupportedPlaidLinkExit = (code: unknown) => code === 'ITEM_NOT_SUPPORTED' || code === 'INSTITUTION_NO_LONGER_SUPPORTED';

export function recommendPlaidStatementImport(code: unknown) {
  return isUnsupportedPlaidLinkExit(code) || code === 'PRODUCTS_NOT_SUPPORTED' || code === 'NO_ACCOUNTS';
}

export type PlaidStatementRecovery = 'import-first' | 'retry-first';

const isPlaidInstitutionUnavailable = (code: unknown) =>
  code === 'INSTITUTION_DOWN' || code === 'INSTITUTION_NOT_RESPONDING' || code === 'INSTITUTION_NOT_AVAILABLE';

export function plaidStatementRecovery(code: unknown): PlaidStatementRecovery | undefined {
  if (recommendPlaidStatementImport(code)) return 'import-first';
  if (isPlaidInstitutionUnavailable(code)) return 'retry-first';
}

export function isUnsupportedBankConnection(item: Pick<PlaidItemRow, 'status' | 'error_code'>): boolean {
  return item.status !== 'good' && (isUnsupportedPlaidLinkExit(item.error_code) || item.error_code === 'SETUP_ACCOUNTS_UNSUPPORTED');
}

export function isBalanceRefreshUnsupported(item: Pick<PlaidItemRow, 'status' | 'error_code'>): boolean {
  return item.status === 'error' && item.error_code === 'BALANCE_REFRESH_UNSUPPORTED';
}

export function isPlaidSetupPending(item: Pick<PlaidItemRow, 'status' | 'error_code'>): boolean {
  return item.status === 'error' && item.error_code === 'INITIAL_SETUP_PENDING';
}

export const PLAID_SETUP_PENDING_LABEL = 'Account setup pending';
export const PLAID_SETUP_PENDING_DETAIL = 'Your bank connection was saved. In Settings, open Banks and choose Refresh banks to finish importing accounts.';

export const BALANCE_REFRESH_UNAVAILABLE_LABEL = 'Balance refresh unavailable';
const BALANCE_REFRESH_LIMITATION = 'Plaid can’t refresh balances through this connection.';
const CHECK_CURRENT_BALANCES = 'Check your bank for current balances.';
export const BALANCE_REFRESH_UNAVAILABLE_DETAIL =
  `${BALANCE_REFRESH_LIMITATION} Transactions may still update. ${CHECK_CURRENT_BALANCES}`;

/** Only fixed messages leave the SDK callback. */
export function plaidLinkExitMessage(code: unknown): string {
  if (isUnsupportedPlaidLinkExit(code)) return 'Plaid can’t sync this bank. You can import a statement from your bank.';
  if (isPlaidInstitutionUnavailable(code)) return 'Your bank is unavailable through Plaid right now. Try again later or import a statement.';
  switch (code) {
    case 'PRODUCTS_NOT_SUPPORTED':
    case 'NO_ACCOUNTS':
      return 'Plaid couldn’t find an eligible account for this connection. You can import a statement from your bank.';
    case 'ITEM_LOCKED':
      return 'Your bank locked this sign-in. Unlock it directly with your bank before trying again.';
    case 'INVALID_CREDENTIALS':
    case 'INSUFFICIENT_CREDENTIALS':
    case 'ITEM_LOGIN_REQUIRED':
      return 'Your bank sign-in couldn’t be verified. Check that you can sign in directly with your bank, then try again in Plaid.';
    case 'INVALID_MFA':
      return 'Your bank didn’t accept the verification. Check it through your bank before trying again in Plaid.';
    default:
      return 'Plaid couldn’t finish connecting this bank. Try again or use a statement from your bank.';
  }
}

export function assessConnection(
  item: ConnectionAssessment,
  now: Date,
  canManage = true,
): ConnectionHealth {
  const remaining = item.consent_expires_at ? Date.parse(item.consent_expires_at) - now.getTime() : null;
  const consentExpired = remaining !== null && remaining <= 0;
  const pendingExpiration = item.status === 'pending_expiration';

  // A shared account exposes the connection status but can omit the reason.
  // Avoid prescribing a reconnect that only the owner could attempt.
  if (!canManage && item.status !== 'good') {
    const expiring = pendingExpiration && !consentExpired;
    return {
      severity: expiring ? 'warning' : 'critical',
      label: expiring ? 'Expiring soon' : 'Needs attention',
      detail: expiring ? 'Access to bank updates is expiring soon.' : 'Some updates from this bank may be unavailable.',
      action: null,
    };
  }
  if (item.error_code === 'BANK_PERMISSION_REVIEW' && !consentExpired) {
    return {
      severity: 'critical',
      label: 'Bank updates paused',
      detail: 'Mintea couldn’t confirm which accounts your bank can share. Reconnect to review access. Your saved history is still here.',
      action: 'reconnect',
    };
  }
  if (isUnsupportedBankConnection(item)) {
    return {
      severity: 'critical',
      label: 'Unsupported',
      detail: 'Your bank no longer supports syncing through this connection.',
      action: 'import-statement',
    };
  }

  const balanceRefreshUnsupported = isBalanceRefreshUnsupported(item);
  const setupPending = isPlaidSetupPending(item);
  // The pending status can outlast the bank's known consent deadline.
  if (item.status !== 'good' && !balanceRefreshUnsupported && !setupPending && item.error_code !== 'BANK_PERMISSION_REVIEW' &&
      !(pendingExpiration && consentExpired)) {
    const copy =
      (item.error_code ? ERROR_COPY[item.error_code] : undefined) ??
      item.error_message ??
      'This connection stopped working. Reconnect to restore it.';

    return {
      severity: pendingExpiration ? 'warning' : 'critical',
      label:
        item.status === 'login_required'
          ? 'Needs sign-in'
          : pendingExpiration
            ? 'Expiring soon'
            : item.status === 'revoked'
              ? 'Revoked'
              : 'Error',
      detail: copy,
      action: RECONNECTABLE.has(item.status) ? 'reconnect' : null,
    };
  }

  // Consent applies to transaction access independently of balance coverage.
  if (remaining !== null) {
    const days = Math.ceil(remaining / DAY_MS);
    const balanceLimitation = balanceRefreshUnsupported ? ` ${BALANCE_REFRESH_LIMITATION} ${CHECK_CURRENT_BALANCES}` : '';

    if (consentExpired) {
      return {
        severity: 'critical',
        label: 'Access expired',
        detail: canManage ? `Your bank has withdrawn access. ${balanceRefreshUnsupported
          ? 'Reconnect to resume transaction updates.' : 'Reconnect to start updating again.'}${balanceLimitation}`
          : 'Access to bank updates has expired.',
        action: canManage ? 'reconnect' : null,
      };
    }

    if (days <= CONSENT_WARNING_DAYS) {
      return {
        severity: 'warning',
        label: 'Expiring soon',
        detail: canManage ? `Your bank withdraws access in ${days} day${
          days === 1 ? '' : 's'
        }. Reconnect to avoid a gap${balanceRefreshUnsupported ? ' in transaction updates' : ''}.${balanceLimitation}`
          : 'Access to bank updates is expiring soon.',
        action: canManage ? 'reconnect' : null,
      };
    }
  }

  if (setupPending) {
    return { severity: 'warning', label: PLAID_SETUP_PENDING_LABEL, detail: PLAID_SETUP_PENDING_DETAIL, action: null };
  }

  if (balanceRefreshUnsupported) {
    return {
      severity: 'warning',
      label: BALANCE_REFRESH_UNAVAILABLE_LABEL,
      detail: BALANCE_REFRESH_UNAVAILABLE_DETAIL,
      action: null,
    };
  }

  if (item.error_code === 'BANK_ACCESS_CHANGED') {
    return canManage ? {
      severity: 'warning',
      label: 'Bank access changed',
      detail: 'Some accounts or balances have stopped updating. Saved history is still here. Reconnect to review access.',
      action: 'reconnect',
    } : {
      severity: 'warning', label: 'Needs attention', detail: 'Some updates from this bank may be incomplete.', action: null,
    };
  }
  const age = item.last_synced_at ? daysBetween(new Date(item.last_synced_at), now) : null;
  if (age !== null && age >= STALE_AFTER_DAYS) {
    return {
      severity: 'warning',
      label: 'Out of date',
      // No reconnect offered: the connection reports healthy, so re-auth is
      // unlikely to be the fix and would send the user through Link for nothing.
      detail: `No new data for ${age} days. Balances and totals may be behind.`,
      action: null,
    };
  }

  if (item.error_code === 'BALANCE_REFRESH_INCOMPLETE' && canManage) {
    return {
      severity: 'warning',
      label: 'Some balances may be out of date',
      detail: `Plaid’s last balance update was incomplete. Transactions may still update. ${CHECK_CURRENT_BALANCES}`,
      action: null,
    };
  }

  if (item.error_code === 'BALANCE_REFRESH_INCOMPLETE' || item.error_code === 'BANK_UPDATES_INCOMPLETE') {
    return {
      severity: 'warning',
      label: 'Needs attention',
      detail: 'Some updates from this bank may be incomplete.',
      action: null,
    };
  }

  if (age === null) {
    return {
      severity: 'info',
      label: 'Not synced yet',
      detail: 'Waiting for the first sync from your bank.',
      action: null,
    };
  }

  return {
    severity: 'ok',
    label: 'Connected',
    detail:
      age <= 0
        ? 'Synced today.'
        : `Synced ${age} day${age === 1 ? '' : 's'} ago.`,
    action: null,
  };
}

/** Existing live connections can be reviewed or disconnected during the launch hold. */
export function assessConnectionForLaunch(
  item: ConnectionAssessment & Pick<BankConnection, 'plaid_environment'>,
  now: Date,
): ConnectionHealth {
  const health = assessConnection(item, now);
  // The legacy connection projection can omit the environment. Require explicit
  // Sandbox evidence before suggesting a repair.
  if (item.plaid_environment === 'sandbox') return health;
  if (health.action === 'reconnect') {
    const status = health.label === 'Expiring soon' ? 'Access to bank updates is expiring soon. '
      : health.label === 'Access expired' || item.status === 'revoked' ? 'Access to bank updates has been withdrawn. '
        : item.error_code === 'BANK_PERMISSION_REVIEW' ? 'Mintea couldn’t confirm which accounts your bank can share. '
          : item.error_code === 'BANK_ACCESS_CHANGED' ? 'Some accounts or balances have stopped updating. ' : '';
    return {
      ...health,
      detail: `${status}Reconnecting live banks is paused. Review or disconnect this bank in Settings. Your saved history is still here.`,
      action: 'review-connection',
    };
  }
  if (health.label === PLAID_SETUP_PENDING_LABEL) {
    return { ...health, detail: 'Finishing live bank setup is paused. You can review or disconnect this connection in Settings.' };
  }
  return health;
}

const RANK: Record<ConnectionSeverity, number> = {
  ok: 0,
  info: 1,
  warning: 2,
  critical: 3,
};

export type ConnectionSummary = {
  severity: ConnectionSeverity;
  /** How many connections are not fully healthy. */
  needingAttention: number;
  /** Banner copy, or null when everything is fine. */
  message: string | null;
};

/**
 * One line for the whole household, for a banner somewhere the user already
 * looks — finding out that a balance is stale should not require a trip to
 * Settings.
 */
export function summarizeConnections(
  items: Array<
    Pick<
      PlaidItemRow,
      | 'status'
      | 'error_code'
      | 'error_message'
      | 'last_synced_at'
      | 'consent_expires_at'
      | 'institution_name'
    >
  >,
  now: Date,
): ConnectionSummary {
  const unhealthy = items
    .map((item) => ({ item, health: assessConnection(item, now) }))
    .filter(({ health }) => health.severity === 'warning' || health.severity === 'critical')
    .sort((a, b) => RANK[b.health.severity] - RANK[a.health.severity]);

  if (unhealthy.length === 0) {
    return { severity: 'ok', needingAttention: 0, message: null };
  }

  const worst = unhealthy[0]!;
  const name = worst.item.institution_name ?? 'One of your banks';
  const others = unhealthy.length - 1;

  return {
    severity: worst.health.severity,
    needingAttention: unhealthy.length,
    message:
      others === 0
        ? `${name}: ${worst.health.detail}`
        : `${name}: ${worst.health.detail} ${others} other connection${
            others === 1 ? ' also needs' : 's also need'
          } attention.`,
  };
}
