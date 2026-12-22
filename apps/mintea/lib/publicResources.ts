export const landingSiteTitle = 'Mintea — Free budgeting and personal finance';

export const publicResources = {
  help: {
    title: 'Help',
    heading: 'Mintea support',
    description: 'Find answers about your records, troubleshoot an issue, or get back into your account.',
  },
  privacy: {
    title: 'Privacy and data',
    heading: 'Privacy and data',
    description: 'See what Mintea stores, who can see it, and how to export or delete your records.',
  },
  'delete-account': {
    title: 'Delete your Mintea account',
    heading: 'Delete your Mintea account',
    description: 'Sign in with the account you want to delete. Mintea opens a private review so you can see what will be removed and confirm when you’re ready.',
  },
} as const;

export type PublicResourceKind = keyof typeof publicResources;

export const publicContactCopy = {
  help: { heading: 'Account support', description: 'Email for help with sign-in or other account questions.' },
  privacy: { heading: 'Privacy contact', description: 'Email about Mintea’s privacy practices or your personal data.' },
  'delete-account': { heading: 'Help with account deletion', description: 'Email if you can’t sign in or finish deleting your account.' },
} satisfies Record<PublicResourceKind, { heading: string; description: string }>;

export const publicContactSafety = 'Keep passwords, verification codes and financial details out of email.';

export function getPublicSupportContact({
  publisherName = '',
  email = '',
}: { publisherName?: string; email?: string } = {
  publisherName: process.env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME,
  email: process.env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL,
}) {
  const publisher = publisherName.trim();
  if (publisher.length > 120 || !/[\p{L}\p{N}]/u.test(publisher)
      || /[<>@\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(publisherName)) return null;

  const address = email.trim();
  // Accept one conventional mailbox. URL delimiters, recipient lists and
  // encoded control characters are outside this format.
  if (address.length > 254 || /\p{Cc}/u.test(email)
      || !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(address)) return null;
  const [local, domain] = address.split('@');
  if (local.length > 64) return null;

  return { publisher, email: address, href: `mailto:${encodeURIComponent(local)}@${domain}` as const };
}

export const publicIssueTracker = 'https://github.com/z26zheng/Mintea/issues';
export const publicIssueScope = 'Use the public GitHub tracker for general app issues. Use Mintea’s sign-in and account deletion flows for account-specific steps.';

export const deletionSections = [
  {
    title: 'Before you confirm',
    paragraphs: [
      'Save any exports and receipt files you want to keep. Review your accounts and bank connections, type DELETE, then choose Delete permanently. This can’t be undone.',
      'In the app, you can also open Settings → Access → Review account deletion. Uninstalling Mintea leaves your account in place.',
    ],
  },
  {
    title: 'What Mintea removes',
    paragraphs: [
      'For a solo household, deletion removes your sign-in and household records. If others remain, Mintea removes your sign-in, private accounts and personal records. It disconnects your bank connections and removes receipt files you attached. Your Family keeps its shared history and other members’ records.',
      'The review shows any ownership, credit test cleanup or pending test transfer steps you need to resolve first. Copies already downloaded or shared outside Mintea may remain.',
    ],
  },
  {
    title: 'If you can’t sign in or finish',
    paragraphs: [
      'Use Forgot your password? on the sign-in screen or sign in with the Google or Apple account you originally used. If you enabled two-factor sign-in, use an enrolled authenticator.',
      'If you already confirmed deletion and it was interrupted, sign in with the same account and reopen the review or choose Check account deletion status when it appears.',
    ],
  },
];
