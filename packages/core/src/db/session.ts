import type { MinteaClient } from './client';
import { invokeFunction, unwrap } from './client';
import type { ProfileRow } from '../types/database';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type DeleteAccountResult = {
  deleted: true;
  /**
   * `household-deleted` when the caller was the only member and everything went
   * with them; `left-household` when the caller's private records and membership
   * were removed from a surviving household.
   */
  outcome: 'household-deleted' | 'left-household';
  connectionsRemoved: number;
};

export type DeleteAccountPreview = {
  outcome: DeleteAccountResult['outcome'] | null;
  blockedReason: 'last-owner' | 'shared-owned-history' | 'another-deletion' | 'inconsistent-ownership'
    | 'credit-session' | 'savings-pending' | 'bank-review' | 'household-review' | null;
  ownedAccounts: number;
  connections: number;
  inProgress: boolean;
  reviewRevision: string;
};

export const previewAccountDeletion = (client: MinteaClient, accessToken: string, signal?: RequestSignal) =>
  invokeFunction<DeleteAccountPreview>(client, 'delete-account', { preview: true }, {
    Authorization: `Bearer ${accessToken}`,
  }, signal);

export const recoverDevicePlanSaving = (client: MinteaClient, accessToken: string, signal?: RequestSignal) =>
  invokeFunction<{ preview: DeleteAccountPreview; canResumeDevicePlanSaving: boolean }>(
    client, 'delete-account', { recoverDevicePlanSaving: true }, { Authorization: `Bearer ${accessToken}` }, signal,
  );

/**
 * Deletes the signed-in user's account after explicit confirmation.
 *
 * Every Plaid connection is revoked at Plaid before anything local is removed,
 * so no bank access outlives the account. The work happens in an Edge Function
 * because deleting the Auth user needs the service role, which never exists on
 * a client.
 */
export const deleteAccount = (client: MinteaClient, accessToken: string, reviewRevision: string, signal?: RequestSignal, receiptToken?: string) =>
  invokeFunction<DeleteAccountResult>(client, 'delete-account', { confirm: true, reviewRevision, ...(receiptToken ? { receiptToken } : {}) }, {
    Authorization: `Bearer ${accessToken}`,
  }, signal);

/**
 * The signed-in user's profile, which carries the `household_id` every write
 * needs. Created automatically by the `on_auth_user_created` trigger, so it
 * always exists for an authenticated user.
 */
export async function fetchProfile(client: MinteaClient, signal?: RequestSignal): Promise<ProfileRow> {
  if (signal?.aborted) throw new Error('Profile check canceled.');
  const { data: auth } = await client.auth.getUser();

  if (signal?.aborted) throw new Error('Profile check canceled.');
  if (!auth.user) {
    throw new Error('Not signed in');
  }

  const profileQuery = client.from('profiles').select('*').eq('id', auth.user.id);
  const profile = unwrap(await (signal ? profileQuery.abortSignal(signal) : profileQuery).single());
  if (signal?.aborted) throw new Error('Profile check canceled.');

  // Household time is canonical. Keeping the profile column mirrored makes it
  // convenient to inspect, but this read prevents an out-of-band profile edit
  // from making the UI disagree with server-side Plaid syncs.
  const homeQuery = client.from('households').select('timezone').eq('id', profile.household_id);
  const household = unwrap(await (signal ? homeQuery.abortSignal(signal) : homeQuery).single());
  if (signal?.aborted) throw new Error('Profile check canceled.');

  return { ...profile, timezone: household.timezone };
}

/** A changed profile must be reviewed before the next edit can overwrite it. */
export async function updateDisplayName(
  client: MinteaClient,
  profile: Pick<ProfileRow, 'id' | 'household_id' | 'updated_at'>,
  displayName: string,
): Promise<boolean> {
  const value = displayName.trim();
  if (value.length > 60 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Enter a name of up to 60 characters.');
  }
  const { data, error } = await client.from('profiles')
    .update({ display_name: value || null }).eq('id', profile.id)
    .eq('household_id', profile.household_id).eq('updated_at', profile.updated_at)
    .select('id').maybeSingle();
  if (error) throw new Error('Your name couldn’t be saved. Please try again.');
  return data !== null;
}

/** Updates the household's reporting calendar and all member profiles if the reviewed settings still match. */
export async function setReportingTimezone(
  client: MinteaClient,
  reviewed: Pick<ProfileRow, 'id' | 'household_id' | 'timezone'>,
  timeZone: string,
): Promise<boolean> {
  const { data, error } = await client.rpc('set_reviewed_reporting_timezone', {
    p_user_id: reviewed.id,
    p_household_id: reviewed.household_id,
    p_expected_timezone: reviewed.timezone,
    p_timezone: timeZone,
  });

  if (error) throw new Error(error.message);
  return data === true;
}

/** Only inspect the calendar of the household verified for this session. */
export async function readInitialReportingZone(client: MinteaClient, householdId: string, signal: RequestSignal) {
  const saved = unwrap(await client.from('households').select('timezone,initial_timezone_pending')
    .eq('id', householdId).abortSignal(signal).single());
  if (typeof saved.initial_timezone_pending !== 'boolean' || !saved.timezone) {
    throw new Error('Reporting calendar unavailable.');
  }
  return saved;
}

/** Only the database can distinguish an OAuth fallback from an intentional UTC setting. */
export async function adoptDeviceTimezoneForNewHousehold(
  client: MinteaClient,
  deviceTimeZone: string,
  signal?: RequestSignal,
): Promise<boolean> {
  if (!deviceTimeZone) return false;
  const request = client.rpc('initialize_reporting_timezone', { p_timezone: deviceTimeZone });
  return unwrap(await (signal ? request.abortSignal(signal) : request));
}
