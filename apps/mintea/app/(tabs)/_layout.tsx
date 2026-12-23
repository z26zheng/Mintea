import { Tabs } from 'expo-router';
import type { ReactElement } from 'react';

import { useTheme } from '../../lib/theme';
import { TabContent, useAccountAccessOnFocus } from '../../lib/accountAccessBoundary';
import { useBreakpoint } from '../../lib/breakpoints';
import { useAdoptDeviceTimezone } from '../../lib/useAdoptDeviceTimezone';
import { TabScene } from '../../components/TabScene';
import { RequireAuth } from '../../components/RequireAuth';
import { ReportingTimeZoneBoundary } from '../../components/ReportingTimeZoneBoundary';
import { AppNavigation } from '../../components/AppNavigation';
import { destinations } from '../../lib/appDestinations';
import { WorkspaceSearchProvider } from '../../components/navigation/WorkspaceSearch';
import { OverviewPrivacyProvider } from '../../components/overview/OverviewPrivacyProvider';

function CheckedTab({ children, route }: { children: ReactElement; route: string }) {
  useAccountAccessOnFocus();
  // Browser history and tab titles may be visible outside the application.
  // Only use fixed destination labels, never route parameters or ledger text.
  const label = destinations.find((destination) => destination.route === route)?.label ?? 'Workspace';
  const scene = (
    <TabContent>
      <TabScene label={label} route={route}>
        {route === 'settings' ? children : <ReportingTimeZoneBoundary>{children}</ReportingTimeZoneBoundary>}
      </TabScene>
    </TabContent>
  );
  return route === 'dashboard' ? <OverviewPrivacyProvider>{scene}</OverviewPrivacyProvider> : scene;
}

function Navigation({ current }: { current?: string }) {
  useAdoptDeviceTimezone();
  return <AppNavigation current={current} />;
}

function Workspace() {
  const { colors } = useTheme();
  const { isCompact } = useBreakpoint();

  return (
    <WorkspaceSearchProvider>
      <Tabs
        initialRouteName="dashboard"
        backBehavior="history"
        screenLayout={({ children, route }) => <CheckedTab route={route.name}>{children}</CheckedTab>}
        tabBar={({ state }) => <TabContent><Navigation current={state.routes[state.index]?.name} /></TabContent>}
        screenOptions={{
          headerShown: false,
          tabBarPosition: isCompact ? 'bottom' : 'left',
          sceneStyle: { backgroundColor: colors.background },
        }}
      >
        {destinations.map(({ route, label }) => (
          <Tabs.Screen key={route} name={route} options={{ title: label }} />
        ))}
      </Tabs>
    </WorkspaceSearchProvider>
  );
}

export default function TabsLayout() {
  return <RequireAuth><Workspace /></RequireAuth>;
}
