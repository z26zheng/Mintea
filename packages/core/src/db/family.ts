import type { QueryFunctionContext } from '@tanstack/react-query';
import type { MinteaClient } from './client';
import { unwrap } from './client';
import type {
  AccountVisibility,
  FamilyAccountImpactRow,
  FamilyInvitationResult,
  FamilyInvitationReview,
  FamilyInvitationRow,
  FamilyMemberRow,
  HouseholdRow,
  ReviewableFamilyMemberRow,
} from '../types/database';
import { fetchProfile } from './session';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export type FamilyWorkspace = {
  household: HouseholdRow;
  members: ReviewableFamilyMemberRow[];
  invitations: FamilyInvitationRow[];
};

export async function fetchFamilyWorkspace(
  client: MinteaClient,
): Promise<FamilyWorkspace> {
  const profile = await fetchProfile(client);

  const [household, members, invitations] = await Promise.all([
    (unwrap(
      await client
        .from('households')
        .select('*')
        .eq('id', profile.household_id)
        .single(),
    ) as HouseholdRow),
    unwrap(await client.rpc('get_reviewable_family_members', { p_household_id: profile.household_id })),
    unwrap(
      await client
        .from('family_invitations')
        .select('*')
        .is('accepted_at', null)
        .is('revoked_at', null)
        .order('created_at', { ascending: false }),
    ),
  ]);

  return { household, members, invitations };
}

export async function createFamilyInvitation(
  client: MinteaClient,
  email: string,
): Promise<FamilyInvitationResult> {
  const rows = unwrap(
    await client.rpc('create_family_invitation', {
      p_email: email,
      p_role: 'member',
    }),
  );
  const invitation = rows[0];
  if (!invitation) throw new Error('Could not create the family invitation');
  return invitation;
}

export async function revokeFamilyInvitation(
  client: MinteaClient,
  invitationId: string,
): Promise<boolean> {
  return unwrap(
    await client.rpc('revoke_family_invitation', {
      p_invitation_id: invitationId,
    }),
  );
}

export async function renameFamily(
  client: MinteaClient,
  name: string,
): Promise<HouseholdRow> {
  return unwrap(await client.rpc('rename_family', { p_name: name }));
}

export type FamilyMemberRoleReview = {
  householdId: string;
  actorMembershipToken: string;
  userId: string;
  targetMembershipToken: string;
  expectedRole: FamilyMemberRow['role'];
  role: 'owner' | 'member';
};

export async function updateReviewedFamilyMemberRole(client: MinteaClient, review: FamilyMemberRoleReview) {
  const [member] = unwrap(await client.rpc('update_reviewed_family_member_role', {
    p_household_id: review.householdId,
    p_actor_membership_token: review.actorMembershipToken,
    p_user_id: review.userId,
    p_target_membership_token: review.targetMembershipToken,
    p_expected_role: review.expectedRole,
    p_role: review.role,
  }));
  if (!member) throw new Error('Could not update the family member');
  return member;
}

export async function acceptFamilyInvitation(
  client: MinteaClient,
  token: string,
): Promise<{ household_id: string; role: 'owner' | 'member' }> {
  const rows = unwrap(
    await client.rpc('accept_family_invitation', { p_token: token }),
  );
  const result = rows[0]
    ? {
        household_id: rows[0].household_id,
        role: rows[0].role as 'owner' | 'member',
      }
    : undefined;
  if (!result) throw new Error('Could not accept the family invitation');
  return result;
}

export async function previewFamilyInvitation(client: MinteaClient, token: string, signal?: RequestSignal): Promise<FamilyInvitationReview> {
  const request = client.rpc('preview_family_invitation', { p_token: token });
  return unwrap(await (signal ? request.abortSignal(signal) : request).single());
}

export async function acceptReviewedFamilyInvitation(client: MinteaClient, token: string, revision: string, signal?: RequestSignal) {
  const request = client.rpc('accept_reviewed_family_invitation', { p_token: token, p_revision: revision });
  return unwrap(await (signal ? request.abortSignal(signal) : request).single());
}

export type FamilyVisibilityChoice = { accountId: string; visibility: AccountVisibility; expectedUpdatedAt?: string };
export type FamilyVisibilityUpdate = Pick<FamilyAccountImpactRow, 'account_id' | 'visibility' | 'updated_at'>;
export type FamilyVisibilityReview = {
  householdId: string;
  audienceKey: string;
  otherMembers: number;
  accounts: Array<FamilyAccountImpactRow & { nextVisibility: AccountVisibility }>;
};

export async function previewFamilyVisibility(
  client: MinteaClient,
  householdId: string,
  choices: FamilyVisibilityChoice[],
): Promise<FamilyVisibilityReview> {
  const byId = new Map(choices.map((choice) => [choice.accountId, choice]));
  const ids = [...byId.keys()];
  const rows: FamilyAccountImpactRow[] = [];
  const batchSize = 100;
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const batch = unwrap(await client.rpc('preview_family_account_visibility', {
      p_household_id: householdId,
      p_account_ids: ids.slice(offset, offset + batchSize),
    }));
    rows.push(...batch);
  }
  const first = rows[0];
  if (!first || rows.length !== choices.length || new Set(rows.map((row) => row.account_id)).size !== ids.length || rows.some((row) =>
    !byId.has(row.account_id) || byId.get(row.account_id)?.visibility === row.visibility || row.audience_key !== first.audience_key)) {
    throw new Error('An account or your family access changed. Choose the accounts again.');
  }
  if (rows.some((row) => {
    const expected = byId.get(row.account_id)?.expectedUpdatedAt;
    return expected !== undefined && expected !== row.updated_at;
  })) {
    throw new Error('This account changed while you were editing. Reload it before reviewing visibility.');
  }
  return {
    householdId, audienceKey: first.audience_key, otherMembers: first.other_members,
    accounts: rows.map((row) => ({ ...row, nextVisibility: byId.get(row.account_id)!.visibility })),
  };
}

export async function applyFamilyVisibility(client: MinteaClient, review: FamilyVisibilityReview): Promise<FamilyVisibilityUpdate[]> {
  return unwrap(await client.rpc('apply_family_account_visibility', {
    p_household_id: review.householdId,
    p_audience_key: review.audienceKey,
    p_changes: review.accounts.map((account) => ({
      account_id: account.account_id, expected_visibility: account.visibility, expected_updated_at: account.updated_at,
      visibility: account.nextVisibility,
    })),
  }));
}

export type FamilySharingHistoryCursor = { at: string; id: string };

export async function fetchFamilySeparationReview(client: MinteaClient, householdId: string, signal: QueryFunctionContext['signal']) {
  const { data, error } = await client.rpc('read_family_separation_review', { p_household_id: householdId })
    .abortSignal(signal).single();
  if (error || !data) throw new Error('Could not load the Family separation review.');
  return data;
}

export async function previewFamilyExit(client: MinteaClient, householdId: string, signal: QueryFunctionContext['signal']) {
  const { data, error } = await client.rpc('preview_family_exit', { p_household_id: householdId }).abortSignal(signal).single();
  if (error || !data) throw new Error('Could not verify whether you can leave this Family.');
  return data;
}

export async function commitFamilyExit(client: MinteaClient, householdId: string, revision: string) {
  const { data, error } = await client.rpc('commit_family_exit', { p_household_id: householdId, p_revision: revision }).single();
  if (!error && data) return data.household_id;
  if (error?.code === '40001' || error?.code === '42501' || error?.code === '22023') {
    throw new Error(error.message);
  }
  throw new Error('Could not confirm whether you left Family. Check your connection and retry the same confirmation.');
}

export async function fetchMyFamilySharingHistory(
  client: MinteaClient,
  householdId: string,
  cursor: FamilySharingHistoryCursor | null,
  signal?: QueryFunctionContext['signal'],
) {
  const request = client.rpc('read_my_family_sharing_history', {
    p_household_id: householdId,
    ...(cursor ? { p_before_at: cursor.at, p_before_id: cursor.id } : {}),
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request).single();
  if (error || !data) throw new Error('Could not load your sharing history.');
  return {
    startedAt: data.recording_started_at,
    events: data.events,
    next: data.next_before_id && data.next_before_at
      ? { at: data.next_before_at, id: data.next_before_id }
      : null,
  };
}
