import type { ReactElement } from 'react';
import { Platform } from 'react-native';
import { useLocalSearchParams, useNavigationContainerRef, useRootNavigationState } from 'expo-router';
import { StackActions } from 'expo-router/react-navigation';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from './ui';

type Navigation = { key?: string; index?: number; routes: readonly { key?: string; name: string; state?: Navigation }[] };

function activeIndex(state: Navigation) {
  return state.index ?? state.routes.length - 1;
}

function deletionReviewReturn(root: Navigation | undefined, tab: string | undefined) {
  if (!root || !tab) return;
  const top = root.routes[activeIndex(root)];
  const stack = top?.name === '__root' ? top.state : root;
  if (!stack?.key) return;
  const index = activeIndex(stack);
  const workspace = stack.routes[index];
  const tabs = workspace?.state;
  if (workspace?.name === '(tabs)' && workspace.key && tabs?.routes[activeIndex(tabs)]?.name === tab &&
      stack.routes[index - 1]?.name === 'security/delete-account') {
    return { stackKey: stack.key, workspaceKey: workspace.key };
  }
}

export function TabScene({ children, route }: { children: ReactElement; label: string; route?: string }) {
  const { fromDeletionReview, section } = useLocalSearchParams<{ fromDeletionReview?: string; section?: string }>();
  const root = useRootNavigationState();
  const navigation = useNavigationContainerRef();
  const reviewing = Platform.OS === 'ios' && fromDeletionReview === '1' &&
    (route === 'accounts' || route === 'plan' || (route === 'settings' && section === 'banks'));
  const destination = reviewing ? deletionReviewReturn(root, route) : undefined;

  return (
    <>
      {destination ? <SafeAreaView edges={['top', 'left', 'right']} className="shrink-0 bg-ink-50 px-4 dark:bg-ink-950">
        <Button label="Back to deletion review" variant="ghost" className="self-start" onPress={() => {
          const current = deletionReviewReturn(navigation.getRootState(), route);
          if (!current || current.workspaceKey !== destination.workspaceKey || current.stackKey !== destination.stackKey) return;
          // Pop the pushed workspace, even if its own tabs have back history.
          navigation.dispatch({ ...StackActions.pop(1), target: destination.stackKey, source: destination.workspaceKey });
        }} />
      </SafeAreaView> : null}
      {children}
    </>
  );
}
