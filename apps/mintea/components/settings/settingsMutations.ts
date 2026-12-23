import type { MutationFilters } from '@tanstack/react-query';

export const settingsAuthMailKey = ['settings', 'auth-mail'] as const;

// Auth mail still counts as settings activity for controls that can edit or send again.
export const sessionExitBlockingMutations: MutationFilters = {
  mutationKey: ['settings'],
  predicate: ({ options: { mutationKey } }) => mutationKey?.length !== settingsAuthMailKey.length ||
    mutationKey[1] !== settingsAuthMailKey[1],
};
