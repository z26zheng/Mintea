import { productEmail } from './emailTemplates.ts';

/** Keep the message independent of any account, transaction, or review data. */
export function weeklyReviewEmail(appUrl?: string) {
  return productEmail(appUrl, {
    preheader: 'Open Mintea to see your latest review.',
    title: 'Your Mintea weekly review is ready',
    body: 'Sign in to see recent activity and follow up on anything that needs your attention.',
    action: { label: 'Open weekly review', path: '/review' },
    reason: 'You’re receiving this email because weekly review emails are enabled for your account.',
  });
}
