import type { ReactElement } from 'react';
import { useIsFocused } from 'expo-router';
import { View } from 'react-native';

import { workspacePages } from '../lib/appDestinations';
import { useBreakpoint } from '../lib/breakpoints';
import { useAdoptDeviceTimezone } from '../lib/useAdoptDeviceTimezone';
import { AppNavigation } from './AppNavigation';
import { TabScene } from './TabScene';
import { WorkspaceSearchProvider } from './navigation/WorkspaceSearch';

export function useWorkspaceSidebar() {
  return useBreakpoint().isWide;
}

/** Root stack destinations share the workspace without registering duplicate
 * routes as tabs. Resizing can change the sidebar, never remount an editor. */
export function WorkspacePage({ route, children }: {
  route: keyof typeof workspacePages;
  children: ReactElement;
}) {
  const sidebar = useWorkspaceSidebar();
  const focused = useIsFocused();
  useAdoptDeviceTimezone();
  return (
    <WorkspaceSearchProvider>
      <View className="min-h-0 min-w-0 flex-1 flex-row bg-ink-50 dark:bg-ink-950">
        {sidebar && focused ? <AppNavigation current={route} /> : null}
        <TabScene label={workspacePages[route].label}>{children}</TabScene>
      </View>
    </WorkspaceSearchProvider>
  );
}
