import type { MinteaClient } from './client';
import { unwrap } from './client';
import type {
  BudgetContributionRow,
  FamilyAccountAttributionRow,
  FamilyActivityRow,
  FamilyDeparturePreview,
  FamilyInvitationResult,
  FamilyInvitationRow,
  FamilyMemberRow,
  FamilyMigrationPreview,
  HouseholdRow,
} from '../types/database';
import { fetchProfile } from './session';

export type FamilyWorkspace = {
  household: HouseholdRow;
  members: FamilyMemberRow[];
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
    unwrap(await client.rpc('get_family_members')),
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

export async function updateFamilyMemberRole(
  client: MinteaClient,
  input: { userId: string; role: 'owner' | 'member' },
): Promise<{ user_id: string; role: 'owner' | 'member' }> {
  const rows = unwrap(
    await client.rpc('update_family_member_role', {
      p_user_id: input.userId,
      p_role: input.role,
    }),
  );
  const member = rows[0]
    ? {
        user_id: rows[0].user_id,
        role: rows[0].role as 'owner' | 'member',
      }
    : undefined;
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

export async function fetchFamilyAccounts(
  client: MinteaClient,
): Promise<FamilyAccountAttributionRow[]> {
  return unwrap(await client.rpc('get_family_accounts'));
}

export async function enableFamilySharing(
  client: MinteaClient,
  mode: 'share_all' | 'choose_one_by_one',
): Promise<number> {
  return unwrap(await client.rpc('family_enable_sharing', { p_mode: mode }));
}

export async function previewFamilyMigration(
  client: MinteaClient,
  token: string,
): Promise<FamilyMigrationPreview> {
  return unwrap(
    await client.rpc('family_migration_preview', { p_token: token }),
  ) as FamilyMigrationPreview;
}

export async function migrateFamilyInvitation(
  client: MinteaClient,
  input: {
    token: string;
    accountVisibility: Record<string, 'family' | 'private'>;
    duplicateDecisions: Record<string, 'distinct' | 'merge'>;
  },
): Promise<{
  householdId: string;
  accountsMoved: number;
  duplicatesMerged: number;
}> {
  return unwrap(
    await client.rpc('migrate_family_invitation', {
      p_token: input.token,
      p_account_visibility: input.accountVisibility,
      p_duplicate_decisions: input.duplicateDecisions,
    }),
  ) as {
    householdId: string;
    accountsMoved: number;
    duplicatesMerged: number;
  };
}

export async function previewFamilyDeparture(
  client: MinteaClient,
  userId?: string,
): Promise<FamilyDeparturePreview> {
  return unwrap(
    await client.rpc('family_departure_preview', {
      p_user_id: userId ?? null,
    }),
  ) as FamilyDeparturePreview;
}

export async function leaveFamily(
  client: MinteaClient,
  accountDecisions: Record<string, string> = {},
): Promise<{ newHouseholdId: string; accountsMoved: number; accountsTransferred: number }> {
  return unwrap(
    await client.rpc('leave_family', {
      p_account_decisions: accountDecisions,
    }),
  ) as {
    newHouseholdId: string;
    accountsMoved: number;
    accountsTransferred: number;
  };
}

export async function removeFamilyMember(
  client: MinteaClient,
  userId: string,
  accountDecisions: Record<string, string> = {},
): Promise<{ newHouseholdId: string; accountsMoved: number; accountsTransferred: number }> {
  return unwrap(
    await client.rpc('remove_family_member', {
      p_user_id: userId,
      p_account_decisions: accountDecisions,
    }),
  ) as {
    newHouseholdId: string;
    accountsMoved: number;
    accountsTransferred: number;
  };
}

export async function fetchFamilyActivity(
  client: MinteaClient,
  limit = 50,
): Promise<FamilyActivityRow[]> {
  return unwrap(await client.rpc('get_family_activity', { p_limit: limit }));
}

export async function assignTransactionReview(
  client: MinteaClient,
  input: { transactionId: string; assigneeUserId: string | null },
) {
  return unwrap(
    await client.rpc('assign_transaction_review', {
      p_transaction_id: input.transactionId,
      p_assignee_user_id: input.assigneeUserId,
    }),
  );
}

export async function fetchBudgetContributions(
  client: MinteaClient,
  month: string,
): Promise<BudgetContributionRow[]> {
  return unwrap(
    await client.rpc('get_budget_contributions', { p_month: month }),
  );
}

export async function recordBudgetContribution(
  client: MinteaClient,
  input: { planId: string; amountCents: number; note?: string | null },
): Promise<BudgetContributionRow> {
  return unwrap(
    await client.rpc('record_budget_contribution', {
      p_plan_id: input.planId,
      p_amount_cents: input.amountCents,
      p_note: input.note ?? null,
    }),
  );
}
