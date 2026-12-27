import { Redirect, Stack } from 'expo-router';
import { Platform, View } from 'react-native';

import { isSupabaseConfigured } from '../../lib/supabase';

export default function AuthLayout() {
  if (!isSupabaseConfigured) return <Redirect href="/" />;
  const navigator = <Stack screenOptions={{ headerShown: false }} />;
  // The device lock hides this scene while it checks a new login. Without
  // a permanent host, Android can flatten the navigator's parent on reveal
  // and try to attach the same native screen stack twice.
  return Platform.OS === 'android'
    ? <View collapsable={false} style={{ flex: 1 }}>{navigator}</View>
    : navigator;
}
