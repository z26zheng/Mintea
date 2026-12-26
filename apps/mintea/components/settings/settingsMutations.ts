import type { MutationFilters } from '@tanstack/react-query';

export const settingsAuthMailKey = ['settings', 'auth-mail'] as const;

// Only submitted operations that need to finish before another local exit
// may block access to the session controls.
const settingsExitBlock = ['settings', 'blocks-exit'] as const;
export const settingsSessionExitKey = [...settingsExitBlock, 'session'] as const;
export const settingsBankDisconnectKey = [...settingsExitBlock, 'bank-disconnect'] as const;
export const settingsBankReviewKey = [...settingsExitBlock, 'bank-activity-review'] as const;
export const settingsAccountDeletionKey = [...settingsExitBlock, 'account-deletion'] as const;

export const sessionExitBlockingMutations: MutationFilters = {
  mutationKey: settingsExitBlock,
  // A bank refresh may apply an earlier approval. It uses the same guarded
  // sync operation as Refresh banks and need not hold the local session open.
  predicate: ({ options, state }) => options.mutationKey?.[2] !== settingsBankReviewKey[2] || state.variables !== 'sync',
};

// Readers can find the exit controls while a bank change saves. Leave navigation
// in place during an exit or account deletion, which own the current route.
export const settingsNavigationBlockingMutations: MutationFilters = {
  mutationKey: settingsExitBlock,
  predicate: ({ options }) => options.mutationKey?.[2] === settingsSessionExitKey[2] ||
    options.mutationKey?.[2] === settingsAccountDeletionKey[2],
};
