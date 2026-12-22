const FALLBACK_ORIGIN = 'https://mintea-seven.vercel.app';

/** Keep the message independent of any account, transaction, or review data. */
export function weeklyReviewEmail(appUrl: string) {
  let origin = FALLBACK_ORIGIN;
  try {
    const candidate = new URL(appUrl);
    if (candidate.protocol === 'https:' && !candidate.username && !candidate.password) origin = candidate.origin;
  } catch {
    // Use the authenticated review on the default Mintea deployment.
  }

  return {
    title: 'Your Mintea weekly review is ready',
    message: 'Sign in to Mintea to open your current Weekly Review.',
    action: { label: 'Open Weekly Review', url: new URL('/review', origin).toString() },
  };
}
