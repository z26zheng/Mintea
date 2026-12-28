import type { ComponentProps } from 'react';
import type Ionicons from '@expo/vector-icons/Ionicons';
import type { Href } from 'expo-router';

type Glyph = ComponentProps<typeof Ionicons>['name'];

export type Destination = {
  route: string;
  label: string;
  short?: string;
  icon: Glyph;
  selectedIcon: Glyph;
  modal?: Href;
};

const home = { route: 'dashboard', label: 'Overview', short: 'Home', icon: 'grid-outline', selectedIcon: 'grid' } as const;
const accounts = { route: 'accounts', label: 'Accounts', icon: 'wallet-outline', selectedIcon: 'wallet' } as const;
const activity = { route: 'transactions', label: 'Transactions', short: 'Activity', icon: 'swap-horizontal-outline', selectedIcon: 'swap-horizontal' } as const;
const budget = { route: 'budget', label: 'Budget', icon: 'pie-chart-outline', selectedIcon: 'pie-chart' } as const;
const bills = { route: 'bills', label: 'Bills', icon: 'calendar-outline', selectedIcon: 'calendar', detail: 'Upcoming payments and subscriptions' } as const;
const plan = { route: 'plan', label: 'Plan', icon: 'flag-outline', selectedIcon: 'flag', detail: 'Goals, debt payoff and cash forecasts' } as const;
const review = { route: 'review', label: 'Weekly review', icon: 'calendar-clear-outline', selectedIcon: 'calendar-clear',
  modal: '/review', detail: 'Spending changes and bills ahead' } as const;
const reports = { route: 'reports', label: 'Reports', icon: 'stats-chart-outline', selectedIcon: 'stats-chart', detail: 'Spending, income and Ask Mintea' } as const;
const credit = { route: 'credit', label: 'Credit center', short: 'Credit', modal: '/credit', icon: 'shield-checkmark-outline',
  selectedIcon: 'shield-checkmark', detail: 'Private score history and official report links' } as const;
export const inbox = { route: 'notifications', label: 'Alerts', icon: 'notifications-outline', selectedIcon: 'notifications' } as const;
export const settings = { route: 'settings', label: 'Settings', icon: 'settings-outline', selectedIcon: 'settings', detail: 'Banks, categories and security' } as const;
export const help = { route: 'help', label: 'Help', icon: 'help-circle-outline', selectedIcon: 'help-circle', modal: '/help', detail: 'Guides and support' } as const;
export const profileIdentityHref = { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'identity' } } as const satisfies Href;

// A failed signed-in page may offer a way to leave the account. Don't
// redirect a failed Settings screen to itself or interrupt a sign-in link.
const workspaceSections = new Set([
  'account', 'billing', 'categories', 'credit', 'export', 'family', 'holdings', 'import',
  'review', 'rules', 'service-desk', 'tags', 'transaction',
]);
export function canRecoverToProfile([section, page]: readonly string[]): boolean {
  return section === '(tabs)' ? page !== 'settings'
    : workspaceSections.has(section ?? '') && !(section === 'family' && page === 'accept');
}

export const more = { route: 'more', label: 'More', icon: 'ellipsis-horizontal', selectedIcon: 'ellipsis-horizontal-circle' } as const;

const investments = { route: 'holdings', label: 'Investments', short: 'Portfolio', modal: '/holdings', icon: 'trending-up-outline',
  selectedIcon: 'trending-up', detail: 'Positions, returns and cost basis' } as const;
const family = { route: 'family', label: 'Family', modal: '/family', icon: 'people-outline',
  selectedIcon: 'people', detail: 'Review members and account access' } as const;

// Keep a single URL for each of these destinations. They have a workspace
// sidebar on larger browsers and present as sheets on native.
export const workspacePages = { holdings: investments, family } as const;
export const daily: readonly Destination[] = [home, accounts, activity];
export const planning: readonly Destination[] = [budget, bills, plan, reports, credit, investments];
export const tools: readonly Destination[] = [family, inbox, settings, help];
export const phone: readonly Destination[] = [...daily, budget, more];
export const secondary = [bills, plan, reports, inbox, settings];
export const destinations: readonly Destination[] = [...daily, budget, ...secondary, more];
export const moreGroups = [
  { title: 'Money', rows: [bills, plan, review, reports, credit, investments] },
  { title: 'Household', rows: [family] },
] as const;

export function destinationHref(destination: Destination): Href {
  if (destination.route === settings.route) {
    // Use the Settings entry task to clear a retained search on reentry.
    return { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'section' } };
  }
  return destination.modal ?? (`/(tabs)/${destination.route}` as Href);
}
