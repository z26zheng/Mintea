import { validatePublicSupportContact } from './publicSupportContact.js';

// WebDestinationTitle imports this module at startup. Keep the mode beside
// the contact in an entry script, even when Expo splits the landing route.
export const publicSiteMode = process.env.EXPO_PUBLIC_MINTEA_SITE_MODE;
export const publicWebSignInMode = process.env.EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN === 'false'
  ? 'mintea-email-only-v1' : 'mintea-web-google-v1';

export const landingSiteTitle = 'Mintea — Free budgeting and personal finance';

export const privacyPolicyRevision = {
  date: '2026-12-30',
  displayDate: 'December 30, 2026',
} as const;

export const publicResources = {
  help: {
    title: 'Help',
    heading: 'Mintea support',
    description: 'Find answers about your records, troubleshoot an issue, or get back into your account.',
  },
  privacy: {
    title: 'Privacy policy',
    heading: 'Privacy policy',
    description: 'See what Mintea stores, who can see it, and how to export or delete your records.',
  },
  terms: {
    title: 'Connect terms',
    heading: 'Mintea Connect terms',
    description: 'Public enrollment is closed. These terms describe the proposed U.S. plan for automatic bank updates.',
  },
  'delete-account': {
    title: 'Delete your Mintea account',
    heading: 'Delete your Mintea account',
    description: 'Sign in with the account you want to delete. Mintea opens a private review so you can see what will be removed and confirm when you’re ready.',
  },
} as const;

export type PublicResourceKind = keyof typeof publicResources;

export const publicContactCopy = {
  help: {
    heading: 'Account support',
    description: 'Email for help with sign-in or other account questions. Tell us which step you reached and how to reply. If you have a case reference, include it.',
  },
  privacy: {
    heading: 'Privacy contact',
    description: 'Email to request access, a correction, withdrawal of permission or deletion. Briefly describe your request. Mintea uses your address and message to respond.',
  },
  terms: { heading: 'Connect support', description: 'Email Mintea with questions about Connect or help finding the provider on your receipt.' },
  'delete-account': {
    heading: 'Request account deletion by email',
    description: 'If you can’t sign in or finish the review, email this address to request deletion of your Mintea account. Tell us whether you’re locked out or blocked at a step in the review.',
  },
} satisfies Record<PublicResourceKind, { heading: string; description: string }>;

export const publicProviderNotice = 'Service providers outside Canada may handle your information. Email Mintea’s Privacy and Security Lead at the address below for our written policies and practices or to ask about these providers. Use a general subject line because email providers can log it.';
export const publicContactSafety = 'Keep passwords, verification codes and financial details out of email.';
export const publicContactVerification = 'If you’re writing from an address other than your Mintea sign-in address, mention that in your message. Before sharing or changing private records, Mintea may need to verify your identity. Wait for instructions before sending any documents. Never send sign-in or reset links.';

export function getPublicSupportContact(contact: Parameters<typeof validatePublicSupportContact>[0] = {
  publisherName: process.env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME,
  email: process.env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL,
}) {
  return validatePublicSupportContact(contact);
}

export const publicIssueTracker = 'https://github.com/z26zheng/Mintea/issues';
export const publicIssueScope = 'Use the public GitHub tracker for general app issues. For private account or privacy requests, use the contacts on Help, Privacy or Delete account.';

export const connectTermsPrices = [
  { label: 'Monthly', price: '$4.99', period: 'per month' },
  { label: 'Annual', price: '$49.99', period: 'per year' },
] as const;
export const connectTermsTax = 'Proposed U.S. pricing per household, before applicable tax.';
export const connectAppleEula = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
export const connectTermsSections = [
  {
    title: 'How billing would work',
    paragraphs: [
      'Mintea’s publisher provides Connect. For a purchase on the web, Mintea’s publisher sells the plan and Stripe handles payment through its hosted checkout. The App Store and Google Play handle purchases made through their respective stores. Check the seller and billing provider shown at checkout and on your receipt.',
      'If you subscribe when Connect is offered, your provider charges for the monthly or annual term you select. The plan renews automatically unless you cancel in time under that provider’s rules. Check the checkout for the total charge, tax and renewal date.',
    ],
  },
  {
    title: 'Bank and balance limits',
    paragraphs: [
      'Connect would include two eligible U.S. bank logins shared across your household, automatic transaction updates and cached balances. One login can cover several accounts. A removed login can still count until the bank provider’s billing window ends. Repairing an existing login uses its existing slot.',
      'Your household could request one completed current balance check for one selected bank each UTC calendar month, with up to two attempts. A failed or incomplete check can use an attempt. Only a complete saved result uses the monthly benefit. Each attempt requires your confirmation. The plan has no overage charges.',
      'Bank availability and update timing depend on the institution and connection. Check the date shown beside a balance.',
    ],
  },
  {
    title: 'Manage, cancel or request a refund',
    paragraphs: [
      'Use the same billing provider you purchased through. For a web purchase, use Mintea’s billing management link to open Stripe. For iPhone or iPad purchases, use App Store subscriptions. For Android purchases, use Google Play subscriptions. Send refund requests through the original purchase channel.',
      'After cancellation, paid features continue through the verified end of your paid term. A refund or revoked purchase can end that access earlier. After paid access ends, you can still use the free tools and access or export your saved records.',
      'If the purchaser leaves the household or deletes their account, household access ends. Mintea requests cancellation of their web subscription. Check the subscription status with the original billing provider or contact support to confirm that billing stopped.',
      'Uninstalling Mintea or deleting your Mintea account does not cancel an App Store or Google Play subscription. Cancel through the provider before deleting your account if you want to stop future charges.',
    ],
  },
  {
    title: 'What stays free',
    paragraphs: [
      'Manual accounts, statement imports, budgets, reports, existing Family access and data exports are free. New accounts and Family invitations are paused.',
    ],
  },
];

export const deletionSections = [
  {
    title: 'Before you confirm',
    paragraphs: [
      'Save any exports and receipt files you want to keep. Review your accounts and bank connections, type DELETE, then choose Delete permanently. This can’t be undone.',
      'In the app, you can also open Settings → Access → Review account deletion. Uninstalling Mintea leaves your account in place.',
      'Deleting a purchaser’s account ends household access. Mintea requests cancellation of web subscriptions and may retain a payment reference until the provider confirms cancellation.',
      'If you purchase Connect when it is offered, cancel through your original billing provider. Uninstalling Mintea or deleting your account does not cancel an App Store or Google Play subscription.',
    ],
  },
  {
    title: 'What Mintea removes',
    paragraphs: [
      'For a solo household, deletion removes your sign-in and household records from Mintea’s active systems. If others remain, Mintea removes your sign-in, private accounts and personal records from those systems. Your Family keeps its shared history and other members’ records.',
      'Mintea disconnects your Plaid connections and removes receipt files you attached. Deletion also covers manual accounts you previously removed, even after the 30-day restore window ends. The review total can include removed or merged accounts that no longer appear in Accounts.',
      'The review shows any ownership, credit test cleanup or pending test transfer steps you need to resolve first. Deletion removes any saved SimpleFIN credential from Mintea. Revoke SimpleFIN authorization separately in SimpleFIN.',
      'If your household joins a bank connection pilot, limited records of connection attempts and removals remain after deletion to track provider charges. If a bank sign-in was interrupted, Mintea may need to verify that access has ended before deletion can finish. Check Bank connections or contact support for help.',
      'A Family invitation can still contain your email address after deletion. Information may remain in service logs, backups or records held by providers after Mintea removes it from your active account. Copies already downloaded or shared outside Mintea may remain. For retention questions, see the privacy policy.',
    ],
  },
  {
    title: 'If you can’t sign in or finish',
    paragraphs: [
      'If you use a Mintea password, choose Forgot your password? on the sign-in screen. If you used Google or Apple, choose Continue with Google or Sign in with Apple when available, then select the same account you used before.',
      'If Continue with Google is unavailable, choose Previously used Google? on the web or Used Google on the web? in the iOS or Android app. Enter the verified email address you used with Google and choose Send reset link. Open the newest link in the browser or on the device that requested it to set a Mintea password for your existing account.',
      'If Sign in with Apple is unavailable, choose Forgot your password? and enter the exact email on your Mintea account. For Hide My Email, open Sign in with Apple in your Apple Account settings and use the relay address for Mintea. Open the newest link in the browser or Mintea app where you requested it. If forwarding fails, you can request deletion by email without signing in.',
      'If you enabled two-factor sign-in, use an enrolled authenticator.',
      'If you confirmed deletion and lost the reply, open Check a recent deletion in the app or website within seven days. Use the same tab or device before signing in again. A new sign-in can remove the saved receipt. If you can still sign in, reopen the review or choose Check account deletion status when it appears.',
    ],
  },
];
