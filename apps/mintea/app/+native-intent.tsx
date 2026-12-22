import { getLinkingURL } from 'expo-linking';
import type { NativeIntent } from 'expo-router';
import { Platform } from 'react-native';
import { homeShortcutInbox, isHomeShortcutUrl } from '../lib/homeShortcuts';

export const redirectSystemPath: NonNullable<NativeIntent['redirectSystemPath']> = ({ path, initial }) => {
  // Expo Router can fall back to the root when React Native's Android read
  // times out. Use the Activity's cached URL for routing and auth alike.
  if (initial && Platform.OS === 'android' && /^(?:mintea:\/\/\/?|\/)$/.test(path)) {
    path = getLinkingURL() ?? path;
  }
  // Keep the old bills URL working for sessions already signed in. Leave
  // all auth/provider callbacks to Expo Router and the existing auth receiver.
  if (/^(?:mintea:\/\/\/?|\/)billing\/?(?:[?#].*)?$/i.test(path)) return '/bills';
  if (!isHomeShortcutUrl(path)) return path;
  homeShortcutInbox.receive(path, { initial });
  // The shortcut receiver waits for Mintea's auth and local lock before routing.
  return null;
};
