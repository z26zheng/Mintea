import Constants from 'expo-constants';
import { getLinkingURL } from 'expo-linking';
import type { NativeIntent } from 'expo-router';
import { Platform } from 'react-native';
import { homeShortcutInbox, isHomeShortcutUrl } from '../lib/homeShortcuts';
import { isNativeOAuthPath } from '../lib/nativeAuth';
import { SIGN_IN_EMAIL_CHANGE_PATH, isNativeEmailChangePath } from '../lib/signInEmailChange';

export const redirectSystemPath: NonNullable<NativeIntent['redirectSystemPath']> = ({ path, initial }) => {
  if (Platform.OS === 'ios') {
    const plaidRedirect = Constants.expoConfig?.extra?.plaidIosLink;
    if (typeof plaidRedirect === 'string' && path.split(/[?#]/, 1)[0] === plaidRedirect) {
      // LinkKit already received the universal link from iOS. A cold launch
      // has no retained Link session, so it starts at bank connection review.
      return initial ? '/link/oauth' : null;
    }
  }
  // Expo Router can fall back to the root when React Native's Android read
  // times out. Use the Activity's cached URL for routing and auth alike.
  if (initial && Platform.OS === 'android' && /^(?:mintea:\/\/\/?|\/)$/.test(path)) {
    path = getLinkingURL() ?? path;
  }
  // AuthProvider receives the raw OS URL directly. Keep provider credentials
  // out of the router and leave the current screen in place on warm returns.
  if (isNativeOAuthPath(path)) return null;
  if (isNativeEmailChangePath(path)) return SIGN_IN_EMAIL_CHANGE_PATH;
  // Keep the old bills URL working for sessions already signed in.
  if (/^(?:mintea:\/\/\/?|\/)billing\/?(?:[?#].*)?$/i.test(path)) return '/bills';
  if (!isHomeShortcutUrl(path)) return path;
  homeShortcutInbox.receive(path, { initial });
  // The shortcut receiver waits for Mintea's auth and local lock before routing.
  return null;
};
