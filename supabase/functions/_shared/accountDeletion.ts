export type DeletionBlocker =
  | 'last-owner'
  | 'shared-owned-history'
  | 'another-deletion'
  | 'inconsistent-ownership';

export const deletionBlockedMessage: Record<DeletionBlocker, string> = {
  'last-owner': 'Make another member a family owner before deleting your account.',
  'shared-owned-history': 'You own shared accounts or history. Resolve ownership of those accounts before deleting your account.',
  'another-deletion': 'Another account deletion is in progress for this family. Try again shortly.',
  'inconsistent-ownership': 'Your account ownership needs to be reviewed before deletion can continue.',
};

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
