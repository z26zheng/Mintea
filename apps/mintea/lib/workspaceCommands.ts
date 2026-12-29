import type { ComponentProps } from 'react';
import type Ionicons from '@expo/vector-icons/Ionicons';
import type { Href } from 'expo-router';
import { serviceSearch } from './serviceSearch.js';
import { sessionSearch } from './sessionSearch.js';

export type WorkspaceCommand = {
  id: string;
  label: string;
  detail: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  href: Href;
  keywords: string;
  exactAliases?: readonly string[];
  exactMatchOnly?: boolean;
  platform?: 'native' | 'web';
  quick?: boolean;
};

export const findTransactionCommand: WorkspaceCommand = {
  id: 'find-transaction', label: 'Find a transaction', detail: 'Start a new search across visible activity', icon: 'search-outline',
  href: { pathname: '/(tabs)/transactions', params: { resetFilters: '1', focusSearch: '1' } },
  keywords: 'search transactions activity purchases merchant description amount',
  exactAliases: ['search transactions', 'search activity', 'find activity', 'find transactions', 'find purchase'],
};

export const reviewRemovedAccountsCommand = {
  id: 'review-removed-accounts', label: 'Review removed accounts', detail: 'Accounts → Review eligible manual accounts before restoring',
  icon: 'arrow-undo-outline', href: { pathname: '/(tabs)/accounts', params: { reviewRemoved: '1' } }, keywords: '', exactMatchOnly: true,
  exactAliases: ['review removed accounts', 'review removed account', 'review deleted accounts', 'recently removed accounts', 'recently removed account',
    'recover removed account', 'recover removed accounts', 'recover deleted account', 'restore removed account', 'restore deleted account',
    'recover manual account', 'restore manual account'],
} as const satisfies WorkspaceCommand;

// This catalog contains only app destinations. A command never runs a mutation.
export const workspaceCommands: readonly WorkspaceCommand[] = [
  { id: 'add-transaction', label: 'Add transaction', detail: 'Open a new transaction form', icon: 'add-circle-outline', href: '/transaction/new', keywords: 'record enter manual purchase income expense refund transfer', exactAliases: ['record activity', 'add activity', 'record transaction'], quick: true },
  { id: 'record-income', label: 'Record income', detail: 'Open a new income form', icon: 'add-circle-outline',
    href: { pathname: '/transaction/new', params: { entryKind: 'income' } }, keywords: '', exactMatchOnly: true,
    exactAliases: ['record income', 'add income', 'enter income', 'log income', 'new income',
      'record paycheck', 'add paycheck', 'enter paycheck', 'log paycheck'] },
  { id: 'record-refund', label: 'Record a refund', detail: 'Open a refund form for an expense category', icon: 'add-circle-outline',
    href: { pathname: '/transaction/new', params: { entryKind: 'refund' } }, keywords: '', exactMatchOnly: true,
    exactAliases: ['record refund', 'add refund', 'enter refund', 'log refund', 'new refund',
      'record refund for purchase', 'add refund for purchase', 'enter refund for purchase'] },
  { id: 'record-transfer', label: 'Record a transfer', detail: 'Open a transfer form for your manual accounts', icon: 'swap-horizontal-outline',
    href: { pathname: '/transaction/new', params: { entryKind: 'transfer' } }, keywords: '', exactMatchOnly: true,
    exactAliases: ['record transfer', 'add transfer', 'enter transfer', 'log transfer', 'new transfer',
      'record transfer between accounts', 'record cash transfer', 'add cash transfer', 'enter cash transfer', 'log cash transfer'] },
  { id: 'overview', label: 'Overview', detail: 'Balances and recent activity', icon: 'grid-outline', href: '/(tabs)/dashboard', keywords: 'home dashboard net worth balance chart', exactAliases: ['home'], quick: true },
  { id: 'transactions', label: 'Transactions', detail: 'Find and review posted activity', icon: 'swap-horizontal-outline', href: '/(tabs)/transactions', keywords: 'activity ledger purchases transaction expenses history saved searches receipts split filters undo bulk edit',
    exactAliases: ['activity', 'remove receipt', 'delete receipt', 'review saved receipts'], quick: true },
  findTransactionCommand,
  { id: 'accounts', label: 'Accounts', detail: 'Balances, cards and loans', icon: 'wallet-outline', href: '/(tabs)/accounts', keywords: 'bank account savings checking loan credit', quick: true },
  { id: 'credit', label: 'Credit center', detail: 'Private score history and official report links', icon: 'shield-checkmark-outline', href: '/credit',
    keywords: 'credit journal report reports reporting score scores bureau freeze equifax experian transunion fico vantagescore',
    exactAliases: ['test credit report', 'test credit reports', 'credit report testing', 'export credit history',
      'download credit history', 'export credit scores', 'export credit score history', 'export review dates', 'credit score reporting',
      'add score', 'add credit score', 'record credit score', 'log score', 'log credit score', 'track credit score',
      'saved credit score', 'saved credit scores', 'check saved credit score', 'view saved credit history',
      'credit report reminder', 'credit report check in', 'plan report check in', 'plan credit report check in', 'credit report calendar',
      'record fico score', 'record vantagescore'] },
  { id: 'credit-score-guide', label: 'Where to find a credit score', detail: 'Help → Check a score you already have',
    icon: 'help-circle-outline', href: { pathname: '/help', params: { topic: 'credit-score' } }, keywords: '', exactMatchOnly: true },
  { id: 'public-credit-report', label: 'Get a free credit report', detail: 'Help → Official U.S. credit report site', icon: 'document-text-outline',
    href: { pathname: '/help', params: { topic: 'free-credit-reports' } }, keywords: 'annualcreditreport official request obtain copy download',
    exactAliases: ['annual credit report', 'annualcreditreport', 'annualcreditreport com'] },
  { id: 'credit-protection-guide', label: 'Official credit report dispute links', detail: 'Help → Dispute an error with a credit bureau',
    icon: 'shield-checkmark-outline', href: { pathname: '/help', params: { topic: 'credit-protection' } }, keywords: '', exactMatchOnly: true },
  { id: 'dispute-charge', label: 'How to dispute a charge', detail: 'Help → Check a charge with your bank or card issuer',
    icon: 'help-circle-outline', href: { pathname: '/help', params: { topic: 'wrong-charge' } }, keywords: '', exactMatchOnly: true },
  { id: 'all-currencies', label: 'All currencies', detail: 'Accounts → Combined net worth', icon: 'globe-outline', href: { pathname: '/(tabs)/accounts', params: { currency: 'combined' } }, keywords: 'converted combined exchange rates currency conversion foreign fx ecb balance net worth' },
  { id: 'budget', label: 'Budget', detail: 'Spending limits and weekly pace', icon: 'pie-chart-outline', href: '/(tabs)/budget', keywords: 'plan cap categories weekly target rollover spending irregular fund set aside tag plans carry forward', quick: true },
  { id: 'settings', label: 'Settings', detail: 'Profile, banks, tools and access', icon: 'settings-outline', href: { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'section' } }, keywords: 'preferences options configuration', quick: true },
  { id: 'more', label: 'More', detail: 'Additional pages and shortcuts', icon: 'ellipsis-horizontal', href: '/(tabs)/more', keywords: 'menu' },
  { id: 'bills', label: 'Bills', detail: 'Upcoming payments and subscriptions', icon: 'calendar-outline', href: '/(tabs)/bills', keywords: 'bill payments' },
  { id: 'subscriptions', label: 'Subscriptions', detail: 'See saved subscriptions and upcoming renewals', icon: 'repeat-outline',
    href: { pathname: '/(tabs)/bills', params: { fromOverview: 'subscriptions' } },
    keywords: 'list show see find view review manage existing active ended recurring repeating payments charges due dates renewals',
    exactAliases: ['subscription list', 'recurring payments', 'recurring renewals', 'subscription renewals'] },
  { id: 'bill-calendar', label: 'Bill calendar', detail: 'Upcoming bills and subscriptions', icon: 'calendar-outline', href: { pathname: '/(tabs)/bills', params: { fromOverview: 'calendar' } }, keywords: 'bills recurring calendar due dates subscriptions payments renewals agenda' },
  { id: 'bill-cancellation', label: 'Find cancellation steps', detail: 'Use your provider or app store, then record the confirmed date', icon: 'close-circle-outline',
    href: { pathname: '/(tabs)/bills', params: { fromOverview: 'cancel' } }, keywords: 'cancel subscriptions cancellation unsubscribe end recurring renewal options',
    exactAliases: ['cancel subscription', 'stop subscription', 'stop subscriptions', 'stop recurring subscription',
      'end subscription', 'unsubscribe'] },
  { id: 'bill-negotiation', label: 'Prepare to negotiate a bill', detail: 'Ask your provider for a quote and compare the terms', icon: 'pricetags-outline',
    href: { pathname: '/(tabs)/bills', params: { fromOverview: 'compare-prices' } }, keywords: 'negotiation bills lower price compare prices quotes offers provider',
    exactAliases: ['compare or negotiate bills'] },
  { id: 'bill-requests', label: 'Bill requests', detail: 'Review private request history', icon: 'document-text-outline',
    href: { pathname: '/(tabs)/bills', params: { fromOverview: 'requests' } }, keywords: 'assisted bills concierge history private request outcome status' },
  { id: 'plan', label: 'Plan', detail: 'Goals, debt payoff and cash outlook', icon: 'flag-outline', href: '/(tabs)/plan', keywords: 'planning forecast goals debt cash flow' },
  { id: 'reports', label: 'Reports', detail: 'Income, spending and trends', icon: 'stats-chart-outline', href: '/(tabs)/reports', keywords: 'analytics reports spending breakdown saved report graphs ask mintea question merchants cash flow business rental sankey calendar' },
  { id: 'notifications', label: 'Alerts and notifications', detail: 'Inbox and alert preferences', icon: 'notifications-outline', href: '/(tabs)/notifications', keywords: 'inbox notification emails reminders alert settings unread' },
  { id: 'alert-preferences', label: 'Alert preferences', detail: 'Set Quiet hours, review delivery or turn off optional emails', icon: 'mail-outline',
    href: { pathname: '/(tabs)/notifications', params: { pane: 'preferences' } }, keywords: 'unsubscribe email reminders', exactMatchOnly: true },
  { id: 'weekly-review', label: 'Weekly review', detail: 'See what changed and what is due', icon: 'list-outline', href: '/review', keywords: 'overview review recap week wrap up recent spending' },
  { id: 'review-transactions', label: 'Review transactions', detail: 'Open activity that needs review', icon: 'file-tray-outline', href: { pathname: '/(tabs)/transactions', params: { review: '1', resetFilters: '1' } }, keywords: 'uncategorized transaction review queue check imports' },
  { id: 'add-account', label: 'Add account manually', detail: 'Open the new account form', icon: 'wallet-outline',
    href: { pathname: '/account/new', params: { recordActivity: '1' } }, keywords: 'new first manual account add balance checking cash loan',
    exactAliases: ['set up first account', 'set up manual account'] },
  reviewRemovedAccountsCommand,
  { id: 'add-property', label: 'Add real estate', detail: 'Add a property with a value you enter', icon: 'home-outline', href: '/account/new-property', keywords: 'new property home valuation mortgage net worth' },
  { id: 'add-bill', label: 'Add bill', detail: 'Open a new bill form', icon: 'calendar-outline',
    href: { pathname: '/(tabs)/bills', params: { fromOverview: 'add' } },
    keywords: 'new create track recurring payment bill scheduled expense', exactAliases: ['track bill', 'track recurring bill'] },
  { id: 'add-subscription', label: 'Add subscription', detail: 'Open a new subscription form', icon: 'calendar-outline',
    href: { pathname: '/(tabs)/bills', params: { fromOverview: 'add-subscription' } }, keywords: 'new create track recurring subscription' },
  { id: 'goals', label: 'Savings goals', detail: 'Plan → Savings', icon: 'flag-outline', href: { pathname: '/(tabs)/plan', params: { section: 'goals' } },
    keywords: 'add create new save savings goal target vacation progress contributions recurring schedule transfer evidence' },
  { id: 'recurring-savings', label: 'Plan recurring savings', detail: 'Set contribution due dates and record money you set aside', icon: 'repeat-outline',
    href: { pathname: '/(tabs)/plan', params: { section: 'goals', goalLocation: 'synced', task: 'recurring-contributions' } },
    keywords: 'automatic automated savings set up stop pause change recurring bank transfer schedule contribution contributions reminder review record',
    exactAliases: ['automated savings', 'automatic savings', 'recurring contributions', 'stop transfer'] },
  { id: 'automated-savings', label: 'Test savings transfers', detail: 'Review test schedules. New Dwolla Sandbox transfers are paused', icon: 'repeat-outline',
    href: { pathname: '/(tabs)/plan', params: { section: 'goals', goalLocation: 'synced', task: 'automated-savings' } },
    keywords: 'sandbox simulator dwolla manage test transfers stop pause resume revoke restart transfer schedule',
    exactAliases: ['test automated savings', 'automated savings test', 'sandbox automated savings'] },
  { id: 'cash-outlook', label: 'Cash outlook', detail: 'Plan → Cash outlook', icon: 'trending-up-outline', href: { pathname: '/(tabs)/plan', params: { section: 'cashflow' } }, keywords: 'cash flow forecast scenarios projection' },
  { id: 'debt-payoff', label: 'Debt payoff', detail: 'Plan → Debt', icon: 'calculator-outline', href: { pathname: '/(tabs)/plan', params: { section: 'debt' } }, keywords: 'loan credit card interest snowball avalanche payoff calculator' },
  { id: 'identity', label: 'Your account', detail: 'Settings → Profile', icon: 'person-circle-outline', href: { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } }, keywords: 'my profile user email identity signed in', exactAliases: ['profile', 'my profile'] },

  { id: 'profile-settings', label: 'Display name', detail: 'Settings → Profile', icon: 'person-outline', href: { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'name' } }, keywords: 'edit change profile name identity' },

  { id: 'time-zone', label: 'Reporting time zone', detail: 'Settings → Profile', icon: 'time-outline', href: { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'timezone' } }, keywords: 'timezone calendar day city location' },

  { id: 'appearance', label: 'Appearance', detail: 'Settings → Profile', icon: 'contrast-outline', href: { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'appearance' } }, keywords: 'display dark light mode theme system' },

  { id: 'connect-bank', label: 'Bank linking availability', detail: 'New live bank connections are paused',
    icon: 'add-circle-outline', href: { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connect' } },
    keywords: 'check connect a bank link bank institution plaid add account', exactAliases: ['connect bank', 'link bank'] },

  { id: 'session', label: 'Sign out or switch account',
    detail: 'Review sign-out for this app or browser. Tabs sharing the browser sign-in sign out together.',
    icon: 'log-out-outline', href: { pathname: '/(tabs)/settings', params: { section: 'access', task: 'session' } },
    keywords: 'logout log off signout logoff change accounts user users another different profile session end sign in mintea shared computer browser this device here', quick: true },
  { id: 'other-sessions', label: 'Sign out other devices',
    detail: 'Review sign-out for other devices. This sign-in and any tabs sharing it stay active.',
    icon: 'shield-checkmark-outline', href: { pathname: '/(tabs)/settings', params: { section: 'access', task: 'other-sessions' } },
    keywords: 'logout logoff sessions revoke lost stolen phone shared computer everywhere remote forgot left' },
  { id: 'declaration', label: 'Signup declaration', detail: 'Review your region or withdraw your declaration after a move.',
    icon: 'map-outline', href: { pathname: '/(tabs)/settings', params: { section: 'access', task: 'declaration' } },
    keywords: 'eligibility adult withdrawal moved residence country region location province state' },
  { id: 'bank-settings', label: 'Bank connections', detail: 'Review saved connections, refresh eligible accounts or disconnect', icon: 'business-outline', href: { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } }, keywords: 'manage bank plaid connections sync refresh institution edit change phone number disconnect reconnect repair' },
  { id: 'tool-settings', label: 'Organization and data tools', detail: 'Settings → Tools', icon: 'options-outline', href: { pathname: '/(tabs)/settings', params: { section: 'tools', task: 'section' } }, keywords: 'organize settings tool files categories rules import export' },
  { id: 'access-settings', label: 'Security and device access', detail: 'Settings → Access', icon: 'shield-checkmark-outline', href: { pathname: '/(tabs)/settings', params: { section: 'access', task: 'section' } }, keywords: 'device lock account security access privacy' },
  { id: 'device-lock', label: 'Device app lock', detail: 'Settings → Access', icon: 'lock-closed-outline',
    href: { pathname: '/(tabs)/settings', params: { section: 'access', task: 'device' } }, platform: 'native',
    keywords: 'screen privacy face id touch fingerprint biometric passcode',
    exactAliases: ['lock mintea', 'lock app', 'device lock', 'app lock', 'turn on device lock', 'turn off device lock'] },
  { id: 'overview-privacy', label: 'Overview privacy', detail: 'Hide or show balances on Overview', icon: 'eye-off-outline',
    href: { pathname: '/(tabs)/dashboard', params: { task: 'overview-privacy' } }, keywords: 'mask conceal figures details amounts blur toggle',
    exactAliases: ['hide balance', 'hide balances', 'show balance', 'show balances', 'hide overview details', 'show overview details',
      'mask balances', 'screen privacy', 'privacy mode'] },
  { id: 'browser-privacy', label: 'Screen privacy in this browser', detail: 'Hide Overview details or sign out', icon: 'lock-closed-outline',
    href: { pathname: '/privacy', params: { topic: 'screen' } }, platform: 'web', keywords: '',
    exactAliases: ['lock mintea', 'lock app', 'device lock', 'device app lock', 'app lock', 'turn on device lock', 'turn off device lock'] },
  { id: 'email', label: 'Sign-in email', detail: 'Settings → Access', icon: 'mail-outline', href: { pathname: '/(tabs)/settings', params: { section: 'access', task: 'email' } }, keywords: 'email change address update new login mail confirmation verify' },
  { id: 'password', label: 'Password and sign-in', detail: 'Settings → Access', icon: 'lock-open-outline', href: { pathname: '/(tabs)/settings', params: { section: 'access', task: 'password' } }, keywords: 'change forgot reset recover recovery email google login password update credentials' },
  { id: 'mfa', label: 'Two-factor sign-in', detail: 'Manage authenticator apps', icon: 'key-outline', href: '/security/mfa', keywords: 'security mfa 2fa two factor authentication authenticator' },
  { id: 'family', label: 'Family sharing', detail: 'Review members, invitations and existing access', icon: 'people-outline', href: '/family', keywords: 'invite household partner share family members accounts permissions separation leave revoke privacy sharing history invitations',
    exactAliases: ['pending invitations', 'review pending invitations'] },
  { id: 'account-sharing', label: 'Account sharing', detail: 'Review who can see your accounts or make them private', icon: 'people-outline',
    href: { pathname: '/family', params: { task: 'account-sharing' } }, keywords: 'private visibility privacy family share',
    exactAliases: ['make account private', 'make accounts private', 'make shared account private', 'make shared accounts private', 'keep account private', 'keep accounts private', 'stop sharing',
      'stop sharing account', 'stop sharing accounts', 'account visibility', 'family visibility', 'account privacy',
      'private account', 'private accounts', 'share account', 'share accounts', 'manage account sharing'] },
  { id: 'categories', label: 'Categories', detail: 'Organize income and expenses', icon: 'shapes-outline', href: '/categories', keywords: 'manage categories groups uncategorized labels budget' },
  { id: 'rules', label: 'Transaction rules', detail: 'Assign a category, merchant or tag', icon: 'git-branch-outline', href: '/rules', keywords: 'automation rules merchant cleanup category recurring description tags automatic categorization' },
  { id: 'tags', label: 'Tags', detail: 'Manage tags for activity', icon: 'pricetags-outline', href: '/tags', keywords: 'label tags organize annotate trip project' },
  { id: 'holdings', label: 'Investment holdings', detail: 'Track quantities, prices and cost basis', icon: 'bar-chart-outline', href: '/holdings', keywords: 'stocks investments portfolio positions shares securities returns performance time weighted dietz external cash flows lot lots purchases cost basis allocation gains' },
  { id: 'duplicates', label: 'Review duplicate accounts', detail: 'Compare possible matches and review merge history', icon: 'copy-outline', href: '/account/duplicates', keywords: 'duplicate merge history compare accounts' },
  { id: 'bank-alternatives-guide', label: 'Ways to add activity without Plaid', detail: 'Help for free statement import and other options',
    icon: 'help-circle-outline', href: { pathname: '/help', params: { topic: 'unsupported-bank' } }, keywords: '', exactMatchOnly: true },
  { id: 'simplefin-access', label: 'Manage SimpleFIN connection', detail: 'Review or forget saved access. New setup is paused',
    icon: 'link-outline', href: { pathname: '/import', params: { source: 'simplefin' } }, keywords: '', exactMatchOnly: true,
    exactAliases: ['forget simplefin connection', 'remove simplefin connection', 'disconnect simplefin'] },
  { id: 'import', label: 'Import transactions', detail: 'Review a statement file without linking a bank',
    icon: 'cloud-upload-outline', href: '/import',
    keywords: 'import csv ofx qfx qbo quickbooks quick books web connect camt camt053 camt.053.001.08 camt.053.001.10 iso 20022 xml simplefin simple fin bridge bank feed bank statement bank file upload statement file spreadsheet transactions switch from monarch money rocket rocketmoney mint apple card wallet monthly statement',
    exactAliases: ['import statements', 'import statement', 't find bank', 'cannot find bank', 'bank not supported', 'unsupported bank', 'bank unavailable',
      'bank not listed', 'bank isn t listed', 'bank isn t supported'] },
  { id: 'export', label: 'Export data', detail: 'Open account and transaction exports', icon: 'download-outline', href: '/export', keywords: 'export csv download statement spreadsheet accounts transactions' },
  { id: 'archive', label: 'Download a JSON archive', detail: 'Review a portable data archive', icon: 'archive-outline', href: '/export/archive', keywords: 'archive data export json download backup portability' },
  { id: 'household-plan', label: 'Household plan', detail: 'See what’s included with Free or manage an existing Connect subscription',
    icon: 'leaf-outline', href: { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'household-plan' } }, keywords: '', exactMatchOnly: true },
  { id: 'no-bank-guide', label: 'Can I start without a bank connection?', detail: 'Help → Manual accounts and statement imports',
    icon: 'help-circle-outline', href: { pathname: '/help', params: { topic: 'manual' } }, keywords: '', exactMatchOnly: true },
  { id: 'manual-rules-guide', label: 'How do rules work without a bank connection?', detail: 'Help → Set up rules for manual entries and statement imports',
    icon: 'help-circle-outline', href: { pathname: '/help', params: { topic: 'manual-rules' } }, keywords: '', exactMatchOnly: true },
  { id: 'split-purchase-guide', label: 'Split a transaction', detail: 'Help → Allocate a purchase across categories',
    icon: 'git-branch-outline', href: { pathname: '/help', params: { topic: 'split-purchase' } }, keywords: '', exactMatchOnly: true },
  { id: 'organize-purchase-guide', label: 'Add a memo or tag', detail: 'Help → Organize a new or saved purchase',
    icon: 'pricetags-outline', href: { pathname: '/help', params: { topic: 'organize-purchase' } }, keywords: '', exactMatchOnly: true },
  { id: 'help', label: 'Help', detail: 'Answers about accounts, totals and sign-in', icon: 'help-circle-outline', href: '/help',
    keywords: 'contact support guide troubleshooting faq questions', exactAliases: ['getting started', 'report problem', 'report issue'] },
  { id: 'privacy', label: 'Privacy policy', detail: 'What’s stored and who can see it', icon: 'lock-closed-outline', href: '/privacy', keywords: 'permissions family sharing retention control privacy', exactAliases: ['privacy and data'] },
];

const normalize = (value: string) => value.normalize('NFKD').toLowerCase()
  .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
const conversationalWords = new Set(['a', 'an', 'as', 'can', 'do', 'how', 'i', 'me', 'my', 'of', 'please', 'the', 'to', 'with']);
const indexed = workspaceCommands.map((command) => ({
  command,
  title: normalize(command.label),
  terms: normalize(`${command.label} ${command.keywords} ${command.detail}`).split(' '),
}));

export function searchWorkspaceCommands(query: string, native = false): WorkspaceCommand[] {
  const platform = native ? 'native' : 'web';
  const supported = (command: WorkspaceCommand) => !command.platform || command.platform === platform;
  const text = normalize(query);
  if (!text) return query.trim() ? [] : workspaceCommands.filter((command) => command.quick && supported(command));
  const allWords = text.split(' ');
  const words = allWords.length === 1 ? allWords : allWords.filter((word) => !conversationalWords.has(word));
  if (!words.length) return [];
  const phrase = words.join(' ');
  const preferred = serviceSearch(text)?.command;
  const signOut = sessionSearch(phrase);
  const matches = (words: string[], terms: string[]) =>
    words.every((word) => terms.some((term) => term.startsWith(word)));
  return indexed.flatMap(({ command, title, terms }) => {
    if (!supported(command)) return [];
    if (command.id === preferred) return [{ command, rank: -1 }];
    if (signOut && (command.id === 'session' || command.id === 'other-sessions')) {
      return command.id === signOut ? [{ command, rank: -1 }] : [];
    }
    if (command.exactAliases?.includes(phrase)) return [{ command, rank: 1 }];
    // Require an explicit entry request so searches for existing activity or
    // managing savings transfers do not offer a new entry by default.
    if (command.exactMatchOnly && title !== text) return [];
    if (!matches(words, terms)) return [];
    const rank = title === text ? 0 : title.startsWith(text) ? 1
      : matches(words, title.split(' ')) ? 2 : 3;
    // A full query match should keep its lead over one that ignores words such as “my”.
    return [{ command, rank: matches(allWords, terms) ? rank : rank + 4 }];
  }).sort((left, right) => left.rank - right.rank).map(({ command }) => command);
}

export function moveWorkspaceResult(index: number, direction: -1 | 1, count: number): number {
  return count > 0 ? (index + direction + count) % count : -1;
}

export function submittedSearchResult<T>(
  submitted: string, query: string, active: number, results: readonly T[], search: (value: string) => readonly T[],
): T | undefined {
  return submitted === query ? results[active] : search(submitted)[0];
}

export function isWorkspaceSearchShortcut(event: Pick<KeyboardEvent,
  'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'repeat' | 'defaultPrevented'>): boolean {
  return event.key.toLowerCase() === 'k' && event.metaKey !== event.ctrlKey &&
    !event.shiftKey && !event.altKey && !event.isComposing && !event.repeat && !event.defaultPrevented;
}
