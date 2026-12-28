import { alertEmailFooter, productEmail } from './emailTemplates.ts';

/** Keep the message independent of any account, transaction, or review data. */
export function weeklyReviewEmail(appUrl?: string) {
  return productEmail(appUrl, {
    preheader: 'Check recent activity and upcoming bills.',
    title: 'Review your week in Mintea',
    body: 'Look back at the last seven days, check upcoming bills and decide what to set aside for the week ahead.',
    action: { label: 'Open weekly review', path: '/review?from=email' },
    ...alertEmailFooter,
  });
}
