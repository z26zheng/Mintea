import { timeoutManager } from '@tanstack/react-query';
import { readAccountPages } from '../domain/accountPages';
import { ensurePageReadActive } from '../domain/exportPages';
import { invokeFunction, unwrap, type MinteaClient } from './client';
import { fetchAccounts, fetchPlaidItems, attachInstitutions } from './accounts';
import { fetchProfile } from './session';
import { fetchBillTracking, fetchRecurringHistory } from './recurring';
import { formatFullDate, formatMonthLabel, toIsoDateInTimeZone } from '../domain/dates';
import { addBillDays, buildRecurringWorkspace } from '../domain/recurring';
import { parseBudgetReminderTarget } from '../domain/budget';
import { assessConnectionForLaunch } from '../domain/connectionHealth';
import { findOwnedDuplicateAccountCandidates } from '../domain/dataTrust';
import {
  applyNotificationStates,
  buildAccountAlerts,
  buildBillDueAlerts,
  buildBudgetReminder,
  buildDerivedNotifications,
  isAlertEnabled,
  isBudgetReminderKind,
  isOptionalAlertEmailKind,
  upcomingBillReminderEvents,
  type AlertPreference,
  type AlertPreferenceKind,
  type AlertQuietHoursSnapshot,
  type InAppNotification,
  type OptionalAlertEmailKind,
  type StoredNotification,
} from '../domain/notifications';
import type { AccountAlertRuleRow, AccountRow, Database, NotificationRow, NotificationStateRow, ProfileRow } from '../types/database';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];
const DEFAULT_DERIVED_DISMISSAL_MS = 24 * 60 * 60 * 1000;
const OPTIONAL_ALERT_WAIT_MS = 4_000;

// Web and native supply the controller. Core uses the SDK signal type.
const { AbortController } = globalThis as unknown as {
  AbortController: new () => { signal: RequestSignal; abort: () => void };
};

export type NotificationEvaluationResult = {
  evaluated: true;
  month: string;
  notificationsUpserted: number;
  conditionsResolved: number;
};

export type NotificationDispatchResult = {
  attempted: number;
  sent: number;
  suppressed: number;
  failed: number;
};

/** Runs the server-owned condition evaluators for the caller's household. */
export function evaluateNotifications(
  client: MinteaClient,
): Promise<NotificationEvaluationResult> {
  return invokeFunction<NotificationEvaluationResult>(
    client,
    'notification-evaluate',
  );
}

/** Drains the caller's email outbox using its current read/preferences state. */
export function dispatchNotificationEmails(
  client: MinteaClient,
): Promise<NotificationDispatchResult> {
  return invokeFunction<NotificationDispatchResult>(
    client,
    'notification-dispatch',
  );
}

/** Only recipient interaction state is persisted; conditions are recomputed. */
export async function fetchNotificationStates(
  client: MinteaClient,
  scope?: NotificationStateScope,
  signal?: RequestSignal,
): Promise<NotificationStateRow[]> {
  let query = client.from('notification_states').select('*').order('updated_at', { ascending: false });
  if (scope) query = query.eq('user_id', scope.userId).eq('household_id', scope.householdId);
  return unwrap(await (signal ? query.abortSignal(signal) : query));
}

/** Reads durable alerts visible in the recipient's current household. */
export async function fetchStoredNotifications(
  client: MinteaClient,
  householdId?: string,
  recipientId?: string,
  signal?: RequestSignal,
): Promise<StoredNotification[]> {
  let query = client.from('notifications').select('*').is('resolved_at', null)
    .order('occurred_at', { ascending: false });
  if (householdId) query = query.eq('household_id', householdId);
  if (recipientId) query = query.eq('recipient_user_id', recipientId);
  const rows: NotificationRow[] = unwrap(await (signal ? query.abortSignal(signal) : query));

  return rows.map((row) => ({
    id: row.id,
    key: row.notification_key,
    class: row.notification_class,
    kind: row.notification_kind as StoredNotification['kind'],
    severity: row.severity,
    icon: row.icon,
    title: row.title,
    message: row.message,
    actionLabel: row.action_label,
    href: row.href,
    payload:
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {},
    occurredAt: row.occurred_at,
    resolvedAt: row.resolved_at,
    version: row.version,
  }));
}

const ALERT_PREFERENCE_COLUMNS = 'notification_kind,in_app_enabled,email_enabled,quiet_hours_start,quiet_hours_end,timezone';

export type AlertDeliverySettings = {
  rows: AlertPreference[];
  versionedEmailChoices: boolean;
};

export async function fetchAlertDeliverySettings(
  client: MinteaClient, userId: string, signal?: RequestSignal,
): Promise<AlertDeliverySettings> {
  const request = client.from('notification_preferences')
    .select(`${ALERT_PREFERENCE_COLUMNS},email_choice_version`).eq('user_id', userId);
  const result = await (signal ? request.abortSignal(signal) : request);
  const { error } = result;
  const missingVersion = error && /\bemail_choice_version\b/.test(error.message)
    && (error.code === '42703' || (error.code === 'PGRST204' && /\bnotification_preferences\b/.test(error.message)));
  if (!missingVersion) return { rows: unwrap(result), versionedEmailChoices: true };

  const legacy = client.from('notification_preferences').select(ALERT_PREFERENCE_COLUMNS).eq('user_id', userId);
  const rows = unwrap(await (signal ? legacy.abortSignal(signal) : legacy));
  return { rows: rows.map((row) => ({ ...row, email_choice_version: null })), versionedEmailChoices: false };
}

export async function fetchAlertPreferences(client: MinteaClient, userId: string, signal?: RequestSignal): Promise<AlertPreference[]> {
  return (await fetchAlertDeliverySettings(client, userId, signal)).rows;
}

const OPTIONAL_EMAIL_DISCLOSURE = 'optional-alerts-v1';
type OptionalEmailConsentOffer = { review_id: string; legal_name: string; reply_to: string; postal_address: string;
  disclosure: typeof OPTIONAL_EMAIL_DISCLOSURE };

export async function fetchOptionalEmailConsentOffer(client: MinteaClient, signal?: RequestSignal): Promise<OptionalEmailConsentOffer | 'paused' | null> {
  // Opt-out and in-app settings must not wait indefinitely for an optional
  // sender disclosure. An unavailable offer can only disable new opt-ins.
  const optional = optionalAlertReads(signal);
  const result = await optional.read(async requestSignal =>
    await client.rpc('read_optional_email_consent_offer', {}).abortSignal(requestSignal)
  ).finally(() => optional.close());
  if (!result) return null;
  const { data, error } = result;
  // An explicit null from the reviewed sender RPC means no active sender.
  // An unavailable or malformed response proves nothing about delivery.
  if (result.status === 200 && error === null && data === null) return 'paused';
  // Older backends and inactive or unavailable offers still allow opt-out.
  if (error || !data || typeof data !== 'object' || Array.isArray(data) || data.disclosure !== OPTIONAL_EMAIL_DISCLOSURE ||
      typeof data.review_id !== 'string' || typeof data.legal_name !== 'string' || typeof data.reply_to !== 'string' ||
      typeof data.postal_address !== 'string') return null;
  return { review_id: data.review_id, legal_name: data.legal_name, reply_to: data.reply_to, postal_address: data.postal_address,
    disclosure: OPTIONAL_EMAIL_DISCLOSURE };
}

async function fetchInAppAlertPreferences(client: MinteaClient, userId: string, signal?: RequestSignal) {
  const request = client.from('notification_preferences').select('notification_kind,in_app_enabled').eq('user_id', userId);
  return unwrap(await (signal ? request.abortSignal(signal) : request));
}

export type AlertQuietHoursUpdate = {
  userId: string;
  householdId: string;
  timeZone: string;
  expected: AlertQuietHoursSnapshot;
} & ({ start: string; end: string } | { start: null; end: null });

export async function setAlertQuietHours(
  client: MinteaClient,
  { userId, householdId, timeZone, start, end, expected }: AlertQuietHoursUpdate,
  signal?: RequestSignal,
): Promise<void> {
  const request = client.rpc('set_alert_quiet_hours', {
    p_user_id: userId,
    p_household_id: householdId,
    p_timezone: timeZone,
    p_start: start,
    p_end: end,
    p_expected: expected,
  });
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw new Error('Could not save quiet hours.');
}

export async function setInAppAlertPreference(
  client: MinteaClient,
  userId: string,
  kind: AlertPreferenceKind,
  enabled: boolean,
  signal?: RequestSignal,
): Promise<void> {
  if (kind === 'weekly-review') {
    const request = client.rpc('set_weekly_review_preference', {
      p_in_app_enabled: enabled,
      p_email_enabled: null,
    });
    const { error } = await (signal ? request.abortSignal(signal) : request);
    if (error) throw new Error('Could not save the weekly reminder preference.');
    return;
  }
  const request = client.from('notification_preferences').upsert({
    user_id: userId,
    notification_kind: kind,
    in_app_enabled: enabled,
  }, { onConflict: 'user_id,notification_kind' });
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw new Error('Could not save the alert preference.');
}

type AlertEmailPreferenceUpdate = {
  userId: string;
  householdId: string;
  kind: OptionalAlertEmailKind;
  enabled: boolean;
  expected: AlertPreference['email_choice_version'];
  reviewId?: string;
  expectedEmail?: string;
};

async function changeAlertEmailPreference(
  client: MinteaClient,
  args: Database['public']['Functions']['set_alert_email_preference']['Args'],
  signal?: RequestSignal,
): Promise<void> {
  const request = client.rpc('set_alert_email_preference', args);
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw new Error(args.p_kind === null ? 'Could not turn off alert emails.' : 'Could not save the alert email preference.');
}

export async function setAlertEmailPreference(
  client: MinteaClient,
  { userId, householdId, kind, enabled, expected, reviewId, expectedEmail }: AlertEmailPreferenceUpdate,
  signal?: RequestSignal,
): Promise<void> {
  if (!isOptionalAlertEmailKind(kind)) throw new Error('This alert does not have an optional email setting.');
  if (enabled) {
    if (!reviewId || !expectedEmail) throw new Error('Turning on optional alert emails is temporarily unavailable.');
    const request = client.rpc('consent_optional_notification_email', {
      p_user_id: userId, p_household_id: householdId, p_kind: kind, p_expected: expected,
      p_disclosure: OPTIONAL_EMAIL_DISCLOSURE, p_review_id: reviewId, p_expected_email: expectedEmail,
    });
    const { error } = await (signal ? request.abortSignal(signal) : request);
    if (error) throw new Error('Could not save the alert email preference.');
    return;
  }
  return changeAlertEmailPreference(client, {
    p_user_id: userId, p_household_id: householdId, p_kind: kind, p_enabled: false, p_expected: expected,
  }, signal);
}

export function turnOffAllAlertEmails(
  client: MinteaClient, userId: string, householdId: string, signal?: RequestSignal,
): Promise<void> {
  return changeAlertEmailPreference(client, {
    p_user_id: userId, p_household_id: householdId, p_kind: null, p_enabled: false, p_expected: null,
  }, signal);
}

export async function turnOffLegacyAlertEmails(
  client: MinteaClient, userId: string, kind: OptionalAlertEmailKind | null, signal?: RequestSignal,
): Promise<void> {
  let request = client.from('notification_preferences').update({ email_enabled: false })
    .eq('user_id', userId).eq('email_enabled', true);
  if (kind !== null) request = request.eq('notification_kind', kind);
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw new Error('Could not turn off alert emails.');
}

export async function fetchAccountAlertSettings(client: MinteaClient, userId: string, householdId: string) {
  const [accounts, rules] = await Promise.all([
    readAccountPages<Pick<AccountRow, 'id' | 'name' | 'currency' | 'is_asset'>>(async (offset, limit) => {
      const page = await client.from('accounts')
        .select('id,name,currency,is_asset', { count: 'exact' })
        .eq('household_id', householdId)
        .eq('owner_user_id', userId)
        .eq('is_hidden', false)
        .is('deleted_at', null)
        .is('merged_into_account_id', null)
        .order('name').order('id').range(offset, offset + limit - 1);
      return { rows: unwrap(page), count: page.count };
    }, (row) => row.id),
    readAccountPages<AccountAlertRuleRow>(async (offset, limit) => {
      const page = await client.from('account_alert_rules')
        .select('*', { count: 'exact' }).eq('user_id', userId)
        .order('account_id').range(offset, offset + limit - 1);
      return { rows: unwrap(page), count: page.count };
    }, (row) => row.account_id),
  ]);
  return { accounts, rules };
}

export async function saveAccountAlertSettings(client: MinteaClient, rule: AccountAlertRuleRow, expected?: AccountAlertRuleRow): Promise<void> {
  const table = client.from('account_alert_rules');
  if (!expected) {
    const { error } = await table.insert(rule);
    if (error?.code === '23505') throw new Error('These thresholds changed. Reload them before saving.');
    if (error) throw new Error('Could not save the alert thresholds. Refresh and try again.');
    return;
  }
  let request = table.update(rule).eq('account_id', rule.account_id).eq('user_id', rule.user_id).eq('currency', expected.currency);
  request = expected.low_balance_cents === null
    ? request.is('low_balance_cents', null) : request.eq('low_balance_cents', expected.low_balance_cents);
  request = expected.large_transaction_cents === null
    ? request.is('large_transaction_cents', null) : request.eq('large_transaction_cents', expected.large_transaction_cents);
  const { data, error } = await request.select('account_id').maybeSingle();
  if (error) throw new Error('Could not save the alert thresholds. Refresh and try again.');
  if (!data) throw new Error('These thresholds changed or are unavailable. Reload them before saving.');
}

async function findBillReminderCandidates(
  client: MinteaClient, profile: ProfileRow, accounts: AccountRow[], now: Date, signal: RequestSignal,
) {
  const today = toIsoDateInTimeZone(now, profile.timezone);
  const end = addBillDays(today, 3);
  const tracking = await fetchBillTracking(client, { userId: profile.id, householdId: profile.household_id }, signal);
  ensurePageReadActive(signal);
  const visibleAccounts = accounts.filter((account) => !account.is_hidden && !account.deleted_at && !account.merged_into_account_id);
  const visibleIds = new Set(visibleAccounts.map((account) => account.id));
  const plans = tracking.plans.filter((plan) => plan.state === 'tracked' && (!plan.account_id || visibleIds.has(plan.account_id)) &&
    (!plan.card_account_id || visibleIds.has(plan.card_account_id)));
  const scope = { householdId: profile.household_id, today };
  const snapshots = {
    plans, overrides: tracking.overrides, statementPayments: tracking.statementPayments, today, accounts: visibleAccounts,
    reviewedPaymentMatches: tracking.reviewedPaymentMatches,
  };
  const scheduled = buildRecurringWorkspace({ ...snapshots, detected: [], ledger: [] });
  const due = upcomingBillReminderEvents(scheduled.events, today, end);
  if (!due.length) return { candidates: [], today, end };

  const accountIds = [...new Set(due.flatMap(({ bill }) => bill.accountId && !bill.plan.card_account_id ? [bill.accountId] : []))];
  const history = accountIds.length ? await fetchRecurringHistory(client, scope, accountIds, signal) : null;
  const workspace = history && !history.truncated
    ? buildRecurringWorkspace({ ...snapshots, detected: history.bills, ledger: history.payments, paymentRevisions: history.paymentRevisions })
    : scheduled;
  const candidates = upcomingBillReminderEvents(workspace.events, today, end)
    .filter(({ bill }) => !bill.accountId || bill.plan.card_account_id || !history?.truncated);
  return { candidates, today, end };
}

async function confirmBillReminderAlerts(
  client: MinteaClient, { candidates, today, end }: Awaited<ReturnType<typeof findBillReminderCandidates>>,
  signal: RequestSignal,
) {
  const checked = new Set<string>();
  for (let index = 0; index < candidates.length; index += 100) {
    ensurePageReadActive(signal);
    const batch = candidates.slice(index, index + 100);
    const confirmed = unwrap(await client.rpc('confirm_bill_reminder_candidates', {
      p_candidates: batch.map(({ bill, nominalDate, date, override }) => ({
        plan_id: bill.plan.id, nominal_date: nominalDate, due_date: date,
        plan_revision: bill.plan.updated_at, occurrence_revision: override?.updated_at ?? null, reporting_date: today,
      })),
    }).abortSignal(signal));
    for (const { plan_id, nominal_date, due_date } of confirmed) checked.add(`${plan_id}:${nominal_date}:${due_date}`);
  }
  return buildBillDueAlerts(candidates.filter(({ bill, nominalDate, date }) =>
    checked.has(`${bill.plan.id}:${nominalDate}:${date}`)), today, end);
}

async function fetchBudgetReminderAlerts(client: MinteaClient, profile: ProfileRow, signal: RequestSignal) {
  const rows = unwrap(await client.rpc('current_irregular_budget_reminders', {
    p_household_id: profile.household_id, p_viewer_id: profile.id,
  }).abortSignal(signal));
  return rows.flatMap((row) => {
    const target = parseBudgetReminderTarget({ targetId: row.target_id, categoryId: row.category_id, dueOn: row.due_on });
    if (!target || !isBudgetReminderKind(row.kind)) return [];
    const dueLabel = row.exact_day ? formatFullDate(target.dueOn) : `the end of ${formatMonthLabel(target.dueOn)}`;
    return [buildBudgetReminder(row.kind, target, row.category_name, dueLabel)];
  });
}

export type InAppNotificationInbox = {
  scope: NotificationStateScope;
  notices: InAppNotification[];
  incomplete: boolean;
};

function optionalAlertReads(parentSignal?: RequestSignal) {
  const controller = new AbortController();
  let finish!: (value: null) => void;
  const expired = new Promise<null>((resolve) => { finish = resolve; });
  const stop = () => {
    finish(null);
    controller.abort();
  };
  if (parentSignal?.aborted) stop();
  else parentSignal?.addEventListener('abort', stop, { once: true });
  const timer = timeoutManager.setTimeout(stop, OPTIONAL_ALERT_WAIT_MS);

  return {
    async read<T>(request: (signal: RequestSignal) => Promise<T>): Promise<T | null> {
      if (controller.signal.aborted) return null;
      try {
        // Stop waiting even when a transport ignores abort.
        return await Promise.race([expired, request(controller.signal)]);
      } catch {
        return null;
      }
    },
    close() {
      timeoutManager.clearTimeout(timer);
      parentSignal?.removeEventListener('abort', stop);
      stop();
    },
  };
}

/** Evaluate ephemeral conditions only from data the recipient can still read. */
export async function fetchInAppNotificationInbox(
  client: MinteaClient,
  now = new Date(),
  signal?: RequestSignal,
): Promise<InAppNotificationInbox> {
  const profile = await fetchProfile(client, signal);
  const preferences = await fetchInAppAlertPreferences(client, profile.id, signal);
  const includeConnections = isAlertEnabled('connection-health', preferences);
  const includeDuplicates = isAlertEnabled('duplicate-accounts', preferences);
  const includeBills = isAlertEnabled('bill-due', preferences);
  const includeBudgetReminders = isAlertEnabled('budget-funding-due', preferences) || isAlertEnabled('budget-expense-due', preferences);

  // One deadline covers optional reads, including both phases of bill checks.
  const scope = { userId: profile.id, householdId: profile.household_id };
  const optional = optionalAlertReads(signal);
  const weekly = isAlertEnabled('weekly-review', preferences) ? optional.read(async (requestSignal) => {
    const { error } = await client.rpc('refresh_my_weekly_review_notification', {}).abortSignal(requestSignal);
    return !error;
  }) : Promise.resolve(true);
  const confirmedBills = includeBills ? optional.read(async (requestSignal) => {
    const accounts = await fetchAccounts(client, requestSignal);
    ensurePageReadActive(requestSignal);
    const proposed = await findBillReminderCandidates(client, profile,
      accounts.filter((account) => account.household_id === profile.household_id), now, requestSignal);
    return confirmBillReminderAlerts(client, proposed, requestSignal);
  }) : [];

  // A source failure hides only the derived alerts that need that source.
  // Read stored notices after the weekly reminder has had a chance to refresh.
  const [accounts, items, states, stored, personal, bills, budgetReminders, weeklyReady] = await Promise.all([
    includeDuplicates ? optional.read((requestSignal) => fetchAccounts(client, requestSignal)) : [],
    includeConnections || includeDuplicates
      ? optional.read((requestSignal) => fetchPlaidItems(client, requestSignal, { includeEnvironment: true })) : [],
    fetchNotificationStates(client, scope, signal),
    weekly.then(() => fetchStoredNotifications(client, scope.householdId, scope.userId, signal)),
    optional.read(async (requestSignal) => unwrap(await client.rpc('current_account_alert_details').abortSignal(requestSignal))),
    confirmedBills,
    includeBudgetReminders ? optional.read((requestSignal) => fetchBudgetReminderAlerts(client, profile, requestSignal)) : [],
    weekly,
  ]).finally(() => optional.close());
  ensurePageReadActive(signal);
  // A reader or household change while a secondary source was outstanding
  // must retire the entire inbox, even when that source failed.
  const [currentProfile, currentPreferences] = await Promise.all([
    fetchProfile(client, signal),
    fetchInAppAlertPreferences(client, scope.userId, signal),
  ]);
  ensurePageReadActive(signal);
  if (currentProfile.id !== profile.id || currentProfile.household_id !== profile.household_id ||
      currentProfile.timezone !== profile.timezone) {
    throw new Error('Your alert scope changed. Refresh to check current alerts.');
  }
  const ownedConnections = includeConnections && items
    ? items.filter((item) => item.owner_user_id === profile.id && item.household_id === profile.household_id).map((item) => ({
      id: item.id,
      institutionName: item.institution_name,
      health: assessConnectionForLaunch(item, now),
    }))
    : [];
  const duplicateCount = includeDuplicates && accounts && items
    ? findOwnedDuplicateAccountCandidates(
      attachInstitutions(accounts.filter((account) => account.household_id === profile.household_id), items), profile.id,
    ).length
    : 0;
  const derived = buildDerivedNotifications(ownedConnections, duplicateCount);
  // The live bank data can show an escalation before the email evaluator sees it.
  const criticalReconnect = derived.some((notice) => notice.key === 'condition:connection-reconnect' && notice.severity === 'critical');
  const currentStates = states.filter((state) => state.household_id === profile.household_id).map((state) =>
    criticalReconnect && state.notification_key === 'condition:connection-reconnect' && state.connection_read_severity === 'warning'
      ? { ...state, read_at: null }
      : state);

  const notices = applyNotificationStates([
    ...stored.filter((notice) => notice.kind !== 'connection-health' && !isBudgetReminderKind(notice.kind)
      && (weeklyReady || notice.kind !== 'weekly-review')),
    ...derived,
    ...(personal ? buildAccountAlerts(personal) : []),
    ...(bills ?? []),
    ...(budgetReminders ?? []),
  ].filter((notice) => isAlertEnabled(notice.kind, currentPreferences)), currentStates, now);
  return {
    scope,
    notices,
    incomplete: !weeklyReady || accounts === null || items === null || personal === null ||
      bills === null || budgetReminders === null,
  };
}

export async function fetchInAppNotifications(client: MinteaClient, now = new Date()): Promise<InAppNotification[]> {
  const { notices, incomplete } = await fetchInAppNotificationInbox(client, now);
  if (incomplete) throw new Error('Could not check all alert reminders.');
  return notices;
}

export type NotificationStateScope = { userId: string; householdId: string };
export type ConnectionNotificationSeverity = NonNullable<NotificationStateRow['connection_read_severity']>;

async function saveNotificationState(
  client: MinteaClient,
  input: {
    notificationKey: string;
    readAt: string | null;
    dismissedUntil: string | null;
    dismissedAt?: string;
  },
  scope?: NotificationStateScope,
): Promise<NotificationStateRow> {
  const [{ data: auth }, profile] = await Promise.all([
    client.auth.getUser(),
    fetchProfile(client),
  ]);

  if (!auth.user || auth.user.id !== profile.id) throw new Error('Your sign-in changed. Open Alerts again.');
  if (scope && (scope.userId !== auth.user.id || scope.householdId !== profile.household_id)) {
    throw new Error('Your alert workspace changed. Open Alerts again.');
  }

  return unwrap(
    await client
      .from('notification_states')
      .upsert(
        {
          household_id: profile.household_id,
          user_id: auth.user.id,
          notification_key: input.notificationKey,
          read_at: input.readAt,
          dismissed_until: input.dismissedUntil,
          dismissed_at: input.dismissedAt ?? null,
        },
        { onConflict: 'user_id,notification_key' },
      )
      .select()
      .single(),
  );
}

export async function markNotificationRead(
  client: MinteaClient,
  notificationKey: string,
  now = new Date(),
  scope?: NotificationStateScope,
  severity?: ConnectionNotificationSeverity,
): Promise<NotificationStateRow> {
  if (severity && (notificationKey === 'condition:connection-reconnect' || notificationKey === 'condition:connection-stale')) {
    if (!scope) throw new Error('Your alert workspace changed. Open Alerts again.');
    const { data, error } = await client.rpc('mark_connection_notification_read', {
      p_user_id: scope.userId,
      p_household_id: scope.householdId,
      p_key: notificationKey,
      p_severity: severity,
    });
    if (error || !data) throw new Error('Could not confirm this bank alert. Review your alerts and try again.');
    return data;
  }
  return saveNotificationState(client, {
    notificationKey,
    readAt: now.toISOString(),
    dismissedUntil: null,
  }, scope);
}

export function markNotificationUnread(
  client: MinteaClient,
  notificationKey: string,
  scope?: NotificationStateScope,
): Promise<NotificationStateRow> {
  return saveNotificationState(client, {
    notificationKey,
    readAt: null,
    dismissedUntil: null,
  }, scope);
}

/** Temporarily hides a derived condition, then lets it return unread. */
export function dismissNotification(
  client: MinteaClient,
  notificationKey: string,
  now = new Date(),
  scope?: NotificationStateScope,
): Promise<NotificationStateRow> {
  return saveNotificationState(client, {
    notificationKey,
    readAt: null,
    dismissedUntil: new Date(
      now.getTime() + DEFAULT_DERIVED_DISMISSAL_MS,
    ).toISOString(),
  }, scope);
}

export function dismissNotificationEvent(
  client: MinteaClient, notificationKey: string, now = new Date(), scope?: NotificationStateScope,
): Promise<NotificationStateRow> {
  return saveNotificationState(client, { notificationKey, readAt: null, dismissedUntil: null, dismissedAt: now.toISOString() }, scope);
}
