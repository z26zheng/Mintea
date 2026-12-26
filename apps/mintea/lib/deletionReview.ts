import type { DeleteAccountPreview } from '@mintea/core';

export const deletionBlocked = {
  'credit-session': 'Close your temporary report session in Credit center. Once the provider confirms cleanup, check again here.',
  'savings-pending': 'A savings transfer is still being confirmed. Check transfer activity in Goals, then come back when it has a final status.',
  'bank-review': 'Check Bank connections for an unfinished setup. If it stays unresolved or you can’t find it there, contact Mintea support. Then check your deletion status again.',
  'household-review': 'This household needs review before it can be deleted. Contact Mintea support, then check your deletion status again.',
  'last-owner': 'Make another family member an owner before you delete this account.',
  'shared-owned-history': 'You own accounts shared with your Family. Review each account’s Family visibility, including hidden accounts. Making an account Private removes your Family’s access to its history. Check again when you’re ready.',
  'another-deletion': 'Someone in your household is already deleting their account. Try again when they finish.',
  'inconsistent-ownership': 'Mintea couldn’t confirm which records belong to you. Deletion is paused. Ask Mintea support for a private ownership review.',
} satisfies Record<NonNullable<DeleteAccountPreview['blockedReason']>, string>;

function isDeletionOutcome(outcome: DeleteAccountPreview['outcome']) {
  return outcome === 'left-household' || outcome === 'household-deleted';
}

function hasReviewedDeletionDetails(preview: DeleteAccountPreview) {
  return typeof preview.reviewRevision === 'string' && preview.reviewRevision.length === 64
    && /^[0-9a-f]{64}$/.test(preview.reviewRevision)
    && Number.isSafeInteger(preview.ownedAccounts) && preview.ownedAccounts >= 0
    && Number.isSafeInteger(preview.connections) && preview.connections >= 0;
}

export function canConfirmDeletion(
  preview: DeleteAccountPreview | undefined,
  confirmation: string,
  resumeOnly = false,
) {
  return confirmation === 'DELETE' && preview?.blockedReason === null
    && typeof preview.inProgress === 'boolean'
    && (!resumeOnly || preview.inProgress === true)
    && isDeletionOutcome(preview.outcome) && hasReviewedDeletionDetails(preview);
}

export function isDeletionStatus(preview: DeleteAccountPreview | undefined): preview is DeleteAccountPreview {
  if (typeof preview?.inProgress !== 'boolean' || !hasReviewedDeletionDetails(preview)) return false;
  if (preview.blockedReason === null) return isDeletionOutcome(preview.outcome);
  return typeof preview.blockedReason === 'string' && Object.hasOwn(deletionBlocked, preview.blockedReason)
    && (preview.outcome === null || isDeletionOutcome(preview.outcome));
}

export function deletionScopeMatches(reviewed: DeleteAccountPreview, fresh: DeleteAccountPreview) {
  return canConfirmDeletion(reviewed, 'DELETE') && canConfirmDeletion(fresh, 'DELETE')
    && fresh.reviewRevision === reviewed.reviewRevision
    && fresh.outcome === reviewed.outcome && fresh.connections === reviewed.connections
    && fresh.ownedAccounts === reviewed.ownedAccounts && fresh.inProgress === reviewed.inProgress;
}
