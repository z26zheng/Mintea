import { useEffect, useRef } from 'react';
import { useSegments } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';

import { destinations, workspacePages } from '../lib/appDestinations';
import { landingSiteTitle, publicResources } from '../lib/publicResources';
import { familyInvitationsOpen } from '../lib/familyLaunchScope';

const titles = new Map<string, string>([
  ...destinations.map(({ route, label }): [string, string] => [`(tabs)/${route}`, label]),
  ...Object.values(workspacePages).map(({ route, label }): [string, string] => [route, label]),
  ['(auth)/sign-in', 'Sign in'],
  ['(auth)/forgot-password', 'Reset your password'],
  ['(auth)/reset-password', 'Choose a new password'],
  ['(auth)/verify-mfa', 'Verify your sign-in'],
  ['(auth)/auth/callback', 'Finish sign-in'],
  ['(auth)/auth/email-change', 'Check your sign-in email'],
  ['link/oauth', 'Finish connecting your bank'],
  ['preview', 'Product preview'],
  ...Object.entries(publicResources).map(([route, { title }]): [string, string] => [route, title]),
  ['account/[id]', 'Account details'],
  ['account/activity/[id]', 'Account activity'],
  ['account/new', 'Add manual account'],
  ['account/new-property', 'Add property'],
  ['credit', 'Credit center'],
  ['account/history', 'Balance history'],
  ['account/reconcile', 'Statement reconciliation'],
  ['account/statement', 'Card statements'],
  ['account/duplicates', 'Duplicate accounts'],
  ['transaction/[id]', 'Transaction details'],
  ['transaction/new', 'Add activity'],
  ['review', 'Weekly review'],
  ['service-desk', 'Service desk'],
  ['categories', 'Categories'],
  ['tags', 'Tags'],
  ['rules', 'Transaction rules'],
  ['family/accept', familyInvitationsOpen ? 'Join a family' : 'Family invitations'],
  ['import', 'Import transactions'],
  ['export', 'Export data'],
  ['export/archive', 'Data archive'],
  ['security/mfa', 'Authenticator app'],
  ['security/delete-account', 'Account deletion'],
  ['billing', 'Bills'],
  ['dev/data-trust', 'Data Trust QA'],
  ['dev/notifications', 'Notifications QA'],
  ['dev/smart-transactions', 'Smart Transactions QA'],
  ['+not-found', 'Page not found'],
]);

export function webDestinationTitle(route: string): string | undefined {
  return titles.get(route.replace(/\/index$/, ''));
}

export function WebDestinationTitle() {
  // Segments identify the active route file, including on Back and direct links.
  // Only the labels in this map are shown, even for parameterized routes.
  const route = useSegments().join('/');
  const label = webDestinationTitle(route);
  const needsIcons = Boolean(label) && !Object.hasOwn(publicResources, route) && route !== '+not-found';
  const landingTitle = useRef<string>(undefined);

  useEffect(() => {
    if (!needsIcons) return;
    // Start alongside route loading and access checks. Safari can register
    // the face without fetching it until it has a glyph to display.
    void Ionicons.loadFont()
      .then(() => document.fonts?.load(`16px "${Ionicons.getFontFamily()}"`))
      .catch(() => { /* Leave loading to the icons when the screen mounts. */ });
  }, [needsIcons]);

  useEffect(() => {
    const title = label ? `${label} · Mintea` : null;
    landingTitle.current ??= document.title === title ? landingSiteTitle : document.title || 'Mintea';
    document.title = title ?? landingTitle.current;
  }, [label]);

  return null;
}
