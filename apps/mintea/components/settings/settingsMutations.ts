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
};
