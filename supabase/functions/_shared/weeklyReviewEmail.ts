import { emailOrigin } from './emailOrigin.ts';

/** Keep the message independent of any account, transaction, or review data. */
export function weeklyReviewEmail(appUrl: string) {
  return {
    title: 'Your Mintea weekly review is ready',
    message: 'Sign in to Mintea to open your current Weekly Review.',
    action: { label: 'Open Weekly Review', url: new URL('/review', emailOrigin(appUrl)).toString() },
  };
}
