export type DeletionBlocker =
  | 'scope-changed'
  | 'last-owner'
  | 'shared-owned-history'
  | 'another-deletion'
  | 'inconsistent-ownership'
  | 'savings-pending'
  | 'credit-session'
  | 'bank-review'
  | 'household-review';

export const deletionBlockedMessage: Record<DeletionBlocker, string> = {
  'scope-changed': 'Mintea couldn’t confirm your deletion details. Review them again before confirming.',
  'savings-pending': 'A savings transfer is awaiting confirmation. Check transfer activity in Goals before deleting your account.',
  'credit-session': 'Close temporary report access in Credit center and wait for cleanup before deleting this account.',
  'bank-review': 'Check Bank connections for an unfinished setup. Contact Mintea support if you can’t resolve it there, then review deletion again.',
  'household-review': 'This household needs review before it can be deleted. Contact Mintea support.',
  'last-owner': 'Make another member a family owner before deleting your account.',
  'shared-owned-history': 'You own shared accounts or history. Resolve ownership of those accounts before deleting your account.',
  'another-deletion': 'Another account deletion is in progress for this family. Try again shortly.',
  'inconsistent-ownership': 'Your account ownership needs to be reviewed before deletion can continue.',
};

export function isDeletionRevision(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/.test(value);
}

type Preparation =
  | { blockedReason: DeletionBlocker }
  | { blockedReason: null; itemIds: string[] };

type DeletionResult = {
  outcome: 'household-deleted' | 'left-household';
  connectionsRemoved: number;
};

/** Only ITEM_NOT_FOUND verifies that a failed provider removal has no live Item. */
export function isAlreadyDisconnected(errorCode: string | null): boolean {
  return errorCode === 'ITEM_NOT_FOUND';
}

export async function runAccountDeletion(operations: {
  prepare: () => Promise<Preparation>;
  disconnect: (itemId: string) => Promise<void>;
  finishDatabase: () => Promise<DeletionResult>;
  deleteIdentity: () => Promise<void>;
}): Promise<{ blockedReason: DeletionBlocker } | { deleted: true } & DeletionResult> {
  const preparation = await operations.prepare();
  if (preparation.blockedReason !== null) return { blockedReason: preparation.blockedReason };

  for (const itemId of preparation.itemIds) {
    await operations.disconnect(itemId);
  }

  const result = await operations.finishDatabase();
  await operations.deleteIdentity();
  return { ...result, deleted: true };
}
