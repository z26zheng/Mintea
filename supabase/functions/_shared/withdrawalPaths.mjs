// Both the Edge worker and the pre-install web checks use these paths.
// Keep this module usable by Node without a TypeScript loader.
export const emailWithdrawalPagePath = '/static/email/withdrawal';
export const emailWithdrawalPageFile = `${emailWithdrawalPagePath.slice(1)}.html`;
export const alertBrowserWithdrawalWorkerPath = '/notification-email-feedback/withdrawal';
export const alertBrowserWithdrawalPublicPath = `/functions/v1${alertBrowserWithdrawalWorkerPath}`;
