import { Component, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys, ReportingTimeZoneError } from '@mintea/core';

import { useAuth } from '../lib/auth';
import { Button, ErrorNotice, Screen } from './ui';

const settings = { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'timezone' } } as const;

function Recovery({ retry, retrying, modal }: { retry: () => void; retrying: boolean; modal: boolean }) {
  const router = useRouter();

  return (
    <Screen scroll maxWidth="6xl">
      <View className="px-4 pt-8 sm:px-6">
        <Text accessibilityRole="header" aria-level={1} className="text-3xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Reporting time zone unavailable</Text>
      </View>
      <ErrorNotice message="This device can’t read your household’s reporting time zone. Open Settings to review it, or use another device with current time zone data." />
      <View className="flex-row flex-wrap gap-2 px-4 sm:px-6">
        <Button label="Open time zone settings" disabled={retrying}
          onPress={() => { if (modal) router.push(settings); else router.navigate(settings); }} />
        <Button label="Try again" variant="secondary" loading={retrying} onPress={retry} />
        {modal && router.canGoBack() ? <Button label="Back" variant="ghost" onPress={() => router.back()} /> : null}
      </View>
    </Screen>
  );
}

type GuardProps = { children: ReactNode; modal: boolean; focused: boolean; ready: boolean; refreshProfile: () => Promise<void> };

class CalendarGuard extends Component<GuardProps, { unavailable: boolean; retrying: boolean }> {
  state = { unavailable: false, retrying: false };

  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof ReportingTimeZoneError)) throw error;
    return { unavailable: true, retrying: false };
  }

  componentDidUpdate(previous: GuardProps) {
    // Recover when Settings has been visited and the original route regains
    // focus. An ordinary navigation never remounts a healthy form.
    if (this.state.unavailable && this.props.focused && this.props.ready && (!previous.focused || !previous.ready)) {
      void this.retry();
    }
  }

  retry = async () => {
    if (this.state.retrying) return;
    this.setState({ retrying: true });
    // Inactive, viewer-keyed profile reads may still contain the old zone
    // while Settings already has the new one in its own query.
    await this.props.refreshProfile().catch(() => {});
    this.setState({ unavailable: false, retrying: false });
  };

  render() {
    if (!this.state.unavailable) return this.props.children;
    return this.props.focused && this.props.ready
      ? <Recovery modal={this.props.modal} retry={() => { void this.retry(); }} retrying={this.state.retrying} /> : null;
  }
}

export function ReportingTimeZoneBoundary({ children, modal = false }: { children: ReactNode; modal?: boolean }) {
  const { queryViewer, mfaStatus } = useAuth();
  const focused = useIsFocused();
  const queries = useQueryClient();
  if (!queryViewer) return children;
  return <CalendarGuard key={queryViewer} focused={focused} ready={mfaStatus === 'ready'} modal={modal}
    refreshProfile={() => queries.invalidateQueries({ queryKey: queryKeys.profile, refetchType: 'all' }, { cancelRefetch: false })}>
    {children}
  </CalendarGuard>;
}
