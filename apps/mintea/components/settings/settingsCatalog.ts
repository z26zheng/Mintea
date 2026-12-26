import type { ComponentProps } from 'react';
import type Ionicons from '@expo/vector-icons/Ionicons';
import type { Href } from 'expo-router';
import type { SettingsDrafts } from './settingsDrafts';

export const settingsSections = [
  { key: 'profile', title: 'Profile', description: 'Name, appearance and family', icon: 'person-outline' },
  { key: 'banks', title: 'Banks', description: 'Connections and sync', icon: 'business-outline' },
  { key: 'tools', title: 'Tools', description: 'Categories, rules and files', icon: 'options-outline' },
  { key: 'access', title: 'Access', description: 'Security and sign-out', icon: 'shield-checkmark-outline' },
] as const;

export type SettingsSection = typeof settingsSections[number]['key'];

export const settingsTopics = {
  identity: { label: 'Your account', detail: 'Review your signed-in profile.', section: 'profile', icon: 'person-circle-outline', keywords: 'my profile user email identity signed in' },
  name: { label: 'Display name', detail: 'Your Family can see your name and sign-in email.', section: 'profile', icon: 'person-outline', keywords: 'edit profile identity change remove clear' },
  timezone: { label: 'Reporting time zone', detail: 'Set the reporting day for your household.', section: 'profile', icon: 'time-outline', keywords: 'timezone calendar day city location' },
  appearance: { label: 'Appearance', detail: 'Choose a theme for this device.', section: 'profile', icon: 'contrast-outline', keywords: 'theme dark light mode system display' },
  session: { label: 'Sign out or switch account', detail: 'Manage your session on this device.', section: 'access', icon: 'log-out-outline',
    keywords: 'logout log off signout logoff change accounts user users another different profile session end sign in mintea shared computer browser phone this device here on',
    exactAliases: ['sign out here', 'log out here', 'sign out on this device', 'log out on this device',
      'sign out of this device', 'log out of this device', 'sign out of this browser', 'log out of this browser',
      'sign out of mintea', 'switch to another account', 'sign out on this computer', 'sign out of this computer',
      'sign out on this phone', 'log out on this phone', 'sign out on this browser', 'log out on this browser',
      'sign out all tabs', 'log out all tabs', 'logout all tabs', 'log off all tabs',
      'sign out all browser tabs', 'log out all browser tabs', 'logout all browser tabs',
      'sign out all tabs in this browser', 'log out all tabs in this browser', 'logout all tabs in this browser',
      'sign out every tab', 'log out every tab', 'logout every tab',
      'sign out only this browser', 'log out only this browser',
      'sign out here too', 'log out here too', 'switch user without signing out'] },
  'other-sessions': { label: 'Sign out other devices', detail: 'Keep this sign-in and end your other Mintea sessions.', section: 'access', icon: 'shield-checkmark-outline',
    keywords: 'logout logoff sessions revoke lost stolen phone shared computer everywhere remote forgot left',
    exactAliases: ['sign out on another device', 'log out on another device', 'logout on another device',
      'sign out another device', 'log out another device', 'logout another device',
      'sign out from another device', 'log out from another device',
      'sign out on another phone', 'log out on another phone', 'logout on another phone',
      'sign out on another computer', 'log out on another computer', 'logout on another computer',
      'sign out all devices', 'log out all devices', 'logout all devices',
      'sign out on all devices', 'log out on all devices', 'logout on all devices',
      'sign out on other devices', 'log out on other devices', 'logout on other devices',
      'sign out every device', 'log out every device', 'logout every device',
      'sign out all sessions', 'log out all sessions', 'logout all sessions',
      'sign out everywhere', 'log out everywhere', 'logout everywhere', 'log off everywhere',
      'sign out everywhere except here', 'log out everywhere except here', 'logout everywhere except here',
      'sign out everywhere except this device', 'log out everywhere except this device', 'logout everywhere except this device',
      'sign out all tabs on another device', 'log out all tabs on another device', 'logout all tabs on another device'] },
  connect: { label: 'Connect a bank', detail: 'Link through Plaid.', section: 'banks', icon: 'add-circle-outline', keywords: 'add link plaid institution account different phone' },
  connections: { label: 'Bank connections', detail: 'See connection status or update a connection.', section: 'banks', icon: 'business-outline', keywords: 'plaid sync refresh balances balance disconnect remove reconnect edit change phone number' },
  email: { label: 'Sign-in email', detail: 'Review the email you use for Mintea.', section: 'access', icon: 'mail-outline', keywords: 'email address change update new login mail confirmation verify' },
  password: { label: 'Password and sign-in', detail: 'Find your sign-in method or change your Mintea password by email.', section: 'access', icon: 'lock-open-outline', keywords: 'change forgot reset recover recovery email google apple login password update credentials resend link' },
  device: { label: 'Device app lock', detail: 'Use your device biometrics or passcode.', section: 'access', icon: 'lock-closed-outline',
    keywords: 'screen privacy face id touch fingerprint biometric biometrics passcode', nativeOnly: true,
    exactAliases: ['lock mintea', 'lock app', 'device lock', 'app lock', 'turn on device lock', 'turn off device lock'] },
} as const satisfies Record<string, {
  label: string;
  detail: string;
  section: SettingsSection;
  icon: ComponentProps<typeof Ionicons>['name'];
  keywords: string;
  exactAliases?: readonly string[];
  nativeOnly?: boolean;
}>;

export type SettingsTopic = keyof typeof settingsTopics;
export type SettingsDestination = {
  id: string;
  label: string;
  detail: string;
  path: Href;
  icon: ComponentProps<typeof Ionicons>['name'];
  keywords: string;
  exactAliases?: readonly string[];
};

export const familyLinks = [
  { id: 'family', label: 'Family sharing', detail: 'Invite members and choose which accounts to share.', path: '/family', icon: 'people-outline', keywords: 'household partner invite account visibility permissions separation leave family stop sharing' },
  { id: 'notifications', label: 'Notifications', detail: 'Review alerts and choose how you hear from Mintea.', path: '/(tabs)/notifications', icon: 'notifications-outline', keywords: 'alerts emails reminders inbox' },
] as const satisfies readonly SettingsDestination[];
export const organizeLinks = [
  { id: 'categories', label: 'Categories', detail: 'Group income, expenses and transfers.', path: '/categories', icon: 'shapes-outline', keywords: 'category groups uncategorized' },
  { id: 'tags', label: 'Tags', detail: 'Follow a project or trip across categories.', path: '/tags', icon: 'pricetags-outline', keywords: 'labels organize' },
  { id: 'rules', label: 'Rules', detail: 'Assign a merchant, category or tag to matching entries.', path: '/rules', icon: 'git-branch-outline', keywords: 'automation merchant automatic categorization tags' },
] as const satisfies readonly SettingsDestination[];
const exportLink = {
  id: 'export', label: 'Export data', detail: 'Save a copy of your accounts or transactions.',
  path: '/export', icon: 'download-outline', keywords: 'download csv json backup archive copy your',
} as const satisfies SettingsDestination;
export const dataLinks = [
  { id: 'holdings', label: 'Investment holdings', detail: 'Track quantities, prices and cost basis.', path: '/holdings', icon: 'bar-chart-outline', keywords: 'portfolio investing positions stocks returns performance time weighted dietz external cash flows' },
  { id: 'duplicates', label: 'Review duplicate accounts', detail: 'Compare possible matches and review merge history.', path: '/account/duplicates', icon: 'copy-outline', keywords: 'merge history duplicate' },
  { id: 'import', label: 'Import transactions', detail: 'Review a statement file or check SimpleFIN availability.', path: '/import',
    icon: 'cloud-upload-outline', keywords: 'csv upload bank statement file ofx qfx qbo quickbooks quick books web connect camt camt053 camt.053.001.08 camt.053.001.10 iso 20022 xml simplefin simple fin bridge apple card wallet monthly statement',
    exactAliases: ['t find bank', 'cannot find bank', 'bank not supported', 'unsupported bank', 'bank unavailable',
      'bank not listed', 'bank isn t listed', 'bank isn t supported'] },
  exportLink,
] as const satisfies readonly SettingsDestination[];

export const securityLinks = [
  { id: 'mfa', label: 'Two-factor sign-in', detail: 'Manage authenticator apps and backup access.', path: '/security/mfa', icon: 'key-outline', keywords: 'security 2fa mfa authentication authenticator login' },
  { id: 'privacy', label: 'Privacy policy', detail: 'See what’s stored and who can see it.', path: '/privacy', icon: 'lock-closed-outline', keywords: 'family sharing permissions retention storage controls', exactAliases: ['privacy and data'] },
  { id: 'help', label: 'Help', detail: 'Find answers about accounts, totals and sign-in.', path: '/help', icon: 'help-circle-outline', keywords: 'support questions guide troubleshooting faq' },
] as const satisfies readonly SettingsDestination[];
export const exitLinks = [
  { ...exportLink, label: 'Export your data', detail: 'Download accounts and activity before you leave.' },
  { id: 'delete', label: 'Review account deletion', detail: 'Review the types of records and the number of accounts and bank connections before you confirm.', path: '/security/delete-account', icon: 'trash-outline', keywords: 'delete close remove permanently erase privacy' },
] as const satisfies readonly SettingsDestination[];

export type SettingsResult = {
  id: string;
  label: string;
  detail: string;
  section: SettingsSection;
  keywords: string;
  icon: SettingsDestination['icon'];
  exactAliases?: readonly string[];
  nativeOnly?: boolean;
  webOnly?: boolean;
} & ({ topic: SettingsTopic } | { path: Href });

const destinations = (section: SettingsSection, links: readonly SettingsDestination[]): SettingsResult[] =>
  links.map((link) => ({ ...link, section }));

const searchIndex: SettingsResult[] = [
  ...(Object.keys(settingsTopics) as SettingsTopic[]).map((topic) => ({
    ...settingsTopics[topic], id: topic, topic,
  })),
  ...destinations('profile', familyLinks),
  { id: 'account-sharing', label: 'Account sharing', detail: 'Family → Choose who can see your accounts.', section: 'profile', icon: 'people-outline',
    path: { pathname: '/family', params: { task: 'account-sharing' } }, keywords: 'private visibility privacy family share',
    exactAliases: ['make account private', 'make accounts private', 'keep account private', 'keep accounts private', 'stop sharing',
      'stop sharing account', 'stop sharing accounts', 'account visibility', 'family visibility', 'account privacy',
      'private account', 'private accounts', 'share account', 'share accounts', 'manage account sharing'] },
  ...destinations('tools', [...organizeLinks, ...dataLinks]),
  ...destinations('access', [...securityLinks, exitLinks[1]]),
  { id: 'overview-privacy', label: 'Overview privacy', detail: 'Hide or show balances on Overview.', section: 'access', icon: 'eye-off-outline',
    path: { pathname: '/(tabs)/dashboard', params: { task: 'overview-privacy' } }, keywords: 'hide show balance balances mask conceal figures details amounts blur toggle',
    exactAliases: ['hide balance', 'hide balances', 'show balance', 'show balances', 'hide overview details', 'show overview details',
      'mask balances', 'screen privacy', 'privacy mode'] },
  { id: 'browser-privacy', label: 'Screen privacy in this browser', detail: 'Hide Overview details or sign out.', section: 'access', icon: 'lock-closed-outline',
    path: { pathname: '/privacy', params: { topic: 'screen' } }, webOnly: true, keywords: '',
    exactAliases: ['lock mintea', 'lock app', 'device lock', 'device app lock', 'app lock', 'turn on device lock', 'turn off device lock'] },
];

const normalize = (text: string) => text.toLowerCase().normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
const conversationalWords = new Set(['a', 'an', 'as', 'can', 'do', 'how', 'i', 'me', 'my', 'of', 'please', 'the', 'to', 'with']);

// Search and navigation only need the destination. Keep draft content, identifiers
// and previous values out of labels, live regions, search strings and routes.
export function draftDestinations(drafts: SettingsDrafts) {
  const results: SettingsResult[] = [];
  const phones = Object.keys(drafts.bankPhones).length;
  function add(topic: 'name' | 'timezone' | 'connections' | 'email', detail: string) {
    results.push({ ...settingsTopics[topic], id: topic, topic, detail });
  }
  if (drafts.name) add('name', 'Review your unsaved name.');
  if (drafts.timezone) add('timezone', 'Review the unsaved time zone.');
  if (drafts.email) add('email', 'Review your unsaved address.');
  if (phones) add('connections', phones === 1 ? 'Review one phone draft.' : `Review ${phones} phone drafts.`);
  return results;
}

export function searchSettings(query: string, native: boolean, drafts?: SettingsDrafts): SettingsResult[] {
  const text = normalize(query);
  if (!text) return [];
  if (drafts && /^(?:unsaved(?: drafts?)?|drafts?)$/.test(text)) return draftDestinations(drafts);
  const words = text.split(' ');
  const taskWords = words.length > 1 ? words.filter((word) => !conversationalWords.has(word)) : words;
  const task = taskWords.join(' ');
  return searchIndex.flatMap((entry) => {
    if ((entry.nativeOnly && !native) || (entry.webOnly && native)) return [];
    if (entry.exactAliases?.includes(text) || entry.exactAliases?.includes(task)) return [{ entry, rank: 1 }];
    const title = normalize(entry.label);
    const titleWords = title.split(' ');
    const queryWords = entry.id === 'session' || entry.id === 'other-sessions' ? taskWords : words;
    if (!queryWords.length) return [];
    const matches = (terms: string[]) => queryWords.every((word) => terms.some((term) => term.startsWith(word)));
    if (!matches([...titleWords, ...normalize(entry.keywords).split(' ')])) return [];
    const rank = title === text ? 0 : title.startsWith(text) ? 1 : matches(titleWords) ? 2 : 3;
    return [{ entry, rank }];
  }).sort((a, b) => a.rank - b.rank).map(({ entry }) => entry);
}

export function resolveSettingsSection(value: string | string[] | undefined) {
  return settingsSections.find(({ key }) => key === value) ?? settingsSections[0];
}

/** Only expand a known, platform-appropriate control inside the requested section. */
export function resolveSettingsTask(section: SettingsSection, task: unknown, native: boolean): SettingsTopic | null {
  if (typeof task !== 'string' || !Object.hasOwn(settingsTopics, task)) return null;
  const key = task as SettingsTopic;
  const entry = settingsTopics[key];
  if (entry.section !== section || ('nativeOnly' in entry && !native)) return null;
  return key;
}
